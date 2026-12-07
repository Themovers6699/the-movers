-- Truck colors on the calendars + unassigned-truck alerts (owner request 2026-12-07). Run after 20261207010000_square_pos.sql.
-- Safe to run again; keeps all data.
--  * Every truck has a color. Existing trucks get distinct colors from a fixed palette; new trucks get the next unused
--    palette color (then a random-looking one). The office can change a truck's color.
--  * Red is kept for "no truck yet", so no truck gets red.
--  * Menu badge: booked jobs that need a truck but have none (from today on), and how many are less than 24 hours away.
BEGIN;

ALTER TABLE public.trucks ADD COLUMN IF NOT EXISTS color text;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='trucks_color_hex' AND conrelid='public.trucks'::regclass) THEN
  ALTER TABLE public.trucks ADD CONSTRAINT trucks_color_hex CHECK (color IS NULL OR color ~ '^#[0-9a-f]{6}$');
 END IF;
END $$;

CREATE OR REPLACE FUNCTION app_private.next_truck_color(c uuid, seed text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT coalesce(
  (SELECT p.color FROM unnest(ARRAY['#2563eb','#16a34a','#9333ea','#ea580c','#0891b2','#db2777','#65a30d','#b45309','#4f46e5','#0d9488','#a21caf','#475569']) WITH ORDINALITY p(color,n)
   WHERE NOT EXISTS(SELECT 1 FROM public.trucks t WHERE t.company_id=c AND t.color=p.color) ORDER BY p.n LIMIT 1),
  -- Palette used up: a color from the truck's id, kept away from pure reds.
  '#'||lpad(to_hex((('x'||substr(md5(seed),1,6))::bit(24)::int & x'7f7fff'::int) | x'102040'::int),6,'0'));
$$;
REVOKE ALL ON FUNCTION app_private.next_truck_color(uuid,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION app_private.truck_color_default()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 NEW.color:=lower(nullif(btrim(coalesce(NEW.color,'')),''));
 IF NEW.color IS NULL THEN NEW.color:=app_private.next_truck_color(NEW.company_id,NEW.id::text); END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.truck_color_default() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS truck_color_default ON public.trucks;
CREATE TRIGGER truck_color_default BEFORE INSERT OR UPDATE OF color ON public.trucks FOR EACH ROW EXECUTE FUNCTION app_private.truck_color_default();

-- Existing trucks without a color: palette in name order.
DO $$ DECLARE t record; BEGIN
 FOR t IN SELECT id FROM public.trucks WHERE color IS NULL ORDER BY company_id,name LOOP
  UPDATE public.trucks SET color=NULL WHERE id=t.id; -- the trigger picks the next unused color
 END LOOP;
END $$;
ALTER TABLE public.trucks ALTER COLUMN color SET NOT NULL;

-- Booked jobs that need a truck and have none, from today on (office). "urgent" = less than 24 hours before arrival
-- (arrival time, or 8 AM when no time is set yet).
CREATE OR REPLACE FUNCTION app_private.unassigned_trucks(c uuid)
RETURNS TABLE(job_id uuid, urgent boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT j.id,((j.move_date+coalesce(j.arrival_time,'08:00'::time)) AT TIME ZONE coalesce(co.timezone,'America/Chicago'))<now()+interval '24 hours'
 FROM public.jobs j JOIN public.companies co ON co.id=j.company_id
 WHERE j.company_id=c AND j.status='booked' AND j.truck_needed AND j.truck_id IS NULL AND j.move_date>=app_private.company_today(c);
$$;
REVOKE ALL ON FUNCTION app_private.unassigned_trucks(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.nav_badges(target_company uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid:=(SELECT auth.uid()); est timestamptz; jb timestamptz;
BEGIN
 IF me IS NULL OR NOT app_private.is_office(target_company) THEN RETURN NULL; END IF;
 INSERT INTO public.user_seen(user_id,company_id,what) VALUES(me,target_company,'estimates'),(me,target_company,'jobs') ON CONFLICT DO NOTHING;
 SELECT max(seen_at) FILTER (WHERE what='estimates'),max(seen_at) FILTER (WHERE what='jobs') INTO est,jb FROM public.user_seen WHERE user_id=me AND company_id=target_company;
 RETURN jsonb_build_object(
  'estimates',(SELECT count(*) FROM public.jobs j WHERE j.company_id=target_company AND j.status='estimate' AND j.created_at>est
   AND NOT EXISTS(SELECT 1 FROM public.audit_log a WHERE a.table_name='jobs' AND a.row_id=j.id::text AND a.action='INSERT' AND a.actor=me)),
  'jobs',(SELECT count(*) FROM public.jobs j WHERE j.company_id=target_company AND j.status IN ('booked','in_progress') AND j.booked_at>jb),
  'referrals',(SELECT count(*) FROM public.partner_referrals r WHERE r.company_id=target_company AND r.job_id IS NULL AND r.closed_reason IS NULL),
  'complaints',(SELECT count(*) FROM public.job_complaints c WHERE c.company_id=target_company AND c.status='open'),
  'messages',(SELECT count(*) FROM public.sms_test_messages s WHERE s.company_id=target_company AND s.direction='inbound' AND s.read_at IS NULL),
  'unassigned',(SELECT count(*) FROM app_private.unassigned_trucks(target_company)),
  'unassigned_urgent',(SELECT count(*) FROM app_private.unassigned_trucks(target_company) u WHERE u.urgent));
END;
$$;
REVOKE ALL ON FUNCTION public.nav_badges(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nav_badges(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
