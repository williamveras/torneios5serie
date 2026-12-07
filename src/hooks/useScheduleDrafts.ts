import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

export type ScheduleDraft = {
  options: { startDate: string; dailyLimit: string };
  pendingIds: string[];
  edits: { matchup_id: string; data_partida: string; horario: string; label: string }[];
};
type SavedDraft = { round_key: number; version: string; payload: ScheduleDraft };
type DraftList = { owner: string; drafts: SavedDraft[] };
const writes = new Map<string, Promise<void>>();

export function useScheduleDrafts(tournamentId: string, phase: string) {
  const key = `${tournamentId}:${phase}`;
  const snapshot = useRef<DraftList | null>(null);
  const [drafts, setDrafts] = useState<SavedDraft[]>([]);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [writeError, setWriteError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      setReady(false);
      setLoadError("");
      await writes.get(key);
      if (!active) return;
      try {
        const { data, error } = await supabase.rpc("list_schedule_drafts", { tid: tournamentId, phase });
        if (error) throw error;
        if (!active) return;
        const list = data as unknown as DraftList;
        snapshot.current = list;
        setDrafts(list.drafts);
        setReady(true);
      } catch {
        if (active) setLoadError("Não foi possível carregar os rascunhos.");
      }
    }
    void load();
    return () => { active = false; };
  }, [key, phase, reload, tournamentId]);

  useEffect(() => {
    if (!pending && !writeError) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending, writeError]);

  function write(roundKey: number, draft: ScheduleDraft | null): Promise<boolean> {
    const owner = snapshot.current?.owner;
    if (!owner) return Promise.resolve(false);
    setPending(count => count + 1);
    const task = (writes.get(key) ?? Promise.resolve()).then(async () => {
      try {
        const expected = snapshot.current?.drafts.find(item => item.round_key === roundKey)?.version ?? null;
        const { data: version, error } = await supabase.rpc("write_schedule_draft", {
          tid: tournamentId, phase, round_key: roundKey, owner, expected_version: expected,
          payload: draft as Json,
        });
        if (error) throw error;
        const next = (snapshot.current?.drafts ?? []).filter(item => item.round_key !== roundKey);
        if (draft && version) next.push({ round_key: roundKey, version, payload: draft });
        snapshot.current = { owner, drafts: next };
        setDrafts(next);
        setWriteError("");
        return true;
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        setWriteError(code === "P0430"
          ? "Outra aba ou dispositivo alterou o rascunho. Seus ajustes desta prévia continuam nesta aba."
          : "O rascunho não foi salvo. Mantenha esta aba aberta e tente novamente.");
        return false;
      } finally {
        setPending(count => count - 1);
      }
    });
    const barrier = task.then(() => undefined);
    writes.set(key, barrier);
    void barrier.then(() => { if (writes.get(key) === barrier) writes.delete(key); });
    return task;
  }

  return { drafts, ready, pending: pending > 0, loadError, writeError, write, retryLoad: () => setReload(value => value + 1) };
}
