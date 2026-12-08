-- Crew points (owner request 2026-12-08). Run after 20261208000000_employee_stats.sql. Safe to run again; keeps all data.
--  Automatic (worked out from what's already recorded, so fixing a record fixes the points):
--   +5  each day the person worked a completed job
--   -50 each no-show (attendance)
--   -25 each call-off, unless the day was approved time off
--  Added by the office (point_awards):
--   +3   uniform worn (once per person per day; crew can take a "Uniform" photo on the job as proof)
--   +25  positive review (once per person per job when a job is chosen)
--   +250 no damage for a whole month (once per person per month)
--   any  adjustment with a note (-500..500)
--  At 500 points a $25 bonus is due: the office sees it (menu badge) and presses "Mark bonus paid", which records
--  -500 (bonus_paid), so the person starts again from what's left over.
--  Only days from companies.points_start count automatically (the day this was installed), so old jobs don't count.
BEGIN;

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS points_start date NOT NULL DEFAULT current_date;

-- Uniform photos (crew proof).
ALTER TABLE public.job_photos DROP CONSTRAINT IF EXISTS job_photos_category_valid;
ALTER TABLE public.job_photos ADD CONSTRAINT job_photos_category_valid CHECK (category IN ('before','after','damage','uniform','other'));

CREATE TABLE IF NOT EXISTS public.point_awards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 user_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('uniform','review','no_damage_month','adjust','bonus_paid')),
 points integer NOT NULL CHECK (points BETWEEN -500 AND 500 AND points<>0),
 day date NOT NULL,
 job_id uuid,
 job_label text,
 note text NOT NULL DEFAULT '' CHECK (length(note)<=300),
 recorded_by uuid DEFAULT auth.uid(),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,user_id) REFERENCES public.company_members(company_id,user_id),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS point_uniform_once ON public.point_awards(company_id,user_id,day) WHERE kind='uniform';
CREATE UNIQUE INDEX IF NOT EXISTS point_month_once ON public.point_awards(company_id,user_id,day) WHERE kind='no_damage_month';
CREATE UNIQUE INDEX IF NOT EXISTS point_review_once ON public.point_awards(company_id,user_id,job_id) WHERE kind='review' AND job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS point_awards_user ON public.point_awards(company_id,user_id,day);
ALTER TABLE public.point_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.point_awards FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.point_awards TO authenticated;
GRANT ALL ON public.point_awards TO service_role;
DROP POLICY IF EXISTS point_awards_read ON public.point_awards;
CREATE POLICY point_awards_read ON public.point_awards FOR SELECT TO authenticated
 USING (app_private.is_office(company_id) OR (user_id=(SELECT auth.uid()) AND app_private.is_member(company_id)));
DROP TRIGGER IF EXISTS audit_row ON public.point_awards;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.point_awards FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- Every point, automatic and added, newest first. entry_id is set only for added rows (those can be removed).
CREATE OR REPLACE FUNCTION app_private.points_ledger(c uuid, only_user uuid)
RETURNS TABLE(user_id uuid, day date, kind text, points integer, label text, note text, entry_id uuid, recorded_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH s AS (SELECT points_start FROM public.companies WHERE id=c)
 SELECT x.* FROM (
  SELECT a.user_id,j.move_date,'show_up'::text,5,string_agg(j.customer_name,', ' ORDER BY j.customer_name),''::text,NULL::uuid,NULL::timestamptz
  FROM public.job_assignments a JOIN public.jobs j ON j.company_id=a.company_id AND j.id=a.job_id
  WHERE a.company_id=c AND j.status='completed' AND j.move_date>=(SELECT points_start FROM s) AND (only_user IS NULL OR a.user_id=only_user)
  GROUP BY a.user_id,j.move_date
  UNION ALL
  SELECT e.user_id,e.day,e.kind,CASE e.kind WHEN 'no_show' THEN -50 ELSE -25 END,e.job_label,e.note,NULL::uuid,e.recorded_at
  FROM public.attendance_events e
  WHERE e.company_id=c AND e.kind IN ('no_show','called_off') AND e.day>=(SELECT points_start FROM s) AND (only_user IS NULL OR e.user_id=only_user)
   AND NOT (e.kind='called_off' AND EXISTS(SELECT 1 FROM public.time_off_requests r WHERE r.company_id=c AND r.user_id=e.user_id AND r.status='approved'
    AND e.day BETWEEN r.start_date AND r.end_date))
  UNION ALL
  SELECT p.user_id,p.day,p.kind,p.points,p.job_label,p.note,p.id,p.recorded_at
  FROM public.point_awards p WHERE p.company_id=c AND (only_user IS NULL OR p.user_id=only_user)
 ) x ORDER BY 2 DESC,8 DESC NULLS LAST;
$$;
REVOKE ALL ON FUNCTION app_private.points_ledger(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION app_private.points_balance(c uuid, u uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT coalesce(sum(points),0)::integer FROM app_private.points_ledger(c,u); $$;
REVOKE ALL ON FUNCTION app_private.points_balance(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- Office: everyone's points. Crew: their own row (my_points).
CREATE OR REPLACE FUNCTION app_private.points_summary(c uuid, only_user uuid)
RETURNS TABLE(user_id uuid, display_name text, role text, active boolean, balance integer, earned_this_month integer, bonuses_paid integer, last_bonus date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH l AS (SELECT * FROM app_private.points_ledger(c,only_user)),
 m0 AS (SELECT date_trunc('month',app_private.company_today(c))::date AS d)
 SELECT m.user_id,m.display_name,m.role,m.active,
  coalesce((SELECT sum(l.points) FROM l WHERE l.user_id=m.user_id),0)::integer,
  coalesce((SELECT sum(l.points) FROM l WHERE l.user_id=m.user_id AND l.kind<>'bonus_paid' AND l.day>=(SELECT d FROM m0)),0)::integer,
  (SELECT count(*) FROM l WHERE l.user_id=m.user_id AND l.kind='bonus_paid')::integer,
  (SELECT max(l.day) FROM l WHERE l.user_id=m.user_id AND l.kind='bonus_paid')
 FROM public.company_members m
 WHERE m.company_id=c AND (only_user IS NULL OR m.user_id=only_user)
  AND (only_user IS NOT NULL OR (m.role IN ('crew_leader','mover') AND m.active) OR EXISTS(SELECT 1 FROM l WHERE l.user_id=m.user_id))
 ORDER BY 5 DESC,2;
$$;
REVOKE ALL ON FUNCTION app_private.points_summary(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.crew_points(target_company uuid)
RETURNS TABLE(user_id uuid, display_name text, role text, active boolean, balance integer, earned_this_month integer, bonuses_paid integer, last_bonus date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT * FROM app_private.points_summary(target_company,NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.crew_points(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crew_points(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.my_points(target_company uuid)
RETURNS TABLE(user_id uuid, display_name text, role text, active boolean, balance integer, earned_this_month integer, bonuses_paid integer, last_bonus date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid:=(SELECT auth.uid());
BEGIN
 IF me IS NULL OR NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT * FROM app_private.points_summary(target_company,me);
END;
$$;
REVOKE ALL ON FUNCTION public.my_points(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_points(uuid) TO authenticated;

-- One person's point history (office: anyone; crew: themselves), newest first.
CREATE OR REPLACE FUNCTION public.points_history(target_company uuid, target_user uuid, max_rows integer DEFAULT 100)
RETURNS TABLE(day date, kind text, points integer, label text, note text, entry_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT (app_private.is_office(target_company) OR (target_user=(SELECT auth.uid()) AND app_private.is_member(target_company))) THEN
  RAISE EXCEPTION 'Not allowed.' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT l.day,l.kind,l.points,l.label,l.note,l.entry_id FROM app_private.points_ledger(target_company,target_user) l
  LIMIT greatest(1,least(coalesce(max_rows,100),500));
END;
$$;
REVOKE ALL ON FUNCTION public.points_history(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.points_history(uuid,uuid,integer) TO authenticated;

-- Office: add points to one or more people. Returns how many were added (people who already have it are skipped:
-- uniform once a day, review once per job, no-damage once a month). The day is the job's move date when a job is given.
CREATE OR REPLACE FUNCTION public.award_points(target_company uuid, target_users uuid[], kind text, day date DEFAULT NULL, target_job uuid DEFAULT NULL,
 note text DEFAULT '', amount integer DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs; d date:=day; pts integer; added integer:=0; n integer; u uuid; today date;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can add points.' USING ERRCODE='42501'; END IF;
 IF kind NOT IN ('uniform','review','no_damage_month','adjust') THEN RAISE EXCEPTION 'Unknown kind of points.'; END IF;
 IF coalesce(cardinality(target_users),0)=0 THEN RAISE EXCEPTION 'Choose at least one person.'; END IF;
 IF cardinality(target_users)>50 THEN RAISE EXCEPTION 'Too many people at once.'; END IF;
 today:=app_private.company_today(target_company);
 IF target_job IS NOT NULL THEN
  SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job not found.'; END IF;
  d:=j.move_date;
 END IF;
 IF d IS NULL THEN RAISE EXCEPTION 'Choose the date.'; END IF;
 IF kind='no_damage_month' THEN d:=date_trunc('month',d)::date; END IF;
 IF d>today THEN RAISE EXCEPTION 'Points can only be added for today or earlier.'; END IF;
 pts:=CASE kind WHEN 'uniform' THEN 3 WHEN 'review' THEN 25 WHEN 'no_damage_month' THEN 250 ELSE amount END;
 IF kind='adjust' THEN
  IF pts IS NULL OR pts=0 OR pts NOT BETWEEN -500 AND 500 THEN RAISE EXCEPTION 'Enter points between -500 and 500.'; END IF;
  IF btrim(coalesce(note,''))='' THEN RAISE EXCEPTION 'Add a note saying why.'; END IF;
 END IF;
 FOREACH u IN ARRAY target_users LOOP
  IF NOT EXISTS(SELECT 1 FROM public.company_members m WHERE m.company_id=target_company AND m.user_id=u AND m.role IN ('owner','crew_leader','mover')) THEN
   RAISE EXCEPTION 'One of the people chosen is not on the crew list.'; END IF;
  INSERT INTO public.point_awards(company_id,user_id,kind,points,day,job_id,job_label,note)
  VALUES(target_company,u,kind,pts,d,target_job,CASE WHEN target_job IS NOT NULL THEN j.customer_name END,left(btrim(coalesce(note,'')),300))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n=ROW_COUNT; added:=added+n;
 END LOOP;
 RETURN added;
END;
$$;
REVOKE ALL ON FUNCTION public.award_points(uuid,uuid[],text,date,uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.award_points(uuid,uuid[],text,date,uuid,text,integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_points(target_company uuid, target_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can change points.' USING ERRCODE='42501'; END IF;
 DELETE FROM public.point_awards WHERE company_id=target_company AND id=target_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Entry not found.'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_points(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_points(uuid,uuid) TO authenticated;

-- Office: the $25 bonus was handed over. Takes 500 points off; refuses below 500. Locks the person's row so a
-- double click can't pay twice.
CREATE OR REPLACE FUNCTION public.pay_points_bonus(target_company uuid, target_user uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE bal integer;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Only the office can mark a bonus paid.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.company_members WHERE company_id=target_company AND user_id=target_user FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Person not found.'; END IF;
 bal:=app_private.points_balance(target_company,target_user);
 IF bal<500 THEN RAISE EXCEPTION 'They have % points; the bonus is at 500.',bal; END IF;
 INSERT INTO public.point_awards(company_id,user_id,kind,points,day,note)
 VALUES(target_company,target_user,'bonus_paid',-500,app_private.company_today(target_company),'$25 bonus paid');
 RETURN bal-500;
END;
$$;
REVOKE ALL ON FUNCTION public.pay_points_bonus(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pay_points_bonus(uuid,uuid) TO authenticated;

-- ---- Menu badge: + bonuses due --------------------------------------------------------------------------------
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
  'time_off',(SELECT count(*) FROM public.time_off_requests r WHERE r.company_id=target_company AND r.status='pending'),
  'bonus_due',(SELECT count(*) FROM (SELECT l.user_id FROM app_private.points_ledger(target_company,NULL) l GROUP BY l.user_id HAVING sum(l.points)>=500) b));
END;
$$;
REVOKE ALL ON FUNCTION public.nav_badges(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nav_badges(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
