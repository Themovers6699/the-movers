-- "Reserve My Spot" (owner request 2026-12-08). Run after 20261209000000_points_corrections.sql. Safe to run again.
-- The estimate email gets a button. Its link opens the agreement page (job_proposals row whose content kind is
-- 'estimate', with the terms): the customer agrees to the terms, then pays the deposit by card. When Square confirms
-- that deposit, the estimate is booked automatically (owner: booked only after the deposit is paid) and stamped
-- booked_online_at; the office gets the Jobs badge plus an email (owner: book it and alert the office).
BEGIN;

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS booked_online_at timestamptz;
-- Only deposit links opened from a reservation book the job (an office deposit link on an estimate does not).
ALTER TABLE public.square_pay_links ADD COLUMN IF NOT EXISTS books_job boolean NOT NULL DEFAULT false;

-- The page also needs to know whether this is a reservation and whether the date has passed.
CREATE OR REPLACE FUNCTION public.get_proposal(token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.job_proposals%ROWTYPE; j public.jobs%ROWTYPE; newest boolean;
BEGIN
 IF token IS NULL OR token !~ '^[A-Za-z0-9_-]{32,100}$' THEN RAISE EXCEPTION 'This link is not valid. Please use the link in your latest email from The Movers.'; END IF;
 SELECT * INTO p FROM public.job_proposals WHERE token_hash=encode(sha256(convert_to(token,'UTF8')),'hex');
 IF NOT FOUND THEN RAISE EXCEPTION 'This link is not valid. Please use the link in your latest email from The Movers.'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=p.company_id AND id=p.job_id;
 newest:=NOT EXISTS(SELECT 1 FROM public.job_proposals o WHERE o.company_id=p.company_id AND o.job_id=p.job_id AND (o.sent_at,o.id)>(p.sent_at,p.id));
 RETURN jsonb_build_object('content',p.content,'sent_at',p.sent_at,'agreed_at',p.agreed_at,'agreed_name',p.agreed_name,'newest',newest,'job_status',j.status,
  'kind',coalesce(p.content->>'kind','proposal'),'date_passed',j.move_date<app_private.company_today(p.company_id));
END;
$$;
REVOKE ALL ON FUNCTION public.get_proposal(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_proposal(text) TO anon,authenticated;

-- Agreeing: a Written Proposal needs a booked job (as before); a reservation needs a still-open estimate with a date ahead.
CREATE OR REPLACE FUNCTION public.agree_to_proposal(token text, signer_name text, user_agent text DEFAULT NULL, sms_opt_in boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.job_proposals%ROWTYPE; j public.jobs%ROWTYPE; ip text;
BEGIN
 IF token IS NULL OR token !~ '^[A-Za-z0-9_-]{32,100}$' THEN RAISE EXCEPTION 'This link is not valid. Please use the link in your latest email from The Movers.'; END IF;
 signer_name:=btrim(regexp_replace(coalesce(signer_name,''),'\s+',' ','g'));
 IF length(signer_name)<2 OR length(signer_name)>100 THEN RAISE EXCEPTION 'Please type your full name'; END IF;
 SELECT * INTO p FROM public.job_proposals WHERE token_hash=encode(sha256(convert_to(token,'UTF8')),'hex') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'This link is not valid. Please use the link in your latest email from The Movers.'; END IF;
 IF p.agreed_at IS NOT NULL THEN RETURN jsonb_build_object('agreed_at',p.agreed_at,'agreed_name',p.agreed_name); END IF;
 IF EXISTS(SELECT 1 FROM public.job_proposals o WHERE o.company_id=p.company_id AND o.job_id=p.job_id AND (o.sent_at,o.id)>(p.sent_at,p.id)) THEN
  RAISE EXCEPTION 'This proposal was replaced by a newer one. Please open the link in your latest email from The Movers.'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=p.company_id AND id=p.job_id;
 IF coalesce(p.content->>'kind','proposal')='estimate' THEN
  IF j.status IS DISTINCT FROM 'estimate' THEN RAISE EXCEPTION 'This estimate can no longer be reserved online. Please call The Movers at 469-200-6699.'; END IF;
  IF j.move_date<app_private.company_today(p.company_id) THEN RAISE EXCEPTION 'This move date has passed. Please call The Movers at 469-200-6699 to choose a new date.'; END IF;
 ELSIF j.status IS DISTINCT FROM 'booked' THEN RAISE EXCEPTION 'This move can no longer be confirmed online. Please call The Movers at 469-200-6699.'; END IF;
 ip:=left(btrim(split_part(coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-forwarded-for',''),',',1)),100);
 UPDATE public.job_proposals SET agreed_at=now(),agreed_name=signer_name,agreed_ip=nullif(ip,''),agreed_user_agent=left(user_agent,300),agreed_sms=coalesce(sms_opt_in,false)
 WHERE id=p.id RETURNING * INTO p;
 IF coalesce(sms_opt_in,false) AND j.customer_id IS NOT NULL THEN
  UPDATE public.customers SET sms_consent_at=now(),sms_consent_source='proposal',sms_consent_by=NULL
  WHERE company_id=p.company_id AND id=j.customer_id AND sms_consent_at IS NULL;
 END IF;
 RETURN jsonb_build_object('agreed_at',p.agreed_at,'agreed_name',p.agreed_name);
END;
$$;
REVOKE ALL ON FUNCTION public.agree_to_proposal(text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agree_to_proposal(text,text,text,boolean) TO anon,authenticated;

-- The agreement link -> its job (server only), for the deposit button. Written Proposal: latest one of a booked job.
-- Reservation: latest one, agreed, still an estimate, date not passed; books_job tells the server to book on payment.
CREATE OR REPLACE FUNCTION public.square_proposal_job(token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.job_proposals%ROWTYPE; j public.jobs%ROWTYPE;
BEGIN
 IF token IS NULL OR token !~ '^[A-Za-z0-9_-]{32,100}$' THEN RETURN NULL; END IF;
 SELECT * INTO p FROM public.job_proposals WHERE token_hash=encode(sha256(convert_to(token,'UTF8')),'hex');
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.job_proposals o WHERE o.company_id=p.company_id AND o.job_id=p.job_id AND (o.sent_at,o.id)>(p.sent_at,p.id)) THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=p.company_id AND id=p.job_id;
 IF coalesce(p.content->>'kind','proposal')='estimate' THEN
  IF j.status IS DISTINCT FROM 'estimate' OR p.agreed_at IS NULL OR j.move_date<app_private.company_today(p.company_id) THEN RETURN NULL; END IF;
  RETURN public.square_job_info(p.company_id,p.job_id)||jsonb_build_object('books_job',true);
 END IF;
 IF j.status IS DISTINCT FROM 'booked' THEN RETURN NULL; END IF;
 RETURN public.square_job_info(p.company_id,p.job_id);
END;
$$;
REVOKE ALL ON FUNCTION public.square_proposal_job(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.square_proposal_job(text) TO service_role;

-- Square says a payment is complete (server only). As before, plus: a reservation deposit books the estimate
-- ('booked_online'). If the estimate was cancelled or booked by the office meanwhile, the deposit is just recorded.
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
 base:=greatest(1,p_amount_cents-l.card_fee_cents);
 IF l.kind='deposit' OR j.status<>'completed' THEN
  UPDATE public.jobs SET deposit_paid_cents=deposit_paid_cents+base WHERE company_id=l.company_id AND id=l.job_id;
  IF l.books_job AND j.status='estimate' THEN
   UPDATE public.jobs SET status='booked',booked_online_at=now() WHERE company_id=l.company_id AND id=l.job_id;
   RETURN 'booked_online';
  END IF;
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
