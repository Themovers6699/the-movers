-- Automatic proposal type and maximum price (owner request 2026-12-09; Texas 43 TAC §218.56 asks every written
-- proposal to say "binding" or "not-to-exceed" and to show the maximum the customer can be required to pay).
-- Run after 20261209050000_deleted_estimates.sql. Safe to run again; keeps all data.
--  * Flat-rate jobs are always BINDING; the maximum is the flat rate plus the add-ons on the job.
--  * Hourly jobs are always NOT-TO-EXCEED; the maximum is one company amount (company_settings.hourly_max_cents,
--    $10,000 to start, the amount on the paper form), edited on the Pricing page (owner's choice 2026-12-09).
--  * The crew no longer chooses the type on the phone: sign_work_order() sets it from the job's pricing.
--  * crew_job_detail() also returns 'proposal' {type,max_cents} for the contract pages.
BEGIN;

ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS hourly_max_cents bigint NOT NULL DEFAULT 1000000;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_hourly_max_check;
ALTER TABLE public.company_settings ADD CONSTRAINT company_settings_hourly_max_check CHECK (hourly_max_cents BETWEEN 50000 AND 10000000);

-- The type and maximum for one job, from its pricing.
CREATE OR REPLACE FUNCTION app_private.job_proposal(c uuid, jid uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT CASE WHEN j.pricing_model='flat'
  THEN jsonb_build_object('type','binding','max_cents',coalesce(j.flat_rate_cents,0)
   +coalesce((SELECT sum(l.total_cents) FROM public.job_line_items l WHERE l.company_id=c AND l.job_id=jid),0))
  ELSE jsonb_build_object('type','not_to_exceed','max_cents',
   coalesce((SELECT s.hourly_max_cents FROM public.company_settings s WHERE s.company_id=c),1000000)) END
 FROM public.jobs j WHERE j.company_id=c AND j.id=jid;
$$;
REVOKE ALL ON FUNCTION app_private.job_proposal(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.save_hourly_max(target_company uuid, cents bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF cents IS NULL OR cents NOT BETWEEN 50000 AND 10000000 THEN RAISE EXCEPTION 'The hourly maximum must be between $500 and $100,000'; END IF;
 UPDATE public.company_settings SET hourly_max_cents=cents WHERE company_id=target_company;
 IF NOT FOUND THEN RAISE EXCEPTION 'Company settings not found'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.save_hourly_max(uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_hourly_max(uuid,bigint) TO authenticated;

-- Same as 20261129000000_work_order.sql, except the liability page takes the type from the job's pricing (any type
-- sent by the phone is ignored) and saves the type and maximum with the signature.
CREATE OR REPLACE FUNCTION public.sign_work_order(target_company uuid, target_job uuid, page text, mark text, signer_name text, image text,
 page_text text, details jsonb DEFAULT '{}'::jsonb, latitude double precision DEFAULT NULL, longitude double precision DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; want text; sid uuid; prop jsonb;
BEGIN
 j:=app_private.require_open_job(target_company,target_job);
 want:=CASE page WHEN 'liability' THEN 'initials' WHEN 'limitation' THEN 'initials' WHEN 'proposal' THEN 'signature' WHEN 'order' THEN 'signature'
  WHEN 'delivery' THEN 'signature' WHEN 'movers' THEN 'signature' END;
 IF want IS NULL THEN RAISE EXCEPTION 'Unknown contract page'; END IF;
 IF mark IS DISTINCT FROM want THEN RAISE EXCEPTION 'This page needs the customer''s %', want; END IF;
 IF page='delivery' AND j.status<>'completed' THEN RAISE EXCEPTION 'The delivery receipt is signed after the job is finished'; END IF;
 IF page<>'delivery' AND page<>'movers' AND j.status='completed' AND NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'The job is finished; these pages were signed at the start'; END IF;
 IF coalesce(image,'') NOT LIKE 'data:image/png;base64,%' OR length(image)<100 THEN RAISE EXCEPTION 'Please sign in the box first'; END IF;
 details:=coalesce(details,'{}'::jsonb);
 IF page IN ('proposal','liability') THEN
  prop:=app_private.job_proposal(target_company,target_job);
  details:=details-'proposal_type'||jsonb_build_object('proposal_type',prop->>'type','max_cents',(prop->>'max_cents')::bigint);
  UPDATE public.jobs SET proposal_type=prop->>'type' WHERE company_id=target_company AND id=target_job;
 END IF;
 IF page='delivery' THEN UPDATE public.jobs SET special_notes=nullif(left(btrim(coalesce(details->>'special_notes','')),2000),'') WHERE company_id=target_company AND id=target_job; END IF;
 INSERT INTO public.job_signatures(company_id,job_id,page,mark,signer_name,image,page_text,details,signed_by,latitude,longitude)
 VALUES(target_company,target_job,page,mark,btrim(signer_name),image,page_text,details,(SELECT auth.uid()),latitude,longitude)
 RETURNING id INTO sid;
 RETURN sid;
END;
$$;
REVOKE ALL ON FUNCTION public.sign_work_order(uuid,uuid,text,text,text,text,text,jsonb,double precision,double precision) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sign_work_order(uuid,uuid,text,text,text,text,text,jsonb,double precision,double precision) TO authenticated;

-- Same as 20261129000000_work_order.sql plus 'proposal' (type and maximum) for leaders and the office.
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
