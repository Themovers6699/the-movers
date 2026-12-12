-- Import contacts from a file, inside the app (owner, 2026-12-11): Customers page, owner and office admins.
-- The browser reads the Excel/CSV file and sends plain rows; this decides who is new and who is already here.
--  * Same person = same Square customer ID, else same phone (either number), else same email.
--  * Same person: only FILL GAPS (missing phone, second phone, email, Square link, history, referral, tags,
--    a placeholder "Unnamed" name, a new note). Nothing already saved is overwritten.
--  * Rows with no name, no phone and no email are skipped. Contacts only: no moves.
--  * dry_run = the preview: everything is worked out exactly, then thrown away.
--  * Each real import is listed (contact_imports) and can be undone: removes the customers it ADDED that have no
--    estimates or moves yet. Gaps filled on existing customers stay.
-- Run after 20261213000000_customer_list_pages.sql. Safe to run again; keeps all data.
BEGIN;

CREATE INDEX IF NOT EXISTS customers_phone_idx ON public.customers(company_id,phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS customers_phone2_idx ON public.customers(company_id,phone2) WHERE phone2 IS NOT NULL;
CREATE INDEX IF NOT EXISTS customers_email_lower_idx ON public.customers(company_id,lower(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.contact_imports (
 id uuid PRIMARY KEY,
 company_id uuid NOT NULL REFERENCES public.companies(id),
 file_name text NOT NULL,
 created_by uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 rows_read integer NOT NULL,
 added integer NOT NULL,
 updated integer NOT NULL,
 unchanged integer NOT NULL,
 skipped integer NOT NULL,
 undone_at timestamptz,
 undone_by uuid,
 removed integer
);
CREATE INDEX IF NOT EXISTS contact_imports_company_idx ON public.contact_imports(company_id,created_at DESC);
ALTER TABLE public.contact_imports ENABLE ROW LEVEL SECURITY; -- read and written only through the functions below
REVOKE ALL ON public.contact_imports FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.contact_imports TO service_role;

CREATE OR REPLACE FUNCTION public.import_contacts(target_company uuid, file_name text, contacts jsonb, dry_run boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
 b uuid := gen_random_uuid(); r jsonb; total integer;
 fn text; ln text; p1 text; p2 text; em text; sq text; nt text; ref text; tg text[]; opt boolean; hist jsonb;
 m public.customers%ROWTYPE; how text;
 np text; np2 text; nem text; nsq text; ntg text[]; nhist jsonb; nref text; nnotes text; nfn text; nln text;
 added integer := 0; updated integer := 0; unchanged integer := 0; skipped integer := 0;
 samples jsonb := '[]'::jsonb; adds text[]; res jsonb; fname text;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 fname := left(btrim(coalesce(file_name,'')),200);
 IF fname = '' THEN fname := 'Imported file'; END IF;
 IF jsonb_typeof(contacts) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'No contacts found in this file'; END IF;
 total := jsonb_array_length(contacts);
 IF total < 1 OR total > 5000 THEN RAISE EXCEPTION 'A file can have 1 to 5,000 contacts (this one has %). Split it into smaller files.', total; END IF;
 BEGIN -- inner block: a preview (dry run) is rolled back at the end, the counts are kept
  FOR r IN SELECT x FROM jsonb_array_elements(contacts) x LOOP
   IF jsonb_typeof(r) IS DISTINCT FROM 'object' THEN skipped := skipped+1; CONTINUE; END IF;
   fn := left(nullif(regexp_replace(btrim(coalesce(r->>'first_name','')),'\s+',' ','g'),''),100);
   ln := left(nullif(regexp_replace(btrim(coalesce(r->>'last_name','')),'\s+',' ','g'),''),100);
   IF fn IS NULL AND ln IS NOT NULL THEN fn := ln; ln := NULL; END IF;
   p1 := app_private.normalize_us_phone(r->>'phone'); p2 := app_private.normalize_us_phone(r->>'phone2');
   IF p1 IS NULL THEN p1 := p2; p2 := NULL; END IF;
   IF p2 = p1 THEN p2 := NULL; END IF;
   em := nullif(lower(btrim(coalesce(r->>'email',''))),'');
   IF em !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN em := NULL; END IF;
   sq := left(nullif(btrim(coalesce(r->>'square_customer_id','')),''),100);
   nt := left(nullif(btrim(coalesce(r->>'notes','')),''),2000);
   ref := nullif(r->>'referral_source','');
   IF ref NOT IN ('google','facebook','instagram','yelp','nextdoor','friend_family','realtor','apartment_manager','repeat_customer','website','other') THEN ref := NULL; END IF;
   SELECT coalesce(array_agg(DISTINCT t ORDER BY t),'{}') INTO tg FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(r->'tags')='array' THEN r->'tags' ELSE '[]'::jsonb END) t WHERE t IN ('repeat','vip','referral');
   opt := coalesce(r->>'email_opt_out','') = 'true';
   hist := CASE WHEN jsonb_typeof(r->'square_history')='object' THEN r->'square_history' END;
   IF fn IS NULL AND p1 IS NULL AND em IS NULL THEN skipped := skipped+1; CONTINUE; END IF;

   -- Who is this? Square ID, then phone, then email.
   how := NULL;
   IF sq IS NOT NULL THEN SELECT * INTO m FROM public.customers c WHERE c.company_id=target_company AND c.square_customer_id=sq LIMIT 1;
    IF FOUND THEN how := 'Square ID'; END IF; END IF;
   IF how IS NULL AND p1 IS NOT NULL THEN
    SELECT * INTO m FROM public.customers c WHERE c.company_id=target_company AND (c.phone IN (p1,p2) OR c.phone2 IN (p1,p2))
     ORDER BY c.archived_at NULLS FIRST, c.created_at LIMIT 1;
    IF FOUND THEN how := 'phone'; END IF; END IF;
   IF how IS NULL AND em IS NOT NULL THEN
    SELECT * INTO m FROM public.customers c WHERE c.company_id=target_company AND lower(c.email)=em
     ORDER BY c.archived_at NULLS FIRST, c.created_at LIMIT 1;
    IF FOUND THEN how := 'email'; END IF; END IF;

   IF how IS NULL THEN
    INSERT INTO public.customers(company_id,name,first_name,last_name,email,phone,phone2,referral_source,tags,office_notes,
      square_customer_id,email_opt_out,square_history,needs_contact_info,import_batch_id)
    VALUES(target_company,concat_ws(' ',coalesce(fn,'Unnamed (imported)'),ln),coalesce(fn,'Unnamed (imported)'),ln,em,p1,p2,ref,tg,
      CASE WHEN nt IS NOT NULL THEN 'Imported note: '||nt END,
      CASE WHEN sq IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.customers c WHERE c.company_id=target_company AND c.square_customer_id=sq) THEN sq END,
      opt,hist,p1 IS NULL AND em IS NULL,b);
    added := added+1;
    CONTINUE;
   END IF;

   -- Same person: fill gaps only.
   adds := '{}';
   np := coalesce(m.phone,p1);
   np2 := coalesce(m.phone2, CASE WHEN p1 IS DISTINCT FROM np THEN p1 WHEN p2 IS DISTINCT FROM np THEN p2 END);
   nem := coalesce(m.email,em);
   nsq := coalesce(m.square_customer_id, CASE WHEN sq IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.customers c WHERE c.company_id=target_company AND c.square_customer_id=sq) THEN sq END);
   SELECT coalesce(array_agg(DISTINCT t ORDER BY t),'{}') INTO ntg FROM unnest(coalesce(m.tags,'{}')||tg) t;
   nhist := coalesce(m.square_history,hist);
   nref := coalesce(m.referral_source,ref);
   nnotes := CASE WHEN nt IS NULL OR position(nt in coalesce(m.office_notes,''))>0 THEN m.office_notes
             ELSE concat_ws(E'\n',m.office_notes,'Imported note: '||nt) END;
   nfn := m.first_name; nln := m.last_name;
   IF coalesce(m.first_name,'') LIKE 'Unnamed (%' AND fn IS NOT NULL THEN nfn := fn; nln := ln; END IF;
   IF np IS DISTINCT FROM m.phone THEN adds := array_append(adds,'phone'); END IF;
   IF np2 IS DISTINCT FROM m.phone2 THEN adds := array_append(adds,'second phone'); END IF;
   IF nem IS DISTINCT FROM m.email THEN adds := array_append(adds,'email'); END IF;
   IF nfn IS DISTINCT FROM m.first_name OR nln IS DISTINCT FROM m.last_name THEN adds := array_append(adds,'name'); END IF;
   IF ntg IS DISTINCT FROM coalesce(m.tags,'{}') THEN adds := array_append(adds,'tags'); END IF;
   IF nnotes IS DISTINCT FROM m.office_notes THEN adds := array_append(adds,'note'); END IF;
   IF nref IS DISTINCT FROM m.referral_source THEN adds := array_append(adds,'heard from'); END IF;
   IF nsq IS DISTINCT FROM m.square_customer_id OR nhist IS DISTINCT FROM m.square_history THEN adds := array_append(adds,'Square link'); END IF;
   IF opt AND NOT m.email_opt_out THEN adds := array_append(adds,'email opt-out'); END IF;
   IF cardinality(adds)=0 THEN unchanged := unchanged+1; CONTINUE; END IF;
   UPDATE public.customers SET phone=np,phone2=np2,email=nem,square_customer_id=nsq,tags=ntg,square_history=nhist,
     referral_source=nref,office_notes=nnotes,first_name=nfn,last_name=nln,email_opt_out=email_opt_out OR opt,
     needs_contact_info=(np IS NULL AND nem IS NULL)
    WHERE company_id=target_company AND id=m.id;
   updated := updated+1;
   IF jsonb_array_length(samples)<25 THEN
    samples := samples||jsonb_build_object('file_name',concat_ws(' ',fn,ln),'customer',m.name,'matched_by',how,'adds',to_jsonb(adds));
   END IF;
  END LOOP;
  res := jsonb_build_object('rows',total,'added',added,'updated',updated,'unchanged',unchanged,'skipped',skipped,'samples',samples);
  IF dry_run THEN RAISE EXCEPTION USING ERRCODE='MV001', MESSAGE='preview only'; END IF;
 EXCEPTION WHEN SQLSTATE 'MV001' THEN NULL; -- preview: undo the work, keep res
 END;
 IF NOT dry_run THEN
  INSERT INTO public.contact_imports(id,company_id,file_name,created_by,rows_read,added,updated,unchanged,skipped)
  VALUES(b,target_company,fname,(SELECT auth.uid()),total,added,updated,unchanged,skipped);
  res := res||jsonb_build_object('import_id',b);
 END IF;
 RETURN res;
END;
$$;
REVOKE ALL ON FUNCTION public.import_contacts(uuid,text,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.import_contacts(uuid,text,jsonb,boolean) TO authenticated;

-- Recent imports for the Customers page.
CREATE OR REPLACE FUNCTION public.list_contact_imports(target_company uuid)
RETURNS TABLE(id uuid, file_name text, created_at timestamptz, created_by_name text, rows_read integer, added integer, updated integer,
 unchanged integer, skipped integer, undone_at timestamptz, removed integer, still_there bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 RETURN QUERY SELECT i.id,i.file_name,i.created_at,
  (SELECT m.display_name FROM public.company_members m WHERE m.company_id=i.company_id AND m.user_id=i.created_by),
  i.rows_read,i.added,i.updated,i.unchanged,i.skipped,i.undone_at,i.removed,
  (SELECT count(*) FROM public.customers c WHERE c.company_id=i.company_id AND c.import_batch_id=i.id)
 FROM public.contact_imports i WHERE i.company_id=target_company ORDER BY i.created_at DESC LIMIT 20;
END;
$$;
REVOKE ALL ON FUNCTION public.list_contact_imports(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_contact_imports(uuid) TO authenticated;

-- Undo: remove the customers an import ADDED, except those that already have an estimate or move.
CREATE OR REPLACE FUNCTION public.undo_contact_import(target_company uuid, import_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n_removed integer; n_kept integer;
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 PERFORM 1 FROM public.contact_imports i WHERE i.company_id=target_company AND i.id=import_id AND i.undone_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'This import was not found or was already undone'; END IF;
 DELETE FROM public.customers c WHERE c.company_id=target_company AND c.import_batch_id=import_id
  AND NOT EXISTS(SELECT 1 FROM public.jobs j WHERE j.company_id=c.company_id AND j.customer_id=c.id);
 GET DIAGNOSTICS n_removed = ROW_COUNT;
 SELECT count(*) INTO n_kept FROM public.customers c WHERE c.company_id=target_company AND c.import_batch_id=import_id;
 UPDATE public.contact_imports SET undone_at=now(),undone_by=(SELECT auth.uid()),removed=n_removed
  WHERE company_id=target_company AND id=import_id;
 RETURN jsonb_build_object('removed',n_removed,'kept',n_kept);
END;
$$;
REVOKE ALL ON FUNCTION public.undo_contact_import(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.undo_contact_import(uuid,uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
