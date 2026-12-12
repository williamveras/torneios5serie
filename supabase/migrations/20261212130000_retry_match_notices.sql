ALTER TABLE tournament_security.whatsapp_reminder_deliveries
 ADD COLUMN attempts integer NOT NULL DEFAULT 1,
 ADD COLUMN next_attempt timestamptz NOT NULL DEFAULT now();
ALTER TABLE tournament_security.whatsapp_reschedule_deliveries
 ADD COLUMN attempts integer NOT NULL DEFAULT 1,
 ADD COLUMN next_attempt timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION public.claim_whatsapp_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidates AS (
  SELECT candidate.* FROM public.match_schedule upcoming
  CROSS JOIN LATERAL tournament_security.whatsapp_schedule_recipients_localized(upcoming.id) candidate
  WHERE (upcoming.data_partida+upcoming.horario) AT TIME ZONE 'America/Sao_Paulo' > now()
   AND (upcoming.data_partida+upcoming.horario) AT TIME ZONE 'America/Sao_Paulo' <= now()+interval '190 minutes'
 ), next_message AS (
  SELECT c.* FROM candidates c
  WHERE NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reminder_deliveries d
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
  CROSS JOIN LATERAL tournament_security.whatsapp_schedule_recipients_localized(e.schedule_id) c
  WHERE e.created_at>now()-interval '24 hours'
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

CREATE OR REPLACE FUNCTION public.finish_whatsapp_match_reminder(_schedule_id uuid,_phone text,_match_at timestamptz,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.whatsapp_reminder_deliveries d SET status=_status,next_attempt=now()+interval '2 minutes'
 WHERE d.schedule_id=_schedule_id AND d.phone_hash=md5(_phone) AND d.match_at=_match_at AND d.status='sending'
 AND _status IN ('accepted','failed','uncertain')
$$;

CREATE OR REPLACE FUNCTION public.finish_whatsapp_match_reschedule(_event_id uuid,_phone text,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.whatsapp_reschedule_deliveries d SET status=_status,next_attempt=now()+interval '2 minutes'
 WHERE d.event_id=_event_id AND d.phone_hash=md5(_phone) AND d.status='sending'
 AND _status IN ('accepted','failed','uncertain')
$$;

CREATE OR REPLACE FUNCTION public.claim_email_match_reschedule() RETURNS jsonb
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
     AND (d.status<>'retry' OR d.attempts>=2 OR d.next_attempt>now()))
  ORDER BY e.created_at,e.event_id,lower(btrim(rc.address)),rc.recipient,c.opponent LIMIT 1 FOR KEY SHARE OF e SKIP LOCKED
 ), claimed AS (
  INSERT INTO tournament_security.email_reschedule_deliveries AS d(event_id,address_hash)
  SELECT n.event_id,md5(n.address) FROM next_message n ON CONFLICT(event_id,address_hash) DO UPDATE
  SET status='sending',attempts=d.attempts+1 WHERE d.status='retry' AND d.attempts<2 AND d.next_attempt<=now() RETURNING event_id
 ) SELECT to_jsonb(n)||jsonb_build_object('context',account_security.communication_context(n.address,n.language))
 FROM next_message n JOIN claimed c ON c.event_id=n.event_id
$$;

CREATE OR REPLACE FUNCTION public.finish_email_match_reschedule(_event_id uuid,_address text,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.email_reschedule_deliveries d
 SET status=CASE WHEN _status IN ('retry','failed') THEN CASE WHEN d.attempts<2 THEN 'retry' ELSE 'failed' END ELSE _status END,
     next_attempt=CASE WHEN _status IN ('retry','failed') THEN now()+interval '2 minutes' ELSE d.next_attempt END
 WHERE d.event_id=_event_id AND d.address_hash=md5(_address) AND d.status='sending'
 AND _status IN ('accepted','failed','uncertain','retry')
$$;

CREATE TABLE tournament_security.email_reminder_deliveries (
 schedule_id uuid REFERENCES public.match_schedule(id) ON DELETE CASCADE,
 recipient_id uuid NOT NULL,
 match_at timestamptz NOT NULL,
 attempts integer NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'sending' CHECK(status IN ('sending','accepted','failed','uncertain')),
 next_attempt timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(schedule_id,recipient_id,match_at)
);
ALTER TABLE tournament_security.email_reminder_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.email_reminder_deliveries FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.claim_email_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH next_message AS (
  SELECT c.schedule_id,c.tournament_id,c.tournament,c.brand,c.site,c.sender,c.secret_name,c.opponent,c.date_time,c.match_at,
   rc.recipient_id,btrim(rc.address) AS address,rc.recipient,rc.language
  FROM public.match_schedule s
  CROSS JOIN LATERAL tournament_security.schedule_notice_participants(s.id) c
  CROSS JOIN LATERAL (
   SELECT p.id AS recipient_id,p.email AS address,p.nome_completo AS recipient,p.communication_language AS language
   FROM public.players p WHERE p.id=c.participant_id AND NOT c.is_team
   UNION ALL SELECT m.id,m.member_email,m.member_nome,m.communication_language
   FROM public.team_members m WHERE m.team_id=c.participant_id AND c.is_team
  ) rc
  WHERE (s.data_partida+s.horario) AT TIME ZONE 'America/Sao_Paulo' > now()
   AND (s.data_partida+s.horario) AT TIME ZONE 'America/Sao_Paulo' <= now()+interval '190 minutes'
   AND length(btrim(rc.address)) BETWEEN 3 AND 254
   AND btrim(rc.address) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
   AND position('..' in rc.address)=0
   AND NOT EXISTS(SELECT 1 FROM public.match_reminders_sent sent
    WHERE sent.schedule_id=s.id AND sent.player_id=rc.recipient_id)
   AND NOT EXISTS(SELECT 1 FROM tournament_security.email_reminder_deliveries d
    WHERE d.schedule_id=s.id AND d.recipient_id=rc.recipient_id AND d.match_at=c.match_at
     AND (d.status<>'failed' OR d.attempts>=2 OR d.next_attempt>now()))
  ORDER BY c.match_at,s.id,rc.recipient_id LIMIT 1
 ), claimed AS (
  INSERT INTO tournament_security.email_reminder_deliveries AS d(schedule_id,recipient_id,match_at)
  SELECT n.schedule_id,n.recipient_id,n.match_at FROM next_message n
  ON CONFLICT(schedule_id,recipient_id,match_at) DO UPDATE SET status='sending',attempts=d.attempts+1
  WHERE d.status='failed' AND d.attempts<2 AND d.next_attempt<=now()
  RETURNING d.schedule_id
 ) SELECT to_jsonb(n)||jsonb_build_object('context',account_security.communication_context(n.address,n.language))
 FROM next_message n JOIN claimed c ON c.schedule_id=n.schedule_id
$$;

CREATE FUNCTION public.finish_email_match_reminder(_schedule_id uuid,_recipient_id uuid,_match_at timestamptz,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH finished AS (
  UPDATE tournament_security.email_reminder_deliveries d
  SET status=_status,next_attempt=now()+interval '2 minutes'
  WHERE d.schedule_id=_schedule_id AND d.recipient_id=_recipient_id AND d.match_at=_match_at
   AND d.status='sending' AND _status IN ('accepted','failed','uncertain')
  RETURNING d.schedule_id,d.recipient_id,d.status
 )
 INSERT INTO public.match_reminders_sent(schedule_id,player_id)
 SELECT schedule_id,recipient_id FROM finished WHERE status='accepted' ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION public.claim_email_match_reminder(),public.finish_email_match_reminder(uuid,uuid,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_email_match_reminder(),public.finish_email_match_reminder(uuid,uuid,timestamptz,text) TO service_role;
NOTIFY pgrst,'reload schema';
