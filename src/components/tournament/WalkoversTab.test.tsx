import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import WalkoversTab, { type Walkover } from "./WalkoversTab";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
afterEach(() => { cleanup(); rpc.mockReset(); });

const first: Walkover = {
  id: "one", revision: "0", player: "Equipe Alfa", opponent: "Beta", phase: "Fase de Grupos", group: "2", round: 1,
  status: "pending", registered: "2026-01-01T22:00:00Z", date: "01/01", inactive: false, history: [],
  contacts: [{ name: "Ágata", phone: "351900000000" }],
};
async function setup() {
  rpc.mockImplementation(async (name: string) => name === "wo_control" ? { data: [first,
    { ...first, id: "two", round: 2, status: "paid" },
    { ...first, id: "three", group: "20", player: "Outro", contacts: [], status: "eliminated", inactive: true },
  ] } : { error: null });
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{ queries:{ retry:false } }})}>
    <WalkoversTab tournamentId="cup" />
  </QueryClientProvider>);
  await screen.findByText("Controle de W.O.");
}
it("filters by member, group, round and status without changing tournament totals", async () => {
  await setup();
  expect(screen.getByText(/Em aberto/)).toHaveTextContent(/1.*10,00/);
  fireEvent.change(screen.getByLabelText("Grupo"), { target: { value: "2" } });
  expect(screen.queryByText("Outro")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "agata" } });
  fireEvent.change(screen.getByLabelText("Rodada"), { target: { value: "2" } });
  expect(screen.getByRole("status")).toHaveTextContent("exibidas: 1");
  expect(screen.queryByText("Eliminar por W.O.")).toBeNull();
  expect(screen.getByText(/Multas aplicadas/)).toHaveTextContent(/3.*30,00/);
  fireEvent.click(screen.getByText("Limpar filtros"));
  fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "open" } });
  expect(screen.getByRole("link")).toHaveAttribute("href", "https://wa.me/351900000000");
});
it("requires confirmation and sends only the selected occurrence with its revision", async () => {
  await setup();
  fireEvent.click(screen.getByText("Eliminar por W.O."));
  fireEvent.click(screen.getByText("Cancelar"));
  expect(rpc).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Eliminar por W.O."));
  fireEvent.click(screen.getByText("Confirmar eliminação"));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("wo_record", {
    tid:"cup", rid:"one", revision_token:"0", operation:"eliminate", memo:null,
  }));
});
