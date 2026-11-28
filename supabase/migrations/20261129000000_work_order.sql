-- Phase 2B/2C: the signed work order on the crew leader's phone (owner request 2026-11-29).
-- Run after 20261128030000_reviews_complaints.sql. Safe to run again; keeps all data.
-- Owner decisions (2026-11-29):
--  * The customer signs on the phone, one block per page: Proposal (signature), Carrier's Liability (initials),
--    Limitation of Liability (initials), Order for Service (signature), and after the move the Delivery Receipt
--    (signature). The crew leader signs once for The Movers. No contract, no job: start_job needs pages 1-4 + The Movers.
--  * Crew leader: pause/resume, manual start/finish edits, add-ons and packing materials with quantities, discount up to
--    20% (earlier decision). Everything locks once a payment is recorded (earlier decision); the office can still fix.
--  * Payments: cash, check, Zelle or card (recorded; Square connection later) plus tip; 3% card fee added by default.
--  * Signed work order PDFs are kept in job_documents (private storage bucket job-documents).
--  * Photos keep when and where they were taken.
BEGIN;

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS break_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS paused_at timestamptz;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS discount_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS discount_reason text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS deposit_paid_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS proposal_type text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS special_notes text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS locked_at timestamptz;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS billed_minutes integer;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS final_total_cents bigint;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='jobs_work_order_values' AND conrelid='public.jobs'::regclass) THEN
  ALTER TABLE public.jobs ADD CONSTRAINT jobs_work_order_values CHECK (break_minutes>=0 AND discount_cents>=0 AND deposit_paid_cents>=0
   AND (proposal_type IS NULL OR proposal_type IN ('binding','not_to_exceed')));
 END IF;
END $$;

ALTER TABLE public.job_photos ADD COLUMN IF NOT EXISTS taken_at timestamptz;
ALTER TABLE public.job_photos ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE public.job_photos ADD COLUMN IF NOT EXISTS longitude double precision;
ALTER TABLE public.job_photos ADD COLUMN IF NOT EXISTS accuracy_m real;

-- Payments: card added (Square is connected later); tip and card fee kept per payment. Crew record payments only
-- through record_job_payment() so the job is always locked and totals saved.
ALTER TABLE public.payment_records ADD COLUMN IF NOT EXISTS tip_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE public.payment_records ADD COLUMN IF NOT EXISTS card_fee_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE public.payment_records DROP CONSTRAINT IF EXISTS payment_records_method_check;
ALTER TABLE public.payment_records ADD CONSTRAINT payment_records_method_check CHECK (method IN ('cash','zelle','check','square','card'));
DROP POLICY IF EXISTS payment_insert ON public.payment_records;

CREATE TABLE IF NOT EXISTS public.job_signatures (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 page text NOT NULL CHECK (page IN ('proposal','liability','limitation','order','delivery','movers')),
 mark text NOT NULL CHECK (mark IN ('signature','initials')),
 signer_name text NOT NULL CHECK (length(btrim(signer_name)) BETWEEN 1 AND 100),
 image text NOT NULL CHECK (image LIKE 'data:image/png;base64,%' AND length(image) BETWEEN 100 AND 400000),
 page_text text NOT NULL CHECK (length(page_text) BETWEEN 10 AND 20000),
 details jsonb NOT NULL DEFAULT '{}'::jsonb,
 signed_at timestamptz NOT NULL DEFAULT now(),
 signed_by uuid NOT NULL,
 latitude double precision,
 longitude double precision,
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE INDEX IF NOT EXISTS job_signatures_job_idx ON public.job_signatures(company_id,job_id,page,signed_at DESC);
ALTER TABLE public.job_signatures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_signatures FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.job_signatures TO authenticated;
GRANT ALL ON public.job_signatures TO service_role;
DROP POLICY IF EXISTS job_signatures_read ON public.job_signatures;
CREATE POLICY job_signatures_read ON public.job_signatures FOR SELECT TO authenticated USING (app_private.is_office(company_id) OR app_private.is_job_leader(company_id,job_id));
DROP TRIGGER IF EXISTS audit_row ON public.job_signatures;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.job_signatures FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

CREATE TABLE IF NOT EXISTS public.job_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('work_order')),
 object_path text NOT NULL UNIQUE,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id),
 CHECK (object_path LIKE company_id::text||'/'||job_id::text||'/%')
);
ALTER TABLE public.job_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_documents FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.job_documents TO authenticated;
GRANT ALL ON public.job_documents TO service_role;
DROP POLICY IF EXISTS job_documents_read ON public.job_documents;
CREATE POLICY job_documents_read ON public.job_documents FOR SELECT TO authenticated USING (app_private.is_office(company_id) OR app_private.is_job_leader(company_id,job_id));
DROP TRIGGER IF EXISTS audit_row ON public.job_documents;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.job_documents FOR EACH ROW EXECUTE FUNCTION app_private.audit_row();

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('job-documents','job-documents',false,10485760,ARRAY['application/pdf']) ON CONFLICT(id) DO NOTHING;
DROP POLICY IF EXISTS job_documents_files_read ON storage.objects;
CREATE POLICY job_documents_files_read ON storage.objects FOR SELECT TO authenticated USING(bucket_id='job-documents' AND app_private.storage_allowed(name,false)
 AND (app_private.is_office(((storage.foldername(name))[1])::uuid) OR app_private.is_job_leader(((storage.foldername(name))[1])::uuid,((storage.foldername(name))[2])::uuid)));
DROP POLICY IF EXISTS job_documents_files_upload ON storage.objects;
CREATE POLICY job_documents_files_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK(bucket_id='job-documents' AND app_private.storage_allowed(name,true)
 AND (app_private.is_office(((storage.foldername(name))[1])::uuid) OR app_private.is_job_leader(((storage.foldername(name))[1])::uuid,((storage.foldername(name))[2])::uuid)));

CREATE OR REPLACE FUNCTION app_private.can_run_job(c uuid, j uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT app_private.is_office(c) OR app_private.is_job_leader(c,j);
$$;
REVOKE ALL ON FUNCTION app_private.can_run_job(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- The live bill for a job: actual time (minus breaks and any running pause), minimum and increments, add-ons, discount,
-- deposit, payments, card fees and tips. Same numbers on the phone, in the PDF and in the saved totals.
CREATE OR REPLACE FUNCTION app_private.job_bill(c uuid, jid uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; worked integer:=0; billed integer:=0; labor bigint:=0; base bigint; addons bigint; subtotal bigint; paid bigint; fees bigint; tips bigint;
BEGIN
 SELECT * INTO j FROM public.jobs WHERE company_id=c AND id=jid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF j.actual_start_at IS NOT NULL THEN
  worked:=greatest(0,floor(extract(epoch FROM (coalesce(j.actual_end_at,now())-j.actual_start_at))/60)::integer - j.break_minutes
   - CASE WHEN j.paused_at IS NOT NULL AND j.actual_end_at IS NULL THEN floor(extract(epoch FROM (now()-j.paused_at))/60)::integer ELSE 0 END);
 END IF;
 addons:=coalesce((SELECT sum(total_cents) FROM public.job_line_items WHERE company_id=c AND job_id=jid),0);
 IF j.pricing_model='hourly' THEN
  billed:=greatest(j.minimum_minutes, ceil(worked::numeric/j.billing_increment_minutes)::integer*j.billing_increment_minutes);
  labor:=round(coalesce(j.hourly_rate_cents,0)*billed::numeric/60)::bigint;
  base:=labor+coalesce(j.service_charge_cents,0);
 ELSE base:=coalesce(j.flat_rate_cents,0); END IF;
 subtotal:=greatest(0,base+addons-j.discount_cents);
 SELECT coalesce(sum(amount_cents),0),coalesce(sum(card_fee_cents),0),coalesce(sum(tip_cents),0) INTO paid,fees,tips
  FROM public.payment_records WHERE company_id=c AND job_id=jid AND status<>'void';
 RETURN jsonb_build_object('worked_minutes',worked,'billed_minutes',billed,'hourly_rate_cents',j.hourly_rate_cents,'labor_cents',labor,
  'service_charge_cents',CASE WHEN j.pricing_model='hourly' THEN coalesce(j.service_charge_cents,0) ELSE 0 END,'flat_rate_cents',j.flat_rate_cents,
  'add_ons_cents',addons,'discount_cents',j.discount_cents,'subtotal_cents',subtotal,'deposit_paid_cents',j.deposit_paid_cents,
  'owed_cents',greatest(0,subtotal-j.deposit_paid_cents),'paid_cents',paid,'card_fee_cents',fees,'tip_cents',tips,
  'balance_cents',greatest(0,subtotal-j.deposit_paid_cents-paid));
END;
$$;
REVOKE ALL ON FUNCTION app_private.job_bill(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION app_private.require_open_job(c uuid, jid uuid)
RETURNS public.jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
 IF NOT app_private.can_run_job(c,jid) THEN RAISE EXCEPTION 'Only the crew leader or the office can change this job'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(jid::text,1));
 SELECT * INTO j FROM public.jobs WHERE company_id=c AND id=jid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 IF j.status NOT IN ('booked','in_progress','completed') THEN RAISE EXCEPTION 'This job is %', replace(j.status,'_',' '); END IF;
 IF j.locked_at IS NOT NULL AND NOT app_private.is_office(c) THEN RAISE EXCEPTION 'Payment has been recorded, so this job is locked. Ask the office to make changes.'; END IF;
 RETURN j;
END;
$$;
REVOKE ALL ON FUNCTION app_private.require_open_job(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- Customer / The Movers signs one page. The exact text shown is stored with the signature.
CREATE OR REPLACE FUNCTION public.sign_work_order(target_company uuid, target_job uuid, page text, mark text, signer_name text, image text,
 page_text text, details jsonb DEFAULT '{}'::jsonb, latitude double precision DEFAULT NULL, longitude double precision DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; want text; sid uuid;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 want:=CASE page WHEN 'liability' THEN 'initials' WHEN 'limitation' THEN 'initials' WHEN 'proposal' THEN 'signature' WHEN 'order' THEN 'signature'
  WHEN 'delivery' THEN 'signature' WHEN 'movers' THEN 'signature' END;
 IF want IS NULL THEN RAISE EXCEPTION 'Unknown contract page'; END IF;
 IF mark IS DISTINCT FROM want THEN RAISE EXCEPTION 'This page needs the customer''s %', want; END IF;
 IF page='delivery' AND j.status<>'completed' THEN RAISE EXCEPTION 'The delivery receipt is signed after the job is finished'; END IF;
 IF page<>'delivery' AND page<>'movers' AND j.status='completed' AND NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'The job is finished; these pages were signed at the start'; END IF;
 IF coalesce(image,'') NOT LIKE 'data:image/png;base64,%' OR length(image)<100 THEN RAISE EXCEPTION 'Please sign in the box first'; END IF;
 IF page='liability' THEN
  IF coalesce(details->>'proposal_type','') NOT IN ('binding','not_to_exceed') THEN RAISE EXCEPTION 'Choose the type of proposal (Binding or Not-to-exceed)'; END IF;
  UPDATE public.jobs SET proposal_type=details->>'proposal_type' WHERE company_id=target_company AND id=target_job;
 END IF;
 IF page='delivery' THEN UPDATE public.jobs SET special_notes=nullif(left(btrim(coalesce(details->>'special_notes','')),2000),'') WHERE company_id=target_company AND id=target_job; END IF;
 INSERT INTO public.job_signatures(company_id,job_id,page,mark,signer_name,image,page_text,details,signed_by,latitude,longitude)
 VALUES(target_company,target_job,page,mark,btrim(signer_name),image,page_text,coalesce(details,'{}'::jsonb),(SELECT auth.uid()),latitude,longitude)
 RETURNING id INTO sid;
 RETURN sid;
END;
$$;
REVOKE ALL ON FUNCTION public.sign_work_order(uuid,uuid,text,text,text,text,text,jsonb,double precision,double precision) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sign_work_order(uuid,uuid,text,text,text,text,text,jsonb,double precision,double precision) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.missing_origin_signatures(c uuid, jid uuid)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT coalesce(array_agg(p.label ORDER BY p.ord),'{}') FROM (VALUES (1,'proposal','Proposal'),(2,'liability','Carrier''s Liability'),(3,'limitation','Limitation of Liability'),
  (4,'order','Order for Service'),(5,'movers','The Movers signature')) p(ord,page,label)
 WHERE NOT EXISTS(SELECT 1 FROM public.job_signatures s WHERE s.company_id=c AND s.job_id=jid AND s.page=p.page);
$$;
REVOKE ALL ON FUNCTION app_private.missing_origin_signatures(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- No signed contract, no job (crew). The office can still start a job from the office app (e.g. paper contract).
CREATE OR REPLACE FUNCTION public.start_job(target_company uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; missing text[];
BEGIN
 IF NOT app_private.can_run_job(target_company,target_job) THEN RAISE EXCEPTION 'Only the crew leader or the office can start this job'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 IF j.status<>'booked' THEN RAISE EXCEPTION 'Only a booked job can be started (this one is %)', replace(j.status,'_',' '); END IF;
 IF NOT app_private.is_office(target_company) THEN
  IF j.move_date > app_private.company_today(target_company) THEN RAISE EXCEPTION 'This job is on %. It can be started on the move day.', to_char(j.move_date,'Mon DD'); END IF;
  missing:=app_private.missing_origin_signatures(target_company,target_job);
  IF cardinality(missing)>0 THEN RAISE EXCEPTION 'The contract must be signed before starting. Still needed: %', array_to_string(missing,', '); END IF;
 END IF;
 UPDATE public.jobs SET status='in_progress', actual_start_at=coalesce(actual_start_at,now()) WHERE company_id=target_company AND id=target_job;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_job(target_company uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 IF j.status<>'in_progress' THEN RAISE EXCEPTION 'Start the job before finishing it'; END IF;
 UPDATE public.jobs SET status='completed', actual_end_at=greatest(now(),j.actual_start_at),
  break_minutes=break_minutes+CASE WHEN paused_at IS NOT NULL THEN floor(extract(epoch FROM (now()-paused_at))/60)::integer ELSE 0 END, paused_at=NULL
 WHERE company_id=target_company AND id=target_job;
END;
$$;

CREATE OR REPLACE FUNCTION public.pause_job(target_company uuid, target_job uuid, resume boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 IF j.status<>'in_progress' THEN RAISE EXCEPTION 'The clock only runs while the job is in progress'; END IF;
 IF resume THEN
  IF j.paused_at IS NULL THEN RAISE EXCEPTION 'The clock is not paused'; END IF;
  UPDATE public.jobs SET break_minutes=break_minutes+floor(extract(epoch FROM (now()-paused_at))/60)::integer, paused_at=NULL WHERE company_id=target_company AND id=target_job;
 ELSE
  IF j.paused_at IS NOT NULL THEN RAISE EXCEPTION 'The clock is already paused'; END IF;
  UPDATE public.jobs SET paused_at=now() WHERE company_id=target_company AND id=target_job;
 END IF;
 RETURN app_private.job_bill(target_company,target_job);
END;
$$;

-- Manual start/finish/break correction (e.g. forgot to press Start). Locked for the crew once paid.
CREATE OR REPLACE FUNCTION public.set_job_times(target_company uuid, target_job uuid, start_at timestamptz, end_at timestamptz, breaks integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 IF j.status='booked' THEN RAISE EXCEPTION 'Start the job first'; END IF;
 IF start_at IS NULL THEN RAISE EXCEPTION 'Enter the start time'; END IF;
 IF start_at>now()+interval '5 minutes' THEN RAISE EXCEPTION 'The start time can''t be in the future'; END IF;
 IF j.status='completed' AND end_at IS NULL THEN RAISE EXCEPTION 'Enter the finish time'; END IF;
 IF j.status='in_progress' AND end_at IS NOT NULL THEN RAISE EXCEPTION 'Press Finish to set the finish time'; END IF;
 IF end_at IS NOT NULL AND end_at<start_at THEN RAISE EXCEPTION 'The finish time must be after the start time'; END IF;
 IF end_at IS NOT NULL AND end_at>now()+interval '5 minutes' THEN RAISE EXCEPTION 'The finish time can''t be in the future'; END IF;
 IF coalesce(end_at,now())-start_at>interval '48 hours' THEN RAISE EXCEPTION 'That is more than 48 hours. Check the date of the times.'; END IF;
 IF coalesce(breaks,0)<0 OR coalesce(breaks,0)*interval '1 minute'>coalesce(end_at,now())-start_at THEN RAISE EXCEPTION 'The breaks are longer than the job'; END IF;
 UPDATE public.jobs SET actual_start_at=start_at, actual_end_at=CASE WHEN j.status='completed' THEN end_at ELSE NULL END, break_minutes=coalesce(breaks,0)
 WHERE company_id=target_company AND id=target_job;
 RETURN app_private.job_bill(target_company,target_job);
END;
$$;

-- Add-ons and packing materials from the price list, with quantities (replaces the job's list).
CREATE OR REPLACE FUNCTION public.set_job_items(target_company uuid, target_job uuid, items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 PERFORM app_private.apply_pricing_extras(target_company,target_job,jsonb_build_object('line_items',coalesce(items,'[]'::jsonb)),j.service_charge_manual,j.service_charge_cents);
 RETURN app_private.job_bill(target_company,target_job);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_job_discount(target_company uuid, target_job uuid, cents bigint, reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; b jsonb; gross bigint;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 IF coalesce(cents,0)<0 THEN RAISE EXCEPTION 'The discount can''t be negative'; END IF;
 b:=app_private.job_bill(target_company,target_job);
 gross:=(b->>'subtotal_cents')::bigint+j.discount_cents;
 IF cents>gross THEN RAISE EXCEPTION 'The discount is more than the total'; END IF;
 IF NOT app_private.is_office(target_company) AND cents>floor(gross*0.20) THEN
  RAISE EXCEPTION 'Crew leaders can give up to 20%% off (% on this job). Ask the office for more.', to_char(floor(gross*0.20)/100.0,'FM$999,990.00'); END IF;
 IF cents>0 AND length(btrim(coalesce(reason,'')))<2 THEN RAISE EXCEPTION 'Write a short reason for the discount'; END IF;
 UPDATE public.jobs SET discount_cents=coalesce(cents,0), discount_reason=CASE WHEN coalesce(cents,0)=0 THEN NULL ELSE left(btrim(reason),300) END
 WHERE company_id=target_company AND id=target_job;
 RETURN app_private.job_bill(target_company,target_job);
END;
$$;

-- Payment at the end of the job. Locks the job for the crew and saves the final totals.
CREATE OR REPLACE FUNCTION public.record_job_payment(target_company uuid, target_job uuid, method text, amount_cents bigint, tip_cents bigint DEFAULT 0,
 card_fee_cents bigint DEFAULT 0, reference text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; b jsonb;
BEGIN
 IF NOT app_private.can_run_job(target_company,target_job) THEN RAISE EXCEPTION 'Only the crew leader or the office can record payment'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(target_job::text,1));
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 IF j.status<>'completed' THEN RAISE EXCEPTION 'Finish the job before collecting payment'; END IF;
 IF method NOT IN ('cash','check','zelle','card') THEN RAISE EXCEPTION 'Choose cash, check, Zelle or card'; END IF;
 IF method='check' AND length(btrim(coalesce(reference,'')))<1 THEN RAISE EXCEPTION 'Enter the check number'; END IF;
 b:=app_private.job_bill(target_company,target_job);
 IF coalesce(amount_cents,0)<=0 THEN RAISE EXCEPTION 'Enter the amount paid'; END IF;
 IF amount_cents>(b->>'balance_cents')::bigint THEN RAISE EXCEPTION 'That is more than the balance due (%)', to_char((b->>'balance_cents')::bigint/100.0,'FM$999,990.00'); END IF;
 IF coalesce(tip_cents,0)<0 OR tip_cents>10000000 THEN RAISE EXCEPTION 'Check the tip amount'; END IF;
 IF coalesce(card_fee_cents,0)<0 OR (method<>'card' AND card_fee_cents>0) OR card_fee_cents>round(amount_cents*0.03)+1 THEN RAISE EXCEPTION 'The card fee is 3%% of the amount, for card payments only'; END IF;
 INSERT INTO public.payment_records(company_id,job_id,method,amount_cents,payment_date,reference,tip_cents,card_fee_cents,recorded_by)
 VALUES(target_company,target_job,method,amount_cents,app_private.company_today(target_company),nullif(btrim(coalesce(reference,'')),''),coalesce(tip_cents,0),coalesce(card_fee_cents,0),(SELECT auth.uid()));
 b:=app_private.job_bill(target_company,target_job);
 UPDATE public.jobs SET locked_at=coalesce(locked_at,now()), billed_minutes=(b->>'billed_minutes')::integer, final_total_cents=(b->>'subtotal_cents')::bigint
 WHERE company_id=target_company AND id=target_job;
 RETURN b;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_job_document(target_company uuid, target_job uuid, kind text, object_path text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d uuid;
BEGIN
 IF NOT app_private.can_run_job(target_company,target_job) THEN RAISE EXCEPTION 'Only the crew leader or the office can save job documents'; END IF;
 IF kind<>'work_order' THEN RAISE EXCEPTION 'Unknown document type'; END IF;
 IF object_path NOT LIKE target_company::text||'/'||target_job::text||'/'||(SELECT auth.uid())::text||'/%.pdf' THEN RAISE EXCEPTION 'Invalid file location'; END IF;
 INSERT INTO public.job_documents(company_id,job_id,kind,object_path,created_by) VALUES(target_company,target_job,kind,object_path,(SELECT auth.uid())) RETURNING id INTO d;
 RETURN d;
END;
$$;

REVOKE ALL ON FUNCTION public.start_job(uuid,uuid), public.finish_job(uuid,uuid), public.pause_job(uuid,uuid,boolean), public.set_job_times(uuid,uuid,timestamptz,timestamptz,integer),
 public.set_job_items(uuid,uuid,jsonb), public.set_job_discount(uuid,uuid,bigint,text), public.record_job_payment(uuid,uuid,text,bigint,bigint,bigint,text),
 public.add_job_document(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.start_job(uuid,uuid), public.finish_job(uuid,uuid), public.pause_job(uuid,uuid,boolean), public.set_job_times(uuid,uuid,timestamptz,timestamptz,integer),
 public.set_job_items(uuid,uuid,jsonb), public.set_job_discount(uuid,uuid,bigint,text), public.record_job_payment(uuid,uuid,text,bigint,bigint,bigint,text),
 public.add_job_document(uuid,uuid,text,text) TO authenticated;

-- Crew screen data. Removed for everyone (owner): crew names, estimated hours, quoted total.
-- Leaders (and office) also get: customer contact, rates, add-ons, contract signatures, the live bill, payments, documents.
CREATE OR REPLACE FUNCTION public.crew_job_detail(target_company uuid, target_job uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; leader boolean; out jsonb; c public.customers%ROWTYPE;
BEGIN
 IF NOT app_private.can_view_job(target_company,target_job) THEN RAISE EXCEPTION 'This job is not assigned to you'; END IF;
 SELECT * INTO j FROM public.jobs WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 leader := app_private.can_run_job(target_company,target_job);
 out := jsonb_build_object('id',j.id,'invoice_number',upper(left(replace(j.id::text,'-',''),8)),'move_date',j.move_date,'arrival_time',j.arrival_time,'arrival_window_end',j.arrival_window_end,
  'status',j.status,'service_type',j.service_type,'truck_needed',j.truck_needed,'move_type',j.move_type,'customer_name',j.customer_name,
  'instructions',j.access_instructions,'actual_start_at',j.actual_start_at,'actual_end_at',j.actual_end_at,'paused_at',j.paused_at,'break_minutes',j.break_minutes,
  'locked',j.locked_at IS NOT NULL,'i_am_leader',leader,
  'truck',(SELECT name FROM public.trucks WHERE company_id=j.company_id AND id=j.truck_id),
  'stops',coalesce((SELECT jsonb_agg(jsonb_build_object('position',s.position,'kind',s.kind,'address',s.address,'location_type',s.location_type,
    'bedrooms',s.bedrooms,'floor',s.floor,'unit',s.unit,'access_notes',s.access_notes) ORDER BY s.position)
    FROM public.job_stops s WHERE s.company_id=j.company_id AND s.job_id=j.id),'[]'::jsonb),
  'notes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',n.id,'body',n.body,'created_at',n.created_at,'author',coalesce(m.display_name,'Former staff member'),'mine',n.author=(SELECT auth.uid())) ORDER BY n.created_at)
    FROM public.job_notes n LEFT JOIN public.company_members m ON m.company_id=n.company_id AND m.user_id=n.author
    WHERE n.company_id=j.company_id AND n.job_id=j.id),'[]'::jsonb));
 IF leader THEN
  SELECT * INTO c FROM public.customers WHERE company_id=j.company_id AND id=j.customer_id;
  out := out || jsonb_build_object(
   'customer',CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('name',c.name,'phone',c.phone,'phone2',c.phone2,'email',c.email) END,
   'pricing',jsonb_build_object('pricing_model',j.pricing_model,'crew_size',j.crew_size,'hourly_rate_cents',j.hourly_rate_cents,
    'flat_rate_cents',j.flat_rate_cents,'service_charge_cents',j.service_charge_cents,'deposit_required_cents',j.deposit_required_cents,
    'minimum_minutes',j.minimum_minutes,'billing_increment_minutes',j.billing_increment_minutes),
   'add_ons',coalesce((SELECT jsonb_agg(jsonb_build_object('item_id',l.item_id,'name',l.name,'unit_label',l.unit_label,'unit_price_cents',l.unit_price_cents,'quantity',l.quantity,'total_cents',l.total_cents) ORDER BY l.position)
     FROM public.job_line_items l WHERE l.company_id=j.company_id AND l.job_id=j.id),'[]'::jsonb),
   'proposal_type',j.proposal_type,'discount_cents',j.discount_cents,'discount_reason',j.discount_reason,'special_notes',j.special_notes,
   'bill',app_private.job_bill(target_company,target_job),
   'missing_signatures',to_jsonb(app_private.missing_origin_signatures(target_company,target_job)),
   'signatures',coalesce((SELECT jsonb_agg(jsonb_build_object('page',s.page,'mark',s.mark,'signer_name',s.signer_name,'image',s.image,'signed_at',s.signed_at,'details',s.details,'page_text',s.page_text) ORDER BY s.page)
     FROM (SELECT DISTINCT ON (page) * FROM public.job_signatures WHERE company_id=j.company_id AND job_id=j.id ORDER BY page,signed_at DESC) s),'[]'::jsonb),
   'payments',coalesce((SELECT jsonb_agg(jsonb_build_object('method',p.method,'amount_cents',p.amount_cents,'tip_cents',p.tip_cents,'card_fee_cents',p.card_fee_cents,'reference',p.reference,'recorded_at',p.recorded_at) ORDER BY p.recorded_at)
     FROM public.payment_records p WHERE p.company_id=j.company_id AND p.job_id=j.id AND p.status<>'void'),'[]'::jsonb),
   'documents',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'object_path',d.object_path,'created_at',d.created_at) ORDER BY d.created_at DESC)
     FROM public.job_documents d WHERE d.company_id=j.company_id AND d.job_id=j.id),'[]'::jsonb));
 END IF;
 RETURN out;
END;
$$;
REVOKE ALL ON FUNCTION public.crew_job_detail(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crew_job_detail(uuid,uuid) TO authenticated;

-- Deposit the customer already paid (office), shown as "Deposit Paid" on the work order.
CREATE OR REPLACE FUNCTION public.set_deposit_paid(target_company uuid, target_job uuid, cents bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF cents IS NULL OR cents<0 OR cents>100000000 THEN RAISE EXCEPTION 'Enter the deposit amount'; END IF;
 UPDATE public.jobs SET deposit_paid_cents=cents WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
 RETURN app_private.job_bill(target_company,target_job);
END;
$$;
REVOKE ALL ON FUNCTION public.set_deposit_paid(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_deposit_paid(uuid,uuid,bigint) TO authenticated;

ALTER TABLE public.customer_emails DROP CONSTRAINT IF EXISTS customer_emails_kind_check;
ALTER TABLE public.customer_emails ADD CONSTRAINT customer_emails_kind_check CHECK (kind IN ('estimate','confirmation','proposal','review','work_order'));
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT 'Work order ready' AS result;
