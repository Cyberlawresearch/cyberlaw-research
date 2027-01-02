-- Do not run by default. Prefer reverting the frontend and Edge first,
-- retaining collected rows under normal 90-day policy. For a failed deployment
-- before collection begins, this removes the newly created, empty feature.
BEGIN;
SELECT cron.unschedule('site-login-events-retain-90d');
DROP FUNCTION public.site_login_events_history(text,integer,text,integer);
DROP FUNCTION public.site_login_event_record(uuid,text,text,text);
DROP TABLE public.site_login_events;
COMMIT;
