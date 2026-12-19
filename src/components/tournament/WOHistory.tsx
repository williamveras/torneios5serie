import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { money } from "./WalkoversTab";

type Case = {
  source: string; id: string; tournament: string; player: string; team: boolean; evidence: string;
  phase: string; group: string; round: number; cents: number; status: string;
  verification: "review" | "confirm" | "dismiss";
};
type Review = {
  pid: string; name: string; nick: string; team: boolean; cases: Case[]; inactive: boolean;
  decision: "allow" | "refuse" | "undo"; by: string; at: string;
};

export function useWOHistory(tid: string, enabled: boolean) {
  return useQuery({
    queryKey: ["wo-history", tid], enabled, retry: false, gcTime: 0, refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("wo_history", { tid });
      if (error) throw error;
      return data as Review[];
    },
  });
}

const actions = {
  confirm: ["Confirmar identidade", "Confira se é a mesma pessoa e se há multa em aberto. Isso inclui as ocorrências dessa inscrição anterior no total para revisão."],
  dismiss: ["Pessoas diferentes", "Desconsiderar esta correspondência sem alterar o torneio anterior?"],
  review: ["Rever identidade", "Voltar a conferir esta correspondência? A decisão sobre a participação é independente."],
  paid: ["Confirmar pagamento", "Registrar o recebimento no torneio de origem? A classificação não muda."],
  forgiven: ["Perdoar multa", "Dispensar a cobrança no torneio de origem? A classificação não muda."],
  allow: ["Autorizar por exceção", "Autorizar apenas neste torneio? A multa anterior continua em aberto."],
  refuse: ["Recusar participação", "Excluir esta inscrição dos sorteios deste torneio sem gerar W.O.? Só é possível antes de atribuir grupo, confronto, horário ou resultado."],
  undo: ["Desfazer decisão", "Remover a decisão neste torneio? Sorteios anteriores não serão refeitos."],
};

export function WOHistoryPanel({ tid, history, refresh }: {
  tid: string; history: ReturnType<typeof useWOHistory>; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const client = useQueryClient();
  if (history.isError) return <p role="alert">Falha ao consultar o histórico de W.O. <Button onClick={() => history.refetch()}>Tentar novamente</Button></p>;
  if (!history.data) return <p role="status">Conferindo histórico de W.O.…</p>;
  if (!history.data.length) return null;
  const rows = history.data.filter(r => r.decision !== "undo" || r.cases.some(c => c.verification !== "dismiss"));
  const dismissed = history.data.some(r => r.cases.some(c => c.verification === "dismiss"));

  function button(r: Review, operation: keyof typeof actions, c?: Case) {
    const [label, description] = actions[operation];
    const target = c ? " — " + c.player + " · " + c.tournament + " · " + money(c.cents) : "";
    async function save() {
      if (busy || !window.confirm(label + " — " + r.name + target + "\n" + description)) return;
      setBusy(true);
      try {
        const { error } = await (supabase as any).rpc("wo_history_decide", {
          tid, pid: r.pid, snapshot: r, operation, rid: c?.id ?? null,
        });
        if (error) toast.error(error.message);
        else toast.success("Revisão registrada.");
      } catch { toast.error("Não foi possível confirmar a alteração. Confira o histórico."); }
      finally {
        await Promise.all([history.refetch(), refresh(), client.invalidateQueries({queryKey:["wo"]})]);
        setBusy(false);
      }
    }
    return <Button type="button" disabled={busy} size="sm" onClick={save}
      variant={operation === "refuse" ? "destructive" : "outline"}>{label}</Button>;
  }

  return <details className="rounded-lg border p-4 space-y-3">
    <summary className="cursor-pointer font-semibold">Histórico de W.O. da organização · Inscrições para conferir ({rows.length})</summary>
    <p>Confira a identidade e o pagamento antes de decidir. Um registro antigo sem baixa pode já ter sido pago. A multa de uma dupla é compartilhada.</p>
    {dismissed && <label><input type="checkbox" checked={showDismissed} onChange={e => setShowDismissed(e.target.checked)} /> Mostrar coincidências descartadas</label>}
    {(showDismissed ? history.data : rows).map(r => {
      const confirmed = r.cases.filter(c => c.verification === "confirm");
      const visible = r.cases.filter(c => showDismissed || c.verification !== "dismiss");
      return <details key={r.pid} className="border-t pt-3 space-y-2">
        <summary className="cursor-pointer break-words">{r.name} {r.nick && " · " + r.nick}
          {r.team && " · Dupla"} · A conferir ({visible.filter(c => c.verification === "review").length})
          {confirmed.length > 0 && " · Identidade confirmada (" + confirmed.length + ") · " + money(confirmed.reduce((s,c) => s+c.cents,0))}
          {r.decision === "allow" ? " · Autorizado por exceção" : r.decision === "refuse" ? " · Participação recusada" : ""}
        </summary>
        {[...new Set(visible.map(c => c.source))].map(source => {
          const cases = visible.filter(c => c.source === source);
          const first = cases[0];
          return <section className="rounded-md bg-muted p-3 space-y-2 break-words" key={source}>
            <h4 className="font-semibold">{first.tournament} · {first.player}{first.team && " (dupla)"}</h4>
            <p>Dados em comum: {first.evidence}</p>
            {first.verification === "review" ? <div className="flex flex-wrap gap-2">{button(r,"confirm",first)}{button(r,"dismiss",first)}</div>
              : <p>{first.verification === "confirm" ? "Identidade confirmada" : "Coincidência descartada"} {button(r,"review",first)}</p>}
            {cases.map(c => <div key={c.id} className="flex flex-wrap items-center gap-2">
              <span>{c.phase}{c.group && " · Grupo " + c.group} · Rodada {c.round} · {money(c.cents)}
                {c.status === "eliminated" ? " · Eliminado por W.O." : c.status === "inactive" ? " · Inativo" : c.status === "contact" ? " · Contatado" : ""}</span>
              {c.verification === "confirm" && <>{button(r,"paid",c)}{button(r,"forgiven",c)}</>}
            </div>)}
          </section>;
        })}
        {!visible.length && <p>Nenhuma pendência visível. Confira se a decisão ainda se aplica.</p>}
        {r.decision !== "undo" ? <p>Decisão de {r.by || "Administrador"} em {new Date(r.at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})} {button(r,"undo")}</p>
          : !r.inactive && confirmed.length > 0 && <div className="flex flex-wrap gap-2">{button(r,"allow")}{button(r,"refuse")}</div>}
      </details>;
    })}
  </details>;
}
