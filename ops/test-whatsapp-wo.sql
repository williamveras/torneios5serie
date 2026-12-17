BEGIN;
UPDATE tournament_security.whatsapp_session SET online=true,checked_at=now(),resume_at=now()-interval '1 day';
DO $$ BEGIN ASSERT current_database()='torneios_safety_test'; END $$;
UPDATE public.organizations SET slug='fixture-'||id WHERE slug='torneios-quinta-serie';
DO $$
DECLARE owner_id uuid:=gen_random_uuid(); org_id uuid:=gen_random_uuid(); tid uuid:=gen_random_uuid();
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); ra uuid:=gen_random_uuid(); rb uuid:=gen_random_uuid();
 msg jsonb; key_id uuid:=gen_random_uuid();
BEGIN
 INSERT INTO auth.users(id,email) VALUES(owner_id,'wo@safety.invalid');
 INSERT INTO public.organizations(id,nome,slug,created_by) VALUES(org_id,'Fixture','torneios-quinta-serie',owner_id);
 INSERT INTO public.tournaments(id,nome,created_by,organization_id,data_inicio) VALUES(tid,'Fixture match',owner_id,org_id,current_date);
 INSERT INTO public.players(id,tournament_id,nome_completo,whatsapp,email,communication_language)
 VALUES(a,tid,'Player 1','+351900000000','player1@safety.invalid','en'),(b,tid,'Player 2','+351900000001','player2@safety.invalid','pt');
 INSERT INTO tournament_security.whatsapp_player_consent(player_id,phone) VALUES(a,'351900000000');
 INSERT INTO public.match_results(id,tournament_id,player_id,fase,grupo,rodada,pontos_jogo,pontos_mesa,penalidades)
 VALUES(ra,tid,a,'Fase de Grupos','1',1,0,0,'W.O'),(rb,tid,b,'Fase de Grupos','1',1,0,0,'Sem penalidades');
 INSERT INTO tournament_security.whatsapp_wo_config VALUES(org_id,key_id);
 UPDATE public.match_results SET penalidades='W.O.' WHERE id IN (ra,rb);
 ASSERT NOT EXISTS(SELECT FROM tournament_security.whatsapp_wo_notices WHERE result_id IN (ra,rb));
 UPDATE public.match_results SET penalidades='Eliminado por W.O' WHERE id=ra;
 ASSERT public.claim_whatsapp_wo() IS NULL;
 UPDATE public.match_results SET penalidades='W.O' WHERE id=ra;
 UPDATE public.match_results SET penalidades='Sem penalidades' WHERE id=ra;
 ASSERT public.claim_whatsapp_wo() IS NULL;
 UPDATE public.match_results SET penalidades='W.O' WHERE id=ra;
 UPDATE public.organizations SET slug='another-org' WHERE id=org_id;
 ASSERT public.claim_whatsapp_wo() IS NULL;
 UPDATE tournament_security.whatsapp_wo_config SET pix=NULL WHERE organization_id=org_id;
 ASSERT (SELECT count(*)=1 AND bool_and(pix IS NULL) FROM tournament_security.wo_recipients(ra));
 UPDATE tournament_security.whatsapp_wo_config SET pix=key_id WHERE organization_id=org_id;
 UPDATE public.organizations SET slug='torneios-quinta-serie' WHERE id=org_id;
 PERFORM public.whatsapp_sync_session(true,ARRAY['351900000000']);
 ASSERT public.claim_whatsapp_wo() IS NULL;
 DELETE FROM tournament_security.whatsapp_opt_out WHERE phone_hash=md5('351900000000');
 UPDATE tournament_security.whatsapp_wo_notices SET created_at=now()-interval '1 hour' WHERE result_id=ra;
 PERFORM public.whatsapp_sync_session(false,'{}');
 PERFORM public.whatsapp_sync_session(true,'{}');
 ASSERT public.claim_whatsapp_wo() IS NULL;
 UPDATE tournament_security.whatsapp_wo_notices SET created_at=now() WHERE result_id=ra;
 msg:=public.claim_whatsapp_wo();
 ASSERT msg->>'phone'='351900000000' AND msg->>'language'='en' AND msg->>'pix'=key_id::text;
 ASSERT public.claim_whatsapp_wo() IS NULL;
 PERFORM public.finish_whatsapp_wo((msg->>'notice_id')::uuid,'failed');
 ASSERT public.claim_whatsapp_wo() IS NULL;
 UPDATE tournament_security.whatsapp_wo_notices SET next_attempt=now() WHERE result_id=ra;
 ASSERT public.claim_whatsapp_wo()=msg;
 PERFORM public.finish_whatsapp_wo((msg->>'notice_id')::uuid,'failed');
 UPDATE tournament_security.whatsapp_wo_notices SET next_attempt=now() WHERE result_id=ra;
 ASSERT public.claim_whatsapp_wo() IS NULL;
 ASSERT NOT has_function_privilege('authenticated','public.claim_whatsapp_wo()','execute');
 UPDATE public.match_results SET penalidades='Sem penalidades' WHERE id=rb;
 UPDATE public.players SET is_team=true WHERE id=b;
 INSERT INTO public.team_members(team_id,member_nome,member_whatsapp,position)
 VALUES(b,'One','+351900000002',1),(b,'Two','+351900000003',2);
 INSERT INTO tournament_security.whatsapp_member_consent(member_id,phone)
 SELECT id,tournament_security.reminder_phone(member_whatsapp) FROM public.team_members WHERE team_id=b;
 UPDATE public.match_results SET penalidades='W.O' WHERE id=rb;
 ASSERT (SELECT count(*) FROM tournament_security.whatsapp_wo_notices WHERE result_id=rb)=2;
 DELETE FROM tournament_security.whatsapp_member_consent WHERE phone='351900000003';
 msg:=public.claim_whatsapp_wo();
 ASSERT msg->>'phone'='351900000002' AND (msg->>'is_team')::boolean;
 PERFORM public.finish_whatsapp_wo((msg->>'notice_id')::uuid,'accepted');
 UPDATE public.match_results SET penalidades='W.O.' WHERE id=rb;
 ASSERT public.claim_whatsapp_wo() IS NULL;
END $$;
ROLLBACK;
