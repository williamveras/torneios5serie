import { useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { t as tr } from "@/lib/publicI18n";

export default function MatchSearchBar({ query, onSearch, count }: {
  query: string; onSearch: (q: string) => void; count: number;
}) {
  const [draft, setDraft] = useState(query);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  function clear() {
    setDraft("");
    onSearch("");
    input.current?.focus();
  }
  return (
    <form role="search" aria-label={tr("Pesquisar confrontos")} className="space-y-2"
      onSubmit={e => { e.preventDefault(); onSearch(draft.trim()); }}>
      <label htmlFor={id} className="block font-medium">{tr("Pesquisar confrontos")}</label>
      <p className="text-sm text-muted-foreground" id={id + "-help"}>
        {tr("Combine jogador, equipe, grupo, rodada, mesa, dia da semana, data (dd/mm) ou horário. Exemplo: sábado grupo 2.")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Input ref={input} id={id} type="search" className="flex-1 basis-60 min-w-0"
          aria-describedby={id + "-help"} value={draft} onChange={e => {
            setDraft(e.target.value);
            if (!e.target.value) onSearch("");
          }} />
        <Button type="submit">{tr("Pesquisar")}</Button>
        <Button type="button" variant="outline" onClick={clear}>{tr("Limpar pesquisa")}</Button>
      </div>
      <p role="status" aria-atomic="true" className="text-sm font-medium break-words">
        {query && tr("Pesquisa por “{0}”. ", { "0": query })}
        {count === 0 ? tr("Nenhum confronto encontrado.") : count === 1 ? tr("1 confronto encontrado.") : tr("{0} confrontos encontrados.", { "0": count })}
      </p>
    </form>
  );
}
