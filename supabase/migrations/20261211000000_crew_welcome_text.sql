-- Crew texting confirmation (owner's Twilio campaign, 2026-12-10): a crew member who taps "I agree" gets ONE confirmation
-- text ("You're signed up..."), sent by the same 15-minute scheduler while crew texts are switched on, and always
-- before their first job text. Agreeing again after turning texts off sends a new confirmation.
-- Run after 20261210040000_crew_privacy_names.sql. Safe to run again; keeps all data.
BEGIN;

-- 1. The text log also holds confirmations, which belong to no job.
ALTER TABLE public.crew_texts ALTER COLUMN job_id DROP NOT NULL;
ALTER TABLE public.crew_texts ALTER COLUMN move_date DROP NOT NULL;
ALTER TABLE public.crew_texts DROP CONSTRAINT IF EXISTS crew_texts_kind_check;
ALTER TABLE public.crew_texts ADD CONSTRAINT crew_texts_kind_check CHECK (kind IN ('welcome','assignment','update','removed'));
ALTER TABLE public.crew_texts DROP CONSTRAINT IF EXISTS crew_texts_job_shape;
ALTER TABLE public.crew_texts ADD CONSTRAINT crew_texts_job_shape CHECK (
 (kind='welcome' AND job_id IS NULL AND move_date IS NULL) OR (kind<>'welcome' AND job_id IS NOT NULL AND move_date IS NOT NULL));

-- 2. Who is due a text now: confirmations first, then the job texts (rules unchanged from 20261210020000).
CREATE OR REPLACE FUNCTION public.due_crew_texts(max_rows integer DEFAULT 50)
RETURNS TABLE(company_id uuid, job_id uuid, user_id uuid, phone text, kind text, move_date date, arrival_time time, arrival_window_end time, customer_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH co AS (
  SELECT s.company_id,(now() AT TIME ZONE coalesce(c.timezone,'America/Chicago')) lnow,coalesce(c.timezone,'America/Chicago') tz
  FROM public.company_settings s JOIN public.companies c ON c.id=s.company_id WHERE s.auto_crew_texts),
 staff AS ( -- who may be texted: active, agreed, valid mobile, no STOP
  SELECT m.company_id,m.user_id,p.phone,p.sms_consent_at FROM public.company_members m
  JOIN public.staff_profiles p ON p.company_id=m.company_id AND p.user_id=m.user_id
  WHERE m.active AND p.sms_consent_at IS NOT NULL AND p.phone ~ '^\+1[2-9][0-9]{9}$'
   AND NOT EXISTS(SELECT 1 FROM public.sms_suppressions x WHERE x.company_id=m.company_id AND x.phone=p.phone AND x.blocked)),
 sent AS ( -- texts that went out (or may have: unknown network outcome counts as sent, so nobody is texted twice)
  SELECT t.* FROM public.crew_texts t JOIN co ON co.company_id=t.company_id WHERE t.status NOT IN ('failed','undelivered') AND t.kind<>'welcome'),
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
  -- Confirmation: agreed, and no confirmation sent (or possibly sent) since they last agreed.
  SELECT st.company_id,NULL::uuid job_id,st.user_id,st.phone,'welcome' kind,NULL::date move_date,NULL::time arrival_time,NULL::time arrival_window_end,NULL::text customer_name
  FROM staff st JOIN co ON co.company_id=st.company_id
  WHERE NOT EXISTS(SELECT 1 FROM public.crew_texts w WHERE w.company_id=st.company_id AND w.user_id=st.user_id AND w.kind='welcome'
   AND w.status NOT IN ('failed','undelivered') AND w.created_at>=st.sms_consent_at)
  UNION ALL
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
 -- A number that keeps failing is tried at most 3 times in 36 hours per job (or per confirmation).
 -- (Only confirmations have no job, so a NULL job_id matches confirmations only.)
 WHERE (SELECT count(*) FROM public.crew_texts f WHERE f.company_id=d.company_id AND f.job_id IS NOT DISTINCT FROM d.job_id AND f.user_id=d.user_id
   AND f.status IN ('failed','undelivered') AND f.created_at>now()-interval '36 hours')<3
 ORDER BY (d.kind='welcome') DESC,d.move_date,d.arrival_time NULLS LAST,d.job_id,d.user_id
 LIMIT greatest(1,least(coalesce(max_rows,50),200));
$$;
REVOKE ALL ON FUNCTION public.due_crew_texts(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.due_crew_texts(integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
