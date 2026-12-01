-- Percentage contractors pay the other crew on their job out of their share (owner decision 2026-11-30).
-- Run after 20261201010000_flat_job_pay.sql. Safe to run again; keeps all data.
--  * Percentage pay = X% of the job's billed hourly labor + (service charge - set amount)
--                     - the pay of the hourly crew on the same job (their hours AND travel). Never below $0.
--  * The owner counts as $0 so never reduces it. Tips are never deducted. Discounts never reduce it.
--  * Flat-rate jobs are unchanged: the office types in everyone's pay (job_crew_pay).
BEGIN;

DROP FUNCTION IF EXISTS public.my_wages(uuid,date,date);
DROP FUNCTION IF EXISTS public.labor_cost(uuid,date,date);
DROP FUNCTION IF EXISTS app_private.pay_lines(uuid,date,date,uuid);

CREATE FUNCTION app_private.pay_lines(c uuid, from_date date, to_date date, only_user uuid DEFAULT NULL)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, user_id uuid, display_name text, role text, crew_count integer,
 worked_minutes integer, billed_minutes integer, travel_minutes integer, pay_type text,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, crew_deduction_cents bigint, flat_pay_cents bigint,
 pay_cents bigint, tip_cents bigint, no_pay_set boolean, pay_pending boolean, below_zero boolean, salaried boolean)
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
  -- Every person on every job (not filtered by person yet: a contractor's pay depends on the rest of the crew).
  SELECT b.id AS jid, b.move_date AS md, b.customer_name AS cust, b.actual_start_at, a.user_id AS uid, m.display_name AS dn, m.role AS rl, b.crew_n, b.worked, b.billed, b.tips,
   (b.pricing_model='flat') AS is_flat, b.hourly_rate_cents AS job_rate, b.service_charge_cents AS job_sc, f.amount_cents AS flat_amt,
   (m.role='owner' OR coalesce(sp.worker_type,'')='owner_salaried') AS is_salaried,
   r.pay_type AS pt, r.hourly_rate_cents AS rate, r.travel_basis AS tb, r.travel_minutes AS tm, r.job_percent AS pct, r.service_charge_deduction_cents AS scd,
   row_number() OVER (PARTITION BY a.user_id, b.move_date, (b.pricing_model='flat') ORDER BY b.actual_start_at, b.id) AS nth_today
  FROM b
  JOIN public.job_assignments a ON a.company_id=c AND a.job_id=b.id
  JOIN public.company_members m ON m.company_id=c AND m.user_id=a.user_id
  LEFT JOIN public.staff_profiles sp ON sp.company_id=c AND sp.user_id=a.user_id
  LEFT JOIN public.job_crew_pay f ON f.company_id=c AND f.job_id=b.id AND f.user_id=a.user_id
  LEFT JOIN LATERAL (SELECT * FROM public.staff_pay_rates r WHERE r.company_id=c AND r.user_id=a.user_id AND r.effective_date<=b.move_date
   ORDER BY r.effective_date DESC LIMIT 1) r ON true
 ), p AS (
  SELECT l.*,
   CASE WHEN l.is_salaried OR l.is_flat OR l.pt IS DISTINCT FROM 'hourly' THEN 0
        WHEN l.tb='per_job' THEN l.tm WHEN l.tb='per_day' AND l.nth_today=1 THEN l.tm ELSE 0 END AS travel
  FROM l
 ), q AS (
  SELECT p.*,
   CASE WHEN p.is_salaried OR p.is_flat OR p.pt IS DISTINCT FROM 'hourly' THEN 0 ELSE round(p.rate*(p.billed+p.travel)/60.0)::bigint END AS hourly_pay,
   CASE WHEN p.is_salaried OR p.is_flat OR p.pt IS DISTINCT FROM 'percent' THEN 0 ELSE round(coalesce(p.job_rate,0)*p.billed/60.0*p.pct/100.0)::bigint END AS pct_pay,
   CASE WHEN p.is_salaried OR p.is_flat OR p.pt IS DISTINCT FROM 'percent' THEN 0 ELSE greatest(0,coalesce(p.job_sc,0)-coalesce(p.scd,0))::bigint END AS sc_pay,
   CASE WHEN p.is_salaried OR NOT p.is_flat THEN 0 ELSE coalesce(p.flat_amt,0) END AS flat_pay
  FROM p
 ), w AS (
  -- Hourly crew pay on the job, taken out of each percentage contractor's share.
  SELECT q.*, CASE WHEN q.pt='percent' AND NOT q.is_salaried AND NOT q.is_flat THEN sum(q.hourly_pay) OVER (PARTITION BY q.jid) ELSE 0 END AS crew_ded
  FROM q
 )
 SELECT w.jid,w.md,w.cust,w.uid,w.dn,w.rl,w.crew_n,w.worked,w.billed,w.travel,
  CASE WHEN w.is_salaried THEN 'salaried' WHEN w.is_flat THEN 'flat' ELSE w.pt END,
  w.hourly_pay,w.pct_pay,w.sc_pay,w.crew_ded,w.flat_pay,
  w.hourly_pay+greatest(0,w.pct_pay+w.sc_pay-w.crew_ded)+w.flat_pay,
  CASE WHEN w.crew_n>0 THEN round(w.tips::numeric/w.crew_n)::bigint ELSE 0 END,
  (w.pt IS NULL AND NOT w.is_salaried AND NOT w.is_flat), (w.is_flat AND NOT w.is_salaried AND w.flat_amt IS NULL),
  (w.pct_pay+w.sc_pay-w.crew_ded<0), w.is_salaried
 FROM w WHERE only_user IS NULL OR w.uid=only_user
 ORDER BY w.md, w.actual_start_at, w.dn;
$$;
REVOKE ALL ON FUNCTION app_private.pay_lines(uuid,date,date,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.my_wages(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, crew_count integer, billed_minutes integer, travel_minutes integer, pay_type text,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, crew_deduction_cents bigint, flat_pay_cents bigint,
 pay_cents bigint, tip_cents bigint, no_pay_set boolean, pay_pending boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Company access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>1200 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,x.customer_name,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.hourly_pay_cents,x.percent_pay_cents,x.service_pay_cents,x.crew_deduction_cents,x.flat_pay_cents,x.pay_cents,x.tip_cents,x.no_pay_set,x.pay_pending
 FROM app_private.pay_lines(target_company,from_date,to_date,(SELECT auth.uid())) x;
END;
$$;
REVOKE ALL ON FUNCTION public.my_wages(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_wages(uuid,date,date) TO authenticated;

CREATE FUNCTION public.labor_cost(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, user_id uuid, display_name text, role text, crew_count integer,
 billed_minutes integer, travel_minutes integer, pay_type text, crew_deduction_cents bigint, pay_cents bigint, tip_cents bigint,
 no_pay_set boolean, pay_pending boolean, below_zero boolean, salaried boolean, job_revenue_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>400 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,x.customer_name,x.user_id,x.display_name,x.role,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.crew_deduction_cents,x.pay_cents,x.tip_cents,x.no_pay_set,x.pay_pending,x.below_zero,x.salaried,
  coalesce((SELECT jb.final_total_cents FROM public.jobs jb WHERE jb.company_id=target_company AND jb.id=x.job_id),(app_private.job_bill(target_company,x.job_id)->>'subtotal_cents')::bigint)
 FROM app_private.pay_lines(target_company,from_date,to_date,NULL) x;
END;
$$;
REVOKE ALL ON FUNCTION public.labor_cost(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.labor_cost(uuid,date,date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
