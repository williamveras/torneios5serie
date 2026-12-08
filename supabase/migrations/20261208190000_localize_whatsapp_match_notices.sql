-- Prefer the latest communication language set by the recipient, then their registration language.
CREATE FUNCTION tournament_security.whatsapp_schedule_recipients_localized(target uuid)
RETURNS TABLE(schedule_id uuid,tournament_id uuid,match_at timestamptz,date_time text,tournament text,brand text,site text,phone text,opponent text,language text)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT c.schedule_id,c.tournament_id,c.match_at,c.date_time,c.tournament,c.brand,c.site,rc.phone,c.opponent,coalesce(pref.language,rc.language,'pt')
 FROM tournament_security.schedule_notice_participants(target) c
 JOIN public.players target_participant ON target_participant.id=c.participant_id
  JOIN LATERAL (
   SELECT consent.phone,target_participant.email AS email,target_participant.communication_language AS language FROM tournament_security.whatsapp_player_consent consent WHERE consent.player_id=target_participant.id
    AND NOT coalesce(c.is_team,false) AND consent.phone=tournament_security.reminder_phone(target_participant.whatsapp)
   UNION SELECT consent.phone,member.member_email,member.communication_language FROM public.team_members member JOIN tournament_security.whatsapp_member_consent consent ON consent.member_id=member.id
    WHERE member.team_id=target_participant.id AND c.is_team AND consent.phone=tournament_security.reminder_phone(member.member_whatsapp)
  ) rc ON true
 LEFT JOIN account_security.communication_preferences pref ON pref.email=lower(btrim(rc.email))
$$;
REVOKE ALL ON FUNCTION tournament_security.whatsapp_schedule_recipients_localized(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidates AS (
  SELECT candidate.* FROM public.get_upcoming_matches_for_reminder(180,10) upcoming
  CROSS JOIN LATERAL tournament_security.whatsapp_schedule_recipients_localized(upcoming.id) candidate
 ), next_message AS (
  SELECT c.* FROM candidates c
  WHERE NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reminder_deliveries d
    WHERE d.schedule_id=c.schedule_id AND d.phone_hash=md5(c.phone) AND d.match_at=c.match_at)
  ORDER BY c.match_at,c.schedule_id,c.phone,c.opponent,c.language LIMIT 1
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reminder_deliveries(schedule_id,phone_hash,match_at)
  SELECT n.schedule_id,md5(n.phone),n.match_at FROM next_message n ON CONFLICT DO NOTHING RETURNING schedule_id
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
    WHERE d.event_id=e.event_id AND d.phone_hash=md5(c.phone))
  ORDER BY e.created_at,e.event_id,c.phone,c.opponent,c.language LIMIT 1 FOR KEY SHARE OF e SKIP LOCKED
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reschedule_deliveries(event_id,phone_hash)
  SELECT n.event_id,md5(n.phone) FROM next_message n ON CONFLICT DO NOTHING RETURNING event_id
 ) SELECT to_jsonb(n) FROM next_message n JOIN claimed c ON c.event_id=n.event_id
$$;

DROP FUNCTION tournament_security.whatsapp_schedule_recipients(uuid);
NOTIFY pgrst,'reload schema';
