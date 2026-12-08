-- Square app charges: a real backup when the phone doesn't come back (owner's live test 2026-12-08: on Android the
-- Square app stays on its "done" screen until New Sale is tapped, and Square's payment notice has no tag to match).
-- Run after 20261209010000_reserve_online.sql. Safe to run again; keeps all data.
-- match_pos_charge: Square's notice of a payment that isn't a pay link -> the charge just started in our app for that
-- exact total (amount + card fee + tip), started in the 30 minutes before the payment. Only when every such charge is on
-- the same job (the newest one is used), and nobody has already recorded a card payment on that job by hand since.
-- record_pos_payment then records it once (a Square payment already recorded is never recorded again).
BEGIN;

CREATE INDEX IF NOT EXISTS square_pos_charges_started_idx ON public.square_pos_charges(created_at) WHERE status='started';

CREATE OR REPLACE FUNCTION public.match_pos_charge(p_total_cents bigint, p_paid_at timestamptz DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t timestamptz:=coalesce(p_paid_at,now()); jobs integer; pick public.square_pos_charges%ROWTYPE;
BEGIN
 IF coalesce(p_total_cents,0)<=0 THEN RETURN NULL; END IF;
 SELECT count(DISTINCT c.job_id) INTO jobs FROM public.square_pos_charges c
 WHERE c.status='started' AND c.amount_cents+c.card_fee_cents+c.tip_cents=p_total_cents AND c.created_at BETWEEN t-interval '30 minutes' AND t+interval '2 minutes';
 IF jobs<>1 THEN RETURN NULL; END IF;
 SELECT * INTO pick FROM public.square_pos_charges c
 WHERE c.status='started' AND c.amount_cents+c.card_fee_cents+c.tip_cents=p_total_cents AND c.created_at BETWEEN t-interval '30 minutes' AND t+interval '2 minutes'
 ORDER BY c.created_at DESC LIMIT 1;
 -- Already entered by hand ("Record payment") after the charge started: leave it alone so it isn't counted twice.
 IF EXISTS(SELECT 1 FROM public.payment_records r WHERE r.company_id=pick.company_id AND r.job_id=pick.job_id AND r.method IN ('card','square')
   AND r.recorded_at>=pick.created_at) THEN RETURN NULL; END IF;
 RETURN pick.id;
END;
$$;
REVOKE ALL ON FUNCTION public.match_pos_charge(bigint,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.match_pos_charge(bigint,timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
