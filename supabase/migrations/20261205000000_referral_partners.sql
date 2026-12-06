-- Referral partners portal (owner request 2026-12-05). Run after 20261204000000_job_search.sql. Safe to run again.
-- Owner decisions:
--  * Partners (apartment managers, realtors) are INVITED by the office; they log in to the same app and see only
--    their own portal (no company data: they are not company members).
--  * Commission is set per partner: a flat amount per completed move, or a % of the job total. The terms are
--    locked onto each referral when it comes in; the office can override any referral's amount.
--  * Commission is earned only when the move is completed (final total, else quoted total).
--  * Payouts are RECORDED (Zelle, check, cash, other); the app does not send money.
--  * Partners see: client name, move date, progress and their commission. No prices, addresses or job details.
BEGIN;

CREATE TABLE IF NOT EXISTS public.referral_partners (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 user_id uuid UNIQUE REFERENCES auth.users(id),
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 150),
 company_name text CHECK (company_name IS NULL OR length(company_name)<=150),
 email text NOT NULL CHECK (email ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' AND length(email)<=254),
 phone text CHECK (phone IS NULL OR length(phone)<=40),
 kind text NOT NULL DEFAULT 'realtor' CHECK (kind IN ('apartment_manager','realtor','other')),
 commission_type text NOT NULL DEFAULT 'flat' CHECK (commission_type IN ('flat','percent')),
 commission_flat_cents bigint NOT NULL DEFAULT 5000 CHECK (commission_flat_cents BETWEEN 0 AND 1000000),
 commission_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (commission_percent BETWEEN 0 AND 100),
 notes text CHECK (notes IS NULL OR length(notes)<=2000),
 active boolean NOT NULL DEFAULT true,
 invited_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (company_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS referral_partners_email_idx ON public.referral_partners(company_id,lower(email));

CREATE TABLE IF NOT EXISTS public.partner_referrals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 partner_id uuid NOT NULL,
 source text NOT NULL CHECK (source IN ('partner','office')),
 client_first text NOT NULL CHECK (length(btrim(client_first)) BETWEEN 1 AND 100),
 client_last text CHECK (client_last IS NULL OR length(client_last)<=100),
 client_phone text CHECK (client_phone IS NULL OR length(client_phone)<=40),
 client_email text CHECK (client_email IS NULL OR length(client_email)<=254),
 move_date date,
 from_address text CHECK (from_address IS NULL OR length(from_address)<=300),
 to_address text CHECK (to_address IS NULL OR length(to_address)<=300),
 notes text CHECK (notes IS NULL OR length(notes)<=2000),
 job_id uuid,
 closed_reason text CHECK (closed_reason IS NULL OR closed_reason IN ('not_moving','no_answer','duplicate','other')),
 commission_type text NOT NULL CHECK (commission_type IN ('flat','percent')),
 commission_flat_cents bigint NOT NULL DEFAULT 0,
 commission_percent numeric(5,2) NOT NULL DEFAULT 0,
 commission_override_cents bigint CHECK (commission_override_cents IS NULL OR commission_override_cents BETWEEN 0 AND 1000000),
 created_by uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,partner_id) REFERENCES public.referral_partners(company_id,id),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS partner_referrals_job_idx ON public.partner_referrals(company_id,job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS partner_referrals_partner_idx ON public.partner_referrals(company_id,partner_id,created_at DESC);

CREATE TABLE IF NOT EXISTS public.partner_payouts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 partner_id uuid NOT NULL,
 amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 10000000),
 paid_on date NOT NULL,
 method text NOT NULL CHECK (method IN ('zelle','check','cash','other')),
 reference text CHECK (reference IS NULL OR length(reference)<=100),
 note text CHECK (note IS NULL OR length(note)<=500),
 created_by uuid DEFAULT (auth.uid()),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,partner_id) REFERENCES public.referral_partners(company_id,id)
);
CREATE INDEX IF NOT EXISTS partner_payouts_partner_idx ON public.partner_payouts(company_id,partner_id,paid_on DESC);

ALTER TABLE public.referral_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_partners,public.partner_referrals,public.partner_payouts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.referral_partners,public.partner_referrals,public.partner_payouts TO authenticated;
GRANT ALL ON public.referral_partners,public.partner_referrals,public.partner_payouts TO service_role;
DROP POLICY IF EXISTS referral_partners_office ON public.referral_partners;
CREATE POLICY referral_partners_office ON public.referral_partners FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DROP POLICY IF EXISTS partner_referrals_office ON public.partner_referrals;
CREATE POLICY partner_referrals_office ON public.partner_referrals FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DROP POLICY IF EXISTS partner_payouts_office ON public.partner_payouts;
CREATE POLICY partner_payouts_office ON public.partner_payouts FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['referral_partners','partner_referrals','partner_payouts'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS audit_row ON public.%I', t);
  EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app_private.audit_row()', t);
 END LOOP;
END $$;

-- Progress shown to partners and the office.
CREATE OR REPLACE FUNCTION app_private.referral_status(closed text, job_status text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
 SELECT CASE WHEN closed IS NOT NULL THEN 'closed' WHEN job_status IS NULL THEN 'submitted' WHEN job_status='estimate' THEN 'estimate'
  WHEN job_status IN ('booked','in_progress') THEN 'booked' WHEN job_status='completed' THEN 'completed' WHEN job_status='cancelled' THEN 'cancelled' ELSE 'submitted' END;
$$;
-- Commission earned on a referral: only for a completed move; the override wins; otherwise the locked-in terms.
CREATE OR REPLACE FUNCTION app_private.referral_earned(r public.partner_referrals, job_status text, job_total bigint)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
 SELECT CASE WHEN job_status IS DISTINCT FROM 'completed' OR r.closed_reason IS NOT NULL THEN 0
  WHEN r.commission_override_cents IS NOT NULL THEN r.commission_override_cents
  WHEN r.commission_type='flat' THEN r.commission_flat_cents
  ELSE round(coalesce(job_total,0)*r.commission_percent/100.0)::bigint END;
$$;
REVOKE ALL ON FUNCTION app_private.referral_status(text,text),app_private.referral_earned(public.partner_referrals,text,bigint) FROM PUBLIC,anon,authenticated;

-- The signed-in partner (active only).
CREATE OR REPLACE FUNCTION app_private.my_partner()
RETURNS public.referral_partners LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT * FROM public.referral_partners WHERE user_id=(SELECT auth.uid()) AND active LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app_private.my_partner() FROM PUBLIC,anon,authenticated;

-- Everything a partner may see, in one call. NULL when the signed-in person is not an active partner.
CREATE OR REPLACE FUNCTION public.partner_portal()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.referral_partners; y int;
BEGIN
 p:=app_private.my_partner();
 IF p.id IS NULL THEN RETURN NULL; END IF;
 SELECT extract(year FROM now() AT TIME ZONE coalesce(c.timezone,'America/Chicago'))::int INTO y FROM public.companies c WHERE c.id=p.company_id;
 RETURN (WITH refs AS (
   SELECT r.id,r.created_at,r.move_date,btrim(r.client_first||' '||coalesce(r.client_last,'')) AS client,
    app_private.referral_status(r.closed_reason,j.status) AS status,
    coalesce(j.move_date,r.move_date) AS move_day,
    CASE WHEN j.status='completed' THEN coalesce((j.actual_end_at AT TIME ZONE 'America/Chicago')::date,j.move_date) END AS completed_on,
    app_private.referral_earned(r,j.status,coalesce(j.final_total_cents,j.quoted_total_cents)::bigint) AS earned
   FROM public.partner_referrals r LEFT JOIN public.jobs j ON j.company_id=r.company_id AND j.id=r.job_id
   WHERE r.company_id=p.company_id AND r.partner_id=p.id),
  pay AS (SELECT * FROM public.partner_payouts x WHERE x.company_id=p.company_id AND x.partner_id=p.id)
  SELECT jsonb_build_object(
   'partner',jsonb_build_object('name',p.name,'company_name',p.company_name,'kind',p.kind,'commission_type',p.commission_type,
     'commission_flat_cents',p.commission_flat_cents,'commission_percent',p.commission_percent),
   'referrals',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'client',client,'move_date',move_day,'status',status,'submitted_at',created_at,
     'completed_on',completed_on,'earned_cents',earned) ORDER BY created_at DESC) FROM refs),'[]'::jsonb),
   'payouts',coalesce((SELECT jsonb_agg(jsonb_build_object('paid_on',paid_on,'amount_cents',amount_cents,'method',method,'reference',reference) ORDER BY paid_on DESC,created_at DESC) FROM pay),'[]'::jsonb),
   'totals',jsonb_build_object(
     'earned_cents',(SELECT coalesce(sum(earned),0) FROM refs),
     'paid_cents',(SELECT coalesce(sum(amount_cents),0) FROM pay),
     'earned_this_year_cents',(SELECT coalesce(sum(earned),0) FROM refs WHERE extract(year FROM completed_on)=y),
     'paid_this_year_cents',(SELECT coalesce(sum(amount_cents),0) FROM pay WHERE extract(year FROM paid_on)=y),
     'referrals',(SELECT count(*) FROM refs),'completed',(SELECT count(*) FROM refs WHERE status='completed'))));
END;
$$;
REVOKE ALL ON FUNCTION public.partner_portal() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.partner_portal() TO authenticated;

-- A partner refers a client. Terms are locked in now. At most 25 a day per partner (stops runaway submissions).
CREATE OR REPLACE FUNCTION public.submit_referral(client_first text, client_last text DEFAULT NULL, client_phone text DEFAULT NULL, client_email text DEFAULT NULL,
 move_date date DEFAULT NULL, from_address text DEFAULT NULL, to_address text DEFAULT NULL, notes text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.referral_partners; rid uuid; ph text; em text;
BEGIN
 p:=app_private.my_partner();
 IF p.id IS NULL THEN RAISE EXCEPTION 'Partner access required'; END IF;
 IF length(btrim(coalesce(client_first,'')))<1 THEN RAISE EXCEPTION 'Enter the client''s first name'; END IF;
 ph:=nullif(btrim(coalesce(client_phone,'')),''); em:=nullif(lower(btrim(coalesce(client_email,''))),'');
 IF ph IS NULL AND em IS NULL THEN RAISE EXCEPTION 'Enter the client''s phone number or email so we can reach them'; END IF;
 IF em IS NOT NULL AND em !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN RAISE EXCEPTION 'That email address doesn''t look right'; END IF;
 IF ph IS NOT NULL AND app_private.normalize_us_phone(ph) IS NULL THEN RAISE EXCEPTION 'Enter a 10-digit US phone number'; END IF;
 IF move_date IS NOT NULL AND move_date<(now() AT TIME ZONE 'America/Chicago')::date-1 THEN RAISE EXCEPTION 'The move date is in the past'; END IF;
 IF (SELECT count(*) FROM public.partner_referrals r WHERE r.company_id=p.company_id AND r.partner_id=p.id AND r.created_at>now()-interval '24 hours')>=25 THEN
  RAISE EXCEPTION 'Daily referral limit reached. Please call us at 469-200-6699.'; END IF;
 INSERT INTO public.partner_referrals(company_id,partner_id,source,client_first,client_last,client_phone,client_email,move_date,from_address,to_address,notes,
  commission_type,commission_flat_cents,commission_percent,created_by)
 VALUES(p.company_id,p.id,'partner',btrim(client_first),nullif(btrim(coalesce(client_last,'')),''),app_private.normalize_us_phone(ph),em,move_date,
  nullif(left(btrim(coalesce(from_address,'')),300),''),nullif(left(btrim(coalesce(to_address,'')),300),''),nullif(left(btrim(coalesce(notes,'')),2000),''),
  p.commission_type,p.commission_flat_cents,p.commission_percent,(SELECT auth.uid()))
 RETURNING id INTO rid;
 RETURN rid;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_referral(text,text,text,text,date,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_referral(text,text,text,text,date,text,text,text) TO authenticated;

-- ---- Office ----
CREATE OR REPLACE FUNCTION public.save_partner(target_company uuid, partner jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE pid uuid; ct text; em text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 em:=lower(btrim(coalesce(partner->>'email','')));
 IF length(btrim(coalesce(partner->>'name','')))<1 THEN RAISE EXCEPTION 'Enter the partner''s name'; END IF;
 IF em !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN RAISE EXCEPTION 'Enter a valid email address'; END IF;
 ct:=coalesce(partner->>'commission_type','flat');
 IF ct NOT IN ('flat','percent') THEN RAISE EXCEPTION 'Choose a flat amount or a percentage'; END IF;
 IF coalesce((partner->>'commission_flat_cents')::bigint,0) NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'Enter a flat amount between $0 and $10,000'; END IF;
 IF coalesce((partner->>'commission_percent')::numeric,0) NOT BETWEEN 0 AND 100 THEN RAISE EXCEPTION 'Enter a percentage between 0 and 100'; END IF;
 pid:=nullif(partner->>'id','')::uuid;
 IF pid IS NULL THEN
  INSERT INTO public.referral_partners(company_id,name,company_name,email,phone,kind,commission_type,commission_flat_cents,commission_percent,notes)
  VALUES(target_company,btrim(partner->>'name'),nullif(btrim(coalesce(partner->>'company_name','')),''),em,nullif(btrim(coalesce(partner->>'phone','')),''),
   coalesce(nullif(partner->>'kind',''),'realtor'),ct,coalesce((partner->>'commission_flat_cents')::bigint,0),coalesce((partner->>'commission_percent')::numeric,0),
   nullif(btrim(coalesce(partner->>'notes','')),''))
  RETURNING id INTO pid;
 ELSE
  UPDATE public.referral_partners SET name=btrim(partner->>'name'),company_name=nullif(btrim(coalesce(partner->>'company_name','')),''),
   email=CASE WHEN user_id IS NULL THEN em ELSE email END,phone=nullif(btrim(coalesce(partner->>'phone','')),''),kind=coalesce(nullif(partner->>'kind',''),kind),
   commission_type=ct,commission_flat_cents=coalesce((partner->>'commission_flat_cents')::bigint,0),commission_percent=coalesce((partner->>'commission_percent')::numeric,0),
   notes=nullif(btrim(coalesce(partner->>'notes','')),''),active=coalesce((partner->>'active')::boolean,active)
  WHERE company_id=target_company AND id=pid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner not found'; END IF;
 END IF;
 RETURN pid;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'A partner with this email already exists';
END;
$$;
REVOKE ALL ON FUNCTION public.save_partner(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_partner(uuid,jsonb) TO authenticated;

-- Used by the partner invite function with the OFFICE user's session: links the invited login to the partner.
CREATE OR REPLACE FUNCTION public.link_partner_login(target_company uuid, target_partner uuid, login_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.referral_partners; login_email text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 SELECT * INTO p FROM public.referral_partners WHERE company_id=target_company AND id=target_partner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Partner not found'; END IF;
 SELECT lower(email) INTO login_email FROM auth.users WHERE id=login_user;
 IF login_email IS DISTINCT FROM lower(p.email) THEN RAISE EXCEPTION 'The login email does not match this partner'; END IF;
 IF EXISTS(SELECT 1 FROM public.company_members m WHERE m.user_id=login_user) THEN RAISE EXCEPTION 'This email is a staff login. Use a different email for the partner.'; END IF;
 IF EXISTS(SELECT 1 FROM public.referral_partners o WHERE o.user_id=login_user AND o.id<>target_partner) THEN RAISE EXCEPTION 'This login already belongs to another partner'; END IF;
 UPDATE public.referral_partners SET user_id=login_user,invited_at=now() WHERE id=target_partner;
END;
$$;
REVOKE ALL ON FUNCTION public.link_partner_login(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.link_partner_login(uuid,uuid,uuid) TO authenticated;

-- Office list of referrals (one partner, or all), with progress and commission.
CREATE OR REPLACE FUNCTION public.list_partner_referrals(target_company uuid, target_partner uuid DEFAULT NULL)
RETURNS TABLE(id uuid, partner_id uuid, partner_name text, source text, client_first text, client_last text, client_phone text, client_email text,
 move_date date, from_address text, to_address text, notes text, job_id uuid, job_status text, job_move_date date, job_total_cents bigint,
 status text, closed_reason text, commission_type text, commission_flat_cents bigint, commission_percent numeric, commission_override_cents bigint,
 earned_cents bigint, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 RETURN QUERY SELECT r.id,r.partner_id,p.name,r.source,r.client_first,r.client_last,r.client_phone,r.client_email,r.move_date,r.from_address,r.to_address,r.notes,
  r.job_id,j.status,j.move_date,coalesce(j.final_total_cents,j.quoted_total_cents)::bigint,app_private.referral_status(r.closed_reason,j.status),r.closed_reason,
  r.commission_type,r.commission_flat_cents,r.commission_percent,r.commission_override_cents,
  app_private.referral_earned(r,j.status,coalesce(j.final_total_cents,j.quoted_total_cents)::bigint),r.created_at
 FROM public.partner_referrals r JOIN public.referral_partners p ON p.company_id=r.company_id AND p.id=r.partner_id
 LEFT JOIN public.jobs j ON j.company_id=r.company_id AND j.id=r.job_id
 WHERE r.company_id=target_company AND (target_partner IS NULL OR r.partner_id=target_partner)
 ORDER BY (r.job_id IS NULL AND r.closed_reason IS NULL) DESC, r.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.list_partner_referrals(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_partner_referrals(uuid,uuid) TO authenticated;

-- Office totals per partner.
CREATE OR REPLACE FUNCTION public.partner_summary(target_company uuid)
RETURNS TABLE(partner_id uuid, referrals bigint, new_referrals bigint, completed bigint, earned_cents bigint, paid_cents bigint, owed_cents bigint,
 earned_this_year_cents bigint, paid_this_year_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE y int;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 SELECT extract(year FROM now() AT TIME ZONE coalesce(c.timezone,'America/Chicago'))::int INTO y FROM public.companies c WHERE c.id=target_company;
 RETURN QUERY WITH e AS (
   SELECT r.partner_id AS pid, r.job_id IS NULL AND r.closed_reason IS NULL AS is_new, j.status='completed' AND r.closed_reason IS NULL AS is_done,
    app_private.referral_earned(r,j.status,coalesce(j.final_total_cents,j.quoted_total_cents)::bigint) AS amt,
    extract(year FROM coalesce((j.actual_end_at AT TIME ZONE 'America/Chicago')::date,j.move_date))::int AS yr
   FROM public.partner_referrals r LEFT JOIN public.jobs j ON j.company_id=r.company_id AND j.id=r.job_id WHERE r.company_id=target_company),
  pay AS (SELECT x.partner_id AS pid,sum(x.amount_cents) AS total,sum(x.amount_cents) FILTER (WHERE extract(year FROM x.paid_on)=y) AS this_year
   FROM public.partner_payouts x WHERE x.company_id=target_company GROUP BY x.partner_id)
 SELECT p.id,(SELECT count(*) FROM e WHERE e.pid=p.id),(SELECT count(*) FROM e WHERE e.pid=p.id AND e.is_new),(SELECT count(*) FROM e WHERE e.pid=p.id AND e.is_done),
  (SELECT coalesce(sum(amt),0) FROM e WHERE e.pid=p.id)::bigint,coalesce(pay.total,0)::bigint,
  ((SELECT coalesce(sum(amt),0) FROM e WHERE e.pid=p.id)-coalesce(pay.total,0))::bigint,
  (SELECT coalesce(sum(amt),0) FROM e WHERE e.pid=p.id AND e.yr=y)::bigint,coalesce(pay.this_year,0)::bigint
 FROM public.referral_partners p LEFT JOIN pay ON pay.pid=p.id WHERE p.company_id=target_company;
END;
$$;
REVOKE ALL ON FUNCTION public.partner_summary(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.partner_summary(uuid) TO authenticated;

-- Office: change a referral. action = 'link_job' (p_job), 'unlink_job', 'close' (p_reason), 'reopen', 'commission' (p_cents, null = automatic).
CREATE OR REPLACE FUNCTION public.update_referral(target_company uuid, target_referral uuid, action text, p_job uuid DEFAULT NULL, p_reason text DEFAULT NULL, p_cents bigint DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.partner_referrals WHERE company_id=target_company AND id=target_referral) THEN RAISE EXCEPTION 'Referral not found'; END IF;
 IF action='link_job' THEN
  IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE company_id=target_company AND id=p_job) THEN RAISE EXCEPTION 'Job not found'; END IF;
  IF EXISTS(SELECT 1 FROM public.partner_referrals WHERE company_id=target_company AND job_id=p_job AND id<>target_referral) THEN RAISE EXCEPTION 'This job is already credited to a partner'; END IF;
  UPDATE public.partner_referrals SET job_id=p_job,closed_reason=NULL WHERE company_id=target_company AND id=target_referral;
 ELSIF action='unlink_job' THEN UPDATE public.partner_referrals SET job_id=NULL WHERE company_id=target_company AND id=target_referral;
 ELSIF action='close' THEN
  IF p_reason NOT IN ('not_moving','no_answer','duplicate','other') THEN RAISE EXCEPTION 'Choose a reason'; END IF;
  UPDATE public.partner_referrals SET closed_reason=p_reason WHERE company_id=target_company AND id=target_referral;
 ELSIF action='reopen' THEN UPDATE public.partner_referrals SET closed_reason=NULL WHERE company_id=target_company AND id=target_referral;
 ELSIF action='commission' THEN
  IF p_cents IS NOT NULL AND p_cents NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'Enter an amount between $0 and $10,000'; END IF;
  UPDATE public.partner_referrals SET commission_override_cents=p_cents WHERE company_id=target_company AND id=target_referral;
 ELSE RAISE EXCEPTION 'Unknown change'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.update_referral(uuid,uuid,text,uuid,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_referral(uuid,uuid,text,uuid,text,bigint) TO authenticated;

-- Office: credit an existing job to a partner (client called us directly but a partner sent them).
CREATE OR REPLACE FUNCTION public.credit_job_to_partner(target_company uuid, target_partner uuid, target_job uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.referral_partners; j public.jobs%ROWTYPE; c public.customers%ROWTYPE; rid uuid;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 SELECT * INTO p FROM public.referral_partners WHERE company_id=target_company AND id=target_partner;
 IF NOT FOUND THEN RAISE EXCEPTION 'Partner not found'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 IF EXISTS(SELECT 1 FROM public.partner_referrals WHERE company_id=target_company AND job_id=target_job) THEN RAISE EXCEPTION 'This job is already credited to a partner'; END IF;
 SELECT * INTO c FROM public.customers WHERE company_id=target_company AND id=j.customer_id;
 INSERT INTO public.partner_referrals(company_id,partner_id,source,client_first,client_last,client_phone,client_email,move_date,job_id,
  commission_type,commission_flat_cents,commission_percent,created_by)
 VALUES(target_company,p.id,'office',coalesce(nullif(c.first_name,''),split_part(j.customer_name,' ',1)),coalesce(nullif(c.last_name,''),nullif(substring(j.customer_name from position(' ' in j.customer_name)+1),j.customer_name)),
  c.phone,c.email,j.move_date,target_job,p.commission_type,p.commission_flat_cents,p.commission_percent,(SELECT auth.uid()))
 RETURNING id INTO rid;
 RETURN rid;
END;
$$;
REVOKE ALL ON FUNCTION public.credit_job_to_partner(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.credit_job_to_partner(uuid,uuid,uuid) TO authenticated;

-- Office: payouts (recorded, not sent).
CREATE OR REPLACE FUNCTION public.record_partner_payout(target_company uuid, target_partner uuid, amount_cents bigint, paid_on date, method text, reference text DEFAULT NULL, note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE pid uuid;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.referral_partners WHERE company_id=target_company AND id=target_partner) THEN RAISE EXCEPTION 'Partner not found'; END IF;
 IF amount_cents IS NULL OR amount_cents NOT BETWEEN 1 AND 10000000 THEN RAISE EXCEPTION 'Enter the amount paid'; END IF;
 IF paid_on IS NULL THEN RAISE EXCEPTION 'Enter the date paid'; END IF;
 IF method NOT IN ('zelle','check','cash','other') THEN RAISE EXCEPTION 'Choose how it was paid'; END IF;
 INSERT INTO public.partner_payouts(company_id,partner_id,amount_cents,paid_on,method,reference,note)
 VALUES(target_company,target_partner,amount_cents,paid_on,method,nullif(left(btrim(coalesce(reference,'')),100),''),nullif(left(btrim(coalesce(note,'')),500),''))
 RETURNING id INTO pid;
 RETURN pid;
END;
$$;
REVOKE ALL ON FUNCTION public.record_partner_payout(uuid,uuid,bigint,date,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_partner_payout(uuid,uuid,bigint,date,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_partner_payout(target_company uuid, target_payout uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 DELETE FROM public.partner_payouts WHERE company_id=target_company AND id=target_payout;
 IF NOT FOUND THEN RAISE EXCEPTION 'Payout not found'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_partner_payout(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_partner_payout(uuid,uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
