import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setPublicLanguage } from "@/lib/publicI18n";
import { afterEach, describe, expect, it } from "vitest";
import PublicSchedule from "./PublicSchedule";
import type { Tables } from "@/integrations/supabase/types";

afterEach(cleanup);

const players = [
  { id: "a", nome_completo: "Jogador Alfa", nick_playroom: null },
  { id: "b", nome_completo: "Jogador Beta", nick_playroom: null },
];
const matchup = (fase: string) => ({
  id: "match", fase, grupo: fase, player1_id: "a", player2_id: "b",
  published: true, created_at: "2026-10-27T20:00:00Z",
} as Tables<"matchups">);
const schedule = (grupo: string, data_partida = "2020-01-01") => ({
  id: grupo, grupo, data_partida, player1_id: "b", player2_id: "a",
  horario: "19:30:00", created_at: "2026-01-01T00:00:00Z",
} as Tables<"match_schedule">);

it("filters published groups by member and date, announces counts and restores the list", () => {
  const teams = [{ ...players[0], is_team: true }, players[1], { ...players[1], id: "c", nick_playroom: "Outro" }];
  const first = { ...matchup("Fase de Grupos"), grupo: "2", rodada: 1 };
  const second = { ...first, grupo: "20", id: "m2", player1_id: "c" };
  const hidden = { ...first, published: false, id: "m3", player2_id: "c" };
  const items = [first, second, hidden].map(m => ({ ...schedule(m.grupo, "2099-12-19"), id: m.id,
    matchup_id: m.id, rodada: 1, player1_id: m.player1_id, player2_id: m.player2_id }));
  render(<PublicSchedule players={teams} teamMembers={{ a: [{ nick: "Hapolo" }] }}
    matchups={[first, second, hidden]} schedules={items} mainFases={["Fase de Grupos"]} />);
  const input = screen.getByRole("searchbox");
  expect(screen.getByRole("status")).toHaveTextContent("2 confrontos encontrados");
  fireEvent.change(input, { target: { value: "grupo2 hapolo 19/12" } });
  fireEvent.submit(screen.getByRole("search"));
  expect(screen.getByRole("status")).toHaveTextContent("1 confronto encontrado");
  expect(screen.queryByText(/Outro/)).toBeNull();
  fireEvent.change(input, { target: { value: "grupo 99" } });
  fireEvent.click(screen.getByRole("button", { name: "Pesquisar" }));
  expect(screen.getByRole("status")).toHaveTextContent("Nenhum confronto encontrado");
  fireEvent.click(screen.getByRole("button", { name: "Limpar pesquisa" }));
  expect(input).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("2 confrontos encontrados");
});

it("keeps the assigned table number when searching knockout stages", () => {
  render(<PublicSchedule players={players} matchups={[{ ...matchup("Final"), mesa_numero: 4 }]}
    mainFases={["Final"]} schedules={[]} viewMode="table" />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "mesa 4" } });
  fireEvent.submit(screen.getByRole("search"));
  expect(screen.getByRole("status")).toHaveTextContent("1 confronto encontrado");
});

describe("public elimination schedule phase isolation", () => {
  it("uses the linked matchup instead of a later schedule for the same opponents", () => {
    const current = { ...matchup("Final"), rodada: 1 };
    const correct = { ...schedule("Final", "2099-01-01"), matchup_id: current.id, rodada: 1, horario: "10:00:00" };
    const other = { ...schedule("Final", "2099-01-02"), matchup_id: "other-match", rodada: 2, created_at: "2027-01-01" };
    render(<PublicSchedule players={players} matchups={[current]} mainFases={["Final"]} schedules={[correct, other]} />);
    expect(screen.getByText("10:00")).toBeInTheDocument();
    expect(screen.queryByText("19:30")).not.toBeInTheDocument();
  });
  it("uses the standard translated label instead of an old machine translation", () => {
    window.history.replaceState(null, "", "/p/test");
    act(() => setPublicLanguage("en"));
    try {
      const item = { ...schedule("Segunda Fase", "2099-01-01"), horario: null, observacao: "a definir:" };
      render(<PublicSchedule players={players} matchups={[matchup("Segunda Fase")]} mainFases={["Segunda Fase"]} schedules={[item]}
        translations={[{ kind: "note", source_id: item.id, source_text: item.observacao, source_hash: "x", text: "To be defined:", status: "ready", reviewed: false }]} />);
      expect(screen.getByText("To be confirmed", { exact: false })).toBeInTheDocument();
      expect(screen.queryByText("To be defined:")).not.toBeInTheDocument();
    } finally { cleanup(); act(() => setPublicLanguage("pt")); window.history.replaceState(null, "", "/"); }
  });
  it.each(["2", "Primeira Fase"])("keeps new matchup visible despite old schedule in %s", (oldPhase) => {
    render(<PublicSchedule players={players} matchups={[matchup("Segunda Fase")]}
      mainFases={["Segunda Fase"]} schedules={[schedule(oldPhase)]} />);
    expect(screen.getByText(/Jogador Alfa/)).toBeInTheDocument();
    expect(screen.queryByText("19:30")).not.toBeInTheDocument();
  });

  it("uses the current phase schedule even when player order is reversed", () => {
    render(<PublicSchedule players={players} matchups={[matchup("Segunda Fase")]}
      mainFases={["Segunda Fase"]} schedules={[schedule("2"), schedule("Segunda Fase", "2099-01-01")]} />);
    expect(screen.getByText(/Jogador Alfa/)).toBeInTheDocument();
    expect(screen.getByText("19:30")).toBeInTheDocument();
  });

  it("keeps third-place matchup visible independently of old final schedules", () => {
    render(<PublicSchedule players={players} matchups={[matchup("Disputa de 3º Lugar")]}
      mainFases={["Final"]} schedules={[schedule("Final")]} />);
    expect(screen.getByText(/Jogador Alfa/)).toBeInTheDocument();
  });
});
