import MatchSearchBar from "@/components/MatchSearchBar";
import { matchSearch, type SearchMembers } from "@/lib/matchSearch";
import { brasiliaDate } from "@/lib/brasiliaTime";
import type { Translation } from "./TranslatedText";
import { standardScheduleNote } from "@/lib/standardScheduleNote";
import { t as tr, usePublicLanguage, localeCode } from "@/lib/publicI18n";
import { useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CalendarDays, Clock, Layers, ListOrdered } from "lucide-react";
import type { ViewMode } from "./ViewModeToggle";
import type { Tables } from "@/integrations/supabase/types";
import { computeCurrentRound } from "@/lib/rounds";
import { getActivePublicPhase, isGroupPhase, buildMesaMap, pairKey } from "@/lib/phase";
type Schedule = Tables<"match_schedule">;
type Matchup = Tables<"matchups">;
type MatchResult = Tables<"match_results">;
type PhaseStatus = Tables<"phase_status">;
interface PlayerLite {
    id: string;
    nome_completo: string;
    nick_playroom: string | null;
    is_team?: boolean | null;
}
interface Props {
    teamMembers?: SearchMembers;
    translations?: Translation[];
    schedules: Schedule[];
    players: PlayerLite[];
    matchups: Matchup[];
    results?: MatchResult[];
    phaseStatuses?: PhaseStatus[];
    numeroRodadas?: number | null;
    viewMode?: ViewMode;
    mainFases?: string[] | null;
}
import { getPlayerDisplayName } from "@/lib/playerDisplay";
const displayName = (p?: PlayerLite) => getPlayerDisplayName(p, tr("Jogador desconhecido"));
const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const formatDate = (iso: string) => {
    try {
        const [y, m, d] = iso.split("-");
        const dt = new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10), 12, 0, 0);
        return dt.toLocaleDateString(localeCode(), { weekday: "long", day: "2-digit", month: "2-digit" });
    }
    catch {
        return iso;
    }
};
const formatGroupLabel = (grupo: string) => {
    if (/^\d+$/.test(grupo))
        return tr("Grupo {0}", { "0": grupo });
    return grupo;
};
const noWrapText = "public-nowrap";
const scrollLine = "public-scroll-line";
const compactCardPadding = "p-3 min-[360px]:p-4";
const keepTogether = (text: string | number) => String(text).replace(/ /g, "\u00A0").replace(/-/g, "\u2011");
export default function PublicSchedule({ teamMembers, translations, schedules, players, matchups, results = [], phaseStatuses = [], numeroRodadas = null, viewMode = "list", mainFases = null }: Props) {
    usePublicLanguage();
    const note = (schedule?: Schedule) => {
        if (!schedule?.observacao) return tr("A definir");
        const standard = standardScheduleNote(schedule.observacao);
        if (standard) return tr(standard);
        const row = translations?.find(r => r.kind === "note" && r.source_id === schedule.id && r.source_text === schedule.observacao && r.status === "ready");
        return row?.text || (schedule.observacao + (localeCode() !== "pt-BR" ? " (Português)" : ""));
    };
    const today = brasiliaDate();
    const [query, setQuery] = useState("");
    const matches = useMemo(() => matchSearch(query, players, teamMembers), [query, players, teamMembers]);
    const [orderMode, setOrderMode] = useState<"time" | "group">("time");
    const playerMap = useMemo(() => {
        const m = new Map<string, PlayerLite>();
        players.forEach(p => m.set(p.id, p));
        return m;
    }, [players]);
    const activeFase = useMemo(() => getActivePublicPhase(phaseStatuses, mainFases), [phaseStatuses, mainFases]);
    const isGroup = isGroupPhase(activeFase);
    // === Non-group phase: render by Mesa ===
    // Inclui também a "Disputa de 3º Lugar" (fase lateral), para que apareça
    // junto com a Final na visualização pública.
    const SIDE_FASE_3RD = "Disputa de 3º Lugar";
    const includeThirdPlace = !isGroup && matchups.some(m => m.fase === SIDE_FASE_3RD && m.published);
    const mesaMap = useMemo(() => buildMesaMap(matchups as any, activeFase), [matchups, activeFase]);
    const mesaMap3rd = useMemo(() => buildMesaMap(matchups as any, SIDE_FASE_3RD), [matchups]);
    const publishedPairsByFase = useMemo(() => {
        const m = new Map<string, Set<string>>();
        for (const mu of matchups) {
            if ((mu as any).published !== true)
                continue;
            const f = mu.fase || "Fase de Grupos";
            const set = m.get(f) || new Set<string>();
            set.add(pairKey(mu.player1_id, mu.player2_id));
            m.set(f, set);
        }
        return m;
    }, [matchups]);
    const eliminationItems = useMemo(() => {
        if (isGroup)
            return [] as Array<{
                mesa: number;
                fase: string;
                player1_id: string;
                player2_id: string;
                schedule: Schedule | null;
            }>;

        const fasesToShow = [activeFase, ...(includeThirdPlace && activeFase !== SIDE_FASE_3RD ? [SIDE_FASE_3RD] : [])];
        const items: Array<{
            mesa: number;
            fase: string;
            player1_id: string;
            player2_id: string;
            schedule: Schedule | null;
        }> = [];
        for (const fase of fasesToShow) {
            const phaseMatchups = matchups.filter(m => (m.fase || "Fase de Grupos") === fase && (m as any).published === true);
            const map = fase === SIDE_FASE_3RD ? mesaMap3rd : mesaMap;
            for (const mu of phaseMatchups) {
                const mesa = map.get(pairKey(mu.player1_id, mu.player2_id)) ?? 9999;
                const matchupPairKey = pairKey(mu.player1_id, mu.player2_id);
                const sched = schedules
                    // A repeated pair in a new phase must not inherit its old match date.
                    .filter(s => s.matchup_id === mu.id || (!s.matchup_id && s.grupo === fase && (s.rodada == null || s.rodada === mu.rodada) && pairKey(s.player1_id, s.player2_id) === matchupPairKey))
                    .slice()
                    .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))[0] || null;
                items.push({ mesa, fase, player1_id: mu.player1_id, player2_id: mu.player2_id, schedule: sched });
            }
        }
        const filtered = items.filter(it => {
            if (!matches({ ...it, data_partida: it.schedule?.data_partida, horario: it.schedule?.horario })) return false;
            if (it.fase === SIDE_FASE_3RD)
                return true;
            const d = it.schedule?.data_partida;
            if (!d)
                return true;
            return d >= today;
        });
        return filtered.sort((a, b) => {
            if (a.fase !== b.fase)
                return a.fase === SIDE_FASE_3RD ? 1 : -1;
            return a.mesa - b.mesa;
        });
    }, [isGroup, matchups, schedules, mesaMap, mesaMap3rd, activeFase, includeThirdPlace, matches, today]);
    // === Group phase (existing rounds-based logic) ===
    const { currentRound, totalRounds } = useMemo(() => computeCurrentRound(matchups as any, results as any, numeroRodadas), [matchups, results, numeroRodadas]);
    const pairsByRound = useMemo(() => {
        const m = new Map<number, Set<string>>();
        for (const mu of matchups) {
            if (mu.rodada == null)
                continue;
            if ((mu.fase || "Fase de Grupos") !== "Fase de Grupos")
                continue;
            if ((mu as any).published !== true)
                continue;
            const key = pairKey(mu.player1_id, mu.player2_id);
            const set = m.get(mu.rodada) || new Set<string>();
            set.add(key);
            m.set(mu.rodada, set);
        }
        return m;
    }, [matchups]);

    const NO_DATE_KEY = "__sem_data__";
    const resolveRound = (s: Schedule): number | null => {
        if (s.rodada != null)
            return s.rodada;
        const key = pairKey(s.player1_id, s.player2_id);
        for (const [r, set] of pairsByRound.entries()) {
            if (set.has(key))
                return r;
        }
        return null;
    };
    const publishedRounds = useMemo(() => {
        const s = new Set<number>();
        for (const r of pairsByRound.keys())
            s.add(r);
        return s;
    }, [pairsByRound]);
    const visibleSchedulesByRound = useMemo(() => {
        if (!isGroup)
            return [] as Array<{
                round: number;
                items: Schedule[];
            }>;
        if (currentRound == null)
            return [];
        const byRound = new Map<number, Schedule[]>();
        const publishedIds = new Set(matchups.filter(m => m.published && (m.fase || "Fase de Grupos") === "Fase de Grupos").map(m => m.id));
        for (const s of schedules) {
            if (s.matchup_id && !publishedIds.has(s.matchup_id)) continue;
            if (s.data_partida && s.data_partida < today)
                continue;
            const r = resolveRound(s);
            if (r == null)
                continue;
            if (r < currentRound)
                continue;
            if (!pairsByRound.get(r)?.has(pairKey(s.player1_id, s.player2_id)))
                continue;
            if (!matches({ ...s, rodada: r }))
                continue;
            const arr = byRound.get(r) || [];
            arr.push(s);
            byRound.set(r, arr);
        }
        if (!query && publishedRounds.has(currentRound) && !byRound.has(currentRound)) {
            byRound.set(currentRound, []);
        }
        const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);
        return rounds.map(round => ({ round, items: byRound.get(round) || [] }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isGroup, schedules, matchups, currentRound, pairsByRound, publishedRounds, today, matches, query]);
    const groupByDate = (items: Schedule[]) => {
        const map = new Map<string, Schedule[]>();
        const sorted = [...items].sort((a, b) => {
            const da = a.data_partida || "9999-12-31";
            const db = b.data_partida || "9999-12-31";
            if (da !== db)
                return da.localeCompare(db);
            const ha = a.horario || "99:99";
            const hb = b.horario || "99:99";
            return ha.localeCompare(hb);
        });
        for (const s of sorted) {
            const key = s.data_partida || NO_DATE_KEY;
            const arr = map.get(key) || [];
            arr.push(s);
            map.set(key, arr);
        }
        return Array.from(map.entries());
    };
    const description = isGroup
        ? tr("Aten\u00E7\u00E3o aos confrontos e hor\u00E1rios dos jogos ainda a decorrer:") : (activeFase === "Final" && includeThirdPlace
        ? tr("Confrontos da final e disputa de terceiro.") : tr("Confrontos da {0}.", { "0": tr(activeFase) }));
    const totalItems = isGroup ? visibleSchedulesByRound.reduce((acc, r) => acc + r.items.length, 0) : eliminationItems.length;
    const search = <MatchSearchBar query={query} onSearch={setQuery} count={totalItems} />;
    if (query && totalItems === 0) return <div className="space-y-6">{search}</div>;
    const orderToggle = (<div className="flex flex-wrap gap-2">
      <Button variant={orderMode === "time" ? "default" : "outline"} size="sm" onClick={() => setOrderMode("time")}>
        <ListOrdered className="h-4 w-4 mr-1"/>{tr(" Visualizar jogos por ordem de hor\u00E1rios")}</Button>
      <Button variant={orderMode === "group" ? "default" : "outline"} size="sm" onClick={() => setOrderMode("group")}>
        <Layers className="h-4 w-4 mr-1"/>{" "}
        {isGroup ? tr("Visualizar jogos por ordem de grupo") : tr("Visualizar jogos por ordem de mesa")}
      </Button>
    </div>);
    // ===== Elimination (non-group) rendering =====
    if (!isGroup) {
        if (eliminationItems.length === 0) {
            return (<div className="space-y-6">{search}
          <p className="text-sm text-muted-foreground">{description}</p>
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground">
              <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-40"/>
              <p>{tr("Ainda n\u00E3o h\u00E1 confrontos cadastrados para a ")}{tr(activeFase)}.</p>
            </CardContent>
          </Card>
        </div>);
        }
        const dateBuckets = new Map<string, typeof eliminationItems>();
        for (const it of eliminationItems) {
            const key = it.schedule?.data_partida || NO_DATE_KEY;
            const arr = dateBuckets.get(key) || [];
            arr.push(it);
            dateBuckets.set(key, arr);
        }
        const dateEntries = Array.from(dateBuckets.entries())
            .sort(([a], [b]) => {
            if (a === NO_DATE_KEY)
                return 1;
            if (b === NO_DATE_KEY)
                return -1;
            return a.localeCompare(b);
        })
            .map(([date, items]) => [
            date,
            [...items].sort((a, b) => {
                const ha = a.schedule?.horario || "99:99";
                const hb = b.schedule?.horario || "99:99";
                return ha.localeCompare(hb);
            }),
        ] as const);
        const mesaSorted = [...eliminationItems].sort((a, b) => {
            if (a.fase !== b.fase)
                return a.fase === SIDE_FASE_3RD ? 1 : -1;
            return a.mesa - b.mesa;
        });
        if (orderMode === "group") {
            return (<div className="space-y-6">{search}
          <p className="text-sm text-muted-foreground">{description}</p>
          {orderToggle}
          {viewMode === "table" ? (<Card>
              <CardContent className="pt-4">
                <div className="rounded-md border overflow-x-auto">
                  <Table className="min-w-max">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="whitespace-nowrap">{tr("Mesa")}</TableHead>
                        <TableHead className="whitespace-nowrap">{tr("Confronto")}</TableHead>
                        <TableHead className="whitespace-nowrap">{tr("Data")}</TableHead>
                        <TableHead className="whitespace-nowrap">{tr("Hor\u00E1rio")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {mesaSorted.map(it => (<TableRow key={`m-${it.fase}-${it.mesa}-${it.player1_id}`}>
                          <TableCell className="whitespace-nowrap tabular-nums">{tr("Mesa ")}{it.mesa}
                            {it.fase === SIDE_FASE_3RD && (<span className="ml-2 text-xs text-amber-700 dark:text-amber-300">{tr("(3\u00BA lugar)")}</span>)}
                          </TableCell>
                          <TableCell className={`font-medium ${noWrapText}`}>
                            {displayName(playerMap.get(it.player1_id))}{tr(" x ")}{displayName(playerMap.get(it.player2_id))}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {it.schedule?.data_partida ? formatDate(it.schedule.data_partida) : tr("Sem data definida")}
                          </TableCell>
                          <TableCell className="tabular-nums whitespace-nowrap">
                            {it.schedule?.horario ? it.schedule.horario.slice(0, 5) : note(it.schedule)}
                          </TableCell>
                        </TableRow>))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>) : (<div className="space-y-4">
              {mesaSorted.map(it => (<Card key={`ml-${it.fase}-${it.mesa}-${it.player1_id}`}>
                  <CardContent className="pt-4">
                    <h3 className="font-semibold mb-3 flex items-center gap-2">
                      <Layers className="h-4 w-4"/>{tr(" Mesa ")}{it.mesa}
                      {it.fase === SIDE_FASE_3RD && (<span className="text-xs font-medium text-amber-700 dark:text-amber-300">{tr("\u2014 Disputa de 3\u00BA Lugar")}</span>)}
                    </h3>
                    <div className={`rounded-md border bg-muted/30 min-w-0 overflow-hidden ${compactCardPadding}`}>
                      <h3 className={`text-base sm:text-lg font-semibold ${scrollLine}`}>
                        <span className="public-line-content">
                          <span>{keepTogether(displayName(playerMap.get(it.player1_id)))}</span>{" "}
                          <span className="text-muted-foreground font-normal">{tr("x")}</span>{" "}
                          <span>{keepTogether(displayName(playerMap.get(it.player2_id)))}</span>
                          {it.fase === "Final" && (<span className="ml-2 text-xs font-semibold text-amber-700 dark:text-amber-300">{tr("\u2014 grande final!")}</span>)}
                        </span>
                      </h3>
                      <div className={`text-sm font-medium tabular-nums mt-1 ${scrollLine}`}>
                        <span className="public-line-content">
                          {keepTogether(it.schedule?.data_partida ? formatDate(it.schedule.data_partida) : tr("Sem data definida"))}
                          {"\u00A0\u00B7\u00A0"}
                          <Clock className="inline h-3.5 w-3.5 align-[-2px]"/>{" "}
                          {keepTogether(it.schedule?.horario ? it.schedule.horario.slice(0, 5) : note(it.schedule))}
                        </span>
                      </div>
                    </div>
                  </CardContent>
                </Card>))}
            </div>)}
        </div>);
        }
        return (<div className="space-y-6">{search}
        <p className="text-sm text-muted-foreground">{description}</p>

        {orderToggle}



        {viewMode === "table" ? (<Card>
            <CardContent className="pt-4">
              <div className="rounded-md border overflow-x-auto">
                <Table className="min-w-max">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="whitespace-nowrap">{tr("Data")}</TableHead>
                      <TableHead className="whitespace-nowrap">{tr("Mesa")}</TableHead>
                      <TableHead className="whitespace-nowrap">{tr("Confronto")}</TableHead>
                      <TableHead className="whitespace-nowrap">{tr("Hor\u00E1rio")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {dateEntries.flatMap(([date, items]) => items.map(it => (<TableRow key={`${date}-${it.fase}-${it.mesa}-${it.player1_id}`}>
                          <TableCell className="whitespace-nowrap">
                            {date === NO_DATE_KEY ? tr("Sem data definida") : formatDate(date)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">{tr("Mesa ")}{it.mesa}
                            {it.fase === SIDE_FASE_3RD && (<span className="ml-2 text-xs text-amber-700 dark:text-amber-300">{tr("(3\u00BA lugar)")}</span>)}
                          </TableCell>
                          <TableCell className={`font-medium ${noWrapText}`}>
                            {displayName(playerMap.get(it.player1_id))}{tr(" x ")}{displayName(playerMap.get(it.player2_id))}
                            {it.fase === "Final" && (<span className="ml-2 text-xs font-semibold text-amber-700 dark:text-amber-300">{tr("\u2014 grande final!")}</span>)}
                          </TableCell>
                          <TableCell className="tabular-nums whitespace-nowrap">
                            {it.schedule?.horario ? it.schedule.horario.slice(0, 5) : note(it.schedule)}
                          </TableCell>
                        </TableRow>)))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>) : (<div className="space-y-4">
            {dateEntries.map(([date, items]) => (<Card key={date}>
                <CardContent className="pt-4">
                  <h3 className="font-semibold mb-3 flex items-center gap-2">
                    <CalendarDays className="h-4 w-4"/> {date === NO_DATE_KEY ? tr("Sem data definida") : formatDate(date)}
                  </h3>
                  <div className="space-y-2">
                    {items.map(it => (<div key={`${it.fase}-${it.mesa}-${it.player1_id}`} className={`rounded-md border bg-muted/30 min-w-0 overflow-hidden ${compactCardPadding}`}>
                        <h3 className={`text-base sm:text-lg font-semibold ${scrollLine}`}>
                          <span className="public-line-content">
                            <span>{keepTogether(displayName(playerMap.get(it.player1_id)))}</span>{" "}
                            <span className="text-muted-foreground font-normal">{tr("x")}</span>{" "}
                            <span>{keepTogether(displayName(playerMap.get(it.player2_id)))}</span>{" "}
                            <span className="text-muted-foreground font-normal text-sm">{keepTogether(tr("(mesa {0})", { "0": it.mesa }))}</span>
                            {it.fase === SIDE_FASE_3RD && (<span className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-300">{tr("\u2014 Disputa de 3\u00BA Lugar")}</span>)}
                            {it.fase === "Final" && (<span className="ml-2 text-xs font-semibold text-amber-700 dark:text-amber-300">{tr("\u2014 grande final!")}</span>)}
                          </span>
                        </h3>
                        <div className={`text-sm font-medium tabular-nums mt-1 ${scrollLine}`}>
                          <span className="public-line-content">
                            <Clock className="inline h-3.5 w-3.5 align-[-2px]"/>{" "}
                            {keepTogether(it.schedule?.horario ? it.schedule.horario.slice(0, 5) : note(it.schedule))}
                          </span>
                        </div>
                      </div>))}
                  </div>
                </CardContent>
              </Card>))}
          </div>)}
      </div>);
    }
    // ===== Group phase rendering (existing) =====

    const groupByGroup = (items: Schedule[]) => {
        const map = new Map<string, Schedule[]>();
        const sorted = [...items].sort((a, b) => {
            if (a.grupo !== b.grupo)
                return a.grupo.localeCompare(b.grupo, undefined, { numeric: true });
            const da = a.data_partida || "9999-12-31";
            const db = b.data_partida || "9999-12-31";
            if (da !== db)
                return da.localeCompare(db);
            return (a.horario || "99:99").localeCompare(b.horario || "99:99");
        });
        for (const s of sorted) {
            const arr = map.get(s.grupo) || [];
            arr.push(s);
            map.set(s.grupo, arr);
        }
        return Array.from(map.entries());
    };
    const renderByGroupTable = (items: Schedule[]) => (<Card>
      <CardContent className="pt-4">
        <div className="rounded-md border overflow-x-auto">
          <Table className="min-w-max">
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">{tr("Grupo")}</TableHead>
                <TableHead className="whitespace-nowrap">{tr("Confronto")}</TableHead>
                <TableHead className="whitespace-nowrap">{tr("Data")}</TableHead>
                <TableHead className="whitespace-nowrap">{tr("Hor\u00E1rio")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groupByGroup(items).flatMap(([grupo, rows]) => rows.map((s, idx) => (<TableRow key={s.id}>
                    <TableCell className="whitespace-nowrap">{idx === 0 ? formatGroupLabel(grupo) : ""}</TableCell>
                    <TableCell className={`font-medium ${noWrapText}`}>
                      {displayName(playerMap.get(s.player1_id))}{tr(" x ")}{displayName(playerMap.get(s.player2_id))}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {s.data_partida ? formatDate(s.data_partida) : tr("Sem data definida")}
                    </TableCell>
                    <TableCell className="tabular-nums whitespace-nowrap">
                      {s.horario ? s.horario.slice(0, 5) : note(s)}
                    </TableCell>
                  </TableRow>)))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>);
    const renderByGroupList = (items: Schedule[]) => (<div className="space-y-4">
      {groupByGroup(items).map(([grupo, rows]) => (<Card key={grupo}>
          <CardContent className="pt-4">
            <h3 className="font-semibold mb-3 flex items-center gap-2">
              <Layers className="h-4 w-4"/> {formatGroupLabel(grupo)}
            </h3>
            <div className="space-y-2">
              {rows.map(s => (<div key={s.id} className={`rounded-md border bg-muted/30 min-w-0 overflow-hidden ${compactCardPadding}`}>
                  <h3 className={`text-base sm:text-lg font-semibold ${scrollLine}`}>
                    <span className="public-line-content">
                      <span>{keepTogether(displayName(playerMap.get(s.player1_id)))}</span>{" "}
                      <span className="text-muted-foreground font-normal">{tr("x")}</span>{" "}
                      <span>{keepTogether(displayName(playerMap.get(s.player2_id)))}</span>
                    </span>
                  </h3>
                  <div className={`text-sm font-medium tabular-nums mt-1 ${scrollLine}`}>
                    <span className="public-line-content">
                      <CalendarDays className="inline h-3.5 w-3.5 align-[-2px]"/>{" "}
                      {keepTogether(s.data_partida ? formatDate(s.data_partida) : tr("Sem data definida"))}
                      {"\u00A0\u00B7\u00A0"}
                      <Clock className="inline h-3.5 w-3.5 align-[-2px]"/>{" "}
                      {keepTogether(s.horario ? s.horario.slice(0, 5) : note(s))}
                    </span>
                  </div>
                </div>))}
            </div>
          </CardContent>
        </Card>))}
    </div>);
    const renderRoundTable = (items: Schedule[]) => (<Card>
      <CardContent className="pt-4">
        <div className="rounded-md border overflow-x-auto">
          <Table className="min-w-max">
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">{tr("Data")}</TableHead>
                <TableHead className="whitespace-nowrap">{tr("Grupo")}</TableHead>
                <TableHead className="whitespace-nowrap">{tr("Confronto")}</TableHead>
                <TableHead className="whitespace-nowrap">{tr("Hor\u00E1rio")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groupByDate(items).flatMap(([date, rows]) => rows.map(s => (<TableRow key={s.id}>
                    <TableCell className="whitespace-nowrap">
                      {date === NO_DATE_KEY ? tr("Sem data definida") : formatDate(date)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{formatGroupLabel(s.grupo)}</TableCell>
                    <TableCell className={`font-medium ${noWrapText}`}>
                      {displayName(playerMap.get(s.player1_id))}{tr(" x ")}{displayName(playerMap.get(s.player2_id))}
                    </TableCell>
                    <TableCell className="tabular-nums whitespace-nowrap">
                      {s.horario ? s.horario.slice(0, 5) : note(s)}
                    </TableCell>
                  </TableRow>)))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>);
    const renderRoundList = (items: Schedule[]) => (<div className="space-y-4">
      {groupByDate(items).map(([date, rows]) => (<Card key={date}>
          <CardContent className="pt-4">
            <h3 className="font-semibold mb-3 flex items-center gap-2">
              <CalendarDays className="h-4 w-4"/> {date === NO_DATE_KEY ? tr("Sem data definida") : formatDate(date)}
            </h3>
            <div className="space-y-2">
              {rows.map(s => (<div key={s.id} className={`rounded-md border bg-muted/30 min-w-0 overflow-hidden ${compactCardPadding}`}>
                  <h3 className={`text-base sm:text-lg font-semibold ${scrollLine}`}>
                    <span className="public-line-content">
                      <span>{keepTogether(displayName(playerMap.get(s.player1_id)))}</span>{" "}
                      <span className="text-muted-foreground font-normal">{tr("x")}</span>{" "}
                      <span>{keepTogether(displayName(playerMap.get(s.player2_id)))}</span>{" "}
                      <span className="text-muted-foreground font-normal text-sm">{keepTogether(`(${formatGroupLabel(s.grupo).toLowerCase()})`)}</span>
                    </span>
                  </h3>
                  <div className={`text-sm font-medium tabular-nums mt-1 ${scrollLine}`}>
                    <span className="public-line-content">
                      <Clock className="inline h-3.5 w-3.5 align-[-2px]"/>{" "}
                      {keepTogether(s.horario ? s.horario.slice(0, 5) : note(s))}
                    </span>
                  </div>
                </div>))}
            </div>
          </CardContent>
        </Card>))}
    </div>);
    return (<div className="space-y-6">{search}
      <p className="text-sm text-muted-foreground">{description}</p>

      {totalItems > 0 && orderToggle}

      {totalItems === 0 ? (<Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-40"/>
            <p>{tr("Nenhum confronto pendente para exibir.")}</p>
          </CardContent>
        </Card>) : (visibleSchedulesByRound.map(({ round, items }) => (<section key={round} className="space-y-3">
            <h2 className="text-lg font-semibold">{tr("Rodada ")}{round}
              {totalRounds ? ` de ${totalRounds}` : ""}
              {round === currentRound ? tr(" (rodada atual)") : tr(" (rodada futura)")}
            </h2>
            {items.length === 0 ? (<Card>
                <CardContent className="py-8 text-center text-muted-foreground text-sm">{tr("Nenhum confronto pendente nesta rodada.")}</CardContent>
              </Card>) : orderMode === "group" ? (viewMode === "table" ? renderByGroupTable(items) : renderByGroupList(items)) : viewMode === "table" ? (renderRoundTable(items)) : (renderRoundList(items))}
          </section>)))}
    </div>);
}
