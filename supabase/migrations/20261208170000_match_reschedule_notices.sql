-- Both channels use the same publication and eligibility rules.
CREATE FUNCTION tournament_security.schedule_notice_participants(target uuid)
RETURNS TABLE(schedule_id uuid,tournament_id uuid,match_at timestamptz,date_time text,tournament text,brand text,site text,sender text,secret_name text,participant_id uuid,is_team boolean,opponent text)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT s.id AS schedule_id,s.tournament_id,
   (s.data_partida+s.horario) AT TIME ZONE 'America/Sao_Paulo' AS match_at,
   to_char(s.data_partida,'DD/MM/YYYY')||' às '||left(s.horario::text,5) AS date_time,
   t.nome AS tournament,coalesce(o.email_from_name,o.nome,'Torneios Quinta Série') AS brand,
   o.public_base_url AS site,o.email_from_email,o.resend_secret_name,participant.id,coalesce(participant.is_team,false),
   coalesce(nullif(opponent.nick_playroom,''),opponent.nome_completo) AS opponent
  FROM public.match_schedule s
  JOIN public.tournaments t ON t.id=s.tournament_id
  LEFT JOIN public.organizations o ON o.id=t.organization_id
  JOIN LATERAL (
   SELECT m.fase,m.grupo,m.rodada FROM public.matchups m
   WHERE m.tournament_id=s.tournament_id AND tournament_security.schedule_matches(s,m)
   GROUP BY m.fase,m.grupo,m.rodada HAVING bool_and(m.published)
  ) match_info ON true
  JOIN public.players participant ON participant.id IN(s.player1_id,s.player2_id)
  JOIN public.players opponent ON opponent.id=CASE WHEN participant.id=s.player1_id THEN s.player2_id ELSE s.player1_id END
  WHERE s.id=target AND NOT coalesce(participant.elimination_reason IN ('wo','withdrawal'),false)
   AND NOT coalesce(opponent.elimination_reason IN ('wo','withdrawal'),false)
   AND NOT EXISTS(SELECT 1 FROM public.match_results r WHERE r.tournament_id=s.tournament_id AND r.fase=match_info.fase
     AND r.player_id IN(s.player1_id,s.player2_id)
     AND (r.fase<>'Fase de Grupos' OR (r.grupo=match_info.grupo AND r.rodada IS NOT DISTINCT FROM match_info.rodada)))
$$;
REVOKE ALL ON FUNCTION tournament_security.schedule_notice_participants(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.whatsapp_schedule_recipients(target uuid)
RETURNS TABLE(schedule_id uuid,tournament_id uuid,match_at timestamptz,date_time text,tournament text,brand text,site text,phone text,opponent text)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT c.schedule_id,c.tournament_id,c.match_at,c.date_time,c.tournament,c.brand,c.site,rc.phone,c.opponent
 FROM tournament_security.schedule_notice_participants(target) c
 JOIN public.players target_participant ON target_participant.id=c.participant_id
  JOIN LATERAL (
   SELECT consent.phone FROM tournament_security.whatsapp_player_consent consent WHERE consent.player_id=target_participant.id
    AND NOT coalesce(c.is_team,false) AND consent.phone=tournament_security.reminder_phone(target_participant.whatsapp)
   UNION SELECT consent.phone FROM public.team_members member JOIN tournament_security.whatsapp_member_consent consent ON consent.member_id=member.id
    WHERE member.team_id=target_participant.id AND c.is_team AND consent.phone=tournament_security.reminder_phone(member.member_whatsapp)
  ) rc ON true
$$;
REVOKE ALL ON FUNCTION tournament_security.whatsapp_schedule_recipients(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidates AS (
  SELECT candidate.* FROM public.get_upcoming_matches_for_reminder(180,10) upcoming
  CROSS JOIN LATERAL tournament_security.whatsapp_schedule_recipients(upcoming.id) candidate
 ), next_message AS (
  SELECT c.* FROM candidates c
  WHERE NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reminder_deliveries d
    WHERE d.schedule_id=c.schedule_id AND d.phone_hash=md5(c.phone) AND d.match_at=c.match_at)
  ORDER BY c.match_at,c.schedule_id,c.phone,c.opponent LIMIT 1
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reminder_deliveries(schedule_id,phone_hash,match_at)
  SELECT n.schedule_id,md5(n.phone),n.match_at FROM next_message n ON CONFLICT DO NOTHING RETURNING schedule_id
 ) SELECT to_jsonb(n) FROM next_message n JOIN claimed c ON c.schedule_id=n.schedule_id
$$;

CREATE TABLE tournament_security.match_reschedule_events (
 schedule_id uuid PRIMARY KEY REFERENCES public.match_schedule(id) ON DELETE CASCADE,
 event_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 previous_at timestamp,
 new_at timestamp,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE tournament_security.whatsapp_reschedule_deliveries (
 event_id uuid NOT NULL REFERENCES tournament_security.match_reschedule_events(event_id) ON DELETE CASCADE,
 phone_hash text NOT NULL,
 status text NOT NULL DEFAULT 'sending' CHECK(status IN ('sending','accepted','failed','uncertain')),
 PRIMARY KEY(event_id,phone_hash)
);
ALTER TABLE tournament_security.match_reschedule_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_security.whatsapp_reschedule_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.match_reschedule_events,tournament_security.whatsapp_reschedule_deliveries FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.queue_match_reschedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE previous_time timestamp:=OLD.data_partida+OLD.horario; next_time timestamp:=NEW.data_partida+NEW.horario;
BEGIN
 IF NEW.tournament_id IS DISTINCT FROM OLD.tournament_id OR NEW.grupo IS DISTINCT FROM OLD.grupo
  OR NEW.rodada IS DISTINCT FROM OLD.rodada
  OR least(NEW.player1_id,NEW.player2_id) IS DISTINCT FROM least(OLD.player1_id,OLD.player2_id)
  OR greatest(NEW.player1_id,NEW.player2_id) IS DISTINCT FROM greatest(OLD.player1_id,OLD.player2_id) THEN
  DELETE FROM tournament_security.match_reschedule_events WHERE schedule_id=NEW.id;
  RETURN NEW;
 END IF;
 IF previous_time IS NOT DISTINCT FROM next_time THEN RETURN NEW; END IF;
 IF previous_time IS NULL AND NOT EXISTS(SELECT 1 FROM tournament_security.match_reschedule_events WHERE schedule_id=NEW.id) THEN RETURN NEW; END IF;
 -- A second edit replaces unsent notices for the earlier change.
 DELETE FROM tournament_security.match_reschedule_events WHERE schedule_id=NEW.id;
 INSERT INTO tournament_security.match_reschedule_events(schedule_id,previous_at,new_at) VALUES(NEW.id,previous_time,next_time);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tournament_security.queue_match_reschedule() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER queue_match_reschedule AFTER UPDATE OF data_partida,horario,tournament_id,grupo,rodada,player1_id,player2_id ON public.match_schedule
 FOR EACH ROW EXECUTE FUNCTION tournament_security.queue_match_reschedule();

CREATE FUNCTION public.claim_whatsapp_match_reschedule() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH next_message AS (
  SELECT c.*,e.event_id,to_char(e.previous_at,'DD/MM/YYYY "às" HH24:MI') AS previous_date_time
  FROM tournament_security.match_reschedule_events e
  CROSS JOIN LATERAL tournament_security.whatsapp_schedule_recipients(e.schedule_id) c
  WHERE e.created_at>now()-interval '24 hours'
   AND c.match_at IS NOT DISTINCT FROM (e.new_at AT TIME ZONE 'America/Sao_Paulo')
   AND (c.match_at IS NULL OR c.match_at>now())
   AND NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reschedule_deliveries d
    WHERE d.event_id=e.event_id AND d.phone_hash=md5(c.phone))
  ORDER BY e.created_at,e.event_id,c.phone,c.opponent LIMIT 1 FOR KEY SHARE OF e SKIP LOCKED
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reschedule_deliveries(event_id,phone_hash)
  SELECT n.event_id,md5(n.phone) FROM next_message n ON CONFLICT DO NOTHING RETURNING event_id
 ) SELECT to_jsonb(n) FROM next_message n JOIN claimed c ON c.event_id=n.event_id
$$;

CREATE FUNCTION public.finish_whatsapp_match_reschedule(_event_id uuid,_phone text,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.whatsapp_reschedule_deliveries d SET status=_status
 WHERE d.event_id=_event_id AND d.phone_hash=md5(_phone) AND d.status='sending'
 AND _status IN ('accepted','failed','uncertain')
$$;
REVOKE ALL ON FUNCTION public.claim_whatsapp_match_reschedule(),public.finish_whatsapp_match_reschedule(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_match_reschedule(),public.finish_whatsapp_match_reschedule(uuid,text,text) TO service_role;

CREATE TABLE tournament_security.email_reschedule_deliveries (
 event_id uuid NOT NULL REFERENCES tournament_security.match_reschedule_events(event_id) ON DELETE CASCADE,
 address_hash text NOT NULL,
 status text NOT NULL DEFAULT 'sending' CHECK(status IN ('sending','accepted','failed','uncertain','retry')),
 attempts integer NOT NULL DEFAULT 1,
 next_attempt timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(event_id,address_hash)
);
ALTER TABLE tournament_security.email_reschedule_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.email_reschedule_deliveries FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.claim_email_match_reschedule() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH next_message AS (
  SELECT c.schedule_id,c.tournament_id,c.tournament,c.brand,c.site,c.sender,c.secret_name,c.opponent,c.date_time,
   lower(btrim(rc.address)) AS address,rc.recipient,rc.language,
   e.event_id,to_char(e.previous_at,'DD/MM/YYYY "às" HH24:MI') AS previous_date_time
  FROM tournament_security.match_reschedule_events e
  CROSS JOIN LATERAL tournament_security.schedule_notice_participants(e.schedule_id) c
  CROSS JOIN LATERAL (
   SELECT p.email AS address,p.nome_completo AS recipient,p.communication_language AS language
   FROM public.players p WHERE p.id=c.participant_id AND NOT c.is_team
   UNION ALL SELECT m.member_email,m.member_nome,m.communication_language
   FROM public.team_members m WHERE m.team_id=c.participant_id AND c.is_team
  ) rc
  WHERE e.created_at>now()-interval '24 hours'
   AND c.match_at IS NOT DISTINCT FROM (e.new_at AT TIME ZONE 'America/Sao_Paulo')
   AND (c.match_at IS NULL OR c.match_at>now())
   AND length(btrim(rc.address))<=254 AND btrim(rc.address) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
   AND NOT EXISTS(SELECT 1 FROM tournament_security.email_reschedule_deliveries d
    WHERE d.event_id=e.event_id AND d.address_hash=md5(lower(btrim(rc.address)))
     AND (d.status<>'retry' OR d.next_attempt>now()))
  ORDER BY e.created_at,e.event_id,lower(btrim(rc.address)),rc.recipient,c.opponent LIMIT 1 FOR KEY SHARE OF e SKIP LOCKED
 ), claimed AS (
  INSERT INTO tournament_security.email_reschedule_deliveries AS d(event_id,address_hash)
  SELECT n.event_id,md5(n.address) FROM next_message n ON CONFLICT(event_id,address_hash) DO UPDATE
  SET status='sending',attempts=d.attempts+1 WHERE d.status='retry' AND d.next_attempt<=now() RETURNING event_id
 ) SELECT to_jsonb(n)||jsonb_build_object('context',account_security.communication_context(n.address,n.language))
 FROM next_message n JOIN claimed c ON c.event_id=n.event_id
$$;

CREATE FUNCTION public.finish_email_match_reschedule(_event_id uuid,_address text,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.email_reschedule_deliveries d
 SET status=CASE WHEN _status='retry' AND d.attempts>=5 THEN 'failed' ELSE _status END,
     next_attempt=CASE WHEN _status='retry' THEN now()+interval '2 minutes' ELSE d.next_attempt END
 WHERE d.event_id=_event_id AND d.address_hash=md5(_address) AND d.status='sending'
 AND _status IN ('accepted','failed','uncertain','retry')
$$;
REVOKE ALL ON FUNCTION public.claim_email_match_reschedule(),public.finish_email_match_reschedule(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_email_match_reschedule(),public.finish_email_match_reschedule(uuid,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
