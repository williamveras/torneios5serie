import MatchSearchBar from "@/components/MatchSearchBar";
import { matchSearch, type SearchMembers } from "@/lib/matchSearch";
import { brasiliaDateTime, BRASILIA_TIME_ZONE } from "@/lib/brasiliaTime";
import AutomaticSchedule, { ScheduleOptionsFields, validScheduleOptions } from "./AutomaticSchedule";
import { useEffect, useMemo, useState } from "react";
import { getPlayerDisplayName, getPlayerNickForStandings } from "@/lib/playerDisplay";
import { fetchAllMatchResults, fetchCalendarRows } from "@/lib/fetchAll";
import { computeQualifiers, computePhaseWinnerIds, isOutOfTournament } from "@/lib/qualifiers";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Shuffle, Trash2, CalendarPlus, Wand2, Save, RefreshCw, Clock, X, Download, FileSpreadsheet, FileText } from "lucide-react";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { FASES, type Fase } from "@/lib/constants";
import { getActivePublicPhase } from "@/lib/phase";
import { useMainFases } from "@/hooks/useMainFases";
import { useAuth } from "@/hooks/useAuth";
import type { Tables } from "@/integrations/supabase/types";

type ScheduledDraw = Tables<"scheduled_draws">;

type Player = Tables<"players">;
type Matchup = Tables<"matchups">;

type Mode = "por_grupo" | "geral";

interface DraftMatch {
  player1_id: string;
  player2_id: string | null; // null = BYE
  grupo: string;
  rodada?: number;
}

interface Props {
  tournamentId: string;
  onScheduleMatchup: (player1Id: string, player2Id: string, grupo: string, rodada?: number | null) => void;
  onReallocateSchedule?: (scheduleId: string) => void;
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Round-robin (circle method). Returns rounds; each round is array of [p1, p2] pairs.
// If odd count, a null is added to represent BYE.
function roundRobin(playerIds: string[]): Array<Array<[string, string | null]>> {
  const ids: (string | null)[] = [...playerIds];
  if (ids.length % 2 === 1) ids.push(null);
  const n = ids.length;
  const rounds: Array<Array<[string, string | null]>> = [];
  const fixed = ids[0];
  let rotating = ids.slice(1);
  for (let r = 0; r < n - 1; r++) {
    const round: Array<[string, string | null]> = [];
    const arrangement = [fixed, ...rotating];
    for (let i = 0; i < n / 2; i++) {
      const a = arrangement[i];
      const b = arrangement[n - 1 - i];
      if (a !== null && b !== null) round.push([a, b]);
      else if (a !== null) round.push([a, null]);
      else if (b !== null) round.push([b, null]);
    }
    rounds.push(round);
    rotating = [rotating[rotating.length - 1], ...rotating.slice(0, -1)];
  }
  return rounds;
}

export default function MatchupsTab({ tournamentId, onScheduleMatchup, onReallocateSchedule }: Props) {
  const mainFases = useMainFases(tournamentId);
  const { user } = useAuth();
  const [query, setQuery] = useState("");
  const [members, setMembers] = useState<SearchMembers>({});
  const [players, setPlayers] = useState<Player[]>([]);
  const [matchups, setMatchups] = useState<Matchup[]>([]);
  const [scheduledDraws, setScheduledDraws] = useState<ScheduledDraw[]>([]);
  const [phaseStatuses, setPhaseStatuses] = useState<Array<{ fase: string; status: string }>>([]);
  const [groupResults, setGroupResults] = useState<any[]>([]);
  const [qualifierOpts, setQualifierOpts] = useState<any>({});
  const [lowerWins, setLowerWins] = useState(false);
  const [criteria, setCriteria] = useState<string[] | null>(null);
  const [h2hFirst, setH2hFirst] = useState(false);
  const [fase, setFase] = useState<Fase>("Fase de Grupos");
  const [userPickedFase, setUserPickedFase] = useState(false);
  const [mode, setMode] = useState<Mode>("por_grupo");
  const [rodadaGeral, setRodadaGeral] = useState("");
  const [drafts, setDrafts] = useState<DraftMatch[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState<{ existingCount: number } | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [drawDate, setDrawDate] = useState("");
  const [drawTime, setDrawTime] = useState("");
  const [drawRodada, setDrawRodada] = useState("");
  const [schedulingDraw, setSchedulingDraw] = useState(false);
  const [autoScheduleDraw, setAutoScheduleDraw] = useState(false);
  const [drawMatchOptions, setDrawMatchOptions] = useState({ startDate: "", dailyLimit: "4" });
  const [schedules, setSchedules] = useState<Array<{ id: string; player1_id: string; player2_id: string; grupo: string; data_partida: string | null; horario: string | null; observacao: string | null; rodada: number | null; matchup_id: string | null }>>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [deletingRound, setDeletingRound] = useState<{ fase: string; rodada: number | null; count: number; label: string } | null>(null);
  const [deletingRoundLoading, setDeletingRoundLoading] = useState(false);
  const [exportFormat, setExportFormat] = useState<"xlsx" | "txt">("xlsx");
  const [exportFields, setExportFields] = useState<Record<string, boolean>>({
    fase: true, rodada: true, grupo: true, player1: true, player2: true, data: true, horario: true, observacao: false,
  });

  useEffect(() => {
    fetchPlayers();
    fetchMatchups();
    fetchScheduledDraws();
    fetchPhaseStatuses();
    fetchSchedules();
    fetchQualifierContext();
    const timer = window.setInterval(() => {
      fetchScheduledDraws(); fetchMatchups(); fetchPhaseStatuses(); fetchPlayers(); fetchSchedules();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [tournamentId]);

  async function fetchQualifierContext() {
    const [res, t] = await Promise.all([
      fetchAllMatchResults(tournamentId),
      supabase.from("tournaments").select("*").eq("id", tournamentId).maybeSingle(),
    ]);
    setGroupResults((res || []).filter((r: any) => r.fase === "Fase de Grupos"));
    const td = t.data as any;
    if (td) {
      setLowerWins(td.lower_score_wins === true);
      setH2hFirst(td.h2h_before_mesa === true);
        setCriteria(td.tie_breaker_order ?? null);
      const opts: any = {};
      if (td.direct_per_group != null) opts.directPerGroup = td.direct_per_group;
      if (td.repescagem_enabled === false) opts.repescagemTotal = 0;
      else if (td.repescagem_total != null) opts.repescagemTotal = td.repescagem_total;
      opts.mode = (td.repescagem_mode as any) ?? "ranking";
      if (td.repescagem_playoff_size != null) opts.playoffSize = td.repescagem_playoff_size;
      if (td.bye_rank_position != null) opts.byePosition = td.bye_rank_position;
      if (td.bye_rank_total != null) opts.byeTotal = td.bye_rank_total;
      setQualifierOpts(opts);
    }
  }

  useEffect(() => {
    if (userPickedFase) return;
    setFase(getActivePublicPhase(phaseStatuses, mainFases) as Fase);
  }, [phaseStatuses, userPickedFase, mainFases]);

  // Auto-adjust mode when fase changes
  useEffect(() => {
    if (fase === "Fase de Grupos") setMode("por_grupo");
    else setMode("geral");
  }, [fase]);

  async function fetchPlayers() {
    const { data } = await supabase
      .from("players")
      .select("*")
      .eq("tournament_id", tournamentId)
      .order("nome_completo");
    if (!data) return;
    setPlayers(data);
    if (!data.some(p => p.is_team)) return;
    const { data: rows, error } = await supabase.from("team_members")
      .select("team_id, member_nick, players!inner(tournament_id)")
      .eq("players.tournament_id", tournamentId);
    if (error) return;
    const index: SearchMembers = {};
    for (const row of rows ?? []) (index[row.team_id] ??= []).push({ nick: row.member_nick });
    setMembers(index);
  }

  async function fetchMatchups() {
    const { data, error } = await fetchCalendarRows("matchups", tournamentId);
    if (error) toast.error("Não foi possível carregar os confrontos.");
    else setMatchups(data);
  }

  async function fetchScheduledDraws() {
    const { data } = await supabase
      .from("scheduled_draws")
      .select("*")
      .eq("tournament_id", tournamentId)
      .order("scheduled_at", { ascending: true });
    if (data) setScheduledDraws(data);
  }

  async function fetchPhaseStatuses() {
    const { data } = await supabase
      .from("phase_status")
      .select("fase,status")
      .eq("tournament_id", tournamentId);
    if (data) setPhaseStatuses(data);
  }

  async function fetchSchedules() {
    const { data, error } = await fetchCalendarRows("match_schedule", tournamentId);
    if (error) toast.error("Não foi possível carregar a agenda.");
    else setSchedules(data);
  }

  const calendar = useMemo(() => {
    const linked = new Map<string, typeof schedules[number]>();
    const legacy = [];
    for (const s of schedules) {
      if (!s.matchup_id) legacy.push(s);
      else if (!linked.has(s.matchup_id)) linked.set(s.matchup_id, s);
    }
    return { linked, legacy };
  }, [schedules]);

  function findSchedule(p1: string, p2: string, grupo: string, rodada: number | null, matchupId: string) {
    return calendar.linked.get(matchupId) ?? calendar.legacy.find(s =>
      s.grupo === grupo && (s.rodada == null || s.rodada === rodada) &&
      ((s.player1_id === p1 && s.player2_id === p2) || (s.player1_id === p2 && s.player2_id === p1)));
  }

  function formatScheduleWhen(s: { data_partida: string | null; horario: string | null; observacao: string | null }) {
    const parts: string[] = [];
    if (s.data_partida) {
      const [y, m, d] = s.data_partida.split("-");
      parts.push(`${d}/${m}`);
    }
    if (s.horario) parts.push(s.horario.slice(0, 5));
    if (!parts.length && s.observacao) return s.observacao;
    return parts.join(" às ") || "—";
  }

  async function scheduleDraw() {
    if (!drawDate || !drawTime) {
      toast.error("Informe data e horário para o sorteio.");
      return;
    }
    if (mode === "por_grupo" && !hasGroups) {
      toast.error("Defina os grupos dos jogadores antes de agendar o sorteio por grupo.");
      return;
    }
    // Draw and game dates always use Brasília, regardless of the administrator browser.
    const when = brasiliaDateTime(drawDate, drawTime);
    if (autoScheduleDraw && (!validScheduleOptions(drawMatchOptions) || drawMatchOptions.startDate < drawDate)) {
      toast.error("Informe o limite diário e uma data inicial dos jogos igual ou posterior à data do sorteio."); return;
    }
    if (!when) {
      toast.error("Data ou horário inválido.");
      return;
    }
    if (when.getTime() <= Date.now()) {
      toast.error("O horário deve ser no futuro.");
      return;
    }
    const thirdPlacePool = fase === "Disputa de 3º Lugar" ? await loadDrawPlayers() : null;
    if (fase === "Disputa de 3º Lugar" && thirdPlacePool?.length !== 2) {
      toast.error("Registre os resultados das duas semifinais antes de agendar o terceiro lugar."); return;
    }
    setSchedulingDraw(true);
    let rodadaNum: number | null = null;
    if (drawRodada.trim()) {
      const n = parseInt(drawRodada.trim(), 10);
      if (isNaN(n) || n < 1) {
        setSchedulingDraw(false);
        toast.error("Rodada inválida.");
        return;
      }
      rodadaNum = n;
    }
    const { error } = await supabase.from("scheduled_draws").insert({
      tournament_id: tournamentId,
      fase,
      mode,
      scheduled_at: when.toISOString(),
      match_start_date: autoScheduleDraw ? drawMatchOptions.startDate : null,
      matches_per_day: autoScheduleDraw ? Number(drawMatchOptions.dailyLimit) : null,
      created_by: user?.id ?? null,
      rodada: rodadaNum,
      player_pool: thirdPlacePool ? thirdPlacePool.map(p => p.id) : fase === "Repescagem" && repescagemPool.length > 1 ? repescagemPool.map((p) => p.id) : null,
    } as any);
    setSchedulingDraw(false);
    if (error) {
      toast.error("Erro ao agendar sorteio: " + error.message);
      return;
    }
    toast.success("Sorteio agendado! Os confrontos serão publicados automaticamente após o sorteio.");
    setDrawDate("");
    setDrawTime("");
    setDrawRodada("");
    fetchScheduledDraws();
  }

  async function cancelScheduledDraw(id: string) {
    const { error } = await supabase
      .from("scheduled_draws")
      .update({ status: "cancelled" })
      .eq("id", id);
    if (error) toast.error("Erro ao cancelar: " + error.message);
    else {
      toast.success("Sorteio cancelado.");
      fetchScheduledDraws();
    }
  }

  function getPlayerName(id: string) {
    const p = players.find((p) => p.id === id) as any;
    return getPlayerDisplayName(p, "—");
  }

  // Pool exato da Repescagem: apenas quem caiu na fase extra na classificação.
  const repescagemPool = useMemo(() => {
    if (groupResults.length === 0) return [] as Player[];
    const nameOf = (id: string) => getPlayerDisplayName(players.find((p) => p.id === id) as any, "—");
    const nickOf = (id: string) => getPlayerNickForStandings(players.find((p) => p.id === id) as any);
    const q = computeQualifiers(groupResults, nameOf, nickOf, { ...qualifierOpts, lowerWins, h2hFirst, criteria });
    const ids = new Set(q.playoff.map((r) => r.playerId));
    return players.filter((p) => ids.has(p.id) && !p.eliminado);
  }, [groupResults, players, qualifierOpts, lowerWins, h2hFirst, criteria]);

  const hasGroups = players.some((p) => p.grupo);
  const canPorGrupo = fase === "Fase de Grupos" && hasGroups;

  async function loadDrawPlayers(): Promise<Player[] | null> {
    const {data, error} = await (supabase as any).rpc("get_draw_players", {tid: tournamentId, phase: fase});
    if (error) { toast.error(error.message); return null; }
    return data || [];
  }

  async function generate() {
    let activePlayers = await loadDrawPlayers();
    if (!activePlayers) return;
    if (fase !== "Fase de Grupos" && activePlayers.length % 2 !== 0) {
      toast.error("Número ímpar de classificados. Revise as vagas antes de sortear."); return;
    }
    if (activePlayers.length < 2) {
      toast.error("É necessário ter pelo menos 2 jogadores ativos (não eliminados).");
      return;
    }

    const newDrafts: DraftMatch[] = [];

    if (mode === "por_grupo") {
      if (!activePlayers.some((p) => p.grupo)) {
        toast.error("Defina os grupos dos jogadores na aba Participantes antes de gerar.");
        return;
      }
      const byGroup = new Map<string, Player[]>();
      activePlayers.forEach((p) => {
        if (!p.grupo) return;
        const list = byGroup.get(p.grupo) || [];
        list.push(p);
        byGroup.set(p.grupo, list);
      });
      const sortedGroups = [...byGroup.keys()].sort((a, b) => Number(a) - Number(b));
      for (const g of sortedGroups) {
        const list = shuffle(byGroup.get(g)!);
        const rounds = roundRobin(list.map((p) => p.id));
        rounds.forEach((round, idx) => {
          round.forEach(([a, b]) => {
            newDrafts.push({ player1_id: a, player2_id: b, grupo: g, rodada: idx + 1 });
          });
        });
      }
    } else {
      // geral: pares aleatórios entre jogadores ativos
      const shuffled = shuffle(activePlayers.map((p) => p.id));
      const grupoLabel = fase === "Fase de Grupos" ? "Geral" : fase;
      const rodadaNum = rodadaGeral.trim() ? parseInt(rodadaGeral.trim(), 10) : undefined;
      if (rodadaGeral.trim() && (rodadaNum === undefined || isNaN(rodadaNum) || rodadaNum < 1)) {
        toast.error("Rodada inválida.");
        return;
      }
      for (let i = 0; i < shuffled.length; i += 2) {
        const a = shuffled[i];
        const b = shuffled[i + 1] ?? null;
        newDrafts.push({ player1_id: a, player2_id: b, grupo: grupoLabel, rodada: rodadaNum });
      }
    }

    setDrafts(newDrafts);
    const valid = newDrafts.filter((d) => d.player2_id).length;
    const byes = newDrafts.length - valid;
    toast.success(`${valid} confronto(s) na prévia${byes ? ` (${byes} BYE)` : ""}. Clique em “Salvar e publicar confrontos” para concluir.`);
  }

  function removeDraft(idx: number) {
    setDrafts((d) => d.filter((_, i) => i !== idx));
  }

  async function trySave() {
    const existing = matchups.filter((m) => m.fase === fase);
    if (existing.length > 0) {
      setConfirmReplace({ existingCount: existing.length });
      return;
    }
    await persistDrafts(false);
  }

  async function persistDrafts(replace: boolean) {
    const valid = drafts.filter((d) => d.player2_id);
    if (valid.length === 0) {
      toast.error("Nenhum confronto válido para salvar.");
      return;
    }
    setSaving(true);
    const rows = valid.map((d) => ({
      tournament_id: tournamentId,
      fase,
      grupo: d.grupo,
      player1_id: d.player1_id,
      player2_id: d.player2_id!,
      rodada: d.rodada ?? null,
    }));
    const { error } = await (supabase as any).rpc("save_matchup_draw", {tid: tournamentId, phase: fase, rows, replace_existing: replace});
    setSaving(false);
    setConfirmReplace(null);
    if (error) {
      toast.error("Erro ao salvar: " + error.message);
    } else {
      toast.success(`${rows.length} confronto(s) salvo(s) e publicado(s)!`);
      setDrafts([]);
      fetchMatchups();
    }
  }

  async function deleteMatchup() {
    if (!deleteId) return;
    const { error } = await supabase.from("matchups").delete().eq("id", deleteId);
    if (error) toast.error("Erro ao remover: " + error.message);
    else {
      toast.success("Confronto removido.");
      fetchMatchups();
    }
    setDeleteId(null);
  }

  async function deleteRound() {
    if (!deletingRound) return;
    setDeletingRoundLoading(true);
    let q = supabase
      .from("matchups")
      .delete()
      .eq("tournament_id", tournamentId)
      .eq("fase", deletingRound.fase);
    q = deletingRound.rodada == null
      ? q.is("rodada", null)
      : q.eq("rodada", deletingRound.rodada);
    const { error } = await q;
    setDeletingRoundLoading(false);
    if (error) {
      toast.error("Erro ao apagar rodada: " + error.message);
      return;
    }
    toast.success(`${deletingRound.label} apagada (${deletingRound.count} confronto(s))`);
    setDeletingRound(null);
    fetchMatchups();
  }

  async function togglePublish(faseName: string, rodada: number | null, publish: boolean) {
    let q = supabase
      .from("matchups")
      .update({ published: publish } as any)
      .eq("tournament_id", tournamentId)
      .eq("fase", faseName);
    q = rodada == null ? q.is("rodada", null) : q.eq("rodada", rodada);
    const { data, error } = await (q.select("id") as any);
    if (error) {
      toast.error("Erro ao atualizar publicação: " + error.message);
      return;
    }
    const n = (data as any[])?.length ?? 0;
    if (n === 0) {
      toast.warning("Nenhum confronto foi alterado", {
        description: "Não existem confrontos gerados para essa rodada/fase.",
      });
      return;
    }
    toast.success(publish ? `Publicado! (${n} confronto(s))` : `Despublicado. (${n} confronto(s))`);
    fetchMatchups();
  }

  // Keep the original table numbers even when earlier matches are filtered out.
  const matches = useMemo(() => matchSearch(query, players, members), [query, players, members]);
  const savedFasesToShow = fase === "Final" ? [fase, "Disputa de 3º Lugar"] : [fase];
  const savedLists = savedFasesToShow.map(f => {
    const isGroupFase = f === "Fase de Grupos";
    const list = matchups.filter(m => m.fase === f);
    if (!isGroupFase) list.sort((a, b) => (a.mesa_numero ?? 0) - (b.mesa_numero ?? 0) || a.created_at.localeCompare(b.created_at));
    const visible = list.map((m, i) => ({ ...m, mesa: isGroupFase ? undefined : m.mesa_numero ?? i + 1 }))
      .filter(m => {
        if (!query) return true;
        const sch = findSchedule(m.player1_id, m.player2_id, m.grupo, m.rodada, m.id);
        return matches({ ...m, grupo: isGroupFase ? m.grupo : undefined, rodada: isGroupFase ? m.rodada : null,
          data_partida: sch?.data_partida, horario: sch?.horario });
      });
    return { f, isGroupFase, visible };
  }).filter(section => section.visible.length > 0);

  const EXPORT_FIELDS: Array<{ key: string; label: string }> = [
    { key: "fase", label: "Fase" },
    { key: "rodada", label: "Rodada" },
    { key: "grupo", label: "Grupo" },
    { key: "player1", label: "Jogador 1" },
    { key: "player2", label: "Jogador 2" },
    { key: "data", label: "Data" },
    { key: "horario", label: "Horário" },
    { key: "observacao", label: "Observação" },
  ];

  const openExportDialog = (format: "xlsx" | "txt") => {
    if (matchups.length === 0) { toast.info("Nenhum confronto para exportar"); return; }
    setExportFormat(format);
    setExportOpen(true);
  };

  const safeName = (tournamentId || "torneio").slice(0, 8);

  const runExport = () => {
    const fields = EXPORT_FIELDS.filter((f) => exportFields[f.key]);
    if (fields.length === 0) { toast.error("Selecione ao menos um campo"); return; }

    // Group by rodada (across selected fase view — use all matchups)
    const byRound = new Map<string, Matchup[]>();
    matchups.forEach((m) => {
      const key = m.rodada != null ? String(m.rodada) : "Sem rodada";
      const arr = byRound.get(key) || [];
      arr.push(m);
      byRound.set(key, arr);
    });
    const roundKeys = [...byRound.keys()].sort((a, b) => {
      if (a === "Sem rodada") return 1;
      if (b === "Sem rodada") return -1;
      return Number(a) - Number(b);
    });

    const buildRow = (m: Matchup): Record<string, string> => {
      const sch = findSchedule(m.player1_id, m.player2_id, m.grupo, m.rodada, m.id);
      const row: Record<string, string> = {};
      for (const f of fields) {
        switch (f.key) {
          case "fase": row[f.label] = m.fase; break;
          case "rodada": row[f.label] = m.rodada != null ? String(m.rodada) : ""; break;
          case "grupo": row[f.label] = m.grupo; break;
          case "player1": row[f.label] = getPlayerName(m.player1_id); break;
          case "player2": row[f.label] = getPlayerName(m.player2_id); break;
          case "data": {
            if (sch?.data_partida) {
              const [y, mo, d] = sch.data_partida.split("-");
              row[f.label] = `${d}/${mo}/${y}`;
            } else row[f.label] = "";
            break;
          }
          case "horario": row[f.label] = sch?.horario ? sch.horario.slice(0, 5) : ""; break;
          case "observacao": row[f.label] = sch?.observacao || ""; break;
        }
      }
      return row;
    };

    if (exportFormat === "xlsx") {
      const wb = XLSX.utils.book_new();
      for (const rk of roundKeys) {
        const list = byRound.get(rk)!.slice().sort((a, b) => {
          const na = Number(a.grupo), nb = Number(b.grupo);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.grupo.localeCompare(b.grupo);
        });
        const rows = list.map(buildRow);
        const ws = XLSX.utils.json_to_sheet(rows);
        const sheetName = (rk === "Sem rodada" ? "Sem rodada" : `Rodada ${rk}`).slice(0, 31);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
      }
      XLSX.writeFile(wb, `confrontos-${safeName}.xlsx`);
    } else {
      const lines: string[] = [];
      for (const rk of roundKeys) {
        lines.push(rk === "Sem rodada" ? "Sem rodada" : `Rodada ${rk}`);
        lines.push("");
        const list = byRound.get(rk)!.slice().sort((a, b) => {
          const na = Number(a.grupo), nb = Number(b.grupo);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.grupo.localeCompare(b.grupo);
        });
        // sub-group by grupo
        const byG = new Map<string, Matchup[]>();
        list.forEach((m) => {
          const arr = byG.get(m.grupo) || [];
          arr.push(m);
          byG.set(m.grupo, arr);
        });
        for (const g of byG.keys()) {
          const isNumeric = !isNaN(Number(g));
          lines.push(isNumeric ? `Grupo ${g}:` : `${g}:`);
          for (const m of byG.get(g)!) {
            const row = buildRow(m);
            const parts: string[] = [];
            const p1 = row["Jogador 1"];
            const p2 = row["Jogador 2"];
            if (p1 && p2) parts.push(`${p1} x ${p2}`);
            else parts.push([p1, p2].filter(Boolean).join(" "));
            const when: string[] = [];
            if (row["Data"]) when.push(row["Data"]);
            if (row["Horário"]) when.push(row["Horário"]);
            if (when.length) parts.push(when.join(" "));
            if (row["Observação"]) parts.push(row["Observação"]);
            lines.push(parts.filter(Boolean).join(" — "));
          }
          lines.push("");
        }
      }
      const content = lines.join("\n");
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `confrontos-${safeName}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    }
    setExportOpen(false);
    toast.success("Exportação concluída");
  };

  return (
    <div className="space-y-6">
      {/* Generator */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Wand2 className="h-5 w-5" /> Gerar Confrontos
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="matchup-fase">Fase</Label>
              <Select value={fase} onValueChange={(v) => { setFase(v as Fase); setUserPickedFase(true); }}>
                <SelectTrigger id="matchup-fase"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {FASES.filter(f => !mainFases || mainFases.includes(f) || f === "Disputa de 3º Lugar" || matchups.some(m => m.fase === f)).map((f) => (
                    <SelectItem key={f} value={f}>{f}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Modo de sorteio</Label>
              <RadioGroup value={mode} onValueChange={(v) => setMode(v as Mode)} className="flex gap-4 pt-2">
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="mode-por-grupo" value="por_grupo" disabled={!canPorGrupo} />
                  <Label htmlFor="mode-por-grupo" className={!canPorGrupo ? "text-muted-foreground" : ""}>
                    Por grupo
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="mode-geral" value="geral" />
                  <Label htmlFor="mode-geral">Geral (sorteio entre todos)</Label>
                </div>
              </RadioGroup>
            </div>
          </div>

          {fase === "Repescagem" && (
            <p className="text-xs text-muted-foreground">
              {repescagemPool.length > 1
                ? `O sorteio usará apenas os ${repescagemPool.length} participantes da repescagem (conforme a aba Classificados).`
                : "Nenhum participante de repescagem identificado na classificação da fase de grupos."}
            </p>
          )}

          {mode === "por_grupo" && !hasGroups && (
            <p className="text-xs text-destructive">
              Nenhum grupo definido. Vá em Participantes → Sortear Grupos antes de gerar.
            </p>
          )}

          {(() => {
            const EXPECTED: Record<string, number> = {
              "16 Avos": 32,
              "Oitavas de Final": 16,
              "Quartas de Final": 8,
              "Semifinal": 4,
              "Final": 2,
            };
            const expected = EXPECTED[fase];
            if (!expected || fase === "Fase de Grupos") return null;
            const active = players.filter((p) => !p.eliminado).length;
            if (active === expected) {
              return (
                <p className="text-xs text-green-700 dark:text-green-400">
                  ✔ {fase} requer {expected} jogadores e você tem {active} ativos.
                </p>
              );
            }
            return (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                ⚠ {fase} requer normalmente {expected} jogadores, mas há {active} ativos no torneio.
                {active > expected && " Considere usar a fase anterior, ou conferir quem ainda não foi eliminado."}
                {active < expected && " Faltam jogadores — verifique se sobrou alguém sem confronto ou avance para a próxima fase nomeada."}
              </p>
            );
          })()}


          {mode === "geral" && (
            <div className="max-w-xs">
              <Label htmlFor="matchup-rodada-geral">Rodada (opcional)</Label>
              <Input
                id="matchup-rodada-geral"
                type="number"
                min={1}
                placeholder="Deixe em branco se for rodada única"
                value={rodadaGeral}
                onChange={(e) => setRodadaGeral(e.target.value)}
              />
              <p className="text-xs text-muted-foreground mt-1">
                No modo "Por grupo", a rodada é definida automaticamente pelo round-robin.
              </p>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button onClick={generate}>
              <Shuffle className="h-4 w-4 mr-1" /> Gerar Confrontos
            </Button>
            {drafts.length > 0 && (
              <>
                <Button variant="outline" onClick={generate}>
                  <RefreshCw className="h-4 w-4 mr-1" /> Embaralhar novamente
                </Button>
                <Button variant="default" onClick={trySave} disabled={saving}>
                  <Save className="h-4 w-4 mr-1" /> {saving ? "Salvando..." : "Salvar e publicar confrontos"}
                </Button>
                <Button variant="ghost" onClick={() => setDrafts([])}>Descartar</Button>
              </>
            )}
          </div>

          {/* Scheduled draw */}
          <div className="pt-3 border-t space-y-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              <p className="text-sm font-medium">Agendar sorteio automático</p>
            </div>
            <p className="text-xs text-muted-foreground">
              O sistema realizará o sorteio automaticamente na data e horário informados. Se informar uma rodada, somente os confrontos daquela rodada serão gerados — sem repetir nenhum confronto já existente em outras rodadas da mesma fase de grupos. Sem rodada, gera o calendário da fase. Confrontos existentes não serão substituídos.
            </p>
            <div className="flex flex-wrap gap-2 items-end">
              <div>
                <Label htmlFor="draw-date" className="text-xs">Data</Label>
                <Input id="draw-date" type="date" value={drawDate} onChange={(e) => setDrawDate(e.target.value)} className="w-40" />
              </div>
              <div>
                <Label htmlFor="draw-time" className="text-xs">Horário de Brasília</Label>
                <Input id="draw-time" type="time" value={drawTime} onChange={(e) => setDrawTime(e.target.value)} className="w-32" />
              </div>
              <div>
                <Label htmlFor="draw-rodada" className="text-xs">Rodada (opcional)</Label>
                <Input id="draw-rodada" type="number" min={1} placeholder="Ex: 2" value={drawRodada} onChange={(e) => setDrawRodada(e.target.value)} className="w-28" />
              </div>
              <Button variant="secondary" onClick={scheduleDraw} disabled={schedulingDraw}>
                <Clock className="h-4 w-4 mr-1" /> {schedulingDraw ? "Agendando..." : "Agendar sorteio"}
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            <label className="flex items-center gap-2"><Checkbox checked={autoScheduleDraw} onCheckedChange={v => setAutoScheduleDraw(v === true)} />Programar os horários das partidas após o sorteio</label>
            {autoScheduleDraw && <><ScheduleOptionsFields prefix="draw-matches" value={drawMatchOptions} onChange={setDrawMatchOptions} /><p className="text-sm text-muted-foreground">Os jogos serão programados após o sorteio, até as 22h de Brasília. Na fase de grupos, o total diário pode aumentar para encaixar um jogo de cada grupo com partidas pendentes e horário disponível, com até 4 jogos por grupo por dia. Você poderá realocar depois.</p></>}
          </div>

          {/* Pending scheduled draws */}
          {scheduledDraws.filter((s) => s.status === "pending" || s.status === "failed").length > 0 && (
            <div className="space-y-2 pt-2 border-t">
              <p className="text-sm font-medium">Sorteios agendados e avisos</p>
              {scheduledDraws.filter((s) => s.status === "pending" || s.status === "failed").map((s) => {
                const dt = new Date(s.scheduled_at);
                return (
                  <div key={s.id} className="flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2 text-sm">
                    <span>
                      <strong>{s.fase}</strong>{(s as any).rodada != null ? ` · Rodada ${(s as any).rodada}` : ""} — {s.mode === "geral" ? "Geral" : "Por grupo"} · {dt.toLocaleDateString("pt-BR", { timeZone: BRASILIA_TIME_ZONE })} às {dt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: BRASILIA_TIME_ZONE })}
                      {(s as any).match_start_date && <span className="block text-muted-foreground">Jogos a partir de {String((s as any).match_start_date).split("-").reverse().join("/")} · máximo de {(s as any).matches_per_day} por dia · Brasília</span>}
                      {s.status === "failed" && <span role="alert" className="block text-destructive mt-1">
                        Sorteio não realizado: {s.error_message || "Revise os dados e agende novamente."}
                      </span>}
                    </span>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => cancelScheduledDraw(s.id)} aria-label="Cancelar">
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Drafts preview */}
          {drafts.length > 0 && (
            <div className="space-y-3 pt-2 border-t">
              <p className="text-sm font-medium">Pré-visualização ({drafts.filter(d => d.player2_id).length} confrontos)</p>
              {(() => {
                const isGroupFase = fase === "Fase de Grupos";
                if (!isGroupFase) {
                  // Mata-mata: render as Mesa N list, ignore group sub-header
                  const valid = drafts.filter((d) => d.player2_id);
                  return (
                    <div className="rounded-md border p-3 bg-muted/30 space-y-1">
                      {valid.map((d, i) => {
                        const idx = drafts.indexOf(d);
                        return (
                          <div key={idx} className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground w-16 shrink-0">Mesa {i + 1}</span>
                            <div className="flex-1">
                              <DraftRow d={d} idx={idx} getPlayerName={getPlayerName} onRemove={removeDraft} />
                            </div>
                          </div>
                        );
                      })}
                      {drafts.filter((d) => !d.player2_id).map((d) => {
                        const idx = drafts.indexOf(d);
                        return (
                          <div key={idx} className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground w-16 shrink-0">BYE</span>
                            <div className="flex-1">
                              <DraftRow d={d} idx={idx} getPlayerName={getPlayerName} onRemove={removeDraft} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                }
                const byGroup = new Map<string, Array<{ d: DraftMatch; idx: number }>>();
                drafts.forEach((d, idx) => {
                  const list = byGroup.get(d.grupo) || [];
                  list.push({ d, idx });
                  byGroup.set(d.grupo, list);
                });
                const groups = [...byGroup.keys()].sort();
                return groups.map((g) => {
                  const items = byGroup.get(g)!;
                  const byRound = new Map<number, Array<{ d: DraftMatch; idx: number }>>();
                  const noRound: Array<{ d: DraftMatch; idx: number }> = [];
                  items.forEach((it) => {
                    if (it.d.rodada != null) {
                      const list = byRound.get(it.d.rodada) || [];
                      list.push(it);
                      byRound.set(it.d.rodada, list);
                    } else {
                      noRound.push(it);
                    }
                  });
                  const rounds = [...byRound.keys()].sort((a, b) => a - b);
                  return (
                    <div key={g} className="rounded-md border p-3 bg-muted/30">
                      <p className="font-semibold text-sm mb-2">Grupo {g}</p>
                      {rounds.map((r) => (
                        <div key={r} className="mb-2">
                          <p className="text-xs text-muted-foreground mb-1">Rodada {r}</p>
                          <div className="space-y-1">
                            {byRound.get(r)!.map(({ d, idx }) => (
                              <DraftRow key={idx} d={d} idx={idx} getPlayerName={getPlayerName} onRemove={removeDraft} />
                            ))}
                          </div>
                        </div>
                      ))}
                      {noRound.length > 0 && (
                        <div className="space-y-1">
                          {noRound.map(({ d, idx }) => (
                            <DraftRow key={idx} d={d} idx={idx} getPlayerName={getPlayerName} onRemove={removeDraft} />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </CardContent>
      </Card>

      <AutomaticSchedule key={`${tournamentId}:${fase}`} tournamentId={tournamentId} phase={fase}
        rounds={Array.from(new Set(matchups.filter(m => m.fase === fase && m.rodada != null).map(m => m.rodada!))).sort((a, b) => a - b)}
        onSaved={() => { fetchSchedules(); fetchMatchups(); }} />

      {/* Saved matchups */}
      {matchups.length > 0 && (
        <div className="flex justify-end">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">
                <Download className="h-4 w-4 mr-1" /> Exportar confrontos
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => openExportDialog("xlsx")}>
                <FileSpreadsheet className="h-4 w-4 mr-2" /> Planilha (.xlsx)
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openExportDialog("txt")}>
                <FileText className="h-4 w-4 mr-2" /> Texto (.txt)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      <MatchSearchBar query={query} onSearch={setQuery} count={savedLists.reduce((sum, section) => sum + section.visible.length, 0)} />
      {query && <p className="text-sm text-muted-foreground">Limpe a pesquisa para publicar ou apagar uma rodada ou fase inteira.</p>}
      {savedLists.length === 0 ? (
        query ? null : <p className="text-center text-muted-foreground py-8">Nenhum confronto salvo ainda.</p>
      ) : (
        savedLists.map(({ f, isGroupFase, visible }) => {
          const eliminationList = visible;
          return (
            <Card key={f}>
              <CardHeader>
                <CardTitle className="text-lg">{f}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {!isGroupFase ? (
                  (() => {
                    const allPublished = eliminationList.length > 0 && eliminationList.every((m) => (m as any).published);
                    return (
                      <div className="space-y-2">
                        {!query && eliminationList.length > 0 && (
                          <div className="flex justify-end gap-2">
                            <Button
                              variant={allPublished ? "outline" : "default"}
                              size="sm"
                              onClick={() => togglePublish(f, eliminationList[0].rodada ?? null, !allPublished)}
                            >
                              {allPublished ? "Despublicar confrontos" : "Publicar confrontos"}
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              onClick={() => setDeletingRound({ fase: f, rodada: null, count: eliminationList.length, label: "Mesa" })}
                            >
                              <Trash2 className="h-4 w-4 mr-1" /> Apagar mesa
                            </Button>
                          </div>
                        )}
                        <div className="space-y-1">
                          {eliminationList.map((m) => {
                            const sch = findSchedule(m.player1_id, m.player2_id, m.grupo, m.rodada, m.id);
                            return (
                              <div key={m.id} className="flex items-center justify-between py-1.5 px-3 rounded-md bg-muted/50">
                                <span className="text-sm">
                                  <span className="text-muted-foreground mr-2">Mesa {m.mesa}:</span>
                                  {getPlayerName(m.player1_id)} <span className="text-muted-foreground">vs</span> {getPlayerName(m.player2_id)}
                                  {sch && (
                                    <strong className="ml-2 text-foreground">— {formatScheduleWhen(sch)}</strong>
                                  )}
                                </span>
                                <div className="flex gap-1">
                                  {sch ? (
                                    <Button variant="outline" size="sm" className="h-7" onClick={() => onReallocateSchedule?.(sch.id)}>
                                      <CalendarPlus className="h-3.5 w-3.5 mr-1" /> Realocar
                                    </Button>
                                  ) : (
                                    <Button variant="outline" size="sm" className="h-7" onClick={() => onScheduleMatchup(m.player1_id, m.player2_id, m.fase || f, m.rodada ?? null)}>
                                      <CalendarPlus className="h-3.5 w-3.5 mr-1" /> Agendar partida
                                    </Button>
                                  )}
                                  <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeleteId(m.id)} aria-label="Remover confronto">
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  (() => {
                    // Group by Rodada first, then by Grupo
                    const faseList = visible;
                    const byRound = new Map<number | "_", Matchup[]>();
                    faseList.forEach((m) => {
                      const k = m.rodada ?? "_";
                      const arr = byRound.get(k) || [];
                      arr.push(m);
                      byRound.set(k, arr);
                    });
                    const roundKeys = [...byRound.keys()].sort((a, b) => {
                      if (a === "_") return 1;
                      if (b === "_") return -1;
                      return (a as number) - (b as number);
                    });
                    return roundKeys.map((rk) => {
                      const roundList = byRound.get(rk)!;
                      const roundLabel = rk === "_" ? "Sem rodada" : `Rodada ${rk}`;
                      const rodadaValue = rk === "_" ? null : (rk as number);
                      const allPublished = roundList.every((m) => (m as any).published);
                      // group by grupo within round
                      const byGroup = new Map<string, Matchup[]>();
                      roundList.forEach((m) => {
                        const arr = byGroup.get(m.grupo) || [];
                        arr.push(m);
                        byGroup.set(m.grupo, arr);
                      });
                      const groupKeys = [...byGroup.keys()].sort((a, b) => {
                        const na = Number(a), nb = Number(b);
                        if (!isNaN(na) && !isNaN(nb)) return na - nb;
                        return a.localeCompare(b);
                      });
                      return (
                        <div key={String(rk)} className="border rounded-md p-3 space-y-3">
                          <div className="flex items-center justify-between">
                            <h3 className="font-semibold text-base">{roundLabel}</h3>
                            {!query && <div className="flex gap-2">
                              <Button
                                variant={allPublished ? "outline" : "default"}
                                size="sm"
                                onClick={() => togglePublish(f, rodadaValue, !allPublished)}
                              >
                                {allPublished
                                  ? `Despublicar ${roundLabel.toLowerCase()}`
                                  : `Publicar ${roundLabel.toLowerCase()}`}
                              </Button>
                              <Button
                                variant="destructive"
                                size="sm"
                                onClick={() => setDeletingRound({ fase: f, rodada: rodadaValue, count: roundList.length, label: roundLabel })}
                              >
                                <Trash2 className="h-4 w-4 mr-1" /> Apagar rodada
                              </Button>
                            </div>}
                          </div>
                          {groupKeys.map((g) => (
                            <div key={g}>
                              <h4 className="font-medium text-sm text-muted-foreground mb-2">Grupo {g}</h4>
                              <div className="space-y-1">
                                {byGroup.get(g)!.map((m) => {
                                  const sch = findSchedule(m.player1_id, m.player2_id, m.grupo, m.rodada, m.id);
                                  return (
                                    <div key={m.id} className="flex items-center justify-between py-1.5 px-3 rounded-md bg-muted/50">
                                      <span className="text-sm">
                                        {getPlayerName(m.player1_id)} <span className="text-muted-foreground">vs</span> {getPlayerName(m.player2_id)}
                                        {sch && (
                                          <strong className="ml-2 text-foreground">— {formatScheduleWhen(sch)}</strong>
                                        )}
                                      </span>
                                      <div className="flex gap-1">
                                        {sch ? (
                                          <Button variant="outline" size="sm" className="h-7" onClick={() => onReallocateSchedule?.(sch.id)}>
                                            <CalendarPlus className="h-3.5 w-3.5 mr-1" /> Realocar
                                          </Button>
                                        ) : (
                                          <Button variant="outline" size="sm" className="h-7" onClick={() => onScheduleMatchup(m.player1_id, m.player2_id, m.grupo, m.rodada ?? null)}>
                                            <CalendarPlus className="h-3.5 w-3.5 mr-1" /> Agendar partida
                                          </Button>
                                        )}
                                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeleteId(m.id)} aria-label="Remover confronto">
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    });
                  })()
                )}
              </CardContent>
            </Card>
          );
        })
      )}

      {/* Replace confirmation */}
      <AlertDialog open={!!confirmReplace} onOpenChange={(open) => !open && setConfirmReplace(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Substituir confrontos existentes?</AlertDialogTitle>
            <AlertDialogDescription>
              Já existem <strong>{confirmReplace?.existingCount}</strong> confronto(s) salvos para a fase <strong>{fase}</strong>.
              Você quer substituí-los pelos novos confrontos gerados?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => persistDrafts(true)}>Substituir</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirmation */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover confronto?</AlertDialogTitle>
            <AlertDialogDescription>Esta ação não pode ser desfeita.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={deleteMatchup}>Remover</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete round confirmation */}
      <AlertDialog open={!!deletingRound} onOpenChange={(open) => !open && setDeletingRound(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apagar {deletingRound?.label ?? "rodada"} inteira?</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingRound && (
                `Esta ação removerá ${deletingRound.count} confronto(s) de ${deletingRound.fase}. Não pode ser desfeita.`
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={deleteRound} disabled={deletingRoundLoading}>
              {deletingRoundLoading ? "Apagando..." : "Apagar tudo"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Export dialog */}
      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Exportar confrontos</DialogTitle>
            <DialogDescription>
              Selecione os campos para incluir. Os confrontos serão agrupados por rodada.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-xs mb-2 block">Formato</Label>
              <RadioGroup
                value={exportFormat}
                onValueChange={(v) => setExportFormat(v as "xlsx" | "txt")}
                className="flex gap-4"
              >
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <RadioGroupItem value="xlsx" /> Planilha (.xlsx)
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <RadioGroupItem value="txt" /> Texto (.txt)
                </label>
              </RadioGroup>
            </div>
            <div>
              <Label className="text-xs mb-2 block">Campos</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {EXPORT_FIELDS.map((f) => (
                  <label key={f.key} className="flex items-center gap-2 text-sm cursor-pointer">
                    <Checkbox
                      checked={!!exportFields[f.key]}
                      onCheckedChange={(c) => setExportFields((prev) => ({ ...prev, [f.key]: !!c }))}
                    />
                    {f.label}
                  </label>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExportOpen(false)}>Cancelar</Button>
            <Button onClick={runExport}>
              <Download className="h-4 w-4 mr-1" /> Exportar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DraftRow({
  d,
  idx,
  getPlayerName,
  onRemove,
}: {
  d: DraftMatch;
  idx: number;
  getPlayerName: (id: string) => string;
  onRemove: (idx: number) => void;
}) {
  const isBye = !d.player2_id;
  return (
    <div className={`flex items-center justify-between py-1.5 px-3 rounded-md ${isBye ? "bg-accent/40 border border-dashed" : "bg-background"}`}>
      <span className="text-sm">
        {getPlayerName(d.player1_id)}{" "}
        {isBye ? (
          <span className="text-muted-foreground font-medium">— BYE</span>
        ) : (
          <>
            <span className="text-muted-foreground">vs</span> {getPlayerName(d.player2_id!)}
          </>
        )}
      </span>
      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => onRemove(idx)} aria-label="Remover">
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
