-- Crew wages and office labor cost (owner request 2026-11-29). Run after 20261130000000_training.sql.
-- Safe to run again; keeps all data.
-- Owner decisions:
--  * Each crew member has a dated pay structure (history kept in staff_pay_rates):
--     - hourly: their rate x (the hours the customer was billed + travel time). Travel (default 60 min) is paid
--       per job, or once per day however many jobs that day, or not at all.
--     - percent: X% of the job's billed hourly labor (customer hourly rate x billed hours) plus the job's
--       service charge minus a set amount (e.g. $120 - $20 = $100). Flat-rate jobs: X% of the flat rate.
--  * Hours = the hours the customer was billed (minimum and rounding included); a job's saved billed time once paid.
--  * Tips are split evenly among everyone on the job and shown separately.
--  * The owner is salaried and counts as $0 labor (earlier decision). Weeks run Monday-Sunday (app side).
BEGIN;

ALTER TABLE public.staff_pay_rates ADD COLUMN IF NOT EXISTS pay_type text;
ALTER TABLE public.staff_pay_rates ADD COLUMN IF NOT EXISTS travel_basis text;
ALTER TABLE public.staff_pay_rates ADD COLUMN IF NOT EXISTS travel_minutes integer;
ALTER TABLE public.staff_pay_rates ADD COLUMN IF NOT EXISTS job_percent numeric(5,2);
ALTER TABLE public.staff_pay_rates ADD COLUMN IF NOT EXISTS service_charge_deduction_cents bigint;
UPDATE public.staff_pay_rates SET pay_type='hourly' WHERE pay_type IS NULL;
UPDATE public.staff_pay_rates SET travel_basis='none' WHERE travel_basis IS NULL;
UPDATE public.staff_pay_rates SET travel_minutes=60 WHERE travel_minutes IS NULL;
UPDATE public.staff_pay_rates SET service_charge_deduction_cents=0 WHERE service_charge_deduction_cents IS NULL;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='staff_pay_structure_valid' AND conrelid='public.staff_pay_rates'::regclass) THEN
  ALTER TABLE public.staff_pay_rates ADD CONSTRAINT staff_pay_structure_valid CHECK (
   pay_type IN ('hourly','percent') AND travel_basis IN ('none','per_job','per_day') AND travel_minutes BETWEEN 0 AND 480
   AND service_charge_deduction_cents BETWEEN 0 AND 100000
   AND (pay_type='hourly' OR job_percent BETWEEN 0 AND 100));
 END IF;
END $$;

-- A wage change saved the old way (rate only) keeps the person's other pay settings from their previous row.
CREATE OR REPLACE FUNCTION app_private.fill_pay_structure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.staff_pay_rates%ROWTYPE;
BEGIN
 IF NEW.pay_type IS NULL THEN
  SELECT * INTO p FROM public.staff_pay_rates WHERE company_id=NEW.company_id AND user_id=NEW.user_id AND effective_date<NEW.effective_date
   ORDER BY effective_date DESC LIMIT 1;
  NEW.pay_type:=coalesce(p.pay_type,'hourly'); NEW.travel_basis:=coalesce(NEW.travel_basis,p.travel_basis,'none');
  NEW.travel_minutes:=coalesce(NEW.travel_minutes,p.travel_minutes,60); NEW.job_percent:=coalesce(NEW.job_percent,p.job_percent);
  NEW.service_charge_deduction_cents:=coalesce(NEW.service_charge_deduction_cents,p.service_charge_deduction_cents,0);
 END IF;
 NEW.travel_basis:=coalesce(NEW.travel_basis,'none'); NEW.travel_minutes:=coalesce(NEW.travel_minutes,60);
 NEW.service_charge_deduction_cents:=coalesce(NEW.service_charge_deduction_cents,0);
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.fill_pay_structure() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS fill_pay_structure ON public.staff_pay_rates;
CREATE TRIGGER fill_pay_structure BEFORE INSERT ON public.staff_pay_rates FOR EACH ROW EXECUTE FUNCTION app_private.fill_pay_structure();

-- Office: save a pay structure from a date (same date = correct that entry).
CREATE OR REPLACE FUNCTION public.set_pay_structure(target_company uuid, target_user uuid, effective date, pay_type text, hourly_rate_cents bigint,
 travel_basis text DEFAULT 'none', travel_minutes integer DEFAULT 60, job_percent numeric DEFAULT NULL, service_charge_deduction_cents bigint DEFAULT 0)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.company_members WHERE company_id=target_company AND user_id=target_user) THEN RAISE EXCEPTION 'Staff member not found in this company'; END IF;
 IF effective IS NULL THEN RAISE EXCEPTION 'Choose the date this pay starts'; END IF;
 IF pay_type NOT IN ('hourly','percent') THEN RAISE EXCEPTION 'Choose hourly or percentage of the job'; END IF;
 IF pay_type='hourly' AND (hourly_rate_cents IS NULL OR hourly_rate_cents NOT BETWEEN 0 AND 100000) THEN RAISE EXCEPTION 'Enter an hourly rate between $0 and $1,000'; END IF;
 IF coalesce(travel_basis,'none') NOT IN ('none','per_job','per_day') THEN RAISE EXCEPTION 'Choose how travel time is paid'; END IF;
 IF coalesce(travel_minutes,60) NOT BETWEEN 0 AND 480 THEN RAISE EXCEPTION 'Travel time must be between 0 and 8 hours'; END IF;
 IF pay_type='percent' AND (job_percent IS NULL OR job_percent NOT BETWEEN 0 AND 100) THEN RAISE EXCEPTION 'Enter a percentage between 0 and 100'; END IF;
 IF coalesce(service_charge_deduction_cents,0) NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'Enter the service charge amount to keep, between $0 and $1,000'; END IF;
 INSERT INTO public.staff_pay_rates(company_id,user_id,effective_date,pay_type,hourly_rate_cents,travel_basis,travel_minutes,job_percent,service_charge_deduction_cents)
 VALUES(target_company,target_user,effective,pay_type,CASE WHEN pay_type='hourly' THEN hourly_rate_cents ELSE coalesce(hourly_rate_cents,0) END,
  CASE WHEN pay_type='hourly' THEN coalesce(travel_basis,'none') ELSE 'none' END,coalesce(travel_minutes,60),
  CASE WHEN pay_type='percent' THEN job_percent END,CASE WHEN pay_type='percent' THEN coalesce(service_charge_deduction_cents,0) ELSE 0 END)
 ON CONFLICT (company_id,user_id,effective_date) DO UPDATE SET pay_type=excluded.pay_type,hourly_rate_cents=excluded.hourly_rate_cents,
  travel_basis=excluded.travel_basis,travel_minutes=excluded.travel_minutes,job_percent=excluded.job_percent,
  service_charge_deduction_cents=excluded.service_charge_deduction_cents,created_by=(SELECT auth.uid()),created_at=now();
END;
$$;
REVOKE ALL ON FUNCTION public.set_pay_structure(uuid,uuid,date,text,bigint,text,integer,numeric,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_pay_structure(uuid,uuid,date,text,bigint,text,integer,numeric,bigint) TO authenticated;

-- One line per person per completed job in the date range: hours, travel, pay, tip share. Not callable directly.
CREATE OR REPLACE FUNCTION app_private.pay_lines(c uuid, from_date date, to_date date, only_user uuid DEFAULT NULL)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, user_id uuid, display_name text, role text, crew_count integer,
 worked_minutes integer, billed_minutes integer, travel_minutes integer, pay_type text, pay_rate_cents bigint, job_percent numeric,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, pay_cents bigint, tip_cents bigint, no_pay_set boolean, salaried boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH j AS (
  SELECT x.*, greatest(0, floor(extract(epoch FROM (x.actual_end_at-x.actual_start_at))/60)::integer - x.break_minutes) AS worked
  FROM public.jobs x
  WHERE x.company_id=c AND x.status='completed' AND x.actual_start_at IS NOT NULL AND x.actual_end_at IS NOT NULL AND x.move_date BETWEEN from_date AND to_date
 ), b AS (
  SELECT j.*, coalesce(j.billed_minutes, greatest(j.minimum_minutes, ceil(j.worked::numeric/greatest(j.billing_increment_minutes,1))::integer*greatest(j.billing_increment_minutes,1))) AS billed,
   (SELECT count(*)::integer FROM public.job_assignments a WHERE a.company_id=c AND a.job_id=j.id) AS crew_n,
   (SELECT coalesce(sum(p.tip_cents),0)::bigint FROM public.payment_records p WHERE p.company_id=c AND p.job_id=j.id AND p.status<>'void') AS tips
  FROM j
 ), l AS (
  SELECT b.id AS jid, b.move_date AS md, b.customer_name AS cust, b.actual_start_at, a.user_id AS uid, m.display_name AS dn, m.role AS rl, b.crew_n, b.worked, b.billed, b.tips,
   b.pricing_model, b.hourly_rate_cents AS job_rate, b.service_charge_cents AS job_sc, b.flat_rate_cents AS job_flat,
   (m.role='owner' OR coalesce(sp.worker_type,'')='owner_salaried') AS is_salaried,
   r.pay_type AS pt, r.hourly_rate_cents AS rate, r.travel_basis AS tb, r.travel_minutes AS tm, r.job_percent AS pct, r.service_charge_deduction_cents AS scd,
   row_number() OVER (PARTITION BY a.user_id, b.move_date ORDER BY b.actual_start_at, b.id) AS nth_today
  FROM b
  JOIN public.job_assignments a ON a.company_id=c AND a.job_id=b.id
  JOIN public.company_members m ON m.company_id=c AND m.user_id=a.user_id
  LEFT JOIN public.staff_profiles sp ON sp.company_id=c AND sp.user_id=a.user_id
  LEFT JOIN LATERAL (SELECT * FROM public.staff_pay_rates r WHERE r.company_id=c AND r.user_id=a.user_id AND r.effective_date<=b.move_date
   ORDER BY r.effective_date DESC LIMIT 1) r ON true
  WHERE only_user IS NULL OR a.user_id=only_user
 ), p AS (
  SELECT l.*,
   CASE WHEN l.is_salaried OR l.pt IS DISTINCT FROM 'hourly' THEN 0
        WHEN l.tb='per_job' THEN l.tm WHEN l.tb='per_day' AND l.nth_today=1 THEN l.tm ELSE 0 END AS travel
  FROM l
 ), q AS (
  SELECT p.*,
   CASE WHEN p.is_salaried OR p.pt IS DISTINCT FROM 'hourly' THEN 0 ELSE round(p.rate*(p.billed+p.travel)/60.0)::bigint END AS hourly_pay,
   CASE WHEN p.is_salaried OR p.pt IS DISTINCT FROM 'percent' THEN 0
        WHEN p.pricing_model='flat' THEN round(coalesce(p.job_flat,0)*p.pct/100.0)::bigint
        ELSE round(coalesce(p.job_rate,0)*p.billed/60.0*p.pct/100.0)::bigint END AS pct_pay,
   CASE WHEN p.is_salaried OR p.pt IS DISTINCT FROM 'percent' OR p.pricing_model='flat' THEN 0
        ELSE greatest(0,coalesce(p.job_sc,0)-coalesce(p.scd,0))::bigint END AS sc_pay
  FROM p
 )
 SELECT q.jid,q.md,q.cust,q.uid,q.dn,q.rl,q.crew_n,q.worked,q.billed,q.travel,
  CASE WHEN q.is_salaried THEN 'salaried' ELSE q.pt END, CASE WHEN q.pt='hourly' THEN q.rate END, q.pct,
  q.hourly_pay,q.pct_pay,q.sc_pay,q.hourly_pay+q.pct_pay+q.sc_pay,
  CASE WHEN q.crew_n>0 THEN round(q.tips::numeric/q.crew_n)::bigint ELSE 0 END,
  (q.pt IS NULL AND NOT q.is_salaried), q.is_salaried
 FROM q ORDER BY q.md, q.actual_start_at, q.dn;
$$;
REVOKE ALL ON FUNCTION app_private.pay_lines(uuid,date,date,uuid) FROM PUBLIC,anon,authenticated;

-- Crew: my own hours and pay (any active member, only their own lines).
CREATE OR REPLACE FUNCTION public.my_wages(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, crew_count integer, billed_minutes integer, travel_minutes integer, pay_type text,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, pay_cents bigint, tip_cents bigint, no_pay_set boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Company access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>1200 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,x.customer_name,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.hourly_pay_cents,x.percent_pay_cents,x.service_pay_cents,x.pay_cents,x.tip_cents,x.no_pay_set
 FROM app_private.pay_lines(target_company,from_date,to_date,(SELECT auth.uid())) x;
END;
$$;
REVOKE ALL ON FUNCTION public.my_wages(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_wages(uuid,date,date) TO authenticated;

-- Office: everyone's lines plus each job's revenue (sub-total after add-ons and discount; tips and card fees excluded).
CREATE OR REPLACE FUNCTION public.labor_cost(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, user_id uuid, display_name text, role text, crew_count integer,
 billed_minutes integer, travel_minutes integer, pay_type text, pay_cents bigint, tip_cents bigint, no_pay_set boolean, salaried boolean, job_revenue_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>400 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,x.customer_name,x.user_id,x.display_name,x.role,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.pay_cents,x.tip_cents,x.no_pay_set,x.salaried,
  coalesce((SELECT jb.final_total_cents FROM public.jobs jb WHERE jb.company_id=target_company AND jb.id=x.job_id),(app_private.job_bill(target_company,x.job_id)->>'subtotal_cents')::bigint)
 FROM app_private.pay_lines(target_company,from_date,to_date,NULL) x;
END;
$$;
REVOKE ALL ON FUNCTION public.labor_cost(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.labor_cost(uuid,date,date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
