-- Search all jobs, past and future (owner request 2026-12-03). Run after 20261203000000_premove_texts.sql. Safe to run again.
--  * Matches customer name, phone (any format; phone or second phone), email, any address on the job, or the invoice
--    number shown on work orders (first 8 characters of the job ID). Optional date range and status.
--  * Newest move date first, 50 at a time (skip for "show more"). Estimates are excluded (they have their own tab).
BEGIN;
CREATE INDEX IF NOT EXISTS jobs_company_move_date_idx ON public.jobs(company_id,move_date DESC);

CREATE OR REPLACE FUNCTION public.search_jobs(target_company uuid, query text DEFAULT '', from_date date DEFAULT NULL, to_date date DEFAULT NULL,
 status_filter text DEFAULT 'all', max_rows integer DEFAULT 50, skip integer DEFAULT 0)
RETURNS TABLE(id uuid, customer_id uuid, customer_name text, phone text, email text, move_date date, arrival_time time, arrival_window_end time,
 status text, first_address text, last_address text, stop_count integer, quoted_total_cents bigint, final_total_cents bigint, invoice_number text, total_matches bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE q text; pat text; digits text; inv text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF status_filter IS NOT NULL AND status_filter NOT IN ('all','booked','in_progress','completed','cancelled') THEN RAISE EXCEPTION 'Unknown status'; END IF;
 IF from_date IS NOT NULL AND to_date IS NOT NULL AND to_date<from_date THEN RAISE EXCEPTION 'The "to" date is before the "from" date'; END IF;
 q := btrim(coalesce(query,''));
 IF length(q)>200 THEN RAISE EXCEPTION 'Search text is too long'; END IF;
 pat := '%'||replace(replace(replace(q,'\','\\'),'%','\%'),'_','\_')||'%';
 digits := regexp_replace(q,'[^0-9]','','g');
 IF length(digits)=11 AND left(digits,1)='1' THEN digits := substring(digits from 2); END IF;
 inv := CASE WHEN q ~ '^#?[0-9A-Fa-f]{6,8}$' THEN upper(ltrim(q,'#')) END;
 RETURN QUERY
 SELECT j.id,j.customer_id,j.customer_name,c.phone,c.email,j.move_date,j.arrival_time,j.arrival_window_end,j.status,
  coalesce((SELECT s.address FROM public.job_stops s WHERE s.company_id=j.company_id AND s.job_id=j.id ORDER BY s.position LIMIT 1),j.pick_up_address),
  coalesce((SELECT s.address FROM public.job_stops s WHERE s.company_id=j.company_id AND s.job_id=j.id ORDER BY s.position DESC LIMIT 1),j.drop_off_address),
  (SELECT count(*)::integer FROM public.job_stops s WHERE s.company_id=j.company_id AND s.job_id=j.id),
  j.quoted_total_cents::bigint,j.final_total_cents::bigint,upper(left(replace(j.id::text,'-',''),8)),count(*) OVER ()
 FROM public.jobs j
 LEFT JOIN public.customers c ON c.company_id=j.company_id AND c.id=j.customer_id
 WHERE j.company_id=target_company AND j.status<>'estimate'
  AND (coalesce(status_filter,'all')='all' OR j.status=status_filter)
  AND (from_date IS NULL OR j.move_date>=from_date) AND (to_date IS NULL OR j.move_date<=to_date)
  AND (q='' OR j.customer_name ILIKE pat OR c.name ILIKE pat OR c.email ILIKE pat
   OR (length(digits)>=3 AND (regexp_replace(coalesce(c.phone,''),'[^0-9]','','g') LIKE '%'||digits||'%' OR regexp_replace(coalesce(c.phone2,''),'[^0-9]','','g') LIKE '%'||digits||'%'))
   OR j.pick_up_address ILIKE pat OR j.drop_off_address ILIKE pat
   OR EXISTS(SELECT 1 FROM public.job_stops s WHERE s.company_id=j.company_id AND s.job_id=j.id AND s.address ILIKE pat)
   OR (inv IS NOT NULL AND upper(left(replace(j.id::text,'-',''),8)) LIKE inv||'%'))
 ORDER BY j.move_date DESC, j.arrival_time DESC NULLS LAST, j.id
 LIMIT greatest(1,least(coalesce(max_rows,50),200)) OFFSET greatest(0,coalesce(skip,0));
END;
$$;
REVOKE ALL ON FUNCTION public.search_jobs(uuid,text,date,date,text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.search_jobs(uuid,text,date,date,text,integer,integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
