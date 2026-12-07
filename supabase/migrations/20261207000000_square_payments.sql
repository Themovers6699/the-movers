-- Square card payments, step 1 (owner request 2026-12-06). Run after 20261206010000_messages.sql. Safe to run again; keeps all data.
-- Owner decisions: online deposit (from the Written Proposal page), office pay links (deposit / balance / any amount),
-- 3% card fee on the balance only (never on deposits). Payments record themselves when Square says they are complete
-- (movers-square-webhook). Crew "charge card in the Square app" is step 2.
--  * A payment before the move is finished (or any deposit link) adds to the job's "deposit paid".
--  * A payment after the move goes into the job's payments as 'square' (with its card fee) and locks the job, like
--    the crew's "Record payment".
BEGIN;

CREATE TABLE IF NOT EXISTS public.square_pay_links (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('deposit','balance','custom')),
 amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 100 AND 10000000),
 card_fee_cents bigint NOT NULL DEFAULT 0 CHECK (card_fee_cents BETWEEN 0 AND 1000000),
 status text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating','open','paid','failed','cancelled')),
 square_link_id text,
 url text CHECK (url IS NULL OR url ~ '^https://'),
 order_id text UNIQUE,
 created_by uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 square_payment_id text UNIQUE,
 paid_cents bigint,
 paid_at timestamptz,
 receipt_url text,
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE INDEX IF NOT EXISTS square_pay_links_job_idx ON public.square_pay_links(company_id,job_id,created_at DESC);
ALTER TABLE public.square_pay_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.square_pay_links FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.square_pay_links TO authenticated;
GRANT ALL ON public.square_pay_links TO service_role;
DROP POLICY IF EXISTS square_pay_links_read ON public.square_pay_links;
CREATE POLICY square_pay_links_read ON public.square_pay_links FOR SELECT TO authenticated USING (app_private.is_office(company_id));
DROP TRIGGER IF EXISTS audit_row ON public.square_pay_links;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.square_pay_links FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

-- Pay links emailed from the office are logged with the job's other emails.
ALTER TABLE public.customer_emails DROP CONSTRAINT IF EXISTS customer_emails_kind_check;
ALTER TABLE public.customer_emails ADD CONSTRAINT customer_emails_kind_check CHECK (kind IN ('estimate','confirmation','proposal','review','work_order','reminder','pay_link'));

-- What a pay link needs to know about a job (server only): status, bill, deposit still due, customer contact.
CREATE OR REPLACE FUNCTION public.square_job_info(target_company uuid, target_job uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; c public.customers%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.customers WHERE company_id=j.company_id AND id=j.customer_id;
 RETURN jsonb_build_object('company_id',j.company_id,'job_id',j.id,'status',j.status,'move_date',j.move_date,
  'invoice',upper(left(replace(j.id::text,'-',''),8)),
  'deposit_due_cents',greatest(0,coalesce(j.deposit_required_cents,0)-j.deposit_paid_cents),
  'bill',app_private.job_bill(j.company_id,j.id),
  'customer',jsonb_build_object('name',coalesce(c.name,j.customer_name),'first_name',coalesce(c.first_name,split_part(j.customer_name,' ',1)),'email',c.email,'phone',c.phone));
END;
$$;
REVOKE ALL ON FUNCTION public.square_job_info(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.square_job_info(uuid,uuid) TO service_role;

-- The Written Proposal link -> its job (server only), for the customer's "Pay deposit" button. Latest proposal of a booked job only.
CREATE OR REPLACE FUNCTION public.square_proposal_job(token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.job_proposals%ROWTYPE;
BEGIN
 IF token IS NULL OR token !~ '^[A-Za-z0-9_-]{32,100}$' THEN RETURN NULL; END IF;
 SELECT * INTO p FROM public.job_proposals WHERE token_hash=encode(sha256(convert_to(token,'UTF8')),'hex');
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.job_proposals o WHERE o.company_id=p.company_id AND o.job_id=p.job_id AND (o.sent_at,o.id)>(p.sent_at,p.id)) THEN RETURN NULL; END IF;
 IF (SELECT status FROM public.jobs WHERE company_id=p.company_id AND id=p.job_id) IS DISTINCT FROM 'booked' THEN RETURN NULL; END IF;
 RETURN public.square_job_info(p.company_id,p.job_id);
END;
$$;
REVOKE ALL ON FUNCTION public.square_proposal_job(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.square_proposal_job(text) TO service_role;

-- Square says a payment is complete (server only). Recorded once per Square payment, whatever Square resends.
CREATE OR REPLACE FUNCTION public.record_square_payment(p_order_id text, p_payment_id text, p_amount_cents bigint, p_receipt_url text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.square_pay_links%ROWTYPE; j public.jobs%ROWTYPE; who uuid; base bigint; b jsonb;
BEGIN
 IF p_order_id IS NULL OR p_payment_id IS NULL OR coalesce(p_amount_cents,0)<=0 THEN RETURN 'invalid'; END IF;
 SELECT * INTO l FROM public.square_pay_links WHERE order_id=p_order_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'unknown'; END IF;
 IF l.status='paid' OR EXISTS(SELECT 1 FROM public.square_pay_links WHERE square_payment_id=p_payment_id) THEN RETURN 'duplicate'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(l.job_id::text,1));
 SELECT * INTO j FROM public.jobs WHERE company_id=l.company_id AND id=l.job_id FOR UPDATE;
 UPDATE public.square_pay_links SET status='paid',square_payment_id=p_payment_id,paid_cents=p_amount_cents,paid_at=now(),
  receipt_url=CASE WHEN p_receipt_url ~ '^https://' THEN left(p_receipt_url,500) END WHERE id=l.id;
 -- The card fee was added on top; whatever was paid beyond it counts toward the move.
 base:=greatest(1,p_amount_cents-l.card_fee_cents);
 IF l.kind='deposit' OR j.status<>'completed' THEN
  UPDATE public.jobs SET deposit_paid_cents=deposit_paid_cents+base WHERE company_id=l.company_id AND id=l.job_id;
  RETURN 'deposit';
 END IF;
 who:=coalesce((SELECT m.user_id FROM public.company_members m WHERE m.company_id=l.company_id AND m.user_id=l.created_by),
  (SELECT m.user_id FROM public.company_members m WHERE m.company_id=l.company_id AND m.role='owner' ORDER BY m.active DESC LIMIT 1));
 INSERT INTO public.payment_records(company_id,job_id,method,amount_cents,payment_date,reference,notes,status,tip_cents,card_fee_cents,recorded_by)
 VALUES(l.company_id,l.job_id,'square',base,app_private.company_today(l.company_id),p_payment_id,'Paid online with Square','confirmed',0,
  least(l.card_fee_cents,p_amount_cents-base),who);
 b:=app_private.job_bill(l.company_id,l.job_id);
 UPDATE public.jobs SET locked_at=coalesce(locked_at,now()),billed_minutes=(b->>'billed_minutes')::integer,final_total_cents=(b->>'subtotal_cents')::bigint
  WHERE company_id=l.company_id AND id=l.job_id;
 RETURN 'payment';
END;
$$;
REVOKE ALL ON FUNCTION public.record_square_payment(text,text,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_square_payment(text,text,bigint,text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
