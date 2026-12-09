CREATE OR REPLACE FUNCTION tournament_security.match_schedule_plan(tid uuid,phase text,round_number integer,start_date date,daily_limit integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE m record; item jsonb; planned jsonb:='[]'; existing jsonb; context jsonb; daily_occupied jsonb; daily_counts jsonb; slot_counts jsonb;
 day date; chosen_time time; preferred_time time; periods1 integer[]; periods2 integer[]; common integer[];
 reason text; weekend boolean; day_count integer; preserved integer:=0; finished integer:=0;
 today date:=(now() AT TIME ZONE 'America/Sao_Paulo')::date; token text;
 floor_date date:=start_date; round_end date; round_info record;
 group_phase constant boolean:=phase='Fase de Grupos';
 candidates jsonb:='[]'; remaining jsonb; deferred jsonb; candidate jsonb; round_dates jsonb:='{}';
 group_occupied jsonb:='[]'; group_counts jsonb; daily_targets jsonb:='{}'; last_group_day jsonb:='{}';
 group_name text; group_count integer; pass integer; last_pass integer; is_weekend boolean;
 blocked_players text[]; slot_totals jsonb;
BEGIN
 IF start_date IS NULL OR start_date<today OR start_date>today+366 OR daily_limit IS NULL OR daily_limit<1 OR daily_limit>1000
 OR phase IS NULL OR (round_number IS NOT NULL AND round_number<1) THEN
 RAISE EXCEPTION 'Informe uma data inicial futura (até um ano) e um limite entre 1 e 1000 jogos por dia.'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') INTO existing FROM public.match_schedule s WHERE s.tournament_id=tid;
 SELECT coalesce(jsonb_agg(jsonb_build_object('data_partida',s.data_partida)),'[]') INTO daily_occupied
 FROM tournament_security.match_schedules_in_scope(tid,phase,round_number) s;
 IF group_phase THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('data_partida',s.data_partida,'grupo',s.grupo)),'[]')
   INTO group_occupied FROM tournament_security.match_schedules_in_scope(tid,phase,NULL) s;
 END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') INTO daily_counts FROM (
  SELECT x->>'data_partida' AS data_partida,count(*) AS total
  FROM jsonb_array_elements(daily_occupied) x WHERE x->>'data_partida' IS NOT NULL GROUP BY 1
 ) d;
 SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]') INTO slot_counts FROM (
  SELECT x->>'data_partida' AS data_partida,left(x->>'horario',5) AS horario,count(*) AS total
  FROM jsonb_array_elements(existing) x WHERE x->>'data_partida' IS NOT NULL AND x->>'horario' IS NOT NULL GROUP BY 1,2
 ) h;
 SELECT jsonb_build_object('matches',coalesce((SELECT jsonb_agg(to_jsonb(mx) ORDER BY mx.id) FROM public.matchups mx WHERE mx.tournament_id=tid AND mx.fase=phase AND (round_number IS NULL OR mx.rodada=round_number)),'[]'),
 'players',coalesce((SELECT jsonb_agg(jsonb_build_array(p.id,p.preferencia_horarios,p.eliminado,p.elimination_reason) ORDER BY p.id) FROM public.players p WHERE p.tournament_id=tid),'[]'),
 'results',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.match_results r WHERE r.tournament_id=tid AND r.fase=phase),'[]'),
 'schedule',existing,'phase',phase,'round',round_number,'start',start_date,'limit',daily_limit) INTO context;
 token:=md5('brasilia-group-capacity:'||context::text);
 FOR m IN SELECT mu.*,p.preferencia_horarios pref1,q.preferencia_horarios pref2,
 CASE WHEN p.is_team THEN p.nome_completo ELSE coalesce(nullif(p.nick_playroom,''),p.nome_completo) END name1,CASE WHEN q.is_team THEN q.nome_completo ELSE coalesce(nullif(q.nick_playroom,''),q.nome_completo) END name2,
 (p.eliminado AND p.elimination_reason IN ('withdrawal','wo')) OR (q.eliminado AND q.elimination_reason IN ('withdrawal','wo')) withdrawn
 FROM public.matchups mu JOIN public.players p ON p.id=mu.player1_id JOIN public.players q ON q.id=mu.player2_id
 WHERE mu.tournament_id=tid AND mu.fase=phase AND (round_number IS NULL OR mu.rodada=round_number)
 ORDER BY mu.rodada NULLS FIRST,mu.mesa_numero NULLS LAST,mu.created_at,mu.id LOOP
  IF EXISTS(SELECT 1 FROM public.match_schedule s JOIN public.matchups mu ON mu.id=m.id WHERE tournament_security.schedule_matches(s,mu)) THEN
   preserved:=preserved+1;
   SELECT max(s.data_partida) INTO round_end FROM public.match_schedule s
    JOIN public.matchups mu ON mu.id=m.id WHERE tournament_security.schedule_matches(s,mu);
   IF round_end IS NOT NULL THEN
    group_name:=coalesce(m.rodada,0)::text;
    round_dates:=round_dates||jsonb_build_object(group_name,greatest(round_end,(round_dates->>group_name)::date));
   END IF;
   CONTINUE;
  END IF;
  IF m.withdrawn OR EXISTS(SELECT 1 FROM public.match_results r WHERE r.tournament_id=tid AND r.fase=phase
   AND r.player_id IN(m.player1_id,m.player2_id) AND (phase<>'Fase de Grupos' OR (r.grupo=m.grupo AND r.rodada IS NOT DISTINCT FROM m.rodada))) THEN
   finished:=finished+1; CONTINUE;
  END IF;
  periods1:=tournament_security.preference_periods(m.pref1); periods2:=tournament_security.preference_periods(m.pref2);
  SELECT coalesce(array_agg(n ORDER BY n),'{}') INTO common FROM unnest(periods1) n WHERE n=ANY(periods2);
  weekend:=false;
  IF cardinality(common)>0 THEN
   preferred_time:=CASE common[1] WHEN 1 THEN time '10:00' WHEN 2 THEN time '15:00' ELSE time '20:00' END;
   reason:=CASE WHEN m.pref1 IS NULL OR m.pref2 IS NULL OR cardinality(periods1)=0 OR cardinality(periods2)=0 THEN 'sem_preferencia' ELSE 'compativel' END;
  ELSE
   weekend:=(periods1=ARRAY[1] AND periods2=ARRAY[3]) OR (periods1=ARRAY[3] AND periods2=ARRAY[1]);
   preferred_time:=CASE WHEN weekend THEN time '15:00' WHEN 1=ANY(periods1||periods2) THEN time '12:00' ELSE time '18:00' END;
   reason:=CASE WHEN weekend THEN 'fim_de_semana' ELSE 'meio_termo' END;
  END IF;
  candidates:=candidates||jsonb_build_array(jsonb_build_object(
   'matchup_id',m.id,'player1_id',m.player1_id,'player2_id',m.player2_id,'player1',m.name1,'player2',m.name2,
   'grupo',CASE WHEN group_phase THEN m.grupo ELSE phase END,'fase',phase,'rodada',m.rodada,'mesa',m.mesa_numero,
   'reason',reason,'weekend',weekend,'preferred',extract(hour FROM preferred_time),
   'weekday_night',preferred_time<time '15:00' AND 3=ANY(common) AND NOT 2=ANY(common)));
 END LOOP;

 -- Schedule each round day by day. Reserve the first slot for each group before adding extra games.
 FOR round_info IN
  SELECT coalesce(mu.rodada,0) AS number FROM public.matchups mu
  WHERE mu.tournament_id=tid AND mu.fase=phase AND (round_number IS NULL OR mu.rodada=round_number)
  GROUP BY 1 ORDER BY 1
 LOOP
  SELECT coalesce(jsonb_agg(x ORDER BY ord),'[]') INTO remaining
  FROM jsonb_array_elements(candidates) WITH ORDINALITY AS pending(x,ord)
  WHERE coalesce((x->>'rodada')::int,0)=round_info.number;
  round_end:=(round_dates->>round_info.number::text)::date;
  day:=floor_date;
  last_pass:=CASE WHEN group_phase THEN 2 ELSE 1 END;
  WHILE jsonb_array_length(remaining)>0 LOOP
   IF day>start_date+3660 THEN RAISE EXCEPTION 'Não foi possível distribuir todos os jogos no período disponível.'; END IF;
   is_weekend:=extract(isodow FROM day)>=6;
   SELECT count(*) INTO day_count FROM jsonb_array_elements(daily_occupied) x WHERE x->>'data_partida'=day::text;
   SELECT coalesce(jsonb_object_agg(c.grp,c.total),'{}') INTO group_counts FROM (
    SELECT coalesce(x->>'grupo','') AS grp,count(*) AS total FROM jsonb_array_elements(group_occupied) x
    WHERE x->>'data_partida'=day::text GROUP BY 1
   ) c;
   SELECT coalesce(array_agg(DISTINCT p.id),'{}') INTO blocked_players FROM jsonb_array_elements(existing) x
   CROSS JOIN LATERAL (VALUES (x->>'player1_id'),(x->>'player2_id')) p(id)
   WHERE x->>'data_partida'=day::text AND p.id IS NOT NULL;
   SELECT coalesce(jsonb_object_agg(c.slot,c.total),'{}') INTO slot_totals FROM (
    SELECT left(x->>'horario',5) AS slot,count(*) AS total FROM jsonb_array_elements(existing) x
    WHERE x->>'data_partida'=day::text AND x->>'horario' IS NOT NULL GROUP BY 1
   ) c;
   FOR pass IN 1..last_pass LOOP
    deferred:='[]';
    FOR candidate IN
     SELECT value FROM jsonb_array_elements(remaining) WITH ORDINALITY AS pending(value,ord)
     ORDER BY CASE WHEN group_phase AND pass=1 THEN last_group_day->>coalesce(value->>'grupo','') END NULLS FIRST,ord
    LOOP
     group_name:=coalesce(candidate->>'grupo','');
     group_count:=coalesce((group_counts->>group_name)::int,0);
     IF (CASE WHEN group_phase AND pass=1 THEN group_count>0
              ELSE day_count>=daily_limit OR (group_phase AND group_count>=4) END)
      OR ((candidate->>'weekend')::boolean AND NOT is_weekend)
      OR candidate->>'player1_id'=ANY(blocked_players) OR candidate->>'player2_id'=ANY(blocked_players) THEN
      deferred:=deferred||jsonb_build_array(candidate);
      CONTINUE;
     END IF;
     SELECT make_time(h,0,0) INTO chosen_time
     FROM generate_series(CASE WHEN is_weekend THEN 10 ELSE 15 END,22) h
     WHERE (day+make_time(h,0,0)) AT TIME ZONE 'America/Sao_Paulo'>now()
      AND coalesce((slot_totals->>left(make_time(h,0,0)::text,5))::int,0)<2
     ORDER BY abs(h-CASE WHEN NOT is_weekend AND (candidate->>'weekday_night')::boolean THEN 20
                         ELSE greatest((candidate->>'preferred')::int,CASE WHEN is_weekend THEN 10 ELSE 15 END) END),h
     LIMIT 1;
     IF NOT FOUND THEN
      deferred:=deferred||jsonb_build_array(candidate);
      CONTINUE;
     END IF;
     item:=(candidate-'weekend'-'preferred'-'weekday_night')||jsonb_build_object('data_partida',day,'horario',left(chosen_time::text,5));
     planned:=planned||jsonb_build_array(item);
     day_count:=day_count+1;
     group_counts:=group_counts||jsonb_build_object(group_name,group_count+1);
     IF group_phase THEN last_group_day:=last_group_day||jsonb_build_object(group_name,day); END IF;
     blocked_players:=blocked_players||ARRAY[candidate->>'player1_id',candidate->>'player2_id'];
     slot_totals:=slot_totals||jsonb_build_object(left(chosen_time::text,5),coalesce((slot_totals->>left(chosen_time::text,5))::int,0)+1);
     round_end:=greatest(round_end,day);
     IF group_phase AND day_count>daily_limit THEN
      daily_targets:=daily_targets||jsonb_build_object(day::text,day_count);
     END IF;
    END LOOP;
    remaining:=deferred;
   END LOOP;
   day:=day+1;
  END LOOP;
  -- Round dates never overlap, so occupancy from suggestions need not be carried across days.
  IF round_end IS NOT NULL THEN floor_date:=greatest(floor_date,round_end+1); END IF;
 END LOOP;
 RETURN jsonb_build_object('token',token,'rows',planned,'preserved',preserved,'finished',finished,
  'daily_counts',daily_counts,'slot_counts',slot_counts,'daily_targets',daily_targets);
END $$;

CREATE OR REPLACE FUNCTION tournament_security.apply_match_schedule(tid uuid,phase text,round_number integer,start_date date,daily_limit integer,expected_token text,edits jsonb,allow_limit_override boolean)
RETURNS integer LANGUAGE plpgsql SET search_path='' AS $$
DECLARE plan jsonb; item jsonb; edit jsonb; n integer:=0; day date; tm time; warnings jsonb; summary text; reference text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(tid::text,8271));
 plan:=tournament_security.match_schedule_plan(tid,phase,round_number,start_date,daily_limit);
 -- Edits provide the complete set of pending matchup IDs. Revalidate it against
 -- the current plan under the tournament lock instead of rejecting unrelated changes.
 IF edits IS NULL THEN
  IF expected_token IS NOT NULL AND expected_token IS DISTINCT FROM plan->>'token' THEN
   RAISE EXCEPTION 'A programação foi alterada. Gere uma nova prévia.';
  END IF;
 ELSIF jsonb_typeof(edits)<>'array' THEN
  RAISE EXCEPTION 'Formato de prévia inválido.';
 ELSIF jsonb_array_length(edits)<>jsonb_array_length(plan->'rows')
   OR (SELECT array_agg(x->>'matchup_id' ORDER BY x->>'matchup_id') FROM jsonb_array_elements(edits) x)
      IS DISTINCT FROM
      (SELECT array_agg(x->>'matchup_id' ORDER BY x->>'matchup_id') FROM jsonb_array_elements(plan->'rows') x) THEN
  RAISE EXCEPTION 'A lista de jogos pendentes mudou. Mantenha esta prévia aberta para preservar seus ajustes.';
 END IF;
 IF edits IS NOT NULL AND allow_limit_override IS NOT TRUE THEN
  WITH proposed AS (
   SELECT (x->>'data_partida')::date AS match_day,left((x->>'horario')::time::text,5) AS match_time
   FROM jsonb_array_elements(edits) x
   WHERE nullif(x->>'data_partida','') IS NOT NULL AND nullif(x->>'horario','') IS NOT NULL
  ), daily AS (
   SELECT p.match_day,count(*)+(SELECT count(*) FROM tournament_security.match_schedules_in_scope(tid,phase,round_number) s
      WHERE s.data_partida=p.match_day) AS total,
      greatest(daily_limit,(plan->'daily_targets'->>p.match_day::text)::int) AS day_limit
   FROM proposed p GROUP BY p.match_day
  ), slots AS (
   SELECT p.match_day,p.match_time,count(*)+(SELECT count(*) FROM public.match_schedule s
      WHERE s.tournament_id=tid AND s.data_partida=p.match_day AND left(s.horario::text,5)=p.match_time) AS total
   FROM proposed p GROUP BY p.match_day,p.match_time
  ), conflicts AS (
   SELECT match_day,NULL::text AS match_time,format('%s: %s jogos, %s acima do limite diário de %s.',
      to_char(match_day,'DD/MM/YYYY'),total,total-day_limit,day_limit) AS message
   FROM daily WHERE total>day_limit
   UNION ALL
   SELECT match_day,match_time,format('%s às %s: %s jogos, %s acima do limite de 2 no mesmo horário.',
      to_char(match_day,'DD/MM/YYYY'),match_time,total,total-2) AS message
   FROM slots WHERE total>2
  )
  SELECT jsonb_agg(message ORDER BY match_day,match_time NULLS FIRST),
         string_agg(message,' ' ORDER BY match_day,match_time NULLS FIRST)
   INTO warnings,summary FROM conflicts;
  IF warnings IS NOT NULL THEN
   reference:=md5(jsonb_build_array(auth.uid(),tid,phase,round_number,start_date,daily_limit,expected_token,edits,warnings)::text);
   RAISE EXCEPTION USING ERRCODE='P0429', MESSAGE='Referência '||reference||'. '||summary,
    DETAIL=warnings::text;
  END IF;
 END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(plan->'rows') LOOP
  edit:=NULL;
  IF edits IS NOT NULL THEN
   SELECT x INTO edit FROM jsonb_array_elements(edits) x WHERE x->>'matchup_id'=item->>'matchup_id';
   IF edit IS NULL THEN RAISE EXCEPTION 'Prévia inválida. Gere novamente.'; END IF;
  END IF;
  day:=nullif(coalesce(edit,item)->>'data_partida',''); tm:=nullif(coalesce(edit,item)->>'horario','');
  IF day IS NULL OR tm IS NULL OR day<start_date OR day>start_date+3660 OR (day+tm) AT TIME ZONE 'America/Sao_Paulo'<=now() THEN
   RAISE EXCEPTION 'Todos os jogos precisam de data e horário futuros, a partir da data inicial.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.match_schedule s WHERE s.tournament_id=tid AND s.data_partida=day AND s.horario::time=tm
   AND (s.player1_id::text IN(item->>'player1_id',item->>'player2_id') OR s.player2_id::text IN(item->>'player1_id',item->>'player2_id'))) THEN
   RAISE EXCEPTION 'Um participante já tem partida nesse horário. Escolha outra data ou horário.';
  END IF;
  INSERT INTO public.match_schedule(tournament_id,matchup_id,player1_id,player2_id,grupo,rodada,data_partida,horario)
  VALUES(tid,(item->>'matchup_id')::uuid,(item->>'player1_id')::uuid,(item->>'player2_id')::uuid,item->>'grupo',(item->>'rodada')::int,day,tm);
  n:=n+1;
 END LOOP;
 RETURN n;
END $$;
