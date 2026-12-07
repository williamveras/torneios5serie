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
      WHERE s.data_partida=p.match_day) AS total
   FROM proposed p GROUP BY p.match_day
  ), slots AS (
   SELECT p.match_day,p.match_time,count(*)+(SELECT count(*) FROM public.match_schedule s
      WHERE s.tournament_id=tid AND s.data_partida=p.match_day AND left(s.horario::text,5)=p.match_time) AS total
   FROM proposed p GROUP BY p.match_day,p.match_time
  ), conflicts AS (
   SELECT match_day,NULL::text AS match_time,format('%s: %s jogos, %s acima do limite diário de %s.',
      to_char(match_day,'DD/MM/YYYY'),total,total-daily_limit,daily_limit) AS message
   FROM daily WHERE total>daily_limit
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
  IF NOT (edits IS NOT NULL AND allow_limit_override IS TRUE) THEN
   IF (SELECT count(*) FROM tournament_security.match_schedules_in_scope(tid,phase,round_number) s WHERE s.data_partida=day)>=daily_limit THEN
    RAISE EXCEPTION 'A programação ultrapassa o limite de jogos por dia. Revise ou confirme a prévia.';
   END IF;
   IF (SELECT count(*) FROM public.match_schedule s WHERE s.tournament_id=tid AND s.data_partida=day
       AND left(s.horario::text,5)=left(tm::text,5))>=2 THEN
    RAISE EXCEPTION 'A programação ultrapassa o limite de dois jogos no mesmo horário. Revise ou confirme a prévia.';
   END IF;
  END IF;
  INSERT INTO public.match_schedule(tournament_id,matchup_id,player1_id,player2_id,grupo,rodada,data_partida,horario)
  VALUES(tid,(item->>'matchup_id')::uuid,(item->>'player1_id')::uuid,(item->>'player2_id')::uuid,item->>'grupo',(item->>'rodada')::int,day,tm);
  n:=n+1;
 END LOOP;
 RETURN n;
END $$;

