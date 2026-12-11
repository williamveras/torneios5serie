CREATE TABLE account_security.whatsapp_pairing_managers (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE account_security.whatsapp_pairing_managers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_security.whatsapp_pairing_managers FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION account_security.access_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 current_user_id uuid:=auth.uid();
 account_status text;
 central_admin boolean;
BEGIN
 IF current_user_id IS NULL THEN RAISE EXCEPTION 'Autenticação necessária' USING ERRCODE='42501'; END IF;
 SELECT status INTO account_status FROM account_security.requests WHERE user_id=current_user_id;
 account_status:=coalesce(account_status,'pending');
 central_admin:=account_security.is_admin();
 RETURN jsonb_build_object(
  'status',account_status,
  'is_admin',central_admin,
  'can_manage_whatsapp',central_admin OR (account_status='approved' AND EXISTS(
   SELECT 1 FROM account_security.whatsapp_pairing_managers WHERE user_id=current_user_id
  ))
 );
END $$;
