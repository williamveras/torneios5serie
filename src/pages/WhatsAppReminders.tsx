import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAccountAccess } from "@/hooks/useAccountAccess";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";

const endpoint = "https://torneios.5serie.net/api/whatsapp-admin";
type PairingState = { connected: boolean; qr?: string | null };

async function getPairing(start = false): Promise<PairingState> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Entre com uma conta autorizada a conectar o WhatsApp.");
  const response = await fetch(`${endpoint}/${start ? "pair" : "status"}`, {
    method: start ? "POST" : "GET",
    cache: "no-store",
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Não foi possível consultar a sessão do WhatsApp.");
  return result;
}

export default function WhatsAppReminders() {
  const { user, loading } = useAuth();
  const access = useAccountAccess(user?.id);
  const canManage = access.data?.status === "approved" && access.data.can_manage_whatsapp;
  const [showPairing, setShowPairing] = useState(false);
  const client = useQueryClient();
  const key = ["whatsapp-reminders", user?.id];
  const status = useQuery({
    queryKey: key,
    queryFn: () => getPairing(),
    enabled: canManage,
    refetchInterval: showPairing ? 3000 : 15000,
    retry: false,
  });
  const pair = useMutation({
    mutationFn: () => getPairing(true),
    onSuccess: result => {
      setShowPairing(true);
      client.setQueryData(key, result);
    },
  });
  if (loading || (user && access.isPending)) return <p className="p-8">Carregando…</p>;
  if (!user) return <Navigate to="/auth" replace />;
  return <main className="mx-auto max-w-xl space-y-4 p-6">
    <Link to="/admin" className="underline">Voltar ao painel</Link>
    {!canManage ? <p role="alert">Sua conta não tem permissão para conectar o WhatsApp dos lembretes.</p> : <Card>
      <CardHeader><CardTitle>WhatsApp dos lembretes de partidas</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p>Este número envia os lembretes dos três sites aproximadamente três horas antes das partidas.</p>
        <p role="status">{status.isError ? "Não foi possível consultar a conexão." : status.isPending ? "Consultando a conexão…" : status.data?.connected ? "WhatsApp conectado" : "WhatsApp desconectado"}</p>
        {status.isError && <Button variant="outline" onClick={() => status.refetch()}>Consultar novamente</Button>}
        {!status.data?.connected && !status.isPending && <Button onClick={() => pair.mutate()} disabled={pair.isPending}>
          {pair.isPending ? "Iniciando conexão…" : showPairing ? "Gerar outro QR" : "Conectar WhatsApp"}
        </Button>}
        {pair.isError && <p role="alert">{pair.error.message}</p>}
        {showPairing && !status.isError && !status.data?.connected && <div className="space-y-2">
          <p>No telefone que enviará os lembretes, abra o WhatsApp, toque em <strong>Aparelhos conectados</strong> e escolha <strong>Conectar um aparelho</strong>.</p>
          {status.data?.qr
            ? <img src={status.data.qr} alt="Código QR para conectar o WhatsApp dos torneios" width={300} height={300} className="max-w-full rounded bg-white p-2" />
            : <p role="status">Aguardando o código QR…</p>}
        </div>}
      </CardContent>
    </Card>}
  </main>;
}
