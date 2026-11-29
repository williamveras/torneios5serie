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
INSERT INTO registration_links(tournament_id,token,expires_at) VALUES
 ('30000000-0000-0000-0000-000000000001','language-test-individual',now()+interval '1 day'),
 ('30000000-0000-0000-0000-000000000002','language-test-team',now()+interval '1 day');
UPDATE tournaments SET modalidade='duplas' WHERE id='30000000-0000-0000-0000-000000000002';
DO $$
DECLARE p uuid; team uuid; ctx jsonb; before_language text;
BEGIN
 p:=public.register_player_with_language('language-test-individual','Individual language','language-nick','language@safety.invalid','+5511','Noite',NULL,'it');
 PERFORM pg_temp.check_true((SELECT communication_language='it' FROM players WHERE id=p),'Individual choice lost');
 team:=public.register_team_with_language('language-test-team','Test language team','Member One','member1','one@safety.invalid',NULL,'Member Two','member2','two@safety.invalid',NULL,'Noite',NULL,true,false,'en','fr');
 PERFORM pg_temp.check_true((SELECT communication_language='en' FROM team_members WHERE team_id=team AND position=1),'First member language lost');
 PERFORM pg_temp.check_true((SELECT communication_language='fr' FROM team_members WHERE team_id=team AND position=2),'Second member language lost');
 ctx:=account_security.communication_context(' LANGUAGE@safety.invalid ');
 PERFORM pg_temp.check_true(ctx->>'language'='it' AND length(ctx->>'token')=64,'Address normalization/default failed');
 PERFORM pg_temp.check_true(public.get_communication_language(ctx->>'token')='it','Read failed');
 PERFORM pg_temp.check_true((SELECT language IS NULL FROM account_security.communication_preferences WHERE email='language@safety.invalid'),'Opening link changed preference');
 PERFORM public.set_communication_language(ctx->>'token','es');
 PERFORM pg_temp.check_true(public.get_communication_language(ctx->>'token')='es','Save failed');
 PERFORM pg_temp.check_true((SELECT communication_language='es' FROM players WHERE id=p),'Existing player not updated');
 -- Unverified registrations cannot overwrite an email owner's confirmed choice.
 PERFORM pg_temp.check_true(account_security.communication_context('language@safety.invalid','en')->>'language'='es','Unverified registration overrode owner preference');
 BEGIN
  PERFORM public.set_communication_language(repeat('x',64),'en');
  RAISE EXCEPTION 'Invalid link accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'invalid_preference_link' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.set_communication_language(ctx->>'token','xx');
  RAISE EXCEPTION 'Invalid language accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'invalid_language' THEN RAISE; END IF; END;
 -- No secret preference link can leak through the signup/profile response.
 PERFORM pg_temp.check_true(NOT EXISTS(SELECT 1 FROM auth.users WHERE raw_user_meta_data ? 'communication_token'),'Preference token exposed as user metadata');
 UPDATE auth.users SET recovery_token=repeat('b',64),recovery_sent_at=now() WHERE email='owner@safety.invalid';
 PERFORM pg_temp.check_true(public.get_communication_language('auth:'||repeat('b',64))='pt','Auth-email link failed');
 UPDATE auth.users SET recovery_token='' WHERE email='owner@safety.invalid';
 PERFORM public.set_communication_language('auth:'||repeat('b',64),'fr');
 PERFORM pg_temp.check_true((SELECT raw_user_meta_data->>'communication_language'='fr' FROM auth.users WHERE email='owner@safety.invalid'),'Auth language not updated or link expired on password reset');
 PERFORM pg_temp.check_true((SELECT email_confirmed_at IS NULL FROM auth.users WHERE email='owner@safety.invalid'),'Language change confirmed an account');
 UPDATE account_security.auth_language_links SET expires_at=now()-interval '1 day' WHERE token=repeat('b',64);
 BEGIN
  PERFORM public.set_communication_language('auth:'||repeat('b',64),'en');
  RAISE EXCEPTION 'Expired auth language link accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'invalid_preference_link' THEN RAISE; END IF; END;
END $$;
SELECT pg_temp.check_true(NOT has_table_privilege('anon','account_security.communication_preferences','SELECT'),'Private email addresses exposed');
SELECT pg_temp.check_true(NOT has_function_privilege('authenticated','account_security.communication_context(text,text)','EXECUTE'),'Recipient resolver publicly exposed');
SET LOCAL ROLE anon;
SELECT pg_temp.check_true(public.register_player_with_language('language-test-individual','Anon language','anon-language','anon-language@safety.invalid','+5511','Noite',NULL,'en') IS NOT NULL,'Anonymous registration failed');
RESET ROLE;
ROLLBACK;
SELECT 'Communication language checks passed';
