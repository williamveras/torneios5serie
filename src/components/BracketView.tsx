import { Card, CardContent } from "@/components/ui/card";
import type { Tables } from "@/integrations/supabase/types";
import { getPlayerDisplayName } from "@/lib/playerDisplay";
import { matchOutcome, outcomeLabel } from "@/lib/matchOutcome";
import { buildMesaMap, pairKey } from "@/lib/phase";
import { FASES } from "@/lib/constants";
import { t, usePublicLanguage } from "@/lib/publicI18n";

type Player = Pick<Tables<"players">, "id" | "nome_completo" | "nick_playroom">;
interface Props {
  matchups: Tables<"matchups">[];
  results: Tables<"match_results">[];
  players: Player[];
  faseOrder?: string[];
  champion?: Player | null;
  title?: string;
  lowerWins?: boolean;
  thirdPlace?: boolean;
}
export default function BracketView({ matchups, results, players, faseOrder, champion, title, lowerWins = false, thirdPlace = true }: Props) {
  usePublicLanguage();
  const playerMap = new Map(players.map(p => [p.id, p]));
  const phases = (faseOrder || FASES).filter(phase => matchups.some(m => (m.fase || "Fase de Grupos") === phase));
  if (!phases.length) return null;
  return <div className="space-y-4">
    {title && <h2 className="text-lg font-semibold">{title}</h2>}
    {champion && <p>{t("Campeão")}: {getPlayerDisplayName(champion)}</p>}
    {phases.map(phase => {
      const mesas = buildMesaMap(matchups, phase);
      const items = matchups.filter(m => (m.fase || "Fase de Grupos") === phase)
        .map(match => ({ match, mesa: match.mesa_numero ?? mesas.get(pairKey(match.player1_id, match.player2_id)), outcome: matchOutcome(match, results, lowerWins) }))
        .sort((a,b) => (a.mesa || 0) - (b.mesa || 0) || (a.match.rodada || 0) - (b.match.rodada || 0));
      return <section key={phase} className="space-y-3">
        {(!title || phases.length > 1) && <h3 className="font-semibold">{t(phase)}</h3>}
        <p className="text-sm text-muted-foreground">{t("{0} de {1} mesas finalizadas", { "0": items.filter(i => i.outcome.winnerId).length, "1": items.length })}</p>
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map(({match, mesa, outcome}) => <li key={match.id}>
            <Card className="h-full"><CardContent className="p-4 space-y-3">
              <h4 className="font-semibold">{t("Mesa {0}", { "0": mesa ?? "—" })}{" — "}{t(outcome.state)}</h4>
              {phase === "Fase de Grupos" && <p className="text-sm">{t("Grupo {0}", { "0": match.grupo })} · {t("Rodada {0}", { "0": match.rodada ?? "—" })}</p>}
              <ul className="divide-y">
                {[match.player1_id, match.player2_id].map(id => <li key={id} className="py-3 break-words">
                  <span className="font-medium">{getPlayerDisplayName(playerMap.get(id))}</span>
                  {outcome.winnerId && <span className="block text-sm mt-1">{" — "}<span>{t(outcomeLabel(phase, outcome.winnerId === id, thirdPlace))}</span></span>}
                </li>)}
              </ul>
            </CardContent></Card>
          </li>)}
        </ul>
      </section>;
    })}
  </div>;
}
