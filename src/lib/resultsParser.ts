// Parser for raw text describing match results.
// Format example:
//   Pontuações:
//   Lyly01: 26.
//   princesinha: 17.
//   Lyly01 ganhou!

export interface ParsedResultPlayer {
  rawName: string;
  playerId?: string;
  playerName: string;
  pontosMesa: number;
  pontosJogo: number;
  penalidade?: string;
}


export interface ParsedResult {
  players: ParsedResultPlayer[];
  winnerRawName?: string;
  grupo?: string;
  data?: string;
  horario?: string;
  errors: string[];
}


interface PlayerLite {
  id: string;
  nome_completo: string;
  nick_playroom: string | null;
  grupo?: string | null;
  is_team?: boolean | null;
}

export interface TeamMemberLite {
  team_id: string;
  member_nome: string | null;
  member_nick: string | null;
}


// Normaliza removendo qualquer caractere não alfanumérico (espaços, pontuação,
// caracteres invisíveis como ZWSP/NBSP, vírgulas grudadas em nicks, etc.) +
// lowercase + remoção de acentos. Garante matching robusto entre o texto colado
// e os nicks/nomes cadastrados.
function norm(s: string): string {
  return (s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase();
}

// Divide um rótulo do tipo "fulano e ciclano" / "fulano & ciclano" /
// "fulano + ciclano" / "fulano / ciclano" em tokens individuais.
function splitMembers(name: string): string[] {
  const parts = name
    .split(/\s+(?:e|and|&|\+|\/|,)\s+|\s*&\s*|\s*\+\s*|\s*\/\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length > 0 ? parts : [name.trim()];
}

// Retorna todos os candidatos para um nome em uma pool dada, em ordem de prioridade.
function candidatesFor(
  name: string,
  pool: PlayerLite[],
  teamTokens?: Map<string, Set<string>>,
): PlayerLite[] {
  const n = norm(name);
  if (!n) return [];

  // Para duplas, ignoramos o nick composto ("nick1 / nick2") e comparamos só pelo nome da equipe.
  const nickOf = (p: PlayerLite) => (p.is_team ? "" : norm(p.nick_playroom || ""));

  const exactNick = pool.filter((p) => !p.is_team && nickOf(p) === n);
  if (exactNick.length > 0) return exactNick;

  const exactName = pool.filter((p) => norm(p.nome_completo) === n);
  if (exactName.length > 0) return exactName;

  // Em torneios de duplas, tentar resolver pelo(s) nome(s) dos membros.
  if (teamTokens && teamTokens.size > 0) {
    const parts = splitMembers(name).map(norm).filter((p) => p.length > 0);
    if (parts.length > 0) {
      const teams = pool.filter((p) => p.is_team);
      // Match exato: equipes que contêm TODOS os tokens entre seus membros.
      const exactMembers = teams.filter((t) => {
        const tokens = teamTokens.get(t.id);
        if (!tokens) return false;
        return parts.every((part) => tokens.has(part));
      });
      if (exactMembers.length > 0) return exactMembers;

      // Match parcial: equipes onde cada token bate parcialmente com algum membro.
      const partialMembers = teams.filter((t) => {
        const tokens = teamTokens.get(t.id);
        if (!tokens) return false;
        return parts.every((part) => {
          if (part.length < 3) return false;
          for (const tok of tokens) {
            if (tok.includes(part) || part.includes(tok)) return true;
          }
          return false;
        });
      });
      if (partialMembers.length > 0) return partialMembers;
    }
  }

  if (n.length < 3) return [];

  const partial = pool.filter((p) => {
    const nick = nickOf(p);
    const nome = norm(p.nome_completo);
    return (
      (nick.length > 0 && (nick.includes(n) || n.includes(nick))) ||
      (nome.length > 0 && nome.includes(n))
    );
  });
  return partial;
}


function parseScoreLine(line: string): { name: string; score: number } | null {
  const m = line.match(/^\s*(.+?)\s*[:\-–]\s*(-?\d+)\s*\.?\s*$/);
  if (!m) return null;
  return { name: m[1].trim(), score: parseInt(m[2], 10) };
}

function parseWinnerLine(line: string): string | null {
  const m = line.match(/^\s*(.+?)\s+(?:ganhou|ganharam|venceu|venceram|won)\b.*$/i);
  return m ? m[1].trim() : null;
}

function stripLogTime(line = "") {
  return line.replace(/\s*\[\d{1,2}:\d{2}(?::\d{2})?\]$/, "").trim();
}

function parseCompactResult(line: string) {
  const match = line.match(/^(.+?)\s+(?:ganhou|ganharam|venceu|venceram)\s+de\s+(-?\d+)\s+a\s+(-?\d+)\s+de\s+(.+?)\s*[.!?]*$/i);
  if (!match) return null;
  return [
    { name: match[1].trim(), score: Number(match[2]) },
    { name: match[4].trim(), score: Number(match[3]) },
  ];
}

// Extrai data no formato dd/mm (aceita d/m, 8/08, etc.). Ignora anos se vierem juntos.
function extractDate(line: string): string | undefined {
  // Evita capturar pontuações "10/8" que estejam dentro de "X: 10/8" (linha de score).
  const m = line.match(/\b(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])(?!\d)/);
  if (!m) return undefined;
  const dd = m[1].padStart(2, "0");
  const mm = m[2].padStart(2, "0");
  return `${dd}/${mm}`;
}

function extractTime(line: string): string | undefined {
  const m = line.match(/\b([01]?\d|2[0-3])[:hH]([0-5]\d)\b/);
  if (!m) return undefined;
  const hh = m[1].padStart(2, "0");
  const mm = m[2];
  return `${hh}:${mm}`;
}


export function parseResultsText(
  text: string,
  players: PlayerLite[],
  opts: { lowerWins?: boolean; teamMembers?: TeamMemberLite[]; requireSameGroup?: boolean } = {},
): ParsedResult[] {
  const lowerWins = !!opts.lowerWins;

  // Constrói o índice de tokens por equipe (member_nome + member_nick normalizados).
  const teamTokens = new Map<string, Set<string>>();
  if (opts.teamMembers && opts.teamMembers.length > 0) {
    for (const m of opts.teamMembers) {
      const set = teamTokens.get(m.team_id) || new Set<string>();
      const a = norm(m.member_nome || "");
      const b = norm(m.member_nick || "");
      if (a) set.add(a);
      if (b) set.add(b);
      // Também adiciona apenas o primeiro nome para casamentos curtos ("bianquinha2401 e Maria").
      const first = norm((m.member_nome || "").trim().split(/\s+/)[0] || "");
      if (first) set.add(first);
      teamTokens.set(m.team_id, set);
    }
  }
  // Normaliza: quebra também em ". " (ponto seguido de espaço) para suportar
  // textos colados em uma única linha. Scores são inteiros, então é seguro.
  const normalized = text.replace(/\.\s+/g, ".\n");
  const lines = normalized
    .split(/\r?\n/)
    .map((l) => l.trim())
    .map((l) => l.replace(/^pontua[cç][oõ]es?\s*:?\s*/i, "").trim())
    .filter((l) => l.length > 0);

  interface RawBlock { lines: string[]; data?: string; horario?: string; desist?: string[]; compact?: NonNullable<ReturnType<typeof parseCompactResult>>; chipError?: string }
  const blocks: RawBlock[] = [];
  let current: RawBlock = { lines: [] };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // O jogo só exibe o placar do vencedor, depois de anunciar a eliminação.
    const out = stripLogTime(line).match(/^(.+?)\s+n[aã]o tem fichas,\s*est[aá] fora do jogo[!.]?$/i);
    if (out) {
      if (current.lines.length) blocks.push(current);
      const winnerLine = stripLogTime(lines[i + 1]);
      const winner = parseCompactResult(winnerLine) ? null : parseWinnerLine(winnerLine);
      const score = winner && parseScoreLine(stripLogTime(lines[i + 2]));
      const block: RawBlock = current.lines.length ? { lines: [] } : current;
      if (winner) i++;
      if (score) i++;
      if (!winner || !score || norm(score.name) !== norm(winner) || norm(winner) === norm(out[1])) {
        block.chipError = "Confira o jogador sem fichas, o vencedor e a pontuação do vencedor.";
      } else {
        block.compact = [score, { name: out[1].trim(), score: 0 }];
      }
      blocks.push(block);
      current = { lines: [] };
      continue;
    }
    const compact = parseCompactResult(line);
    if (compact) {
      if (current.lines.length > 0) blocks.push(current);
      blocks.push({ lines: [], data: current.data, horario: current.horario, compact });
      current = { lines: [] };
      continue;
    }
    // Desistência: "Fulano desistente." / "Fulano: 12 (desistente)" / "Fulano desistiu".
    if (/desist/i.test(line)) {
      const cleaned = line
        .replace(/[([]?\s*desist\w*\s*[)\]]?/i, " ")
        .replace(/\s{2,}/g, " ")
        .trim();
      const sc = parseScoreLine(cleaned);
      if (sc) {
        current.desist = [...(current.desist || []), sc.name];
        current.lines.push(cleaned);
        continue;
      }
      const nameOnly = cleaned.replace(/^[-•*\s]+/, "").replace(/[:\-–.\s]+$/, "").trim();
      if (nameOnly) current.desist = [...(current.desist || []), nameOnly];
      continue;
    }
    // Primeiro tenta detectar data/horário — evita que "17:30." seja
    // interpretado como score (nome=17, valor=30).
    const d = extractDate(line);
    const h = extractTime(line);
    const looksLikeMetaOnly =
      (d || h) && !/[a-zA-Z]{3,}/.test(line.replace(/pontua[cç][oõ]es?/i, ""));
    if (looksLikeMetaOnly) {
      if (d && !current.data) current.data = d;
      if (h && !current.horario) current.horario = h;
      continue;
    }
    const isScore = parseScoreLine(line) !== null;
    const isWinner = parseWinnerLine(line) !== null;
    if (!isScore && !isWinner) {
      if (d && !current.data) current.data = d;
      if (h && !current.horario) current.horario = h;
      continue;
    }
    current.lines.push(line);
    if (isWinner) {
      blocks.push(current);
      current = { lines: [] };
    }
  }
  if (current.lines.length > 0) blocks.push(current);

  const results: ParsedResult[] = [];

  for (const block of blocks) {
    if (block.chipError) {
      results.push({ players: [], errors: [block.chipError] });
      continue;
    }
    const errors: string[] = [];
    const scoreLines = block.compact ?? block.lines.map(parseScoreLine).filter(score => score !== null);
    const winnerLine = block.compact?.[0].name ?? block.lines.map(parseWinnerLine).find(Boolean) ?? undefined;


    if (scoreLines.length < 2) {
      errors.push("Bloco precisa de 2 pontuações (Jogador: número).");
    }
    if (scoreLines.length > 2) {
      errors.push("Bloco contém mais de 2 pontuações; apenas as duas primeiras serão usadas.");
    }
    const picked = scoreLines.slice(0, 2);

    // Candidatos brutos para cada jogador
    const cands = picked.map((s) => ({ raw: s.name, score: s.score, candidates: candidatesFor(s.name, players, teamTokens) }));

    // Resolução conjunta: prefere combinação onde ambos pertencem ao mesmo grupo.
    const resolved: { raw: string; score: number; player?: PlayerLite }[] = cands.map((c) => ({
      raw: c.raw,
      score: c.score,
      player: undefined,
    }));

    if (cands.length === 2 && cands[0].candidates.length > 0 && cands[1].candidates.length > 0) {
      // Gerar pares válidos (mesmo grupo, jogadores diferentes)
      const validPairs: { a: PlayerLite; b: PlayerLite; sameGroup: boolean }[] = [];
      for (const a of cands[0].candidates) {
        for (const b of cands[1].candidates) {
          if (a.id === b.id) continue;
          const sameGroup =
            a.grupo != null && b.grupo != null && String(a.grupo) === String(b.grupo);
          validPairs.push({ a, b, sameGroup });
        }
      }
      const sameGroupPairs = opts.requireSameGroup === false ? [] : validPairs.filter((p) => p.sameGroup);
      if (sameGroupPairs.length === 1) {
        resolved[0].player = sameGroupPairs[0].a;
        resolved[1].player = sameGroupPairs[0].b;
      } else if (sameGroupPairs.length > 1) {
        errors.push(
          `Ambiguidade: "${cands[0].raw}" x "${cands[1].raw}" tem múltiplas combinações no mesmo grupo.`
        );
      } else if (validPairs.length === 1) {
        // Sem par no mesmo grupo - se há apenas um par possível, pega mas avisa
        resolved[0].player = validPairs[0].a;
        resolved[1].player = validPairs[0].b;
        if (opts.requireSameGroup !== false) errors.push(
          `Jogadores "${cands[0].raw}" e "${cands[1].raw}" pertencem a grupos diferentes (${validPairs[0].a.grupo} e ${validPairs[0].b.grupo}).`
        );
      } else if (validPairs.length > 1) {
        errors.push(
          `Ambiguidade entre grupos: "${cands[0].raw}" x "${cands[1].raw}" tem múltiplas combinações possíveis.`
        );
      }
    } else {
      // Fallback individual quando algum lado não tem candidatos
      cands.forEach((c, i) => {
        if (c.candidates.length === 1) resolved[i].player = c.candidates[0];
        else if (c.candidates.length > 1) {
          errors.push(`"${c.raw}" é ambíguo (${c.candidates.length} jogadores correspondem).`);
        }
      });
    }

    resolved.forEach((r) => {
      if (!r.player) errors.push(`Jogador "${r.raw}" não encontrado.`);
    });

    let winnerIdx = -1;
    if (winnerLine) {
      const winnerCands = candidatesFor(winnerLine, players, teamTokens);
      const wp = winnerCands.length === 1 ? winnerCands[0] : undefined;
      if (wp) {
        winnerIdx = resolved.findIndex((r) => r.player?.id === wp.id);
      }
      if (winnerIdx < 0) {
        winnerIdx = resolved.findIndex((r) => norm(r.raw) === norm(winnerLine));
      }
      if (winnerIdx < 0) {
        // Última tentativa: comparar tokens de membros entre winnerLine e raw de cada lado.
        const wParts = splitMembers(winnerLine).map(norm).filter(Boolean).sort().join("|");
        winnerIdx = resolved.findIndex((r) => {
          const rParts = splitMembers(r.raw).map(norm).filter(Boolean).sort().join("|");
          return rParts.length > 0 && rParts === wParts;
        });
      }
      if (winnerIdx < 0) errors.push(`Vencedor "${winnerLine}" não corresponde aos jogadores do bloco.`);
    } else if (resolved.length === 2) {
      if (resolved[0].score !== resolved[1].score) {
        // Quando "menor pontuação vence" (ex.: dominó), o vencedor automático
        // é o de menor pontuação. Caso contrário, é o de maior.
        if (lowerWins) {
          winnerIdx = resolved[0].score < resolved[1].score ? 0 : 1;
        } else {
          winnerIdx = resolved[0].score > resolved[1].score ? 0 : 1;
        }
      } else {
        errors.push("Vencedor não informado e pontuações empatadas.");
      }
    }

    // Desistências identificadas no bloco
    const desistIdx = new Set<number>();
    for (const dn of block.desist || []) {
      if (!dn) continue;
      let idx = resolved.findIndex((r) => norm(r.raw) === norm(dn));
      if (idx < 0) {
        const c = candidatesFor(dn, players, teamTokens);
        if (c.length === 1) idx = resolved.findIndex((r) => r.player?.id === c[0].id);
      }
      if (idx >= 0) desistIdx.add(idx);
    }
    if (desistIdx.size === 1 && resolved.length === 2) {
      const di = Array.from(desistIdx)[0];
      winnerIdx = di === 0 ? 1 : 0;
    }

    const grupo = resolved.find((r) => r.player?.grupo)?.player?.grupo || undefined;

    results.push({
      players: resolved.map((r, i) => ({
        rawName: r.raw,
        playerId: r.player?.id,
        playerName: r.player ? (r.player.is_team ? r.player.nome_completo : (r.player.nick_playroom || r.player.nome_completo)) : r.raw,
        pontosMesa: r.score,
        pontosJogo: winnerIdx === i ? 3 : 0,
        penalidade: desistIdx.has(i) ? "Desistente" : undefined,
      })),
      winnerRawName: winnerLine,
      grupo: grupo || undefined,
      data: block.data,
      horario: block.horario,
      errors,
    });
  }


  return results;
}

