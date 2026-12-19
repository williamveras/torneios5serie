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

 ASSERT NOT has_function_privilege('anon','public.wo_history(uuid)','execute');
 BEGIN PERFORM public.wo_history(tid); RAISE EXCEPTION 'member access'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 ASSERT jsonb_array_length(public.wo_dashboard(tid)->'rows')=2;
 PERFORM public.wo_record(tid,r,'0','contact');
 SELECT revision INTO rev FROM tournament_security.wo_cases WHERE id=r;
 PERFORM public.wo_record(tid,r,rev,'paid');
 ASSERT public.wo_control(tid)='1'::jsonb;
 SELECT revision INTO rev FROM tournament_security.wo_cases WHERE id=r;
 PERFORM public.wo_record(tid,r,rev,'reset');
 UPDATE public.organization_members SET role='admin' WHERE user_id=u AND organization_id=org;
 INSERT INTO public.tournaments(id,nome,data_inicio,created_by,organization_id) VALUES(other_tid,'Next',current_date+1,u,org);
 INSERT INTO public.players(id,tournament_id,nome_completo,is_team) VALUES(other_player,other_tid,'Team',true);
 INSERT INTO public.team_members(team_id,member_nome,member_nick,member_whatsapp,position)
 VALUES(other_player,'A','Test','+351 900 000 000',1),(other_player,'B','Test2',null,2);
 UPDATE public.players SET nick_playroom='test2' WHERE id=a;
 PERFORM public.wo_set_fee(tid,1250,1000);
 ASSERT (public.wo_dashboard(tid)->>'fee')::int=1250;
 ASSERT (public.wo_dashboard(tid)->'rows'->0->>'cents')::int=1000;
 ASSERT (public.wo_dashboard(other_tid)->>'fee')::int=1000;
 ASSERT public.wo_history(tid)='[]'::jsonb;
 doc:=public.wo_history(other_tid)->0;
 ASSERT jsonb_array_length(doc->'cases')=2 AND doc->'cases'->0->>'evidence' LIKE '%WhatsApp%';
 BEGIN PERFORM public.wo_history_decide(other_tid,other_player,doc,'refuse'); RAISE EXCEPTION 'accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='accepted' THEN RAISE; END IF; END;
 PERFORM public.wo_history_decide(other_tid,other_player,doc,'confirm',r);
 doc:=public.wo_history(other_tid)->0;
 ASSERT doc->'cases'->1->>'verification'='confirm';
 PERFORM public.wo_history_decide(other_tid,other_player,doc,'refuse');
 ASSERT (SELECT eliminado AND elimination_reason='ineligible' FROM public.players WHERE id=other_player);
 PERFORM public.wo_history_decide(other_tid,other_player,public.wo_history(other_tid)->0,'undo');
 ASSERT NOT (SELECT eliminado FROM public.players WHERE id=other_player);
 PERFORM public.wo_history_decide(other_tid,other_player,public.wo_history(other_tid)->0,'allow');
 PERFORM public.wo_history_decide(other_tid,other_player,public.wo_history(other_tid)->0,'paid',r);
 PERFORM public.wo_history_decide(other_tid,other_player,public.wo_history(other_tid)->0,'forgiven',r2);
 ASSERT public.wo_control(tid)='0'::jsonb;
 ASSERT public.wo_history(other_tid)->0->'cases'='[]'::jsonb;
 PERFORM public.wo_history_decide(other_tid,other_player,public.wo_history(other_tid)->0,'undo');
 ASSERT public.wo_history(other_tid)='[]'::jsonb;
 SELECT revision INTO rev FROM tournament_security.wo_cases WHERE id=r2;
 PERFORM public.wo_record(tid,r2,rev,'reset');
 ASSERT jsonb_array_length(public.wo_history(other_tid))=1;
 INSERT INTO public.organizations(nome,slug,created_by) VALUES('Other','wo-other',u) RETURNING id INTO org;
 UPDATE public.tournaments SET organization_id=org WHERE id=tid;
 ASSERT public.wo_history(other_tid)='[]'::jsonb;
 BEGIN PERFORM public.wo_dashboard(tid); RAISE EXCEPTION 'cross-org'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.wo_set_fee(other_tid,775,1000);
 INSERT INTO public.match_results(tournament_id,player_id,fase,grupo,rodada,pontos_jogo,pontos_mesa,penalidades,created_at)
 VALUES(other_tid,other_player,'Fase de Grupos','2',1,0,0,'W.O',clock_timestamp());
 ASSERT (public.wo_dashboard(other_tid)->'rows'->0->>'cents')::int=775;
 RAISE NOTICE 'OK: team matching, review, payment, waiver, decisions, isolation and pricing';
END $$;
ROLLBACK;
