-- Crew privacy after the move (owner request 2026-12-09): "for security and privacy reasons, crew members and crew
-- leaders should not have access to the customer's information after the move is completed."
-- Run after 20261210010000_photos_inventory.sql. Safe to run again; keeps all data. The office is unaffected.
--  * A completed job disappears for its crew 1 hour after it was finished (jobs.actual_end_at); a job marked completed
--    without a finish time disappears at once. Cancelled jobs disappear once their move date has passed.
--  * This is the one rule behind everything the crew can open for a job: the jobs list and job screen, addresses,
--    notes, photos, add-ons, time entries and payments. Crew leaders' extra access (signed contract pages, signed PDF
--    files, card payments, and crew-leader actions) now follows the same rule.
--  * The crew's own "My stats" job list no longer shows customer names (the office still sees them).
BEGIN;

CREATE OR REPLACE FUNCTION app_private.can_view_job(c uuid,j uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT app_private.is_office(c) OR (
  app_private.is_member(c)
  AND EXISTS(SELECT 1 FROM public.job_assignments a WHERE a.company_id=c AND a.job_id=j AND a.user_id=(SELECT auth.uid()))
  AND EXISTS(SELECT 1 FROM public.jobs x WHERE x.company_id=c AND x.id=j AND (
     x.status='in_progress'
     OR (x.status='completed' AND x.actual_end_at>now()-interval '1 hour')
     OR (x.status='cancelled' AND x.move_date>=app_private.company_today(c))
     OR (x.status NOT IN ('in_progress','completed','cancelled')
         AND x.move_date <= app_private.company_today(c) + coalesce((SELECT s.crew_visibility_days FROM public.company_settings s WHERE s.company_id=c),3))))
 );
$$;
-- (Execute rights unchanged: the read rules on jobs, stops, notes and photos call it as the signed-in user.)

-- Crew-leader powers end with the crew's access to the job.
CREATE OR REPLACE FUNCTION app_private.can_run_job(c uuid, j uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT app_private.is_office(c) OR (app_private.is_job_leader(c,j) AND app_private.can_view_job(c,j));
$$;
REVOKE ALL ON FUNCTION app_private.can_run_job(uuid,uuid) FROM PUBLIC,anon;
-- The read rules below call it as the signed-in user (it only answers yes/no about that user).
GRANT EXECUTE ON FUNCTION app_private.can_run_job(uuid,uuid) TO authenticated;

DROP POLICY IF EXISTS job_signatures_read ON public.job_signatures;
CREATE POLICY job_signatures_read ON public.job_signatures FOR SELECT TO authenticated USING (app_private.can_run_job(company_id,job_id));
DROP POLICY IF EXISTS job_documents_read ON public.job_documents;
CREATE POLICY job_documents_read ON public.job_documents FOR SELECT TO authenticated USING (app_private.can_run_job(company_id,job_id));
DROP POLICY IF EXISTS square_pos_charges_read ON public.square_pos_charges;
CREATE POLICY square_pos_charges_read ON public.square_pos_charges FOR SELECT TO authenticated USING (app_private.can_run_job(company_id,job_id));
DROP POLICY IF EXISTS job_documents_files_read ON storage.objects;
CREATE POLICY job_documents_files_read ON storage.objects FOR SELECT TO authenticated USING(bucket_id='job-documents' AND app_private.storage_allowed(name,false)
 AND app_private.can_run_job(((storage.foldername(name))[1])::uuid,((storage.foldername(name))[2])::uuid));
DROP POLICY IF EXISTS job_documents_files_upload ON storage.objects;
CREATE POLICY job_documents_files_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK(bucket_id='job-documents' AND app_private.storage_allowed(name,true)
 AND app_private.can_run_job(((storage.foldername(name))[1])::uuid,((storage.foldername(name))[2])::uuid));

-- "My stats": the crew member's own finished jobs, without the customer's name (the office still sees it).
CREATE OR REPLACE FUNCTION public.employee_stat_jobs(target_company uuid, target_user uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, arrival_time time, arrival_window_end time, started_at timestamptz, on_time boolean, complaint boolean, damage_note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE z text; office boolean:=app_private.is_office(target_company);
BEGIN
 IF NOT (office OR (target_user=(SELECT auth.uid()) AND app_private.is_member(target_company))) THEN
  RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 IF to_date-from_date>3700 THEN RAISE EXCEPTION 'Choose a valid date range.'; END IF;
 z:=coalesce((SELECT timezone FROM public.companies WHERE id=target_company),'America/Chicago');
 RETURN QUERY SELECT j.id,j.move_date,CASE WHEN office THEN j.customer_name END,j.arrival_time,j.arrival_window_end,j.actual_start_at,
  CASE WHEN j.arrival_time IS NULL OR j.actual_start_at IS NULL THEN NULL ELSE (j.actual_start_at AT TIME ZONE z)
   <= j.move_date+coalesce(j.arrival_window_end,j.arrival_time+interval '30 minutes')
      +CASE WHEN j.arrival_window_end IS NOT NULL AND j.arrival_window_end<j.arrival_time THEN interval '1 day' ELSE interval '0' END END,
  EXISTS(SELECT 1 FROM public.job_complaints x WHERE x.company_id=target_company AND x.job_id=j.id),
  nullif(btrim(coalesce(j.special_notes,'')),'')
 FROM public.job_assignments a JOIN public.jobs j ON j.company_id=a.company_id AND j.id=a.job_id
 WHERE a.company_id=target_company AND a.user_id=target_user AND j.status='completed' AND j.move_date BETWEEN from_date AND to_date
 ORDER BY j.move_date DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.employee_stat_jobs(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.employee_stat_jobs(uuid,uuid,date,date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
