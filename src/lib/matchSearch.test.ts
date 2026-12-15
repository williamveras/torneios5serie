import { expect, it } from "vitest";
import { matchSearch } from "./matchSearch";

const players = [
  { id: "p", nick_playroom: "NunoPortugal", nome_completo: "Privado" },
  { id: "t", is_team: true, nome_completo: "Tropa do Kakáu" },
];
const game = { player1_id: "p", player2_id: "t", grupo: "2", rodada: 3, data_partida: "2026-12-19", horario: "20:00:00" };
const search = (query: string) => matchSearch(query, players, { t: [{ nick: "Hapolo" }] });

it.each(["sabado grupo2", "NUNO sábado", "Tropa do kakau", "hapolo 20:00", "19/12 rodada3", "19/12/2026",
  "Saturday group 2 round 3", "sábado grupo 2 ronda 3", "samedi groupe 2 tour 3", "sabato girone 2 turno 3"])("finds %s", q => {
  expect(search(q)(game)).toBe(true);
});
it.each(["grupo 20", "rodada 30", "domingo", "19/12/2025", "privado", "19:00", "mesa 2"])("rejects %s", q => {
  expect(search(q)(game)).toBe(false);
});
it("matches only the exact group and table and handles unscheduled games", () => {
  expect(search("grupo 2")({ ...game, grupo: "20" })).toBe(false);
  expect(search("mesa 4")({ ...game, mesa: 40 })).toBe(false);
  expect(search("mesa4")({ ...game, mesa: 4, data_partida: null })).toBe(true);
  expect(search("sabado")({ ...game, data_partida: null })).toBe(false);
});
