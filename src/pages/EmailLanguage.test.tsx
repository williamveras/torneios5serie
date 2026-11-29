import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmailLanguage from "./EmailLanguage";
import { setPublicLanguage } from "@/lib/publicI18n";
const rpc=vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
beforeEach(() => { rpc.mockReset(); window.history.replaceState(null,"","/email-language#test-token"); act(() => setPublicLanguage("pt")); });
afterEach(() => { cleanup(); act(() => setPublicLanguage("pt")); window.history.replaceState(null,"","/"); });
describe("email language preference", () => {
  it("does not save on open or selection; saves only when the recipient confirms", async () => {
    rpc.mockResolvedValueOnce({data:"pt",error:null}).mockResolvedValueOnce({data:null,error:null});
    render(<EmailLanguage />);
    const select=await screen.findByLabelText("Idioma de preferência para comunicações");
    expect(rpc).toHaveBeenCalledTimes(1);
    fireEvent.change(select,{target:{value:"it"}});
    expect(rpc).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"Salva preferenza"}));
    await screen.findByRole("status");
    expect(rpc).toHaveBeenLastCalledWith("set_communication_language",{preference_token:"test-token",preferred_language:"it"});
    expect(screen.getByText(/WhatsApp.*portoghese/)).toBeInTheDocument();
  });
  it("does not offer saving with an invalid link", async () => {
    rpc.mockResolvedValue({data:null,error:{message:"invalid_preference_link"}});
    render(<EmailLanguage />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("reports errors without claiming that the preference was saved", async () => {
    rpc.mockResolvedValueOnce({data:"pt",error:null}).mockResolvedValueOnce({error:{message:"offline"}});
    render(<EmailLanguage />);
    fireEvent.click(await screen.findByRole("button",{name:"Salvar preferência"}));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
