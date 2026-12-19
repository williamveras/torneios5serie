BEGIN;
DO $$
DECLARE u uuid:=gen_random_uuid(); org uuid:=gen_random_uuid(); tid uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
 r uuid:=gen_random_uuid(); r2 uuid:=gen_random_uuid(); doc jsonb; rev text;
 other_tid uuid:=gen_random_uuid(); other_player uuid:=gen_random_uuid();
BEGIN
 ASSERT current_database()='torneios_safety_test';
 INSERT INTO auth.users(id,email) VALUES(u,'wo-control@safety.invalid');
 INSERT INTO account_security.requests(user_id,status) VALUES(u,'approved') ON CONFLICT(user_id) DO UPDATE SET status='approved';
 INSERT INTO public.organizations(id,nome,slug,created_by) VALUES(org,'Test','wo-control-test',u);
 INSERT INTO public.organization_members(organization_id,user_id,role) VALUES(org,u,'member');
 INSERT INTO public.tournaments(id,nome,data_inicio,created_by,organization_id) VALUES(tid,'Fixture',current_date,u,org);
 INSERT INTO public.players(id,tournament_id,nome_completo,whatsapp) VALUES(a,tid,'A','+351900000000'),(b,tid,'B',NULL);
 INSERT INTO public.match_results(id,tournament_id,player_id,fase,grupo,rodada,pontos_jogo,pontos_mesa,penalidades) VALUES
 (r,tid,a,'Fase de Grupos','2',1,0,0,'W.O'),(gen_random_uuid(),tid,b,'Fase de Grupos','2',1,3,20,'Sem penalidades'),
 (r2,tid,a,'Fase de Grupos','2',2,0,0,'W.O.'),(gen_random_uuid(),tid,b,'Fase de Grupos','2',3,0,0,'Eliminado por W.O');
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 ASSERT NOT has_function_privilege('anon','public.wo_control(uuid,boolean)','execute');
 BEGIN PERFORM public.wo_control(tid,true); RAISE EXCEPTION 'member access'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE public.organization_members SET role='admin' WHERE user_id=u AND organization_id=org;
 INSERT INTO public.tournaments(id,nome,data_inicio,created_by,organization_id) VALUES(other_tid,'Second fixture',current_date,u,org);
 INSERT INTO public.players(id,tournament_id,nome_completo) VALUES(other_player,other_tid,'A');
 INSERT INTO public.match_results(tournament_id,player_id,fase,grupo,rodada,pontos_jogo,pontos_mesa,penalidades)
 VALUES(other_tid,other_player,'Fase de Grupos','2',1,0,0,'W.O');
 ASSERT public.wo_control(other_tid)='1'::jsonb AND jsonb_array_length(public.wo_control(other_tid,true))=1;
 ASSERT jsonb_array_length(public.wo_control(tid,true))=2;
 BEGIN PERFORM public.wo_record(gen_random_uuid(),r,'0','paid'); RAISE EXCEPTION 'other org'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 ASSERT public.wo_control(tid)='2'::jsonb;
 SELECT x INTO doc FROM jsonb_array_elements(public.wo_control(tid,true)) x WHERE x->>'id'=r::text;
 ASSERT doc->>'opponent'='B' AND doc#>>'{contacts,0,phone}'='351900000000';
 PERFORM public.wo_record(tid,r,'0','contact');
 BEGIN PERFORM public.wo_record(tid,r,'0','eliminate'); RAISE EXCEPTION 'stale'; EXCEPTION WHEN raise_exception THEN IF SQLERRM='stale' THEN RAISE; END IF; END;
 SELECT revision INTO rev FROM tournament_security.wo_cases WHERE id=r;
 PERFORM public.wo_record(tid,r,rev,'note','Private note');
 SELECT revision INTO rev FROM tournament_security.wo_cases WHERE id=r;
 PERFORM public.wo_record(tid,r,rev,'paid');
 ASSERT public.wo_control(tid)='1'::jsonb;
 ASSERT (SELECT NOT eliminado FROM public.players WHERE id=a);
 PERFORM public.wo_record(tid,r2,'0','eliminate');
 ASSERT (SELECT eliminado AND elimination_reason='wo' FROM public.players WHERE id=a);
 ASSERT (SELECT status='paid' FROM tournament_security.wo_cases WHERE id=r);
 ASSERT (SELECT status='eliminated' FROM tournament_security.wo_cases WHERE id=r2);
 ASSERT public.wo_control(tid)='0'::jsonb;
 ASSERT public.wo_control(other_tid)='1'::jsonb;
 UPDATE public.players SET eliminado=false,elimination_reason=NULL WHERE id=a;
 ASSERT public.wo_control(tid)='1'::jsonb;
 SELECT revision INTO rev FROM tournament_security.wo_cases WHERE id=r;
 PERFORM public.wo_record(tid,r,rev,'reset');
 ASSERT public.wo_control(tid)='2'::jsonb;
 UPDATE public.match_results SET penalidades='Sem penalidades' WHERE id=r;
 ASSERT jsonb_array_length(public.wo_control(tid,true))=1;
END $$;
ROLLBACK;
