import SponsorsTab from "./tournament/SponsorsTab";
import { useState, useEffect } from "react";
import { ArrowLeft, Share2, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import type { Tables } from "@/integrations/supabase/types";
import PlayersTab from "./tournament/PlayersTab";
import WalkoversTab, { useWalkoverCount } from "./tournament/WalkoversTab";
import MatchupsTab from "./tournament/MatchupsTab";
import AnnouncementsTab from "./tournament/AnnouncementsTab";
import ResultsTab from "./tournament/ResultsTab";
import ScheduleTab from "./tournament/ScheduleTab";
import StandingsTab from "./tournament/StandingsTab";
import StatsTab from "./tournament/StatsTab";
import RegulamentoTab from "./tournament/RegulamentoTab";
import RegistrationLinkTab from "./tournament/RegistrationLinkTab";
import ExportTab from "./tournament/ExportTab";
import TournamentSettingsDialog from "./tournament/TournamentSettingsDialog";
import { useStandingsTabLabel } from "@/hooks/useStandingsTabLabel";
import { useMainFases } from "@/hooks/useMainFases";
import { supabase } from "@/integrations/supabase/client";

type Tournament = Tables<"tournaments">;

interface Props {
  manageWO: boolean;
  reviewWO: boolean;
  tournament: Tournament;
  onBack: () => void;
}

export default function TournamentPage({ tournament, onBack, manageWO, reviewWO }: Props) {
  const [activeTab, setActiveTab] = useState("players");
  const pendingWO = useWalkoverCount(tournament.id, manageWO, activeTab);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const mainFases = useMainFases(tournament.id);
  const [health, setHealth] = useState<{pending?: boolean; conflicts?: string[]}>({});
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      const {data, error} = await (supabase as any).rpc("get_tournament_health", {tid: tournament.id});
      if (!disposed && !error) setHealth(data || {});
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [tournament.id]);
  const { label: standingsLabel } = useStandingsTabLabel(tournament.id, undefined, mainFases);
  const [prefillPlayerId, setPrefillPlayerId] = useState<string | null>(null);
  const [prefillPlayer2Id, setPrefillPlayer2Id] = useState<string | null>(null);
  const [prefillGrupo, setPrefillGrupo] = useState<string | null>(null);
  const [prefillRodada, setPrefillRodada] = useState<number | null>(null);
  const [prefillEditScheduleId, setPrefillEditScheduleId] = useState<string | null>(null);

  const handleScheduleForPlayer = (playerId: string) => {
    setPrefillPlayerId(playerId);
    setPrefillPlayer2Id(null);
    setPrefillGrupo(null);
    setPrefillEditScheduleId(null);
    setActiveTab("schedule");
  };

  const handleScheduleMatchup = (player1Id: string, player2Id: string, grupo: string, rodada?: number | null) => {
    setPrefillPlayerId(player1Id);
    setPrefillPlayer2Id(player2Id);
    setPrefillGrupo(grupo);
    setPrefillRodada(rodada ?? null);
    setPrefillEditScheduleId(null);
    setActiveTab("schedule");
  };

  const handleReallocateSchedule = (scheduleId: string) => {
    setPrefillPlayerId(null);
    setPrefillPlayer2Id(null);
    setPrefillGrupo(null);
    setPrefillRodada(null);
    setPrefillEditScheduleId(scheduleId);
    setActiveTab("schedule");
  };

  const consumePrefill = () => {
    setPrefillPlayerId(null);
    setPrefillPlayer2Id(null);
    setPrefillGrupo(null);
    setPrefillRodada(null);
    setPrefillEditScheduleId(null);
  };

  const handleSharePublicLink = async () => {
    const url = `${window.location.origin}/p/${tournament.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link público copiado!", { description: url });
    } catch {
      toast.error("Não foi possível copiar", { description: url });
    }
  };

  return (
    <div className="min-h-screen bg-muted/30">
      <header className="border-b bg-background">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack}><ArrowLeft className="h-4 w-4" /></Button>
          <div className="flex-1 min-w-0">
            <h1 className="font-semibold leading-tight truncate">{tournament.nome}</h1>
          </div>
          <Button variant="outline" size="sm" onClick={handleSharePublicLink}>
            <Share2 className="h-4 w-4 mr-1" /> Compartilhar link público
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setSettingsOpen(true)} title="Configurações">
            <Settings className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <TournamentSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onSaved={() => setSettingsRevision(value => value + 1)}
        tournamentId={tournament.id}
      />

      <main className="max-w-5xl mx-auto px-4 py-6">
        {health.pending && <p role="status" className="mb-4 text-sm">Atualizando classificação e fases...</p>}
        {!!health.conflicts?.length && <div role="alert" className="mb-4 rounded border border-destructive p-4">
          <p className="font-semibold">É necessário revisar o torneio</p>
          {health.conflicts.map(message => <p key={message}>{message}</p>)}
        </div>}
        <Tabs key={settingsRevision} value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="mb-4 flex-wrap h-auto">
            <TabsTrigger value="players">Participantes</TabsTrigger>
            <TabsTrigger value="matchups">Confrontos e sorteios</TabsTrigger>
            <TabsTrigger value="results">Registrar Resultados</TabsTrigger>
            {manageWO && <TabsTrigger value="walkovers">Controle de W.O.{pendingWO ? ` (${pendingWO})` : ""}</TabsTrigger>}
            <TabsTrigger value="schedule">Agenda</TabsTrigger>
            <TabsTrigger value="standings">{standingsLabel}</TabsTrigger>
            <TabsTrigger value="stats">Estatísticas</TabsTrigger>
            <TabsTrigger value="export">Exportação</TabsTrigger>
            <TabsTrigger value="sponsors">Patrocínios</TabsTrigger>
            <TabsTrigger value="regulamento">Regulamento</TabsTrigger>
            <TabsTrigger value="inscricoes">Inscrições</TabsTrigger>
            <TabsTrigger value="informes">Informes</TabsTrigger>
          </TabsList>

          <TabsContent value="sponsors"><SponsorsTab tournamentId={tournament.id} /></TabsContent>
          <TabsContent value="informes"><AnnouncementsTab key={tournament.id} tournamentId={tournament.id} /></TabsContent>
          <TabsContent value="players">
            <PlayersTab manageWO={reviewWO} tournamentId={tournament.id} onScheduleMatch={handleScheduleForPlayer} />
          </TabsContent>
          <TabsContent value="matchups">
            <MatchupsTab
              tournamentId={tournament.id}
              onScheduleMatchup={handleScheduleMatchup}
              onReallocateSchedule={handleReallocateSchedule}
            />
          </TabsContent>
          <TabsContent value="results">
            <ResultsTab tournamentId={tournament.id} />
          </TabsContent>
          {manageWO && <TabsContent value="walkovers"><WalkoversTab key={tournament.id} tournamentId={tournament.id} /></TabsContent>}
          <TabsContent value="schedule">
            <ScheduleTab
              tournamentId={tournament.id}
              prefillPlayerId={prefillPlayerId}
              prefillPlayer2Id={prefillPlayer2Id}
              prefillGrupo={prefillGrupo}
              prefillRodada={prefillRodada}
              prefillEditScheduleId={prefillEditScheduleId}
              onPrefillConsumed={consumePrefill}
            />
          </TabsContent>
          <TabsContent value="standings">
            <StandingsTab tournamentId={tournament.id} />
          </TabsContent>
          <TabsContent value="stats">
            <StatsTab tournamentId={tournament.id} />
          </TabsContent>
          <TabsContent value="export">
            <ExportTab tournamentId={tournament.id} tournamentName={tournament.nome} />
          </TabsContent>
          <TabsContent value="regulamento">
            <RegulamentoTab tournamentId={tournament.id} />
          </TabsContent>
          <TabsContent value="inscricoes">
            <RegistrationLinkTab tournamentId={tournament.id} />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
