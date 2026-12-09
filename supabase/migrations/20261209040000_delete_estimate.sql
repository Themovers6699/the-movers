-- Delete an unwanted estimate (owner request 2026-12-08: old estimates clutter the list).
-- Run after 20261209030000_load_terms.sql. Safe to run again; keeps all data.
-- delete_estimate(): office only; the job must still be an estimate. Refused when money is involved (a deposit or
-- payment recorded, a paid Square link or any Square app charge) or when the job has anything that should be kept
-- (photos, documents, signatures, time entries, complaints, or any other record linked to it that is not listed
-- below), or while a deposit page the customer opened in the last 7 days could still be paid. Otherwise its stops, add-ons, sent estimates/agreement links, email and text logs, unpaid pay links, notes
-- and crew are removed with it; a partner referral, attendance or points line just loses the link to the job.
-- Every row removed is kept in the audit log (who and when), so a mistake can still be looked up.
BEGIN;

CREATE OR REPLACE FUNCTION public.delete_estimate(target_company uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; t regclass; found boolean;
 handled text[]:=ARRAY['public.job_stops','public.job_line_items','public.job_proposals','public.customer_emails','public.customer_texts',
  'public.customer_feedback_links','public.truck_alerts','public.job_assignments','public.job_office_notes','public.job_notes',
  'public.square_pay_links','public.square_pos_charges','public.payment_records','public.partner_referrals','public.attendance_events','public.point_awards'];
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
 IF j.status<>'estimate' THEN RAISE EXCEPTION 'Only estimates can be deleted. A booked job can be cancelled instead.'; END IF;
 IF coalesce(j.deposit_paid_cents,0)>0
  OR EXISTS(SELECT 1 FROM public.payment_records WHERE company_id=target_company AND job_id=target_job)
  OR EXISTS(SELECT 1 FROM public.square_pay_links WHERE company_id=target_company AND job_id=target_job AND (status='paid' OR paid_at IS NOT NULL))
  OR EXISTS(SELECT 1 FROM public.square_pos_charges WHERE company_id=target_company AND job_id=target_job) THEN
  RAISE EXCEPTION 'This estimate has a payment on it, so it cannot be deleted.';
 END IF;
 -- The customer opened the deposit page lately: they may still pay it.
 IF EXISTS(SELECT 1 FROM public.square_pay_links WHERE company_id=target_company AND job_id=target_job AND status IN ('creating','open') AND created_at>now()-interval '7 days') THEN
  RAISE EXCEPTION 'The customer opened the card payment page for this estimate in the last 7 days and may still pay, so it cannot be deleted yet.';
 END IF;
 -- Anything else linked to the job (photos, documents, signatures, time, complaints, future tables) keeps it.
 FOR t IN SELECT c.conrelid::regclass FROM pg_catalog.pg_constraint c
  WHERE c.contype='f' AND c.confrelid='public.jobs'::regclass AND NOT (c.conrelid::regclass::text = ANY(handled)) LOOP
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE company_id=$1 AND job_id=$2)',t) INTO found USING target_company,target_job;
  IF found THEN RAISE EXCEPTION 'This estimate has photos, documents or other saved records, so it cannot be deleted.'; END IF;
 END LOOP;
 UPDATE public.partner_referrals SET job_id=NULL WHERE company_id=target_company AND job_id=target_job;
 UPDATE public.attendance_events SET job_id=NULL WHERE company_id=target_company AND job_id=target_job;
 UPDATE public.point_awards SET job_id=NULL WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.job_stops WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.job_line_items WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.job_proposals WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.customer_emails WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.customer_texts WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.customer_feedback_links WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.truck_alerts WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.job_assignments WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.job_office_notes WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.job_notes WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.square_pay_links WHERE company_id=target_company AND job_id=target_job;
 DELETE FROM public.jobs WHERE company_id=target_company AND id=target_job;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_estimate(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_estimate(uuid,uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
