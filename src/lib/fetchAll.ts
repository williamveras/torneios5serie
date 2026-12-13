import { supabase } from "@/integrations/supabase/client";

import type { Tables } from "@/integrations/supabase/types";

const PAGE_SIZE = 1000;

/**
 * Fetches all match_results rows for a tournament, paginating around the
 * 1000-row Supabase default limit. Returns a single concatenated array.
 */
export async function fetchAllMatchResults(tournamentId: string) {
  const all: any[] = [];
  let from = 0;
  // Safety cap: 50k rows
  for (let i = 0; i < 50; i++) {
    const { data, error } = await supabase
      .from("match_results")
      .select("*")
      .eq("tournament_id", tournamentId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return all;
}

export async function fetchCalendarRows<T extends "matchups" | "match_schedule">(table: T, tournamentId: string) {
  const rows: Tables<T>[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const query = supabase.from(table).select("*").filter("tournament_id", "eq", tournamentId);
    if (table === "match_schedule") query.order("data_partida").order("horario");
    else query.order("created_at");
    // All fixtures in a draw can share the same creation timestamp.
    const { data, error } = await query.order("id").range(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    rows.push(...(data as unknown as Tables<T>[]));
    if (data.length < PAGE_SIZE) return { data: rows, error: null };
  }
}
