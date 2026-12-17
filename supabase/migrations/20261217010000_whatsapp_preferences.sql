-- One sender serves all organizations. Keep the opt-out independent of registration edits.
CREATE TABLE tournament_security.whatsapp_opt_out (
 phone_hash text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE tournament_security.whatsapp_session (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 online boolean NOT NULL, checked_at timestamptz NOT NULL,
 resume_at timestamptz NOT NULL
);
ALTER TABLE tournament_security.whatsapp_opt_out ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_security.whatsapp_session ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.whatsapp_opt_out,tournament_security.whatsapp_session FROM PUBLIC,anon,authenticated;
INSERT INTO tournament_security.whatsapp_session(online,checked_at,resume_at) VALUES(false,now(),now());

CREATE OR REPLACE FUNCTION public.whatsapp_sync_session(_online boolean, _stop text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 INSERT INTO tournament_security.whatsapp_opt_out(phone_hash)
 SELECT md5(number) FROM unnest(_stop) number WHERE number ~ '^[1-9][0-9]{7,14}$'
 ON CONFLICT DO NOTHING;
 -- A gap in the minute timer also counts as a disconnection.
 UPDATE tournament_security.whatsapp_session
 SET resume_at=CASE WHEN _online AND (NOT online OR checked_at < now()-interval '150 seconds')
                    THEN now() ELSE resume_at END,
     checked_at=now(), online=_online
 WHERE singleton=true;
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_sync_session(boolean,text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_sync_session(boolean,text[]) TO service_role;

CREATE FUNCTION tournament_security.whatsapp_allowed(target_phone text, due_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS (SELECT FROM tournament_security.whatsapp_session
   WHERE online AND checked_at>=now()-interval '150 seconds' AND due_at>=resume_at)
 AND NOT EXISTS (SELECT FROM tournament_security.whatsapp_opt_out WHERE phone_hash=md5(target_phone))
$$;
REVOKE ALL ON FUNCTION tournament_security.whatsapp_allowed(text,timestamptz) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.whatsapp_personal_recipients(target uuid)
RETURNS TABLE(schedule_id uuid,tournament_id uuid,match_at timestamptz,date_time text,tournament text,brand text,site text,phone text,opponent text,language text,nick text)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT c.schedule_id,c.tournament_id,c.match_at,c.date_time,c.tournament,c.brand,c.site,rc.phone,
  coalesce(nullif(btrim(CASE WHEN rival.is_team THEN rival.nome_completo ELSE rival.nick_playroom END),''),''),
  coalesce(pref.language,rc.language,'pt'),rc.nick
 FROM tournament_security.schedule_notice_participants(target) c
 JOIN public.match_schedule sch ON sch.id=c.schedule_id
 JOIN public.players rival ON rival.id=CASE WHEN sch.player1_id=c.participant_id THEN sch.player2_id ELSE sch.player1_id END
 JOIN public.players target_participant ON target_participant.id=c.participant_id
  JOIN LATERAL (
   SELECT consent.phone,target_participant.email AS email,target_participant.communication_language AS language,target_participant.nick_playroom AS nick FROM tournament_security.whatsapp_player_consent consent WHERE consent.player_id=target_participant.id
    AND NOT coalesce(c.is_team,false) AND consent.phone=tournament_security.reminder_phone(target_participant.whatsapp)
   UNION SELECT consent.phone,member.member_email,member.communication_language,member.member_nick FROM public.team_members member JOIN tournament_security.whatsapp_member_consent consent ON consent.member_id=member.id
    WHERE member.team_id=target_participant.id AND c.is_team AND consent.phone=tournament_security.reminder_phone(member.member_whatsapp)
  ) rc ON true
 LEFT JOIN account_security.communication_preferences pref ON pref.email=lower(btrim(rc.email))
$$;
REVOKE ALL ON FUNCTION tournament_security.whatsapp_personal_recipients(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidates AS (
  SELECT candidate.* FROM public.match_schedule upcoming
  CROSS JOIN LATERAL tournament_security.whatsapp_personal_recipients(upcoming.id) candidate
  WHERE (upcoming.data_partida+upcoming.horario) AT TIME ZONE 'America/Sao_Paulo' > now()
   AND (upcoming.data_partida+upcoming.horario) AT TIME ZONE 'America/Sao_Paulo' <= now()+interval '60 minutes'
 ), next_message AS (
  SELECT c.* FROM candidates c
  WHERE tournament_security.whatsapp_allowed(c.phone,c.match_at-interval '60 minutes')
   AND NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reminder_deliveries d
    WHERE d.schedule_id=c.schedule_id AND d.phone_hash=md5(c.phone) AND d.match_at=c.match_at
     AND (d.status<>'failed' OR d.attempts>=2 OR d.next_attempt>now()))
  ORDER BY c.match_at,c.schedule_id,c.phone,c.opponent,c.language LIMIT 1
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reminder_deliveries AS d(schedule_id,phone_hash,match_at)
  SELECT n.schedule_id,md5(n.phone),n.match_at FROM next_message n ON CONFLICT (schedule_id,phone_hash,match_at) DO UPDATE
  SET status='sending',attempts=d.attempts+1
  WHERE d.status='failed' AND d.attempts<2 AND d.next_attempt<=now()
  RETURNING d.schedule_id
 ) SELECT to_jsonb(n) FROM next_message n JOIN claimed c ON c.schedule_id=n.schedule_id
$$;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_match_reschedule() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH next_message AS (
  SELECT c.*,e.event_id,to_char(e.previous_at,'DD/MM/YYYY "às" HH24:MI') AS previous_date_time
  FROM tournament_security.match_reschedule_events e
  CROSS JOIN LATERAL tournament_security.whatsapp_personal_recipients(e.schedule_id) c
  WHERE tournament_security.whatsapp_allowed(c.phone,e.created_at)
   AND e.created_at>now()-interval '24 hours'
   AND c.match_at IS NOT DISTINCT FROM (e.new_at AT TIME ZONE 'America/Sao_Paulo')
   AND (c.match_at IS NULL OR c.match_at>now())
   AND NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reschedule_deliveries d
    WHERE d.event_id=e.event_id AND d.phone_hash=md5(c.phone)
     AND (d.status<>'failed' OR d.attempts>=2 OR d.next_attempt>now()))
  ORDER BY e.created_at,e.event_id,c.phone,c.opponent,c.language LIMIT 1 FOR KEY SHARE OF e SKIP LOCKED
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reschedule_deliveries AS d(event_id,phone_hash)
  SELECT n.event_id,md5(n.phone) FROM next_message n ON CONFLICT (event_id,phone_hash) DO UPDATE
  SET status='sending',attempts=d.attempts+1
  WHERE d.status='failed' AND d.attempts<2 AND d.next_attempt<=now()
  RETURNING d.event_id
 ) SELECT to_jsonb(n) FROM next_message n JOIN claimed c ON c.event_id=n.event_id
$$;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_wo() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidate AS (
  SELECT n.id AS notice_id,c.phone,c.language,c.brand,c.tournament,c.pix,c.is_team
  FROM tournament_security.whatsapp_wo_notices n
  JOIN LATERAL tournament_security.wo_recipients(n.result_id) c
   ON c.player_id=n.player_id AND c.organization_id=n.organization_id AND md5(c.phone)=n.phone_hash
  WHERE tournament_security.whatsapp_allowed(c.phone,n.created_at)
   AND n.status IN ('pending','failed') AND n.attempts<2 AND n.next_attempt<=now()
  ORDER BY n.created_at,n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED
 ), claimed AS (
  UPDATE tournament_security.whatsapp_wo_notices n SET status='sending',attempts=attempts+1
  FROM candidate q WHERE n.id=q.notice_id RETURNING q.*
 ) SELECT to_jsonb(x) FROM claimed x
$$;

NOTIFY pgrst,'reload schema';
