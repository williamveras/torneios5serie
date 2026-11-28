import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import BracketView from "./BracketView";
afterEach(cleanup);
it("shows both players, real table numbers, pending tables and a single phase heading", () => {
  const matches = [1,2].map(n => ({id:String(n),fase:"Oitavas de Final", player1_id:`a${n}`,player2_id:`b${n}`,mesa_numero:n+10,bracket_slot:n,created_at:"2026-01-01"} as any));
  const players = matches.flatMap(m => [m.player1_id,m.player2_id].map(id => ({ id, nome_completo:id,nick_playroom:id })));
  const results = [{player_id:"a1",fase:"Oitavas de Final",pontos_jogo:3,pontos_mesa:100},{player_id:"b1",fase:"Oitavas de Final",pontos_jogo:0,pontos_mesa:50}] as any;
  render(<BracketView title="Classificação parcial — Oitavas de Final" faseOrder={["Oitavas de Final"]} matchups={matches} results={results} players={players}/>);
  expect(screen.getByText("1 de 2 mesas finalizadas")).toBeVisible();
  expect(screen.getByText("Mesa 11 — Finalizada")).toBeVisible();
  expect(screen.getByText("Mesa 12 — Aguardando resultado")).toBeVisible();
  expect(screen.getByText("b2")).toBeVisible();
  expect(screen.getByText("Classificado")).toBeVisible();
  expect(screen.getByText("Eliminado")).toBeVisible();
  expect(screen.queryByText("✓")).not.toBeInTheDocument();
  expect(screen.getAllByRole("heading",{name:/Oitavas/})).toHaveLength(1);
});
