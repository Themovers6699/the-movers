-- Day-before-the-move TEXT via Twilio (owner request 2026-12-02). Run after 20261202000000_premove_reminder.sql.
-- Safe to run again; keeps all data. Owner decisions:
--  * Texts only go to customers who agreed: the office ticks "Customer agreed to texts" (saved with who and when), or
--    the customer ticks the optional box on the Written Proposal "I agree" page. Anyone who replied STOP is skipped
--    (Twilio also blocks them).
--  * Same scheduler as the reminder email (from 10 AM the day before, once per move date), own On/Off switch.
--  * The text is plain characters only and at most 2 segments (built in the movers-customer-email function).
BEGIN;

-- 1. Texting permission on the customer.
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS sms_consent_at timestamptz;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS sms_consent_source text;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS sms_consent_by uuid;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='customers_sms_consent_valid' AND conrelid='public.customers'::regclass) THEN
  ALTER TABLE public.customers ADD CONSTRAINT customers_sms_consent_valid CHECK (
   (sms_consent_at IS NULL AND sms_consent_source IS NULL) OR (sms_consent_at IS NOT NULL AND sms_consent_source IN ('office','proposal')));
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.set_customer_sms_consent(target_company uuid, target_customer uuid, consent boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 UPDATE public.customers SET
  sms_consent_at=CASE WHEN consent THEN coalesce(sms_consent_at,now()) END,
  sms_consent_source=CASE WHEN consent THEN coalesce(sms_consent_source,'office') END,
  sms_consent_by=CASE WHEN consent THEN coalesce(sms_consent_by,(SELECT auth.uid())) END
 WHERE company_id=target_company AND id=target_customer;
 IF NOT FOUND THEN RAISE EXCEPTION 'Customer not found'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.set_customer_sms_consent(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_customer_sms_consent(uuid,uuid,boolean) TO authenticated;

-- 2. The Written Proposal "I agree" page can also record permission (optional box, separate from the terms).
ALTER TABLE public.job_proposals ADD COLUMN IF NOT EXISTS agreed_sms boolean NOT NULL DEFAULT false;
GRANT SELECT (agreed_sms) ON public.job_proposals TO authenticated;
DROP FUNCTION IF EXISTS public.agree_to_proposal(text,text,text);
CREATE OR REPLACE FUNCTION public.agree_to_proposal(token text, signer_name text, user_agent text DEFAULT NULL, sms_opt_in boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.job_proposals%ROWTYPE; st text; ip text; cust uuid;
BEGIN
 IF token IS NULL OR token !~ '^[A-Za-z0-9_-]{32,100}$' THEN RAISE EXCEPTION 'This link is not valid. Please use the link in your latest email from The Movers.'; END IF;
 signer_name:=btrim(regexp_replace(coalesce(signer_name,''),'\s+',' ','g'));
 IF length(signer_name)<2 OR length(signer_name)>100 THEN RAISE EXCEPTION 'Please type your full name'; END IF;
 SELECT * INTO p FROM public.job_proposals WHERE token_hash=encode(sha256(convert_to(token,'UTF8')),'hex') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'This link is not valid. Please use the link in your latest email from The Movers.'; END IF;
 IF p.agreed_at IS NOT NULL THEN RETURN jsonb_build_object('agreed_at',p.agreed_at,'agreed_name',p.agreed_name); END IF;
 IF EXISTS(SELECT 1 FROM public.job_proposals o WHERE o.company_id=p.company_id AND o.job_id=p.job_id AND (o.sent_at,o.id)>(p.sent_at,p.id)) THEN
  RAISE EXCEPTION 'This proposal was replaced by a newer one. Please open the link in your latest email from The Movers.'; END IF;
 SELECT status,customer_id INTO st,cust FROM public.jobs WHERE company_id=p.company_id AND id=p.job_id;
 IF st IS DISTINCT FROM 'booked' THEN RAISE EXCEPTION 'This move can no longer be confirmed online. Please call The Movers at 469-200-6699.'; END IF;
 ip:=left(btrim(split_part(coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-forwarded-for',''),',',1)),100);
 UPDATE public.job_proposals SET agreed_at=now(),agreed_name=signer_name,agreed_ip=nullif(ip,''),agreed_user_agent=left(user_agent,300),agreed_sms=coalesce(sms_opt_in,false)
 WHERE id=p.id RETURNING * INTO p;
 IF coalesce(sms_opt_in,false) AND cust IS NOT NULL THEN
  UPDATE public.customers SET sms_consent_at=now(),sms_consent_source='proposal',sms_consent_by=NULL
  WHERE company_id=p.company_id AND id=cust AND sms_consent_at IS NULL;
 END IF;
 RETURN jsonb_build_object('agreed_at',p.agreed_at,'agreed_name',p.agreed_name);
END;
$$;
REVOKE ALL ON FUNCTION public.agree_to_proposal(text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agree_to_proposal(text,text,text,boolean) TO anon,authenticated;

-- 3. Log of texts sent to customers (office can read; only the server writes).
CREATE TABLE IF NOT EXISTS public.customer_texts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 job_id uuid NOT NULL,
 customer_id uuid,
 to_phone text NOT NULL CHECK (to_phone ~ '^\+1[2-9][0-9]{9}$'),
 kind text NOT NULL CHECK (kind IN ('reminder')),
 reason text,
 body text NOT NULL CHECK (length(body) BETWEEN 1 AND 1600),
 status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','accepted','queued','sending','sent','delivered','undelivered','failed')),
 provider_sid text UNIQUE,
 error text,
 sent_by uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE INDEX IF NOT EXISTS customer_texts_job_idx ON public.customer_texts(company_id,job_id,created_at DESC);
ALTER TABLE public.customer_texts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_texts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.customer_texts TO authenticated;
GRANT ALL ON public.customer_texts TO service_role;
DROP POLICY IF EXISTS customer_texts_read ON public.customer_texts;
CREATE POLICY customer_texts_read ON public.customer_texts FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DROP TRIGGER IF EXISTS audit_row ON public.customer_texts;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.customer_texts FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- Twilio delivery updates (server only). Final states are never reversed by late or repeated callbacks.
CREATE OR REPLACE FUNCTION public.finish_customer_text(text_id uuid, message_sid text, new_status text, provider_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF new_status NOT IN ('accepted','queued','sending','sent','delivered','undelivered','failed') THEN RAISE EXCEPTION 'Invalid message status'; END IF;
 UPDATE public.customer_texts SET provider_sid=coalesce(provider_sid,message_sid),
  status=CASE WHEN status IN ('delivered','undelivered','failed') THEN status
              WHEN new_status IN ('accepted','queued') AND status NOT IN ('reserved','accepted','queued') THEN status
              WHEN new_status='sending' AND status='sent' THEN status ELSE new_status END,
  error=CASE WHEN status IN ('delivered','undelivered','failed') THEN error ELSE coalesce(left(provider_error,500),error) END,updated_at=now()
 WHERE id=text_id AND (provider_sid IS NULL OR provider_sid=message_sid OR message_sid IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.finish_customer_text(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_customer_text(uuid,text,text,text) TO service_role;

-- 4. Customers who reply STOP/START: record it for any number we have texted (Twilio blocks STOPped numbers too).
CREATE OR REPLACE FUNCTION public.record_sms_test_reply(target_company uuid,message_sid text,phone text,message_body text,opt_event text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE test_number boolean; customer_number boolean; -- never creates a customer or texting permission from a reply
BEGIN
 test_number:=EXISTS(SELECT 1 FROM public.sms_test_connections WHERE company_id=target_company AND test_phone=phone)
  OR EXISTS(SELECT 1 FROM public.sms_test_messages WHERE company_id=target_company AND to_phone=phone AND direction='outbound');
 customer_number:=EXISTS(SELECT 1 FROM public.customer_texts WHERE company_id=target_company AND to_phone=phone);
 IF NOT test_number AND NOT customer_number THEN RETURN; END IF;
 -- Replies are logged once (customer replies show next to the test messages); provider retries must not reverse a later STOP/START.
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

-- 5. Due day-before texts and the switch.
ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS auto_premove_texts boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.due_reminder_texts(max_rows integer DEFAULT 20)
RETURNS TABLE(company_id uuid, job_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT j.company_id,j.id FROM public.jobs j
 JOIN public.company_settings s ON s.company_id=j.company_id AND s.auto_premove_texts
 JOIN public.companies co ON co.id=j.company_id
 JOIN public.customers c ON c.company_id=j.company_id AND c.id=j.customer_id
 WHERE j.status='booked'
  AND j.move_date=(now() AT TIME ZONE coalesce(co.timezone,'America/Chicago'))::date+1
  AND extract(hour FROM now() AT TIME ZONE coalesce(co.timezone,'America/Chicago')) BETWEEN 10 AND 19
  AND c.phone ~ '^\+1[2-9][0-9]{9}$' AND c.sms_consent_at IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM public.sms_suppressions x WHERE x.company_id=j.company_id AND x.phone=c.phone AND x.blocked)
  AND NOT EXISTS(SELECT 1 FROM public.customer_texts t WHERE t.company_id=j.company_id AND t.job_id=j.id AND t.kind='reminder'
   AND t.status NOT IN ('failed','undelivered') AND t.created_at>now()-interval '36 hours')
  AND (SELECT count(*) FROM public.customer_texts t WHERE t.company_id=j.company_id AND t.job_id=j.id AND t.kind='reminder'
   AND t.status IN ('failed','undelivered') AND t.created_at>now()-interval '36 hours')<3
 ORDER BY j.arrival_time NULLS LAST, j.id LIMIT greatest(1,least(coalesce(max_rows,20),100));
$$;
REVOKE ALL ON FUNCTION public.due_reminder_texts(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.due_reminder_texts(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.configure_email_schedule(target_company uuid, which text, enabled boolean, function_url text, site text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cmd text;
BEGIN
 IF which='review' THEN UPDATE public.company_settings SET auto_review_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove' THEN UPDATE public.company_settings SET auto_premove_emails=enabled WHERE company_id=target_company;
 ELSIF which='premove_text' THEN UPDATE public.company_settings SET auto_premove_texts=enabled WHERE company_id=target_company;
 ELSE RAISE EXCEPTION 'Unknown automatic email'; END IF;
 IF to_regnamespace('cron') IS NULL OR to_regnamespace('net') IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN 'saved (no scheduler here)'; END IF;
 IF function_url !~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/movers-customer-email$' OR site !~ '^https://[a-z0-9.-]+/$' THEN RAISE EXCEPTION 'Invalid scheduler address'; END IF;
 IF EXISTS(SELECT 1 FROM public.company_settings WHERE auto_review_emails OR auto_premove_emails OR auto_premove_texts) THEN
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
