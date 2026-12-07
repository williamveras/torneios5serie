import { BRASILIA_TIME_ZONE } from "@/lib/brasiliaTime";
import PendingDrawRoster from "./PendingDrawRoster";
import { t as tr, usePublicLanguage, localeCode } from "@/lib/publicI18n";
import { useMemo } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Users } from "lucide-react";
import { getPlayerDisplayName } from "@/lib/playerDisplay";
interface PlayerLite {
    id: string;
    nome_completo: string;
    nick_playroom: string | null;
    grupo?: string | null;
    is_team?: boolean | null;
}
interface ScheduledDrawLite {
    id: string;
    fase: string;
    scheduled_at: string;
    status: string;
    kind?: string | null;
}
type TeamMembersMap = Record<string, {
    nome: string;
    nick: string | null;
}[]>;
interface Props {
    players: PlayerLite[];
    teamMembers?: TeamMembersMap;
    scheduledDraws?: ScheduledDrawLite[];
}
const formatGroupLabel = (grupo: string) => /^\d+$/.test(grupo) ? tr("Grupo {0}", { "0": grupo }) : grupo;
const memberLabel = (m: {
    nome: string;
    nick: string | null;
}) => (m.nick || "").trim() || (m.nome || "").trim();
const joinMembers = (labels: string[]) => {
    if (labels.length === 0)
        return "";
    if (labels.length === 1)
        return labels[0];
    if (labels.length === 2)
        return `${labels[0]} e ${labels[1]}`;
    return `${labels.slice(0, -1).join(", ")} e ${labels[labels.length - 1]}`;
};
export default function PublicGroups({ players, teamMembers = {}, scheduledDraws = [] }: Props) {
    usePublicLanguage();
    const groups = useMemo(() => {
        const map = new Map<string, PlayerLite[]>();
        for (const p of players) {
            if (!p.grupo)
                continue;
            const arr = map.get(p.grupo) || [];
            arr.push(p);
            map.set(p.grupo, arr);
        }
        const keys = Array.from(map.keys()).sort((a, b) => {
            const na = parseInt(a, 10);
            const nb = parseInt(b, 10);
            if (!isNaN(na) && !isNaN(nb))
                return na - nb;
            return a.localeCompare(b);
        });
        return keys.map((grupo) => ({
            grupo,
            items: (map.get(grupo) || [])
                .slice()
                .sort((a, b) => getPlayerDisplayName(a).localeCompare(getPlayerDisplayName(b))),
        }));
    }, [players]);
    const pending = scheduledDraws
            .filter((s) => s.status === "pending" && (s.kind === "grupos" || (!s.kind && s.fase === "Fase de Grupos")))
            .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())[0];
    const pendingNotice = (() => {
        if (!pending) return null;
        const dt = new Date(pending.scheduled_at);
        return (<Card>
          <CardContent className="py-12 text-center space-y-2">
            <Users className="h-10 w-10 mx-auto mb-3 text-primary opacity-60"/>
            <p className="text-lg font-semibold">{tr("Sorteio dos grupos agendado")}</p>
            <p className="text-muted-foreground">{tr("A distribui\u00E7\u00E3o dos grupos ser\u00E1 sorteada automaticamente pelo sistema em:")}</p>
            <p className="text-xl font-semibold">
              {dt.toLocaleDateString(localeCode(), { day: "2-digit", month: "long", year: "numeric", timeZone: BRASILIA_TIME_ZONE })}
              {tr(" \u00E0s ")}
              {dt.toLocaleTimeString(localeCode(), { hour: "2-digit", minute: "2-digit", timeZone: BRASILIA_TIME_ZONE, timeZoneName: "short" })}
            </p>
            <p className="text-xs text-muted-foreground pt-2">{tr("Volte nesta p\u00E1gina ap\u00F3s o hor\u00E1rio para ver a disposi\u00E7\u00E3o dos grupos.")}</p>
            <PendingDrawRoster drawId={pending.id}/>
          </CardContent>
        </Card>);
    })();
    if (groups.length === 0) {
        if (pendingNotice) return pendingNotice;
        return (<Card>
        <CardContent className="py-12 text-center text-muted-foreground">
          <Users className="h-10 w-10 mx-auto mb-3 opacity-40"/>
          <p>{tr("A disposi\u00E7\u00E3o dos grupos ainda n\u00E3o foi definida.")}</p>
        </CardContent>
      </Card>);
    }
    return (<div className="space-y-6">
      {pendingNotice}
      <p className="text-sm text-muted-foreground">{tr("Segue a disposi\u00E7\u00E3o dos grupos para a fase de grupos!")}</p>

      <div className="grid gap-4 sm:grid-cols-2">
        {groups.map(({ grupo, items }) => (<Card key={grupo}>
            <CardContent className="pt-4 space-y-2">
              <h2 className="text-lg font-semibold">{formatGroupLabel(grupo)}</h2>
              <ul className="space-y-1">
                {items.map((p) => {
                const name = getPlayerDisplayName(p);
                const members = p.is_team ? (teamMembers[p.id] || []) : [];
                const labels = members.map(memberLabel).filter(Boolean);
                const suffix = labels.length > 0 ? ` (${joinMembers(labels)})` : "";
                return (<li key={p.id} className="text-base leading-snug">
                      {p.is_team ? (<>
                          <span className="font-medium">{tr("&ldquo;")}{name}{tr("&rdquo;")}</span>
                          {suffix && <span className="text-muted-foreground">{suffix}</span>}
                        </>) : (<span className="font-medium">{name}</span>)}
                    </li>);
            })}
              </ul>
            </CardContent>
          </Card>))}
      </div>
    </div>);
}
