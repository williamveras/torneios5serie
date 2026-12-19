-- Records in match_results are the source of fines. Keep the audit trail private.
CREATE TABLE tournament_security.wo_actions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
 player_id uuid NOT NULL,
 result_id uuid,
 action text NOT NULL CHECK(action IN ('contact','paid','reset','note','eliminate','restore')),
 note text CHECK(length(note)<=2000),
 actor uuid NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX wo_actions_by_result ON tournament_security.wo_actions(tournament_id,player_id,result_id,id DESC);
ALTER TABLE tournament_security.wo_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.wo_actions FROM PUBLIC,anon,authenticated;

CREATE FUNCTION tournament_security.require_wo_admin(tid uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF account_security.is_approved() IS NOT TRUE OR NOT EXISTS(
  SELECT FROM public.tournaments t JOIN public.organization_members m ON m.organization_id=t.organization_id
  WHERE t.id=tid AND m.user_id=auth.uid() AND m.role IN ('owner','admin')
 ) THEN RAISE EXCEPTION 'Acesso restrito à administração desta organização.' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION tournament_security.require_wo_admin(uuid) FROM PUBLIC,anon,authenticated;

-- Include eliminations and reversals performed from the Participants tab too.
CREATE FUNCTION tournament_security.log_wo_elimination() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND (OLD.elimination_reason='wo') IS DISTINCT FROM (NEW.elimination_reason='wo')
    AND (OLD.elimination_reason='wo' OR NEW.elimination_reason='wo') THEN
  INSERT INTO tournament_security.wo_actions(tournament_id,player_id,actor,action)
  VALUES(NEW.tournament_id,NEW.id,auth.uid(),CASE WHEN NEW.elimination_reason='wo' THEN 'eliminate' ELSE 'restore' END);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION tournament_security.log_wo_elimination() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER log_wo_elimination AFTER UPDATE OF elimination_reason ON public.players
 FOR EACH ROW EXECUTE FUNCTION tournament_security.log_wo_elimination();

CREATE VIEW tournament_security.wo_cases AS
 SELECT r.id,r.tournament_id,r.player_id,r.grupo,r.fase,r.rodada,r.data_partida,r.created_at,
 p.eliminado,p.elimination_reason,p.is_team,p.whatsapp,
 CASE WHEN p.is_team THEN p.nome_completo ELSE coalesce(nullif(btrim(p.nick_playroom),''),p.nome_completo) END AS player,
 CASE WHEN latest.action='paid' THEN 'paid'
      WHEN p.eliminado AND (p.elimination_reason='wo' OR (p.elimination_reason IS NULL AND EXISTS(
       SELECT FROM public.match_results x WHERE x.tournament_id=r.tournament_id AND x.player_id=p.id
       AND x.penalidades='Eliminado por W.O'))) THEN 'eliminated'
      WHEN p.eliminado THEN 'inactive'
      WHEN latest.action='contact' THEN 'contact' ELSE 'pending' END AS status,
 coalesce(last_id.id,0)::text AS revision
 FROM public.match_results r JOIN public.players p ON p.id=r.player_id AND p.tournament_id=r.tournament_id
 LEFT JOIN LATERAL (
  SELECT a.action FROM tournament_security.wo_actions a WHERE a.tournament_id=r.tournament_id AND a.player_id=r.player_id
  AND a.result_id=r.id AND a.action IN ('paid','contact','reset') ORDER BY a.id DESC LIMIT 1
 ) latest ON true
 LEFT JOIN LATERAL (
  SELECT a.id FROM tournament_security.wo_actions a WHERE a.tournament_id=r.tournament_id AND a.player_id=r.player_id
  AND (a.result_id=r.id OR a.result_id IS NULL) ORDER BY a.id DESC LIMIT 1
 ) last_id ON true
 WHERE upper(btrim(r.penalidades)) IN ('W.O','W.O.','WO');
REVOKE ALL ON tournament_security.wo_cases FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.wo_control(tid uuid, details boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM tournament_security.require_wo_admin(tid);
 IF NOT details THEN
  RETURN (SELECT to_jsonb(count(*)) FROM tournament_security.wo_cases c WHERE c.tournament_id=tid AND c.status IN ('pending','contact'));
 END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',c.id,'player',c.player,'group',c.grupo,'phase',c.fase,'round',c.rodada,'status',c.status,'revision',c.revision,
   'date',coalesce(nullif(c.data_partida,''),to_char(s.data_partida,'DD/MM/YYYY')),'registered',c.created_at,
   'inactive',c.eliminado,'opponent',CASE WHEN op.is_team THEN op.nome_completo ELSE coalesce(nullif(op.nick_playroom,''),op.nome_completo) END,
   'contacts',CASE WHEN c.is_team THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('name',coalesce(nullif(m.member_nick,''),m.member_nome),
    'phone',tournament_security.reminder_phone(m.member_whatsapp)) ORDER BY m.position),'[]') FROM public.team_members m WHERE m.team_id=c.player_id)
    ELSE jsonb_build_array(jsonb_build_object('name',c.player,'phone',tournament_security.reminder_phone(c.whatsapp))) END,
   'history',(SELECT coalesce(jsonb_agg(jsonb_build_object('action',a.action,'at',a.happened_at,'note',a.note,
    'by',coalesce(pr.nome,'Administrador')) ORDER BY a.id DESC),'[]')
    FROM tournament_security.wo_actions a LEFT JOIN public.profiles pr ON pr.user_id=a.actor
    WHERE a.tournament_id=tid AND a.player_id=c.player_id AND (a.result_id=c.id OR a.result_id IS NULL))
 ) ORDER BY c.created_at DESC,c.id),'[]')
 FROM tournament_security.wo_cases c
 LEFT JOIN LATERAL (
   SELECT CASE WHEN count(*)=1 THEN (array_agg(x.player_id))[1] END AS opponent
   FROM public.match_results x WHERE x.tournament_id=tid AND x.player_id<>c.player_id AND x.fase=c.fase
   AND x.grupo=c.grupo AND x.rodada=c.rodada AND x.created_at=c.created_at
 ) pair ON true
 LEFT JOIN LATERAL (
   SELECT m.id,CASE WHEN m.player1_id=c.player_id THEN m.player2_id ELSE m.player1_id END AS rival
   FROM public.matchups m WHERE m.tournament_id=tid AND m.fase=c.fase AND c.player_id IN (m.player1_id,m.player2_id)
    AND ((c.fase='Fase de Grupos' AND m.grupo=c.grupo AND m.rodada=c.rodada) OR
         (c.fase<>'Fase de Grupos' AND (m.mesa_numero IS NULL OR m.mesa_numero=c.rodada)))
    AND (pair.opponent IS NULL OR pair.opponent IN(m.player1_id,m.player2_id))
   ORDER BY m.created_at DESC LIMIT 1
 ) mu ON true
 LEFT JOIN public.players op ON op.tournament_id=tid AND op.id=coalesce(pair.opponent,mu.rival)
 LEFT JOIN LATERAL (
   SELECT ms.data_partida FROM public.match_schedule ms WHERE ms.tournament_id=tid AND
    (ms.matchup_id=mu.id OR (ms.matchup_id IS NULL AND ms.grupo=c.grupo AND ms.rodada=c.rodada
    AND op.id IN(ms.player1_id,ms.player2_id) AND c.player_id IN(ms.player1_id,ms.player2_id)))
   ORDER BY ms.matchup_id NULLS LAST,ms.created_at DESC LIMIT 1
 ) s ON true
 WHERE c.tournament_id=tid);
END $$;

CREATE FUNCTION public.wo_record(tid uuid,rid uuid,revision_token text,operation text,memo text DEFAULT NULL) RETURNS void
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
  OR (operation='paid' AND item.status<>'paid')
  OR (operation='contact' AND item.status='pending')
  OR (operation='reset' AND item.status IN ('contact','paid')) THEN
  INSERT INTO tournament_security.wo_actions(tournament_id,result_id,player_id,action,note,actor)
  VALUES(tid,rid,item.player_id,operation,CASE WHEN operation='note' THEN btrim(memo) END,auth.uid());
 ELSE RAISE EXCEPTION 'Ação inválida para esta ocorrência.'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.wo_control(uuid,boolean),public.wo_record(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wo_control(uuid,boolean),public.wo_record(uuid,uuid,text,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
