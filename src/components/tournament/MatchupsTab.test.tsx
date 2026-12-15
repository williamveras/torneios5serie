import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import MatchupsTab from "./MatchupsTab";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/useMainFases", () => ({ useMainFases: () => null }));
vi.mock("./AutomaticSchedule", () => ({ default: () => null, ScheduleOptionsFields: () => null }));
vi.mock("@/lib/fetchAll", () => ({
  fetchAllMatchResults: async () => [],
  fetchCalendarRows: async (table: string) => ({ data: ["2", "20"].map(grupo => ({
    id: grupo, grupo, fase: "Fase de Grupos", player1_id: grupo, player2_id: "b", rodada: 1,
    ...(table === "match_schedule" ? { matchup_id: grupo, horario: "20:00:00", data_partida: "2026-12-19" } : {}),
  })) }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (table: string) => {
  const data = table === "players" ? [
    { id: "2", nome_completo: "Equipe Alfa", is_team: true, grupo: "2" },
    { id: "20", nome_completo: "Equipe Beta", grupo: "20" },
    { id: "b", nome_completo: "Equipe Gama" },
  ] : table === "team_members" ? [{ team_id: "2", member_nick: "NunoPortugal" }] : [];
  return { select() { return this; }, eq() { return this; }, order() { return this; }, maybeSingle: () => ({ data: null }), data };
} } }));
afterEach(cleanup);

it("filters saved matches by team member without exposing round-wide actions", async () => {
  render(<MatchupsTab tournamentId="t" onScheduleMatchup={vi.fn()} />);
  await screen.findByText(/Equipe Beta/);
  expect(screen.getByText("Apagar rodada")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nuno sábado grupo2" } });
  fireEvent.submit(screen.getByRole("search"));
  expect(screen.getByText(/Equipe Alfa/)).toBeVisible();
  expect(screen.queryByText(/Equipe Beta/)).toBeNull();
  expect(screen.queryByText("Apagar rodada")).toBeNull();
  fireEvent.click(screen.getByText("Limpar pesquisa"));
  expect(screen.getByText(/Equipe Beta/)).toBeVisible();
  expect(screen.getByText("Apagar rodada")).toBeVisible();
});
