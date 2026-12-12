-- Customer list (owner, 2026-12-11): A to Z by the name as shown (first name first; it was by last name), and pages
-- instead of only the first 200 (page_offset = how many to skip).
-- Run after 20261212010000_crew_report_time.sql. Safe to run again; keeps all data.
BEGIN;

DROP FUNCTION IF EXISTS public.search_customers(uuid,text,integer,boolean);
CREATE OR REPLACE FUNCTION public.search_customers(target_company uuid, query text DEFAULT '', max_rows integer DEFAULT 200, include_archived boolean DEFAULT false, page_offset integer DEFAULT 0)
RETURNS TABLE(id uuid, name text, first_name text, last_name text, email text, phone text, phone2 text, referral_source text,
 tags text[], office_notes text, job_count bigint, last_move_date date, total_matches bigint, archived_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE q text; pat text; digits text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 q := btrim(coalesce(query,''));
 pat := '%'||replace(replace(replace(q,'\','\\'),'%','\%'),'_','\_')||'%';
 digits := regexp_replace(q,'[^0-9]','','g');
 IF length(digits)=11 AND left(digits,1)='1' THEN digits := substring(digits from 2); END IF;
 RETURN QUERY
 SELECT c.id,c.name,c.first_name,c.last_name,c.email,c.phone,c.phone2,c.referral_source,c.tags,c.office_notes,
  (SELECT count(*) FROM public.jobs j WHERE j.company_id=c.company_id AND j.customer_id=c.id),
  (SELECT max(j.move_date) FROM public.jobs j WHERE j.company_id=c.company_id AND j.customer_id=c.id AND j.status<>'cancelled'),
  count(*) OVER (), c.archived_at
 FROM public.customers c
 WHERE c.company_id=target_company AND (include_archived OR c.archived_at IS NULL) AND (
  q='' OR c.name ILIKE pat OR c.email ILIKE pat
  OR (length(digits)>=3 AND (regexp_replace(coalesce(c.phone,''),'[^0-9]','','g') LIKE '%'||digits||'%' OR regexp_replace(coalesce(c.phone2,''),'[^0-9]','','g') LIKE '%'||digits||'%'))
  OR EXISTS(SELECT 1 FROM public.jobs j WHERE j.company_id=c.company_id AND j.customer_id=c.id AND (j.pick_up_address ILIKE pat OR j.drop_off_address ILIKE pat))
  OR EXISTS(SELECT 1 FROM public.job_stops s JOIN public.jobs j ON j.company_id=s.company_id AND j.id=s.job_id
            WHERE j.company_id=c.company_id AND j.customer_id=c.id AND s.address ILIKE pat))
 ORDER BY lower(btrim(c.name)), c.id
 LIMIT greatest(1,least(coalesce(max_rows,200),500)) OFFSET greatest(0,coalesce(page_offset,0));
END;
$$;
REVOKE ALL ON FUNCTION public.search_customers(uuid,text,integer,boolean,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.search_customers(uuid,text,integer,boolean,integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
