-- Employee stats: quality + attendance (owner request 2026-12-07). Run after 20261207030000_truck_alerts.sql.
-- Safe to run again; keeps all data.
--  * attendance_events: the office records a no-show, a called-off day or leaving early. No-show / called off on a job
--    also takes the person off that job's crew (so they aren't paid for it); the record stays.
--  * time_off_requests: crew ask for days off in the app; the office approves or declines. Crew can cancel a request
--    that is still waiting, or an approved one before it starts.
--  * employee_stats(): per person for a date range: completed jobs, on-time starts, complaints and damage notes on
--    their jobs, attendance, approved days off. Office sees everyone; crew see only themselves (my_stats).
--  * nav_badges gets 'time_off' (requests waiting for an answer).
BEGIN;

CREATE TABLE IF NOT EXISTS public.attendance_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 user_id uuid NOT NULL,
 day date NOT NULL,
 kind text NOT NULL CHECK (kind IN ('no_show','called_off','left_early')),
 job_id uuid,
 job_label text,
 note text NOT NULL DEFAULT '' CHECK (length(note)<=500),
 recorded_by uuid DEFAULT auth.uid(),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,user_id) REFERENCES public.company_members(company_id,user_id),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_once ON public.attendance_events(company_id,user_id,day,kind,coalesce(job_id,'00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS attendance_company_day ON public.attendance_events(company_id,day);
ALTER TABLE public.attendance_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.attendance_events FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.attendance_events TO authenticated;
GRANT ALL ON public.attendance_events TO service_role;
DROP POLICY IF EXISTS attendance_read ON public.attendance_events;
CREATE POLICY attendance_read ON public.attendance_events FOR SELECT TO authenticated
 USING (app_private.is_office(company_id) OR (user_id=(SELECT auth.uid()) AND app_private.is_member(company_id)));
DROP TRIGGER IF EXISTS audit_row ON public.attendance_events;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.attendance_events FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

CREATE TABLE IF NOT EXISTS public.time_off_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 user_id uuid NOT NULL,
 start_date date NOT NULL,
 end_date date NOT NULL,
 reason text NOT NULL DEFAULT '' CHECK (length(reason)<=300),
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(),
 decided_by uuid,
 decided_at timestamptz,
 decision_note text NOT NULL DEFAULT '' CHECK (length(decision_note)<=300),
 CHECK (end_date>=start_date AND end_date-start_date<=30),
 FOREIGN KEY (company_id,user_id) REFERENCES public.company_members(company_id,user_id)
);
CREATE INDEX IF NOT EXISTS time_off_company ON public.time_off_requests(company_id,status,start_date);
ALTER TABLE public.time_off_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.time_off_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.time_off_requests TO authenticated;
GRANT ALL ON public.time_off_requests TO service_role;
DROP POLICY IF EXISTS time_off_read ON public.time_off_requests;
CREATE POLICY time_off_read ON public.time_off_requests FOR SELECT TO authenticated
 USING (app_private.is_office(company_id) OR (user_id=(SELECT auth.uid()) AND app_private.is_member(company_id)));
DROP TRIGGER IF EXISTS audit_row ON public.time_off_requests;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.time_off_requests FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- ---- Attendance (office) --------------------------------------------------------------------------------------
-- With a job: the day is the job's move date and the person must be on that job's crew. No-show / called off takes
-- them off the crew (cancelled jobs excepted: nothing to take them off).
CREATE OR REPLACE FUNCTION public.record_attendance(target_company uuid, target_user uuid, kind text, day date DEFAULT NULL, target_job uuid DEFAULT NULL, note text DEFAULT '')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs; d date:=day; new_id uuid;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can record attendance.' USING ERRCODE='42501'; END IF;
 IF kind NOT IN ('no_show','called_off','left_early') THEN RAISE EXCEPTION 'Unknown attendance type.'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.company_members m WHERE m.company_id=target_company AND m.user_id=target_user AND m.role IN ('owner','crew_leader','mover')) THEN
  RAISE EXCEPTION 'That person is not on the crew list.'; END IF;
 IF target_job IS NOT NULL THEN
  SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job not found.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.job_assignments a WHERE a.company_id=target_company AND a.job_id=target_job AND a.user_id=target_user) THEN
   RAISE EXCEPTION 'That person is not on this job''s crew.'; END IF;
  d:=j.move_date;
 END IF;
 IF d IS NULL THEN RAISE EXCEPTION 'Choose the date.'; END IF;
 -- Calling off can be ahead of time; a no-show or leaving early can only have happened by today.
 IF kind<>'called_off' AND d>app_private.company_today(target_company) THEN RAISE EXCEPTION 'A no-show or leaving early can only be recorded for today or earlier.'; END IF;
 IF EXISTS(SELECT 1 FROM public.attendance_events e WHERE e.company_id=target_company AND e.user_id=target_user AND e.day=d AND e.kind=record_attendance.kind
   AND e.job_id IS NOT DISTINCT FROM target_job) THEN RAISE EXCEPTION 'This is already recorded.'; END IF;
 INSERT INTO public.attendance_events(company_id,user_id,day,kind,job_id,job_label,note)
 VALUES(target_company,target_user,d,kind,target_job,CASE WHEN target_job IS NOT NULL THEN j.customer_name END,left(btrim(coalesce(note,'')),500))
 RETURNING id INTO new_id;
 IF target_job IS NOT NULL AND kind IN ('no_show','called_off') AND j.status<>'cancelled' THEN
  DELETE FROM public.job_assignments WHERE company_id=target_company AND job_id=target_job AND user_id=target_user;
 END IF;
 RETURN new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_attendance(uuid,uuid,text,date,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_attendance(uuid,uuid,text,date,uuid,text) TO authenticated;

-- Removes a record entered by mistake. It does not put the person back on the job (the office does that on the job).
CREATE OR REPLACE FUNCTION public.delete_attendance(target_company uuid, target_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can change attendance.' USING ERRCODE='42501'; END IF;
 DELETE FROM public.attendance_events WHERE company_id=target_company AND id=target_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Record not found.'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_attendance(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_attendance(uuid,uuid) TO authenticated;

-- ---- Time off ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_time_off(target_company uuid, from_date date, to_date date, reason text DEFAULT '')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid:=(SELECT auth.uid()); today date; new_id uuid;
BEGIN
 IF me IS NULL OR NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 today:=app_private.company_today(target_company);
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date THEN RAISE EXCEPTION 'Choose the first and last day off.'; END IF;
 IF from_date<today THEN RAISE EXCEPTION 'Days off can only be requested from today on.'; END IF;
 IF from_date>today+365 THEN RAISE EXCEPTION 'Days off can be requested up to one year ahead.'; END IF;
 IF to_date-from_date>30 THEN RAISE EXCEPTION 'One request can cover up to 31 days. Send another request for more.'; END IF;
 IF EXISTS(SELECT 1 FROM public.time_off_requests r WHERE r.company_id=target_company AND r.user_id=me AND r.status IN ('pending','approved')
   AND r.start_date<=to_date AND r.end_date>=from_date) THEN RAISE EXCEPTION 'You already asked for some of these days off.'; END IF;
 INSERT INTO public.time_off_requests(company_id,user_id,start_date,end_date,reason) VALUES(target_company,me,from_date,to_date,left(btrim(coalesce(reason,'')),300))
 RETURNING id INTO new_id;
 RETURN new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.request_time_off(uuid,date,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.request_time_off(uuid,date,date,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_time_off(target_company uuid, target_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.time_off_requests;
BEGIN
 SELECT * INTO r FROM public.time_off_requests WHERE company_id=target_company AND id=target_id AND user_id=(SELECT auth.uid()) FOR UPDATE;
 IF NOT FOUND OR NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Request not found.'; END IF;
 IF r.status='approved' AND r.start_date<=app_private.company_today(target_company) THEN
  RAISE EXCEPTION 'This time off has already started. Call the office to change it.'; END IF;
 IF r.status NOT IN ('pending','approved') THEN RAISE EXCEPTION 'This request is already closed.'; END IF;
 UPDATE public.time_off_requests SET status='cancelled' WHERE id=target_id;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_time_off(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_time_off(uuid,uuid) TO authenticated;

-- Office: approve or decline a waiting request; an approved one can also be withdrawn (declined) later.
CREATE OR REPLACE FUNCTION public.decide_time_off(target_company uuid, target_id uuid, approve boolean, note text DEFAULT '')
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.time_off_requests;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can answer time-off requests.' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM public.time_off_requests WHERE company_id=target_company AND id=target_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Request not found.'; END IF;
 IF NOT (r.status='pending' OR (r.status='approved' AND NOT approve)) THEN RAISE EXCEPTION 'This request was already answered or cancelled.'; END IF;
 UPDATE public.time_off_requests SET status=CASE WHEN approve THEN 'approved' ELSE 'declined' END,decided_by=(SELECT auth.uid()),decided_at=now(),
  decision_note=left(btrim(coalesce(note,'')),300) WHERE id=target_id;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_time_off(uuid,uuid,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.decide_time_off(uuid,uuid,boolean,text) TO authenticated;

-- Office list: everything waiting, plus anything touching the date range. jobs_those_days = jobs the person is
-- already on (not cancelled) during the requested days, so the office sees conflicts before approving.
CREATE OR REPLACE FUNCTION public.office_time_off(target_company uuid, from_date date, to_date date)
RETURNS TABLE(id uuid, user_id uuid, display_name text, start_date date, end_date date, reason text, status text, created_at timestamptz,
 decided_at timestamptz, decision_note text, jobs_those_days integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT r.id,r.user_id,m.display_name,r.start_date,r.end_date,r.reason,r.status,r.created_at,r.decided_at,r.decision_note,
  (SELECT count(*)::integer FROM public.job_assignments a JOIN public.jobs j ON j.company_id=a.company_id AND j.id=a.job_id
   WHERE a.company_id=r.company_id AND a.user_id=r.user_id AND j.status<>'cancelled' AND j.move_date BETWEEN r.start_date AND r.end_date)
 FROM public.time_off_requests r JOIN public.company_members m ON m.company_id=r.company_id AND m.user_id=r.user_id
 WHERE r.company_id=target_company AND (r.status='pending' OR (r.start_date<=to_date AND r.end_date>=from_date))
 ORDER BY (r.status='pending') DESC,r.start_date,m.display_name;
END;
$$;
REVOKE ALL ON FUNCTION public.office_time_off(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.office_time_off(uuid,date,date) TO authenticated;

-- ---- Stats ------------------------------------------------------------------------------------------------------
-- On time = the crew started (Start job) no later than the end of the arrival window; with no window end, within
-- 30 minutes of the arrival time. Jobs without an arrival time or a start time aren't counted either way.
CREATE OR REPLACE FUNCTION app_private.employee_stats(c uuid, from_date date, to_date date, only_user uuid)
RETURNS TABLE(user_id uuid, display_name text, role text, active boolean, jobs_worked integer, leader_jobs integer, timed_jobs integer, on_time_jobs integer,
 complaint_jobs integer, damage_jobs integer, no_shows integer, called_off integer, left_early integer, days_off integer, pending_requests integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH tz AS (SELECT coalesce((SELECT timezone FROM public.companies WHERE id=c),'America/Chicago') AS z),
 worked AS (
  SELECT a.user_id,j.id,
   (j.arrival_time IS NOT NULL AND j.actual_start_at IS NOT NULL) AS timed,
   (j.arrival_time IS NOT NULL AND j.actual_start_at IS NOT NULL AND (j.actual_start_at AT TIME ZONE (SELECT z FROM tz))
     <= j.move_date+coalesce(j.arrival_window_end,j.arrival_time+interval '30 minutes')
        +CASE WHEN j.arrival_window_end IS NOT NULL AND j.arrival_window_end<j.arrival_time THEN interval '1 day' ELSE interval '0' END) AS on_time,
   EXISTS(SELECT 1 FROM public.job_complaints x WHERE x.company_id=c AND x.job_id=j.id) AS complaint,
   coalesce(btrim(j.special_notes),'')<>'' AS damage
  FROM public.job_assignments a JOIN public.jobs j ON j.company_id=a.company_id AND j.id=a.job_id
  WHERE a.company_id=c AND j.status='completed' AND j.move_date BETWEEN from_date AND to_date AND (only_user IS NULL OR a.user_id=only_user)),
 att AS (
  SELECT e.user_id,count(*) FILTER (WHERE e.kind='no_show') ns,count(*) FILTER (WHERE e.kind='called_off') co,count(*) FILTER (WHERE e.kind='left_early') le
  FROM public.attendance_events e WHERE e.company_id=c AND e.day BETWEEN from_date AND to_date AND (only_user IS NULL OR e.user_id=only_user) GROUP BY e.user_id),
 off AS (
  SELECT r.user_id,sum(least(r.end_date,to_date)-greatest(r.start_date,from_date)+1) FILTER (WHERE r.status='approved' AND r.start_date<=to_date AND r.end_date>=from_date) AS days,
   count(*) FILTER (WHERE r.status='pending') AS pending
  FROM public.time_off_requests r WHERE r.company_id=c AND (only_user IS NULL OR r.user_id=only_user) GROUP BY r.user_id)
 SELECT m.user_id,m.display_name,m.role,m.active,
  coalesce(w.n,0)::integer,coalesce(w.lead,0)::integer,coalesce(w.timed,0)::integer,coalesce(w.on_time,0)::integer,coalesce(w.complaint,0)::integer,coalesce(w.damage,0)::integer,
  coalesce(t.ns,0)::integer,coalesce(t.co,0)::integer,coalesce(t.le,0)::integer,coalesce(o.days,0)::integer,coalesce(o.pending,0)::integer
 FROM public.company_members m
 LEFT JOIN (SELECT x.user_id,count(*) n,count(*) FILTER (WHERE mm.role IN ('crew_leader','owner')) lead,count(*) FILTER (WHERE x.timed) timed,
   count(*) FILTER (WHERE x.on_time) on_time,count(*) FILTER (WHERE x.complaint) complaint,count(*) FILTER (WHERE x.damage) damage
  FROM worked x JOIN public.company_members mm ON mm.company_id=c AND mm.user_id=x.user_id GROUP BY x.user_id) w ON w.user_id=m.user_id
 LEFT JOIN att t ON t.user_id=m.user_id
 LEFT JOIN off o ON o.user_id=m.user_id
 WHERE m.company_id=c AND (only_user IS NULL OR m.user_id=only_user)
  AND (only_user IS NOT NULL OR (m.role IN ('crew_leader','mover') AND m.active)
   OR coalesce(w.n,0)+coalesce(t.ns,0)+coalesce(t.co,0)+coalesce(t.le,0)+coalesce(o.days,0)+coalesce(o.pending,0)>0)
 ORDER BY m.display_name;
$$;
REVOKE ALL ON FUNCTION app_private.employee_stats(uuid,date,date,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.employee_stats(target_company uuid, from_date date, to_date date)
RETURNS TABLE(user_id uuid, display_name text, role text, active boolean, jobs_worked integer, leader_jobs integer, timed_jobs integer, on_time_jobs integer,
 complaint_jobs integer, damage_jobs integer, no_shows integer, called_off integer, left_early integer, days_off integer, pending_requests integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>3700 THEN RAISE EXCEPTION 'Choose a valid date range.'; END IF;
 RETURN QUERY SELECT * FROM app_private.employee_stats(target_company,from_date,to_date,NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.employee_stats(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.employee_stats(uuid,date,date) TO authenticated;

CREATE OR REPLACE FUNCTION public.my_stats(target_company uuid, from_date date, to_date date)
RETURNS TABLE(user_id uuid, display_name text, role text, active boolean, jobs_worked integer, leader_jobs integer, timed_jobs integer, on_time_jobs integer,
 complaint_jobs integer, damage_jobs integer, no_shows integer, called_off integer, left_early integer, days_off integer, pending_requests integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid:=(SELECT auth.uid());
BEGIN
 IF me IS NULL OR NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>3700 THEN RAISE EXCEPTION 'Choose a valid date range.'; END IF;
 RETURN QUERY SELECT * FROM app_private.employee_stats(target_company,from_date,to_date,me);
END;
$$;
REVOKE ALL ON FUNCTION public.my_stats(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_stats(uuid,date,date) TO authenticated;

-- One person's completed jobs in a range with what counted (office: anyone; crew: themselves).
CREATE OR REPLACE FUNCTION public.employee_stat_jobs(target_company uuid, target_user uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, arrival_time time, arrival_window_end time, started_at timestamptz, on_time boolean, complaint boolean, damage_note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE z text;
BEGIN
 IF NOT (app_private.is_office(target_company) OR (target_user=(SELECT auth.uid()) AND app_private.is_member(target_company))) THEN
  RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 IF to_date-from_date>3700 THEN RAISE EXCEPTION 'Choose a valid date range.'; END IF;
 z:=coalesce((SELECT timezone FROM public.companies WHERE id=target_company),'America/Chicago');
 RETURN QUERY SELECT j.id,j.move_date,j.customer_name,j.arrival_time,j.arrival_window_end,j.actual_start_at,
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

-- ---- Menu badge: time-off requests waiting ---------------------------------------------------------------------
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
  'complaints',(SELECT count(*) FROM public.job_complaints c WHERE c.company_id=target_company AND c.status='open'),
  'messages',(SELECT count(*) FROM public.sms_test_messages s WHERE s.company_id=target_company AND s.direction='inbound' AND s.read_at IS NULL),
  'unassigned',(SELECT count(*) FROM app_private.unassigned_trucks(target_company)),
  'unassigned_urgent',(SELECT count(*) FROM app_private.unassigned_trucks(target_company) u WHERE u.urgent),
  'time_off',(SELECT count(*) FROM public.time_off_requests r WHERE r.company_id=target_company AND r.status='pending'));
END;
$$;
REVOKE ALL ON FUNCTION public.nav_badges(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nav_badges(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
