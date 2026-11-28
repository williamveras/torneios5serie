import { expect, it } from "vitest";
import { matchOutcome, outcomeLabel } from "./matchOutcome";
const match = { fase: "Fase de Grupos", grupo: "1", rodada: 2, player1_id: "a", player2_id: "b" };
const row = (player_id: string, pontos_jogo: number, pontos_mesa = 10, rodada = 2) => ({ ...match, player_id, pontos_jogo, pontos_mesa, rodada });
it("does not borrow an opponent result from another round", () => {
  expect(matchOutcome(match, [row("a",3),row("b",0,10,1)]).winnerId).toBeNull();
});
it("respects lower table scores and does not invent a winner for a complete tie", () => {
  expect(matchOutcome(match,[row("a",3,20),row("b",3,10)],true).winnerId).toBe("b");
  expect(matchOutcome(match,[row("a",3),row("b",3)]).state).toMatch(/Empate/);
});
it("distinguishes losses from elimination and final placements", () => {
  expect(outcomeLabel("Fase de Grupos",false)).toBe("Perdeu a partida");
  expect(outcomeLabel("Oitavas de Final",false)).toBe("Eliminado");
  expect(outcomeLabel("Semifinal",false)).toBe("Disputará o terceiro lugar");
  expect(outcomeLabel("Semifinal",false,false)).toBe("Eliminado");
  expect(outcomeLabel("Final",false)).toBe("Vice-campeão");
  expect(outcomeLabel("Disputa de 3º Lugar",false)).toBe("Quarto lugar");
});
