-- Opt in privately on the central server. No historical results are queued.
CREATE TABLE tournament_security.whatsapp_wo_config (
 organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
 pix uuid NOT NULL
);
CREATE TABLE tournament_security.whatsapp_wo_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 result_id uuid NOT NULL REFERENCES public.match_results(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES tournament_security.whatsapp_wo_config ON DELETE CASCADE,
 player_id uuid NOT NULL,
 phone_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 next_attempt timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 0,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','accepted','failed','uncertain')),
 UNIQUE(result_id,player_id,phone_hash)
);
ALTER TABLE tournament_security.whatsapp_wo_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_security.whatsapp_wo_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.whatsapp_wo_config,tournament_security.whatsapp_wo_notices FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.wo_recipients(target uuid)
RETURNS TABLE(organization_id uuid,player_id uuid,phone text,language text,brand text,tournament text,pix uuid,is_team boolean)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT o.id,p.id,rc.phone,coalesce(pref.language,rc.language,'pt'),o.nome,t.nome,c.pix,p.is_team
 FROM public.match_results r
 JOIN public.tournaments t ON t.id=r.tournament_id
 JOIN public.organizations o ON o.id=t.organization_id AND o.slug='torneios-quinta-serie'
 JOIN tournament_security.whatsapp_wo_config c ON c.organization_id=o.id
 JOIN public.players p ON p.tournament_id=t.id AND p.id=r.player_id
 JOIN LATERAL (
   SELECT a.phone,p.email,p.communication_language AS language
   FROM tournament_security.whatsapp_player_consent a
   WHERE NOT coalesce(p.is_team,false) AND a.player_id=p.id AND a.phone=tournament_security.reminder_phone(p.whatsapp)
   UNION ALL
   SELECT a.phone,m.member_email,m.communication_language
   FROM public.team_members m JOIN tournament_security.whatsapp_member_consent a ON a.member_id=m.id
   WHERE p.is_team AND m.team_id=p.id AND a.phone=tournament_security.reminder_phone(m.member_whatsapp)
 ) rc ON true
 LEFT JOIN account_security.communication_preferences pref ON pref.email=lower(btrim(rc.email))
 WHERE r.id=target AND upper(btrim(r.penalidades)) IN ('W.O','W.O.','WO')
 AND NOT EXISTS (SELECT FROM public.phase_status s WHERE s.tournament_id=t.id AND s.fase=r.fase AND s.status='concluida')
$$;

CREATE FUNCTION tournament_security.queue_whatsapp_wo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.player_id=NEW.player_id AND OLD.tournament_id=NEW.tournament_id
    AND upper(btrim(OLD.penalidades)) IN ('W.O','W.O.','WO') THEN
   RETURN NULL;
 END IF;
 INSERT INTO tournament_security.whatsapp_wo_notices(result_id,organization_id,player_id,phone_hash)
 SELECT NEW.id,c.organization_id,c.player_id,md5(c.phone) FROM tournament_security.wo_recipients(NEW.id) c
 ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER queue_whatsapp_wo AFTER INSERT OR UPDATE OF penalidades,player_id,tournament_id ON public.match_results
 FOR EACH ROW WHEN (upper(btrim(NEW.penalidades)) IN ('W.O','W.O.','WO'))
 EXECUTE FUNCTION tournament_security.queue_whatsapp_wo();

-- Recheck penalty, organization and phone consent immediately before claiming.
CREATE FUNCTION public.claim_whatsapp_wo() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidate AS (
  SELECT n.id AS notice_id,c.phone,c.language,c.brand,c.tournament,c.pix,c.is_team
  FROM tournament_security.whatsapp_wo_notices n
  JOIN LATERAL tournament_security.wo_recipients(n.result_id) c
   ON c.player_id=n.player_id AND c.organization_id=n.organization_id AND md5(c.phone)=n.phone_hash
  WHERE n.status IN ('pending','failed') AND n.attempts<2 AND n.next_attempt<=now()
  ORDER BY n.created_at,n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED
 ), claimed AS (
  UPDATE tournament_security.whatsapp_wo_notices n SET status='sending',attempts=attempts+1
  FROM candidate q WHERE n.id=q.notice_id RETURNING q.*
 ) SELECT to_jsonb(x) FROM claimed x
$$;
CREATE FUNCTION public.finish_whatsapp_wo(_notice_id uuid,_status text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.whatsapp_wo_notices SET status=_status,next_attempt=now()+interval '2 minutes'
 WHERE id=_notice_id AND status='sending' AND _status IN ('accepted','failed','uncertain')
$$;
REVOKE ALL ON FUNCTION tournament_security.wo_recipients(uuid),tournament_security.queue_whatsapp_wo(),
 public.claim_whatsapp_wo(),public.finish_whatsapp_wo(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_wo(),public.finish_whatsapp_wo(uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
