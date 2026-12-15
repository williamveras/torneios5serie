import { getPlayerDisplayName, type PlayerDisplayLike } from "./playerDisplay";

export type SearchMembers = Record<string, { nick: string | null }[]>;
type Fixture = {
  player1_id: string;
  player2_id: string;
  grupo?: string;
  rodada?: number | null;
  mesa?: number | null;
  data_partida?: string | null;
  horario?: string | null;
};

const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const weekdays = new Map<string, number>();
for (const locale of ["pt-BR", "en", "es", "fr", "it"]) {
  const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  for (let day = 0; day < 7; day++) {
    const name = normalize(format.format(Date.UTC(2024, 0, 7 + day)));
    weekdays.set(name, day);
    weekdays.set(name.replace("-feira", ""), day);
  }
}

export function matchSearch(query: string, players: (PlayerDisplayLike & { id: string })[], members: SearchMembers = {}): (game: Fixture) => boolean {
  if (!query.trim()) return () => true;
  const names = new Map(players.map(p => [p.id, [
    getPlayerDisplayName(p, ""),
    ...(p.is_team ? (members[p.id] ?? []).map(m => m.nick ?? "") : []),
  ].map(normalize)] as const));
  const tests: ((game: Fixture) => boolean)[] = [];
  const rest = normalize(query).replace(/\b(segunda|terca|quarta|quinta|sexta) feira\b/g, "$1-feira")
    .replace(/\b(grupo|groupe|group|girone|rodada|round|ronda|tour|turno|mesa|table|tavolo)\s*(\d+|[a-z])\b/g,
      (_, label: string, value: string) => {
        const key = ["grupo", "group", "groupe", "girone"].includes(label) ? "grupo"
          : ["mesa", "table", "tavolo"].includes(label) ? "mesa" : "rodada";
        tests.push(game => normalize(String(game[key] ?? "")) === value);
        return " ";
      });
  for (const word of rest.split(/\s+/).filter(Boolean)) {
    const date = word.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
    const day = weekdays.get(word);
    if (date) {
      const suffix = "-" + date[2].padStart(2, "0") + "-" + date[1].padStart(2, "0");
      tests.push(g => date[3] ? g.data_partida === date[3] + suffix : !!g.data_partida?.endsWith(suffix));
    } else if (day !== undefined) {
      tests.push(g => !!g.data_partida && new Date(g.data_partida + "T12:00:00Z").getUTCDay() === day);
    } else if (/^\d{1,2}:\d{2}$/.test(word)) {
      tests.push(g => g.horario?.slice(0, 5) === word.padStart(5, "0"));
    } else {
      tests.push(g => [g.player1_id, g.player2_id].some(id => names.get(id)?.some(name => name.includes(word))));
    }
  }
  return (game: Fixture) => tests.every(test => test(game));
}
