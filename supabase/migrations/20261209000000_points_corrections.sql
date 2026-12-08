-- Office corrections for points and attendance (owner request 2026-12-08: "in case there is an error").
-- Run after 20261208010000_crew_points.sql. Safe to run again; keeps all data.
--  * fix_auto_points: cancels one automatic line (a show-up day, a no-show or a call-off) with an opposite
--    correction entry, keeping the record. Remove the correction to undo it.
--  * set_points_total: sets a person's points to a number; records the difference as a correction with a reason.
--  * update_attendance: change an attendance record's type and note (and the date when it isn't tied to a job).
BEGIN;

ALTER TABLE public.point_awards ADD COLUMN IF NOT EXISTS fixes_key text;
CREATE UNIQUE INDEX IF NOT EXISTS point_fix_once ON public.point_awards(company_id,user_id,fixes_key) WHERE fixes_key IS NOT NULL;
-- Setting a total can need a bigger correction than a normal adjustment (still limited).
ALTER TABLE public.point_awards DROP CONSTRAINT IF EXISTS point_awards_points_check;
ALTER TABLE public.point_awards ADD CONSTRAINT point_awards_points_check CHECK (points BETWEEN -10000 AND 10000 AND points<>0);

-- Same as before plus auto_key: identifies each automatic line so it can be corrected once.
DROP FUNCTION IF EXISTS app_private.points_ledger(uuid,uuid);
CREATE FUNCTION app_private.points_ledger(c uuid, only_user uuid)
RETURNS TABLE(user_id uuid, day date, kind text, points integer, label text, note text, entry_id uuid, recorded_at timestamptz, auto_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH s AS (SELECT points_start FROM public.companies WHERE id=c)
 SELECT x.* FROM (
  SELECT a.user_id,j.move_date,'show_up'::text,5,string_agg(j.customer_name,', ' ORDER BY j.customer_name),''::text,NULL::uuid,NULL::timestamptz,'show_up:'||j.move_date::text
  FROM public.job_assignments a JOIN public.jobs j ON j.company_id=a.company_id AND j.id=a.job_id
  WHERE a.company_id=c AND j.status='completed' AND j.move_date>=(SELECT points_start FROM s) AND (only_user IS NULL OR a.user_id=only_user)
  GROUP BY a.user_id,j.move_date
  UNION ALL
  SELECT e.user_id,e.day,e.kind,CASE e.kind WHEN 'no_show' THEN -50 ELSE -25 END,e.job_label,e.note,NULL::uuid,e.recorded_at,'att:'||e.id::text
  FROM public.attendance_events e
  WHERE e.company_id=c AND e.kind IN ('no_show','called_off') AND e.day>=(SELECT points_start FROM s) AND (only_user IS NULL OR e.user_id=only_user)
   AND NOT (e.kind='called_off' AND EXISTS(SELECT 1 FROM public.time_off_requests r WHERE r.company_id=c AND r.user_id=e.user_id AND r.status='approved'
    AND e.day BETWEEN r.start_date AND r.end_date))
  UNION ALL
  SELECT p.user_id,p.day,p.kind,p.points,p.job_label,p.note,p.id,p.recorded_at,NULL::text
  FROM public.point_awards p WHERE p.company_id=c AND (only_user IS NULL OR p.user_id=only_user)
 ) x ORDER BY 2 DESC,8 DESC NULLS LAST;
$$;
REVOKE ALL ON FUNCTION app_private.points_ledger(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- History now says which automatic lines were corrected (fixed) and which entries are corrections (fixes_key).
DROP FUNCTION IF EXISTS public.points_history(uuid,uuid,integer);
CREATE FUNCTION public.points_history(target_company uuid, target_user uuid, max_rows integer DEFAULT 100)
RETURNS TABLE(day date, kind text, points integer, label text, note text, entry_id uuid, auto_key text, fixed boolean, is_fix boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT (app_private.is_office(target_company) OR (target_user=(SELECT auth.uid()) AND app_private.is_member(target_company))) THEN
  RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT l.day,l.kind,l.points,l.label,l.note,l.entry_id,l.auto_key,
  l.auto_key IS NOT NULL AND EXISTS(SELECT 1 FROM public.point_awards p WHERE p.company_id=target_company AND p.user_id=target_user AND p.fixes_key=l.auto_key),
  l.entry_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.point_awards p WHERE p.id=l.entry_id AND p.fixes_key IS NOT NULL)
 FROM app_private.points_ledger(target_company,target_user) l
 LIMIT greatest(1,least(coalesce(max_rows,100),500));
END;
$$;
REVOKE ALL ON FUNCTION public.points_history(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.points_history(uuid,uuid,integer) TO authenticated;

-- Office: cancel one automatic line with an opposite correction (kept in the history; Remove it to undo).
CREATE OR REPLACE FUNCTION public.fix_auto_points(target_company uuid, target_user uuid, line_key text, note text DEFAULT '')
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE l record;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can correct points.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.company_members WHERE company_id=target_company AND user_id=target_user FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Person not found.'; END IF;
 SELECT * INTO l FROM app_private.points_ledger(target_company,target_user) x WHERE x.auto_key=line_key LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'That line is no longer in their points.'; END IF;
 IF EXISTS(SELECT 1 FROM public.point_awards p WHERE p.company_id=target_company AND p.user_id=target_user AND p.fixes_key=line_key) THEN
  RAISE EXCEPTION 'This line was already corrected.'; END IF;
 INSERT INTO public.point_awards(company_id,user_id,kind,points,day,job_label,note,fixes_key)
 VALUES(target_company,target_user,'adjust',-l.points,l.day,l.label,
  left(coalesce(nullif(btrim(coalesce(note,'')),''),'Correction: '||CASE l.kind WHEN 'show_up' THEN 'showed up' WHEN 'no_show' THEN 'no-show' ELSE 'called off' END),300),line_key);
 RETURN app_private.points_balance(target_company,target_user);
END;
$$;
REVOKE ALL ON FUNCTION public.fix_auto_points(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fix_auto_points(uuid,uuid,text,text) TO authenticated;

-- Office: set someone's points to a number (the difference is recorded as a correction with the reason).
CREATE OR REPLACE FUNCTION public.set_points_total(target_company uuid, target_user uuid, new_total integer, note text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE bal integer;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can correct points.' USING ERRCODE='42501'; END IF;
 IF new_total IS NULL OR new_total NOT BETWEEN -5000 AND 5000 THEN RAISE EXCEPTION 'Enter points between -5000 and 5000.'; END IF;
 IF btrim(coalesce(note,''))='' THEN RAISE EXCEPTION 'Add a note saying why.'; END IF;
 PERFORM 1 FROM public.company_members WHERE company_id=target_company AND user_id=target_user AND role IN ('owner','crew_leader','mover') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'That person is not on the crew list.'; END IF;
 bal:=app_private.points_balance(target_company,target_user);
 IF bal=new_total THEN RAISE EXCEPTION 'They already have % points.',bal; END IF;
 INSERT INTO public.point_awards(company_id,user_id,kind,points,day,note)
 VALUES(target_company,target_user,'adjust',new_total-bal,app_private.company_today(target_company),left('Set to '||new_total||': '||btrim(note),300));
 RETURN new_total;
END;
$$;
REVOKE ALL ON FUNCTION public.set_points_total(uuid,uuid,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_points_total(uuid,uuid,integer,text) TO authenticated;

-- Office: fix an attendance record (wrong type, note, or date when it isn't tied to a job). Changing the type does
-- not change the job's crew; points follow automatically.
CREATE OR REPLACE FUNCTION public.update_attendance(target_company uuid, target_id uuid, kind text, note text DEFAULT '', day date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e public.attendance_events; d date;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can change attendance.' USING ERRCODE='42501'; END IF;
 IF kind NOT IN ('no_show','called_off','left_early') THEN RAISE EXCEPTION 'Unknown attendance type.'; END IF;
 SELECT * INTO e FROM public.attendance_events x WHERE x.company_id=target_company AND x.id=target_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Record not found.'; END IF;
 d:=CASE WHEN e.job_id IS NULL THEN coalesce(day,e.day) ELSE e.day END;
 IF kind<>'called_off' AND d>app_private.company_today(target_company) THEN RAISE EXCEPTION 'A no-show or leaving early can only be recorded for today or earlier.'; END IF;
 IF EXISTS(SELECT 1 FROM public.attendance_events x WHERE x.company_id=target_company AND x.user_id=e.user_id AND x.day=d AND x.kind=update_attendance.kind
   AND x.job_id IS NOT DISTINCT FROM e.job_id AND x.id<>target_id) THEN RAISE EXCEPTION 'This is already recorded.'; END IF;
 UPDATE public.attendance_events x SET kind=update_attendance.kind,day=d,note=left(btrim(coalesce(update_attendance.note,'')),500) WHERE x.id=target_id;
END;
$$;
REVOKE ALL ON FUNCTION public.update_attendance(uuid,uuid,text,text,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_attendance(uuid,uuid,text,text,date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
