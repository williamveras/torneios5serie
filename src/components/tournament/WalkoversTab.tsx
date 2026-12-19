import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { BRASILIA_TIME_ZONE } from "@/lib/brasiliaTime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

const labels = {
  forgiven: "Multa perdoada",
  pending: "Aguardando contato", contact: "Aguardando pagamento", paid: "Pagamento confirmado",
  eliminated: "Eliminado por W.O.", inactive: "Eliminado por outro motivo",
};
const actions = {
  forgiven: "Perdoar multa",
  contact: "Marcar como contatado", paid: "Confirmar pagamento", eliminate: "Eliminar por W.O.",
  reset: "Reabrir ocorrência", note: "Adicionar observação",
};
const events = {
  forgiven: "Multa perdoada",
  contact: "Contato registrado", paid: "Pagamento confirmado", eliminate: "Eliminação por W.O.",
  reset: "Ocorrência reaberta", note: "Observação interna", restore: "Eliminação revertida",
};
type Operation = keyof typeof actions;
type Status = keyof typeof labels;
export type Walkover = {
  cents: number; id: string; revision: string; player: string; opponent: string | null; group: string; phase: string;
  round: number; date: string | null; registered: string; inactive: boolean; status: Status;
  contacts: { name: string; phone: string | null }[];
  history: { action: keyof typeof events; by: string; at: string; note: string | null }[];
};
const statuses = Object.keys(labels) as Status[];
const pending = (r: Walkover) => r.status === "pending" || r.status === "contact";
const groupStage = (r: Walkover) => r.phase === "Fase de Grupos";
export const money = (cents: number) => "R$" + (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const total = (rows: Walkover[]) => money(rows.reduce((sum, r) => sum + r.cents, 0));
const when = (value: string) => new Date(value).toLocaleString("pt-BR", { timeZone: BRASILIA_TIME_ZONE, dateStyle: "short", timeStyle: "short" });
const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const unique = (values: string[]) => [...new Set(values)].sort((a,b) => a.localeCompare(b, "pt", { numeric: true }));

async function load<T>(tid: string, details: boolean) {
  const { data, error } = await (supabase as any).rpc("wo_control", { tid, details });
  if (error) throw error;
  return data as T;
}

export function useWalkoverCount(tid: string, enabled: boolean, activeTab: string) {
  const client = useQueryClient();
  const result = useQuery({
    queryKey: ["wo", tid, "count"], enabled, queryFn: () => load<number>(tid, false),
    refetchInterval: 15000, retry: false, gcTime: 0,
  });
  useEffect(() => {
    if (enabled) void client.invalidateQueries({ queryKey: ["wo", tid, "count"] });
  }, [activeTab, tid, enabled, client]);
  return result.data;
}

export default function WalkoversTab({ tournamentId: tid }: { tournamentId: string }) {
  const client = useQueryClient();
  const { data: dashboard, isPending, isError, refetch } = useQuery({
    queryKey: ["wo", tid, "details"], queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("wo_dashboard", { tid });
      if (error) throw error;
      return data as { rows: Walkover[]; fee: number };
    },
    refetchInterval: 15000, retry: false, gcTime: 0,
  });
  const rows = dashboard?.rows ?? [];
  const [editFee, setEditFee] = useState<{ value: string; expected: number } | null>(null);
  async function saveFee() {
    if (!editFee || saving) return;
    const value = editFee.value.trim();
    const amount = Math.round(Number(value.replace(",", ".")) * 100);
    if (!/^\d{1,6}([.,]\d{1,2})?$/.test(value) || amount < 1) {
      toast.error("Informe um valor positivo com até seis dígitos e duas casas decimais.");
      return;
    }
    setSaving(true);
    try {
      const { error } = await (supabase as any).rpc("wo_set_fee", { tid, amount, expected: editFee.expected });
      if (error) { toast.error(error.message); return; }
      toast.success("Valor atualizado para novos registros de W.O.");
      setEditFee(null);
    } catch { toast.error("Não foi possível confirmar o valor. Confira antes de tentar novamente."); }
    finally { await refetch(); setSaving(false); }
  }
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [group, setGroup] = useState("");
  const [round, setRound] = useState("");
  const [dialog, setDialog] = useState<{ row: Walkover; op: Operation } | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!dialog || saving) return;
    const { row, op } = dialog;
    setSaving(true);
    try {
      const { error } = await (supabase as any).rpc("wo_record", {
        tid, rid: row.id, revision_token: row.revision, operation: op, memo: op === "note" ? note.trim() : null,
      });
      if (error) { toast.error(error.message); return; }
      toast.success(events[op]);
      setDialog(null);
      setNote("");
    } catch { toast.error("Não foi possível confirmar a alteração. Confira o histórico."); }
    finally {
      await client.invalidateQueries({ queryKey: ["wo", tid] });
      setSaving(false);
    }
  }

  if (isPending) return <p role="status">Carregando ocorrências...</p>;
  if (isError) return <p role="alert">Não foi possível carregar os W.O. <Button onClick={() => refetch()}>Tentar novamente</Button></p>;
  const term = normalize(query);
  const visible = rows.filter(r =>
    (!status || (status === "open" ? pending(r) : r.status === status)) &&
    (!group || (groupStage(r) && r.group === group)) &&
    (!round || (groupStage(r) && String(r.round) === round)) &&
    (!term || [r.player, ...r.contacts.map(c => c.name)].some(name => normalize(name || "").includes(term))));
  const groups = rows.filter(groupStage);
  const open = rows.filter(pending).length;
  const filters = [
    { label: "Situação", value: status, set: setStatus, options: [["open", "Todas as pendências"], ...Object.entries(labels)] },
    { label: "Grupo", value: group, set: setGroup, options: unique(groups.map(r => r.group)).map(g => [g, "Grupo " + g]) },
    { label: "Rodada", value: round, set: setRound, options: unique(groups.map(r => String(r.round))).map(r => [r, "Rodada " + r]) },
  ];
  return <section className="space-y-5">
    <div className="space-y-2">
      <h2 className="text-xl font-semibold">Controle de W.O.</h2>
      {dashboard && <div className="flex items-center flex-wrap gap-2">
        <p>Valor atual da multa: {money(dashboard.fee)}.</p>
        <Button size="sm" variant="outline" onClick={() => setEditFee({value:(dashboard.fee / 100).toFixed(2).replace(".", ","), expected: dashboard.fee})}>Alterar valor</Button>
      </div>}
      {editFee && <form className="space-y-2" onSubmit={e => { e.preventDefault(); void saveFee(); }}>
        <label htmlFor="wo-fee">Novo valor da multa em reais</label>
        <Input id="wo-fee" className="max-w-40" inputMode="decimal" value={editFee.value}
          onChange={e => setEditFee({...editFee, value: e.target.value})} />
        <p>O novo valor vale apenas para os próximos W.O. deste torneio. Os registros anteriores mantêm o valor original.</p>
        <Button disabled={saving}>Salvar valor</Button>{" "}
        <Button type="button" disabled={saving} variant="outline" onClick={() => setEditFee(null)}>Cancelar</Button>
      </form>}
    </div>
    <section className="rounded-lg border bg-card p-4 space-y-3">
      <h3 className="font-semibold">Resumo do torneio</h3>
      <div className="flex flex-wrap gap-x-8 gap-y-2">
        <p>Multas aplicadas ({rows.length}) <strong>{total(rows)}</strong></p>
        <p>Em aberto ({open}) <strong>{total(rows.filter(pending))}</strong></p>
        <p>Recebido <strong>{total(rows.filter(r => r.status === "paid"))}</strong></p>
      </div>
      <dl className="grid gap-3 border-t pt-3 sm:grid-cols-2 lg:grid-cols-3">
        {statuses.map(key => {
          const n = rows.filter(r => r.status === key).length;
          return <div key={key}><dt className="text-sm text-muted-foreground">{labels[key]}</dt>
            <dd>{n} {n === 1 ? "ocorrência" : "ocorrências"} · {total(rows.filter(r => r.status === key))}</dd></div>;
        })}
      </dl>
      <p className="text-sm text-muted-foreground">Os valores em aberto excluem eliminados. Pagamentos confirmados continuam no total recebido.</p>
    </section>
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex-1 min-w-44 text-sm">Nick ou equipe
        <Input type="search" value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      {filters.map(f => <label key={f.label} className="text-sm">{f.label}
        <select className="block h-10 rounded-md border bg-background px-2" value={f.value} onChange={e => f.set(e.target.value)}>
          <option value="">Todos</option>
          {f.options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>)}
      <Button variant="outline" onClick={() => { setStatus(""); setQuery(""); setGroup(""); setRound(""); }}>Limpar filtros</Button>
    </div>
    <p role="status">{visible.length === 0 ? "Nenhuma ocorrência encontrada." : "Ocorrências exibidas: " + visible.length}</p>
    {visible.map(r => {
      const button = (op: Operation) => <Button size="sm" variant={op === "eliminate" ? "destructive" : op === "paid" ? "default" : "outline"}
        aria-label={actions[op] + " — " + r.player} onClick={() => { setNote(""); setDialog({ row: r, op }); }}>{actions[op]}</Button>;
      return <article className="space-y-3 rounded-lg border p-4 bg-card break-words" key={r.id}>
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-lg">{r.player}</h3>
          <span className="rounded-md bg-muted px-2 py-1 text-sm">{labels[r.status]} · {money(r.cents)}</span>
        </header>
        <p>{groupStage(r) ? "Grupo " + r.group + " · Rodada " + r.round : r.phase + " · Mesa " + r.round}
          {" · "}Adversário: {r.opponent || "Não identificado"}</p>
        <p className="text-sm">Data da partida: {r.date || "Não informada"} · Registro: {when(r.registered)} (Brasília)</p>
        {r.contacts.map((c,i) => <div key={i}>{c.name} · {c.phone
          ? <a className="underline" target="_blank" rel="noopener noreferrer" href={"https://wa.me/" + c.phone}>Abrir WhatsApp de {c.name} (+{c.phone})</a>
          : "WhatsApp indisponível"}</div>)}
        <div className="flex flex-wrap gap-2">
          {r.status === "pending" && button("contact")}
          {r.status !== "paid" && r.status !== "forgiven" && <>{button("paid")}{button("forgiven")}</>}
          {(r.status === "contact" || r.status === "paid" || r.status === "forgiven") && button("reset")}
          {button("note")}
          {pending(r) && !r.inactive && button("eliminate")}
        </div>
        {r.history.length > 0 && <details>
          <summary className="cursor-pointer">Histórico e observações ({r.history.length})</summary>
          <ul className="mt-2 space-y-2 text-sm">{r.history.map((h,i) => <li key={i}>
            <strong>{events[h.action]}</strong> · {h.by} · {when(h.at)} (Brasília)
            {h.note && <p className="whitespace-pre-wrap">{h.note}</p>}
          </li>)}</ul>
        </details>}
      </article>;
    })}
    <AlertDialog open={!!dialog} onOpenChange={v => { if (!v && !saving) setDialog(null); }}>
      {dialog && <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{actions[dialog.op]} — {dialog.row.player}</AlertDialogTitle>
          <AlertDialogDescription>
            {dialog.op === "eliminate" && "O participante será eliminado do torneio inteiro por W.O. Todas as suas ocorrências em aberto sairão das pendências. Para reverter, use Participantes."}
            {dialog.op === "paid" && `Confirme o recebimento de ${money(dialog.row.cents)} por esta ocorrência. A penalidade e a classificação permanecem inalteradas.`}
            {dialog.op === "note" && "Somente a administração da organização verá esta observação."}
            {dialog.op === "contact" && "Confirme que já entrou em contato. A ocorrência passará para aguardando pagamento."}
            {dialog.op === "forgiven" && "A multa deixará de ser cobrada. O resultado e a classificação serão preservados."}
            {dialog.op === "reset" && "O pagamento, perdão ou contato será desfeito. O histórico será preservado."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {dialog.op === "note" && <Textarea aria-label="Observação interna" value={note} maxLength={2000} onChange={e => setNote(e.target.value)} />}
        <AlertDialogFooter><AlertDialogCancel disabled={saving}>Cancelar</AlertDialogCancel>
          <AlertDialogAction disabled={saving || (dialog.op === "note" && !note.trim())} onClick={e => { e.preventDefault(); void save(); }}>
            {saving ? "Salvando..." : dialog.op === "eliminate" ? "Confirmar eliminação" : "Confirmar"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>}
    </AlertDialog>
  </section>;
}
