ALTER TABLE public.players ADD COLUMN communication_language text NOT NULL DEFAULT 'pt' CHECK(communication_language IN('pt','en','es','fr','it'));
ALTER TABLE public.team_members ADD COLUMN communication_language text NOT NULL DEFAULT 'pt' CHECK(communication_language IN('pt','en','es','fr','it'));
-- Not exposed through PostgREST. A preference link grants only language editing.
CREATE TABLE account_security.communication_preferences (
 email text PRIMARY KEY,
 language text CHECK(language IN('pt','en','es','fr','it')),
 token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE account_security.communication_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_security.communication_preferences FROM PUBLIC,anon,authenticated;
CREATE TABLE account_security.auth_language_links (
 token text PRIMARY KEY, email text NOT NULL, expires_at timestamptz NOT NULL
);
ALTER TABLE account_security.auth_language_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_security.auth_language_links FROM PUBLIC,anon,authenticated;

CREATE FUNCTION account_security.communication_context(address text,fallback text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE normalized text:=lower(btrim(address)); pref account_security.communication_preferences; chosen text;
BEGIN
 IF normalized IS NULL OR length(normalized)>320 OR position('@' IN normalized)<2 THEN RAISE EXCEPTION 'invalid_email'; END IF;
 INSERT INTO account_security.communication_preferences(email) VALUES(normalized) ON CONFLICT(email) DO NOTHING;
 SELECT * INTO STRICT pref FROM account_security.communication_preferences WHERE email=normalized;
 IF fallback IN('pt','en','es','fr','it') THEN chosen:=fallback;
 ELSE
  SELECT lang INTO chosen FROM (
   SELECT p.communication_language lang,p.created_at FROM public.players p WHERE lower(btrim(p.email))=normalized AND NOT coalesce(p.is_team,false)
   UNION ALL SELECT m.communication_language,m.created_at FROM public.team_members m WHERE lower(btrim(m.member_email))=normalized
  ) candidates ORDER BY created_at DESC LIMIT 1;
 END IF;
 RETURN jsonb_build_object('language',coalesce(pref.language,chosen,'pt'),'token',pref.token);
END $$;
REVOKE ALL ON FUNCTION account_security.communication_context(text,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION account_security.communication_address(link_token text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE address text; secret text;
BEGIN
 IF link_token LIKE 'auth:%' AND length(link_token) BETWEEN 37 AND 261 THEN
  secret:=substr(link_token,6);
  SELECT email INTO address FROM account_security.auth_language_links WHERE token=secret AND expires_at>now();
  IF address IS NULL THEN
   SELECT lower(btrim(CASE WHEN u.email_change_token_new=secret THEN u.email_change ELSE u.email END)) INTO address FROM auth.users u
  WHERE (u.confirmation_token=secret AND u.confirmation_sent_at>now()-interval '1 day')
   OR (u.recovery_token=secret AND u.recovery_sent_at>now()-interval '1 day')
   OR ((u.email_change_token_new=secret OR u.email_change_token_current=secret) AND u.email_change_sent_at>now()-interval '1 day')
   OR (u.reauthentication_token=secret AND u.reauthentication_sent_at>now()-interval '1 day') LIMIT 1;
  END IF;
 ELSIF length(link_token)=64 THEN
  SELECT email INTO address FROM account_security.communication_preferences WHERE token=link_token;
 END IF;
 IF address IS NULL OR position('@' IN address)<2 THEN RAISE EXCEPTION 'invalid_preference_link'; END IF;
 RETURN address;
END $$;
REVOKE ALL ON FUNCTION account_security.communication_address(text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.get_communication_language(preference_token text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE address text; result jsonb;
BEGIN
 address:=account_security.communication_address(preference_token);
 result:=account_security.communication_context(address);
 RETURN result->>'language';
END $$;
CREATE FUNCTION public.set_communication_language(preference_token text,preferred_language text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE address text;
BEGIN
 IF preferred_language IS NULL OR preferred_language NOT IN('pt','en','es','fr','it') THEN RAISE EXCEPTION 'invalid_language'; END IF;
 address:=account_security.communication_address(preference_token);
 PERFORM account_security.communication_context(address);
 UPDATE account_security.communication_preferences SET language=preferred_language,updated_at=now() WHERE email=address;
 UPDATE public.players SET communication_language=preferred_language WHERE lower(btrim(email))=address AND NOT coalesce(is_team,false) AND communication_language<>preferred_language;
 UPDATE public.team_members SET communication_language=preferred_language WHERE lower(btrim(member_email))=address AND communication_language<>preferred_language;
 UPDATE auth.users SET raw_user_meta_data=coalesce(raw_user_meta_data,'{}'::jsonb)||jsonb_build_object('communication_language',preferred_language)
 WHERE lower(btrim(email))=address;
END $$;
REVOKE ALL ON FUNCTION public.get_communication_language(text),public.set_communication_language(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_communication_language(text),public.set_communication_language(text,text) TO anon,authenticated;

-- Keep existing registration endpoints compatible. New wrappers only update rows
-- created in the same transaction, never a global preference for an unverified email.
CREATE FUNCTION public.register_player_with_language(_token text,_nome_completo text,_nick_playroom text,_email text,_whatsapp text,_preferencia_horarios text,_comentario text,_language text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE new_id uuid;
BEGIN
 IF _language IS NULL OR _language NOT IN('pt','en','es','fr','it') THEN RAISE EXCEPTION 'invalid_language'; END IF;
 new_id:=public.register_player_via_token(_token,_nome_completo,_nick_playroom,_email,_whatsapp,_preferencia_horarios,_comentario);
 UPDATE public.players SET communication_language=_language WHERE id=new_id;
 RETURN new_id;
END $$;
CREATE FUNCTION public.register_team_with_language(_token text,_team_name text,_p1_nome text,_p1_nick text,_p1_email text,_p1_whatsapp text,_p2_nome text,_p2_nick text,_p2_email text,_p2_whatsapp text,_preferencia_horarios text,_comentario text,_p1_is_captain boolean,_p2_is_captain boolean,_p1_language text,_p2_language text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE new_id uuid;
BEGIN
 IF _p1_language IS NULL OR _p2_language IS NULL OR _p1_language NOT IN('pt','en','es','fr','it') OR _p2_language NOT IN('pt','en','es','fr','it') THEN RAISE EXCEPTION 'invalid_language'; END IF;
 new_id:=public.register_team_via_token(_token,_team_name,_p1_nome,_p1_nick,_p1_email,_p1_whatsapp,_p2_nome,_p2_nick,_p2_email,_p2_whatsapp,_preferencia_horarios,_comentario,_p1_is_captain,_p2_is_captain);
 UPDATE public.team_members SET communication_language=CASE WHEN position=1 THEN _p1_language ELSE _p2_language END WHERE team_id=new_id;
 UPDATE public.players SET communication_language=CASE WHEN coalesce(_p2_is_captain,false) AND NOT coalesce(_p1_is_captain,false) THEN _p2_language ELSE _p1_language END WHERE id=new_id;
 RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.register_player_with_language(text,text,text,text,text,text,text,text),public.register_team_with_language(text,text,text,text,text,text,text,text,text,text,text,text,boolean,boolean,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_player_with_language(text,text,text,text,text,text,text,text),public.register_team_with_language(text,text,text,text,text,text,text,text,text,text,text,text,boolean,boolean,text,text) TO anon,authenticated;

-- Auth templates receive the same language. Preference links use the emailed
-- token hash, never a secret exposed in signup/user metadata responses.
-- Metadata is presentation-only; it never authorizes account/tournament access.
CREATE FUNCTION account_security.auth_communication_metadata() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx jsonb; link record;
BEGIN
 IF NEW.email IS NOT NULL AND position('@' IN NEW.email)>1 THEN
  ctx:=account_security.communication_context(NEW.email);
  NEW.raw_user_meta_data:=coalesce(NEW.raw_user_meta_data,'{}'::jsonb)||jsonb_build_object('communication_language',ctx->>'language');
  FOR link IN SELECT * FROM (VALUES
   (NEW.confirmation_token,NEW.email,NEW.confirmation_sent_at),
   (NEW.recovery_token,NEW.email,NEW.recovery_sent_at),
   (NEW.email_change_token_new,NEW.email_change,NEW.email_change_sent_at),
   (NEW.email_change_token_current,NEW.email,NEW.email_change_sent_at),
   (NEW.reauthentication_token,NEW.email,NEW.reauthentication_sent_at)
  ) links(token,address,sent) WHERE length(token)>=32 AND position('@' IN address)>1 AND sent>now()-interval '1 day' LOOP
   INSERT INTO account_security.auth_language_links(token,email,expires_at) VALUES(link.token,lower(btrim(link.address)),link.sent+interval '30 days') ON CONFLICT(token) DO NOTHING;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION account_security.auth_communication_metadata() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER auth_communication_metadata BEFORE INSERT OR UPDATE OF email,raw_user_meta_data,confirmation_token,recovery_token,email_change_token_new,email_change_token_current,reauthentication_token ON auth.users FOR EACH ROW EXECUTE FUNCTION account_security.auth_communication_metadata();
UPDATE auth.users SET raw_user_meta_data=coalesce(raw_user_meta_data,'{}'::jsonb) WHERE email IS NOT NULL AND position('@' IN email)>1;
NOTIFY pgrst,'reload schema';
