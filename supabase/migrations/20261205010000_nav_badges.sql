-- Red number badges on the office menu (owner request 2026-12-05). Run after 20261205000000_referral_partners.sql.
-- Safe to run again; keeps all data.
--  * Partners: referrals waiting in the New referrals inbox. Complaints: open complaints.
--  * Estimates: estimates created since you last opened Estimates (not counting ones you created).
--  * Jobs: jobs booked since you last opened Jobs. "Last opened" is kept per person (user_seen).
BEGIN;

-- When a job was booked (set automatically; earlier bookings use their created time).
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS booked_at timestamptz;
CREATE OR REPLACE FUNCTION app_private.job_booked_stamp()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NEW.status='booked' AND (TG_OP='INSERT' OR OLD.status NOT IN ('booked','in_progress','completed')) THEN NEW.booked_at:=now(); END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.job_booked_stamp() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS job_booked_stamp ON public.jobs;
CREATE TRIGGER job_booked_stamp BEFORE INSERT OR UPDATE OF status ON public.jobs FOR EACH ROW EXECUTE FUNCTION app_private.job_booked_stamp();
UPDATE public.jobs SET booked_at=created_at WHERE booked_at IS NULL AND status IN ('booked','in_progress','completed');

CREATE TABLE IF NOT EXISTS public.user_seen (
 user_id uuid NOT NULL,
 company_id uuid NOT NULL REFERENCES public.companies(id),
 what text NOT NULL CHECK (what IN ('estimates','jobs')),
 seen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id,company_id,what)
);
ALTER TABLE public.user_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_seen FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.user_seen TO service_role;

-- "I opened this page": clears that badge for the signed-in person.
CREATE OR REPLACE FUNCTION public.mark_seen(target_company uuid, what text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RETURN; END IF;
 IF what NOT IN ('estimates','jobs') THEN RAISE EXCEPTION 'Unknown page'; END IF;
 INSERT INTO public.user_seen(user_id,company_id,what,seen_at) VALUES((SELECT auth.uid()),target_company,what,now())
 ON CONFLICT ON CONSTRAINT user_seen_pkey DO UPDATE SET seen_at=now();
END;
$$;
REVOKE ALL ON FUNCTION public.mark_seen(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mark_seen(uuid,text) TO authenticated;

-- All badge numbers in one call (office only; others get nothing). A first visit starts the counters at zero.
CREATE OR REPLACE FUNCTION public.nav_badges(target_company uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid:=(SELECT auth.uid()); est timestamptz; jb timestamptz;
BEGIN
 IF me IS NULL OR NOT app_private.is_office(target_company) THEN RETURN NULL; END IF;
 INSERT INTO public.user_seen(user_id,company_id,what) VALUES(me,target_company,'estimates'),(me,target_company,'jobs') ON CONFLICT DO NOTHING;
 SELECT max(seen_at) FILTER (WHERE what='estimates'),max(seen_at) FILTER (WHERE what='jobs') INTO est,jb FROM public.user_seen WHERE user_id=me AND company_id=target_company;
 RETURN jsonb_build_object(
  'estimates',(SELECT count(*) FROM public.jobs j WHERE j.company_id=target_company AND j.status='estimate' AND j.created_at>est
   AND NOT EXISTS(SELECT 1 FROM public.audit_log a WHERE a.table_name='jobs' AND a.row_id=j.id::text AND a.action='INSERT' AND a.actor=me)),
  'jobs',(SELECT count(*) FROM public.jobs j WHERE j.company_id=target_company AND j.status IN ('booked','in_progress') AND j.booked_at>jb),
  'referrals',(SELECT count(*) FROM public.partner_referrals r WHERE r.company_id=target_company AND r.job_id IS NULL AND r.closed_reason IS NULL),
  'complaints',(SELECT count(*) FROM public.job_complaints c WHERE c.company_id=target_company AND c.status='open'));
END;
$$;
REVOKE ALL ON FUNCTION public.nav_badges(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nav_badges(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
