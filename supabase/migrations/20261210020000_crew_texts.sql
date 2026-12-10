-- Job texts to crew members (owner request 2026-12-09; rules from SCOPE 7e, decided 2026-11-24 and 2026-12-09).
-- Run after 20261210010000_photos_inventory.sql. Safe to run again; keeps all data.
--  * Each crew member gets a text the day before their assigned job, from 10 AM, with their REPORT TIME
--    = start of the arrival window - 1 hour.
--  * Assigned less than 24 hours before the report time: texted right away (next 15-minute scheduler run).
--  * Only the person's FIRST job of a day is texted; a second job the same day gets no text of its own.
--  * After a text went out: a new date or arrival time sends an UPDATE text; being taken off the job (or the job
--    being cancelled) sends a "you are no longer on this job" text.
--  * Only crew who tapped "I agree" in their app (saved with the time), with a valid mobile number on their staff
--    profile, and never a number that replied STOP. Own On/Off switch; the same 15-minute scheduler sends them.
BEGIN;

-- 1. The crew member's own agreement to job texts.
ALTER TABLE public.staff_profiles ADD COLUMN IF NOT EXISTS sms_consent_at timestamptz;

-- The signed-in person's own texting status (any active member of the company).
CREATE OR REPLACE FUNCTION public.my_job_texts(target_company uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.staff_profiles%ROWTYPE;
BEGIN
 IF NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Not a member of this company'; END IF;
 SELECT * INTO p FROM public.staff_profiles WHERE company_id=target_company AND user_id=(SELECT auth.uid());
 RETURN jsonb_build_object('agreed_at',p.sms_consent_at,
  'has_phone',coalesce(p.phone ~ '^\+1[2-9][0-9]{9}$',false),
  'phone_end',CASE WHEN p.phone ~ '^\+1[2-9][0-9]{9}$' THEN right(p.phone,4) END,
  'stopped',EXISTS(SELECT 1 FROM public.sms_suppressions x WHERE x.company_id=target_company AND x.phone=p.phone AND x.blocked));
END;
$$;
REVOKE ALL ON FUNCTION public.my_job_texts(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_job_texts(uuid) TO authenticated;

-- "I agree" / "Stop job texts" from the crew member's own app. Only the person themself can agree.
CREATE OR REPLACE FUNCTION public.set_my_job_texts(target_company uuid, agree boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid:=(SELECT auth.uid());
BEGIN
 IF me IS NULL OR NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Not a member of this company'; END IF;
 INSERT INTO public.staff_profiles(company_id,user_id,sms_consent_at) VALUES(target_company,me,CASE WHEN agree THEN now() END)
 ON CONFLICT (company_id,user_id) DO UPDATE SET sms_consent_at=CASE WHEN agree THEN coalesce(public.staff_profiles.sms_consent_at,now()) END,updated_at=now();
 RETURN public.my_job_texts(target_company);
END;
$$;
REVOKE ALL ON FUNCTION public.set_my_job_texts(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_my_job_texts(uuid,boolean) TO authenticated;

-- 2. Log of texts sent to crew (office can read; only the server writes).
CREATE TABLE IF NOT EXISTS public.crew_texts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 job_id uuid NOT NULL,
 user_id uuid NOT NULL,
 to_phone text NOT NULL CHECK (to_phone ~ '^\+1[2-9][0-9]{9}$'),
 kind text NOT NULL CHECK (kind IN ('assignment','update','removed')),
 move_date date NOT NULL,
 arrival_time time,
 body text NOT NULL CHECK (length(body) BETWEEN 1 AND 1600),
 status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','accepted','queued','sending','sent','delivered','undelivered','failed')),
 provider_sid text UNIQUE,
 error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE INDEX IF NOT EXISTS crew_texts_job_user_idx ON public.crew_texts(company_id,job_id,user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS crew_texts_phone_idx ON public.crew_texts(company_id,to_phone);
ALTER TABLE public.crew_texts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crew_texts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.crew_texts TO authenticated;
GRANT ALL ON public.crew_texts TO service_role;
DROP POLICY IF EXISTS crew_texts_read ON public.crew_texts;
CREATE POLICY crew_texts_read ON public.crew_texts FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DROP TRIGGER IF EXISTS audit_row ON public.crew_texts;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.crew_texts FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- Twilio delivery updates (server only). Final states are never reversed by late or repeated callbacks.
CREATE OR REPLACE FUNCTION public.finish_crew_text(text_id uuid, message_sid text, new_status text, provider_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF new_status NOT IN ('accepted','queued','sending','sent','delivered','undelivered','failed') THEN RAISE EXCEPTION 'Invalid message status'; END IF;
 UPDATE public.crew_texts SET provider_sid=coalesce(provider_sid,message_sid),
  status=CASE WHEN status IN ('delivered','undelivered','failed') THEN status
              WHEN new_status IN ('accepted','queued') AND status NOT IN ('reserved','accepted','queued') THEN status
              WHEN new_status='sending' AND status='sent' THEN status ELSE new_status END,
  error=CASE WHEN status IN ('delivered','undelivered','failed') THEN error ELSE coalesce(left(provider_error,500),error) END,updated_at=now()
 WHERE id=text_id AND (provider_sid IS NULL OR provider_sid=message_sid OR message_sid IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.finish_crew_text(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_crew_text(uuid,text,text,text) TO service_role;

-- 3. STOP/START replies from crew numbers are recorded too (and their replies show in the office Messages inbox).
CREATE OR REPLACE FUNCTION public.record_sms_test_reply(target_company uuid,message_sid text,phone text,message_body text,opt_event text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE known boolean; -- never creates a customer or texting permission from a reply
BEGIN
 known:=EXISTS(SELECT 1 FROM public.sms_test_connections t WHERE t.company_id=target_company AND t.test_phone=record_sms_test_reply.phone)
  OR EXISTS(SELECT 1 FROM public.sms_test_messages m WHERE m.company_id=target_company AND m.to_phone=record_sms_test_reply.phone AND m.direction='outbound')
  OR EXISTS(SELECT 1 FROM public.customer_texts x WHERE x.company_id=target_company AND x.to_phone=record_sms_test_reply.phone)
  OR EXISTS(SELECT 1 FROM public.customers c WHERE c.company_id=target_company AND c.phone=record_sms_test_reply.phone)
  OR EXISTS(SELECT 1 FROM public.crew_texts y WHERE y.company_id=target_company AND y.to_phone=record_sms_test_reply.phone)
  OR EXISTS(SELECT 1 FROM public.staff_profiles s WHERE s.company_id=target_company AND s.phone=record_sms_test_reply.phone);
 IF NOT known THEN RETURN; END IF;
 -- Logged once; provider retries must not reverse a later STOP/START.
 INSERT INTO public.sms_test_messages(company_id,request_id,to_phone,body,direction,status,provider_sid)
 VALUES(target_company,gen_random_uuid(),phone,left(message_body,4000),'inbound','received',message_sid) ON CONFLICT(provider_sid) DO NOTHING;
 IF NOT FOUND THEN RETURN; END IF;
 IF opt_event IN ('STOP','START') THEN
  INSERT INTO public.sms_suppressions(company_id,phone,blocked) VALUES(target_company,phone,opt_event='STOP')
  ON CONFLICT ON CONSTRAINT sms_suppressions_pkey DO UPDATE SET blocked=excluded.blocked,updated_at=now();
 END IF;
END; $$;
REVOKE ALL ON FUNCTION public.record_sms_test_reply(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_sms_test_reply(uuid,text,text,text,text) TO service_role;

-- 4. The switch, and which crew texts are due now (server only).
ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS auto_crew_texts boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.due_crew_texts(max_rows integer DEFAULT 50)
RETURNS TABLE(company_id uuid, job_id uuid, user_id uuid, phone text, kind text, move_date date, arrival_time time, arrival_window_end time, customer_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH co AS (
  SELECT s.company_id,(now() AT TIME ZONE coalesce(c.timezone,'America/Chicago')) lnow,coalesce(c.timezone,'America/Chicago') tz
  FROM public.company_settings s JOIN public.companies c ON c.id=s.company_id WHERE s.auto_crew_texts),
 staff AS ( -- who may be texted: active, agreed, valid mobile, no STOP
  SELECT m.company_id,m.user_id,p.phone FROM public.company_members m
  JOIN public.staff_profiles p ON p.company_id=m.company_id AND p.user_id=m.user_id
  WHERE m.active AND p.sms_consent_at IS NOT NULL AND p.phone ~ '^\+1[2-9][0-9]{9}$'
   AND NOT EXISTS(SELECT 1 FROM public.sms_suppressions x WHERE x.company_id=m.company_id AND x.phone=p.phone AND x.blocked)),
 sent AS ( -- texts that went out (or may have: unknown network outcome counts as sent, so nobody is texted twice)
  SELECT t.* FROM public.crew_texts t JOIN co ON co.company_id=t.company_id WHERE t.status NOT IN ('failed','undelivered')),
 latest AS (SELECT DISTINCT ON (job_id,user_id) * FROM sent ORDER BY job_id,user_id,created_at DESC),
 cur AS ( -- current assignments on booked jobs from today on; only the person's first job of that day
  SELECT j.company_id,j.id job_id,a.user_id,st.phone,j.move_date,j.arrival_time,j.arrival_window_end,j.customer_name,co.lnow,co.tz,
   (j.move_date+coalesce(j.arrival_time,time '08:00'))-interval '1 hour' report_at
  FROM co JOIN public.jobs j ON j.company_id=co.company_id
  JOIN public.job_assignments a ON a.company_id=j.company_id AND a.job_id=j.id
  JOIN staff st ON st.company_id=j.company_id AND st.user_id=a.user_id
  WHERE j.status='booked' AND j.move_date>=co.lnow::date
   AND NOT EXISTS(SELECT 1 FROM public.job_assignments a2 JOIN public.jobs j2 ON j2.company_id=a2.company_id AND j2.id=a2.job_id
    WHERE a2.company_id=j.company_id AND a2.user_id=a.user_id AND j2.id<>j.id AND j2.move_date=j.move_date AND j2.status IN ('booked','in_progress')
     AND (coalesce(j2.arrival_time,time '23:59'),j2.id::text)<(coalesce(j.arrival_time,time '23:59'),j.id::text))),
 assign AS (
  SELECT c.*,l.kind last_kind,
   (l.id IS NOT NULL AND l.kind<>'removed' AND (l.move_date,l.arrival_time) IS DISTINCT FROM (c.move_date,c.arrival_time)) changed,
   (c.lnow>=(c.move_date-1)+time '10:00' OR c.report_at-c.lnow<interval '24 hours') in_window,
   EXISTS(SELECT 1 FROM sent t WHERE t.job_id=c.job_id AND t.user_id=c.user_id AND t.kind<>'removed'
     AND t.move_date=c.move_date AND t.arrival_time IS NOT DISTINCT FROM c.arrival_time
     AND (t.created_at AT TIME ZONE c.tz)::date>=c.move_date-1
     AND t.created_at>coalesce((SELECT max(r.created_at) FROM sent r WHERE r.job_id=c.job_id AND r.user_id=c.user_id AND r.kind='removed'),'-infinity')) reminded
  FROM cur c LEFT JOIN latest l ON l.job_id=c.job_id AND l.user_id=c.user_id),
 due AS (
  SELECT company_id,job_id,user_id,phone,CASE WHEN changed THEN 'update' ELSE 'assignment' END kind,move_date,arrival_time,arrival_window_end,customer_name
  FROM assign WHERE changed OR (in_window AND NOT reminded)
  UNION ALL
  -- Taken off the job, or the job was cancelled, after a text went out: one "no longer on this job" text.
  SELECT l.company_id,l.job_id,l.user_id,st.phone,'removed',l.move_date,l.arrival_time,NULL::time,j.customer_name
  FROM latest l JOIN co ON co.company_id=l.company_id
  JOIN public.jobs j ON j.company_id=l.company_id AND j.id=l.job_id
  JOIN staff st ON st.company_id=l.company_id AND st.user_id=l.user_id
  WHERE l.kind<>'removed' AND l.move_date>=co.lnow::date
   AND (j.status='cancelled' OR NOT EXISTS(SELECT 1 FROM public.job_assignments a WHERE a.company_id=l.company_id AND a.job_id=l.job_id AND a.user_id=l.user_id)))
 SELECT d.* FROM due d
 -- A number that keeps failing is tried at most 3 times in 36 hours per job.
 WHERE (SELECT count(*) FROM public.crew_texts f WHERE f.job_id=d.job_id AND f.user_id=d.user_id AND f.status IN ('failed','undelivered')
   AND f.created_at>now()-interval '36 hours')<3
 ORDER BY d.move_date,d.arrival_time NULLS LAST,d.job_id,d.user_id
 LIMIT greatest(1,least(coalesce(max_rows,50),200));
$$;
REVOKE ALL ON FUNCTION public.due_crew_texts(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.due_crew_texts(integer) TO service_role;

-- 5. The switches and the 15-minute scheduler: now also kept running while crew texts are on.
CREATE OR REPLACE FUNCTION public.configure_email_schedule(target_company uuid, which text, enabled boolean, function_url text, site text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cmd text;
BEGIN
 IF which='review' THEN UPDATE public.company_settings SET auto_review_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove' THEN UPDATE public.company_settings SET auto_premove_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove_text' THEN UPDATE public.company_settings SET auto_premove_texts=enabled WHERE company_id=target_company;
 ELSIF which='truck_alert' THEN UPDATE public.company_settings SET auto_truck_alerts=enabled WHERE company_id=target_company;
 ELSIF which='crew_text' THEN UPDATE public.company_settings SET auto_crew_texts=enabled WHERE company_id=target_company;
 ELSE RAISE EXCEPTION 'Unknown automatic email'; END IF;
 IF to_regnamespace('cron') IS NULL OR to_regnamespace('net') IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN 'saved (no scheduler here)'; END IF;
 IF function_url !~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/movers-customer-email$' OR site !~ '^https://[a-z0-9.-]+/$' THEN RAISE EXCEPTION 'Invalid scheduler address'; END IF;
 IF EXISTS(SELECT 1 FROM public.company_settings WHERE auto_review_emails OR auto_premove_emails OR auto_premove_texts OR auto_truck_alerts OR auto_crew_texts) THEN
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
