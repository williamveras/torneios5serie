\set ON_ERROR_STOP on
BEGIN;
UPDATE tournament_security.whatsapp_session SET online=true,checked_at=now(),resume_at=now()-interval '1 day';
DO $$
DECLARE owner uuid:=gen_random_uuid(); org_id uuid:=gen_random_uuid(); tid uuid:=gen_random_uuid();
 p1 uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); mid uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid();
 initial_time timestamp:=(now()+interval '3 hours') AT TIME ZONE 'America/Sao_Paulo';
 next_time timestamp:=initial_time+interval '2 hours'; msg jsonb; last_event uuid;
BEGIN
 INSERT INTO auth.users(id,email) VALUES(owner,'whatsapp-reschedule@safety.invalid');
 INSERT INTO public.organizations(id,nome,slug,created_by) VALUES(org_id,'WhatsApp reschedule test','whatsapp-reschedule-test',owner);
 INSERT INTO public.tournaments(id,nome,created_by,organization_id,data_inicio) VALUES(tid,'Fixture match',owner,org_id,current_date);
 INSERT INTO public.players(id,tournament_id,nome_completo,whatsapp,email,communication_language)
 VALUES(p1,tid,'Player 1','+351900000000','player1@safety.invalid','pt'),(p2,tid,'Player 2','+351900000001','player2@safety.invalid','en');
 INSERT INTO tournament_security.whatsapp_player_consent(player_id,phone) VALUES(p1,'351900000000');
 UPDATE public.players SET nick_playroom=CASE WHEN id=p1 THEN 'Nick1' ELSE 'Nick2' END WHERE tournament_id=tid;
 INSERT INTO public.matchups(id,tournament_id,fase,grupo,player1_id,player2_id,published) VALUES(mid,tid,'Final','Final',p1,p2,false);
 INSERT INTO public.match_schedule(id,tournament_id,matchup_id,grupo,player1_id,player2_id,data_partida,horario)
 VALUES(sid,tid,mid,'Final',p1,p2,initial_time::date,initial_time::time);
 IF EXISTS(SELECT 1 FROM tournament_security.match_reschedule_events WHERE schedule_id=sid) THEN RAISE EXCEPTION 'Initial schedule generated reschedule notice'; END IF;
 UPDATE public.match_schedule SET data_partida=next_time::date,horario=next_time::time WHERE id=sid;
 IF public.claim_whatsapp_match_reschedule() IS NOT NULL THEN RAISE EXCEPTION 'Unpublished match was selected'; END IF;
 UPDATE public.matchups SET published=true WHERE id=mid;
 UPDATE public.match_schedule SET data_partida=(next_time+interval '30 minutes')::date,horario=(next_time+interval '30 minutes')::time WHERE id=sid;
 UPDATE public.match_schedule SET observacao='Fixture note edit' WHERE id=sid;
 msg:=public.claim_whatsapp_match_reschedule();
 IF msg->>'phone' IS DISTINCT FROM '351900000000' OR msg->>'schedule_id' IS DISTINCT FROM sid::text
  OR msg->>'language' IS DISTINCT FROM 'pt'
  OR msg->>'previous_date_time' IS DISTINCT FROM to_char(next_time,'DD/MM/YYYY "às" HH24:MI')
  OR msg->>'date_time' IS DISTINCT FROM to_char(next_time+interval '30 minutes','DD/MM/YYYY "às" HH24:MI') THEN
  RAISE EXCEPTION 'Wrong consent, previous or current time';
 END IF;
 last_event:=(msg->>'event_id')::uuid;
 PERFORM public.finish_whatsapp_match_reschedule(last_event,msg->>'phone','accepted');
 IF public.claim_whatsapp_match_reschedule() IS NOT NULL THEN RAISE EXCEPTION 'Duplicate, stale or unconsented notice'; END IF;
 msg:=public.claim_email_match_reschedule();
 IF msg->>'address' IS DISTINCT FROM 'player1@safety.invalid' OR msg->'context'->>'language' IS DISTINCT FROM 'pt' THEN RAISE EXCEPTION 'Wrong first email'; END IF;
 PERFORM public.finish_email_match_reschedule(last_event,msg->>'address','accepted');
 msg:=public.claim_email_match_reschedule();
 IF msg->>'address' IS DISTINCT FROM 'player2@safety.invalid' OR msg->'context'->>'language' IS DISTINCT FROM 'en' THEN RAISE EXCEPTION 'WhatsApp consent blocked email or wrong localization'; END IF;
 PERFORM public.finish_email_match_reschedule(last_event,msg->>'address','retry');
 IF public.claim_email_match_reschedule() IS NOT NULL THEN RAISE EXCEPTION 'Email retry did not wait'; END IF;
 UPDATE tournament_security.email_reschedule_deliveries SET next_attempt=now() WHERE event_id=last_event AND status='retry';
 msg:=public.claim_email_match_reschedule();
 IF msg->>'address' IS DISTINCT FROM 'player2@safety.invalid' THEN RAISE EXCEPTION 'Email retry unavailable'; END IF;
 PERFORM public.finish_email_match_reschedule(last_event,msg->>'address','accepted');
 IF public.claim_email_match_reschedule() IS NOT NULL THEN RAISE EXCEPTION 'Duplicated email on a reschedule'; END IF;
 UPDATE public.match_schedule SET data_partida=NULL,horario=NULL WHERE id=sid;
 msg:=public.claim_whatsapp_match_reschedule();
 IF msg->>'event_id' IS NULL OR msg->>'date_time' IS NOT NULL THEN RAISE EXCEPTION 'Time to be defined was not handled'; END IF;
 UPDATE public.match_schedule SET data_partida=initial_time::date,horario=initial_time::time WHERE id=sid;
 msg:=public.claim_whatsapp_match_reschedule();
 IF msg->>'event_id' IS NULL OR (msg->>'event_id')::uuid=last_event OR msg->>'previous_date_time' IS NOT NULL THEN
  RAISE EXCEPTION 'Returning to a previous time did not create an independent notice';
 END IF;
 UPDATE account_security.communication_preferences SET language='fr' WHERE email='player1@safety.invalid';
 IF public.claim_whatsapp_match_reminder() IS NOT NULL THEN RAISE EXCEPTION 'Early WhatsApp reminder at three hours'; END IF;
 msg:=public.claim_email_match_reminder();
 IF msg->>'schedule_id' IS DISTINCT FROM sid::text THEN RAISE EXCEPTION 'Email must still be eligible at three hours'; END IF;
 UPDATE public.match_schedule SET data_partida=(initial_time-interval '119 minutes')::date,
  horario=(initial_time-interval '119 minutes')::time WHERE id=sid;
 IF public.claim_whatsapp_match_reminder() IS NOT NULL THEN RAISE EXCEPTION 'Early WhatsApp reminder at 61 minutes'; END IF;
 UPDATE public.match_schedule SET data_partida=(initial_time-interval '2 hours')::date,
  horario=(initial_time-interval '2 hours')::time WHERE id=sid;
 msg:=public.claim_whatsapp_match_reminder();
 IF msg->>'schedule_id' IS DISTINCT FROM sid::text OR msg->>'language' IS DISTINCT FROM 'fr'
  OR msg->>'nick' IS DISTINCT FROM 'Nick1' OR msg->>'opponent' IS DISTINCT FROM 'Nick2'
  THEN RAISE EXCEPTION 'Regular reminder lost the new communication preference'; END IF;
 PERFORM public.finish_whatsapp_match_reminder(sid,msg->>'phone',(msg->>'match_at')::timestamptz,'failed');
 IF public.claim_whatsapp_match_reminder() IS NOT NULL THEN RAISE EXCEPTION 'Immediate WhatsApp retry'; END IF;
 UPDATE tournament_security.whatsapp_reminder_deliveries SET next_attempt=now() WHERE schedule_id=sid;
 msg:=public.claim_whatsapp_match_reminder();
 IF msg IS NULL THEN RAISE EXCEPTION 'Missing WhatsApp retry'; END IF;
 PERFORM public.finish_whatsapp_match_reminder(sid,msg->>'phone',(msg->>'match_at')::timestamptz,'failed');
 UPDATE tournament_security.whatsapp_reminder_deliveries SET next_attempt=now() WHERE schedule_id=sid;
 IF public.claim_whatsapp_match_reminder() IS NOT NULL THEN RAISE EXCEPTION 'Third WhatsApp attempt'; END IF;
 UPDATE public.match_schedule SET data_partida=(initial_time-interval '150 minutes')::date,
  horario=(initial_time-interval '150 minutes')::time WHERE id=sid;
 msg:=public.claim_whatsapp_match_reminder();
 IF msg IS NULL THEN RAISE EXCEPTION 'Missed reminder while connected'; END IF;
 PERFORM public.finish_whatsapp_match_reminder(sid,msg->>'phone',(msg->>'match_at')::timestamptz,'uncertain');
 IF public.claim_whatsapp_match_reminder() IS NOT NULL THEN RAISE EXCEPTION 'Uncertain delivery repeated'; END IF;
 msg:=public.claim_email_match_reminder();
 IF msg IS NULL THEN RAISE EXCEPTION 'Missing email reminder'; END IF;
 PERFORM public.finish_email_match_reminder(sid,(msg->>'recipient_id')::uuid,(msg->>'match_at')::timestamptz,'failed');
 msg:=public.claim_email_match_reminder();
 IF msg IS NULL THEN RAISE EXCEPTION 'First failure blocked opponent'; END IF;
 PERFORM public.finish_email_match_reminder(sid,(msg->>'recipient_id')::uuid,(msg->>'match_at')::timestamptz,'accepted');
 UPDATE tournament_security.email_reminder_deliveries SET next_attempt=now() WHERE schedule_id=sid;
 msg:=public.claim_email_match_reminder();
 IF msg IS NULL THEN RAISE EXCEPTION 'Missing email retry'; END IF;
 PERFORM public.finish_email_match_reminder(sid,(msg->>'recipient_id')::uuid,(msg->>'match_at')::timestamptz,'failed');
 UPDATE tournament_security.email_reminder_deliveries SET next_attempt=now() WHERE schedule_id=sid;
 IF public.claim_email_match_reminder() IS NOT NULL THEN RAISE EXCEPTION 'Third email attempt'; END IF;
 PERFORM public.whatsapp_sync_session(false,'{}');
 UPDATE public.match_schedule SET data_partida=(initial_time-interval '140 minutes')::date,
  horario=(initial_time-interval '140 minutes')::time WHERE id=sid;
 UPDATE tournament_security.match_reschedule_events SET created_at=now()-interval '1 minute' WHERE schedule_id=sid;
 PERFORM public.whatsapp_sync_session(true,'{}');
 ASSERT public.claim_whatsapp_match_reminder() IS NULL AND public.claim_whatsapp_match_reschedule() IS NULL;
 ASSERT tournament_security.whatsapp_allowed('351900000000',now()+interval '1 minute');
 PERFORM public.whatsapp_sync_session(true,ARRAY['351900000000']);
 ASSERT NOT tournament_security.whatsapp_allowed('351900000000',now()+interval '1 minute');
 ASSERT tournament_security.whatsapp_allowed('351900000001',now()+interval '1 minute');
 ASSERT NOT has_function_privilege('authenticated','public.whatsapp_sync_session(boolean,text[])','execute');
 UPDATE public.match_schedule SET data_partida=(initial_time-interval '4 hours')::date,
  horario=(initial_time-interval '4 hours')::time WHERE id=sid;
 IF public.claim_whatsapp_match_reminder() IS NOT NULL OR public.claim_email_match_reminder() IS NOT NULL
  THEN RAISE EXCEPTION 'Past game selected'; END IF;
 IF has_function_privilege('authenticated','public.claim_whatsapp_match_reschedule()','EXECUTE')
  OR has_function_privilege('anon','public.claim_whatsapp_match_reschedule()','EXECUTE') THEN RAISE EXCEPTION 'Private recipient selection exposed'; END IF;
END $$;
ROLLBACK;
SELECT 'Match reschedule checks passed';
