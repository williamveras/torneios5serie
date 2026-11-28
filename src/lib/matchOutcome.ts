import { FASES } from "./constants";

export interface OutcomeMatch {
  fase: string | null; player1_id: string; player2_id: string;
  grupo?: string | null; rodada?: number | null;
}
export interface OutcomeResult {
  player_id: string; fase: string | null; pontos_jogo: number; pontos_mesa: number;
  grupo?: string | null; rodada?: number | null; created_at?: string; id?: string;
}
export function matchOutcome(match: OutcomeMatch, results: OutcomeResult[], lowerWins = false) {
  const phase = match.fase || "Fase de Grupos";
  const candidates = results.filter(r => (r.fase || "Fase de Grupos") === phase &&
    (phase !== "Fase de Grupos" || ((match.grupo == null || r.grupo === match.grupo) && (match.rodada == null || r.rodada === match.rodada))))
    .slice().sort((a,b) => (a.created_at || "").localeCompare(b.created_at || "") || (a.id || "").localeCompare(b.id || ""));
  const a = candidates.filter(r => r.player_id === match.player1_id).at(-1);
  const b = candidates.filter(r => r.player_id === match.player2_id).at(-1);
  if (!a || !b) return { winnerId: null, state: "Aguardando resultado" };
  let difference = a.pontos_jogo - b.pontos_jogo;
  if (!difference) difference = (a.pontos_mesa - b.pontos_mesa) * (lowerWins ? -1 : 1);
  if (!difference) return { winnerId: null, state: "Empate — aguardando definição" };
  return { winnerId: difference > 0 ? match.player1_id : match.player2_id, state: "Finalizada" };
}

export function outcomeLabel(phase: string, winner: boolean, thirdPlace = true) {
  if (phase === "Fase de Grupos" || !(FASES as readonly string[]).includes(phase)) return winner ? "Venceu a partida" : "Perdeu a partida";
  if (phase === "Semifinal") return winner ? "Classificado para a final" : thirdPlace ? "Disputará o terceiro lugar" : "Eliminado";
  if (phase === "Final") return winner ? "Campeão" : "Vice-campeão";
  if (phase === "Disputa de 3º Lugar") return winner ? "Terceiro lugar" : "Quarto lugar";
  return winner ? "Classificado" : "Eliminado";
}
