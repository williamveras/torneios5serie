import { useState, useEffect } from "react";
import { getPlayerDisplayName } from "@/lib/playerDisplay";
import { supabase } from "@/integrations/supabase/client";
import { useMainFases } from "@/hooks/useMainFases";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Plus, Save, FileText } from "lucide-react";
import { toast } from "sonner";
import { FASES } from "@/lib/constants";
import { getActivePublicPhase, isGroupPhase } from "@/lib/phase";
import ImportResultsDialog from "./ImportResultsDialog";
import type { Tables } from "@/integrations/supabase/types";

type Player = Tables<"players">;

const PENALIDADE_OPCOES = ["Sem penalidades", "W.O", "Eliminado por W.O", "Desistente", "Digitação na mesa", "Outra"] as const;

interface PlayerResult {
  player_id: string;
  pontos_jogo: string;
  pontos_mesa: string;
  penalidade_tipo: string;
  penalidade_outra: string;
}

const emptyResult = (): PlayerResult => ({
  player_id: "",
  pontos_jogo: "",
  pontos_mesa: "",
  penalidade_tipo: "Sem penalidades",
  penalidade_outra: "",
});

interface Props { tournamentId: string; }

export default function ResultsTab({ tournamentId }: Props) {
  const mainFases = useMainFases(tournamentId);
  const { user } = useAuth();
  const [players, setPlayers] = useState<Player[]>([]);
  const [fase, setFase] = useState<string>("Fase de Grupos");
  const [grupo, setGrupo] = useState("");
  const [rodada, setRodada] = useState("");
  const [results, setResults] = useState<PlayerResult[]>([emptyResult()]);
  const [comentario, setComentario] = useState("");
  const [dataPartida, setDataPartida] = useState("");
  const [horario, setHorario] = useState("");
  const [loading, setLoading] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [activeFase, setActiveFase] = useState<string>("Fase de Grupos");
  const [lowerWins, setLowerWins] = useState<boolean>(false);
  const [filtroGrupo, setFiltroGrupo] = useState<string>("all");
  const [playersLoaded, setPlayersLoaded] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const isFaseDeGrupos = isGroupPhase(fase);
  const isDuplas = players.some(p => p.is_team);
  const gruposDisponiveis = [...new Set(players.map(p => (p.grupo || "").trim()).filter(Boolean))]
    .sort((a, b) => (parseInt(a) || 0) - (parseInt(b) || 0) || a.localeCompare(b));
  const filteredPlayers = filtroGrupo === "all" ? players : players.filter(p => (p.grupo || "").trim() === filtroGrupo);

  useEffect(() => {
    setPlayersLoaded(false);
    setSettingsLoaded(false);
    supabase.from("players").select("*").eq("tournament_id", tournamentId).order("nome_completo")
      .then(({ data }) => { if (data) setPlayers(data.filter(p => p.elimination_reason !== "ineligible")); setPlayersLoaded(true); });
    supabase.from("phase_status").select("fase, status").eq("tournament_id", tournamentId)
      .then(({ data }) => {
        const af = getActivePublicPhase((data || []) as any, mainFases);
        setActiveFase(af);
        setFase(af);
      });
    supabase.from("tournaments").select("*").eq("id", tournamentId).maybeSingle()
      .then(({ data }) => { if (data) setLowerWins(((data as any).lower_score_wins) === true); setSettingsLoaded(true); });
  }, [tournamentId, mainFases]);


  const getPlayerGrupo = (playerId: string): string => {
    const player = players.find(p => p.id === playerId);
    return player?.grupo || "";
  };

  const updateResult = (idx: number, field: keyof PlayerResult, value: string) => {
    setResults(prev => prev.map((r, i) => {
      if (i !== idx) return r;
      const updated = { ...r, [field]: value };
      if (field === "player_id" && isFaseDeGrupos) {
        const playerGrupo = getPlayerGrupo(value);
        if (playerGrupo) setGrupo(playerGrupo);
      }
      return updated;
    }));

    if (field === "player_id" && value) {
      const player = players.find(p => p.id === value);
      const applyWO = () => {
        setResults(prev => prev.map((r, i) => i === idx ? {
          ...r,
          pontos_jogo: "0",
          pontos_mesa: "0",
          penalidade_tipo: player?.elimination_reason === "withdrawal" ? "Desistente" : "Eliminado por W.O",
          penalidade_outra: "",
        } : r));
        if (isFaseDeGrupos) {
          const playerGrupo = getPlayerGrupo(value);
          if (playerGrupo) setGrupo(playerGrupo);
        }
        toast.info(player?.elimination_reason === "withdrawal" ? "Jogador desistente — campos preenchidos automaticamente" : "Jogador eliminado por W.O — campos preenchidos automaticamente");
      };

      if (player?.eliminado && player.elimination_reason) {
        applyWO();
        return;
      }

      // Verifica se o jogador já foi eliminado por W.O em rodadas anteriores
      supabase
        .from("match_results")
        .select("id")
        .eq("tournament_id", tournamentId)
        .eq("player_id", value)
        .eq("penalidades", "Eliminado por W.O")
        .limit(1)
        .then(({ data }) => {
          if (data && data.length > 0) applyWO();
        });
    }
  };

  const addSecondPlayer = () => {
    if (results.length < 2) setResults(prev => [...prev, { ...emptyResult(), pontos_jogo: "0" }]);
  };

  const resolvePenalidade = (r: PlayerResult): string => {
    if (r.penalidade_tipo === "Outra") {
      return r.penalidade_outra.trim() || "Outra";
    }
    return r.penalidade_tipo || "Sem penalidades";
  };

  const handleSave = async () => {
    if (!rodada.trim()) { toast.error(isFaseDeGrupos ? "Informe a rodada" : "Informe a mesa"); return; }
    if (results.some(r => !r.player_id || !r.pontos_jogo || !r.pontos_mesa)) {
      toast.error("Preencha todos os campos obrigatórios"); return;
    }
    if (results.some(r => r.penalidade_tipo === "Outra" && !r.penalidade_outra.trim())) {
      toast.error("Especifique a penalidade 'Outra'"); return;
    }
    if (isFaseDeGrupos && !grupo.trim()) { toast.error("Grupo não preenchido — selecione um jogador com grupo"); return; }

    setLoading(true);
    // Buscar usuário diretamente da sessão para evitar registro com registered_by=null
    // caso o hook useAuth ainda não tenha hidratado.
    const { data: sessionData } = await supabase.auth.getSession();
    const currentUserId = sessionData.session?.user?.id ?? user?.id ?? null;
    if (!currentUserId) {
      setLoading(false);
      toast.error("Sessão não encontrada. Faça login novamente.");
      return;
    }
    const trimmedComment = comentario.trim() || null;
    const dataTrim = dataPartida.trim();
    const horarioTrim = horario.trim();
    if (dataTrim && !/^(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])$/.test(dataTrim)) {
      toast.error("Data inválida. Use o formato dd/mm."); return;
    }
    if (horarioTrim && !/^([01]?\d|2[0-3]):([0-5]\d)$/.test(horarioTrim)) {
      toast.error("Horário inválido. Use o formato hh:mm."); return;
    }
    const dataNorm = dataTrim
      ? dataTrim.split("/").map(s => s.padStart(2, "0")).join("/")
      : null;
    const horarioNorm = horarioTrim
      ? horarioTrim.split(":").map((s, i) => i === 0 ? s.padStart(2, "0") : s).join(":")
      : null;
    const toInsert = results.map(r => ({
      tournament_id: tournamentId,
      player_id: r.player_id,
      fase,
      grupo: isFaseDeGrupos ? grupo.trim() : fase,
      rodada: parseInt(rodada),
      pontos_jogo: parseInt(r.pontos_jogo),
      pontos_mesa: parseInt(r.pontos_mesa),
      penalidades: resolvePenalidade(r),
      registered_by: currentUserId,
      comentario: trimmedComment,
      data_partida: dataNorm,
      horario: horarioNorm,
    }));

    const { error } = await supabase.from("match_results").insert(toInsert);
    if (error) {
      toast.error(error.code === "23505" ? "Este jogador já tem resultado nesta fase/rodada. Corrija o registro existente na aba Estatísticas." : error.message);
    } else {
      const desistentes = toInsert.filter(r => r.penalidades === "Desistente").map(r => r.player_id);
      if (desistentes.length > 0) {
        await supabase.from("players").update({ eliminado: true }).in("id", desistentes);
        toast.info(isDuplas ? "Dupla marcada como desistente e fora do torneio." : "Participante marcado como desistente e fora do torneio.");
      }
      toast.success("Resultados registrados!");
      setResults([emptyResult()]);
      setGrupo("");
      setRodada("");
      setComentario("");
      setDataPartida("");
      setHorario("");
    }
    setLoading(false);
  };


  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle>Registrar Resultados</CardTitle>
        <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
          <FileText className="h-4 w-4 mr-1" /> Importar por texto
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        <ImportResultsDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          tournamentId={tournamentId}
          players={players}
          activeFase={activeFase}
          lowerWins={lowerWins}
          refsReady={playersLoaded && settingsLoaded}
          onImported={() => { /* nothing to refresh in this tab */ }}
        />
        <div className="grid gap-4 grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="fase-select">Fase</Label>
            <Select value={fase} onValueChange={setFase}>
              <SelectTrigger id="fase-select" aria-label="Fase"><SelectValue /></SelectTrigger>
              <SelectContent>
                {FASES.filter(f => !mainFases || mainFases.includes(f) || f === "Disputa de 3º Lugar" || f === fase).map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="rodada-input">{isFaseDeGrupos ? "Rodada" : "Mesa"}</Label>
            <Input id="rodada-input" type="number" min={1} value={rodada} onChange={e => setRodada(e.target.value)} placeholder={isFaseDeGrupos ? "Ex: 1" : "Ex: 1, 2, 3..."} />
          </div>
        </div>

        <div className="grid gap-4 grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="data-partida-input">Data da partida <span className="text-muted-foreground font-normal">(opcional, dd/mm)</span></Label>
            <Input
              id="data-partida-input"
              value={dataPartida}
              onChange={e => setDataPartida(e.target.value)}
              placeholder="Ex: 08/25"
              inputMode="numeric"
              maxLength={5}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="horario-input">Horário <span className="text-muted-foreground font-normal">(opcional, hh:mm)</span></Label>
            <Input
              id="horario-input"
              value={horario}
              onChange={e => setHorario(e.target.value)}
              placeholder="Ex: 16:00"
              inputMode="numeric"
              maxLength={5}
            />
          </div>
        </div>


        {gruposDisponiveis.length > 0 && (
        <div className="space-y-2">
          <Label htmlFor="filtro-grupo">Filtrar por grupo <span className="text-muted-foreground font-normal">(opcional)</span></Label>
          <Select value={filtroGrupo} onValueChange={setFiltroGrupo}>
            <SelectTrigger id="filtro-grupo" aria-label="Filtrar por grupo"><SelectValue placeholder="Todos os grupos" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os grupos</SelectItem>
              {gruposDisponiveis.map(g => <SelectItem key={g} value={g}>Grupo {g}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        )}


        {results.map((r, idx) => {
          const isDuplas = players.some(p => p.is_team);
          const entityLabel = isDuplas ? "Equipe" : "Jogador";
          return (
          <div key={idx} className="p-4 border rounded-lg space-y-4 bg-muted/30">
            <p className="text-sm font-medium text-muted-foreground">{entityLabel} {idx + 1}</p>
            <div className="space-y-2">
              <Label htmlFor={`jogador-${idx}`}>{entityLabel}</Label>
              <Select value={r.player_id} onValueChange={v => updateResult(idx, "player_id", v)}>
                <SelectTrigger id={`jogador-${idx}`} aria-label={`${entityLabel} ${idx + 1}`}><SelectValue placeholder={`Selecione a ${entityLabel.toLowerCase()}`} /></SelectTrigger>
                <SelectContent>
                  {filteredPlayers.map(p => (
                    <SelectItem key={p.id} value={p.id}>
                      {getPlayerDisplayName(p as any)}
                      {p.grupo ? ` (Grupo ${p.grupo})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor={`pontos-vitoria-${idx}`}>Pontos de Vitória</Label>
                <Input id={`pontos-vitoria-${idx}`} type="number" min={0} value={r.pontos_jogo} onChange={e => updateResult(idx, "pontos_jogo", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`pontos-mesa-${idx}`}>
                  Pontos de Mesa
                  {lowerWins && <span className="text-xs font-normal text-muted-foreground ml-1">(menor vence)</span>}
                </Label>
                <Input id={`pontos-mesa-${idx}`} type="number" min={0} value={r.pontos_mesa} onChange={e => updateResult(idx, "pontos_mesa", e.target.value)} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`penalidade-${idx}`}>Penalidades <span className="text-muted-foreground font-normal">(opcional)</span></Label>
              <Select value={r.penalidade_tipo} onValueChange={v => updateResult(idx, "penalidade_tipo", v)}>
                <SelectTrigger id={`penalidade-${idx}`} aria-label={`Penalidade ${isDuplas ? "da dupla" : "do jogador"} ${idx + 1}`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PENALIDADE_OPCOES.map(op => <SelectItem key={op} value={op}>{op}</SelectItem>)}
                </SelectContent>
              </Select>
              {r.penalidade_tipo === "Outra" && (
                <>
                  <Label htmlFor={`penalidade-outra-${idx}`} className="sr-only">Especifique a penalidade</Label>
                  <Textarea
                    id={`penalidade-outra-${idx}`}
                    className="mt-2"
                    value={r.penalidade_outra}
                    onChange={e => updateResult(idx, "penalidade_outra", e.target.value)}
                    placeholder="Especifique a penalidade"
                    rows={2}
                  />
                </>
              )}
            </div>
          </div>
        );})}


        {isFaseDeGrupos && (
          <div className="space-y-2">
            <Label htmlFor="grupo-input">Grupo {grupo && <span className="text-muted-foreground font-normal">(auto-preenchido)</span>}</Label>
            <Input id="grupo-input" value={grupo ? `Grupo ${grupo}` : ""} readOnly placeholder="Selecione um jogador para preencher" className="bg-muted" />
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="comentario-input">
            Comentário <span className="text-muted-foreground font-normal">(opcional — visível ao público)</span>
          </Label>
          <Textarea
            id="comentario-input"
            value={comentario}
            onChange={e => setComentario(e.target.value)}
            placeholder="Anote algo sobre a partida, se necessário."
            rows={3}
          />
        </div>


        <div className="flex gap-3">
          {results.length < 2 && (
            <Button variant="outline" type="button" onClick={addSecondPlayer}>
              <Plus className="h-4 w-4 mr-1" /> {isDuplas ? "Adicionar dupla 2" : "Adicionar outro jogador"}
            </Button>
          )}
          <Button onClick={handleSave} disabled={loading} className="ml-auto">
            <Save className="h-4 w-4 mr-1" /> {loading ? "Salvando..." : "Salvar Resultados"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
