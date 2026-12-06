-- "On the way" text (owner request 2026-12-05). Run after 20261205010000_nav_badges.sql. Safe to run again; keeps all data.
-- The job's crew leader taps one button and the customer gets "your crew is on the way, about N minutes".
-- Same rules as the day-before text (texting permission, STOP honored, logged in customer_texts); sent by the
-- movers-customer-email function. This file only widens the log and gives the crew screen a status check.
BEGIN;

ALTER TABLE public.customer_texts DROP CONSTRAINT IF EXISTS customer_texts_kind_check;
ALTER TABLE public.customer_texts ADD CONSTRAINT customer_texts_kind_check CHECK (kind IN ('reminder','on_the_way'));
ALTER TABLE public.customer_texts ADD COLUMN IF NOT EXISTS eta_minutes integer CHECK (eta_minutes IS NULL OR eta_minutes BETWEEN 5 AND 240);

-- For the crew leader's screen (crew can't read customers' texting permission or the text log themselves):
-- whether this customer can be texted, and the last "on the way" text for the job. Job's crew leader or office only.
CREATE OR REPLACE FUNCTION public.on_the_way_status(target_company uuid, target_job uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; c record; t record; texting text;
BEGIN
 IF NOT (app_private.is_office(target_company) OR app_private.is_job_leader(target_company,target_job)) THEN RAISE EXCEPTION 'Only the crew leader or the office can text the customer'; END IF;
 SELECT status,move_date,customer_id INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 SELECT phone,sms_consent_at INTO c FROM public.customers WHERE company_id=target_company AND id=j.customer_id;
 texting:=CASE WHEN c.phone IS NULL OR c.phone !~ '^\+1[2-9][0-9]{9}$' THEN 'no_phone'
  WHEN c.sms_consent_at IS NULL THEN 'no_consent'
  WHEN EXISTS(SELECT 1 FROM public.sms_suppressions x WHERE x.company_id=target_company AND x.phone=c.phone AND x.blocked) THEN 'stopped'
  ELSE 'ok' END;
 SELECT created_at,eta_minutes,status INTO t FROM public.customer_texts
  WHERE company_id=target_company AND job_id=target_job AND kind='on_the_way' ORDER BY created_at DESC LIMIT 1;
 RETURN jsonb_build_object('texting',texting,'status',j.status,'today',j.move_date=app_private.company_today(target_company),
  'last',CASE WHEN t.created_at IS NULL THEN NULL ELSE jsonb_build_object('sent_at',t.created_at,'eta_minutes',t.eta_minutes,'status',t.status) END);
END;
$$;
REVOKE ALL ON FUNCTION public.on_the_way_status(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.on_the_way_status(uuid,uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
