CREATE FUNCTION tournament_security.reminder_phone(input text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
 WITH normalized AS (
  SELECT regexp_replace(btrim(input),'[^0-9+]','','g') AS phone
  WHERE btrim(input) ~ '^[+0-9() .-]+$'
 ), international AS (
  SELECT CASE WHEN phone LIKE '+%' THEN substr(phone,2)
   WHEN phone LIKE '00%' THEN substr(phone,3)
   WHEN length(phone) IN (10,11) THEN '55'||phone
   ELSE phone END AS phone FROM normalized
 ) SELECT phone FROM international WHERE phone ~ '^[1-9][0-9]{9,14}$'
$$;
REVOKE ALL ON FUNCTION tournament_security.reminder_phone(text) FROM PUBLIC,anon,authenticated;

-- Keep an opt-in tied to the phone number that was authorized, even if an administrator later edits the contact.
CREATE TABLE tournament_security.whatsapp_player_consent (
 player_id uuid PRIMARY KEY REFERENCES public.players(id) ON DELETE CASCADE,
 phone text NOT NULL
);
CREATE TABLE tournament_security.whatsapp_member_consent (
 member_id uuid PRIMARY KEY REFERENCES public.team_members(id) ON DELETE CASCADE,
 phone text NOT NULL
);
ALTER TABLE tournament_security.whatsapp_player_consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_security.whatsapp_member_consent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.whatsapp_player_consent,tournament_security.whatsapp_member_consent FROM PUBLIC,anon,authenticated;

-- The organizer confirmed the existing participants have authorized tournament communications.
INSERT INTO tournament_security.whatsapp_player_consent(player_id,phone)
 SELECT p.id,n.phone FROM public.players p CROSS JOIN LATERAL tournament_security.reminder_phone(p.whatsapp) AS n(phone)
 WHERE NOT coalesce(p.is_team,false) AND n.phone IS NOT NULL;
INSERT INTO tournament_security.whatsapp_member_consent(member_id,phone)
 SELECT m.id,n.phone FROM public.team_members m CROSS JOIN LATERAL tournament_security.reminder_phone(m.member_whatsapp) AS n(phone)
 WHERE n.phone IS NOT NULL;

CREATE FUNCTION public.register_player_with_whatsapp_consent(_token text,_nome_completo text,_nick_playroom text,_email text,_whatsapp text,_preferencia_horarios text,_comentario text,_language text,_whatsapp_consent boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE new_id uuid; phone text:=tournament_security.reminder_phone(_whatsapp);
BEGIN
 IF _whatsapp_consent IS TRUE AND phone IS NULL THEN RAISE EXCEPTION 'invalid_whatsapp_reminder_number'; END IF;
 new_id:=public.register_player_with_language(_token,_nome_completo,_nick_playroom,_email,_whatsapp,_preferencia_horarios,_comentario,_language);
 IF _whatsapp_consent IS TRUE THEN
  INSERT INTO tournament_security.whatsapp_player_consent(player_id,phone) VALUES(new_id,phone);
 END IF;
 RETURN new_id;
END $$;

CREATE FUNCTION public.register_team_with_whatsapp_consent(_token text,_team_name text,_p1_nome text,_p1_nick text,_p1_email text,_p1_whatsapp text,_p2_nome text,_p2_nick text,_p2_email text,_p2_whatsapp text,_preferencia_horarios text,_comentario text,_p1_is_captain boolean,_p2_is_captain boolean,_p1_language text,_p2_language text,_p1_whatsapp_consent boolean,_p2_whatsapp_consent boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE new_id uuid; phone1 text:=tournament_security.reminder_phone(_p1_whatsapp); phone2 text:=tournament_security.reminder_phone(_p2_whatsapp);
BEGIN
 IF (_p1_whatsapp_consent IS TRUE AND phone1 IS NULL) OR (_p2_whatsapp_consent IS TRUE AND phone2 IS NULL) THEN
  RAISE EXCEPTION 'invalid_whatsapp_reminder_number';
 END IF;
 new_id:=public.register_team_with_language(_token,_team_name,_p1_nome,_p1_nick,_p1_email,_p1_whatsapp,_p2_nome,_p2_nick,_p2_email,_p2_whatsapp,_preferencia_horarios,_comentario,_p1_is_captain,_p2_is_captain,_p1_language,_p2_language);
 INSERT INTO tournament_security.whatsapp_member_consent(member_id,phone)
 SELECT m.id,CASE m.position WHEN 1 THEN phone1 ELSE phone2 END FROM public.team_members m WHERE m.team_id=new_id
 AND ((m.position=1 AND _p1_whatsapp_consent IS TRUE) OR (m.position=2 AND _p2_whatsapp_consent IS TRUE));
 RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.register_player_with_whatsapp_consent(text,text,text,text,text,text,text,text,boolean),public.register_team_with_whatsapp_consent(text,text,text,text,text,text,text,text,text,text,text,text,boolean,boolean,text,text,boolean,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_player_with_whatsapp_consent(text,text,text,text,text,text,text,text,boolean),public.register_team_with_whatsapp_consent(text,text,text,text,text,text,text,text,text,text,text,text,boolean,boolean,text,text,boolean,boolean) TO anon,authenticated;

CREATE TABLE tournament_security.whatsapp_reminder_deliveries (
 schedule_id uuid NOT NULL REFERENCES public.match_schedule(id) ON DELETE CASCADE,
 phone_hash text NOT NULL,
 match_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'sending' CHECK(status IN ('sending','accepted','failed','uncertain')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(schedule_id,phone_hash,match_at)
);
ALTER TABLE tournament_security.whatsapp_reminder_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.whatsapp_reminder_deliveries FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.claim_whatsapp_match_reminder() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidates AS (
  SELECT s.id AS schedule_id,s.tournament_id,
   (s.data_partida+s.horario) AT TIME ZONE 'America/Sao_Paulo' AS match_at,
   to_char(s.data_partida,'DD/MM/YYYY')||' às '||left(s.horario::text,5) AS date_time,
   t.nome AS tournament,coalesce(o.email_from_name,o.nome,'Torneios Quinta Série') AS brand,
   o.public_base_url AS site,rc.phone,
   coalesce(nullif(opponent.nick_playroom,''),opponent.nome_completo) AS opponent
  FROM public.get_upcoming_matches_for_reminder(180,10) upcoming
  JOIN public.match_schedule s ON s.id=upcoming.id
  JOIN public.tournaments t ON t.id=s.tournament_id
  LEFT JOIN public.organizations o ON o.id=t.organization_id
  JOIN LATERAL (
   SELECT m.fase,m.grupo,m.rodada FROM public.matchups m
   WHERE m.tournament_id=s.tournament_id AND tournament_security.schedule_matches(s,m)
   GROUP BY m.fase,m.grupo,m.rodada HAVING bool_and(m.published)
  ) match_info ON true
  JOIN public.players participant ON participant.id IN(s.player1_id,s.player2_id)
  JOIN public.players opponent ON opponent.id=CASE WHEN participant.id=s.player1_id THEN s.player2_id ELSE s.player1_id END
  JOIN LATERAL (
   SELECT c.phone FROM tournament_security.whatsapp_player_consent c WHERE c.player_id=participant.id
    AND NOT coalesce(participant.is_team,false) AND c.phone=tournament_security.reminder_phone(participant.whatsapp)
   UNION SELECT c.phone FROM public.team_members member JOIN tournament_security.whatsapp_member_consent c ON c.member_id=member.id
    WHERE member.team_id=participant.id AND participant.is_team AND c.phone=tournament_security.reminder_phone(member.member_whatsapp)
  ) rc ON true
  WHERE NOT coalesce(participant.elimination_reason IN ('wo','withdrawal'),false)
   AND NOT coalesce(opponent.elimination_reason IN ('wo','withdrawal'),false)
   AND NOT EXISTS(SELECT 1 FROM public.match_results r WHERE r.tournament_id=s.tournament_id AND r.fase=match_info.fase
     AND r.player_id IN(s.player1_id,s.player2_id)
     AND (r.fase<>'Fase de Grupos' OR (r.grupo=match_info.grupo AND r.rodada IS NOT DISTINCT FROM match_info.rodada)))
 ), next_message AS (
  SELECT c.* FROM candidates c
  WHERE NOT EXISTS(SELECT 1 FROM tournament_security.whatsapp_reminder_deliveries d
    WHERE d.schedule_id=c.schedule_id AND d.phone_hash=md5(c.phone) AND d.match_at=c.match_at)
  ORDER BY c.match_at,c.schedule_id,c.phone,c.opponent LIMIT 1
 ), claimed AS (
  INSERT INTO tournament_security.whatsapp_reminder_deliveries(schedule_id,phone_hash,match_at)
  SELECT n.schedule_id,md5(n.phone),n.match_at FROM next_message n ON CONFLICT DO NOTHING RETURNING schedule_id
 ) SELECT to_jsonb(n) FROM next_message n JOIN claimed c ON c.schedule_id=n.schedule_id
$$;

CREATE FUNCTION public.finish_whatsapp_match_reminder(_schedule_id uuid,_phone text,_match_at timestamptz,_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE tournament_security.whatsapp_reminder_deliveries d SET status=_status
 WHERE d.schedule_id=_schedule_id AND d.phone_hash=md5(_phone) AND d.match_at=_match_at AND d.status='sending'
 AND _status IN ('accepted','failed','uncertain')
$$;
REVOKE ALL ON FUNCTION public.claim_whatsapp_match_reminder(),public.finish_whatsapp_match_reminder(uuid,text,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_match_reminder(),public.finish_whatsapp_match_reminder(uuid,text,timestamptz,text) TO service_role;
NOTIFY pgrst,'reload schema';
