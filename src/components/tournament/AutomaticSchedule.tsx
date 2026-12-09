import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { brasiliaDate } from "@/lib/brasiliaTime";
import { useScheduleDrafts, type ScheduleDraft } from "@/hooks/useScheduleDrafts";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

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
type DayCount = { data_partida: string; total: number };
type SlotCount = DayCount & { horario: string };
type Plan = { token: string; rows: Row[]; preserved: number; finished: number; daily_counts?: DayCount[]; slot_counts?: SlotCount[]; daily_targets?: Record<string, number> };
const reasons: Record<string, string> = { compativel: "Preferências compatíveis", meio_termo: "Meio-termo entre preferências", fim_de_semana: "Fim de semana: manhã e noite sem preferência em comum", sem_preferencia: "Preferência não informada" };

function buildDraft(options: ScheduleOptions, plan: Plan): ScheduleDraft {
  return {
    options,
    pendingIds: plan.rows.map(row => row.matchup_id),
    edits: plan.rows.filter(row => row.edited).map(row => ({
      matchup_id: row.matchup_id,
      data_partida: row.data_partida,
      horario: row.horario,
      label: `${row.player1} × ${row.player2}`,
    })),
  };
}

function capacityWarnings(plan: Plan, dailyLimit: number, startDate: string) {
  const days = new Map((plan.daily_counts ?? []).map(row => [row.data_partida, row.total]));
  const slots = new Map((plan.slot_counts ?? []).map(row => [`${row.data_partida} ${row.horario}`, row.total]));
  const changedDays = new Set<string>();
  const changedSlots = new Set<string>();
  for (const row of plan.rows) {
    if (!row.data_partida || !row.horario) continue;
    const slot = `${row.data_partida} ${row.horario.slice(0, 5)}`;
    days.set(row.data_partida, (days.get(row.data_partida) ?? 0) + 1);
    slots.set(slot, (slots.get(slot) ?? 0) + 1);
    changedDays.add(row.data_partida);
    changedSlots.add(slot);
  }
  const dateLabel = (date: string) => date.split("-").reverse().join("/");
  const overLimit = [
    ...[...changedDays].sort().flatMap(date => {
      const total = days.get(date)!;
      const limit = plan.daily_targets?.[date] ?? dailyLimit;
      return total > limit ? [`${dateLabel(date)} terá ${total} jogos, ${total - limit} acima do limite diário de ${limit}.`] : [];
    }),
    ...[...changedSlots].sort().flatMap(slot => {
      const total = slots.get(slot)!;
      const [date, time] = slot.split(" ");
      return total > 2 ? [`${dateLabel(date)} às ${time} terá ${total} jogos, ${total - 2} acima do limite de 2 no mesmo horário.`] : [];
    }),
  ];
  const lightDays = [...days]
    .filter(([date, total]) => date >= startDate && total > 0 && total * 2 < dailyLimit)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, total]) => `${dateLabel(date)} terá ${total} ${total === 1 ? "jogo" : "jogos"} (máximo de ${dailyLimit} por dia).`);
  return { overLimit, lightDays };
}

export default function AutomaticSchedule({ tournamentId, phase, rounds, onSaved }: { tournamentId: string; phase: string; rounds: number[]; onSaved: () => void }) {
  const [options, setOptions] = useState<ScheduleOptions>({ startDate: "", dailyLimit: "4" });
  const [round, setRound] = useState("all");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmLimits, setConfirmLimits] = useState(false);
  const [serverWarnings, setServerWarnings] = useState<string[]>([]);
  const [resumeNotes, setResumeNotes] = useState<string[]>([]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const { drafts, ready, pending, loadError, writeError, write, retryLoad } = useScheduleDrafts(tournamentId, phase);
  const args = { tid: tournamentId, phase, round_number: round === "all" ? null : Number(round), start_date: options.startDate, daily_limit: Number(options.dailyLimit) };
  const roundKey = args.round_number ?? 0;
  const draft = drafts.find(item => item.round_key === roundKey)?.payload;
  const roundChoices = [...new Set([...rounds, ...drafts.map(item => item.round_key).filter(key => key > 0)])].sort((a, b) => a - b);
  const labelRound = (key: number) => `${key === 0 ? "Todas as rodadas desta fase" : `Rodada ${key}`}${drafts.some(item => item.round_key === key) ? " (rascunho salvo)" : ""}`;
  const { overLimit, lightDays } = plan
    ? capacityWarnings(plan, args.daily_limit, options.startDate)
    : { overLimit: [], lightDays: [] };
  const limitWarnings = serverWarnings.length > 0 ? serverWarnings : overLimit;
  async function preview(resuming = false) {
    if (busy || !ready || pending) return;
    const savedOptions = resuming && draft ? draft.options : options;
    const today = brasiliaDate();
    const nextOptions = resuming && savedOptions.startDate < today ? { ...savedOptions, startDate: today } : savedOptions;
    if (!validScheduleOptions(nextOptions)) { toast.error("Informe a data inicial e um limite entre 1 e 1000 jogos por dia."); return; }
    setBusy(true); setPlan(null); setServerWarnings([]);
    try {
      const { data, error } = await supabase.rpc("preview_match_schedule", { ...args, start_date: nextOptions.startDate, daily_limit: Number(nextOptions.dailyLimit) });
      if (error) throw error;
      const current = data as unknown as Plan;
      const pendingIds = new Set(current.rows.map(row => row.matchup_id));
      const oldIds = new Set(draft?.pendingIds);
      const edits = new Map(draft?.edits.map(edit => [edit.matchup_id, edit]));
      const dropped = draft?.edits.filter(edit => !pendingIds.has(edit.matchup_id)) ?? [];
      const newCount = current.rows.filter(row => !oldIds.has(row.matchup_id)).length;
      const notes = [];
      if (nextOptions.startDate !== savedOptions.startDate) notes.push("A data inicial já passou e foi atualizada para hoje. Confira as datas que você editou.");
      if (draft && newCount) notes.push(`${newCount} jogo(s) entraram na prévia com novos horários sugeridos.`);
      if (dropped.length) notes.push(`Ajustes que não se aplicam mais: ${dropped.map(edit => edit.label).join(", ")}.`);
      const merged = { ...current, rows: current.rows.map(row => {
        const edit = edits.get(row.matchup_id);
        return edit ? { ...row, data_partida: edit.data_partida, horario: edit.horario, edited: true } : row;
      }) };
      setOptions(nextOptions);
      setResumeNotes(notes);
      setPlan(merged);
      if (merged.rows.length > 0) void write(roundKey, buildDraft(nextOptions, merged));
    } catch (error: any) { toast.error(error.message || "Não foi possível gerar a prévia."); }
    finally { setBusy(false); }
  }
  async function save(override = false) {
    if (!plan || busy) return;
    if (limitWarnings.length > 0 && !override) {
      setConfirmLimits(true);
      return;
    }
    setConfirmLimits(false);
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("save_automatic_match_schedule", { ...args, expected_token: plan.token, edits: plan.rows.map(r => ({ matchup_id: r.matchup_id, data_partida: r.data_partida, horario: r.horario })), ...(override ? { allow_limit_override: true } : {}) });
      if (error?.code === "P0429") {
        const details: unknown = JSON.parse(error.details);
        if (Array.isArray(details) && details.length > 0 && details.every(line => typeof line === "string")) {
          setServerWarnings(details);
          setConfirmLimits(true);
          return;
        }
      }
      if (error) throw error;
      toast.success(`${data} partidas agendadas. Os horários já estão disponíveis para os confrontos publicados.`);
      setPlan(null); setServerWarnings([]); onSaved();
      if (!await write(roundKey, null)) toast.error("As partidas foram agendadas. O rascunho ainda pode aparecer na lista.");
    } catch (error: any) { toast.error(error.message || "Não foi possível salvar a programação."); }
    finally { setBusy(false); }
  }
  function edit(index: number, field: "data_partida" | "horario", value: string) {
    if (!plan) return;
    setServerWarnings([]);
    const edited = { ...plan, rows: plan.rows.map((r, i) => i === index ? { ...r, [field]: value, edited: true } : r) };
    setPlan(edited);
    void write(roundKey, buildDraft(options, edited));
  }
  async function discardDraft() {
    if (await write(roundKey, null)) {
      setPlan(null); setResumeNotes([]); setServerWarnings([]);
    }
  }
  return <Card>
    <CardHeader><CardTitle>Agendar partidas automaticamente</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm">Fase: <strong>{phase}</strong>. Todos os horários são de Brasília. As preferências orientam a distribuição, mas não impedem o agendamento.</p>
      <fieldset disabled={busy} className="space-y-3">
        <ScheduleOptionsFields prefix="automatic-matches" value={options} onChange={v => { setOptions(v); setPlan(null); setServerWarnings([]); }} />
        {roundChoices.length > 0 && <div className="max-w-xs"><Label htmlFor="automatic-round">Rodada</Label><Select value={round} onValueChange={v => { setRound(v); setPlan(null); setServerWarnings([]); setResumeNotes([]); }}><SelectTrigger id="automatic-round"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{labelRound(0)}</SelectItem>{roundChoices.map(r => <SelectItem key={r} value={String(r)}>{labelRound(r)}</SelectItem>)}</SelectContent></Select></div>}
        <p className="text-sm text-muted-foreground">As sugestões vão das 15h às 22h em dias úteis e das 10h às 22h no fim de semana. Conflitos entre manhã e noite vão para o fim de semana. A distribuição sugere até 2 jogos por horário e você pode editar a prévia.</p>
        {phase === "Fase de Grupos" && <p className="text-sm text-muted-foreground">A distribuição reserva até 4 jogos por grupo por dia. O total diário pode aumentar para encaixar pelo menos um jogo de cada grupo com partidas pendentes e horário disponível.</p>}
        <p className="text-sm text-muted-foreground">O limite vale para a fase e as rodadas selecionadas. Horários existentes são preservados e entram na contagem. Para evitar sobreposição, a distribuição automática reserva no máximo uma partida por participante por dia. Rodadas seguintes começam depois da programação da anterior.</p>
        <div className="flex flex-wrap gap-2">
          {draft && !plan && <Button onClick={() => preview(true)} disabled={!ready || pending}>Continuar rascunho</Button>}
          <Button variant="secondary" onClick={() => preview()} disabled={!ready || pending}>{busy ? "Processando..." : draft ? "Recalcular prévia" : "Gerar prévia dos horários"}</Button>
          {draft && <Button variant="outline" disabled={pending} onClick={() => setConfirmDiscard(true)}>Descartar rascunho</Button>}
        </div>
      </fieldset>
      {loadError && <p role="alert" className="text-sm">{loadError} <Button size="sm" variant="outline" onClick={retryLoad}>Tentar novamente</Button></p>}
      <p role="status" className="text-sm text-muted-foreground">
        {pending ? "Salvando rascunho…" : !ready && !loadError ? "Carregando rascunhos…" : draft && !writeError ? "Rascunho salvo na sua conta." : ""}
      </p>
      {writeError && <div role="alert" className="space-y-2 text-sm">
        <p>{writeError}</p>
        <Button size="sm" variant="outline" disabled={pending} onClick={retryLoad}>Consultar rascunhos salvos</Button>
        {plan && <Button size="sm" variant="outline" disabled={!ready || pending} onClick={() => write(roundKey, buildDraft(options, plan))}>Salvar estes ajustes no rascunho</Button>}
      </div>}
      {plan && <section aria-live="polite" className="space-y-3">
        <h3 className="font-semibold">Prévia da programação</h3>
        <p>{plan.rows.length} jogos para agendar · {plan.preserved} com agendamento preservado · {plan.finished} com resultado ou desistência, não agendados.</p>
        {resumeNotes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-700 dark:text-amber-300">
          {resumeNotes.map(note => <li key={note}>{note}</li>)}
        </ul>}
        {lightDays.length > 0 && <div className="rounded-md border p-3 text-sm text-amber-700 dark:text-amber-300">
          <h4 className="font-medium">Dias com menos da metade do máximo de jogos</h4>
          <ul className="mt-1 list-disc pl-5">
            {lightDays.map(day => <li key={day}>{day}</li>)}
          </ul>
        </div>}
        {plan.rows.map((r, i) => <div key={r.matchup_id} className="rounded-md border p-3 space-y-2">
          <h4 className="font-medium">{r.mesa ? `Mesa ${r.mesa} — ` : ""}{r.player1} × {r.player2}</h4>
          <p className="text-sm">{r.grupo}{r.rodada != null ? ` · Rodada ${r.rodada}` : ""}</p>
          <p className="text-sm text-muted-foreground">{r.edited ? "Data ou horário ajustado manualmente" : reasons[r.reason] || r.reason}</p>
          {r.data_partida && r.data_partida < options.startDate && <p className="text-sm text-amber-700 dark:text-amber-300">Este horário está antes da data inicial. Escolha uma nova data.</p>}
          <div className="flex flex-wrap gap-3">
            <div><Label htmlFor={`match-date-${r.matchup_id}`}>Data do jogo</Label><Input id={`match-date-${r.matchup_id}`} type="date" min={options.startDate} value={r.data_partida} disabled={busy} onChange={e => edit(i, "data_partida", e.target.value)} /></div>
            <div><Label htmlFor={`match-time-${r.matchup_id}`}>Horário de Brasília</Label><Input id={`match-time-${r.matchup_id}`} type="time" value={r.horario} disabled={busy} onChange={e => edit(i, "horario", e.target.value)} /></div>
          </div>
        </div>)}
        {limitWarnings.length > 0 && <p className="text-sm font-medium text-amber-700 dark:text-amber-300">A prévia ultrapassa os limites de agendamento. Revise os horários ou confirme a exceção ao salvar.</p>}
        {plan.rows.length > 0 && <Button onClick={() => save()} disabled={busy}>{busy ? "Salvando..." : "Salvar todos os horários"}</Button>}
      </section>}
      <AlertDialog open={confirmLimits} onOpenChange={setConfirmLimits}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Salvar acima dos limites?</AlertDialogTitle>
            <AlertDialogDescription>Confira os excessos da programação no horário de Brasília.</AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="max-h-60 list-disc overflow-auto pl-5 text-sm">
            {limitWarnings.map(warning => <li key={warning}>{warning}</li>)}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar para editar</AlertDialogCancel>
            <AlertDialogAction onClick={() => save(true)}>Confirmar e salvar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Descartar rascunho?</AlertDialogTitle>
            <AlertDialogDescription>Os ajustes desta fase e rodada serão removidos da sua conta.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Manter rascunho</AlertDialogCancel>
            <AlertDialogAction onClick={() => discardDraft()}>Descartar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CardContent>
  </Card>;
}
