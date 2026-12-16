CREATE OR REPLACE FUNCTION public.claim_whatsapp_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidates AS (
  SELECT candidate.* FROM public.match_schedule upcoming
  CROSS JOIN LATERAL tournament_security.whatsapp_schedule_recipients_localized(upcoming.id) candidate
  WHERE (upcoming.data_partida+upcoming.horario) AT TIME ZONE 'America/Sao_Paulo' > now()
   AND (upcoming.data_partida+upcoming.horario) AT TIME ZONE 'America/Sao_Paulo' <= now()+interval '60 minutes'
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
