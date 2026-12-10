-- Inventory list and photos on estimates and jobs (owner request 2026-12-09).
-- Run after 20261210000000_proposal_label.sql. Safe to run again; keeps all data.
--  * jobs.inventory: a simple text list (owner's choice), edited by the office (set_job_inventory), shown on the crew
--    phone and in the Written Proposal email.
--  * Photos: the office can now add photos too (from the job screen), and customers can send photos from a link in
--    their estimate and Written Proposal emails (customer_photo_links; uploaded through movers-customer-email, which
--    saves them with category 'customer' and no staff uploader).
--  * Deleted estimates keep their photos and photo links, and get them back on restore.
--  * crew_job_detail() also returns 'inventory'.
BEGIN;

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS inventory text NOT NULL DEFAULT '';
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_inventory_length;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_inventory_length CHECK (length(inventory)<=10000);

CREATE OR REPLACE FUNCTION public.set_job_inventory(target_company uuid, target_job uuid, inventory text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 v:=btrim(replace(coalesce(inventory,''),E'\r',''),E' \n\t');
 IF length(v)>10000 THEN RAISE EXCEPTION 'The inventory list is too long (10,000 characters at most)'; END IF;
 UPDATE public.jobs SET inventory=v WHERE company_id=target_company AND id=target_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.set_job_inventory(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_job_inventory(uuid,uuid,text) TO authenticated;

-- Customer photos have no staff uploader; they live in <company>/<job>/customer/.
ALTER TABLE public.job_photos ALTER COLUMN uploaded_by DROP NOT NULL;
DO $$ DECLARE c text; BEGIN
 FOR c IN SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid='public.job_photos'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%object_path%' AND conname<>'job_photos_path_valid' LOOP
  EXECUTE format('ALTER TABLE public.job_photos DROP CONSTRAINT %I',c);
 END LOOP;
END $$;
ALTER TABLE public.job_photos DROP CONSTRAINT IF EXISTS job_photos_path_valid;
ALTER TABLE public.job_photos ADD CONSTRAINT job_photos_path_valid CHECK (
 (uploaded_by IS NOT NULL AND object_path LIKE company_id::text||'/'||job_id::text||'/'||uploaded_by::text||'/%')
 OR (uploaded_by IS NULL AND category='customer' AND object_path LIKE company_id::text||'/'||job_id::text||'/customer/%'));
ALTER TABLE public.job_photos DROP CONSTRAINT IF EXISTS job_photos_category_valid;
ALTER TABLE public.job_photos ADD CONSTRAINT job_photos_category_valid CHECK (category IN ('before','after','damage','uniform','other','customer'));

-- Photo upload links in customer emails (only a hash of the code is kept, like the other customer links).
CREATE TABLE IF NOT EXISTS public.customer_photo_links (
 token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
 company_id uuid NOT NULL,
 job_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (company_id,job_id) REFERENCES public.jobs(company_id,id)
);
CREATE INDEX IF NOT EXISTS customer_photo_links_job_idx ON public.customer_photo_links(company_id,job_id);
ALTER TABLE public.customer_photo_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_photo_links FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.customer_photo_links TO service_role;

-- Deleted estimates: photos and photo links are kept with the copy (the photo files stay in storage).
CREATE OR REPLACE FUNCTION app_private.estimate_tables()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
 SELECT ARRAY['public.jobs','public.job_stops','public.job_line_items','public.job_proposals','public.customer_emails',
  'public.customer_texts','public.customer_feedback_links','public.truck_alerts','public.job_assignments','public.job_crew_pay',
  'public.job_office_notes','public.job_notes','public.square_pay_links','public.job_photos','public.customer_photo_links'];
$$;

-- Same as 20261210000000_proposal_label.sql plus 'inventory' (everyone assigned to the job sees it).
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
  'instructions',j.access_instructions,'inventory',j.inventory,'actual_start_at',j.actual_start_at,'actual_end_at',j.actual_end_at,'paused_at',j.paused_at,'break_minutes',j.break_minutes,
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
   'proposal_type',j.proposal_type,'proposal',app_private.job_proposal(target_company,target_job),
   'discount_cents',j.discount_cents,'discount_reason',j.discount_reason,'special_notes',j.special_notes,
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

NOTIFY pgrst, 'reload schema';
COMMIT;
