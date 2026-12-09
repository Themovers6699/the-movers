-- Deleted estimates are kept and can be restored (owner request 2026-12-08: "are these deleted estimates getting saved
-- somewhere? can we have a section for all of the deleted estimates?"). Run after 20261209040000_delete_estimate.sql.
-- Safe to run again; keeps all data.
--  * deleted_estimates: one row per deleted estimate: who deleted it, when, a few columns for the list, and an exact
--    copy of the job and every row linked to it (stops, add-ons, sent links, email/text logs, notes, crew, unpaid pay
--    links). The job itself leaves the jobs table, so it can't show up on calendars, searches, badges or reports.
--  * delete_estimate(): same checks as before (office only, estimates only, no money, nothing that must stay such as
--    photos), now saves the copy first.
--  * restore_estimate(): puts everything back exactly as it was (an estimate again), and re-links a partner
--    referral, attendance or points line that pointed at it.
--  * list_deleted_estimates(): the Deleted section (newest first, with who deleted it).
--  * Estimates already deleted before this change are recovered from the change history (audit_log).
BEGIN;

CREATE TABLE IF NOT EXISTS public.deleted_estimates (
 job_id uuid PRIMARY KEY,
 company_id uuid NOT NULL REFERENCES public.companies(id),
 customer_id uuid,
 customer_name text NOT NULL,
 move_date date,
 quoted_total_cents bigint,
 deposit_required_cents bigint,
 deleted_at timestamptz NOT NULL DEFAULT now(),
 deleted_by uuid,
 data jsonb NOT NULL,
 relinks jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS deleted_estimates_company_idx ON public.deleted_estimates(company_id,deleted_at DESC);
ALTER TABLE public.deleted_estimates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deleted_estimates FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.deleted_estimates TO service_role;
DROP TRIGGER IF EXISTS audit_row ON public.deleted_estimates;

-- Tables copied with the estimate, in the order they are put back (parents first).
CREATE OR REPLACE FUNCTION app_private.estimate_tables()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
 SELECT ARRAY['public.jobs','public.job_stops','public.job_line_items','public.job_proposals','public.customer_emails',
  'public.customer_texts','public.customer_feedback_links','public.truck_alerts','public.job_assignments','public.job_crew_pay',
  'public.job_office_notes','public.job_notes','public.square_pay_links'];
$$;
-- Tables whose rows only lose the link to the job (and get it back on restore).
CREATE OR REPLACE FUNCTION app_private.estimate_relink_tables()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
 SELECT ARRAY['public.partner_referrals','public.attendance_events','public.point_awards'];
$$;

CREATE OR REPLACE FUNCTION public.delete_estimate(target_company uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; t text; rel regclass; found boolean; rows jsonb; ids jsonb; snap jsonb:='{}'; links jsonb:='{}';
 children text[];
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
 IF EXISTS(SELECT 1 FROM public.square_pay_links WHERE company_id=target_company AND job_id=target_job AND status IN ('creating','open') AND created_at>now()-interval '7 days') THEN
  RAISE EXCEPTION 'The customer opened the card payment page for this estimate in the last 7 days and may still pay, so it cannot be deleted yet.';
 END IF;
 children:=(app_private.estimate_tables())[2:];
 -- Anything else linked to the job (photos, documents, signatures, time, complaints, future tables) keeps it.
 FOR rel IN SELECT c.conrelid::regclass FROM pg_catalog.pg_constraint c
  WHERE c.contype='f' AND c.confrelid='public.jobs'::regclass
   AND NOT (c.conrelid::regclass::text = ANY(children||app_private.estimate_relink_tables()||ARRAY['public.payment_records','public.square_pos_charges'])) LOOP
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE company_id=$1 AND job_id=$2)',rel) INTO found USING target_company,target_job;
  IF found THEN RAISE EXCEPTION 'This estimate has photos, documents or other saved records, so it cannot be deleted.'; END IF;
 END LOOP;
 -- The copy.
 snap:=jsonb_build_object('public.jobs',jsonb_build_array(to_jsonb(j)));
 FOREACH t IN ARRAY children LOOP
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]'') FROM %s x WHERE x.company_id=$1 AND x.job_id=$2',t) INTO rows USING target_company,target_job;
  snap:=snap||jsonb_build_object(t,rows);
 END LOOP;
 FOREACH t IN ARRAY app_private.estimate_relink_tables() LOOP
  EXECUTE format('SELECT coalesce(jsonb_agg(x.id),''[]'') FROM %s x WHERE x.company_id=$1 AND x.job_id=$2',t) INTO ids USING target_company,target_job;
  links:=links||jsonb_build_object(t,ids);
  EXECUTE format('UPDATE %s SET job_id=NULL WHERE company_id=$1 AND job_id=$2',t) USING target_company,target_job;
 END LOOP;
 INSERT INTO public.deleted_estimates(job_id,company_id,customer_id,customer_name,move_date,quoted_total_cents,deposit_required_cents,deleted_by,data,relinks)
 VALUES(j.id,j.company_id,j.customer_id,j.customer_name,j.move_date,j.quoted_total_cents,j.deposit_required_cents,(SELECT auth.uid()),snap,links)
 ON CONFLICT (job_id) DO UPDATE SET data=EXCLUDED.data,relinks=EXCLUDED.relinks,deleted_at=now(),deleted_by=EXCLUDED.deleted_by;
 -- Children last-to-first (crew pay before crew), then the job.
 FOR i IN REVERSE array_length(children,1)..1 LOOP
  EXECUTE format('DELETE FROM %s WHERE company_id=$1 AND job_id=$2',children[i]) USING target_company,target_job;
 END LOOP;
 DELETE FROM public.jobs WHERE company_id=target_company AND id=target_job;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_estimate(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_estimate(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_estimate(target_company uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.deleted_estimates%ROWTYPE; t text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 SELECT * INTO d FROM public.deleted_estimates WHERE company_id=target_company AND job_id=target_job FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'This deleted estimate was not found. It may have been restored already.'; END IF;
 IF EXISTS(SELECT 1 FROM public.jobs WHERE id=target_job) THEN RAISE EXCEPTION 'This estimate is already back in the list.'; END IF;
 FOREACH t IN ARRAY app_private.estimate_tables() LOOP
  IF jsonb_array_length(coalesce(d.data->t,'[]'))>0 THEN
   EXECUTE format('INSERT INTO %s SELECT * FROM jsonb_populate_recordset(NULL::%s,$1)',t,t) USING d.data->t;
  END IF;
 END LOOP;
 UPDATE public.jobs SET status='estimate' WHERE company_id=target_company AND id=target_job AND status<>'estimate';
 FOREACH t IN ARRAY app_private.estimate_relink_tables() LOOP
  IF jsonb_array_length(coalesce(d.relinks->t,'[]'))>0 THEN
   EXECUTE format('UPDATE %s SET job_id=$1 WHERE company_id=$2 AND job_id IS NULL AND id IN (SELECT jsonb_array_elements_text($3)::uuid)',t)
    USING target_job,target_company,d.relinks->t;
  END IF;
 END LOOP;
 DELETE FROM public.deleted_estimates WHERE job_id=target_job;
END;
$$;
REVOKE ALL ON FUNCTION public.restore_estimate(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.restore_estimate(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_deleted_estimates(target_company uuid)
RETURNS TABLE(job_id uuid, customer_name text, move_date date, quoted_total_cents bigint, deposit_required_cents bigint, deleted_at timestamptz, deleted_by_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 RETURN QUERY SELECT d.job_id,d.customer_name,d.move_date,d.quoted_total_cents,d.deposit_required_cents,d.deleted_at,m.display_name
  FROM public.deleted_estimates d LEFT JOIN public.company_members m ON m.company_id=d.company_id AND m.user_id=d.deleted_by
  WHERE d.company_id=target_company ORDER BY d.deleted_at DESC LIMIT 500;
END;
$$;
REVOKE ALL ON FUNCTION public.list_deleted_estimates(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_deleted_estimates(uuid) TO authenticated;

-- Recover estimates deleted before this change from the change history: the job row and the linked rows removed with it.
INSERT INTO public.deleted_estimates(job_id,company_id,customer_id,customer_name,move_date,quoted_total_cents,deposit_required_cents,deleted_at,deleted_by,data)
SELECT (a.old_row->>'id')::uuid,a.company_id,(a.old_row->>'customer_id')::uuid,coalesce(a.old_row->>'customer_name','(no name)'),(a.old_row->>'move_date')::date,
 (a.old_row->>'quoted_total_cents')::bigint,(a.old_row->>'deposit_required_cents')::bigint,a.at,a.actor,
 jsonb_build_object('public.jobs',jsonb_build_array(a.old_row))||coalesce((
  SELECT jsonb_object_agg(k.t,k.rows) FROM (
   SELECT t, (SELECT coalesce(jsonb_agg(c.old_row),'[]') FROM public.audit_log c
     WHERE c.action='DELETE' AND c.company_id=a.company_id AND c.table_name IN (t,replace(t,'public.',''))
      AND c.old_row->>'job_id'=a.old_row->>'id' AND c.at BETWEEN a.at-interval '1 minute' AND a.at) AS rows
   FROM unnest((app_private.estimate_tables())[2:]) AS t) k),'{}')
FROM public.audit_log a
WHERE a.action='DELETE' AND a.table_name IN ('jobs','public.jobs') AND a.old_row->>'status'='estimate'
 AND a.at>'2026-12-08'::timestamptz
 AND NOT EXISTS(SELECT 1 FROM public.jobs j WHERE j.id=(a.old_row->>'id')::uuid)
ON CONFLICT (job_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
