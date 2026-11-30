-- Crew onboarding/training (owner request 2026-11-29). Run after 20261129010000. Safe to run again; keeps all data.
-- Owner decisions:
--  * Each item (a video or a PDF) is assigned per item: all crew (crew leaders + movers), crew leaders only,
--    movers only, or selected people (selected people may include office staff). New hires get "all crew" items
--    automatically because who is assigned is worked out live, not copied.
--  * Reminder only: unfinished required items show a banner; nobody is locked out of their jobs.
--  * Videos are uploaded (private bucket training-files) or linked from YouTube.
--  * PDFs that need a signature: the person signs on screen and the app saves a signed copy of the PDF
--    (original + a signature page) in training-files/<company>/signed/<user>/...
BEGIN;

CREATE TABLE IF NOT EXISTS public.training_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 150),
 description text CHECK (description IS NULL OR length(description)<=2000),
 kind text NOT NULL CHECK (kind IN ('video','document')),
 video_url text CHECK (video_url IS NULL OR video_url ~ '^https://(www\.|m\.)?(youtube\.com|youtu\.be)/'),
 object_path text UNIQUE,
 file_name text CHECK (file_name IS NULL OR length(file_name)<=200),
 audience text NOT NULL DEFAULT 'all_crew' CHECK (audience IN ('all_crew','crew_leaders','movers','selected')),
 required boolean NOT NULL DEFAULT true,
 needs_signature boolean NOT NULL DEFAULT false,
 sort_order integer NOT NULL DEFAULT 0,
 active boolean NOT NULL DEFAULT true,
 created_by uuid DEFAULT (auth.uid()),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (company_id,id),
 CHECK (object_path IS NULL OR object_path LIKE company_id::text||'/items/'||id::text||'/%'),
 CHECK ((kind='video' AND ((video_url IS NOT NULL) <> (object_path IS NOT NULL)) AND NOT needs_signature)
     OR (kind='document' AND object_path IS NOT NULL AND video_url IS NULL))
);
CREATE INDEX IF NOT EXISTS training_items_company_idx ON public.training_items(company_id,active,sort_order);

CREATE TABLE IF NOT EXISTS public.training_item_people (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 item_id uuid NOT NULL,
 user_id uuid NOT NULL,
 UNIQUE (company_id,item_id,user_id),
 FOREIGN KEY (company_id,item_id) REFERENCES public.training_items(company_id,id) ON DELETE CASCADE,
 FOREIGN KEY (company_id,user_id) REFERENCES public.company_members(company_id,user_id)
);

CREATE TABLE IF NOT EXISTS public.training_completions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 item_id uuid NOT NULL,
 user_id uuid NOT NULL,
 item_title text NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT now(),
 signer_name text CHECK (signer_name IS NULL OR length(btrim(signer_name)) BETWEEN 1 AND 100),
 signature_image text CHECK (signature_image IS NULL OR (signature_image LIKE 'data:image/png;base64,%' AND length(signature_image) BETWEEN 100 AND 400000)),
 signed_object_path text UNIQUE CHECK (signed_object_path IS NULL OR signed_object_path LIKE company_id::text||'/signed/'||user_id::text||'/%'),
 UNIQUE (company_id,item_id,user_id),
 FOREIGN KEY (company_id,item_id) REFERENCES public.training_items(company_id,id),
 FOREIGN KEY (company_id,user_id) REFERENCES public.company_members(company_id,user_id)
);

-- Who must complete an item: worked out live from the item's audience and the person's current role.
CREATE OR REPLACE FUNCTION app_private.training_assigned(c uuid, item uuid, u uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS(SELECT 1 FROM public.training_items i
  JOIN public.company_members m ON m.company_id=i.company_id AND m.user_id=u AND m.active
  WHERE i.company_id=c AND i.id=item AND i.active AND (
   (i.audience='all_crew' AND m.role IN ('crew_leader','mover'))
   OR (i.audience='crew_leaders' AND m.role='crew_leader')
   OR (i.audience='movers' AND m.role='mover')
   OR (i.audience='selected' AND EXISTS(SELECT 1 FROM public.training_item_people p WHERE p.company_id=c AND p.item_id=item AND p.user_id=u))));
$$;
REVOKE ALL ON FUNCTION app_private.training_assigned(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION app_private.training_assigned(uuid,uuid,uuid) TO authenticated;

ALTER TABLE public.training_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.training_item_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.training_completions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.training_items,public.training_item_people,public.training_completions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.training_items,public.training_item_people TO authenticated;
GRANT SELECT ON public.training_completions TO authenticated;
GRANT ALL ON public.training_items,public.training_item_people,public.training_completions TO service_role;

DROP POLICY IF EXISTS training_items_read ON public.training_items;
CREATE POLICY training_items_read ON public.training_items FOR SELECT TO authenticated
 USING (app_private.is_office(company_id) OR app_private.training_assigned(company_id,id,(SELECT auth.uid())));
DROP POLICY IF EXISTS training_items_insert ON public.training_items;
CREATE POLICY training_items_insert ON public.training_items FOR INSERT TO authenticated WITH CHECK (app_private.is_office(company_id));
DROP POLICY IF EXISTS training_items_update ON public.training_items;
CREATE POLICY training_items_update ON public.training_items FOR UPDATE TO authenticated USING (app_private.is_office(company_id)) WITH CHECK (app_private.is_office(company_id));
-- Delete only items nobody has completed yet (otherwise archive them, so signed records keep their item).
DROP POLICY IF EXISTS training_items_delete ON public.training_items;
CREATE POLICY training_items_delete ON public.training_items FOR DELETE TO authenticated USING (app_private.is_office(company_id)
 AND NOT EXISTS(SELECT 1 FROM public.training_completions x WHERE x.company_id=training_items.company_id AND x.item_id=training_items.id));

DROP POLICY IF EXISTS training_people_read ON public.training_item_people;
CREATE POLICY training_people_read ON public.training_item_people FOR SELECT TO authenticated USING (app_private.is_office(company_id) OR user_id=(SELECT auth.uid()));
DROP POLICY IF EXISTS training_people_insert ON public.training_item_people;
CREATE POLICY training_people_insert ON public.training_item_people FOR INSERT TO authenticated WITH CHECK (app_private.is_office(company_id));
DROP POLICY IF EXISTS training_people_delete ON public.training_item_people;
CREATE POLICY training_people_delete ON public.training_item_people FOR DELETE TO authenticated USING (app_private.is_office(company_id));

DROP POLICY IF EXISTS training_completions_read ON public.training_completions;
CREATE POLICY training_completions_read ON public.training_completions FOR SELECT TO authenticated USING (app_private.is_office(company_id) OR user_id=(SELECT auth.uid()));

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['training_items','training_item_people','training_completions'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS audit_row ON public.%I', t);
  EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app_private.audit_row()', t);
 END LOOP;
END $$;

-- Files. <company>/items/<item>/<file>: uploaded by the office, readable by the office and the people assigned the item.
--        <company>/signed/<user>/<file>.pdf: the person's own signed copies, readable by them and the office.
-- Upload limit 50 MB (the Free plan's maximum). Raise it after upgrading to Pro.
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('training-files','training-files',false,52428800,ARRAY['video/mp4','video/webm','video/quicktime','application/pdf']) ON CONFLICT(id) DO NOTHING;

CREATE OR REPLACE FUNCTION app_private.training_file_allowed(path text, for_upload boolean)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p text[]; c uuid; me uuid:=(SELECT auth.uid());
BEGIN
 p:=string_to_array(path,'/');
 IF me IS NULL OR array_length(p,1)<>4 OR p[4]='' OR p[1]!~'^[0-9a-f-]{36}$' OR p[3]!~'^[0-9a-f-]{36}$' THEN RETURN false; END IF;
 c:=p[1]::uuid;
 IF p[2]='items' THEN
  RETURN app_private.is_office(c) OR (NOT for_upload AND EXISTS(SELECT 1 FROM public.training_items i WHERE i.company_id=c AND i.object_path=path
   AND app_private.training_assigned(c,i.id,me)));
 ELSIF p[2]='signed' THEN
  RETURN (app_private.is_office(c) AND NOT for_upload) OR (p[3]=me::text AND app_private.is_member(c));
 END IF;
 RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION app_private.training_file_allowed(text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION app_private.training_file_allowed(text,boolean) TO authenticated;

DROP POLICY IF EXISTS training_files_read ON storage.objects;
CREATE POLICY training_files_read ON storage.objects FOR SELECT TO authenticated USING (bucket_id='training-files' AND app_private.training_file_allowed(name,false));
DROP POLICY IF EXISTS training_files_upload ON storage.objects;
CREATE POLICY training_files_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id='training-files' AND app_private.training_file_allowed(name,true));
DROP POLICY IF EXISTS training_files_delete ON storage.objects;
CREATE POLICY training_files_delete ON storage.objects FOR DELETE TO authenticated USING (bucket_id='training-files'
 AND (storage.foldername(name))[2]='items' AND app_private.training_file_allowed(name,true));

-- The signed-in person's training list (only items assigned to them), with whether they finished each one.
CREATE OR REPLACE FUNCTION public.my_training(target_company uuid)
RETURNS TABLE(id uuid, title text, description text, kind text, video_url text, object_path text, file_name text, required boolean,
 needs_signature boolean, completed_at timestamptz, signed_object_path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT i.id,i.title,i.description,i.kind,i.video_url,i.object_path,i.file_name,i.required,i.needs_signature,x.completed_at,x.signed_object_path
 FROM public.training_items i
 LEFT JOIN public.training_completions x ON x.company_id=i.company_id AND x.item_id=i.id AND x.user_id=(SELECT auth.uid())
 WHERE i.company_id=target_company AND app_private.training_assigned(i.company_id,i.id,(SELECT auth.uid()))
 ORDER BY (x.completed_at IS NOT NULL), i.sort_order, i.created_at;
$$;
REVOKE ALL ON FUNCTION public.my_training(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_training(uuid) TO authenticated;

-- Marks an item done. Videos: no signature. PDFs that need a signature: name, signature and the uploaded signed copy.
CREATE OR REPLACE FUNCTION public.complete_training(target_company uuid, item uuid, signer_name text DEFAULT NULL, image text DEFAULT NULL, signed_path text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.training_items%ROWTYPE; me uuid:=(SELECT auth.uid()); done uuid;
BEGIN
 IF me IS NULL OR NOT app_private.training_assigned(target_company,item,me) THEN RAISE EXCEPTION 'This training item is not assigned to you'; END IF;
 SELECT * INTO i FROM public.training_items WHERE company_id=target_company AND id=item;
 SELECT x.id INTO done FROM public.training_completions x WHERE x.company_id=target_company AND x.item_id=item AND x.user_id=me;
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF i.needs_signature THEN
  IF length(btrim(coalesce(signer_name,'')))<2 THEN RAISE EXCEPTION 'Type your full name'; END IF;
  IF coalesce(image,'') NOT LIKE 'data:image/png;base64,%' OR length(image)<100 THEN RAISE EXCEPTION 'Please sign in the box first'; END IF;
  IF signed_path IS NULL OR signed_path NOT LIKE target_company::text||'/signed/'||me::text||'/%'
   OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='training-files' AND o.name=signed_path) THEN
   RAISE EXCEPTION 'The signed copy was not saved. Please try again.'; END IF;
 ELSE signer_name:=NULL; image:=NULL; signed_path:=NULL;
 END IF;
 INSERT INTO public.training_completions(company_id,item_id,user_id,item_title,signer_name,signature_image,signed_object_path)
 VALUES(target_company,item,me,i.title,nullif(btrim(signer_name),''),image,signed_path) RETURNING id INTO done;
 RETURN done;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_training(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_training(uuid,uuid,text,text,text) TO authenticated;

-- Office: everyone who must complete each active item, and when they did.
CREATE OR REPLACE FUNCTION public.training_status(target_company uuid)
RETURNS TABLE(item_id uuid, user_id uuid, display_name text, role text, completed_at timestamptz, signed_object_path text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 RETURN QUERY SELECT i.id,m.user_id,m.display_name,m.role,x.completed_at,x.signed_object_path
 FROM public.training_items i
 JOIN public.company_members m ON m.company_id=i.company_id AND m.active
 LEFT JOIN public.training_completions x ON x.company_id=i.company_id AND x.item_id=i.id AND x.user_id=m.user_id
 WHERE i.company_id=target_company AND app_private.training_assigned(i.company_id,i.id,m.user_id)
 ORDER BY i.sort_order,i.created_at,m.display_name;
END;
$$;
REVOKE ALL ON FUNCTION public.training_status(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.training_status(uuid) TO authenticated;

COMMIT;
