-- Flat-rate jobs: the office types in what each crew member was paid (owner decision 2026-11-29: anything from
-- $30 to $250 depending on the job). Run after 20261201000000_wages.sql. Safe to run again; keeps all data.
--  * On flat-rate jobs the typed amount is the person's whole pay (no hourly, percent or travel rules).
--  * Until it is entered the job shows as "pay pending" (crew) / "Enter pay" (office).
--  * Per-day travel goes to the person's first hourly job that day; flat-rate jobs don't use it up.
BEGIN;

CREATE TABLE IF NOT EXISTS public.job_crew_pay (
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 user_id uuid NOT NULL,
 amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 0 AND 1000000),
 set_by uuid DEFAULT (auth.uid()),
 set_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (company_id,job_id,user_id),
 FOREIGN KEY (company_id,job_id,user_id) REFERENCES public.job_assignments(company_id,job_id,user_id) ON DELETE CASCADE
);
ALTER TABLE public.job_crew_pay ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_crew_pay FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.job_crew_pay TO authenticated;
GRANT ALL ON public.job_crew_pay TO service_role;
DROP POLICY IF EXISTS job_crew_pay_read ON public.job_crew_pay;
CREATE POLICY job_crew_pay_read ON public.job_crew_pay FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DROP TRIGGER IF EXISTS audit_row ON public.job_crew_pay;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.job_crew_pay FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- Office: save the pay for a flat-rate job. pay = [{"user_id":"…","amount_cents":3000}, …]; a null amount clears it.
CREATE OR REPLACE FUNCTION public.set_flat_job_pay(target_company uuid, target_job uuid, pay jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; e jsonb; u uuid; amt bigint;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 IF j.pricing_model<>'flat' THEN RAISE EXCEPTION 'Pay is typed in for flat-rate jobs only; hourly jobs use each person''s pay structure'; END IF;
 IF jsonb_typeof(pay)<>'array' THEN RAISE EXCEPTION 'Nothing to save'; END IF;
 FOR e IN SELECT * FROM jsonb_array_elements(pay) LOOP
  u:=(e->>'user_id')::uuid;
  IF NOT EXISTS(SELECT 1 FROM public.job_assignments a WHERE a.company_id=target_company AND a.job_id=target_job AND a.user_id=u) THEN
   RAISE EXCEPTION 'That person is not on this job'; END IF;
  amt:=nullif(e->>'amount_cents','')::bigint;
  IF amt IS NULL THEN DELETE FROM public.job_crew_pay WHERE company_id=target_company AND job_id=target_job AND user_id=u;
  ELSE
   IF amt NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'Enter an amount between $0 and $10,000'; END IF;
   INSERT INTO public.job_crew_pay(company_id,job_id,user_id,amount_cents) VALUES(target_company,target_job,u,amt)
   ON CONFLICT (company_id,job_id,user_id) DO UPDATE SET amount_cents=excluded.amount_cents,set_by=(SELECT auth.uid()),set_at=now()
   WHERE public.job_crew_pay.amount_cents IS DISTINCT FROM excluded.amount_cents;
  END IF;
 END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.set_flat_job_pay(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_flat_job_pay(uuid,uuid,jsonb) TO authenticated;

-- Pay lines with flat-rate jobs paid from job_crew_pay (return type changes, so the three functions are replaced).
DROP FUNCTION IF EXISTS public.my_wages(uuid,date,date);
DROP FUNCTION IF EXISTS public.labor_cost(uuid,date,date);
DROP FUNCTION IF EXISTS app_private.pay_lines(uuid,date,date,uuid);

CREATE FUNCTION app_private.pay_lines(c uuid, from_date date, to_date date, only_user uuid DEFAULT NULL)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, user_id uuid, display_name text, role text, crew_count integer,
 worked_minutes integer, billed_minutes integer, travel_minutes integer, pay_type text, pay_rate_cents bigint, job_percent numeric,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, flat_pay_cents bigint, pay_cents bigint, tip_cents bigint,
 no_pay_set boolean, pay_pending boolean, salaried boolean)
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
  WHERE only_user IS NULL OR a.user_id=only_user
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
 )
 SELECT q.jid,q.md,q.cust,q.uid,q.dn,q.rl,q.crew_n,q.worked,q.billed,q.travel,
  CASE WHEN q.is_salaried THEN 'salaried' WHEN q.is_flat THEN 'flat' ELSE q.pt END, CASE WHEN q.pt='hourly' AND NOT q.is_flat THEN q.rate END, q.pct,
  q.hourly_pay,q.pct_pay,q.sc_pay,q.flat_pay,q.hourly_pay+q.pct_pay+q.sc_pay+q.flat_pay,
  CASE WHEN q.crew_n>0 THEN round(q.tips::numeric/q.crew_n)::bigint ELSE 0 END,
  (q.pt IS NULL AND NOT q.is_salaried AND NOT q.is_flat), (q.is_flat AND NOT q.is_salaried AND q.flat_amt IS NULL), q.is_salaried
 FROM q ORDER BY q.md, q.actual_start_at, q.dn;
$$;
REVOKE ALL ON FUNCTION app_private.pay_lines(uuid,date,date,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.my_wages(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, crew_count integer, billed_minutes integer, travel_minutes integer, pay_type text,
 hourly_pay_cents bigint, percent_pay_cents bigint, service_pay_cents bigint, flat_pay_cents bigint, pay_cents bigint, tip_cents bigint, no_pay_set boolean, pay_pending boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_member(target_company) THEN RAISE EXCEPTION 'Company access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>1200 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,x.customer_name,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.hourly_pay_cents,x.percent_pay_cents,x.service_pay_cents,x.flat_pay_cents,x.pay_cents,x.tip_cents,x.no_pay_set,x.pay_pending
 FROM app_private.pay_lines(target_company,from_date,to_date,(SELECT auth.uid())) x;
END;
$$;
REVOKE ALL ON FUNCTION public.my_wages(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_wages(uuid,date,date) TO authenticated;

CREATE FUNCTION public.labor_cost(target_company uuid, from_date date, to_date date)
RETURNS TABLE(job_id uuid, move_date date, customer_name text, user_id uuid, display_name text, role text, crew_count integer,
 billed_minutes integer, travel_minutes integer, pay_type text, pay_cents bigint, tip_cents bigint, no_pay_set boolean, pay_pending boolean, salaried boolean, job_revenue_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>400 THEN RAISE EXCEPTION 'Choose a shorter date range'; END IF;
 RETURN QUERY SELECT x.job_id,x.move_date,x.customer_name,x.user_id,x.display_name,x.role,x.crew_count,x.billed_minutes,x.travel_minutes,x.pay_type,
  x.pay_cents,x.tip_cents,x.no_pay_set,x.pay_pending,x.salaried,
  coalesce((SELECT jb.final_total_cents FROM public.jobs jb WHERE jb.company_id=target_company AND jb.id=x.job_id),(app_private.job_bill(target_company,x.job_id)->>'subtotal_cents')::bigint)
 FROM app_private.pay_lines(target_company,from_date,to_date,NULL) x;
END;
$$;
REVOKE ALL ON FUNCTION public.labor_cost(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.labor_cost(uuid,date,date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
