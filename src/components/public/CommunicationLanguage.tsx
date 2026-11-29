import { languages, t, type PublicLanguage } from "@/lib/publicI18n";

export const communicationNotice = "As comunicações no grupo de WhatsApp e durante as partidas continuarão em português.";
export default function CommunicationLanguage({ id, value, onChange }: { id: string; value: PublicLanguage; onChange: (language: PublicLanguage) => void }) {
  return <div className="space-y-2">
    <label htmlFor={id} className="text-sm font-medium">{t("Idioma de preferência para comunicações")}</label>
    <select id={id} value={value} onChange={e => onChange(e.target.value as PublicLanguage)} aria-describedby={`${id}-notice`} required className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
      {Object.entries(languages).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
    </select>
    <p id={`${id}-notice`} className="text-sm text-muted-foreground">{t(communicationNotice)}</p>
  </div>;
}
