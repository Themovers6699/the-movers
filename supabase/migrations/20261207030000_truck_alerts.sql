-- Email alert to the office: booked job without a truck, less than 24 hours before arrival (owner request 2026-12-07).
-- Run after 20261207020000_truck_colors.sql. Safe to run again; keeps all data.
-- Has its own switch (Pricing > automatic emails); the 15-minute scheduler (movers-customer-email) sends it, once per job
-- and move date (a job moved to a new date can alert again).
BEGIN;

ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS auto_truck_alerts boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.truck_alerts (
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 move_date date NOT NULL,
 sent_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (job_id,move_date),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
ALTER TABLE public.truck_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.truck_alerts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.truck_alerts TO authenticated;
GRANT ALL ON public.truck_alerts TO service_role;
DROP POLICY IF EXISTS truck_alerts_read ON public.truck_alerts;
CREATE POLICY truck_alerts_read ON public.truck_alerts FOR SELECT TO authenticated USING (app_private.is_office(company_id));

-- Server only: urgent jobs without a truck not alerted yet, for companies with the switch on.
CREATE OR REPLACE FUNCTION public.due_truck_alerts(max_rows integer DEFAULT 50)
RETURNS TABLE(company_id uuid, job_id uuid, customer_name text, move_date date, arrival_time time, arrival_window_end time)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT j.company_id,j.id,j.customer_name,j.move_date,j.arrival_time,j.arrival_window_end
 FROM public.company_settings s
 CROSS JOIN LATERAL app_private.unassigned_trucks(s.company_id) u
 JOIN public.jobs j ON j.company_id=s.company_id AND j.id=u.job_id
 WHERE s.auto_truck_alerts AND u.urgent
  AND NOT EXISTS(SELECT 1 FROM public.truck_alerts a WHERE a.job_id=j.id AND a.move_date=j.move_date)
 ORDER BY j.move_date,j.arrival_time NULLS LAST LIMIT greatest(1,least(coalesce(max_rows,50),200));
$$;
REVOKE ALL ON FUNCTION public.due_truck_alerts(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.due_truck_alerts(integer) TO service_role;

-- The switches and the 15-minute scheduler: now also kept running while truck alerts are on.
CREATE OR REPLACE FUNCTION public.configure_email_schedule(target_company uuid, which text, enabled boolean, function_url text, site text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cmd text;
BEGIN
 IF which='review' THEN UPDATE public.company_settings SET auto_review_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove' THEN UPDATE public.company_settings SET auto_premove_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove_text' THEN UPDATE public.company_settings SET auto_premove_texts=enabled WHERE company_id=target_company;
 ELSIF which='truck_alert' THEN UPDATE public.company_settings SET auto_truck_alerts=enabled WHERE company_id=target_company;
 ELSE RAISE EXCEPTION 'Unknown automatic email'; END IF;
 IF to_regnamespace('cron') IS NULL OR to_regnamespace('net') IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN 'saved (no scheduler here)'; END IF;
 IF function_url !~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/movers-customer-email$' OR site !~ '^https://[a-z0-9.-]+/$' THEN RAISE EXCEPTION 'Invalid scheduler address'; END IF;
 IF EXISTS(SELECT 1 FROM public.company_settings WHERE auto_review_emails OR auto_premove_emails OR auto_premove_texts OR auto_truck_alerts) THEN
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
