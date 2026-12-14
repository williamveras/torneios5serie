-- No config row disables notices. A configured organization without a Pix key refers players to moderators.
ALTER TABLE tournament_security.whatsapp_wo_config ALTER COLUMN pix DROP NOT NULL;

CREATE OR REPLACE FUNCTION tournament_security.wo_recipients(target uuid)
RETURNS TABLE(organization_id uuid,player_id uuid,phone text,language text,brand text,tournament text,pix uuid,is_team boolean)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT o.id,p.id,rc.phone,coalesce(pref.language,rc.language,'pt'),o.nome,t.nome,c.pix,p.is_team
 FROM public.match_results r
 JOIN public.tournaments t ON t.id=r.tournament_id
 JOIN public.organizations o ON o.id=t.organization_id
 JOIN tournament_security.whatsapp_wo_config c ON c.organization_id=o.id
  AND (c.pix IS NULL OR o.slug='torneios-quinta-serie')
 JOIN public.players p ON p.tournament_id=t.id AND p.id=r.player_id
 JOIN LATERAL (
   SELECT a.phone,p.email,p.communication_language AS language
   FROM tournament_security.whatsapp_player_consent a
   WHERE NOT coalesce(p.is_team,false) AND a.player_id=p.id AND a.phone=tournament_security.reminder_phone(p.whatsapp)
   UNION ALL
   SELECT a.phone,m.member_email,m.communication_language
   FROM public.team_members m JOIN tournament_security.whatsapp_member_consent a ON a.member_id=m.id
   WHERE p.is_team AND m.team_id=p.id AND a.phone=tournament_security.reminder_phone(m.member_whatsapp)
 ) rc ON true
 LEFT JOIN account_security.communication_preferences pref ON pref.email=lower(btrim(rc.email))
 WHERE r.id=target AND upper(btrim(r.penalidades)) IN ('W.O','W.O.','WO')
 AND NOT EXISTS (SELECT FROM public.phase_status s WHERE s.tournament_id=t.id AND s.fase=r.fase AND s.status='concluida')
$$;
