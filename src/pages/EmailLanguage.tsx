import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { t, setPublicLanguage, usePublicLanguage, type PublicLanguage } from "@/lib/publicI18n";
import CommunicationLanguage from "@/components/public/CommunicationLanguage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function EmailLanguage() {
  usePublicLanguage();
  const [token] = useState(() => window.location.hash.slice(1));
  const [language, setLanguage] = useState<PublicLanguage>("pt");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    (async () => {
      const { data, error } = await (supabase.rpc as any)("get_communication_language", { preference_token: token });
      if (!active) return;
      if (error || !["pt", "en", "es", "fr", "it"].includes(data)) setInvalid(true);
      else { setLanguage(data); setPublicLanguage(data); }
      setLoading(false);
    })().catch(() => { if (active) { setInvalid(true); setLoading(false); } });
    return () => { active = false; };
  }, [token]);
  async function save() {
    setBusy(true); setFailed(false); setSaved(false);
    try {
      const { error } = await (supabase.rpc as any)("set_communication_language", { preference_token: token, preferred_language: language });
      if (error) throw error;
      setSaved(true);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <main className="container max-w-xl py-12"><Card><CardHeader><CardTitle>{t("Idioma dos e-mails")}</CardTitle></CardHeader><CardContent className="space-y-4">
    {loading ? <p>{t("Carregando...")}</p> : invalid ? <p role="alert">{t("Este link é inválido ou expirou. Use o link de um e-mail recente enviado pelo sistema.")}</p> : <>
      <p>{t("Esta preferência vale para os próximos e-mails enviados a este endereço pelos nossos sites de torneios. Não é necessário fazer login.")}</p>
      <CommunicationLanguage id="email-language" value={language} onChange={v => { setLanguage(v); setPublicLanguage(v); setSaved(false); }} />
      <Button onClick={save} disabled={busy}>{t(busy ? "Salvando..." : "Salvar preferência")}</Button>
      {saved && <p role="status">{t("Preferência salva. Os próximos e-mails serão enviados no idioma escolhido.")}</p>}
      {failed && <p role="alert">{t("Não foi possível salvar. Tente novamente ou use o link de um e-mail recente.")}</p>}
    </>}
  </CardContent></Card></main>;
}
