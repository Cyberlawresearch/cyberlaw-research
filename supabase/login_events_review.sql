-- Review-only migration. Apply in a transaction before the Edge Function update.
-- No backfill: event times are server receipt times, never derived from prior activity.
BEGIN;
CREATE TABLE public.site_login_events (
  event_id uuid PRIMARY KEY,
  account_name text NOT NULL CHECK (account_name ~ '^researcher(0[1-9]|[1-3][0-9]|40)$'),
  received_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  source text NOT NULL CHECK (source IN ('browser_reported','verified_key'))
);
ALTER TABLE public.site_login_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_login_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.site_login_events TO service_role;
CREATE INDEX site_login_events_received_idx ON public.site_login_events(received_at DESC,event_id DESC);
CREATE INDEX site_login_events_account_date_idx ON public.site_login_events(account_name, received_at DESC,event_id DESC);

CREATE FUNCTION public.site_login_event_record(p_event_id uuid,p_account text,p_source text,p_key text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $function$
DECLARE v_account text;
BEGIN
 IF p_event_id IS NULL OR p_account IS NULL OR p_account !~ '^researcher(0[1-9]|[1-3][0-9]|40)$'
    OR p_source IS NULL OR p_source NOT IN ('browser_reported','verified_key') THEN
   RETURN pg_catalog.jsonb_build_object('ok',false,'error','invalid_request');
 END IF;
 IF p_source='verified_key' THEN
   IF p_key IS NULL OR p_key !~ '^[0-9a-f]{64}$' THEN RETURN pg_catalog.jsonb_build_object('ok',false,'error','unauthorized'); END IF;
   SELECT k.account_name INTO v_account FROM public.site_presence_keys k WHERE k.key_hash=extensions.digest(p_key,'sha256');
   IF v_account IS DISTINCT FROM p_account THEN RETURN pg_catalog.jsonb_build_object('ok',false,'error','unauthorized'); END IF;
 ELSE
   IF p_key IS DISTINCT FROM '' THEN RETURN pg_catalog.jsonb_build_object('ok',false,'error','invalid_request'); END IF;
 END IF;
 -- An unverified public reporter can claim an account; cap abuse without
 -- affecting normal human use. Duplicate IDs remain acknowledged before limits.
 IF p_source='browser_reported' THEN
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('site_login_event:'||p_account,0));
   IF EXISTS(SELECT 1 FROM public.site_login_events WHERE event_id=p_event_id) THEN
     RETURN pg_catalog.jsonb_build_object('ok',true);
   END IF;
   IF (SELECT count(*) FROM public.site_login_events WHERE account_name=p_account AND source='browser_reported'
       AND received_at>=pg_catalog.clock_timestamp()-interval '1 hour')>=120 THEN
     RETURN pg_catalog.jsonb_build_object('ok',false,'error','rate_limited');
   END IF;
 END IF;
 INSERT INTO public.site_login_events(event_id,account_name,source)
 VALUES(p_event_id,p_account,p_source) ON CONFLICT(event_id) DO NOTHING;
 -- Opaque idempotent acknowledgement: no existing row, time or other account returned.
 RETURN pg_catalog.jsonb_build_object('ok',true);
END;
$function$;

CREATE FUNCTION public.site_login_events_history(p_key text,p_days integer DEFAULT 7,p_account text DEFAULT '',p_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $function$
DECLARE v_account text; v_today date := (pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date;
 v_cutoff timestamptz; v_from timestamptz; v_total integer; v_page integer; v_rows jsonb;
BEGIN
 IF p_key IS NULL OR p_key !~ '^[0-9a-f]{64}$' THEN RETURN pg_catalog.jsonb_build_object('ok',false,'error','unauthorized'); END IF;
 SELECT k.account_name INTO v_account FROM public.site_presence_keys k WHERE k.key_hash=extensions.digest(p_key,'sha256');
 IF v_account IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok',false,'error','unauthorized'); END IF;
 IF v_account<>'researcher02' THEN RETURN pg_catalog.jsonb_build_object('ok',false,'error','forbidden'); END IF;
 IF p_days IS NULL OR p_days NOT IN (1,7,30,90) OR p_page IS NULL OR p_page<1 OR p_page>100000
 OR p_account IS NULL OR (p_account<>'' AND p_account !~ '^researcher(0[1-9]|[1-3][0-9]|40)$') THEN
  RETURN pg_catalog.jsonb_build_object('ok',false,'error','invalid_request');
 END IF;
 v_cutoff:=pg_catalog.clock_timestamp()-interval '90 days';
 v_from:=GREATEST(v_cutoff, ((v_today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai'));
 SELECT count(*) INTO v_total FROM public.site_login_events
 WHERE received_at>=v_from AND (p_account='' OR account_name=p_account);
 v_page:=LEAST(p_page,GREATEST(1,(v_total+49)/50));
 SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(q) ORDER BY q.received_at DESC,q.event_id DESC),'[]'::jsonb)
 INTO v_rows FROM (
 SELECT event_id,account_name AS account,received_at,source FROM public.site_login_events
 WHERE received_at>=v_from AND (p_account='' OR account_name=p_account)
 ORDER BY received_at DESC,event_id DESC OFFSET ((v_page-1)*50) LIMIT 50
 ) q;
 RETURN pg_catalog.jsonb_build_object('ok',true,'rows',v_rows,'total',v_total,'page',v_page,'page_size',50);
END;
$function$;
REVOKE ALL ON FUNCTION public.site_login_event_record(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_login_events_history(text,integer,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_login_event_record(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_login_events_history(text,integer,text,integer) TO service_role;

-- pg_cron 1.6.4 is already enabled in the project; runs as migration owner.
-- UTC 18:30 / Beijing 02:30. No existing presence job is changed.
SELECT cron.schedule('site-login-events-retain-90d','30 18 * * *',
 'DELETE FROM public.site_login_events WHERE received_at < clock_timestamp() - interval ''90 days''');
COMMIT;
