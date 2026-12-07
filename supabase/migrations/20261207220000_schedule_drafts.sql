CREATE TABLE tournament_security.schedule_drafts (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
 phase text NOT NULL,
 round_key integer NOT NULL CHECK(round_key>=0),
 payload jsonb NOT NULL,
 version uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(user_id,tournament_id,phase,round_key)
);
ALTER TABLE tournament_security.schedule_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.schedule_drafts FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.list_schedule_drafts(tid uuid, phase text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR account_security.is_approved() IS NOT TRUE OR public.can_access_tournament(tid) IS NOT TRUE THEN
  RAISE EXCEPTION 'Sem permissão.';
 END IF;
 RETURN jsonb_build_object('owner',auth.uid(),'drafts',(SELECT coalesce(jsonb_agg(jsonb_build_object('round_key',d.round_key,'version',d.version,'payload',d.payload) ORDER BY d.round_key),'[]')
   FROM tournament_security.schedule_drafts d WHERE d.user_id=auth.uid() AND d.tournament_id=tid AND d.phase=$2));
END $$;

CREATE FUNCTION public.write_schedule_draft(tid uuid, phase text, round_key integer, payload jsonb, expected_version uuid, owner uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid:=auth.uid(); saved_version uuid;
BEGIN
 IF uid IS NULL OR uid IS DISTINCT FROM owner OR account_security.is_approved() IS NOT TRUE OR public.can_access_tournament(tid) IS NOT TRUE THEN
  RAISE EXCEPTION 'Sem permissão.';
 END IF;
 IF phase IS NULL OR length(phase) NOT BETWEEN 1 AND 100 OR round_key IS NULL OR round_key<0 THEN
  RAISE EXCEPTION 'Fase ou rodada inválida.';
 END IF;
 IF payload IS NOT NULL AND (jsonb_typeof(payload) IS DISTINCT FROM 'object' OR octet_length(payload::text)>524288
  OR jsonb_typeof(payload->'edits') IS DISTINCT FROM 'array' OR jsonb_typeof(payload->'pendingIds') IS DISTINCT FROM 'array'
  OR jsonb_typeof(payload->'options') IS DISTINCT FROM 'object') THEN
  RAISE EXCEPTION 'Rascunho inválido.';
 END IF;
 IF payload IS NULL THEN
  DELETE FROM tournament_security.schedule_drafts d WHERE d.user_id=uid AND d.tournament_id=tid
   AND d.phase=$2 AND d.round_key=$3 AND d.version=expected_version;
  IF FOUND OR NOT EXISTS(SELECT 1 FROM tournament_security.schedule_drafts d WHERE d.user_id=uid AND d.tournament_id=tid AND d.phase=$2 AND d.round_key=$3) THEN
   RETURN NULL;
  END IF;
 ELSIF expected_version IS NULL THEN
  INSERT INTO tournament_security.schedule_drafts(user_id,tournament_id,phase,round_key,payload)
   VALUES(uid,tid,phase,round_key,payload) ON CONFLICT ON CONSTRAINT schedule_drafts_pkey DO NOTHING
   RETURNING version INTO saved_version;
 ELSE
  UPDATE tournament_security.schedule_drafts d SET payload=$4,version=gen_random_uuid()
   WHERE d.user_id=uid AND d.tournament_id=tid AND d.phase=$2 AND d.round_key=$3 AND d.version=expected_version
   RETURNING d.version INTO saved_version;
 END IF;
 IF saved_version IS NULL THEN
  RAISE EXCEPTION USING ERRCODE='P0430',MESSAGE='Este rascunho foi alterado em outra aba ou dispositivo.';
 END IF;
 RETURN saved_version;
END $$;

REVOKE ALL ON FUNCTION public.list_schedule_drafts(uuid,text),public.write_schedule_draft(uuid,text,integer,jsonb,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_schedule_drafts(uuid,text),public.write_schedule_draft(uuid,text,integer,jsonb,uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
