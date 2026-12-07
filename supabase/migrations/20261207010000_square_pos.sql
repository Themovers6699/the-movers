-- Square card payments, step 2: the crew charges the card in the Square Point of Sale app (owner request 2026-12-06).
-- Run after 20261207000000_square_payments.sql. Safe to run again; keeps all data.
-- The crew leader taps "Charge in Square"; the Square app opens with the amount; when Square sends the phone back, the
-- server asks Square to confirm the payment and records it here (also recorded from Square's payment notice if the
-- phone never comes back). Each charge carries a one-time code so only the phone that started it can finish it.
BEGIN;

CREATE TABLE IF NOT EXISTS public.square_pos_charges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 10000000),
 card_fee_cents bigint NOT NULL DEFAULT 0 CHECK (card_fee_cents BETWEEN 0 AND 1000000),
 tip_cents bigint NOT NULL DEFAULT 0 CHECK (tip_cents BETWEEN 0 AND 10000000),
 token_hash text NOT NULL,
 status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','paid','cancelled')),
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 order_id text UNIQUE,
 payment_id text UNIQUE,
 paid_cents bigint,
 paid_at timestamptz,
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE INDEX IF NOT EXISTS square_pos_charges_job_idx ON public.square_pos_charges(company_id,job_id,created_at DESC);
ALTER TABLE public.square_pos_charges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.square_pos_charges FROM PUBLIC,anon,authenticated;
GRANT SELECT (id,company_id,job_id,amount_cents,card_fee_cents,tip_cents,status,created_by,created_at,paid_cents,paid_at) ON public.square_pos_charges TO authenticated;
GRANT ALL ON public.square_pos_charges TO service_role;
DROP POLICY IF EXISTS square_pos_charges_read ON public.square_pos_charges;
CREATE POLICY square_pos_charges_read ON public.square_pos_charges FOR SELECT TO authenticated USING (app_private.is_office(company_id) OR app_private.is_job_leader(company_id,job_id));
DROP TRIGGER IF EXISTS audit_row ON public.square_pos_charges;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.square_pos_charges FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- Crew leader (or office) starts a charge: same rules as "Record payment" (finished job, not more than the balance,
-- card fee at most 3%). Returns the charge and its one-time code (only a fingerprint of the code is kept).
CREATE OR REPLACE FUNCTION public.start_pos_charge(target_company uuid, target_job uuid, amount_cents bigint, card_fee_cents bigint DEFAULT 0, tip_cents bigint DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; b jsonb; tok text; cid uuid;
BEGIN
 IF NOT app_private.can_run_job(target_company,target_job) THEN RAISE EXCEPTION 'Only the crew leader or the office can charge the card'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 IF j.status<>'completed' THEN RAISE EXCEPTION 'Finish the job before collecting payment'; END IF;
 b:=app_private.job_bill(target_company,target_job);
 IF coalesce(amount_cents,0)<=0 THEN RAISE EXCEPTION 'Enter the amount'; END IF;
 IF amount_cents>(b->>'balance_cents')::bigint THEN RAISE EXCEPTION 'That is more than the balance due (%)', to_char((b->>'balance_cents')::bigint/100.0,'FM$999,990.00'); END IF;
 IF coalesce(card_fee_cents,0)<0 OR card_fee_cents>round(amount_cents*0.03)+1 THEN RAISE EXCEPTION 'The card fee is 3%% of the amount'; END IF;
 IF coalesce(tip_cents,0)<0 OR tip_cents>10000000 THEN RAISE EXCEPTION 'Check the tip amount'; END IF;
 tok:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
 INSERT INTO public.square_pos_charges(company_id,job_id,amount_cents,card_fee_cents,tip_cents,token_hash,created_by)
 VALUES(target_company,target_job,amount_cents,coalesce(card_fee_cents,0),coalesce(tip_cents,0),encode(sha256(convert_to(tok,'UTF8')),'hex'),(SELECT auth.uid()))
 RETURNING id INTO cid;
 RETURN jsonb_build_object('id',cid,'token',tok,'total_cents',amount_cents+coalesce(card_fee_cents,0)+coalesce(tip_cents,0),'invoice',upper(left(replace(target_job::text,'-',''),8)));
END;
$$;
REVOKE ALL ON FUNCTION public.start_pos_charge(uuid,uuid,bigint,bigint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.start_pos_charge(uuid,uuid,bigint,bigint,bigint) TO authenticated;

-- Server only: the charge for a one-time code (the phone coming back from the Square app may not be signed in).
CREATE OR REPLACE FUNCTION public.pos_charge_check(p_charge uuid, p_token text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object('id',c.id,'company_id',c.company_id,'job_id',c.job_id,'amount_cents',c.amount_cents,'card_fee_cents',c.card_fee_cents,'tip_cents',c.tip_cents,'status',c.status,'paid_cents',c.paid_cents)
 FROM public.square_pos_charges c WHERE c.id=p_charge AND p_token ~ '^[a-f0-9]{64}$' AND c.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
$$;
REVOKE ALL ON FUNCTION public.pos_charge_check(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_charge_check(uuid,text) TO service_role;

-- Server only: Square confirmed the payment. p_paid_cents excludes any tip added in the Square app (p_square_tip_cents).
-- Recorded once (per charge, per Square order and per Square payment); locks the job like "Record payment".
CREATE OR REPLACE FUNCTION public.record_pos_payment(p_charge uuid, p_order_id text, p_payment_id text, p_paid_cents bigint, p_square_tip_cents bigint DEFAULT 0)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.square_pos_charges%ROWTYPE; base bigint; b jsonb;
BEGIN
 IF p_charge IS NULL OR p_payment_id IS NULL OR coalesce(p_paid_cents,0)<=0 THEN RETURN 'invalid'; END IF;
 SELECT * INTO c FROM public.square_pos_charges WHERE id=p_charge FOR UPDATE;
 IF NOT FOUND THEN RETURN 'unknown'; END IF;
 IF c.status='paid' OR EXISTS(SELECT 1 FROM public.payment_records WHERE reference=p_payment_id AND method IN ('card','square'))
  OR EXISTS(SELECT 1 FROM public.square_pos_charges WHERE (order_id=p_order_id OR payment_id=p_payment_id) AND id<>c.id) THEN RETURN 'duplicate'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(c.job_id::text,1));
 base:=greatest(1,p_paid_cents-c.card_fee_cents-c.tip_cents);
 UPDATE public.square_pos_charges SET status='paid',order_id=p_order_id,payment_id=p_payment_id,paid_cents=p_paid_cents+coalesce(p_square_tip_cents,0),paid_at=now() WHERE id=c.id;
 INSERT INTO public.payment_records(company_id,job_id,method,amount_cents,payment_date,reference,notes,status,tip_cents,card_fee_cents,recorded_by)
 VALUES(c.company_id,c.job_id,'card',base,app_private.company_today(c.company_id),p_payment_id,'Charged in the Square app','confirmed',
  c.tip_cents+greatest(0,coalesce(p_square_tip_cents,0)),least(c.card_fee_cents,greatest(0,p_paid_cents-base)),c.created_by);
 b:=app_private.job_bill(c.company_id,c.job_id);
 UPDATE public.jobs SET locked_at=coalesce(locked_at,now()),billed_minutes=(b->>'billed_minutes')::integer,final_total_cents=(b->>'subtotal_cents')::bigint
  WHERE company_id=c.company_id AND id=c.job_id;
 RETURN 'payment';
END;
$$;
REVOKE ALL ON FUNCTION public.record_pos_payment(uuid,text,text,bigint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_pos_payment(uuid,text,text,bigint,bigint) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
