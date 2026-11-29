-- Owner, 2026-11-28: Carrier's Liability and Terms & Conditions (receipt of the emailed Limitation of Liability PDF)
-- are now ONE page with one set of initials (page key 'liability'). A separate 'limitation' signature is no longer
-- required before the job starts. The 'limitation' value stays allowed in job_signatures so work orders signed
-- earlier keep their saved page.
CREATE OR REPLACE FUNCTION app_private.missing_origin_signatures(c uuid, jid uuid)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT coalesce(array_agg(p.label ORDER BY p.ord),'{}') FROM (VALUES (1,'proposal','Proposal'),(2,'liability','Carrier''s Liability & Terms'),
  (3,'order','Order for Service'),(4,'movers','The Movers signature')) p(ord,page,label)
 WHERE NOT EXISTS(SELECT 1 FROM public.job_signatures s WHERE s.company_id=c AND s.job_id=jid AND s.page=p.page);
$$;
REVOKE ALL ON FUNCTION app_private.missing_origin_signatures(uuid,uuid) FROM PUBLIC,anon,authenticated;
