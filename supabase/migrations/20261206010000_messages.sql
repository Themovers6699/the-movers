-- Messages: customers' text replies in the app, and office replies (owner request 2026-12-06).
-- Run after 20261206000000_on_the_way_text.sql. Safe to run again; keeps all data.
--  * Incoming texts were only saved from numbers we had texted; now also from any customer's number.
--  * A conversation = one phone number: our texts (customer_texts) + their replies (sms_test_messages, inbound).
--  * Replies are marked read when the office opens the conversation; unread replies show as a red menu badge.
--  * Office replies are sent by movers-customer-email (mode 'reply') and logged in customer_texts (kind 'office').
BEGIN;

ALTER TABLE public.sms_test_messages ADD COLUMN IF NOT EXISTS read_at timestamptz;
ALTER TABLE public.sms_test_messages ADD COLUMN IF NOT EXISTS read_by uuid;
-- Replies that came in before this change count as read (no surprise backlog).
UPDATE public.sms_test_messages SET read_at=created_at WHERE direction='inbound' AND read_at IS NULL AND created_at<now()-interval '1 minute';
CREATE INDEX IF NOT EXISTS sms_test_messages_phone_idx ON public.sms_test_messages(company_id,to_phone,created_at DESC);
CREATE INDEX IF NOT EXISTS customer_texts_phone_idx ON public.customer_texts(company_id,to_phone,created_at DESC);

-- Office replies may not belong to a job.
ALTER TABLE public.customer_texts ALTER COLUMN job_id DROP NOT NULL;
ALTER TABLE public.customer_texts DROP CONSTRAINT IF EXISTS customer_texts_kind_check;
ALTER TABLE public.customer_texts ADD CONSTRAINT customer_texts_kind_check CHECK (kind IN ('reminder','on_the_way','office'));

-- Incoming texts: also keep those from customers' numbers (not only numbers we texted). Unknown numbers are still ignored.
CREATE OR REPLACE FUNCTION public.record_sms_test_reply(target_company uuid,message_sid text,phone text,message_body text,opt_event text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE known boolean; -- never creates a customer or texting permission from a reply
BEGIN
 known:=EXISTS(SELECT 1 FROM public.sms_test_connections t WHERE t.company_id=target_company AND t.test_phone=record_sms_test_reply.phone)
  OR EXISTS(SELECT 1 FROM public.sms_test_messages m WHERE m.company_id=target_company AND m.to_phone=record_sms_test_reply.phone AND m.direction='outbound')
  OR EXISTS(SELECT 1 FROM public.customer_texts x WHERE x.company_id=target_company AND x.to_phone=record_sms_test_reply.phone)
  OR EXISTS(SELECT 1 FROM public.customers c WHERE c.company_id=target_company AND c.phone=record_sms_test_reply.phone);
 IF NOT known THEN RETURN; END IF;
 -- Logged once; provider retries must not reverse a later STOP/START.
 INSERT INTO public.sms_test_messages(company_id,request_id,to_phone,body,direction,status,provider_sid)
 VALUES(target_company,gen_random_uuid(),phone,left(message_body,4000),'inbound','received',message_sid) ON CONFLICT(provider_sid) DO NOTHING;
 IF NOT FOUND THEN RETURN; END IF;
 IF opt_event IN ('STOP','START') THEN
  INSERT INTO public.sms_suppressions(company_id,phone,blocked) VALUES(target_company,phone,opt_event='STOP')
  ON CONFLICT ON CONSTRAINT sms_suppressions_pkey DO UPDATE SET blocked=excluded.blocked,updated_at=now();
 END IF;
END; $$;
REVOKE ALL ON FUNCTION public.record_sms_test_reply(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_sms_test_reply(uuid,text,text,text,text) TO service_role;

-- Who a number belongs to (newest customer with that number) and whether we may reply:
-- never after STOP; otherwise when they agreed to texts, or they texted us in the last 30 days.
CREATE OR REPLACE FUNCTION app_private.thread_info(c uuid, p text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 WITH cu AS (SELECT id,name,sms_consent_at FROM public.customers WHERE company_id=c AND phone=p ORDER BY created_at DESC LIMIT 1),
 st AS (SELECT coalesce(bool_or(blocked),false) b FROM public.sms_suppressions WHERE company_id=c AND phone=p),
 rc AS (SELECT EXISTS(SELECT 1 FROM public.sms_test_messages WHERE company_id=c AND to_phone=p AND direction='inbound' AND created_at>now()-interval '30 days') r)
 SELECT jsonb_build_object('phone',p,
  'customer',(SELECT jsonb_build_object('id',id,'name',name,'texts_ok',sms_consent_at IS NOT NULL) FROM cu),
  'stopped',(SELECT b FROM st),
  'can_reply',NOT (SELECT b FROM st) AND (coalesce((SELECT sms_consent_at IS NOT NULL FROM cu),false) OR (SELECT r FROM rc)),
  'job',(SELECT jsonb_build_object('id',j.id,'move_date',j.move_date,'status',j.status) FROM public.jobs j WHERE j.company_id=c AND j.customer_id=(SELECT id FROM cu)
   ORDER BY (j.status IN ('booked','in_progress','estimate')) DESC, j.move_date DESC LIMIT 1));
$$;
REVOKE ALL ON FUNCTION app_private.thread_info(uuid,text) FROM PUBLIC,anon,authenticated;

-- The conversation list (office only): newest first, with unread replies.
CREATE OR REPLACE FUNCTION public.message_threads(target_company uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 RETURN coalesce((SELECT jsonb_agg(x ORDER BY (x->>'at') DESC) FROM (
  WITH m AS (
   SELECT to_phone phone,body,created_at at,'out' dir,NULL::timestamptz read_at FROM public.customer_texts WHERE company_id=target_company
   UNION ALL SELECT to_phone,body,created_at,'in',read_at FROM public.sms_test_messages WHERE company_id=target_company AND direction='inbound'),
  l AS (SELECT DISTINCT ON (phone) phone,body,at,dir FROM m ORDER BY phone,at DESC),
  u AS (SELECT phone,count(*) n FROM m WHERE dir='in' AND read_at IS NULL GROUP BY phone)
  SELECT jsonb_build_object('phone',l.phone,'last',left(l.body,140),'at',l.at,'dir',l.dir,'unread',coalesce(u.n,0),
   'name',(SELECT name FROM public.customers c WHERE c.company_id=target_company AND c.phone=l.phone ORDER BY created_at DESC LIMIT 1)) x
  FROM l LEFT JOIN u ON u.phone=l.phone ORDER BY l.at DESC LIMIT 300) t),'[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.message_threads(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.message_threads(uuid) TO authenticated;

-- One conversation (office only). Opening it marks the customer's replies read.
CREATE OR REPLACE FUNCTION public.open_message_thread(target_company uuid, target_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT app_private.is_office(target_company) THEN RAISE EXCEPTION 'Office access required'; END IF;
 IF target_phone IS NULL OR target_phone !~ '^\+1[2-9][0-9]{9}$' THEN RAISE EXCEPTION 'Invalid phone number'; END IF;
 UPDATE public.sms_test_messages SET read_at=now(),read_by=(SELECT auth.uid())
  WHERE company_id=target_company AND to_phone=target_phone AND direction='inbound' AND read_at IS NULL;
 RETURN app_private.thread_info(target_company,target_phone)||jsonb_build_object('messages',coalesce((SELECT jsonb_agg(x ORDER BY (x->>'at')) FROM (
  SELECT * FROM (
   SELECT jsonb_build_object('dir','out','body',t.body,'at',t.created_at,'status',t.status,'kind',t.kind,'eta',t.eta_minutes,
    'by',CASE WHEN t.kind='office' THEN coalesce((SELECT display_name FROM public.company_members cm WHERE cm.company_id=target_company AND cm.user_id=t.sent_by),'Office') END) x,t.created_at at
    FROM public.customer_texts t WHERE t.company_id=target_company AND t.to_phone=target_phone
   UNION ALL
   SELECT jsonb_build_object('dir','in','body',s.body,'at',s.created_at),s.created_at
    FROM public.sms_test_messages s WHERE s.company_id=target_company AND s.to_phone=target_phone AND s.direction='inbound'
  ) a ORDER BY at DESC LIMIT 200) b),'[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.open_message_thread(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.open_message_thread(uuid,text) TO authenticated;

-- Menu badges: add unread text replies.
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
  'messages',(SELECT count(*) FROM public.sms_test_messages s WHERE s.company_id=target_company AND s.direction='inbound' AND s.read_at IS NULL));
END;
$$;
REVOKE ALL ON FUNCTION public.nav_badges(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nav_badges(uuid) TO authenticated;

-- Used by the reply sender (server only): may we reply to this number?
CREATE OR REPLACE FUNCTION public.reply_target(target_company uuid, target_phone text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT app_private.thread_info(target_company,target_phone); $$;
REVOKE ALL ON FUNCTION public.reply_target(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reply_target(uuid,text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
