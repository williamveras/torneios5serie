-- The current tournament's control tab is shared with approved organization members.
-- Cross-tournament identity reviews and eligibility decisions still require an admin.
CREATE FUNCTION tournament_security.require_wo_member(tid uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF account_security.is_approved() IS NOT TRUE OR NOT EXISTS(
  SELECT FROM public.tournaments t JOIN public.organization_members m ON m.organization_id=t.organization_id
  WHERE t.id=tid AND m.user_id=auth.uid() AND m.role IN ('owner','admin','member')
 ) THEN RAISE EXCEPTION 'Acesso restrito à equipe desta organização.' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION tournament_security.require_wo_member(uuid) FROM PUBLIC,anon,authenticated;

DO $$
DECLARE fn regprocedure; def text;
BEGIN
 FOREACH fn IN ARRAY ARRAY[
  'public.wo_control(uuid,boolean)'::regprocedure,
  'public.wo_dashboard(uuid)'::regprocedure,
  'public.wo_record(uuid,uuid,text,text,text)'::regprocedure,
  'public.wo_set_fee(uuid,integer,integer)'::regprocedure
 ] LOOP
  def:=pg_get_functiondef(fn);
  IF strpos(def,'PERFORM tournament_security.require_wo_admin(tid);')=0 THEN
   RAISE EXCEPTION 'Unexpected permission check in %',fn;
  END IF;
  EXECUTE replace(def,'PERFORM tournament_security.require_wo_admin(tid);','PERFORM tournament_security.require_wo_member(tid);');
 END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
