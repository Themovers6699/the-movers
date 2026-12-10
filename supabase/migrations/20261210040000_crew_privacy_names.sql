-- Crew privacy, part 2 (owner 2026-12-09: "I can still see the customer's name on the wages and the stats").
-- Run after 20261210030000_crew_privacy.sql. Safe to run again; keeps all data. The office still sees every name.
--  * my_wages: the crew member's own pay lines, without the customer's name.
--  * points_history: the points lines' job labels (customer names) are hidden from crew.
--  * Attendance: crew no longer read the attendance table directly (its job label is the customer's name); their
--    own list comes from my_attendance(), without the job label.
BEGIN;

CREATE OR REPLACE FUNCTION public.my_wages(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, crew_count integer, billed_minutes integer, travel_minutes integer, pay_type text,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, crew_deduction_cents bigint, flat_pay_cents bigint,
 pay_cents bigint, tip_cents bigint, no_pay_set boolean, pay_pending boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE office boolean:=app_private.is_office(target_company);
BEGIN
 IF NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Company access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>1200 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,CASE WHEN office THEN x.customer_name END,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.hourly_pay_cents,x.percent_pay_cents,x.service_pay_cents,x.crew_deduction_cents,x.flat_pay_cents,x.pay_cents,x.tip_cents,x.no_pay_set,x.pay_pending
 FROM app_private.pay_lines(target_company,from_date,to_date,(SELECT auth.uid())) x;
END;
$$;
REVOKE ALL ON FUNCTION public.my_wages(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_wages(uuid,date,date) TO authenticated;

CREATE OR REPLACE FUNCTION public.points_history(target_company uuid, target_user uuid, max_rows integer DEFAULT 100)
RETURNS TABLE(day date, kind text, points integer, label text, note text, entry_id uuid, auto_key text, fixed boolean, is_fix boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE office boolean:=app_private.is_office(target_company);
BEGIN
 IF NOT (office OR (target_user=(SELECT auth.uid()) AND app_private.is_member(target_company))) THEN
  RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT l.day,l.kind,l.points,CASE WHEN office THEN l.label END,l.note,l.entry_id,l.auto_key,
  l.auto_key IS NOT NULL AND EXISTS(SELECT 1 FROM public.point_awards p WHERE p.company_id=target_company AND p.user_id=target_user AND p.fixes_key=l.auto_key),
  l.entry_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.point_awards p WHERE p.id=l.entry_id AND p.fixes_key IS NOT NULL)
 FROM app_private.points_ledger(target_company,target_user) l
 LIMIT greatest(1,least(coalesce(max_rows,100),500));
END;
$$;
REVOKE ALL ON FUNCTION public.points_history(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.points_history(uuid,uuid,integer) TO authenticated;

-- Attendance: office reads the table; crew read their own list through my_attendance (no job label).
DROP POLICY IF EXISTS attendance_read ON public.attendance_events;
CREATE POLICY attendance_read ON public.attendance_events FOR SELECT TO authenticated USING (app_private.is_office(company_id));

CREATE OR REPLACE FUNCTION public.my_attendance(target_company uuid, from_date date, to_date date)
RETURNS TABLE(id uuid, day date, kind text, note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date-from_date>3700 THEN RAISE EXCEPTION 'Choose a valid date range.'; END IF;
 RETURN QUERY SELECT e.id,e.day,e.kind,e.note FROM public.attendance_events e
 WHERE e.company_id=target_company AND e.user_id=(SELECT auth.uid()) AND e.day BETWEEN from_date AND to_date
 ORDER BY e.day DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.my_attendance(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_attendance(uuid,date,date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
