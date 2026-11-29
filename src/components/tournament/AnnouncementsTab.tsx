import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from "@/components/ui/alert-dialog";
import { toast } from "sonner";

type HistoryItem = { id: string; subject: string; created_at: string; sent: number; pending: number; failed: number };
type AnnouncementState = { recipients: number; history: HistoryItem[] };
async function fetchAnnouncements(tournamentId: string, draft?: { request_id: string; mail_subject: string; mail_body: string }) {
  const { data, error } = await (supabase.rpc as any)("tournament_announcements", { tid: tournamentId, ...draft });
  if (error) throw error;
  return data as AnnouncementState;
}

export default function AnnouncementsTab({ tournamentId }: { tournamentId: string }) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const requestId = useRef<string | null>(null);
  const inFlight = useRef(false);
  const queryClient = useQueryClient();
  const key = ["tournament-announcements", tournamentId];
  const { data, error, isPending } = useQuery({ queryKey: key, queryFn: () => fetchAnnouncements(tournamentId), refetchInterval: 10000, retry: false });
  async function send() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    requestId.current ??= crypto.randomUUID();
    try {
      const updated = await fetchAnnouncements(tournamentId, { request_id: requestId.current, mail_subject: subject.trim(), mail_body: body.trim() });
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, updated);
      setSubject(""); setBody(""); setConfirm(false); requestId.current = null;
      toast.success("Informe colocado na fila de envio.");
    } catch (err) {
      toast.error((err as { message?: string })?.message || "Não foi possível colocar o informe na fila.");
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }
  if (isPending) return <p role="status">Carregando informes...</p>;
  if (!data) return <p role="alert">{(error as Error)?.message || "Não foi possível carregar os informes."}</p>;
  return <div className="max-w-2xl space-y-6">
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); setConfirm(true); }}>
      <p className="text-sm text-muted-foreground">O informe será enviado individualmente aos inscritos com e-mail, incluindo os dois integrantes das duplas. Escreva em português para a tradução automática.</p>
      <div className="space-y-2"><Label htmlFor="announcement-subject">Assunto</Label><Input id="announcement-subject" required maxLength={150} value={subject} onChange={event => { setSubject(event.target.value); requestId.current = null; }} /></div>
      <div className="space-y-2"><Label htmlFor="announcement-body">Mensagem</Label><Textarea id="announcement-body" required maxLength={4000} rows={8} value={body} onChange={event => { setBody(event.target.value); requestId.current = null; }} /></div>
      <Button type="submit" disabled={!subject.trim() || !body.trim() || !data.recipients}>Enviar informe por e-mail</Button>
      <span className="ml-3 text-sm text-muted-foreground">{data.recipients} {data.recipients === 1 ? "destinatário" : "destinatários"}</span>
    </form>
    {data.history.length > 0 && <section className="space-y-2">
      <h2 className="font-semibold">Histórico de informes</h2>
      {data.history.map(item => <div className="rounded-md border p-3" key={item.id}>
        <p className="break-words font-medium">{item.subject}</p>
        <p className="text-sm text-muted-foreground">{new Date(item.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · {item.sent} aceitos pelo serviço de e-mail · {item.pending} na fila · {item.failed} com falha</p>
      </div>)}
    </section>}
    <AlertDialog open={confirm} onOpenChange={open => { if (!sending) setConfirm(open); }}>
      <AlertDialogContent>
        <AlertDialogTitle>Enviar informe aos inscritos?</AlertDialogTitle>
        <AlertDialogDescription>O informe “{subject.trim()}” será colocado na fila para {data.recipients} {data.recipients === 1 ? "endereço" : "endereços"} de e-mail.</AlertDialogDescription>
        <AlertDialogFooter><AlertDialogCancel disabled={sending}>Voltar</AlertDialogCancel><Button disabled={sending} onClick={send}>{sending ? "Confirmando..." : "Confirmar envio"}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
