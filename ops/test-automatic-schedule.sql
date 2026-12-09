\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.check_true(ok boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION '%',msg; END IF; END $$;
-- All fixtures and tests are rolled back; no messages are sent.
INSERT INTO auth.users(id,email) VALUES('10000000-0000-0000-0000-000000000001','owner@safety.invalid'),('10000000-0000-0000-0000-000000000002','admin@safety.invalid');
INSERT INTO account_security.requests(user_id,status) VALUES('10000000-0000-0000-0000-000000000001','approved'),('10000000-0000-0000-0000-000000000002','approved') ON CONFLICT(user_id) DO UPDATE SET status='approved';
INSERT INTO organizations(id,nome,slug,created_by) VALUES('20000000-0000-0000-0000-000000000001','Test A','test-safety-a','10000000-0000-0000-0000-000000000001'),('20000000-0000-0000-0000-000000000002','Test B','test-safety-b','10000000-0000-0000-0000-000000000001');
INSERT INTO organization_members(organization_id,user_id,role) VALUES
('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','owner'),
('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','admin'),
('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','owner');
INSERT INTO tournaments(id,nome,data_inicio,created_by,organization_id,elimination_only) VALUES
('30000000-0000-0000-0000-000000000001','Test A',current_date,'10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',true),
('30000000-0000-0000-0000-000000000002','Test B',current_date,'10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002',true);
INSERT INTO players(id,tournament_id,nome_completo) VALUES
('40000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','A'),
('40000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000001','B'),
('40000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000002','C');
INSERT INTO players(id,tournament_id,nome_completo,nick_playroom,preferencia_horarios)
 SELECT ('40000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'30000000-0000-0000-0000-000000000001','Player '||n,'Nick '||n,
 CASE WHEN n=4 THEN 'Manhã' WHEN n=5 THEN 'Noite' WHEN n=6 THEN 'Manhã' WHEN n=7 THEN 'Tarde' ELSE 'Tarde, Noite' END FROM generate_series(4,11) n;
UPDATE players SET preferencia_horarios=CASE WHEN nome_completo='A' THEN 'Tarde, Noite' ELSE 'Noite' END WHERE id IN('40000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002');
INSERT INTO matchups(tournament_id,fase,grupo,rodada,player1_id,player2_id,published)
 SELECT '30000000-0000-0000-0000-000000000001','Oitavas de Final','Oitavas de Final',1,
 ('40000000-0000-0000-0000-'||lpad(a::text,12,'0'))::uuid,('40000000-0000-0000-0000-'||lpad(b::text,12,'0'))::uuid,true
 FROM (VALUES(1,2),(4,5),(6,7),(8,9),(10,11)) x(a,b);
SELECT set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
DO $$
DECLARE tid uuid:='30000000-0000-0000-0000-000000000001'; d date:=date_trunc('week',now() AT TIME ZONE 'America/Sao_Paulo')::date+7;
 p jsonb; p2 jsonb; edits jsonb; n int; mid uuid; snapshot jsonb;
BEGIN
 p:=public.preview_match_schedule(tid,'Oitavas de Final',1,d,2);
 PERFORM pg_temp.check_true(jsonb_array_length(p->'rows')=5,'Expected five pending games');
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rows') x GROUP BY x->>'data_partida' HAVING count(*)>2),'Daily cap exceeded');
 PERFORM pg_temp.check_true(EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rows') x WHERE x->>'player1'='A' AND x->>'horario'='20:00' AND x->>'reason'='compativel'),'Must select common night preference');
 PERFORM pg_temp.check_true(EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rows') x WHERE x->>'player1'='Nick 4' AND extract(isodow FROM (x->>'data_partida')::date) IN(6,7) AND x->>'reason'='fim_de_semana'),'Morning/night must prefer weekend');
 PERFORM pg_temp.check_true(EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rows') x WHERE x->>'player1'='Nick 6' AND x->>'horario'='15:00'),'Weekday morning/afternoon compromise');
 p2:=public.preview_match_schedule(tid,'Oitavas de Final',1,d,10);
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p2->'rows') x GROUP BY x->>'data_partida',x->>'horario' HAVING count(*)>2),'Slot cap exceeded');
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p2->'rows') x WHERE extract(isodow FROM (x->>'data_partida')::date)<6 AND (x->>'horario')::time<time '15:00'),'Suggested weekday morning');
 SELECT jsonb_agg(x||jsonb_build_object('data_partida',d,'horario','15:00')) INTO edits FROM jsonb_array_elements(p2->'rows') x;
 BEGIN
  PERFORM public.save_automatic_match_schedule(tid,'Oitavas de Final',1,d,10,p2->>'token',edits);
  RAISE EXCEPTION 'Overlapping slot edits accepted without confirmation';
 EXCEPTION WHEN SQLSTATE 'P0429' THEN
  IF SQLERRM NOT LIKE '%3 acima do limite de 2 no mesmo horário%' THEN RAISE; END IF; END;
 BEGIN
  SELECT jsonb_agg(x||jsonb_build_object('data_partida',d,'horario','15:00')) INTO edits FROM jsonb_array_elements(p->'rows') x;
  n:=public.save_automatic_match_schedule(tid,'Oitavas de Final',1,d,2,p->>'token',edits,true);
  PERFORM pg_temp.check_true(n=5 AND (SELECT count(*) FROM match_schedule WHERE tournament_id=tid AND data_partida=d AND horario::time='15:00'::time)=5,'Confirmed overrides did not allow both limits');
  RAISE SQLSTATE 'P1234' USING MESSAGE='Roll back confirmed edits';
 EXCEPTION WHEN SQLSTATE 'P1234' THEN NULL; END;
 BEGIN
  PERFORM public.preview_match_schedule('30000000-0000-0000-0000-000000000002','Final',NULL,d,2);
  RAISE EXCEPTION 'Cross-organization preview accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Sem permissão.' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.preview_match_schedule(tid,'Final',NULL,d,0);
  RAISE EXCEPTION 'Invalid daily limit accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Informe uma data%' THEN RAISE; END IF; END;
 -- Invalid edits must roll back the entire batch, not save a partial calendar.
 SELECT jsonb_agg(x||jsonb_build_object('data_partida',d)) INTO edits FROM jsonb_array_elements(p->'rows') x;
 BEGIN
  PERFORM public.save_automatic_match_schedule(tid,'Oitavas de Final',1,d,2,p->>'token',edits);
  RAISE EXCEPTION 'Over-cap edits accepted';
 EXCEPTION WHEN SQLSTATE 'P0429' THEN
  IF SQLERRM NOT LIKE '%3 acima do limite diário de 2%' THEN RAISE; END IF; END;
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM match_schedule WHERE tournament_id=tid),'Partial batch survived failure');
 -- A changed preference does not invalidate explicit edits for the same pending matches.
 UPDATE players SET preferencia_horarios='Noite' WHERE id='40000000-0000-0000-0000-000000000008';
 p2:=public.preview_match_schedule(tid,'Oitavas de Final',1,d,2);
 PERFORM pg_temp.check_true(p2->>'token' IS DISTINCT FROM p->>'token','Fixture did not change revision');
 BEGIN
  PERFORM public.save_automatic_match_schedule(tid,'Oitavas de Final',1,d,2,p->>'token',(p->'rows')-0);
  RAISE EXCEPTION 'Incomplete stale edits accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'A lista de jogos pendentes%' THEN RAISE; END IF; END;
 n:=public.save_automatic_match_schedule(tid,'Oitavas de Final',1,d,2,p->>'token',p->'rows');
 PERFORM pg_temp.check_true(n=5,'Batch did not save all five games');
 SELECT jsonb_agg(to_jsonb(s) ORDER BY id) INTO snapshot FROM match_schedule s WHERE tournament_id=tid;
 p2:=public.preview_match_schedule(tid,'Oitavas de Final',1,d,2);
 PERFORM pg_temp.check_true(jsonb_array_length(p2->'rows')=0 AND (p2->>'preserved')::int=5,'Saved games must be preserved');
 n:=public.save_automatic_match_schedule(tid,'Oitavas de Final',1,d,2,p2->>'token',p2->'rows');
 PERFORM pg_temp.check_true(n=0,'Retry duplicated schedules');
 PERFORM pg_temp.check_true(snapshot=(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM match_schedule s WHERE tournament_id=tid),'Retry changed existing schedules');
 -- Same opponents in another round must remain a different match.
 INSERT INTO matchups(tournament_id,fase,grupo,rodada,player1_id,player2_id,published)
 VALUES(tid,'Oitavas de Final','Oitavas de Final',2,'40000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002',true) RETURNING id INTO mid;
 p2:=public.preview_match_schedule(tid,'Oitavas de Final',2,d,2);
 PERFORM pg_temp.check_true(jsonb_array_length(p2->'rows')=1,'Repeated opponents wrongly treated as already scheduled');
 PERFORM pg_temp.check_true((p2->'rows'->0->>'data_partida')::date>d,'Participant double-booked on same day');
 -- Use the same code path as the delayed draw, without opening an admin screen.
 INSERT INTO scheduled_draws(tournament_id,fase,mode,scheduled_at,rodada,match_start_date,matches_per_day)
 VALUES(tid,'Oitavas de Final','geral',now()+interval '1 day',2,d,2);
 UPDATE scheduled_draws SET status='done' WHERE tournament_id=tid AND rodada=2;
 PERFORM pg_temp.check_true(EXISTS(SELECT 1 FROM match_schedule WHERE matchup_id=mid),'Delayed draw did not schedule its game');
 UPDATE scheduled_draws SET status='done' WHERE tournament_id=tid AND rodada=2;
 PERFORM pg_temp.check_true((SELECT count(*) FROM match_schedule WHERE matchup_id=mid)=1,'Repeated completed-draw update duplicated game');
END $$;
-- A manually created legacy schedule consumes a daily slot and is never overwritten.
DO $$
DECLARE tid uuid:='30000000-0000-0000-0000-000000000001'; d date:=(now() AT TIME ZONE 'America/Sao_Paulo')::date+2; p jsonb; mid uuid; n int;
BEGIN
 DELETE FROM match_schedule WHERE tournament_id=tid;
 DELETE FROM matchups WHERE tournament_id=tid;
 UPDATE tournaments SET elimination_only=false WHERE id=tid;
 UPDATE players SET grupo='1',preferencia_horarios='Qualquer horário' WHERE tournament_id=tid;
 INSERT INTO matchups(tournament_id,fase,grupo,rodada,player1_id,player2_id,published)
 SELECT tid,'Fase de Grupos','1',r,('40000000-0000-0000-0000-'||lpad(a::text,12,'0'))::uuid,('40000000-0000-0000-0000-'||lpad(b::text,12,'0'))::uuid,true
 FROM (VALUES(1,2,1),(4,5,1),(6,7,1),(1,4,2),(2,5,2),(6,7,2)) x(a,b,r);
 INSERT INTO match_schedule(tournament_id,player1_id,player2_id,grupo,rodada,data_partida,horario,observacao)
 VALUES(tid,'40000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002','1',1,d,'09:17','Manual');
 p:=public.preview_match_schedule(tid,'Fase de Grupos',NULL,d,2);
 PERFORM pg_temp.check_true((p->>'preserved')::int=1 AND jsonb_array_length(p->'rows')=5,'Group legacy schedule not preserved');
 PERFORM pg_temp.check_true((SELECT count(*) FROM jsonb_array_elements(p->'rows') x WHERE (x->>'data_partida')::date=d)=1,'Legacy schedule not counted toward daily limit');
 PERFORM pg_temp.check_true((SELECT min((x->>'data_partida')::date) FROM jsonb_array_elements(p->'rows') x WHERE x->>'rodada'='2')>(SELECT max((x->>'data_partida')::date) FROM jsonb_array_elements(p->'rows') x WHERE x->>'rodada'='1'),'Group round chronology violated');
 n:=public.save_automatic_match_schedule(tid,'Fase de Grupos',NULL,d,2,p->>'token',p->'rows');
 PERFORM pg_temp.check_true(n=5,'Group calendar save failed');
 PERFORM pg_temp.check_true(EXISTS(SELECT 1 FROM match_schedule WHERE tournament_id=tid AND observacao='Manual' AND horario::time='09:17'::time),'Manual time changed');
 -- A game with a result must not be scheduled again.
 DELETE FROM match_schedule WHERE tournament_id=tid;
 INSERT INTO match_results(tournament_id,fase,grupo,rodada,player_id,pontos_jogo,pontos_mesa) VALUES(tid,'Fase de Grupos','1',1,'40000000-0000-0000-0000-000000000001',3,100);
 p:=public.preview_match_schedule(tid,'Fase de Grupos',1,d,2);
 PERFORM pg_temp.check_true((p->>'finished')::int=1 AND jsonb_array_length(p->'rows')=2,'Result-bearing game was scheduled again');
END $$;
-- Groups get one game each before any available daily capacity is used for extra games.
DO $$
DECLARE tid constant uuid:='30000000-0000-0000-0000-000000000001';
 d date:=date_trunc('week',now() AT TIME ZONE 'America/Sao_Paulo')::date+7;
 p jsonb; inserted int;
BEGIN
 DELETE FROM match_schedule WHERE tournament_id=tid;
 DELETE FROM match_results WHERE tournament_id=tid;
 DELETE FROM matchups WHERE tournament_id=tid;
 INSERT INTO players(id,tournament_id,nome_completo,grupo,preferencia_horarios)
 SELECT md5('group-player-'||n)::uuid,tid,'Group player '||n,((n-1)/12+1)::text,'Tarde'
 FROM generate_series(1,72) n;
 INSERT INTO matchups(tournament_id,fase,grupo,rodada,player1_id,player2_id,mesa_numero,published)
 SELECT tid,'Fase de Grupos',((n-1)/6+1)::text,1,
  md5('group-player-'||(n*2-1))::uuid,md5('group-player-'||(n*2))::uuid,n,true
 FROM generate_series(1,36) n;

 p:=public.preview_match_schedule(tid,'Fase de Grupos',1,d,2);
 PERFORM pg_temp.check_true(jsonb_array_length(p->'rows')=36,'Pending group games were lost');
 PERFORM pg_temp.check_true((p->'daily_targets'->>d::text)::int=6,'Minimum per group did not adjust the overall target');
 PERFORM pg_temp.check_true((SELECT count(*)=6 AND count(DISTINCT x->>'grupo')=6
  FROM jsonb_array_elements(p->'rows') x WHERE x->>'data_partida'=d::text),'First day omitted a group that could play');
 inserted:=public.save_automatic_match_schedule(tid,'Fase de Grupos',1,d,2,p->>'token',p->'rows');
 PERFORM pg_temp.check_true(inserted=36,'Generated group target required a manual override');
 DELETE FROM match_schedule WHERE tournament_id=tid;

 p:=public.preview_match_schedule(tid,'Fase de Grupos',1,d,100);
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rows') x
  GROUP BY x->>'data_partida',x->>'grupo' HAVING count(*)>4),'Suggested more than four games in a group per day');
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rows') x
  GROUP BY x->>'data_partida',x->>'horario' HAVING count(*)>2),'Suggested more than two games in one slot');
 PERFORM pg_temp.check_true((SELECT max(x->>'horario')='22:00' AND max(x->>'data_partida')>d::text
  FROM jsonb_array_elements(p->'rows') x),'Filled day did not stop at 22:00 and spill into another day');
 inserted:=tournament_security.apply_match_schedule(tid,'Fase de Grupos',1,d,2,NULL,NULL);
 PERFORM pg_temp.check_true(inserted=36,'Scheduled draw path rejected the adjusted group target');
END $$;

-- Execute the real delayed-draw worker, including its pairing and status updates.
INSERT INTO players(id,tournament_id,nome_completo,preferencia_horarios) VALUES('40000000-0000-0000-0000-000000000012','30000000-0000-0000-0000-000000000002','D','Noite');
INSERT INTO scheduled_draws(id,tournament_id,fase,mode,scheduled_at,match_start_date,matches_per_day)
 VALUES('50000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000002','Final','geral',now()-interval '1 minute',(now() AT TIME ZONE 'America/Sao_Paulo')::date+2,1);
UPDATE tournament_security.lifecycle SET dirty=false,projection='{"eligible":{"Final":["40000000-0000-0000-0000-000000000003","40000000-0000-0000-0000-000000000012"]},"expected":{"Final":2},"conflicts":[]}' WHERE tournament_id='30000000-0000-0000-0000-000000000002';
SELECT public.execute_scheduled_draws();
SELECT pg_temp.check_true((SELECT status='done' FROM scheduled_draws WHERE id='50000000-0000-0000-0000-000000000002'),'Actual scheduled draw failed');
SELECT pg_temp.check_true((SELECT count(*)=1 FROM match_schedule WHERE tournament_id='30000000-0000-0000-0000-000000000002'),'Actual scheduled draw did not create its calendar');
SELECT pg_temp.check_true(NOT has_function_privilege('anon','public.preview_match_schedule(uuid,text,integer,date,integer)','EXECUTE'),'Anonymous preview allowed');
SELECT pg_temp.check_true(NOT has_function_privilege('authenticated','tournament_security.apply_match_schedule(uuid,text,integer,date,integer,text,jsonb)','EXECUTE'),'Private executor exposed');
DO $$
DECLARE tid constant uuid:='30000000-0000-0000-0000-000000000001';
 first_user constant uuid:='10000000-0000-0000-0000-000000000001';
 second_user constant uuid:='10000000-0000-0000-0000-000000000002';
 payload jsonb:='{"options":{},"pendingIds":[],"edits":[]}'; v1 uuid; v2 uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',first_user::text,true);
 v1:=public.write_schedule_draft(tid,'Final',0,payload,NULL,first_user);
 v2:=public.write_schedule_draft(tid,'Final',0,payload,v1,first_user);
 PERFORM public.write_schedule_draft(tid,'Final',1,payload,NULL,first_user);
 PERFORM pg_temp.check_true(v1 IS DISTINCT FROM v2 AND jsonb_array_length(public.list_schedule_drafts(tid,'Final')->'drafts')=2,'Draft revision or round scope incorrect');
 BEGIN
  PERFORM public.write_schedule_draft(tid,'Final',0,NULL,v1,first_user);
  RAISE EXCEPTION 'Stale draft discarded';
 EXCEPTION WHEN SQLSTATE 'P0430' THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',second_user::text,true);
 PERFORM pg_temp.check_true(public.list_schedule_drafts(tid,'Final')->'drafts'='[]'::jsonb,'Another administrator saw a private draft');
 BEGIN
  PERFORM public.write_schedule_draft(tid,'Final',0,payload,NULL,first_user);
  RAISE EXCEPTION 'Accepted a mismatched account';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Sem permissão.' THEN RAISE; END IF; END;
 PERFORM set_config('request.jwt.claim.sub',first_user::text,true);
 PERFORM public.write_schedule_draft(tid,'Final',0,NULL,v2,first_user);
 PERFORM pg_temp.check_true(jsonb_array_length(public.list_schedule_drafts(tid,'Final')->'drafts')=1,'Discard affected a different round');
END $$;
ROLLBACK;
SELECT 'Automatic scheduling checks passed';
