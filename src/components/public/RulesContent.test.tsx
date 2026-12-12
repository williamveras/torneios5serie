import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import RulesContent from "./RulesContent";
import PublicResultNotes from "./PublicResultNotes";
import PublicResults from "./PublicResults";
vi.mock("./TranslatedText", () => ({ default: ({ source, kind = "rules" }: { source: string; kind?: string }) => <div data-kind={kind}>{source}</div> }));
afterEach(cleanup);
it.each(["list", "table"] as const)("uses the match time publicly and posting time in statistics (%s)", mode => {
  const rows = ["a", "b"].map((id, i) => ({
    id, player_id: id, grupo: "1", rodada: 1, fase: "Fase de Grupos", pontos_jogo: i, pontos_mesa: 10,
    created_at: "2027-01-01T23:11:00Z", data_partida: "31/12", horario: "20:00", penalidades: "Sem penalidades",
  }));
  const props = { players: rows.map(r => ({ id: r.id, nome_completo: r.id, nick_playroom: null })),
    phaseStatuses: [], moderators: [], viewMode: mode, defaultExpanded: true };
  const agenda = { player1_id: "b", player2_id: "a", grupo: "1", rodada: 1, data_partida: "2026-12-31", horario: "19:00:00" };
  const schedules = [{ ...agenda, rodada: 2, horario: "17:00:00" }, agenda] as any;
  const view = render(<PublicResults {...props} results={rows as any} schedules={schedules} />);
  expect(view.container).toHaveTextContent("20:00");
  expect(view.container).toHaveTextContent("31/12");
  expect(view.container).not.toHaveTextContent("20:11");
  view.rerender(<PublicResults {...props} results={rows.map(r => ({ ...r, horario: null, data_partida: null })) as any} schedules={schedules} />);
  expect(view.container).toHaveTextContent("19:00");
  view.rerender(<PublicResults {...props} results={rows as any} />);
  expect(view.container).toHaveTextContent("01/01");
  expect(mode === "list" ? screen.getByRole("article").getAttribute("aria-label") : view.container.textContent).toContain("20:11");
});
it("shows the summary first and opens the full rules on request", () => {
  render(<RulesContent tournamentId="t" regulamento="Full rules" resumo="Short rules" />);
  expect(screen.getByText("Short rules")).toHaveAttribute("data-kind", "rules_summary");
  expect(screen.queryByText("Full rules")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Ver regulamento completo" }));
  expect(screen.getByText("Full rules")).toBeVisible();
});
it.each([null, "", "  \n "])("keeps full rules without a link when summary is %s", resumo => {
  render(<RulesContent tournamentId="t" regulamento="Full rules" resumo={resumo} />);
  expect(screen.getByText("Full rules")).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
it("deduplicates shared comments, keeps different notes and escapes markup", () => {
  const { container } = render(<PublicResultNotes results={[
    { id: "b", tournament_id: "t", comentario: "Note" },
    { id: "a", tournament_id: "t", comentario: "Note" },
    { id: "c", tournament_id: "t", comentario: "<script>bad()</script>" },
    { id: "d", tournament_id: "t", comentario: " " },
  ]} />);
  expect(screen.getAllByText("Note")).toHaveLength(1);
  expect(screen.getByText("<script>bad()</script>")).toBeVisible();
  expect(container.querySelector("script")).toBeNull();
});
it.each(["Fase de Grupos", "Final"].flatMap(fase => ["list", "table"].map(mode => [fase, mode])))("shows result notes in %s / %s", (fase, mode) => {
  const rows = ["a", "b"].map((id, i) => ({ id, player_id: id, tournament_id: "t", fase, grupo: "1", rodada: 1, pontos_jogo: i, pontos_mesa: 100, penalidades: "Sem penalidades", comentario: "Shared result note", created_at: "2026-11-20T12:00:00Z", registered_by: null }));
  render(<PublicResults results={rows as any} players={rows.map(r => ({ id: r.id, nome_completo: r.id, nick_playroom: null }))} phaseStatuses={[]} moderators={[]} viewMode={mode as any} defaultExpanded />);
  expect(screen.getAllByText("Shared result note")).toHaveLength(1);
});
