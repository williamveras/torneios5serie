import { t, usePublicLanguage } from "@/lib/publicI18n";
import { criterionLabels, validCriteria } from "@/lib/tiebreakers";
import type { StandingRow } from "@/lib/standings";

export function RankingMetrics({ row }: { row: StandingRow }) {
  usePublicLanguage();
  const count = row.penaltyCount ?? 0;
  if (count === 0) return null;
  return <span>{" — "}{t(count === 1 ? "{0} ocorrência" : "{0} ocorrências", { "0": count })}</span>;
}
export default function RankingCriteria({ criteria }: { criteria?: string[] | null }) {
  usePublicLanguage();
  if (!validCriteria(criteria)) return null;
  return <p className="text-sm text-muted-foreground">{t("Critérios de classificação:")} {criteria.map(c => t(criterionLabels[c])).join(" → ")}</p>;
}
