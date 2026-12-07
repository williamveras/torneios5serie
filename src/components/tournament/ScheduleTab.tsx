import { brasiliaDate } from "@/lib/brasiliaTime";
import { useState, useEffect } from "react";
import { ScheduleTranslationReview } from "./TranslationReview";
import { getPlayerDisplayName } from "@/lib/playerDisplay";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Plus, Trash2, CalendarClock, FileText, ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

import { toast } from "sonner";
import ImportMatchupsDialog from "./ImportMatchupsDialog";
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import type { Tables } from "@/integrations/supabase/types";
import { computeCurrentRound } from "@/lib/rounds";
import { getActivePublicPhase, isGroupPhase, pairKey } from "@/lib/phase";
import { useMainFases } from "@/hooks/useMainFases";


// Parse "DD/MM" or "DD/MM/YYYY" to "YYYY-MM-DD". Returns null if invalid.
function parseDateInput(input: string): string | null {
  const trimmed = input.trim();
  const match = trimmed.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (!match) return null;
  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  let year: number;
  if (match[3]) {
    year = parseInt(match[3], 10);
    if (year < 100) year += 2000;
  } else {
    year = Number(brasiliaDate().slice(0, 4));
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function isoToDDMM(iso: string): string {
  const d = parseISO(iso);
  const currentYear = Number(brasiliaDate().slice(0, 4));
  const dd = format(d, "dd/MM");
  return d.getFullYear() === currentYear ? dd : format(d, "dd/MM/yyyy");
}

type Player = Tables<"players">;

interface Schedule {
  id: string;
  matchup_id?: string | null;
  tournament_id: string;
  player1_id: string;
  player2_id: string;
  grupo: string;
  data_partida: string | null;
  horario: string | null;
  observacao: string | null;
  rodada: number | null;
  created_at: string;
}

const NO_DATE_KEY = "__sem_data__";

interface Props {
  tournamentId: string;
  prefillPlayerId?: string | null;
  prefillPlayer2Id?: string | null;
  prefillGrupo?: string | null;
  prefillRodada?: number | null;
  prefillEditScheduleId?: string | null;
  onPrefillConsumed?: () => void;
}

const GRUPOS = Array.from({ length: 30 }, (_, i) => String(i + 1));

export default function ScheduleTab({ tournamentId, prefillPlayerId, prefillPlayer2Id, prefillGrupo, prefillRodada, prefillEditScheduleId, onPrefillConsumed }: Props) {
  const [players, setPlayers] = useState<Player[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [matchups, setMatchups] = useState<{ id?: string; player1_id: string; player2_id: string; rodada: number | null; fase: string | null; published?: boolean; created_at: string }[]>([]);
  const [results, setResults] = useState<{ player_id: string; rodada: number; fase: string | null }[]>([]);
  const [numeroRodadas, setNumeroRodadas] = useState<number | null>(null);
  const [phaseStatuses, setPhaseStatuses] = useState<{ fase: string; status: string }[]>([]);

  const mainFases = useMainFases(tournamentId);

  const [grupo, setGrupo] = useState("");

  const [player1, setPlayer1] = useState("");
  const [player2, setPlayer2] = useState("");
  const [dateInput, setDateInput] = useState("");
  const [horario, setHorario] = useState("");
  const [observacao, setObservacao] = useState("");
  const [rodada, setRodada] = useState("");
  const [loading, setLoading] = useState(false);

  // Edit state
  const [editItem, setEditItem] = useState<Schedule | null>(null);
  const [editGrupo, setEditGrupo] = useState("");
  const [editPlayer1, setEditPlayer1] = useState("");
  const [editPlayer2, setEditPlayer2] = useState("");
  const [editDateInput, setEditDateInput] = useState("");
  const [editHorario, setEditHorario] = useState("");
  const [editObservacao, setEditObservacao] = useState("");
  const [editRodada, setEditRodada] = useState("");

  // Delete state
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // Import dialog state
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    fetchPlayers();
    fetchSchedules();
    fetchMatchups();
    fetchResults();
    fetchTournament();
    fetchPhaseStatuses();
  }, [tournamentId]);

  async function fetchPhaseStatuses() {
    const { data } = await supabase
      .from("phase_status")
      .select("fase, status")
      .eq("tournament_id", tournamentId);
    if (data) setPhaseStatuses(data as any);
  }


  async function fetchMatchups() {
    const { data } = await supabase
      .from("matchups")
      .select("id, player1_id, player2_id, rodada, fase, published, created_at")
      .eq("tournament_id", tournamentId)
      .order("created_at", { ascending: true });
    if (data) setMatchups(data as any);
  }

  async function fetchResults() {
    const { data } = await supabase
      .from("match_results")
      .select("player_id, rodada, fase")
      .eq("tournament_id", tournamentId);
    if (data) setResults(data as any);
  }

  async function fetchTournament() {
    const { data } = await supabase
      .from("tournaments")
      .select("numero_rodadas")
      .eq("id", tournamentId)
      .maybeSingle();
    if (data) setNumeroRodadas((data as any).numero_rodadas ?? null);
  }


  // Pre-fill from PlayersTab or MatchupsTab
  useEffect(() => {
    if ((prefillPlayerId || prefillPlayer2Id || prefillGrupo || prefillRodada != null) && players.length > 0) {
      if (prefillPlayerId) setPlayer1(prefillPlayerId);
      if (prefillPlayer2Id) setPlayer2(prefillPlayer2Id);
      if (prefillGrupo) {
        setGrupo(prefillGrupo);
      } else if (prefillPlayerId) {
        const p = players.find((pl) => pl.id === prefillPlayerId);
        if (p?.grupo) setGrupo(p.grupo);
      }
      if (prefillRodada != null) setRodada(String(prefillRodada));
      onPrefillConsumed?.();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [prefillPlayerId, prefillPlayer2Id, prefillGrupo, prefillRodada, players, onPrefillConsumed]);

  // Pre-fill: open edit dialog for an existing schedule (Realocar)
  useEffect(() => {
    if (prefillEditScheduleId && schedules.length > 0) {
      const s = schedules.find((x) => x.id === prefillEditScheduleId);
      if (s) {
        openEdit(s);
        onPrefillConsumed?.();
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillEditScheduleId, schedules]);

  async function fetchPlayers() {
    const { data } = await supabase
      .from("players")
      .select("*")
      .eq("tournament_id", tournamentId)
      .order("nome_completo");
    if (data) setPlayers(data);
  }

  async function fetchSchedules() {
    const { data } = await supabase
      .from("match_schedule")
      .select("*")
      .eq("tournament_id", tournamentId)
      .order("data_partida")
      .order("horario");
    if (data) setSchedules(data as Schedule[]);
  }

  function getPlayerName(id: string) {
    const p = players.find((p) => p.id === id) as any;
    return getPlayerDisplayName(p, "—");
  }

  // Active phase (used to scope form defaults, import dialog, and listing)
  const activePhase = getActivePublicPhase(phaseStatuses, mainFases ?? undefined);
  const inGroupPhase = isGroupPhase(activePhase);

  // Auto-fill grupo based on selected player (group phase) or fase (mata-mata)
  function autoFillGrupo(playerId: string) {
    if (!inGroupPhase) { setGrupo(activePhase); return; }
    const player = players.find(p => p.id === playerId);
    if (player?.grupo) setGrupo(player.grupo);
  }

  function autoFillEditGrupo(playerId: string) {
    if (!inGroupPhase) { setEditGrupo(activePhase); return; }
    const player = players.find(p => p.id === playerId);
    if (player?.grupo) setEditGrupo(player.grupo);
  }


  async function handleSave() {
    if (!player1 || !player2) {
      toast.error("Selecione os dois jogadores.");
      return;
    }
    if (player1 === player2) {
      toast.error("Selecione dois jogadores diferentes.");
      return;
    }
    const hasDate = !!dateInput.trim();
    const hasTime = !!horario;
    const hasObs = !!observacao.trim();
    if (hasDate !== hasTime) {
      toast.error("Informe data E horário, ou deixe ambos vazios usando observação.");
      return;
    }
    if (!hasDate && !hasObs) {
      toast.error("Informe data e horário, ou preencha o campo observação.");
      return;
    }
    let isoDate: string | null = null;
    if (hasDate) {
      isoDate = parseDateInput(dateInput);
      if (!isoDate) {
        toast.error("Data inválida. Use o formato DD/MM.");
        return;
      }
    }
    const finalGrupo = inGroupPhase
      ? (grupo || players.find(p => p.id === player1)?.grupo || "")
      : (grupo || activePhase);
    if (!finalGrupo) {
      toast.error("Selecione o grupo ou defina os grupos dos jogadores.");
      return;
    }
    const rodadaNum = rodada.trim() ? parseInt(rodada.trim(), 10) : null;
    if (rodada.trim() && (isNaN(rodadaNum!) || rodadaNum! < 1)) {
      toast.error("Rodada inválida.");
      return;
    }
    setLoading(true);
    const { error } = await supabase.from("match_schedule").insert({
      tournament_id: tournamentId,
      player1_id: player1,
      player2_id: player2,
      grupo: finalGrupo,
      data_partida: isoDate,
      horario: hasTime ? horario : null,
      observacao: hasObs ? observacao.trim() : null,
      rodada: rodadaNum,
    } as any);
    setLoading(false);
    if (error) {
      toast.error("Erro ao salvar: " + error.message);
    } else {
      toast.success("Partida agendada!");
      setPlayer1("");
      setPlayer2("");
      setDateInput("");
      setHorario("");
      setObservacao("");
      setRodada("");
      fetchSchedules();
    }
  }

  function openEdit(s: Schedule) {
    setEditItem(s);
    setEditGrupo(s.grupo);
    setEditPlayer1(s.player1_id);
    setEditPlayer2(s.player2_id);
    setEditDateInput(s.data_partida ? isoToDDMM(s.data_partida) : "");
    setEditHorario(s.horario ? s.horario.slice(0, 5) : "");
    setEditObservacao(s.observacao ?? "");
    setEditRodada(s.rodada != null ? String(s.rodada) : "");
  }

  async function handleUpdate() {
    if (!editItem || !editGrupo || !editPlayer1 || !editPlayer2) return;
    if (editPlayer1 === editPlayer2) {
      toast.error("Selecione dois jogadores diferentes.");
      return;
    }
    const hasDate = !!editDateInput.trim();
    const hasTime = !!editHorario;
    const hasObs = !!editObservacao.trim();
    if (hasDate !== hasTime) {
      toast.error("Informe data E horário, ou deixe ambos vazios usando observação.");
      return;
    }
    if (!hasDate && !hasObs) {
      toast.error("Informe data e horário, ou preencha o campo observação.");
      return;
    }
    let isoDate: string | null = null;
    if (hasDate) {
      isoDate = parseDateInput(editDateInput);
      if (!isoDate) {
        toast.error("Data inválida. Use o formato DD/MM.");
        return;
      }
    }
    const editRodadaNum = editRodada.trim() ? parseInt(editRodada.trim(), 10) : null;
    if (editRodada.trim() && (isNaN(editRodadaNum!) || editRodadaNum! < 1)) {
      toast.error("Rodada inválida.");
      return;
    }
    setLoading(true);
    const { error } = await supabase
      .from("match_schedule")
      .update({
        matchup_id: editItem.player1_id === editPlayer1 && editItem.player2_id === editPlayer2 && editItem.grupo === editGrupo && editItem.rodada === editRodadaNum ? editItem.matchup_id : null,
        grupo: editGrupo,
        player1_id: editPlayer1,
        player2_id: editPlayer2,
        data_partida: isoDate,
        horario: hasTime ? editHorario : null,
        observacao: hasObs ? editObservacao.trim() : null,
        rodada: editRodadaNum,
      } as any)
      .eq("id", editItem.id);
    setLoading(false);
    if (error) {
      toast.error("Erro ao atualizar: " + error.message);
    } else {
      toast.success("Atualizado!");
      setEditItem(null);
      fetchSchedules();
    }
  }

  async function handleDelete() {
    if (!deleteId) return;
    const { error } = await supabase.from("match_schedule").delete().eq("id", deleteId);
    if (error) {
      toast.error("Erro ao apagar: " + error.message);
    } else {
      toast.success("Removido!");
      fetchSchedules();
    }
    setDeleteId(null);
  }

  const NO_ROUND_KEY = "__sem_rodada__";

  // Compute current round from numero_rodadas + matchups + results.
  // Falls back to max(rodada) when numero_rodadas isn't configured.
  const { currentRound, totalRounds, phaseComplete } = computeCurrentRound(
    matchups,
    results,
    numeroRodadas,
  );

  // Mesa number lookup for mata-mata fases (matchup creation order = mesa)
  const mesaByPair = (() => {
    const map = new Map<string, number>(); // key: `${fase}|${sorted-pair}` -> mesa
    const counters = new Map<string, number>();
    matchups.forEach((mu) => {
      const f = mu.fase || "Fase de Grupos";
      if (f === "Fase de Grupos") return;
      const next = (counters.get(f) || 0) + 1;
      counters.set(f, next);
      const pair = [mu.player1_id, mu.player2_id].sort().join("|");
      map.set(`${f}|${pair}`, next);
    });
    return map;
  })();
  const getMesa = (fase: string, p1: string, p2: string): number | null => {
    const pair = [p1, p2].sort().join("|");
    return mesaByPair.get(`${fase}|${pair}`) ?? null;
  };


  // Admin view: show ALL schedules of the active phase, grouped by rodada.
  // - In group phase: keep numeric-grupo schedules from every round.
  // - In mata-mata: keep schedules whose grupo equals the active fase.
  const filteredSchedules = schedules.filter((s) => {
    const isNumGroup = /^\d+$/.test(s.grupo);
    if (inGroupPhase) return isNumGroup;
    return s.grupo === activePhase || (activePhase === "Final" && s.grupo === "Disputa de 3º Lugar");
  });

  // Group schedules by round → date → grupo.
  function groupedSchedulesByRound() {
    const grouped: Record<string, Record<string, Record<string, Schedule[]>>> = {};
    for (const s of filteredSchedules) {
      const roundKey = s.rodada != null ? String(s.rodada) : NO_ROUND_KEY;
      const dateKey = s.data_partida || NO_DATE_KEY;
      if (!grouped[roundKey]) grouped[roundKey] = {};
      if (!grouped[roundKey][dateKey]) grouped[roundKey][dateKey] = {};
      if (!grouped[roundKey][dateKey][s.grupo]) grouped[roundKey][dateKey][s.grupo] = [];
      grouped[roundKey][dateKey][s.grupo].push(s);
    }
    return grouped;
  }


  function formatDateTitle(dateStr: string) {
    if (dateStr === NO_DATE_KEY) return "Sem data definida";
    const d = parseISO(dateStr);
    const dayName = format(d, "EEEE", { locale: ptBR });
    const capitalized = dayName.charAt(0).toUpperCase() + dayName.slice(1);
    return `${capitalized} (${format(d, "dd/MM")})`;
  }

  const groupedByRound = groupedSchedulesByRound();
  const sortedRoundKeys = Object.keys(groupedByRound).sort((a, b) => {
    if (a === NO_ROUND_KEY) return 1;
    if (b === NO_ROUND_KEY) return -1;
    return parseInt(a, 10) - parseInt(b, 10);
  });

  // ===== Publicar / apagar rodada (mesmas ações da aba Confrontos) =====
  const targetFase = inGroupPhase ? "Fase de Grupos" : activePhase;

  const publicationPhases = targetFase === "Final" ? ["Final", "Disputa de 3º Lugar"] : [targetFase];

  const roundMatchups = (rk: string) => {
    const rodadaValue = rk === NO_ROUND_KEY ? null : parseInt(rk, 10);
    return matchups.filter(
      (m) => publicationPhases.includes(m.fase || "Fase de Grupos") && (m.rodada ?? null) === rodadaValue,
    );
  };

  async function togglePublishRound(rk: string, publish: boolean) {
    const rodadaValue = rk === NO_ROUND_KEY ? null : parseInt(rk, 10);
    if (publish) {
      const scheduled = filteredSchedules.filter(s => (s.rodada ?? null) === rodadaValue);
      const roundPairs = roundMatchups(rk);
      const missing = scheduled.filter(s => !roundPairs.some(m =>
        pairKey(m.player1_id, m.player2_id) === pairKey(s.player1_id, s.player2_id)
        && (inGroupPhase || m.fase === s.grupo),
      ));
      if (missing.length > 0) {
        toast.error("Há partidas agendadas sem confronto correspondente.", {
          description: "Gere os confrontos na aba Confrontos e confira a fase de cada agendamento antes de publicar.",
        });
        return;
      }
    }
    let q = supabase
      .from("matchups")
      .update({ published: publish } as any)
      .eq("tournament_id", tournamentId)
      .in("fase", publicationPhases);
    q = rodadaValue == null ? q.is("rodada", null) : q.eq("rodada", rodadaValue);
    const { data, error } = await (q.select("id") as any);
    if (error) {
      toast.error("Erro ao atualizar publicação: " + error.message);
      return;
    }
    const n = (data as any[])?.length ?? 0;
    if (n === 0) {
      toast.warning("Nenhum confronto encontrado para esta rodada", {
        description:
          "A agenda tem partidas, mas não existem confrontos gerados nessa rodada/fase. Gere os confrontos na aba Confrontos para poder publicá-los.",
      });
      return;
    }
    toast.success(publish ? `Publicado! (${n} confronto(s))` : `Despublicado. (${n} confronto(s))`);
    fetchMatchups();
  }

  const [deletingRound, setDeletingRound] = useState<{ rk: string; label: string } | null>(null);
  const [deletingRoundLoading, setDeletingRoundLoading] = useState(false);

  async function deleteRound() {
    if (!deletingRound) return;
    const rk = deletingRound.rk;
    const rodadaValue = rk === NO_ROUND_KEY ? null : parseInt(rk, 10);
    setDeletingRoundLoading(true);

    let mq = supabase
      .from("matchups")
      .delete()
      .eq("tournament_id", tournamentId)
      .eq("fase", targetFase);
    mq = rodadaValue == null ? mq.is("rodada", null) : mq.eq("rodada", rodadaValue);
    const { error: mErr } = await mq;

    const ids = (groupedByRound[rk]
      ? Object.values(groupedByRound[rk]).flatMap((byGrupo) => Object.values(byGrupo).flat())
      : []
    ).map((s) => s.id);
    let sErr: any = null;
    if (ids.length > 0) {
      const { error } = await supabase.from("match_schedule").delete().in("id", ids);
      sErr = error;
    }

    setDeletingRoundLoading(false);
    if (mErr || sErr) {
      toast.error("Erro ao apagar rodada: " + (mErr?.message || sErr?.message));
      return;
    }
    toast.success(`${deletingRound.label} apagada (confrontos e agendamentos)`);
    setDeletingRound(null);
    fetchSchedules();
    fetchMatchups();
  }

  const roundActions = (rk: string, label: string) => {
    const list = roundMatchups(rk);
    const allPublished = list.length > 0 && list.every((m) => m.published === true);
    return (
      <div className="flex gap-2">
        <Button
          variant={allPublished ? "outline" : "default"}
          size="sm"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePublishRound(rk, !allPublished); }}
        >
          {allPublished ? `Despublicar ${label.toLowerCase()}` : `Publicar ${label.toLowerCase()}`}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setDeletingRound({ rk, label }); }}
        >
          <Trash2 className="h-4 w-4 mr-1" /> Apagar {label.toLowerCase().startsWith("rodada") ? "rodada" : "partidas"}
        </Button>
      </div>
    );
  };


  return (
    <div className="space-y-6">
      {/* Formulário */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Plus className="h-5 w-5" /> Agendar Partida
          </CardTitle>
          <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
            <FileText className="h-4 w-4 mr-1" /> Importar por texto
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="schedule-player1">Jogador 1</Label>
              <Select value={player1} onValueChange={(v) => { setPlayer1(v); autoFillGrupo(v); }}>
                <SelectTrigger id="schedule-player1" aria-label="Jogador 1"><SelectValue placeholder="Selecione" /></SelectTrigger>
                <SelectContent>
                  {players.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {getPlayerDisplayName(p as any)}{p.grupo ? ` (Grupo ${p.grupo})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="schedule-player2">Jogador 2</Label>
              <Select value={player2} onValueChange={(v) => { setPlayer2(v); autoFillGrupo(v); }}>
                <SelectTrigger id="schedule-player2" aria-label="Jogador 2"><SelectValue placeholder="Selecione" /></SelectTrigger>
                <SelectContent>
                  {players.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {getPlayerDisplayName(p as any)}{p.grupo ? ` (Grupo ${p.grupo})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="schedule-date">Data da Partida</Label>
              <Input
                id="schedule-date"
                type="text"
                inputMode="numeric"
                placeholder="DD/MM"
                value={dateInput}
                onChange={(e) => setDateInput(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="schedule-time">Horário de Brasília</Label>
              <Input id="schedule-time" type="time" value={horario} onChange={(e) => setHorario(e.target.value)} />
            </div>
          </div>

          <div>
            <Label htmlFor="schedule-obs">Observação (opcional)</Label>
            <Input
              id="schedule-obs"
              type="text"
              placeholder='Ex: "a definir", "W.O" — usado quando não há horário'
              value={observacao}
              onChange={(e) => setObservacao(e.target.value)}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Se não houver data/horário, preencha aqui. A observação será exibida no lugar do horário.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(() => {
              const isGroupG = grupo && /^\d+$/.test(grupo);
              const mesa = !isGroupG && grupo && player1 && player2 ? getMesa(grupo, player1, player2) : null;
              const label = isGroupG ? "Grupo" : "Mesa";
              const displayValue = !grupo
                ? ""
                : isGroupG
                  ? `Grupo ${grupo}`
                  : (mesa != null ? `Mesa ${mesa} (${grupo})` : grupo);
              return (
                <div>
                  <Label htmlFor="schedule-grupo">{label}</Label>
                  <Input
                    id="schedule-grupo"
                    type="text"
                    value={displayValue}
                    readOnly
                    placeholder="Preenchido automaticamente ao escolher o jogador"
                    className="bg-muted"
                  />
                </div>
              );
            })()}
            {inGroupPhase && (
              <div>
                <Label htmlFor="schedule-rodada">Rodada (opcional)</Label>
                <Input
                  id="schedule-rodada"
                  type="number"
                  min={1}
                  placeholder="Ex: 1, 2, 3..."
                  value={rodada}
                  onChange={(e) => setRodada(e.target.value)}
                />
              </div>
            )}
          </div>

          <Button onClick={handleSave} disabled={loading} className="w-full">
            {loading ? "Salvando..." : "Agendar Partida"}
          </Button>
        </CardContent>
      </Card>

      {/* Título separador */}
      <h2 className="text-xl font-semibold pt-2">
        Partidas agendadas
        <span className="text-sm font-normal text-muted-foreground ml-2">
          {inGroupPhase
            ? (currentRound != null
                ? `(rodada atual: ${currentRound}${totalRounds ? ` de ${totalRounds}` : ""}${phaseComplete ? " — fase concluída" : ""})`
                : "")
            : `(${activePhase})`}
        </span>
      </h2>


      {/* Visualização — rodada atual em destaque, demais rodadas recolhidas */}
      {sortedRoundKeys.length === 0 ? (
        <p className="text-center text-muted-foreground py-8">Nenhuma partida agendada.</p>
      ) : (
        (() => {
          const currentKey = currentRound != null ? String(currentRound) : null;
          const orderedKeys = [
            ...(currentKey && sortedRoundKeys.includes(currentKey) ? [currentKey] : []),
            ...sortedRoundKeys.filter((k) => k !== currentKey),
          ];
          return orderedKeys.map((rk) => {
            const byDate = groupedByRound[rk];
            const sortedDates = Object.keys(byDate).sort((a, b) => {
              if (a === NO_DATE_KEY) return 1;
              if (b === NO_DATE_KEY) return -1;
              return a.localeCompare(b);
            });
            const isCurrent = rk === currentKey;
            const roundLabel = rk === NO_ROUND_KEY ? "Sem rodada definida" : `Rodada ${rk}`;
            const totalJogos = sortedDates.reduce(
              (acc, dk) => acc + Object.values(byDate[dk]).reduce((a, arr) => a + arr.length, 0),
              0,
            );

            const content = (
              <div className="space-y-3">
                {sortedDates.map((dk) => {
                  const grupos = Object.keys(byDate[dk]).sort((a, b) => {
                    const an = parseInt(a, 10);
                    const bn = parseInt(b, 10);
                    if (!isNaN(an) && !isNaN(bn)) return an - bn;
                    return a.localeCompare(b);
                  });
                  return (
                    <Card key={dk}>
                      <CardHeader>
                        <CardTitle className="text-lg">{formatDateTitle(dk)}</CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        {grupos.map((g) => {
                          const isGroupG = /^\d+$/.test(g);
                          return (
                            <div key={g}>
                              {isGroupG && (
                                <h3 className="font-semibold text-sm mb-2">Grupo {g}</h3>
                              )}
                              <div className={`space-y-1 ${isGroupG ? "pl-2" : ""}`}>
                                {byDate[dk][g].map((s) => {
                                  const mesa = !isGroupG ? getMesa(g, s.player1_id, s.player2_id) : null;
                                  return (
                                    <div key={s.id} className="flex items-center justify-between py-1.5 px-3 rounded-md bg-muted/50">
                                      <span className="text-sm">
                                        {mesa != null && (
                                          <span className="text-muted-foreground mr-2">Mesa {mesa}:</span>
                                        )}
                                        {getPlayerName(s.player1_id)} e {getPlayerName(s.player2_id)}:{" "}
                                        <strong>{s.horario ? s.horario.slice(0, 5) : (s.observacao || "—")}</strong>
                                      </span>
                                      <div className="flex gap-1">
                                        <Button variant="outline" size="sm" className="h-7" onClick={() => openEdit(s)}>
                                          <CalendarClock className="h-3.5 w-3.5 mr-1" /> Realocar
                                        </Button>
                                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeleteId(s.id)}>
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            );

            if (isCurrent) {
              return (
                <div key={rk} className="space-y-3">
                  <div className="flex items-center justify-between border-b pb-1 gap-2 flex-wrap">
                    <h3 className="text-lg font-semibold">
                      {roundLabel} <span className="text-sm font-normal text-muted-foreground">(rodada atual)</span>
                    </h3>
                    {roundActions(rk, roundLabel)}
                  </div>
                  {content}
                </div>
              );
            }

            return (
              <Collapsible key={rk}>
                <div className="flex items-center justify-between border-b pb-1 gap-2 flex-wrap">
                  <CollapsibleTrigger className="flex flex-1 items-center justify-between group">
                    <h3 className="text-lg font-semibold">
                      {roundLabel}{" "}
                      <span className="text-sm font-normal text-muted-foreground">({totalJogos} jogos)</span>
                    </h3>
                    <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
                  </CollapsibleTrigger>
                  {roundActions(rk, roundLabel)}
                </div>
                <CollapsibleContent className="pt-3">{content}</CollapsibleContent>
              </Collapsible>
            );
          });
        })()
      )}

      {/* Copy schedule button */}
      {filteredSchedules.length > 0 && (
        <div className="flex justify-end pt-2">
          <Button
            variant="outline"
            onClick={async () => {
              const lines: string[] = [];
              const currentKey = currentRound != null ? String(currentRound) : null;
              const orderedKeys = [
                ...(currentKey && sortedRoundKeys.includes(currentKey) ? [currentKey] : []),
                ...sortedRoundKeys.filter((k) => k !== currentKey),
              ];
              for (const rk of orderedKeys) {
                const roundLabel = rk === NO_ROUND_KEY ? "Sem rodada definida" : `Rodada ${rk}`;
                lines.push(`*${roundLabel}*`);
                const byDate = groupedByRound[rk];
                const sortedDates = Object.keys(byDate).sort((a, b) => {
                  if (a === NO_DATE_KEY) return 1;
                  if (b === NO_DATE_KEY) return -1;
                  return a.localeCompare(b);
                });
                for (const dk of sortedDates) {
                  lines.push(formatDateTitle(dk));
                  const grupos = Object.keys(byDate[dk]).sort((a, b) => {
                    const an = parseInt(a, 10), bn = parseInt(b, 10);
                    if (!isNaN(an) && !isNaN(bn)) return an - bn;
                    return a.localeCompare(b);
                  });
                  for (const g of grupos) {
                    const isGroupG = /^\d+$/.test(g);
                    if (isGroupG) lines.push(`Grupo ${g}`);
                    for (const s of byDate[dk][g]) {
                      const mesa = !isGroupG ? getMesa(g, s.player1_id, s.player2_id) : null;
                      const prefix = mesa != null ? `Mesa ${mesa}: ` : "";
                      const when = s.horario ? s.horario.slice(0, 5) : (s.observacao || "—");
                      lines.push(`  ${prefix}${getPlayerName(s.player1_id)} x ${getPlayerName(s.player2_id)} — ${when}`);
                    }
                  }
                  lines.push("");
                }
              }
              const text = lines.join("\n").trim();
              try {
                await navigator.clipboard.writeText(text);
                toast.success("Confrontos copiados para a área de transferência!");
              } catch {
                toast.error("Não foi possível copiar.");
              }
            }}
          >
            <FileText className="h-4 w-4 mr-1" /> Copiar confrontos
          </Button>
        </div>
      )}





      {/* Edit Dialog */}
      <ScheduleTranslationReview tournamentId={tournamentId} items={schedules.map(s => {
        const groupPhase = /^\d+$/.test(s.grupo);
        const mesa = !groupPhase ? getMesa(s.grupo, s.player1_id, s.player2_id) : null;
        const phase = groupPhase ? `Fase de Grupos — Grupo ${s.grupo}` : s.grupo;
        const place = mesa != null ? ` — Mesa ${mesa}` : "";
        const round = s.rodada != null ? ` — Rodada ${s.rodada}` : "";
        return { id: s.id, source: s.observacao, label: `${phase}${place}${round} — ${getPlayerName(s.player1_id)} x ${getPlayerName(s.player2_id)}` };
      })} />
      <Dialog open={!!editItem} onOpenChange={(open) => !open && setEditItem(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Realocar Partida</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="edit-schedule-player1">Jogador 1</Label>
                <Select value={editPlayer1} onValueChange={(v) => { setEditPlayer1(v); autoFillEditGrupo(v); }}>
                  <SelectTrigger id="edit-schedule-player1" aria-label="Jogador 1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {players.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {getPlayerDisplayName(p as any)}{p.grupo ? ` (Grupo ${p.grupo})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="edit-schedule-player2">Jogador 2</Label>
                <Select value={editPlayer2} onValueChange={(v) => { setEditPlayer2(v); autoFillEditGrupo(v); }}>
                  <SelectTrigger id="edit-schedule-player2" aria-label="Jogador 2"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {players.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {getPlayerDisplayName(p as any)}{p.grupo ? ` (Grupo ${p.grupo})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="edit-schedule-date">Data</Label>
                <Input
                  id="edit-schedule-date"
                  type="text"
                  inputMode="numeric"
                  placeholder="DD/MM"
                  value={editDateInput}
                  onChange={(e) => setEditDateInput(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="edit-schedule-time">Horário de Brasília</Label>
                <Input id="edit-schedule-time" type="time" value={editHorario} onChange={(e) => setEditHorario(e.target.value)} />
              </div>
            </div>
            <div>
              <Label htmlFor="edit-schedule-obs">Observação (opcional)</Label>
              <Input
                id="edit-schedule-obs"
                type="text"
                placeholder='Ex: "a definir", "W.O"'
                value={editObservacao}
                onChange={(e) => setEditObservacao(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="edit-schedule-grupo">Grupo</Label>
                <Input
                  id="edit-schedule-grupo"
                  type="text"
                  value={editGrupo ? (/^\d+$/.test(editGrupo) ? `Grupo ${editGrupo}` : editGrupo) : ""}
                  readOnly
                  placeholder="Preenchido automaticamente ao escolher o jogador"
                  className="bg-muted"
                />
              </div>
              {inGroupPhase && (
                <div>
                  <Label htmlFor="edit-schedule-rodada">Rodada (opcional)</Label>
                  <Input
                    id="edit-schedule-rodada"
                    type="number"
                    min={1}
                    placeholder="Ex: 1, 2, 3..."
                    value={editRodada}
                    onChange={(e) => setEditRodada(e.target.value)}
                  />
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditItem(null)}>Cancelar</Button>
            <Button onClick={handleUpdate} disabled={loading}>{loading ? "Salvando..." : "Salvar"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar exclusão</AlertDialogTitle>
            <AlertDialogDescription>Tem certeza que deseja apagar esta partida agendada?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Apagar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Apagar rodada inteira */}
      <AlertDialog open={!!deletingRound} onOpenChange={(open) => !open && setDeletingRound(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apagar {deletingRound?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              Isso remove os confrontos e os agendamentos desta rodada ({targetFase}). Os resultados já registrados não são afetados.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={deleteRound} disabled={deletingRoundLoading}>
              {deletingRoundLoading ? "Apagando..." : "Apagar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ImportMatchupsDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        tournamentId={tournamentId}
        players={players}
        activePhase={activePhase}
        onImported={() => {
          fetchSchedules();
          fetchMatchups();
          fetchPhaseStatuses();
        }}
      />
    </div>
  );
}
