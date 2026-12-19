ALTER TABLE tournament_security.wo_actions DROP CONSTRAINT wo_actions_action_check,
 ADD CHECK(action IN ('contact','paid','reset','note','eliminate','restore','forgiven'));
CREATE OR REPLACE VIEW tournament_security.wo_cases AS
 SELECT r.id,r.tournament_id,r.player_id,r.grupo,r.fase,r.rodada,r.data_partida,r.created_at,
 p.eliminado,p.elimination_reason,p.is_team,p.whatsapp,
 CASE WHEN p.is_team THEN p.nome_completo ELSE coalesce(nullif(btrim(p.nick_playroom),''),p.nome_completo) END AS player,
 CASE WHEN latest.action IN ('paid','forgiven') THEN latest.action
      WHEN p.eliminado AND (p.elimination_reason='wo' OR (p.elimination_reason IS NULL AND EXISTS(
       SELECT FROM public.match_results x WHERE x.tournament_id=r.tournament_id AND x.player_id=p.id
       AND x.penalidades='Eliminado por W.O'))) THEN 'eliminated'
      WHEN p.eliminado THEN 'inactive'
      WHEN latest.action='contact' THEN 'contact' ELSE 'pending' END AS status,
 coalesce(last_id.id,0)::text AS revision
 FROM public.match_results r JOIN public.players p ON p.id=r.player_id AND p.tournament_id=r.tournament_id
 LEFT JOIN LATERAL (
  SELECT a.action FROM tournament_security.wo_actions a WHERE a.tournament_id=r.tournament_id AND a.player_id=r.player_id
  AND a.result_id=r.id AND a.action IN ('paid','forgiven','contact','reset') ORDER BY a.id DESC LIMIT 1
 ) latest ON true
 LEFT JOIN LATERAL (
  SELECT a.id FROM tournament_security.wo_actions a WHERE a.tournament_id=r.tournament_id AND a.player_id=r.player_id
  AND (a.result_id=r.id OR a.result_id IS NULL) ORDER BY a.id DESC LIMIT 1
 ) last_id ON true
 WHERE upper(btrim(r.penalidades)) IN ('W.O','W.O.','WO');
REVOKE ALL ON tournament_security.wo_cases FROM PUBLIC,anon,authenticated;


CREATE OR REPLACE FUNCTION public.wo_record(tid uuid,rid uuid,revision_token text,operation text,memo text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item tournament_security.wo_cases%ROWTYPE;
BEGIN
 PERFORM tournament_security.require_wo_admin(tid);
 PERFORM pg_advisory_xact_lock(hashtextextended(tid::text,8271));
 PERFORM 1 FROM public.match_results r JOIN public.players p ON p.id=r.player_id AND p.tournament_id=tid
 WHERE r.tournament_id=tid AND r.id=rid FOR UPDATE OF r,p;
 SELECT * INTO item FROM tournament_security.wo_cases WHERE id=rid AND tournament_id=tid;
 IF NOT FOUND OR item.revision IS DISTINCT FROM revision_token THEN
  RAISE EXCEPTION 'O registro mudou. Atualize a lista antes de continuar.';
 END IF;
 IF operation='eliminate' AND item.status IN ('pending','contact') AND NOT item.eliminado THEN
  UPDATE public.players SET eliminado=true,elimination_reason='wo' WHERE tournament_id=tid AND id=item.player_id;
 ELSIF (operation='note' AND length(btrim(memo)) BETWEEN 1 AND 2000)
  OR (operation IN ('paid','forgiven') AND item.status NOT IN ('paid','forgiven'))
  OR (operation='contact' AND item.status='pending')
  OR (operation='reset' AND item.status IN ('contact','paid','forgiven')) THEN
  INSERT INTO tournament_security.wo_actions(tournament_id,result_id,player_id,action,note,actor)
  VALUES(tid,rid,item.player_id,operation,CASE WHEN operation='note' THEN btrim(memo) END,auth.uid());
 ELSE RAISE EXCEPTION 'Ação inválida para esta ocorrência.'; END IF;
END $$;

ALTER TABLE public.players DROP CONSTRAINT IF EXISTS players_elimination_reason_check,
 ADD CHECK(elimination_reason IN ('wo','withdrawal','ineligible'));

CREATE TABLE tournament_security.wo_reviews (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
 player_id uuid NOT NULL, source_id uuid, identity_key text,
 action text NOT NULL CHECK(action IN ('confirm','dismiss','review','allow','refuse','undo')),
 actor uuid NOT NULL, happened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX wo_review_lookup ON tournament_security.wo_reviews(tournament_id,player_id,source_id,id DESC);
ALTER TABLE tournament_security.wo_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.wo_reviews FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.guard_refusal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.elimination_reason='ineligible' OR (TG_OP='UPDATE' AND OLD.elimination_reason='ineligible') THEN
  IF TG_OP='INSERT' OR NEW.tournament_id<>OLD.tournament_id OR NEW.id<>OLD.id OR
    (NEW.elimination_reason IS DISTINCT FROM OLD.elimination_reason AND
      (current_setting('torneios.review_player',true) IS DISTINCT FROM NEW.id::text OR auth.uid() IS NULL)) THEN
   RAISE EXCEPTION 'Use a revisão da participação em Participantes.';
  END IF;
  IF NEW.elimination_reason='ineligible' THEN NEW.eliminado:=true; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tournament_security.guard_refusal() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER z_guard_refusal BEFORE INSERT OR UPDATE ON public.players FOR EACH ROW EXECUTE FUNCTION tournament_security.guard_refusal();

CREATE VIEW tournament_security.wo_people AS
 SELECT p.id,p.tournament_id,nullif(lower(btrim(p.nick_playroom)),'') nick,
 nullif(lower(btrim(p.email)),'') email,tournament_security.reminder_phone(p.whatsapp) phone
 FROM public.players p WHERE NOT coalesce(p.is_team,false)
 UNION ALL
 SELECT p.id,p.tournament_id,nullif(lower(btrim(m.member_nick)),''),
 nullif(lower(btrim(m.member_email)),''),tournament_security.reminder_phone(m.member_whatsapp)
 FROM public.players p JOIN public.team_members m ON m.team_id=p.id WHERE p.is_team;
REVOKE ALL ON tournament_security.wo_people FROM PUBLIC,anon,authenticated;

CREATE TABLE tournament_security.wo_fees (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
 cents integer NOT NULL CHECK(cents BETWEEN 1 AND 99999999),
 actor uuid NOT NULL, starts_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX wo_fee_lookup ON tournament_security.wo_fees(tournament_id,starts_at DESC);
ALTER TABLE tournament_security.wo_fees ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.wo_fees FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.wo_fee(tid uuid,at_time timestamptz) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce((SELECT cents FROM tournament_security.wo_fees WHERE tournament_id=tid AND starts_at<=at_time
 ORDER BY starts_at DESC,id DESC LIMIT 1),1000)
$$;
REVOKE ALL ON FUNCTION tournament_security.wo_fee(uuid,timestamptz) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.wo_set_fee(tid uuid,amount integer,expected integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM tournament_security.require_wo_admin(tid);
 PERFORM pg_advisory_xact_lock(hashtextextended(tid::text,8271));
 IF expected IS DISTINCT FROM tournament_security.wo_fee(tid,clock_timestamp()) THEN
  RAISE EXCEPTION 'O valor mudou. Confira o valor atualizado.'; END IF;
 INSERT INTO tournament_security.wo_fees(tournament_id,cents,actor) VALUES(tid,amount,auth.uid());
END $$;

CREATE FUNCTION public.wo_dashboard(tid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM tournament_security.require_wo_admin(tid);
 RETURN jsonb_build_object('fee',tournament_security.wo_fee(tid,clock_timestamp()),'rows',
  (SELECT coalesce(jsonb_agg(j || jsonb_build_object('cents',tournament_security.wo_fee(tid,(j->>'registered')::timestamptz)) ORDER BY n),'[]')
   FROM jsonb_array_elements(public.wo_control(tid,true)) WITH ORDINALITY AS x(j,n)));
END $$;
REVOKE ALL ON FUNCTION public.wo_set_fee(uuid,integer,integer),public.wo_dashboard(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wo_set_fee(uuid,integer,integer),public.wo_dashboard(uuid) TO authenticated;

CREATE FUNCTION public.wo_history(tid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM tournament_security.require_wo_admin(tid);
 RETURN (
 WITH prior AS MATERIALIZED (
  SELECT b.id,b.nome FROM public.tournaments a JOIN public.tournaments b ON a.organization_id=b.organization_id
  WHERE a.id=tid AND (b.data_inicio,b.created_at,b.id)<(a.data_inicio,a.created_at,a.id)
 ), cases AS MATERIALIZED (
  SELECT c.*,t.nome FROM prior t JOIN tournament_security.wo_cases c ON c.tournament_id=t.id
  WHERE c.status NOT IN ('paid','forgiven')
 ), roster AS MATERIALIZED (
  SELECT * FROM tournament_security.wo_people WHERE tournament_id=tid
 ), previous AS MATERIALIZED (
  SELECT * FROM tournament_security.wo_people WHERE id IN (SELECT player_id FROM cases)
 ), pairs AS MATERIALIZED (
  SELECT a.id pid,b.id source_id,
   string_agg(concat(coalesce(a.nick,'Sem nick'),' ↔ ',coalesce(b.nick,'Sem nick'),' (',
    concat_ws(', ',CASE WHEN a.nick=b.nick THEN 'nick' END,CASE WHEN a.email=b.email THEN 'e-mail' END,
      CASE WHEN a.phone=b.phone THEN 'WhatsApp' END),')'), ' · ' ORDER BY a.nick,b.nick,a.email,b.email,a.phone,b.phone) evidence,
   md5(string_agg(jsonb_build_array(a,b)::text,'|' ORDER BY a::text,b::text)) identity_key
  FROM roster a JOIN previous b ON a.nick=b.nick OR a.email=b.email OR a.phone=b.phone
  GROUP BY a.id,b.id
 ), items AS (
  SELECT x.pid,jsonb_agg(jsonb_build_object('source',x.source_id,'key',x.identity_key,'evidence',x.evidence,
    'verification',coalesce(v.action,'review'),'id',c.id,'tid',c.tournament_id,'tournament',c.nome,
    'player',c.player,'phase',c.fase,'group',c.grupo,'round',c.rodada,'cents',tournament_security.wo_fee(c.tournament_id,c.created_at),'revision',c.revision,'team',c.is_team,
    'status',c.status) ORDER BY c.nome,c.created_at,c.id) entries
  FROM pairs x JOIN cases c ON c.player_id=x.source_id
  LEFT JOIN LATERAL (SELECT action FROM tournament_security.wo_reviews r WHERE r.tournament_id=tid AND r.player_id=x.pid
    AND r.source_id=x.source_id AND r.identity_key=x.identity_key ORDER BY id DESC LIMIT 1) v ON true GROUP BY x.pid
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('pid',p.id,'name',p.nome_completo,'nick',p.nick_playroom,
   'cases',coalesce(i.entries,'[]'),'decision',coalesce(d.action,'undo'),'version',d.id::text,
   'by',pr.nome,'at',d.happened_at,'inactive',p.eliminado,'team',p.is_team) ORDER BY p.nome_completo,p.id),'[]')
 FROM public.players p LEFT JOIN items i ON i.pid=p.id
 LEFT JOIN LATERAL (SELECT * FROM tournament_security.wo_reviews r WHERE r.tournament_id=tid AND r.player_id=p.id
   AND r.source_id IS NULL ORDER BY id DESC LIMIT 1) d ON true
 LEFT JOIN public.profiles pr ON pr.user_id=d.actor
 WHERE p.tournament_id=tid AND (i.pid IS NOT NULL OR d.action IN ('allow','refuse'))
 );
END $$;

CREATE FUNCTION public.wo_history_decide(tid uuid,pid uuid,snapshot jsonb,operation text,rid uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE row_data jsonb; item jsonb; p public.players%ROWTYPE;
BEGIN
 PERFORM tournament_security.require_wo_admin(tid);
 PERFORM pg_advisory_xact_lock(hashtextextended(tid::text,8271));
 SELECT * INTO STRICT p FROM public.players WHERE id=pid AND tournament_id=tid FOR UPDATE;
 PERFORM 1 FROM public.match_results m WHERE m.id IN
  (SELECT (e->>'id')::uuid FROM jsonb_array_elements(snapshot->'cases') e)
  AND m.tournament_id IN (SELECT t.id FROM public.tournaments t JOIN public.tournaments a ON t.organization_id=a.organization_id WHERE a.id=tid)
  ORDER BY m.id FOR UPDATE;
 SELECT j INTO row_data FROM jsonb_array_elements(public.wo_history(tid)) j WHERE j->>'pid'=pid::text;
 IF row_data IS NULL OR row_data IS DISTINCT FROM snapshot THEN
  RAISE EXCEPTION 'A situação mudou. Confira a lista atualizada.'; END IF;
 IF rid IS NOT NULL THEN
  SELECT j INTO STRICT item FROM jsonb_array_elements(row_data->'cases') j WHERE j->>'id'=rid::text;
  IF operation IN ('confirm','dismiss','review') THEN
   INSERT INTO tournament_security.wo_reviews(tournament_id,player_id,source_id,identity_key,action,actor)
   VALUES(tid,pid,(item->>'source')::uuid,item->>'key',operation,auth.uid());
   RETURN;
  ELSIF operation IN ('paid','forgiven') AND item->>'verification'='confirm' THEN
   PERFORM public.wo_record((item->>'tid')::uuid,rid,item->>'revision',operation);
   RETURN;
  END IF;
 ELSIF operation='undo' AND row_data->>'decision' IN ('allow','refuse') THEN
  IF p.elimination_reason='ineligible' THEN
   PERFORM set_config('torneios.review_player',pid::text,true);
   UPDATE public.players SET eliminado=false,elimination_reason=NULL WHERE id=pid AND tournament_id=tid;
   PERFORM set_config('torneios.review_player','',true);
  END IF;
 ELSIF operation IN ('allow','refuse') AND row_data->>'decision'='undo' AND NOT p.eliminado
  AND EXISTS(SELECT FROM jsonb_array_elements(row_data->'cases') j WHERE j->>'verification'='confirm') THEN
  IF operation='refuse' THEN
   IF nullif(btrim(p.grupo),'') IS NOT NULL OR EXISTS(SELECT FROM public.matchups WHERE tournament_id=tid AND pid IN (player1_id,player2_id))
    OR EXISTS(SELECT FROM public.match_schedule WHERE tournament_id=tid AND pid IN (player1_id,player2_id))
    OR EXISTS(SELECT FROM public.match_results WHERE tournament_id=tid AND player_id=pid) THEN
    RAISE EXCEPTION 'Só é possível recusar antes de atribuir grupo, confronto, horário ou resultado.'; END IF;
   PERFORM set_config('torneios.review_player',pid::text,true);
   UPDATE public.players SET eliminado=true,elimination_reason='ineligible' WHERE id=pid AND tournament_id=tid;
   PERFORM set_config('torneios.review_player','',true);
  END IF;
 ELSE RAISE EXCEPTION 'Ação indisponível. Confira a identidade e a participação.'; END IF;
 INSERT INTO tournament_security.wo_reviews(tournament_id,player_id,action,actor) VALUES(tid,pid,operation,auth.uid());
END $$;
REVOKE ALL ON FUNCTION public.wo_history(uuid),public.wo_history_decide(uuid,uuid,jsonb,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wo_history(uuid),public.wo_history_decide(uuid,uuid,jsonb,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
