-- Day-before-the-move reminder email with the "Getting ready for your move" checklist (owner request 2026-12-02).
-- Run after 20261201020000_percent_minus_crew.sql. Safe to run again; keeps all data.
--  * company_settings.auto_premove_emails: when on, booked jobs get the reminder the day before the move, from 10 AM
--    (company time zone), once per move date. It is a service message about the booked move, so it also goes to
--    customers who opted out of marketing emails (thank-you/review emails).
--  * The same every-15-minutes scheduler as the thank-you emails runs while either switch is on.
BEGIN;

ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS auto_premove_emails boolean NOT NULL DEFAULT false;

ALTER TABLE public.customer_emails DROP CONSTRAINT IF EXISTS customer_emails_kind_check;
ALTER TABLE public.customer_emails ADD CONSTRAINT customer_emails_kind_check CHECK (kind IN ('estimate','confirmation','proposal','review','work_order','reminder'));

-- Booked jobs moving tomorrow (company time) whose reminder hasn't gone out yet. A job moved to a new date gets a new one.
CREATE OR REPLACE FUNCTION public.due_reminder_jobs(max_rows integer DEFAULT 20)
RETURNS TABLE(company_id uuid, job_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT j.company_id,j.id FROM public.jobs j
 JOIN public.company_settings s ON s.company_id=j.company_id AND s.auto_premove_emails
 JOIN public.companies co ON co.id=j.company_id
 JOIN public.customers c ON c.company_id=j.company_id AND c.id=j.customer_id
 WHERE j.status='booked'
  AND j.move_date=(now() AT TIME ZONE coalesce(co.timezone,'America/Chicago'))::date+1
  AND extract(hour FROM now() AT TIME ZONE coalesce(co.timezone,'America/Chicago')) BETWEEN 10 AND 19
  AND btrim(coalesce(c.email,''))<>''
  AND NOT EXISTS(SELECT 1 FROM public.customer_emails e WHERE e.company_id=j.company_id AND e.job_id=j.id AND e.kind='reminder' AND e.status='sent' AND e.created_at>now()-interval '36 hours')
  AND (SELECT count(*) FROM public.customer_emails e WHERE e.company_id=j.company_id AND e.job_id=j.id AND e.kind='reminder' AND e.status='failed' AND e.created_at>now()-interval '36 hours')<3
 ORDER BY j.arrival_time NULLS LAST, j.id LIMIT greatest(1,least(coalesce(max_rows,20),100));
$$;
REVOKE ALL ON FUNCTION public.due_reminder_jobs(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.due_reminder_jobs(integer) TO service_role;

-- One switch per automatic email ('review' or 'premove'); the scheduler runs while any switch is on.
DROP FUNCTION IF EXISTS public.configure_review_schedule(uuid,boolean,text,text);
CREATE OR REPLACE FUNCTION public.configure_email_schedule(target_company uuid, which text, enabled boolean, function_url text, site text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cmd text;
BEGIN
 IF which='review' THEN UPDATE public.company_settings SET auto_review_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove' THEN UPDATE public.company_settings SET auto_premove_emails=enabled WHERE company_id=target_company;
 ELSE RAISE EXCEPTION 'Unknown automatic email'; END IF;
 IF to_regnamespace('cron') IS NULL OR to_regnamespace('net') IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN 'saved (no scheduler here)'; END IF;
 IF function_url !~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/movers-customer-email$' OR site !~ '^https://[a-z0-9.-]+/$' THEN RAISE EXCEPTION 'Invalid scheduler address'; END IF;
 IF EXISTS(SELECT 1 FROM public.company_settings WHERE auto_review_emails OR auto_premove_emails) THEN
  EXECUTE 'SELECT 1 FROM vault.decrypted_secrets WHERE name=''movers_cron_secret''';
  IF NOT FOUND THEN EXECUTE 'SELECT vault.create_secret($1,''movers_cron_secret'',''Header the email scheduler sends to movers-customer-email'')' USING encode(extensions.gen_random_bytes(32),'hex'); END IF;
  cmd:=format($c$SELECT net.http_post(url:=%L,body:=%L::jsonb,headers:=jsonb_build_object('Content-Type','application/json','x-movers-cron',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='movers_cron_secret')),timeout_milliseconds:=60000)$c$,
   function_url,jsonb_build_object('mode','scheduled','site',site)::text);
  EXECUTE 'SELECT cron.schedule(''movers-review-emails'',''*/15 * * * *'',$1)' USING cmd;
  RETURN 'scheduled';
 ELSE
  EXECUTE 'SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname=''movers-review-emails''';
  RETURN 'unscheduled';
 END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.configure_email_schedule(uuid,text,boolean,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.configure_email_schedule(uuid,text,boolean,text,text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
