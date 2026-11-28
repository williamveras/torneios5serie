-- Scheduling stays in the database so delayed draws work without an open browser.
ALTER TABLE public.match_schedule ADD COLUMN matchup_id uuid REFERENCES public.matchups(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX match_schedule_matchup_unique ON public.match_schedule(matchup_id) WHERE matchup_id IS NOT NULL;
CREATE FUNCTION tournament_security.guard_schedule_matchup() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(CASE WHEN TG_OP='DELETE' THEN OLD.tournament_id ELSE NEW.tournament_id END::text,8271));
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.matchup_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.matchups m WHERE m.id=NEW.matchup_id AND m.tournament_id=NEW.tournament_id
  AND least(m.player1_id,m.player2_id)=least(NEW.player1_id,NEW.player2_id) AND greatest(m.player1_id,m.player2_id)=greatest(NEW.player1_id,NEW.player2_id)
  AND NEW.grupo=CASE WHEN m.fase='Fase de Grupos' THEN m.grupo ELSE m.fase END AND NEW.rodada IS NOT DISTINCT FROM m.rodada) THEN
 RAISE EXCEPTION 'O agendamento precisa corresponder ao confronto e à rodada informados.'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_schedule_matchup BEFORE INSERT OR UPDATE OR DELETE ON public.match_schedule FOR EACH ROW EXECUTE FUNCTION tournament_security.guard_schedule_matchup();
REVOKE ALL ON FUNCTION tournament_security.guard_schedule_matchup() FROM PUBLIC,anon,authenticated;
-- The legacy trigger used to overwrite every round/phase for a repeated pair.
-- Only fill a missing round when one unambiguous legacy matchup exists.
CREATE OR REPLACE FUNCTION public.sync_matchup_rodada_from_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE target_id uuid;
BEGIN
 IF NEW.matchup_id IS NULL AND NEW.rodada IS NOT NULL THEN
  SELECT (array_agg(m.id))[1] INTO target_id FROM public.matchups m WHERE m.tournament_id=NEW.tournament_id
   AND CASE WHEN m.fase='Fase de Grupos' THEN m.grupo ELSE m.fase END=NEW.grupo
   AND least(m.player1_id,m.player2_id)=least(NEW.player1_id,NEW.player2_id)
   AND greatest(m.player1_id,m.player2_id)=greatest(NEW.player1_id,NEW.player2_id)
   HAVING count(*)=1;
  UPDATE public.matchups SET rodada=NEW.rodada WHERE id=target_id AND rodada IS NULL;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sync_matchup_rodada_from_schedule() FROM PUBLIC,anon,authenticated;
ALTER TABLE public.scheduled_draws ADD COLUMN match_start_date date;
ALTER TABLE public.scheduled_draws ADD COLUMN matches_per_day integer;
ALTER TABLE public.scheduled_draws ADD CONSTRAINT draw_match_schedule_options CHECK (
 (match_start_date IS NULL AND matches_per_day IS NULL) OR
 (match_start_date IS NOT NULL AND matches_per_day IS NOT NULL AND matches_per_day BETWEEN 1 AND 1000 AND coalesce(kind,'confrontos') <> 'grupos'
  AND match_start_date >= (scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date)
);

CREATE FUNCTION tournament_security.preference_periods(value text) RETURNS integer[]
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN value IS NULL OR btrim(value)='' OR lower(value) LIKE '%qualquer%' THEN ARRAY[1,2,3]
 ELSE coalesce((SELECT array_agg(n ORDER BY n) FROM generate_series(1,3) n
 WHERE (n=1 AND lower(translate(value,'ãÃ','aA')) LIKE '%manha%') OR (n=2 AND lower(value) LIKE '%tarde%') OR (n=3 AND lower(value) LIKE '%noite%')),ARRAY[1,2,3]) END
$$;

-- A legacy row with no round is deliberately preserved, never silently replaced.
CREATE FUNCTION tournament_security.schedule_matches(s public.match_schedule,m public.matchups) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT s.tournament_id=m.tournament_id AND (s.matchup_id=m.id OR
 (s.matchup_id IS NULL AND s.grupo=CASE WHEN m.fase='Fase de Grupos' THEN m.grupo ELSE m.fase END
 AND (s.rodada IS NULL OR s.rodada IS NOT DISTINCT FROM m.rodada)
 AND least(s.player1_id,s.player2_id)=least(m.player1_id,m.player2_id)
 AND greatest(s.player1_id,s.player2_id)=greatest(m.player1_id,m.player2_id)))
$$;

CREATE FUNCTION tournament_security.match_schedule_plan(tid uuid,phase text,round_number integer,start_date date,daily_limit integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE m record; item jsonb; planned jsonb:='[]'; occupied jsonb; existing jsonb; context jsonb;
 day date; chosen_time time; periods1 integer[]; periods2 integer[]; common integer[];
 reason text; weekend boolean; day_count integer; preserved integer:=0; finished integer:=0;
 today date:=(now() AT TIME ZONE 'America/Sao_Paulo')::date; token text;
 floor_date date; last_round integer; round_end date; selected_round integer;
BEGIN
 IF start_date IS NULL OR start_date<today OR start_date>today+366 OR daily_limit IS NULL OR daily_limit<1 OR daily_limit>1000
 OR phase IS NULL OR (round_number IS NOT NULL AND round_number<1) THEN
 RAISE EXCEPTION 'Informe uma data inicial futura (até um ano) e um limite entre 1 e 1000 jogos por dia.'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') INTO existing FROM public.match_schedule s WHERE s.tournament_id=tid;
 occupied:=existing;
 SELECT jsonb_build_object('matches',coalesce((SELECT jsonb_agg(to_jsonb(mx) ORDER BY mx.id) FROM public.matchups mx WHERE mx.tournament_id=tid AND mx.fase=phase AND (round_number IS NULL OR mx.rodada=round_number)),'[]'),
 'players',coalesce((SELECT jsonb_agg(jsonb_build_array(p.id,p.preferencia_horarios,p.eliminado,p.elimination_reason) ORDER BY p.id) FROM public.players p WHERE p.tournament_id=tid),'[]'),
 'results',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.match_results r WHERE r.tournament_id=tid AND r.fase=phase),'[]'),
 'schedule',existing,'phase',phase,'round',round_number,'start',start_date,'limit',daily_limit) INTO context;
 token:=md5(context::text);
 floor_date:=start_date;
 FOR m IN SELECT mu.*,p.preferencia_horarios pref1,q.preferencia_horarios pref2,
 CASE WHEN p.is_team THEN p.nome_completo ELSE coalesce(nullif(p.nick_playroom,''),p.nome_completo) END name1,CASE WHEN q.is_team THEN q.nome_completo ELSE coalesce(nullif(q.nick_playroom,''),q.nome_completo) END name2,
 (p.eliminado AND p.elimination_reason IN ('withdrawal','wo')) OR (q.eliminado AND q.elimination_reason IN ('withdrawal','wo')) withdrawn
 FROM public.matchups mu JOIN public.players p ON p.id=mu.player1_id JOIN public.players q ON q.id=mu.player2_id
 WHERE mu.tournament_id=tid AND mu.fase=phase AND (round_number IS NULL OR mu.rodada=round_number)
 ORDER BY mu.rodada NULLS FIRST,mu.mesa_numero NULLS LAST,mu.created_at,mu.id LOOP
  selected_round:=coalesce(m.rodada,0);
  IF last_round IS DISTINCT FROM selected_round THEN
   IF last_round IS NOT NULL AND round_end IS NOT NULL THEN floor_date:=greatest(floor_date,round_end+1); END IF;
   last_round:=selected_round;
  END IF;
  IF EXISTS(SELECT 1 FROM public.match_schedule s JOIN public.matchups mu ON mu.id=m.id WHERE tournament_security.schedule_matches(s,mu)) THEN
   preserved:=preserved+1;
   SELECT greatest(round_end,max(s.data_partida)) INTO round_end FROM public.match_schedule s JOIN public.matchups mu ON mu.id=m.id WHERE tournament_security.schedule_matches(s,mu);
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
   chosen_time:=CASE common[1] WHEN 1 THEN time '10:00' WHEN 2 THEN time '15:00' ELSE time '20:00' END;
   reason:=CASE WHEN m.pref1 IS NULL OR m.pref2 IS NULL OR cardinality(periods1)=0 OR cardinality(periods2)=0 THEN 'sem_preferencia' ELSE 'compativel' END;
  ELSE
   weekend:=(periods1=ARRAY[1] AND periods2=ARRAY[3]) OR (periods1=ARRAY[3] AND periods2=ARRAY[1]);
   chosen_time:=CASE WHEN weekend THEN time '15:00' WHEN 1=ANY(periods1||periods2) THEN time '12:00' ELSE time '18:00' END;
   reason:=CASE WHEN weekend THEN 'fim_de_semana' ELSE 'meio_termo' END;
  END IF;
  day:=floor_date;
  LOOP
   IF day>start_date+3660 THEN RAISE EXCEPTION 'Não foi possível distribuir todos os jogos. Aumente o limite diário.'; END IF;
   -- Existing schedules count once, including manually entered rows without a matchup ID.
   SELECT count(*) INTO day_count FROM jsonb_array_elements(occupied) x
   WHERE x->>'data_partida'=day::text AND (
    x->>'fase'=phase OR EXISTS(SELECT 1 FROM public.match_schedule s JOIN public.matchups mu ON mu.tournament_id=tid AND mu.fase=phase
     AND (round_number IS NULL OR mu.rodada=round_number) AND tournament_security.schedule_matches(s,mu) WHERE s.id::text=x->>'id')
    OR (phase<>'Fase de Grupos' AND x->>'grupo'=phase AND (round_number IS NULL OR (x->>'rodada')::int=round_number)));
   EXIT WHEN day_count<daily_limit AND (NOT weekend OR extract(isodow FROM day) IN(6,7))
    AND (day+chosen_time) AT TIME ZONE 'America/Sao_Paulo'>now()
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(occupied) x WHERE x->>'data_partida'=day::text
     AND (x->>'player1_id' IN(m.player1_id::text,m.player2_id::text) OR x->>'player2_id' IN(m.player1_id::text,m.player2_id::text)));
   day:=day+1;
  END LOOP;
  item:=jsonb_build_object('matchup_id',m.id,'player1_id',m.player1_id,'player2_id',m.player2_id,'player1',m.name1,'player2',m.name2,
   'grupo',CASE WHEN phase='Fase de Grupos' THEN m.grupo ELSE phase END,'fase',phase,'rodada',m.rodada,'mesa',m.mesa_numero,
   'data_partida',day,'horario',left(chosen_time::text,5),'reason',reason);
  planned:=planned||jsonb_build_array(item); occupied:=occupied||jsonb_build_array(item); round_end:=greatest(round_end,day);
 END LOOP;
 RETURN jsonb_build_object('token',token,'rows',planned,'preserved',preserved,'finished',finished);
END $$;

CREATE FUNCTION tournament_security.apply_match_schedule(tid uuid,phase text,round_number integer,start_date date,daily_limit integer,expected_token text,edits jsonb)
RETURNS integer LANGUAGE plpgsql SET search_path='' AS $$
DECLARE plan jsonb; item jsonb; edit jsonb; n integer:=0; day date; tm time;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(tid::text,8271));
 plan:=tournament_security.match_schedule_plan(tid,phase,round_number,start_date,daily_limit);
 IF expected_token IS NOT NULL AND expected_token IS DISTINCT FROM plan->>'token' THEN
 RAISE EXCEPTION 'Os confrontos, resultados, preferências ou horários mudaram. Gere a prévia novamente.'; END IF;
 IF edits IS NOT NULL AND (jsonb_typeof(edits)<>'array' OR jsonb_array_length(edits)<>jsonb_array_length(plan->'rows')
  OR (SELECT count(DISTINCT x->>'matchup_id') FROM jsonb_array_elements(edits) x)<>jsonb_array_length(edits)) THEN
 RAISE EXCEPTION 'Prévia inválida. Gere novamente.'; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(plan->'rows') LOOP
  edit:=NULL;
  IF edits IS NOT NULL THEN
   SELECT x INTO edit FROM jsonb_array_elements(edits) x WHERE x->>'matchup_id'=item->>'matchup_id';
   IF edit IS NULL THEN RAISE EXCEPTION 'Prévia inválida. Gere novamente.'; END IF;
  END IF;
  day:=coalesce(edit,item)->>'data_partida'; tm:=coalesce(edit,item)->>'horario';
  IF day IS NULL OR tm IS NULL OR day<start_date OR day>start_date+3660 OR (day+tm) AT TIME ZONE 'America/Sao_Paulo'<=now() THEN
   RAISE EXCEPTION 'Todos os jogos precisam de data e horário futuros, a partir da data inicial.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.match_schedule s WHERE s.tournament_id=tid AND s.data_partida=day AND s.horario::time=tm
   AND (s.player1_id::text IN(item->>'player1_id',item->>'player2_id') OR s.player2_id::text IN(item->>'player1_id',item->>'player2_id'))) THEN
   RAISE EXCEPTION 'Um participante já tem partida nesse horário. Escolha outra data ou horário.';
  END IF;
  IF (SELECT count(*) FROM public.match_schedule s WHERE s.tournament_id=tid AND s.data_partida=day AND (
   EXISTS(SELECT 1 FROM public.matchups mu WHERE mu.tournament_id=tid AND mu.fase=phase AND (round_number IS NULL OR mu.rodada=round_number) AND tournament_security.schedule_matches(s,mu))
   OR (phase<>'Fase de Grupos' AND s.grupo=phase AND (round_number IS NULL OR s.rodada=round_number))))>=daily_limit THEN
   RAISE EXCEPTION 'A programação ultrapassa o limite de jogos por dia. Ajuste a prévia.';
  END IF;
  INSERT INTO public.match_schedule(tournament_id,matchup_id,player1_id,player2_id,grupo,rodada,data_partida,horario)
  VALUES(tid,(item->>'matchup_id')::uuid,(item->>'player1_id')::uuid,(item->>'player2_id')::uuid,item->>'grupo',(item->>'rodada')::int,day,tm);
  n:=n+1;
 END LOOP;
 RETURN n;
END $$;

CREATE FUNCTION public.preview_match_schedule(tid uuid,phase text,round_number integer,start_date date,daily_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF account_security.is_approved() IS NOT TRUE OR public.can_access_tournament(tid) IS NOT TRUE THEN RAISE EXCEPTION 'Sem permissão.'; END IF;
 RETURN tournament_security.match_schedule_plan(tid,phase,round_number,start_date,daily_limit);
END $$;
CREATE FUNCTION public.save_automatic_match_schedule(tid uuid,phase text,round_number integer,start_date date,daily_limit integer,expected_token text,edits jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF account_security.is_approved() IS NOT TRUE OR public.can_access_tournament(tid) IS NOT TRUE THEN RAISE EXCEPTION 'Sem permissão.'; END IF;
 IF expected_token IS NULL THEN RAISE EXCEPTION 'Gere a prévia antes de salvar.'; END IF;
 RETURN tournament_security.apply_match_schedule(tid,phase,round_number,start_date,daily_limit,expected_token,edits);
END $$;

CREATE FUNCTION tournament_security.schedule_after_draw() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.status='done' AND OLD.status IS DISTINCT FROM 'done' AND NEW.match_start_date IS NOT NULL THEN
  PERFORM tournament_security.apply_match_schedule(NEW.tournament_id,NEW.fase,NEW.rodada,
   greatest(NEW.match_start_date,(now() AT TIME ZONE 'America/Sao_Paulo')::date),NEW.matches_per_day,NULL,NULL);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER schedule_games_after_draw AFTER UPDATE OF status ON public.scheduled_draws FOR EACH ROW EXECUTE FUNCTION tournament_security.schedule_after_draw();

REVOKE ALL ON FUNCTION tournament_security.preference_periods(text),tournament_security.schedule_matches(public.match_schedule,public.matchups),
 tournament_security.match_schedule_plan(uuid,text,integer,date,integer),tournament_security.apply_match_schedule(uuid,text,integer,date,integer,text,jsonb),
 tournament_security.schedule_after_draw() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.preview_match_schedule(uuid,text,integer,date,integer),public.save_automatic_match_schedule(uuid,text,integer,date,integer,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.preview_match_schedule(uuid,text,integer,date,integer),public.save_automatic_match_schedule(uuid,text,integer,date,integer,text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
