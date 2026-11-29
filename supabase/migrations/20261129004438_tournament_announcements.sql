CREATE TABLE tournament_security.announcements (
 id uuid PRIMARY KEY, tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
 subject text NOT NULL, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON tournament_security.announcements(tournament_id,created_at DESC);
CREATE TABLE tournament_security.announcement_mail (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), announcement_id uuid NOT NULL REFERENCES tournament_security.announcements(id) ON DELETE CASCADE,
 email text NOT NULL, language text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','failed')),
 attempts integer NOT NULL DEFAULT 0, next_attempt timestamptz NOT NULL DEFAULT now(),
 payload jsonb, first_attempt timestamptz, UNIQUE(announcement_id,email)
);
CREATE INDEX ON tournament_security.announcement_mail(next_attempt) WHERE status='pending';
ALTER TABLE tournament_security.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_security.announcement_mail ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_security.announcements,tournament_security.announcement_mail FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.tournament_announcements(tid uuid, request_id uuid DEFAULT NULL, mail_subject text DEFAULT NULL, mail_body text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE recipients jsonb; history jsonb;
BEGIN
 IF account_security.is_approved() IS NOT TRUE OR NOT EXISTS (
  SELECT 1 FROM public.tournaments t WHERE t.id=tid AND public.has_org_role(t.organization_id,auth.uid(),ARRAY['owner','admin']::public.org_role[])
 ) THEN RAISE EXCEPTION 'Apenas administradores da organização podem enviar informes.'; END IF;
 WITH addresses AS (
  SELECT p.email,p.communication_language,p.created_at FROM public.players p WHERE p.tournament_id=tid AND NOT coalesce(p.is_team,false)
  UNION ALL
  SELECT m.member_email,m.communication_language,m.created_at FROM public.team_members m JOIN public.players p ON p.id=m.team_id WHERE p.tournament_id=tid AND p.is_team
 ), unique_addresses AS (
  SELECT DISTINCT ON (lower(btrim(email))) lower(btrim(email)) email,communication_language
  FROM addresses WHERE length(btrim(email))<=254 AND btrim(email) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
  ORDER BY lower(btrim(email)),created_at DESC,communication_language
 )
 SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') INTO recipients FROM unique_addresses a;

 IF request_id IS NOT NULL THEN
  IF mail_subject IS NULL OR length(btrim(mail_subject)) NOT BETWEEN 1 AND 150 OR mail_subject ~ '[[:cntrl:]]'
   OR mail_body IS NULL OR length(btrim(mail_body)) NOT BETWEEN 1 AND 4000 THEN
   RAISE EXCEPTION 'Informe um assunto de até 150 caracteres e uma mensagem de até 4.000 caracteres.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(tid::text,6124));
  IF NOT EXISTS(SELECT 1 FROM tournament_security.announcements WHERE id=request_id AND tournament_id=tid) THEN
   IF jsonb_array_length(recipients)=0 THEN RAISE EXCEPTION 'Nenhum participante tem e-mail cadastrado para receber o informe.'; END IF;
   INSERT INTO tournament_security.announcements(id,tournament_id,subject,body) VALUES(request_id,tid,btrim(mail_subject),btrim(mail_body));
   INSERT INTO tournament_security.announcement_mail(announcement_id,email,language)
    SELECT request_id,r.email,r.communication_language FROM jsonb_to_recordset(recipients) r(email text,communication_language text);
  END IF;
 END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(item) ORDER BY created_at DESC),'[]') INTO history FROM (
  SELECT a.id,a.subject,a.created_at,count(*) FILTER(WHERE m.status='sent') sent,
   count(*) FILTER(WHERE m.status='pending') pending,count(*) FILTER(WHERE m.status='failed') failed
  FROM (SELECT * FROM tournament_security.announcements WHERE tournament_id=tid ORDER BY created_at DESC LIMIT 20) a
  JOIN tournament_security.announcement_mail m ON m.announcement_id=a.id GROUP BY a.id,a.subject,a.created_at
 ) item;
 RETURN jsonb_build_object('recipients',jsonb_array_length(recipients),'history',history);
END $$;
REVOKE ALL ON FUNCTION public.tournament_announcements(uuid,uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.tournament_announcements(uuid,uuid,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
