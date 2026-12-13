-- Group fixtures never decide knockout eliminations. Group results still affect penalties.
CREATE OR REPLACE FUNCTION public.on_result_elimination_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_TABLE_NAME='matchups'
     AND (TG_OP='INSERT' OR OLD.fase='Fase de Grupos')
     AND (TG_OP='DELETE' OR NEW.fase='Fase de Grupos') THEN
    RETURN NULL;
  END IF;
  IF TG_OP<>'INSERT' THEN PERFORM public.sync_result_eliminations(OLD.tournament_id); END IF;
  IF TG_OP<>'DELETE' AND (TG_OP='INSERT' OR NEW.tournament_id IS DISTINCT FROM OLD.tournament_id) THEN
    PERFORM public.sync_result_eliminations(NEW.tournament_id);
  END IF;
  RETURN NULL;
END;
$$;
