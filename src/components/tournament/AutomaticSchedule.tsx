import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";

export type ScheduleOptions = { startDate: string; dailyLimit: string };
export function ScheduleOptionsFields({ value, onChange, prefix }: { value: ScheduleOptions; onChange: (v: ScheduleOptions) => void; prefix: string }) {
  return <div className="flex flex-wrap gap-3">
    <div><Label htmlFor={`${prefix}-start`}>Data inicial dos jogos</Label><Input id={`${prefix}-start`} type="date" value={value.startDate} onChange={e => onChange({ ...value, startDate: e.target.value })} /></div>
    <div><Label htmlFor={`${prefix}-limit`}>Máximo de jogos por dia</Label><Input id={`${prefix}-limit`} type="number" min={1} max={1000} step={1} value={value.dailyLimit} onChange={e => onChange({ ...value, dailyLimit: e.target.value })} /></div>
  </div>;
}
export function validScheduleOptions(value: ScheduleOptions) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.startDate) && /^\d+$/.test(value.dailyLimit) && Number(value.dailyLimit) >= 1 && Number(value.dailyLimit) <= 1000;
}
type Row = { matchup_id: string; player1: string; player2: string; grupo: string; rodada: number | null; mesa: number | null; data_partida: string; horario: string; reason: string; edited?: boolean };
type Plan = { token: string; rows: Row[]; preserved: number; finished: number };
const reasons: Record<string, string> = { compativel: "Preferências compatíveis", meio_termo: "Meio-termo entre preferências", fim_de_semana: "Fim de semana: manhã e noite sem preferência em comum", sem_preferencia: "Preferência não informada" };

export default function AutomaticSchedule({ tournamentId, phase, rounds, onSaved }: { tournamentId: string; phase: string; rounds: number[]; onSaved: () => void }) {
  const [options, setOptions] = useState<ScheduleOptions>({ startDate: "", dailyLimit: "4" });
  const [round, setRound] = useState("all");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const args = { tid: tournamentId, phase, round_number: round === "all" ? null : Number(round), start_date: options.startDate, daily_limit: Number(options.dailyLimit) };
  async function preview() {
    if (!validScheduleOptions(options)) { toast.error("Informe a data inicial e um limite entre 1 e 1000 jogos por dia."); return; }
    setBusy(true); setPlan(null);
    try {
      const { data, error } = await supabase.rpc("preview_match_schedule", args);
      if (error) throw error;
      setPlan(data as unknown as Plan);
    } catch (error: any) { toast.error(error.message || "Não foi possível gerar a prévia."); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!plan) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("save_automatic_match_schedule", { ...args, expected_token: plan.token, edits: plan.rows.map(r => ({ matchup_id: r.matchup_id, data_partida: r.data_partida, horario: r.horario })) });
      if (error) throw error;
      toast.success(`${data} partidas agendadas. Os horários já estão disponíveis para os confrontos publicados.`);
      setPlan(null); onSaved();
    } catch (error: any) { toast.error(error.message || "Não foi possível salvar a programação."); }
    finally { setBusy(false); }
  }
  function edit(index: number, field: "data_partida" | "horario", value: string) {
    setPlan(p => p && ({ ...p, rows: p.rows.map((r, i) => i === index ? { ...r, [field]: value, edited: true } : r) }));
  }
  return <Card>
    <CardHeader><CardTitle>Agendar partidas automaticamente</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm">Fase: <strong>{phase}</strong>. Todos os horários são de Brasília. As preferências orientam a distribuição, mas não impedem o agendamento.</p>
      <fieldset disabled={busy} className="space-y-3">
        <ScheduleOptionsFields prefix="automatic-matches" value={options} onChange={v => { setOptions(v); setPlan(null); }} />
        {rounds.length > 0 && <div className="max-w-xs"><Label htmlFor="automatic-round">Rodada</Label><Select value={round} onValueChange={v => { setRound(v); setPlan(null); }}><SelectTrigger id="automatic-round"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Todas as rodadas desta fase</SelectItem>{rounds.map(r => <SelectItem key={r} value={String(r)}>Rodada {r}</SelectItem>)}</SelectContent></Select></div>}
        <p className="text-sm text-muted-foreground">Horários sugeridos: manhã às 10h, tarde às 15h e noite às 20h. Os meios-termos são 12h ou 18h; conflitos entre manhã e noite vão para o fim de semana, às 15h. Você pode editar qualquer horário na prévia.</p>
        <p className="text-sm text-muted-foreground">O limite vale para a fase e as rodadas selecionadas. Horários existentes são preservados e entram na contagem. Para evitar sobreposição, a distribuição automática reserva no máximo uma partida por participante por dia. Rodadas seguintes começam depois da programação da anterior.</p>
        <Button variant="secondary" onClick={preview}>{busy ? "Processando..." : "Gerar prévia dos horários"}</Button>
      </fieldset>
      {plan && <section aria-live="polite" className="space-y-3">
        <h3 className="font-semibold">Prévia da programação</h3>
        <p>{plan.rows.length} jogos para agendar · {plan.preserved} com agendamento preservado · {plan.finished} com resultado ou desistência, não agendados.</p>
        {plan.rows.map((r, i) => <div key={r.matchup_id} className="rounded-md border p-3 space-y-2">
          <h4 className="font-medium">{r.mesa ? `Mesa ${r.mesa} — ` : ""}{r.player1} × {r.player2}</h4>
          <p className="text-sm">{r.grupo}{r.rodada != null ? ` · Rodada ${r.rodada}` : ""}</p>
          <p className="text-sm text-muted-foreground">{r.edited ? "Data ou horário ajustado manualmente" : reasons[r.reason] || r.reason}</p>
          <div className="flex flex-wrap gap-3">
            <div><Label htmlFor={`match-date-${r.matchup_id}`}>Data do jogo</Label><Input id={`match-date-${r.matchup_id}`} type="date" min={options.startDate} value={r.data_partida} disabled={busy} onChange={e => edit(i, "data_partida", e.target.value)} /></div>
            <div><Label htmlFor={`match-time-${r.matchup_id}`}>Horário de Brasília</Label><Input id={`match-time-${r.matchup_id}`} type="time" value={r.horario} disabled={busy} onChange={e => edit(i, "horario", e.target.value)} /></div>
          </div>
        </div>)}
        {plan.rows.length > 0 && <Button onClick={save} disabled={busy}>{busy ? "Salvando..." : "Salvar todos os horários"}</Button>}
      </section>}
    </CardContent>
  </Card>;
}
