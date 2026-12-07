import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AutomaticSchedule from "./AutomaticSchedule";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), drafts: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (name: string, args: unknown) => (
  name === "list_schedule_drafts" || name === "write_schedule_draft" ? mocks.drafts(name, args) : mocks.rpc(name, args)
) } }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.drafts.mockReset().mockImplementation(async (name: string) => name === "list_schedule_drafts"
    ? { data: { owner: "admin", drafts: [] }, error: null }
    : { data: "version", error: null });
});
const plan = { token: "revision", preserved: 1, finished: 0, rows: [{ matchup_id: "m1", player1: "Alpha", player2: "Beta", grupo: "Final", rodada: null, mesa: 1, data_partida: "2099-01-03", horario: "15:00", reason: "fim_de_semana" }] };
function fillOptions() {
  fireEvent.change(screen.getByLabelText("Data inicial dos jogos"), { target: { value: "2099-01-01" } });
  fireEvent.change(screen.getByLabelText("Máximo de jogos por dia"), { target: { value: "2" } });
}
async function generatePreview() {
  const button = screen.getByRole("button", { name: "Gerar prévia dos horários" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}
describe("automatic match scheduling preview", () => {
  it("resumes the saved edits on a fresh preview and flags changed matchups", async () => {
    mocks.drafts.mockImplementation(async (name: string) => name === "write_schedule_draft"
      ? { data: "new-version", error: null }
      : { data: { owner: "admin", drafts: [{ round_key: 0, version: "old-version", payload: {
          options: { startDate: "2099-01-01", dailyLimit: "4" }, pendingIds: ["m1", "removed"],
          edits: [
            { matchup_id: "m1", data_partida: "2099-01-04", horario: "18:35", label: "Alpha × Beta" },
            { matchup_id: "removed", data_partida: "2099-01-05", horario: "20:00", label: "Gamma × Delta" },
          ],
        } }] }, error: null });
    mocks.rpc.mockResolvedValueOnce({ data: {
      ...plan, token: "fresh", rows: [...plan.rows, { ...plan.rows[0], matchup_id: "new", player1: "Mary", player2: "Helen" }],
    }, error: null });
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Continuar rascunho" }));
    expect(await screen.findByText(/Gamma × Delta/)).toBeInTheDocument();
    expect(screen.getAllByLabelText("Horário de Brasília")[0]).toHaveValue("18:35");
    expect(screen.getAllByLabelText("Horário de Brasília")[1]).toHaveValue("15:00");
    expect(mocks.rpc).toHaveBeenCalledWith("preview_match_schedule", expect.objectContaining({ daily_limit: 4 }));
    await waitFor(() => expect(mocks.drafts).toHaveBeenCalledWith("write_schedule_draft", expect.objectContaining({ expected_version: "old-version" })));
  });
  it("previews without saving, then submits only edited dates with the original revision", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: plan, error: null }).mockResolvedValueOnce({ data: 1, error: null });
    const saved = vi.fn();
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={saved} />);
    fillOptions();
    await generatePreview();
    expect(await screen.findByText("Mesa 1 — Alpha × Beta")).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("preview_match_schedule", { tid: "t1", phase: "Final", round_number: null, start_date: "2099-01-01", daily_limit: 2 });
    fireEvent.change(screen.getByLabelText("Horário de Brasília"), { target: { value: "17:35" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar todos os horários" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenLastCalledWith("save_automatic_match_schedule", expect.objectContaining({ expected_token: "revision", edits: [{ matchup_id: "m1", data_partida: "2099-01-03", horario: "17:35" }] }));
  });
  it("discards the preview when the daily limit changes", async () => {
    mocks.rpc.mockResolvedValue({ data: plan, error: null });
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={vi.fn()} />);
    fillOptions();
    await generatePreview();
    await screen.findByText("Mesa 1 — Alpha × Beta");
    fireEvent.change(screen.getByLabelText("Máximo de jogos por dia"), { target: { value: "3" } });
    expect(screen.queryByRole("button", { name: "Salvar todos os horários" })).not.toBeInTheDocument();
  });
  it("counts preserved games and saves above either limit only after confirmation", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: {
      ...plan,
      daily_counts: [{ data_partida: "2099-01-04", total: 2 }],
      slot_counts: [{ data_partida: "2099-01-04", horario: "15:00", total: 2 }],
    }, error: null }).mockResolvedValueOnce({ data: 1, error: null });
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={vi.fn()} />);
    fillOptions();
    await generatePreview();
    fireEvent.change(await screen.findByLabelText("Data do jogo"), { target: { value: "2099-01-04" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar todos os horários" }));
    expect(screen.getByText(/04\/01\/2099 terá 3 jogos/)).toBeInTheDocument();
    expect(screen.getByText(/04\/01\/2099 às 15:00 terá 3 jogos/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Voltar para editar" }));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Salvar todos os horários" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e salvar" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenLastCalledWith("save_automatic_match_schedule", expect.objectContaining({ allow_limit_override: true })));
  });
  it("keeps the preview and reports a rejected save without claiming success", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: plan, error: null }).mockResolvedValueOnce({ data: null, error: { message: "Gere a prévia novamente." } });
    const saved = vi.fn();
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={saved} />);
    fillOptions();
    await generatePreview();
    await screen.findByText("Mesa 1 — Alpha × Beta");
    fireEvent.click(screen.getByRole("button", { name: "Salvar todos os horários" }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Gere a prévia novamente."));
    expect(saved).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });
  it("offers confirmation when updated server counts exceed a limit", async () => {
    const warning = "03/01/2099: 4 jogos, 2 acima do limite diário de 2.";
    mocks.rpc.mockResolvedValueOnce({ data: plan, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "P0429", details: JSON.stringify([warning]) } })
      .mockResolvedValueOnce({ data: 1, error: null });
    const saved = vi.fn();
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={saved} />);
    fillOptions();
    await generatePreview();
    fireEvent.change(await screen.findByLabelText("Horário de Brasília"), { target: { value: "17:35" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar todos os horários" }));
    expect(await screen.findByText(warning)).toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e salvar" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenLastCalledWith("save_automatic_match_schedule", expect.objectContaining({
      allow_limit_override: true,
      edits: [{ matchup_id: "m1", data_partida: "2099-01-03", horario: "17:35" }],
    }));
  });
  it("warns below half the daily maximum and updates the warning after an edit", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: {
      ...plan,
      daily_counts: [{ data_partida: "2099-01-04", total: 1 }],
    }, error: null }).mockResolvedValueOnce({ data: 1, error: null });
    const saved = vi.fn();
    render(<AutomaticSchedule tournamentId="t1" phase="Final" rounds={[]} onSaved={saved} />);
    fireEvent.change(screen.getByLabelText("Data inicial dos jogos"), { target: { value: "2099-01-01" } });
    await generatePreview();
    expect(await screen.findByText(/03\/01\/2099 terá 1 jogo/)).toBeInTheDocument();
    expect(screen.getByText(/04\/01\/2099 terá 1 jogo/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Data do jogo"), { target: { value: "2099-01-04" } });
    expect(screen.queryByText("Dias com menos da metade do máximo de jogos")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Data do jogo"), { target: { value: "2099-01-03" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar todos os horários" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(mocks.rpc.mock.lastCall?.[1]).not.toHaveProperty("allow_limit_override");
  });
});
