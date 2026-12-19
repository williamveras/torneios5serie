CREATE OR REPLACE FUNCTION public.claim_whatsapp_wo() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidate AS (
  SELECT n.id AS notice_id,c.phone,c.language,c.brand,c.tournament,c.pix,c.is_team,
   tournament_security.wo_fee(r.tournament_id,r.created_at) AS cents
  FROM tournament_security.whatsapp_wo_notices n
  JOIN public.match_results r ON r.id=n.result_id
  JOIN LATERAL tournament_security.wo_recipients(n.result_id) c
   ON c.player_id=n.player_id AND c.organization_id=n.organization_id AND md5(c.phone)=n.phone_hash
  WHERE EXISTS (SELECT FROM tournament_security.wo_cases w WHERE w.id=n.result_id AND w.status NOT IN ('paid','forgiven'))
   AND tournament_security.whatsapp_allowed(c.phone,n.created_at)
   AND n.status IN ('pending','failed') AND n.attempts<2 AND n.next_attempt<=now()
  ORDER BY n.created_at,n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED
 ), claimed AS (
  UPDATE tournament_security.whatsapp_wo_notices n SET status='sending',attempts=attempts+1
  FROM candidate q WHERE n.id=q.notice_id RETURNING q.*
 ) SELECT to_jsonb(x) FROM claimed x
$$;

NOTIFY pgrst,'reload schema';
