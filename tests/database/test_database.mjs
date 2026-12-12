import {PGlite} from '@electric-sql/pglite';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const db=new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA storage;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text UNIQUE,email_confirmed_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
GRANT USAGE ON SCHEMA auth,storage TO authenticated,anon; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,anon;
CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY; GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql AS $$ SELECT (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;`);
await db.exec(await readFile(new URL('../../supabase/migrations/20261112000000_schema_v1.sql',import.meta.url),'utf8'));
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const owner=uuid(1),lead=uuid(2),mover=uuid(3),other=uuid(4),outsider=uuid(5),unverified=uuid(6);
await db.exec(`INSERT INTO auth.users VALUES ('${owner}','move@themoverz.com',now()),('${lead}','lead@example.test',now()),('${mover}','mover@example.test',now()),('${other}','other@example.test',now()),('${outsider}','outsider@example.test',now()),('${unverified}','unverified@example.test',NULL)`);
const company=(await db.query("select id from public.companies where slug='the-movers'")).rows[0].id;
const company2=uuid(20),j1=uuid(30),j2=uuid(31),j3=uuid(32),customer=uuid(40),customer2=uuid(41);
async function asUser(id,sql,params=[]){await db.exec('BEGIN');try{await db.query("select set_config('request.jwt.claim.sub',$1,true)",[id??'']);await db.exec('SET LOCAL ROLE authenticated');const result=await db.query(sql,params);await db.exec('COMMIT');return result}catch(e){await db.exec('ROLLBACK');throw e}}
const checks=[];async function test(name,fn){await fn();checks.push(name)};
await test('Verified initial owner can claim The Movers',async()=>{const r=await asUser(owner,'select public.claim_initial_owner() as id');assert.equal(r.rows[0].id,company)});
await test('Wrong email cannot claim company ownership',async()=>assert.rejects(asUser(outsider,'select public.claim_initial_owner()')));
await test('Unverified account cannot claim ownership',async()=>assert.rejects(asUser(unverified,'select public.claim_initial_owner()')));
await test('Owner can register a verified crew leader',async()=>{await asUser(owner,'select public.set_company_member($1,$2,$3,$4)',[company,'lead@example.test','Leader','crew_leader'])});
await asUser(owner,'select public.set_company_member($1,$2,$3,$4)',[company,'mover@example.test','Mover','mover']);
await db.exec(`INSERT INTO public.companies(id,name,slug) VALUES('${company2}','Other Moving Company','other-movers'); INSERT INTO public.company_members(company_id,user_id,display_name,role) VALUES('${company2}','${other}','Other owner','owner');
INSERT INTO public.customers(id,company_id,name,office_notes) VALUES('${customer}','${company}','Customer A','Private sales information'),('${customer2}','${company2}','Customer B','Other company notes');
INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents) VALUES
('${j1}','${company}','${customer}','Assigned customer','2027-12-31','Pick-up A','Drop-off A','residential','booked',2,'hourly',11000,12500),
('${j2}','${company}','${customer}','Unassigned customer','2027-12-30','Pick-up B','Drop-off B','residential','booked',2,'hourly',11000,12500),
('${j3}','${company2}','${customer2}','Other company customer','2027-12-31','Pick-up C','Drop-off C','residential','booked',2,'hourly',11000,12500);
INSERT INTO public.job_assignments VALUES('${company}','${j1}','${lead}','Leader'),('${company}','${j1}','${mover}','Mover');
INSERT INTO public.job_office_notes VALUES('${company}','${j1}','Internal margin and sales notes');`);
await test('Mover sees future assigned job only',async()=>{const r=await asUser(mover,'select id from public.jobs');assert.deepEqual(r.rows.map(r=>r.id),[j1])});
await test('Crew cannot read customer records or office notes',async()=>{assert.equal((await asUser(mover,'select * from public.customers')).rows.length,0);assert.equal((await asUser(lead,'select * from public.job_office_notes')).rows.length,0)});
await test('Crew cannot edit customer-facing job details',async()=>{const r=await asUser(mover,"update public.jobs set customer_name='Changed' where id=$1 returning id",[j1]);assert.equal(r.rows.length,0)});
await test('Crew cannot assign themselves another job',async()=>assert.rejects(asUser(mover,'insert into public.job_assignments values($1,$2,$3,$4)',[company,j2,mover,'Mover'])));
await test('Crew cannot grant themselves a role',async()=>{await assert.rejects(asUser(mover,"update public.company_members set role='owner' where user_id=$1",[mover]));await assert.rejects(asUser(mover,'select public.set_company_member($1,$2,$3,$4)',[company,'mover@example.test','Mover','owner']))});
await test('Same-company owner sees all own jobs but no other company jobs',async()=>{const rows=(await asUser(owner,'select id from public.jobs order by id')).rows.map(r=>r.id);assert.deepEqual(rows,[j1,j2])});
await test('Another company owner cannot see The Movers data',async()=>{assert.deepEqual((await asUser(other,'select id from public.jobs')).rows.map(r=>r.id),[j3])});
await test('Cross-company customer links are rejected',async()=>assert.rejects(asUser(owner,"insert into public.jobs(company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,crew_size,pricing_model,flat_rate_cents) values($1,$2,'Bad link','2027-01-01','A','B','residential',2,'flat',10000)",[company,customer2])));
await test('Mover can record their own time',async()=>{await asUser(mover,"insert into public.time_entries(company_id,job_id,started_at) values($1,$2,'2027-12-31T08:00Z')",[company,j1])});
await test('Mover cannot record another person’s time',async()=>assert.rejects(asUser(mover,"insert into public.time_entries(company_id,job_id,user_id,started_at) values($1,$2,$3,'2027-12-31T08:00Z')",[company,j1,lead])));
await test('Mover cannot record time on an unassigned job',async()=>assert.rejects(asUser(mover,"insert into public.time_entries(company_id,job_id,started_at) values($1,$2,'2027-12-31T08:00Z')",[company,j2])));
await test('Mover cannot record a payment',async()=>assert.rejects(asUser(mover,"insert into public.payment_records(company_id,job_id,method,amount_cents,payment_date) values($1,$2,'cash',5000,'2027-12-31')",[company,j1])));
await test('Assigned leader can report a cash payment',async()=>{await asUser(lead,"insert into public.payment_records(company_id,job_id,method,amount_cents,payment_date) values($1,$2,'cash',5025,'2027-12-31')",[company,j1])});
await test('Leader cannot mark a payment confirmed',async()=>{assert.equal((await asUser(lead,"update public.payment_records set status='confirmed' returning id")).rows.length,0);await assert.rejects(asUser(lead,"insert into public.payment_records(company_id,job_id,method,amount_cents,payment_date,status) values($1,$2,'zelle',5000,'2027-12-31','confirmed')",[company,j1]))});
await test('A check number is required',async()=>assert.rejects(asUser(lead,"insert into public.payment_records(company_id,job_id,method,amount_cents,payment_date) values($1,$2,'check',5000,'2027-12-31')",[company,j1])));
await test('Owner can confirm a reported payment',async()=>{assert.equal((await asUser(owner,"update public.payment_records set status='confirmed' returning id")).rows.length,1)});
await test('Crew cannot read other members’ membership rows',async()=>{assert.equal((await asUser(mover,'select * from public.company_members')).rows.length,1)});
const ownPath=`${company}/${j1}/${mover}/condition.jpg`;
await test('Assigned mover can upload a private job photo',async()=>{await asUser(mover,"insert into storage.objects(bucket_id,name) values('job-photos',$1)",[ownPath])});
await test('Another company cannot read the job photo',async()=>{assert.equal((await asUser(other,'select * from storage.objects')).rows.length,0)});
await test('Uploads to unassigned jobs or another user’s folder fail',async()=>{await assert.rejects(asUser(mover,"insert into storage.objects(bucket_id,name) values('job-photos',$1)",[`${company}/${j2}/${mover}/bad.jpg`]));await assert.rejects(asUser(mover,"insert into storage.objects(bucket_id,name) values('job-photos',$1)",[`${company}/${j1}/${lead}/bad.jpg`]))});
await test('Client cannot overwrite a stored photo',async()=>{assert.equal((await asUser(mover,"update storage.objects set name='replacement' returning id")).rows.length,0)});
await test('Owner can deactivate a member and access stops',async()=>{await asUser(owner,'select public.set_company_member($1,$2,$3,$4,false)',[company,'mover@example.test','Mover','mover']);assert.equal((await asUser(mover,'select * from public.jobs')).rows.length,0);assert.equal((await asUser(mover,'select * from storage.objects')).rows.length,0)});
await test('Unsigned requests cannot retrieve jobs',async()=>{await db.exec('BEGIN; SET LOCAL ROLE anon;');try{await assert.rejects(db.query('select * from public.jobs'))}finally{await db.exec('ROLLBACK')}});
await test('Unknown signed-in account has no company access',async()=>{assert.equal((await asUser(outsider,'select * from public.jobs')).rows.length,0)});
await test('The Movers pricing defaults match requirements',async()=>{const rows=(await asUser(owner,'select crew_size,weekday_rate_cents,weekend_rate_cents,service_base_cents from public.crew_rates order by crew_size')).rows;assert.deepEqual(rows.map(r=>[r.crew_size,Number(r.weekday_rate_cents),Number(r.weekend_rate_cents),Number(r.service_base_cents)]),[[2,11000,12000,7500],[3,13500,15000,9500],[4,18000,20000,14500]])});

await db.exec(await readFile(new URL('../../supabase/migrations/20261114000000_estimates.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261114000000_estimates.sql',import.meta.url),'utf8'));
const payload={customer_name:'Estimate Customer',email:'test@example.test',phone:'555',move_date:'2026-11-16',pick_up_address:'A',drop_off_address:'B',move_type:'residential',crew_size:2,pricing_model:'hourly',estimated_minutes:121,round_trip_miles:40};
const save=(user,p=payload,co=company)=>asUser(user,'select public.save_estimate($1,$2::jsonb) as id',[co,JSON.stringify(p)]);
let estimate;
await test('Owner can atomically save estimate at correct price',async()=>{estimate=(await save(owner)).rows[0].id;const x=(await asUser(owner,'select * from public.jobs where id=$1',[estimate])).rows[0];assert.equal(Number(x.quoted_total_cents),37250);assert.equal(Number(x.service_charge_cents),12500);assert.equal(Number(x.deposit_required_cents),5000)});
await test('Missing mileage is rejected',async()=>assert.rejects(save(owner,{...payload,round_trip_miles:null})));
await test('Mismatched tenant customer is rejected',async()=>assert.rejects(save(owner,{...payload,customer_id:customer2})));
await test('Crew cannot invoke estimate RPC',async()=>assert.rejects(save(lead)));
await test('Other company owner cannot save in The Movers',async()=>assert.rejects(save(other)));
await test('Unregistered account cannot invoke estimate RPC',async()=>assert.rejects(save(outsider)));
await test('Invalid move type rolls back customer insert too',async()=>{const before=(await asUser(owner,'select count(*) from public.customers')).rows[0].count;await assert.rejects(save(owner,{...payload,move_type:'invalid'}));assert.equal((await asUser(owner,'select count(*) from public.customers')).rows[0].count,before)});
await test('Existing customer is reused without duplicate',async()=>{const before=(await asUser(owner,'select count(*) from public.customers')).rows[0].count;await save(owner,{...payload,customer_id:customer});assert.equal((await asUser(owner,'select count(*) from public.customers')).rows[0].count,before)});
await test('Edit keeps same job and updates flat quote with 50 percent deposit',async()=>{await save(owner,{...payload,id:estimate,pricing_model:'flat',flat_rate_cents:100001,out_of_town:true});const x=(await asUser(owner,'select * from public.jobs where id=$1',[estimate])).rows[0];assert.equal(Number(x.quoted_total_cents),100001);assert.equal(Number(x.deposit_required_cents),50001);assert.equal(Number(x.service_charge_cents),0)});
await test('Hourly long distance is rejected',async()=>assert.rejects(save(owner,{...payload,out_of_town:true})));
await test('Weekend rate is used and client totals are ignored',async()=>{const id=(await save(owner,{...payload,move_date:'2026-11-15',quoted_total_cents:1})).rows[0].id;const x=(await asUser(owner,'select * from public.jobs where id=$1',[id])).rows[0];assert.equal(Number(x.hourly_rate_cents),12000);assert.equal(Number(x.quoted_total_cents),39500)});
await test('Booked job is protected from estimate editor',async()=>{await asUser(owner,"update public.jobs set status='booked' where id=$1",[estimate]);await assert.rejects(save(owner,{...payload,id:estimate}))});
await test('New estimate remains invisible to unassigned crew',async()=>assert.equal((await asUser(lead,'select id from public.jobs where id=$1',[estimate])).rows.length,0));

await db.exec(await readFile(new URL('../../supabase/migrations/20261114230000_dispatch.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261114230000_dispatch.sql',import.meta.url),'utf8'));
// Reenable the mover deactivated by the original permission checks.
await asUser(owner,'select public.set_company_member($1,$2,$3,$4,true)',[company,'mover@example.test','Mover','mover']);
const trucks=(await asUser(owner,'select * from public.trucks order by name')).rows;
const details=async(id)=> (await asUser(owner,'select * from public.jobs where id=$1',[id])).rows[0];
const makeBooked=async(p={})=>{const id=(await save(owner,{...payload,...p})).rows[0].id;await asUser(owner,"update public.jobs set status='booked' where id=$1",[id]);return id};
const dispatch=async(user,id,extra={})=>{const old=await details(id);return asUser(user,'select public.save_dispatch_job($1,$2::jsonb)',[company,JSON.stringify({...payload,id,row_version:old.row_version,arrival_time:'09:00',scheduled_minutes:180,truck_id:trucks[0].id,crew_ids:[lead,mover],...extra})])};
const a=await makeBooked();
await test('Booked details can be edited with truck and crew atomically',async()=>{await dispatch(owner,a,{customer_name:'Edited job'});const x=await details(a);assert.equal(x.customer_name,'Edited job');assert.equal(x.truck_id,trucks[0].id);assert.equal(x.scheduled_minutes,180);assert.equal((await asUser(owner,'select * from public.job_assignments where job_id=$1',[a])).rows.length,2)});
await test('Crew sees assigned booked job immediately',async()=>assert.equal((await asUser(lead,'select id from public.jobs where id=$1',[a])).rows.length,1));
await test('Crew and other tenant cannot edit dispatch job',async()=>{await assert.rejects(dispatch(lead,a));await assert.rejects(dispatch(other,a))});
const b=await makeBooked();
await test('Overlapping truck assignment rejected and details rolled back',async()=>{await assert.rejects(dispatch(owner,b,{customer_name:'Should rollback',crew_ids:[]}));assert.equal((await details(b)).customer_name,payload.customer_name);assert.equal((await details(b)).truck_id,null)});
await test('Overlapping crew on a different truck is rejected',async()=>assert.rejects(dispatch(owner,b,{truck_id:trucks[1].id})));
await test('Back-to-back assignments are allowed',async()=>{await dispatch(owner,b,{arrival_time:'12:00'})});
await test('Moving a job to another day retains job identity and assignments',async()=>{await dispatch(owner,b,{move_date:'2026-11-17'});assert.equal((await details(b)).move_date.toISOString().slice(0,10),'2026-11-17');assert.equal((await asUser(owner,'select * from public.job_assignments where job_id=$1',[b])).rows.length,2)});
await test('Stale browser version cannot overwrite a newer job',async()=>{const x=await details(b);await dispatch(owner,b,{move_date:'2026-11-17'});await assert.rejects(dispatch(owner,b,{row_version:x.row_version,move_date:'2026-11-18'}))});
await test('Assigned jobs require arrival time',async()=>assert.rejects(dispatch(owner,b,{arrival_time:''})));
await test('Invalid duration is rejected',async()=>assert.rejects(dispatch(owner,b,{scheduled_minutes:0})));
await test('Cannot exceed quoted crew size',async()=>assert.rejects(dispatch(owner,b,{crew_ids:[lead,mover,other]})));
await test('Foreign company crew and trucks are rejected',async()=>{await assert.rejects(dispatch(owner,b,{crew_ids:[other]}));await db.query("insert into public.trucks(company_id,name) values($1,'Foreign truck')",[company2]);const t=(await db.query('select id from public.trucks where company_id=$1',[company2])).rows[0].id;await assert.rejects(dispatch(owner,b,{truck_id:t}))});
await test('Read-only terminal jobs cannot be edited',async()=>{await asUser(owner,"update public.jobs set status='completed' where id=$1",[b]);await assert.rejects(dispatch(owner,b))});
await test('Crew cannot view fleet or create truck',async()=>{assert.equal((await asUser(lead,'select * from public.trucks')).rows.length,0);await assert.rejects(asUser(lead,"insert into public.trucks(company_id,name) values($1,'Bad')",[company]))});
await test('Stale cancel rejected; valid cancellation persists record',async()=>{const x=await details(a);await assert.rejects(asUser(owner,'select public.cancel_dispatch_job($1,$2,$3)',[company,a,x.row_version-1]));await asUser(owner,'select public.cancel_dispatch_job($1,$2,$3)',[company,a,x.row_version]);assert.equal((await details(a)).status,'cancelled')});
await test('Cancelled job releases its time and resources',async()=>{await dispatch(owner,await makeBooked())});
const night=await makeBooked({move_date:'2026-11-20'});await dispatch(owner,night,{move_date:'2026-11-20',arrival_time:'23:00',scheduled_minutes:180});
await test('Conflict check spans midnight',async()=>{const id=await makeBooked({move_date:'2026-11-21'});await assert.rejects(dispatch(owner,id,{move_date:'2026-11-21',arrival_time:'01:00'}))});
await test('Internal quote writer cannot be invoked by client role',async()=>assert.rejects(asUser(owner,'select app_private.write_job_quote($1,$2::jsonb)',[company,JSON.stringify(payload)])));
await test('Weekend rescheduling recalculates visible customer pricing',async()=>{const id=await makeBooked();await dispatch(owner,id,{move_date:'2026-11-22',arrival_time:'12:00',crew_ids:[],truck_id:''});assert.equal(Number((await details(id)).hourly_rate_cents),12000)});

await db.exec(await readFile(new URL('../../supabase/migrations/20261116000000_sms_connection.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261116000000_sms_connection.sql',import.meta.url),'utf8'));
const testPhone='+14695551234';
await test('SMS connection belongs to The Movers only',async()=>{assert.equal((await asUser(owner,'select * from public.sms_test_connections')).rows.length,1);assert.equal((await asUser(other,'select * from public.sms_test_connections')).rows.length,0);assert.equal((await asUser(lead,'select * from public.sms_test_connections')).rows.length,0)});
await test('Test phone is office-only and validates number',async()=>{await assert.rejects(asUser(lead,'select public.set_sms_test_phone($1,$2)',[company,testPhone]));await assert.rejects(asUser(other,'select public.set_sms_test_phone($1,$2)',[company,testPhone]));await assert.rejects(asUser(owner,'select public.set_sms_test_phone($1,$2)',[company,'4695551234']));await asUser(owner,'select public.set_sms_test_phone($1,$2)',[company,testPhone])});
const reserve=(who,request=uuid(80),co=company)=>asUser(who,'select public.reserve_sms_test($1,$2,$3) as value',[co,request,testPhone]);
let testMessage;
await test('Office can reserve one fixed-body test',async()=>{const r=(await reserve(owner)).rows[0].value;assert.equal(r.created,true);assert.equal(r.phone,testPhone);assert.ok(r.body.startsWith('The Movers:'));testMessage=r.id});
await test('Retrying same request cannot send a duplicate',async()=>{const r=(await reserve(owner)).rows[0].value;assert.equal(r.created,false);assert.equal(r.id,testMessage)});
await test('One-minute limit enforced',async()=>assert.rejects(reserve(owner,uuid(81))));
await test('Crew and another company cannot reserve tests',async()=>{await assert.rejects(reserve(lead));await assert.rejects(reserve(other));await assert.rejects(reserve(owner,uuid(81),company2))});
await test('Clients cannot insert logs or forge provider results',async()=>{await assert.rejects(asUser(owner,"insert into public.sms_test_messages(company_id,request_id,to_phone,body,direction,status) values($1,$2,$3,'Fake','outbound','delivered')",[company,uuid(89),testPhone]));await assert.rejects(asUser(owner,'select public.finish_sms_test($1,$2,$3)',[testMessage,'SM'+'1'.repeat(32),'delivered']))});
async function service(sql,args=[]){await db.exec('BEGIN; SET LOCAL ROLE service_role;');try{const r=await db.query(sql,args);await db.exec('COMMIT');return r}catch(e){await db.exec('ROLLBACK');throw e}}
const finish=(status)=>service('select public.finish_sms_test($1,$2,$3)',[testMessage,'SM'+'1'.repeat(32),status]);
await test('Provider progress cannot regress delivered status',async()=>{await finish('queued');await finish('delivered');await finish('sent');assert.equal((await asUser(owner,'select status from public.sms_test_messages where id=$1',[testMessage])).rows[0].status,'delivered')});
const inbound=(id,body,event)=>service('select public.record_sms_test_reply($1,$2,$3,$4,$5)',[company,'SM'+id.repeat(32),testPhone,body,event]);
await test('Signed inbound STOP records suppression',async()=>{await inbound('2','STOP','STOP');assert.equal((await asUser(owner,'select blocked from public.sms_suppressions')).rows[0].blocked,true)});
await db.query("update public.sms_test_messages set created_at=now()-interval '2 minutes' where id=$1",[testMessage]);
await test('Opted-out test number cannot receive another test',async()=>assert.rejects(reserve(owner,uuid(81))));
await test('Changing recipient and back does not erase STOP',async()=>{await asUser(owner,'select public.set_sms_test_phone($1,$2)',[company,'+14695551235']);await asUser(owner,'select public.set_sms_test_phone($1,$2)',[company,testPhone]);await assert.rejects(reserve(owner,uuid(81)))});
await test('START reenables number; duplicate old STOP webhook does not reverse it',async()=>{await inbound('3','START','START');await inbound('2','STOP','STOP');assert.equal((await asUser(owner,'select blocked from public.sms_suppressions')).rows[0].blocked,false);await reserve(owner,uuid(81))});
await test('Inbound messages are deduplicated by provider SID',async()=>{await inbound('4','Test reply',null);await inbound('4','Test reply',null);assert.equal((await asUser(owner,"select count(*) as n from public.sms_test_messages where provider_sid=$1",['SM'+'4'.repeat(32)])).rows[0].n,1)});
await test('Unknown inbound numbers do not create customer or SMS records',async()=>{const before=(await asUser(owner,'select count(*) as n from public.sms_test_messages')).rows[0].n;await service('select public.record_sms_test_reply($1,$2,$3,$4,$5)',[company,'SM'+'5'.repeat(32),'+14695559999','Unknown',null]);assert.equal((await asUser(owner,'select count(*) as n from public.sms_test_messages')).rows[0].n,before)});
await test('Crew and other tenant cannot read messages or suppressions',async()=>{for(const u of [lead,mover,other]){assert.equal((await asUser(u,'select * from public.sms_test_messages')).rows.length,0);assert.equal((await asUser(u,'select * from public.sms_suppressions')).rows.length,0)}});
await test('Public clients cannot clear opt-out or change log status',async()=>{await assert.rejects(asUser(owner,'update public.sms_suppressions set blocked=false'));await assert.rejects(asUser(owner,"update public.sms_test_messages set status='delivered'"))});
await test('Changed recipient is rejected before sending',async()=>assert.rejects(asUser(owner,'select public.reserve_sms_test($1,$2,$3)',[company,uuid(83),'+14695558888'])));
await test('Ten requests per 24 hours caps test usage',async()=>{await db.query("update public.sms_test_messages set created_at=now()-interval '2 minutes' where direction='outbound'");for(let i=0;i<8;i++)await db.query("insert into public.sms_test_messages(company_id,request_id,to_phone,body,direction,status,created_at) values($1,$2,$3,'Fixed','outbound','failed',now()-interval '2 minutes')",[company,uuid(100+i),testPhone]);await assert.rejects(reserve(owner,uuid(82)))});
await test('Anonymous clients cannot read connection or send',async()=>{await db.exec('BEGIN; SET LOCAL ROLE anon;');try{await assert.rejects(db.query('select * from public.sms_test_connections'))}finally{await db.exec('ROLLBACK')}});
// ---- Phase 0 hardening (applied as an upgrade over the populated database above, twice to prove it is rerunnable)
await db.query("update public.customers set phone='(469) 555-0100' where id=$1",[customer]);
await db.exec(await readFile(new URL('../../supabase/migrations/20261124000000_phase0_hardening.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261124000000_phase0_hardening.sql',import.meta.url),'utf8'));
await test('Upgrade reformats existing customer phones to +1',async()=>{assert.equal((await db.query('select phone from public.customers where id=$1',[customer])).rows[0].phone,'+14695550100')});
await test('Office cannot write jobs directly (server functions only)',async()=>{await assert.rejects(asUser(owner,'update public.jobs set quoted_total_cents=1 where id=$1',[j1]));await assert.rejects(asUser(owner,'delete from public.jobs where id=$1',[j2]));await assert.rejects(asUser(owner,"insert into public.jobs(company_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,crew_size,pricing_model,flat_rate_cents) values($1,'Direct','2027-01-01','A','B','residential',2,'flat',10000)",[company]))});
await test('Office cannot change crew assignments directly',async()=>{await assert.rejects(asUser(owner,'insert into public.job_assignments values($1,$2,$3,$4)',[company,j2,lead,'Leader']));await assert.rejects(asUser(owner,'delete from public.job_assignments where job_id=$1',[j1]));assert.equal((await db.query('select count(*)::int n from public.job_assignments where job_id=$1',[j1])).rows[0].n,2)});
const p0=(await save(owner,{...payload,customer_name:'Phase Zero',phone:'(469) 555-0123',move_date:'2027-03-03'})).rows[0].id;
await test('New phone numbers are saved in +1 format; invalid ones kept as typed',async()=>{const c=(await db.query('select c.phone from public.customers c join public.jobs j on j.customer_id=c.id where j.id=$1',[p0])).rows[0];assert.equal(c.phone,'+14695550123');const bad=(await save(owner,{...payload,customer_name:'Bad Phone',phone:'555'})).rows[0].id;assert.equal((await db.query('select c.phone from public.customers c join public.jobs j on j.customer_id=c.id where j.id=$1',[bad])).rows[0].phone,'555')});
await test('Crew and other companies cannot book an estimate',async()=>{await assert.rejects(asUser(lead,'select public.book_estimate($1,$2)',[company,p0]));await assert.rejects(asUser(other,'select public.book_estimate($1,$2)',[company,p0]));assert.equal((await details(p0)).status,'estimate')});
await test('Office books an estimate through book_estimate',async()=>{await asUser(owner,'select public.book_estimate($1,$2)',[company,p0]);assert.equal((await details(p0)).status,'booked')});
await test('Booking an already-booked job is rejected',async()=>assert.rejects(asUser(owner,'select public.book_estimate($1,$2)',[company,p0])));
await test('Dispatch saves still assign crew after the lockdown',async()=>{await dispatch(owner,p0,{move_date:'2027-03-03',truck_id:'',crew_ids:[lead]});assert.deepEqual((await db.query('select user_id from public.job_assignments where job_id=$1',[p0])).rows.map(r=>r.user_id),[lead])});
await test('Booking is audited with the acting user and before/after values',async()=>{const a=(await asUser(owner,"select * from public.audit_log where table_name='jobs' and row_id=$1 and action='UPDATE' and new_row->>'status'='booked' and old_row->>'status'='estimate'",[p0])).rows[0];assert.ok(a,'booking audit row missing');assert.equal(a.actor,owner);assert.equal(a.company_id,company);assert.equal(a.old_row.status,'estimate');assert.equal(a.new_row.status,'booked')});
await test('Assignment changes are audited',async()=>{const rows=(await asUser(owner,"select action from public.audit_log where table_name='job_assignments' and row_id=$1",[p0+'/'+lead])).rows;assert.deepEqual(rows.map(r=>r.action),['INSERT'])});
await test('Crew and other companies cannot read the audit log',async()=>{for(const u of [lead,other,outsider])assert.equal((await asUser(u,"select * from public.audit_log where company_id=$1",[company])).rows.length,0)});
await test('Nobody can edit or erase audit history from the app',async()=>{await assert.rejects(asUser(owner,'delete from public.audit_log'));await assert.rejects(asUser(owner,'update public.audit_log set actor=null'));await assert.rejects(asUser(owner,"insert into public.audit_log(company_id,table_name,action) values($1,'jobs','UPDATE')",[company]))});
await test('Anonymous clients cannot call book_estimate or read the audit log',async()=>{await db.exec('BEGIN; SET LOCAL ROLE anon;');try{await assert.rejects(db.query('select public.book_estimate($1,$2)',[company,p0]))}finally{await db.exec('ROLLBACK')}await db.exec('BEGIN; SET LOCAL ROLE anon;');try{await assert.rejects(db.query('select * from public.audit_log'))}finally{await db.exec('ROLLBACK')}});
// ---- Staff invites (Supabase's auth.users has invited_at; add it to the local stand-in)
await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS invited_at timestamptz');
await db.exec(await readFile(new URL('../../supabase/migrations/20261124200000_staff_invites.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261124200000_staff_invites.sql',import.meta.url),'utf8'));
const invitee=uuid(90),admin2=uuid(91),stranger=uuid(92);
await db.exec(`INSERT INTO auth.users(id,email,email_confirmed_at,invited_at) VALUES ('${invitee}','invitee@example.test',NULL,now()),('${admin2}','admin2@example.test',now(),NULL),('${stranger}','stranger@example.test',NULL,NULL)`);
const invite=(user,target,role='mover',co=company,name='New Person')=>asUser(user,'select public.register_invited_member($1,$2,$3,$4)',[co,target,name,role]);
await test('Browser sessions cannot look up logins by email',async()=>{await assert.rejects(asUser(owner,'select * from public.staff_invite_lookup($1)',['invitee@example.test']));await db.exec('BEGIN; SET LOCAL ROLE anon;');try{await assert.rejects(db.query('select * from public.staff_invite_lookup($1)',['invitee@example.test']))}finally{await db.exec('ROLLBACK')}});
await test('Server lookup reports whether a login exists, is confirmed and has company access',async()=>{const r=(await db.query('select * from public.staff_invite_lookup($1)',['  INVITEE@example.test '])).rows[0];assert.equal(r.user_id,invitee);assert.equal(r.confirmed,false);assert.equal(r.has_membership,false);const lead1=(await db.query('select * from public.staff_invite_lookup($1)',['lead@example.test'])).rows[0];assert.equal(lead1.confirmed,true);assert.equal(lead1.has_membership,true);assert.equal((await db.query('select * from public.staff_invite_lookup($1)',['nobody@example.test'])).rows.length,0)});
await test('Owner can give an invited (not yet confirmed) person crew access',async()=>{await invite(owner,invitee,'crew_leader');const m=(await db.query('select role,active,display_name from public.company_members where company_id=$1 and user_id=$2',[company,invitee])).rows[0];assert.deepEqual(m,{role:'crew_leader',active:true,display_name:'New Person'})});
await test('Invited access is recorded with the office user who granted it',async()=>{const a=(await db.query("select actor,action from public.audit_log where table_name='company_members' and new_row->>'user_id'=$1 order by id",[invitee])).rows;assert.equal(a[0].actor,owner);assert.equal(a[0].action,'INSERT')});
await test('A login that is neither invited nor confirmed cannot be given access',async()=>assert.rejects(invite(owner,stranger),/No invite or verified login/));
await test('Nobody can be invited as owner, and invalid names are rejected',async()=>{await assert.rejects(invite(owner,admin2,'owner'),/office admin, crew leader or mover/);await assert.rejects(invite(owner,admin2,'mover',company,'  '),/name/)});
await test('Crew and other companies cannot grant access',async()=>{await assert.rejects(invite(lead,admin2,'mover'),/Office access required/);await assert.rejects(invite(other,admin2,'mover'),/Office access required/);assert.equal((await db.query('select count(*)::int n from public.company_members where company_id=$1 and user_id=$2',[company,admin2])).rows[0].n,0)});
await test('An office admin cannot change the owner or invite themselves',async()=>{await invite(owner,admin2,'office_admin');await assert.rejects(invite(admin2,owner,'mover'),/Owner access cannot be changed/);await assert.rejects(invite(admin2,admin2,'mover'),/cannot invite yourself/);assert.equal((await db.query('select role from public.company_members where company_id=$1 and user_id=$2',[company,owner])).rows[0].role,'owner')});
await test('Re-inviting updates name and role and reactivates access',async()=>{await db.query('update public.company_members set active=false where company_id=$1 and user_id=$2',[company,invitee]);await invite(admin2,invitee,'mover',company,'Renamed Person');const m=(await db.query('select role,active,display_name from public.company_members where company_id=$1 and user_id=$2',[company,invitee])).rows[0];assert.deepEqual(m,{role:'mover',active:true,display_name:'Renamed Person'})});
// ---- Staff invites part 2: password check (Supabase's auth.users has encrypted_password)
await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text');
await db.exec(await readFile(new URL('../../supabase/migrations/20261124210000_staff_invite_password_check.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261124210000_staff_invite_password_check.sql',import.meta.url),'utf8'));
await test('Lookup tells an opened-but-unfinished invite apart from a working login',async()=>{await db.query("update auth.users set email_confirmed_at=now(),encrypted_password='' where id=$1",[invitee]);await db.query("update auth.users set encrypted_password='$2a$10$hash' where id=$1",[lead]);const a=(await db.query('select * from public.staff_invite_lookup($1)',['invitee@example.test'])).rows[0];assert.equal(a.confirmed,true);assert.equal(a.has_password,false);const b=(await db.query('select * from public.staff_invite_lookup($1)',['lead@example.test'])).rows[0];assert.equal(b.has_password,true)});
await test('Password check lookup is still server-only',async()=>assert.rejects(asUser(owner,'select * from public.staff_invite_lookup($1)',['invitee@example.test'])));
// ---- Staff records (Supabase's auth.users has last_sign_in_at)
await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS last_sign_in_at timestamptz');
await db.exec(await readFile(new URL('../../supabase/migrations/20261125000000_staff_profiles.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125000000_staff_profiles.sql',import.meta.url),'utf8'));
const saveStaff=(user,target,p,co=company)=>asUser(user,'select public.save_staff_profile($1,$2,$3::jsonb)',[co,target,JSON.stringify(p)]);
const leadName=(await db.query('select display_name from public.company_members where company_id=$1 and user_id=$2',[company,lead])).rows[0].display_name;
await test('Crew cannot read staff records, wages or the directory, or save staff',async()=>{assert.equal((await asUser(lead,'select * from public.staff_profiles')).rows.length,0);assert.equal((await asUser(lead,'select * from public.staff_pay_rates')).rows.length,0);await assert.rejects(asUser(lead,'select * from public.staff_directory($1)',[company]));await assert.rejects(saveStaff(lead,lead,{display_name:'Me',phone:'1'}))});
await test('Office admin saves contact details; phones and state are tidied',async()=>{await saveStaff(admin2,lead,{display_name:leadName,role:'crew_leader',active:true,phone:'(469) 555-0111',address_line:'1 Main St',city:'Plano',state:'tx',postal_code:'75074',worker_type:'1099_contractor',start_date:'2026-11-01',emergency_contact_name:'Pat',emergency_contact_phone:'469.555.0112',office_notes:'Has CDL'});const p=(await asUser(admin2,'select * from public.staff_profiles where user_id=$1',[lead])).rows[0];assert.equal(p.phone,'+14695550111');assert.equal(p.emergency_contact_phone,'+14695550112');assert.equal(p.state,'TX');assert.equal(p.worker_type,'1099_contractor');assert.equal(p.office_notes,'Has CDL')});
await test('Wage changes are kept as dated history; re-saving the same wage adds nothing',async()=>{const base={display_name:leadName};await saveStaff(admin2,lead,{...base,hourly_rate_cents:1850,rate_effective_date:'2026-11-01'});await saveStaff(admin2,lead,{...base,hourly_rate_cents:1850,rate_effective_date:'2026-11-15'});await saveStaff(admin2,lead,{...base,hourly_rate_cents:2000,rate_effective_date:'2026-12-01'});const r=(await asUser(owner,'select hourly_rate_cents::int c,effective_date::text d,created_by from public.staff_pay_rates where user_id=$1 order by effective_date',[lead])).rows;assert.deepEqual(r.map(x=>[x.c,x.d]),[[1850,'2026-11-01'],[2000,'2026-12-01']]);assert.equal(r[0].created_by,admin2)});
await test('Wages must be within $0–$1,000 per hour; unknown worker types are rejected',async()=>{await assert.rejects(saveStaff(owner,lead,{display_name:leadName,hourly_rate_cents:100001}),/between/);await assert.rejects(saveStaff(owner,lead,{display_name:leadName,worker_type:'freelancer'}),/worker type/)});
await test('Office directory shows login emails and unfinished invites',async()=>{const d=Object.fromEntries((await asUser(admin2,'select * from public.staff_directory($1)',[company])).rows.map(r=>[r.user_id,r]));assert.equal(d[lead].email,'lead@example.test');assert.equal(d[lead].invite_pending,false);assert.equal(d[invitee].invite_pending,true)});
await test('Office admin cannot edit the owner; nobody can switch off their own or the owner\'s access',async()=>{await assert.rejects(saveStaff(admin2,owner,{display_name:'Changed'}),/Only the owner/);await assert.rejects(saveStaff(owner,owner,{display_name:'Owner',active:false}),/owner's role and access/);await assert.rejects(saveStaff(owner,owner,{display_name:'Owner',role:'mover'}),/owner's role and access/);await assert.rejects(saveStaff(admin2,admin2,{display_name:'Admin',active:false}),/own office access/);await assert.rejects(saveStaff(admin2,admin2,{display_name:'Admin',role:'mover'}),/own office access/)});
await test('Owner can update their own contact details',async()=>{await saveStaff(owner,owner,{display_name:'Farhood Sani',worker_type:'owner_salaried',phone:'4695550100'});assert.equal((await asUser(owner,'select phone from public.staff_profiles where user_id=$1',[owner])).rows[0].phone,'+14695550100')});
await test('Office can change roles and deactivate crew; nobody can be made owner here',async()=>{await saveStaff(admin2,lead,{display_name:leadName,role:'mover',active:false});const m=(await db.query('select role,active from public.company_members where company_id=$1 and user_id=$2',[company,lead])).rows[0];assert.deepEqual(m,{role:'mover',active:false});await assert.rejects(saveStaff(owner,lead,{display_name:leadName,role:'owner'}),/office admin, crew leader or mover/);await saveStaff(owner,lead,{display_name:leadName,role:'crew_leader',active:true})});
await test('Other companies cannot read or edit our staff',async()=>{assert.equal((await asUser(other,'select * from public.staff_profiles where company_id=$1',[company])).rows.length,0);await assert.rejects(saveStaff(other,lead,{display_name:'X'}));await assert.rejects(asUser(other,'select * from public.staff_directory($1)',[company]))});
await test('Staff record and wage changes appear in the audit log with who made them',async()=>{const a=(await db.query("select table_name,actor from public.audit_log where table_name in ('staff_profiles','staff_pay_rates') and actor=$1",[admin2])).rows;assert.ok(a.some(r=>r.table_name==='staff_profiles'));assert.ok(a.some(r=>r.table_name==='staff_pay_rates'))});
await test('Login-email change log is server-only and records the office user',async()=>{await assert.rejects(asUser(owner,'select public.record_staff_email_change($1,$2,$3,$4,$5)',[company,lead,owner,'a@x.test','b@x.test']));await db.query('select public.record_staff_email_change($1,$2,$3,$4,$5)',[company,lead,admin2,'lead@example.test','lead2@example.test']);const r=(await asUser(owner,"select actor,old_row->>'email' o,new_row->>'email' n from public.audit_log where table_name='login_email'")).rows[0];assert.deepEqual(r,{actor:admin2,o:'lead@example.test',n:'lead2@example.test'})});
// ---- Staff birthdays (month + day only)
await db.exec(await readFile(new URL('../../supabase/migrations/20261125010000_staff_birthday.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125010000_staff_birthday.sql',import.meta.url),'utf8'));
await test('Birthday month and day are saved, and earlier details stay intact',async()=>{await saveStaff(admin2,lead,{display_name:leadName,role:'crew_leader',active:true,phone:'(469) 555-0111',birthday_month:'2',birthday_day:'29'});const p=(await asUser(owner,'select birthday_month,birthday_day,phone from public.staff_profiles where user_id=$1',[lead])).rows[0];assert.deepEqual(p,{birthday_month:2,birthday_day:29,phone:'+14695550111'})});
await test('Impossible or half-filled birthdays are rejected; clearing both is allowed',async()=>{await assert.rejects(saveStaff(owner,lead,{display_name:leadName,birthday_month:'4',birthday_day:'31'}),/does not exist/);await assert.rejects(saveStaff(owner,lead,{display_name:leadName,birthday_month:'5',birthday_day:''}),/both/);await saveStaff(owner,lead,{display_name:leadName,birthday_month:'',birthday_day:''});assert.equal((await db.query('select birthday_month from public.staff_profiles where user_id=$1',[lead])).rows[0].birthday_month,null)});
// ---- Leaving the company: end date + reason
await db.exec(await readFile(new URL('../../supabase/migrations/20261125020000_staff_separation.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125020000_staff_separation.sql',import.meta.url),'utf8'));
await test('Deactivating someone requires an end date and a reason',async()=>{await assert.rejects(saveStaff(admin2,lead,{display_name:leadName,role:'crew_leader',active:false}),/end date and reason/);await assert.rejects(saveStaff(admin2,lead,{display_name:leadName,role:'crew_leader',active:false,end_date:'2026-11-30',separation_reason:'fired'}),/Unknown reason/);assert.equal((await db.query('select active from public.company_members where company_id=$1 and user_id=$2',[company,lead])).rows[0].active,true)});
await test('Deactivated staff keep their contact details and pay history, but lose all access',async()=>{await saveStaff(admin2,lead,{display_name:leadName,role:'crew_leader',active:false,phone:'(469) 555-0111',address_line:'1 Main St',city:'Plano',state:'TX',postal_code:'75074',end_date:'2026-11-30',separation_reason:'let_go',separation_note:'Final pay sent'});const p=(await asUser(owner,'select end_date::text e,separation_reason r,separation_note n,phone,address_line from public.staff_profiles where user_id=$1',[lead])).rows[0];assert.deepEqual(p,{e:'2026-11-30',r:'let_go',n:'Final pay sent',phone:'+14695550111',address_line:'1 Main St'});assert.ok((await asUser(owner,'select 1 from public.staff_pay_rates where user_id=$1',[lead])).rows.length>0);assert.equal((await asUser(lead,'select * from public.jobs')).rows.length,0)});
await test('Re-activating clears the end date; the old one stays in the audit log',async()=>{await saveStaff(owner,lead,{display_name:leadName,role:'crew_leader',active:true,phone:'(469) 555-0111',end_date:'2026-11-30',separation_reason:'let_go'});const p=(await db.query('select end_date,separation_reason from public.staff_profiles where user_id=$1',[lead])).rows[0];assert.deepEqual(p,{end_date:null,separation_reason:null});assert.ok((await db.query("select 1 from public.audit_log where table_name='staff_profiles' and old_row->>'separation_reason'='let_go'")).rows.length>0)});
// ---- Phase 1A: customers v2 (applied over all existing customers and jobs)
await db.query("update public.customers set name='Maria de la Cruz' where id=$1",[customer]);
await db.exec(await readFile(new URL('../../supabase/migrations/20261125030000_customers_v2.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125030000_customers_v2.sql',import.meta.url),'utf8'));
const cust=async id=>(await db.query('select name,first_name,last_name,phone,phone2,referral_source,tags,email from public.customers where id=$1',[id])).rows[0];
await test('Upgrade splits existing names: last word is the last name',async()=>{const c=await cust(customer);assert.equal(c.first_name,'Maria de la');assert.equal(c.last_name,'Cruz')});
const saveCust=(user,p)=>asUser(user,'select public.save_customer($1,$2::jsonb) as id',[company,JSON.stringify(p)]);
await test('Office edits first/last name exactly; full name follows; phones and email tidied',async()=>{await saveCust(owner,{id:customer,first_name:'Maria',last_name:'de la Cruz',phone:'469-555-0100',phone2:'(214) 555-0101',email:' Maria@Example.TEST ',referral_source:'realtor',tags:['vip','repeat','vip'],office_notes:'Gate code 1234'});const c=await cust(customer);assert.equal(c.name,'Maria de la Cruz');assert.equal(c.first_name,'Maria');assert.equal(c.last_name,'de la Cruz');assert.equal(c.phone,'+14695550100');assert.equal(c.phone2,'+12145550101');assert.equal(c.email,'maria@example.test');assert.equal(c.referral_source,'realtor');assert.deepEqual(c.tags,['repeat','vip'])});
await test('Renaming updates open estimates/booked jobs, not completed ones',async()=>{const done=uuid(95);await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,flat_rate_cents) VALUES('${done}','${company}','${customer}','Maria (old name)','2025-01-05','Old A','Old B','residential','completed',2,'flat',30000)`);await saveCust(owner,{id:customer,first_name:'Maria',last_name:'Cruz-Lopez',phone:'469-555-0100',phone2:'(214) 555-0101',email:'maria@example.test',referral_source:'realtor',tags:['repeat','vip'],office_notes:'Gate code 1234'});const names=Object.fromEntries((await db.query('select id,customer_name from public.jobs where customer_id=$1',[customer])).rows.map(r=>[r.id,r.customer_name]));assert.equal(names[done],'Maria (old name)');assert.equal(names[j1],'Maria Cruz-Lopez')});
await test('Customer validation: first name, email, referral and tags',async()=>{await assert.rejects(saveCust(owner,{first_name:'  '}),/first name/);await assert.rejects(saveCust(owner,{first_name:'A',email:'nope'}),/valid email/);await assert.rejects(saveCust(owner,{first_name:'A',referral_source:'tiktok'}));await assert.rejects(saveCust(owner,{first_name:'A',tags:['gold']}),/tag/)});
await test('Office can add a new customer; crew and other companies cannot',async()=>{const id=(await saveCust(admin2,{first_name:'Sam',last_name:'Lee',phone:'4695550177'})).rows[0].id;assert.equal((await cust(id)).name,'Sam Lee');await assert.rejects(saveCust(lead,{first_name:'X'}),/Office access/);await assert.rejects(asUser(other,'select public.save_customer($1,$2::jsonb)',[company,JSON.stringify({id,first_name:'Hacked'})]),/Office access/)});
const find=async(q,user=owner)=>(await asUser(user,'select id,name,job_count,total_matches from public.search_customers($1,$2)',[company,q])).rows;
await test('Search finds customers by name, email, either phone in any format, or job address',async()=>{assert.ok((await find('cruz')).some(r=>r.id===customer));assert.ok((await find('MARIA@example')).some(r=>r.id===customer));assert.ok((await find('(214) 555-0101')).some(r=>r.id===customer));assert.ok((await find('1-469-555-0100')).some(r=>r.id===customer));assert.ok((await find('Old A')).some(r=>r.id===customer));assert.equal((await find('zzz-nobody')).length,0)});
await test('Search counts moves; empty search lists everyone with a total; % and _ are literal',async()=>{const r=(await find('cruz')).find(x=>x.id===customer);assert.ok(Number(r.job_count)>=2);const all=await find('');assert.equal(Number(all[0].total_matches),Number((await db.query('select count(*) n from public.customers where company_id=$1',[company])).rows[0].n));assert.equal((await find('%')).length,0)});
await test('Only office users can search, and only their own company',async()=>{await assert.rejects(find('cruz',lead),/Office access/);await assert.rejects(asUser(other,'select * from public.search_customers($1,$2)',[company,'cruz']),/Office access/)});
await test('Estimate form (wrapped save_estimate) stores first/last, second phone and referral',async()=>{const id=(await save(owner,{...payload,customer_name:'Ana Maria Ruiz',first_name:'Ana Maria',last_name:'Ruiz',phone2:'214.555.0102',referral_source:'google',move_date:'2027-04-04'})).rows[0].id;const c=(await db.query('select c.* from public.customers c join public.jobs j on j.customer_id=c.id where j.id=$1',[id])).rows[0];assert.deepEqual([c.first_name,c.last_name,c.name,c.phone2,c.referral_source],['Ana Maria','Ruiz','Ana Maria Ruiz','+12145550102','google']);assert.equal((await details(id)).customer_name,'Ana Maria Ruiz')});
await test('Older app versions (name only) still work through the wrapped functions',async()=>{const id=(await save(owner,{...payload,customer_name:'Old Style Name',move_date:'2027-04-05'})).rows[0].id;const c=(await db.query('select c.first_name,c.last_name from public.customers c join public.jobs j on j.customer_id=c.id where j.id=$1',[id])).rows[0];assert.deepEqual([c.first_name,c.last_name],['Old Style','Name'])});
await test('Wrapped save_dispatch_job still saves and applies customer fields; wrappers stay office-only',async()=>{const id=(await save(owner,{...payload,customer_name:'Dee Patch',move_date:'2027-05-05'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await dispatch(owner,id,{move_date:'2027-05-05',truck_id:'',crew_ids:[],first_name:'Dee',last_name:'Patchett',customer_name:'Dee Patchett',referral_source:'yelp'});const c=(await db.query('select c.name,c.referral_source from public.customers c join public.jobs j on j.customer_id=c.id where j.id=$1',[id])).rows[0];assert.deepEqual([c.name,c.referral_source],['Dee Patchett','yelp']);await assert.rejects(save(lead,{...payload,first_name:'X'}),/Office access/);await assert.rejects(asUser(owner,'select app_private.save_estimate_v1($1,$2::jsonb)',[company,JSON.stringify(payload)]))});
// ---- Referral tag + tags from the estimate form
await db.exec(await readFile(new URL('../../supabase/migrations/20261125040000_customer_referral_tag.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125040000_customer_referral_tag.sql',import.meta.url),'utf8'));
await test('All three tags (repeat, VIP, referral) can be saved on the Customers screen',async()=>{await saveCust(owner,{id:customer,first_name:'Maria',last_name:'Cruz-Lopez',phone:'469-555-0100',email:'maria@example.test',tags:['referral','vip','repeat']});assert.deepEqual((await cust(customer)).tags,['referral','repeat','vip']);await assert.rejects(saveCust(owner,{id:customer,first_name:'Maria',tags:['gold']}),/Unknown customer tag/)});
await test('The estimate form sets tags on the customer; leaving tags out keeps them',async()=>{const id=(await save(owner,{...payload,customer_name:'Tia Tag',first_name:'Tia',last_name:'Tag',tags:['referral'],move_date:'2027-06-06'})).rows[0].id;const cid=(await details(id)).customer_id;assert.deepEqual((await cust(cid)).tags,['referral']);await save(owner,{...payload,id,customer_name:'Tia Tag',move_date:'2027-06-06'});assert.deepEqual((await cust(cid)).tags,['referral']);await assert.rejects(save(owner,{...payload,first_name:'X',tags:['nope'],move_date:'2027-06-07'}),/Unknown customer tag/)});
// ---- Phase 1B: stops, arrival windows, service type, truck needed (applied over all existing jobs)
await db.exec(await readFile(new URL('../../supabase/migrations/20261125050000_job_stops.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125050000_job_stops.sql',import.meta.url),'utf8'));
const stopsOf=async id=>(await db.query('select position,kind,address,location_type,bedrooms,floor,unit,access_notes from public.job_stops where job_id=$1 order by position',[id])).rows;
await test('Upgrade gives every existing job a pick-up and a drop-off stop (once)',async()=>{const s=await stopsOf(j1);assert.deepEqual(s.map(x=>[x.position,x.kind,x.address]),[[1,'pickup','Pick-up A'],[2,'dropoff','Drop-off A']])});
const threeStops=[{kind:'pickup',address:'1 Elm St, Plano',location_type:'house',bedrooms:'3',floor:'',unit:''},{kind:'pickup',address:'Public Storage #210, Frisco',location_type:'storage',bedrooms:'',floor:'1',unit:'210',access_notes:'Gate code 4455'},{kind:'dropoff',address:'9 Oak Ave Apt 1204, Dallas',location_type:'high_rise',bedrooms:'2',floor:'12',unit:'1204'}];
const p1b={...payload,customer_name:'Stop Test',first_name:'Stop',last_name:'Test',move_date:'2027-07-07',arrival_time:'08:00',arrival_window_end:'09:00',service_type:'full_move',truck_needed:true,stops:threeStops,pick_up_address:'1 Elm St, Plano',drop_off_address:'9 Oak Ave Apt 1204, Dallas'};
let sj;
await test('An estimate saves 3 stops with details, a window, service type; first/last addresses stay in sync',async()=>{sj=(await save(owner,p1b)).rows[0].id;const s=await stopsOf(sj);assert.equal(s.length,3);assert.deepEqual([s[1].kind,s[1].location_type,s[1].floor,s[1].unit,s[1].access_notes],['pickup','storage',1,'210','Gate code 4455']);assert.deepEqual([s[2].bedrooms,s[2].floor],[2,12]);const j=await details(sj);assert.equal(j.pick_up_address,'1 Elm St, Plano');assert.equal(j.drop_off_address,'9 Oak Ave Apt 1204, Dallas');assert.equal(j.arrival_window_end,'09:00:00');assert.equal(j.service_type,'full_move');assert.equal(j.truck_needed,true)});
await test('Saving the same stops again changes nothing in the history',async()=>{const before=(await db.query("select count(*)::int n from public.audit_log where table_name='job_stops' and row_id=$1",[sj])).rows[0].n;await save(owner,{...p1b,id:sj});assert.equal((await db.query("select count(*)::int n from public.audit_log where table_name='job_stops' and row_id=$1",[sj])).rows[0].n,before)});
await test('Changing a stop is saved and recorded with who made it',async()=>{await save(owner,{...p1b,id:sj,stops:[threeStops[0],{...threeStops[2],floor:'14'}],drop_off_address:threeStops[2].address});const s=await stopsOf(sj);assert.equal(s.length,2);assert.equal(s[1].floor,14);assert.ok((await db.query("select 1 from public.audit_log where table_name='job_stops' and row_id=$1 and actor=$2",[sj,owner])).rows.length>0)});
await test('Stop rules: 2 to 5, pick-up first, drop-off last, valid details',async()=>{const bad=async(stops,re)=>assert.rejects(save(owner,{...p1b,id:sj,stops}),re);await bad([threeStops[0]],/2 to 5/);await bad(Array(6).fill(threeStops[0]),/2 to 5/);await bad([threeStops[2],threeStops[0]],/first address must be a pick-up/);await bad([threeStops[0],threeStops[1]],/last address must be a drop-off/);await bad([threeStops[0],{...threeStops[2],address:'  '}],/Stop 2: enter the address/);await bad([threeStops[0],{...threeStops[2],location_type:'castle'}],/location type/);await bad([threeStops[0],{...threeStops[2],bedrooms:'11'}],/bedrooms/);assert.equal((await stopsOf(sj)).length,2)});
await test('Arrival window must end after it starts',async()=>{await assert.rejects(save(owner,{...p1b,id:sj,arrival_time:'12:00',arrival_window_end:'12:00'}),/window must end after/);await save(owner,{...p1b,id:sj,arrival_time:'12:00',arrival_window_end:'14:00'});assert.equal((await details(sj)).arrival_window_end,'14:00:00')});
await test('A no-truck job cannot get a truck; turning the truck back on and assigning one in the same save works',async()=>{await save(owner,{...p1b,id:sj,service_type:'load_only',truck_needed:false});assert.deepEqual([(await details(sj)).service_type,(await details(sj)).truck_needed],['load_only',false]);await asUser(owner,'select public.book_estimate($1,$2)',[company,sj]);await assert.rejects(dispatch(owner,sj,{...p1b,id:sj,truck_needed:false,truck_id:trucks[1].id,crew_ids:[],arrival_time:'06:00',arrival_window_end:'07:00',move_date:'2027-07-08',scheduled_minutes:60}),/no truck needed/);await dispatch(owner,sj,{...p1b,id:sj,truck_needed:true,truck_id:trucks[1].id,crew_ids:[],arrival_time:'06:00',arrival_window_end:'07:00',move_date:'2027-07-08',scheduled_minutes:60});const j=await details(sj);assert.equal(j.truck_id,trucks[1].id);assert.equal(j.truck_needed,true);await assert.rejects(save(owner,{...p1b,service_type:'moving_day'}),/Unknown service type/)});
await test('Crew see the stops of jobs assigned to them only',async()=>{assert.equal((await asUser(lead,'select * from public.job_stops where job_id=$1',[j1])).rows.length,2);assert.equal((await asUser(lead,'select * from public.job_stops where job_id=$1',[sj])).rows.length,0);assert.equal((await asUser(other,'select * from public.job_stops where job_id=$1',[j1])).rows.length,0);await assert.rejects(asUser(owner,"insert into public.job_stops(company_id,job_id,position,kind,address) values($1,$2,3,'pickup','x')",[company,j1]))});
await test('Customer search finds a customer by a middle stop address',async()=>{const id=(await save(owner,{...p1b,customer_name:'Mid Stop',first_name:'Mid',last_name:'Stop',move_date:'2027-07-09'})).rows[0].id;const cid=(await details(id)).customer_id;assert.ok((await find('Public Storage #210')).some(r=>r.id===cid))});
await test('Older app versions (no stops in the save) leave stops untouched',async()=>{const before=await stopsOf(sj);await save(owner,{...payload,id:sj,customer_name:'Stop Test',move_date:'2027-07-08',pick_up_address:before[0].address,drop_off_address:before[before.length-1].address}).catch(()=>{});assert.deepEqual(await stopsOf(sj),before)});
// ---- Delete / archive customers
await db.exec(await readFile(new URL('../../supabase/migrations/20261125060000_customer_archive_delete.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125060000_customer_archive_delete.sql',import.meta.url),'utf8'));
await test('A customer without estimates or moves can be deleted; the audit log keeps who and what',async()=>{const id=(await saveCust(owner,{first_name:'Typo',last_name:'Person'})).rows[0].id;await asUser(admin2,'select public.delete_customer($1,$2)',[company,id]);assert.equal((await db.query('select count(*)::int n from public.customers where id=$1',[id])).rows[0].n,0);const a=(await db.query("select actor,old_row->>'name' n from public.audit_log where table_name='customers' and row_id=$1 and action='DELETE'",[id])).rows[0];assert.deepEqual(a,{actor:admin2,n:'Typo Person'})});
await test('A customer with moves cannot be deleted, with a clear message',async()=>{await assert.rejects(asUser(owner,'select public.delete_customer($1,$2)',[company,customer]),/can't be deleted\. Archive them instead/);assert.equal((await db.query('select count(*)::int n from public.customers where id=$1',[customer])).rows[0].n,1)});
await test('Archived customers disappear from search unless asked for; restoring brings them back',async()=>{await asUser(owner,'select public.set_customer_archived($1,$2,true)',[company,customer]);assert.equal((await find('Cruz-Lopez')).length,0);const withArchived=(await asUser(owner,'select id,archived_at from public.search_customers($1,$2,200,true)',[company,'Cruz-Lopez'])).rows;assert.ok(withArchived.some(r=>r.id===customer&&r.archived_at));await asUser(owner,'select public.set_customer_archived($1,$2,false)',[company,customer]);assert.ok((await find('Cruz-Lopez')).some(r=>r.id===customer))});
await test('Crew and other companies cannot delete or archive; direct deletes are blocked',async()=>{await assert.rejects(asUser(lead,'select public.delete_customer($1,$2)',[company,customer]),/Office access/);await assert.rejects(asUser(other,'select public.set_customer_archived($1,$2,true)',[company,customer]),/Office access/);await assert.rejects(asUser(owner,'delete from public.customers where id=$1',[customer]))});
// ---- One-address jobs for load/unload/pack-only
await db.exec(await readFile(new URL('../../supabase/migrations/20261125070000_single_address_jobs.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261125070000_single_address_jobs.sql',import.meta.url),'utf8'));
const one=(kind,service,extra={})=>({...p1b,customer_name:'One Stop',first_name:'One',last_name:'Stop',move_date:'2027-08-08',service_type:service,truck_needed:false,stops:[{kind,address:'5 Solo Ln, Plano',location_type:'apartment',bedrooms:'1',floor:'2',unit:'B'}],pick_up_address:'5 Solo Ln, Plano',drop_off_address:'5 Solo Ln, Plano',...extra});
await test('Load-only job with one pick-up address saves; pick-up and drop-off both hold it',async()=>{const id=(await save(owner,one('pickup','load_only'))).rows[0].id;assert.equal((await stopsOf(id)).length,1);const j=await details(id);assert.deepEqual([j.pick_up_address,j.drop_off_address,j.service_type],['5 Solo Ln, Plano','5 Solo Ln, Plano','load_only'])});
await test('Unload-only needs its one address to be a drop-off; pack-only accepts either',async()=>{await save(owner,one('dropoff','unload_only'));await assert.rejects(save(owner,one('pickup','unload_only')),/must be a drop-off/);await assert.rejects(save(owner,one('dropoff','load_only')),/must be a pick-up/);await save(owner,one('pickup','pack_only'));await save(owner,one('dropoff','pack_only'))});
await test('Full moves and same-complex jobs still need two addresses',async()=>{await assert.rejects(save(owner,one('pickup','full_move')),/needs 2 to 5 addresses/);await assert.rejects(save(owner,one('pickup','same_complex')),/needs 2 to 5 addresses/)});
await test('Switching a one-address job to a full move without adding an address is refused',async()=>{const id=(await save(owner,one('pickup','load_only',{move_date:'2027-08-09'}))).rows[0].id;await assert.rejects(save(owner,one('pickup','full_move',{id,move_date:'2027-08-09'})),/needs 2 to 5/);assert.equal((await details(id)).service_type,'load_only')});
// ---- Pricing settings, add-ons, manual service charge
await db.exec(await readFile(new URL('../../supabase/migrations/20261126000000_pricing_settings.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261126000000_pricing_settings.sql',import.meta.url),'utf8'));
const items=async()=>(await asUser(owner,'select id,name,category,unit_price_cents,active from public.price_items where company_id=$1 order by sort_order',[company])).rows;
await test('Each company gets the starter add-on list once, at $0',async()=>{const it=await items();assert.deepEqual(it.map(x=>x.name).slice(0,3),['Piano','Gun safe','Small box (S-box)']);assert.equal(it.length,10);assert.ok(it.every(x=>Number(x.unit_price_cents)===0))});
const baseSettings={depot_address:'525 N Ave, Plano, TX 75074',minimum_minutes:120,billing_increment_minutes:15,standard_deposit_cents:5000,out_of_town_deposit_percent:50};
const rate=(n,wd,we,base)=>({crew_size:n,weekday_rate_cents:wd,weekend_rate_cents:we,service_base_cents:base,service_cents_per_mile:120,round_service_up_to_cents:500});
await test('Office saves crew rates for 2 to 6 movers and the general rules; changes are audited',async()=>{await asUser(admin2,'select public.save_pricing($1,$2::jsonb)',[company,JSON.stringify({settings:baseSettings,rates:[rate(2,11000,12000,7500),rate(3,13500,15000,9500),rate(4,18000,20000,14500),rate(5,22500,25000,17500),rate(6,27000,30000,20000)]})]);const r=(await asUser(owner,'select crew_size,weekday_rate_cents from public.crew_rates where company_id=$1 order by crew_size',[company])).rows;assert.deepEqual(r.map(x=>[x.crew_size,Number(x.weekday_rate_cents)]),[[2,11000],[3,13500],[4,18000],[5,22500],[6,27000]]);assert.ok((await db.query("select 1 from public.audit_log where table_name='crew_rates' and actor=$1",[admin2])).rows.length>0)});
await test('Pricing rules are validated; crew and other companies cannot change prices; direct writes blocked',async()=>{const bad=p=>assert.rejects(asUser(owner,'select public.save_pricing($1,$2::jsonb)',[company,JSON.stringify(p)]));await bad({rates:[rate(2,11000,12000,7500),rate(2,1,1,1)]});await bad({rates:[rate(11,1,1,1)]});await bad({rates:[rate(2,100001,1,1)]});await bad({settings:{...baseSettings,out_of_town_deposit_percent:120}});await assert.rejects(asUser(lead,'select public.save_pricing($1,$2::jsonb)',[company,JSON.stringify({settings:baseSettings})]),/Office access/);await assert.rejects(asUser(other,'select public.save_price_items($1,$2::jsonb)',[company,'[]']),/Office access/);await assert.rejects(asUser(owner,'update public.crew_rates set weekday_rate_cents=1 where company_id=$1',[company]));await assert.rejects(asUser(owner,"insert into public.price_items(company_id,name,category) values($1,'X','fee')",[company]))});
let piano,box;
await test('Office prices the add-ons, adds new ones and switches old ones off',async()=>{const it=await items();const list=it.map(x=>({id:x.id,name:x.name,category:x.category,unit_label:'each',unit_price_cents:x.name==='Piano'?15000:x.name==='Medium box (M-box)'?325:Number(x.unit_price_cents),active:x.name!=='Tape'}));list.push({name:'Hot tub',category:'fee',unit_label:'each',unit_price_cents:30000,active:true});await asUser(admin2,'select public.save_price_items($1,$2::jsonb)',[company,JSON.stringify(list)]);const after=await items();piano=after.find(x=>x.name==='Piano');box=after.find(x=>x.name==='Medium box (M-box)');assert.equal(Number(piano.unit_price_cents),15000);assert.equal(after.find(x=>x.name==='Tape').active,false);assert.ok(after.some(x=>x.name==='Hot tub'));assert.equal((await asUser(lead,'select count(*)::int n from public.price_items where company_id=$1',[company])).rows[0].n,11)});
const pq={...payload,customer_name:'Price Q',first_name:'Price',last_name:'Q',move_date:'2027-09-08',estimated_minutes:121,round_trip_miles:40};
await test('Add-ons are added to the quote total with the price as quoted',async()=>{const id=(await save(owner,{...pq,line_items:[{item_id:piano.id,quantity:1},{item_id:box.id,quantity:10}]})).rows[0].id;const j=await details(id);assert.equal(Number(j.add_ons_cents),15000+3250);const base=(await save(owner,{...pq,move_date:'2027-09-15'})).rows[0].id;assert.equal(Number(j.quoted_total_cents),Number((await details(base)).quoted_total_cents)+18250);const l=(await db.query('select name,unit_price_cents,quantity,total_cents from public.job_line_items where job_id=$1 order by position',[id])).rows;assert.deepEqual(l.map(x=>[x.name,Number(x.total_cents)]),[['Piano',15000],['Medium box (M-box)',3250]])});
await test('Switched-off add-ons cannot be added; bad quantities are refused',async()=>{const tape=(await items()).find(x=>x.name==='Tape');await assert.rejects(save(owner,{...pq,line_items:[{item_id:tape.id,quantity:1}]}),/not on the active price list/);await assert.rejects(save(owner,{...pq,line_items:[{item_id:piano.id,quantity:0}]}),/quantity/)});
await test('Manual service charge replaces the mileage formula; mileage can be left unknown',async()=>{const id=(await save(owner,{...pq,round_trip_miles:0,miles_unknown:true,service_charge_manual:true,manual_service_charge_cents:12500,line_items:[{item_id:piano.id,quantity:1}]})).rows[0].id;const j=await details(id);assert.equal(Number(j.service_charge_cents),12500);assert.equal(j.service_charge_manual,true);assert.equal(j.round_trip_miles,null);const labor=Math.round(Number(j.hourly_rate_cents)*135/60);assert.equal(Number(j.quoted_total_cents),labor+12500+15000);await assert.rejects(save(owner,{...pq,service_charge_manual:true,manual_service_charge_cents:null}),/service charge amount/)});
await test('Older app versions keep a manual service charge and add-ons when saving',async()=>{const id=(await save(owner,{...pq,move_date:'2027-09-22',round_trip_miles:0,miles_unknown:true,service_charge_manual:true,manual_service_charge_cents:9900,line_items:[{item_id:piano.id,quantity:1}]})).rows[0].id;const before=await details(id);await save(owner,{...pq,id,move_date:'2027-09-22',round_trip_miles:12});const after=await details(id);assert.equal(Number(after.service_charge_cents),9900);assert.equal(Number(after.add_ons_cents),15000);assert.equal(Number(after.quoted_total_cents),Number(before.quoted_total_cents))});
await test('Out-of-town deposit (50%) includes add-ons',async()=>{const id=(await save(owner,{...pq,move_date:'2027-10-01',out_of_town:true,pricing_model:'flat',flat_rate_cents:200000,line_items:[{item_id:piano.id,quantity:2}]})).rows[0].id;const j=await details(id);assert.equal(Number(j.quoted_total_cents),230000);assert.equal(Number(j.deposit_required_cents),115000)});
// ---- Import fields and undo_import
await db.exec(await readFile(new URL('../../supabase/migrations/20261126010000_import_fields.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261126010000_import_fields.sql',import.meta.url),'utf8'));
const ib=uuid(700),ic=uuid(701),ij=uuid(702),ij2=uuid(703);
await db.exec(`INSERT INTO public.customers(id,company_id,name,square_customer_id,email_opt_out,needs_contact_info,import_batch_id) VALUES('${ic}','${company}','Imported Person','SQ123',true,true,'${ib}');
INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,flat_rate_cents,import_batch_id,import_note) VALUES
 ('${ij}','${company}','${ic}','Imported Person','2023-05-05','Old A','Old B','residential','completed',2,'flat',0,'${ib}','Price unknown'),
 ('${ij2}','${company}','${ic}','Imported Person','2023-06-06','Old C','Old D','residential','completed',2,'flat',50000,'${ib}',null);
INSERT INTO public.job_stops(company_id,job_id,position,kind,address) VALUES('${company}','${ij}',1,'pickup','Old A'),('${company}','${ij}',2,'dropoff','Old B');`);
await test('A Square customer ID can only be imported once per company',async()=>assert.rejects(db.query(`INSERT INTO public.customers(company_id,name,square_customer_id) VALUES('${company}','Dup','SQ123')`)));
await test('Undo import is server-only and refuses once crew were assigned to an imported job',async()=>{await assert.rejects(asUser(owner,'select public.undo_import($1)',[ib]));await db.query(`INSERT INTO public.job_assignments VALUES('${company}','${ij2}','${lead}','Leader')`);await assert.rejects(db.query('select public.undo_import($1)',[ib]),/worked on since/);await db.query('delete from public.job_assignments where job_id=$1',[ij2])});
await test('Undo import removes exactly that batch (jobs, stops, notes, customers)',async()=>{const r=(await db.query('select public.undo_import($1) as r',[ib])).rows[0].r;assert.match(r,/Removed 2 jobs and 1 customers/);assert.equal((await db.query('select count(*)::int n from public.jobs where import_batch_id=$1',[ib])).rows[0].n,0);assert.equal((await db.query('select count(*)::int n from public.job_stops where job_id=$1',[ij])).rows[0].n,0);assert.ok((await db.query('select count(*)::int n from public.customers')).rows[0].n>0)});
// ---- Phase 2A: crew job screens
await db.exec(await readFile(new URL('../../supabase/migrations/20261127000000_crew_app.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261127000000_crew_app.sql',import.meta.url),'utf8'));
const crewMover=uuid(800),crewJob=uuid(801),otherJob=uuid(802);
await db.exec(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES('${crewMover}','crewmover@example.test',now());
INSERT INTO public.company_members(company_id,user_id,display_name,role,active) VALUES('${company}','${crewMover}','Mo Mover','mover',true);
INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,arrival_window_end,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,quoted_total_cents)
 VALUES('${crewJob}','${company}','${customer}','Crew Test','2026-11-20','08:00','09:00','1 Start St','9 End Ave','residential','booked',2,'hourly',11000,12500,34500),
       ('${otherJob}','${company}','${customer}','Not Yours','2026-11-20','12:00','14:00','2 Other St','8 Other Ave','residential','booked',2,'hourly',11000,12500,34500);
INSERT INTO public.job_stops(company_id,job_id,position,kind,address,access_notes) VALUES('${company}','${crewJob}',1,'pickup','1 Start St','Gate 1234'),('${company}','${crewJob}',2,'dropoff','9 End Ave',null);
INSERT INTO public.job_assignments VALUES('${company}','${crewJob}','${lead}','Leader'),('${company}','${crewJob}','${crewMover}','Mo Mover');`);
await test('Crew can no longer read jobs or add-on prices directly; movers cannot read the price list',async()=>{assert.equal((await asUser(crewMover,'select * from public.jobs')).rows.length,0);assert.equal((await asUser(lead,'select * from public.jobs where id=$1',[crewJob])).rows.length,0);assert.equal((await asUser(crewMover,'select * from public.price_items')).rows.length,0);assert.ok((await asUser(lead,'select * from public.price_items')).rows.length>0);assert.ok((await asUser(owner,'select * from public.jobs where id=$1',[crewJob])).rows.length===1)});
await test('My jobs: crew see only their assigned jobs, with basics',async()=>{const r=(await asUser(crewMover,'select * from public.crew_jobs($1,$2,$3)',[company,'2026-11-01','2026-12-31'])).rows;assert.deepEqual(r.map(x=>x.id),[crewJob]);assert.deepEqual(r[0].crew_names,['Leader','Mo Mover']);assert.equal(r[0].i_am_leader,false);assert.equal((await asUser(lead,'select * from public.crew_jobs($1,$2,$3)',[company,'2026-11-01','2026-12-31'])).rows[0].i_am_leader,true);assert.ok((await asUser(owner,'select * from public.crew_jobs($1,$2,$3)',[company,'2026-11-01','2026-12-31'])).rows.length>=2);await assert.rejects(asUser(outsider,'select * from public.crew_jobs($1,$2,$3)',[company,'2026-11-01','2026-12-31']))});
await test('Movers get job basics and access notes but never prices or customer contact',async()=>{const d=(await asUser(crewMover,'select public.crew_job_detail($1,$2) as d',[company,crewJob])).rows[0].d;assert.equal(d.customer_name,'Crew Test');assert.equal(d.stops[0].access_notes,'Gate 1234');assert.equal(d.crew.length,2);for(const k of ['customer','pricing','add_ons'])assert.equal(d[k],undefined,k);assert.ok(!JSON.stringify(d).includes('34500')&&!JSON.stringify(d).includes('+1'))});
await test('Crew leaders get customer contact and pricing; nobody gets jobs that are not theirs',async()=>{const d=(await asUser(lead,'select public.crew_job_detail($1,$2) as d',[company,crewJob])).rows[0].d;assert.equal(d.i_am_leader,true);assert.equal(d.pricing.quoted_total_cents,34500);assert.ok(d.customer.name);await assert.rejects(asUser(lead,'select public.crew_job_detail($1,$2)',[company,otherJob]),/not assigned/);await assert.rejects(asUser(crewMover,'select public.crew_job_detail($1,$2)',[company,otherJob]),/not assigned/)});
await test('Movers cannot start or finish jobs; leaders cannot start before the move day',async()=>{await assert.rejects(asUser(crewMover,'select public.start_job($1,$2)',[company,crewJob]),/crew leader or the office/);await db.query("update public.jobs set move_date=(now() AT TIME ZONE 'America/Chicago')::date + 3 where id=$1",[crewJob]);await assert.rejects(asUser(lead,'select public.start_job($1,$2)',[company,crewJob]),/started on the move day/);await db.query("update public.jobs set move_date=(now() AT TIME ZONE 'America/Chicago')::date where id=$1",[crewJob])});
await test('Leader starts and finishes the job; times are recorded and the steps must be in order',async()=>{await assert.rejects(asUser(lead,'select public.finish_job($1,$2)',[company,crewJob]),/Start the job/);await asUser(lead,'select public.start_job($1,$2)',[company,crewJob]);let j=await details(crewJob);assert.equal(j.status,'in_progress');assert.ok(j.actual_start_at);await assert.rejects(asUser(lead,'select public.start_job($1,$2)',[company,crewJob]),/Only a booked job/);await asUser(lead,'select public.finish_job($1,$2)',[company,crewJob]);j=await details(crewJob);assert.equal(j.status,'completed');assert.ok(new Date(j.actual_end_at)>=new Date(j.actual_start_at))});
await test('Crew add notes to their own jobs only; notes are permanent and attributed',async()=>{await asUser(crewMover,'select public.add_job_note($1,$2,$3)',[company,crewJob,'Customer asked us to protect the hardwood floor']);await assert.rejects(asUser(crewMover,'select public.add_job_note($1,$2,$3)',[company,otherJob,'x']),/not assigned/);await assert.rejects(asUser(crewMover,'select public.add_job_note($1,$2,$3)',[company,crewJob,'  ']),/Write a note/);const n=(await asUser(lead,'select author,body from public.job_notes where job_id=$1',[crewJob])).rows;assert.deepEqual(n,[{author:crewMover,body:'Customer asked us to protect the hardwood floor'}]);await assert.rejects(asUser(crewMover,'update public.job_notes set body=$1',['changed']));await assert.rejects(asUser(owner,'delete from public.job_notes'))});
await test('Photos can be tagged before/after/damage/other',async()=>{const path=`${company}/${crewJob}/${crewMover}/front-door.jpg`;await asUser(crewMover,"insert into public.job_photos(company_id,job_id,object_path,category) values($1,$2,$3,'damage')",[company,crewJob,path]);assert.equal((await asUser(lead,'select category from public.job_photos where object_path=$1',[path])).rows[0].category,'damage');await assert.rejects(asUser(crewMover,"insert into public.job_photos(company_id,job_id,object_path,category) values($1,$2,$3,'selfie')",[company,crewJob,`${company}/${crewJob}/${crewMover}/x.jpg`]))});
// ---- Owner can be assigned as crew
await db.exec(await readFile(new URL('../../supabase/migrations/20261127010000_owner_on_crew.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261127010000_owner_on_crew.sql',import.meta.url),'utf8'));
await test('The owner can be assigned to a job as crew, next to a crew leader',async()=>{const id=(await save(owner,{...payload,customer_name:'Owner Crew',move_date:'2027-12-01'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await dispatch(owner,id,{move_date:'2027-12-01',truck_id:'',crew_ids:[owner,lead],crew_size:2});const ids=(await db.query('select user_id from public.job_assignments where job_id=$1 order by user_id',[id])).rows.map(r=>r.user_id).sort();assert.deepEqual(ids,[owner,lead].sort());const mine=(await asUser(owner,'select * from public.crew_jobs($1,$2,$3)',[company,'2027-12-01','2027-12-01'])).rows;assert.ok(mine.some(r=>r.id===id))});
await test('Office admins and inactive people still cannot be assigned as crew',async()=>{const id=(await save(owner,{...payload,customer_name:'Not Crew',move_date:'2027-12-02'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await assert.rejects(dispatch(owner,id,{move_date:'2027-12-02',truck_id:'',crew_ids:[admin2],crew_size:2}),/movers, crew leaders or the owner/);await db.query('update public.company_members set active=false where company_id=$1 and user_id=$2',[company,crewMover]);await assert.rejects(dispatch(owner,id,{move_date:'2027-12-02',truck_id:'',crew_ids:[crewMover],crew_size:2}),/movers, crew leaders or the owner/);await db.query('update public.company_members set active=true where company_id=$1 and user_id=$2',[company,crewMover])});
// ---- Crew 72-hour window, unlimited crew, drag-and-drop rescheduling
await db.exec(await readFile(new URL('../../supabase/migrations/20261127020000_crew_window_reschedule.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261127020000_crew_window_reschedule.sql',import.meta.url),'utf8'));
const todayCT=(await db.query("select (now() AT TIME ZONE 'America/Chicago')::date::text d")).rows[0].d;
const plus=n=>{const d=new Date(todayCT+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const farJob=uuid(900);
await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents) VALUES('${farJob}','${company}','${customer}','Later Job','${plus(10)}','09:00','A','B','residential','booked',2,'hourly',11000);
INSERT INTO public.job_assignments VALUES('${company}','${farJob}','${lead}','Leader');`);
await test('Crew see an assigned job only from 3 days (72 hours) before the move date',async()=>{const mine=async()=>(await asUser(lead,'select id from public.crew_jobs($1,$2,$3)',[company,todayCT,plus(60)])).rows.map(r=>r.id);assert.ok(!(await mine()).includes(farJob));await assert.rejects(asUser(lead,'select public.crew_job_detail($1,$2)',[company,farJob]),/not assigned/);await db.query('update public.jobs set move_date=$1 where id=$2',[plus(3),farJob]);assert.ok((await mine()).includes(farJob));assert.ok((await asUser(lead,'select public.crew_job_detail($1,$2) as d',[company,farJob])).rows[0].d.id===farJob)});
await test('The window is a company setting; office always sees everything',async()=>{await db.query('update public.company_settings set crew_visibility_days=1 where company_id=$1',[company]);assert.equal((await asUser(lead,'select id from public.crew_jobs($1,$2,$3)',[company,todayCT,plus(60)])).rows.filter(r=>r.id===farJob).length,0);assert.ok((await asUser(owner,'select id from public.crew_jobs($1,$2,$3)',[company,todayCT,plus(60)])).rows.some(r=>r.id===farJob));await db.query('update public.company_settings set crew_visibility_days=3 where company_id=$1',[company])});
await test('More crew than the quoted crew size can be assigned',async()=>{const id=(await save(owner,{...payload,customer_name:'Big Crew',move_date:'2028-02-02'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await dispatch(owner,id,{move_date:'2028-02-02',truck_id:'',crew_ids:[owner,lead,crewMover],crew_size:2});assert.equal((await db.query('select count(*)::int n from public.job_assignments where job_id=$1',[id])).rows[0].n,3);assert.equal((await details(id)).crew_size,2)});
const moveJob=async(user,id,date)=>{const v=(await details(id)).row_version;return (await asUser(user,'select public.reschedule_job($1,$2,$3,$4) as r',[company,id,date,v])).rows[0].r};
await test('Drag-and-drop moves a booked job to another day and re-applies the weekend rate',async()=>{const id=(await save(owner,{...payload,customer_name:'Drag Me',move_date:'2028-01-05'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);const before=await details(id);const r=await moveJob(owner,id,'2028-01-08');assert.equal(r.changed,true);const after=await details(id);assert.equal(after.move_date.toISOString?after.move_date.toISOString().slice(0,10):String(after.move_date).slice(0,10),'2028-01-08');assert.ok(Number(after.hourly_rate_cents)>Number(before.hourly_rate_cents),'weekend rate');assert.ok(Number(after.quoted_total_cents)>Number(before.quoted_total_cents));assert.equal(Number(r.new_rate_cents),Number(after.hourly_rate_cents))});
await test('Moving onto a day where the crew is already booked is refused; stale or non-office moves too',async()=>{const a=(await save(owner,{...payload,customer_name:'Busy A',move_date:'2028-03-01'})).rows[0].id,b=(await save(owner,{...payload,customer_name:'Busy B',move_date:'2028-03-02'})).rows[0].id;for(const id of [a,b])await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await dispatch(owner,a,{move_date:'2028-03-01',truck_id:'',crew_ids:[lead],crew_size:2});await dispatch(owner,b,{move_date:'2028-03-02',truck_id:'',crew_ids:[lead],crew_size:2});await assert.rejects(moveJob(owner,b,'2028-03-01'),/Scheduling conflict/);const v=(await details(b)).row_version;await assert.rejects(asUser(owner,'select public.reschedule_job($1,$2,$3,$4)',[company,b,'2028-03-05',v-1]),/changed in another window/);await assert.rejects(moveJob(lead,b,'2028-03-05'),/Office access/);assert.equal(String((await details(b)).move_date.toISOString?(await details(b)).move_date.toISOString().slice(0,10):(await details(b)).move_date).slice(0,10),'2028-03-02')});
// ---- Customer email log
await db.exec(await readFile(new URL('../../supabase/migrations/20261127030000_customer_emails.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261127030000_customer_emails.sql',import.meta.url),'utf8'));
await test('The customer email log is office-only and cannot be written or edited from the app',async()=>{await db.query("insert into public.customer_emails(company_id,job_id,to_email,kind,subject,status) values($1,$2,'c@x.test','confirmation','Updated move details','sent')",[company,j1]);assert.equal((await asUser(owner,'select * from public.customer_emails where job_id=$1',[j1])).rows.length,1);assert.equal((await asUser(lead,'select * from public.customer_emails')).rows.length,0);await assert.rejects(asUser(owner,"insert into public.customer_emails(company_id,job_id,to_email,kind,subject,status) values($1,$2,'x@x.test','confirmation','fake','sent')",[company,j1]));await assert.rejects(asUser(owner,"update public.customer_emails set status='failed'"))});
// ---- Written Proposal: editable terms, customer agreement page
await db.exec(await readFile(new URL('../../supabase/migrations/20261128000000_written_proposal.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261128000000_written_proposal.sql',import.meta.url),'utf8'));
const asAnon=async(sql,params=[])=>{await db.exec('BEGIN');try{await db.exec('SET LOCAL ROLE anon');const r=await db.query(sql,params);await db.exec('COMMIT');return r}catch(e){await db.exec('ROLLBACK');throw e}};
const tok1='A'.repeat(43),tok2='B'.repeat(43);
const propJob=(await save(owner,{...payload,customer_name:'Iris Proposal',move_date:'2028-04-04'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,propJob]);
const addProposal=async(tok,at)=>db.query("insert into public.job_proposals(company_id,job_id,token_hash,content,to_email,sent_at) values($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),$4,'iris@example.test',$5)",[company,propJob,tok,JSON.stringify({kind:'proposal',paragraphs:['Hello'],terms:['A']}),at]);
await test('Default terms are the owner\'s Written Proposal terms; only office can change them',async()=>{const t=(await db.query('select proposal_terms from public.company_settings where company_id=$1',[company])).rows[0].proposal_terms;assert.match(t,/JEWELRY, WATCHES, GUNS, PERFUMES/);assert.match(t,/PROJECTORS/);assert.match(t,/RIGHTS & RESPONSIBILITIES PAMPHLET/);await assert.rejects(asUser(lead,'select public.save_proposal_terms($1,$2)',[company,'x']),/Office access/);await assert.rejects(asUser(owner,'select public.save_proposal_terms($1,$2)',[company,'  ']),/cannot be empty/);await asUser(owner,'select public.save_proposal_terms($1,$2)',[company,t+'\r\nNew line']);assert.match((await db.query('select proposal_terms from public.company_settings where company_id=$1',[company])).rows[0].proposal_terms,/\nNew line$/);await asUser(owner,'select public.save_proposal_terms($1,$2)',[company,t])});
await test('The customer can open their proposal with the link code, without logging in; bad codes fail',async()=>{await addProposal(tok1,'2028-01-01T10:00:00Z');const r=(await asAnon('select public.get_proposal($1) as p',[tok1])).rows[0].p;assert.equal(r.content.paragraphs[0],'Hello');assert.equal(r.newest,true);assert.equal(r.agreed_at,null);assert.equal(r.job_status,'booked');await assert.rejects(asAnon('select public.get_proposal($1)',['C'.repeat(43)]),/not valid/);await assert.rejects(asAnon('select public.get_proposal($1)',['short']),/not valid/);await assert.rejects(asAnon('select * from public.job_proposals'))});
await test('Only the newest proposal can be agreed to; agreeing records name, time and is final',async()=>{await addProposal(tok2,'2028-01-02T10:00:00Z');assert.equal((await asAnon('select public.get_proposal($1) as p',[tok1])).rows[0].p.newest,false);await assert.rejects(asAnon('select public.agree_to_proposal($1,$2,$3)',[tok1,'Iris Faulk','test']),/replaced by a newer one/);await assert.rejects(asAnon('select public.agree_to_proposal($1,$2,$3)',[tok2,' x ','test']),/full name/);const a=(await asAnon('select public.agree_to_proposal($1,$2,$3) as a',[tok2,'  Iris   Faulk ','Mozilla test'])).rows[0].a;assert.equal(a.agreed_name,'Iris Faulk');const again=(await asAnon('select public.agree_to_proposal($1,$2,$3) as a',[tok2,'Someone Else','x'])).rows[0].a;assert.equal(again.agreed_name,'Iris Faulk');const row=(await asUser(owner,'select agreed_name,agreed_user_agent from public.job_proposals where job_id=$1 and agreed_at is not null',[propJob])).rows;assert.deepEqual(row,[{agreed_name:'Iris Faulk',agreed_user_agent:'Mozilla test'}]);assert.equal((await asUser(lead,'select id,agreed_name from public.job_proposals')).rows.length,0);await assert.rejects(asUser(owner,'select token_hash from public.job_proposals'),/permission denied/)});
await test('A cancelled move cannot be agreed to online',async()=>{const t3='D'.repeat(43);await addProposal(t3,'2028-01-03T10:00:00Z');await db.query("update public.jobs set status='cancelled' where id=$1",[propJob]);await assert.rejects(asAnon('select public.agree_to_proposal($1,$2,$3)',[t3,'Iris Faulk','x']),/no longer be confirmed/)});
// ---- Cancelled jobs list
await db.exec(await readFile(new URL('../../supabase/migrations/20261128010000_cancelled_jobs.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261128010000_cancelled_jobs.sql',import.meta.url),'utf8'));
const cancelNow=async id=>{const v=(await details(id)).row_version;await asUser(owner,'select public.cancel_dispatch_job($1,$2,$3)',[company,id,v])};
const findCancelled=async(q,user=owner)=>(await asUser(user,'select * from public.search_cancelled_jobs($1,$2,50)',[company,q])).rows;
await test('Jobs cancelled before this change get a cancellation time from the history',async()=>{assert.equal((await db.query("select count(*)::int n from public.jobs where status='cancelled' and cancelled_at is null")).rows[0].n,0)});
await test('Cancelling records when and who; the list shows the most recently cancelled first',async()=>{const a=(await save(owner,{...payload,customer_name:'Cora Cancelled',first_name:'Cora',last_name:'Cancelled',email:'cora@cancel.test',phone:'(469) 555-0101',move_date:'2028-05-01',stops:[{kind:'pickup',address:'77 Willow Creek Ln, Frisco, TX'},{kind:'dropoff',address:'12 Oak St, Plano, TX'}]})).rows[0].id;const b=(await save(owner,{...payload,customer_name:'Ben Backout',first_name:'Ben',last_name:'Backout',email:'ben@cancel.test',phone:'(214) 555-0199',move_date:'2028-05-02'})).rows[0].id;for(const id of [a,b])await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await cancelNow(a);await db.query("update public.jobs set cancelled_at=cancelled_at-interval '1 hour' where id=$1",[a]);await cancelNow(b);
 const all=await findCancelled('');const ia=all.findIndex(r=>r.id===a),ib=all.findIndex(r=>r.id===b);assert.ok(ib>=0&&ia>ib,'newest cancellation first');assert.equal(all[ib].cancelled_by_name,(await db.query('select display_name from public.company_members where company_id=$1 and user_id=$2',[company,owner])).rows[0].display_name);
 for(const q of ['cora','CORA@cancel','469-555-0101','4695550101','willow creek','Frisco'])assert.deepEqual((await findCancelled(q)).map(r=>r.id),[a],q);
 assert.deepEqual((await findCancelled('214 555 0199')).map(r=>r.id),[b]);assert.equal((await findCancelled('nobody-matches')).length,0);
 await assert.rejects(findCancelled('',lead),/Office access/)});
const restore=async(id,date=null,user=owner)=>{const v=(await details(id)).row_version;return (await asUser(user,'select public.restore_cancelled_job($1,$2,$3,$4) as r',[company,id,v,date])).rows[0].r};
await test('A cancelled job can be restored on its own date; it leaves the cancelled list',async()=>{const id=(await save(owner,{...payload,customer_name:'Rita Restore',move_date:'2028-06-06'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await cancelNow(id);await assert.rejects(restore(id,null,lead),/Office access/);const r=await restore(id);assert.equal(r.moved,false);const j=await details(id);assert.equal(j.status,'booked');assert.equal(j.cancelled_at,null);assert.ok(!(await findCancelled('Rita')).length);await assert.rejects(restore(id),/not cancelled/)});
await test('A restored job can go to a new date (weekend rate re-applied); past dates and crew clashes are refused',async()=>{const id=(await save(owner,{...payload,customer_name:'Paul Past',move_date:'2028-06-07'})).rows[0].id;await asUser(owner,'select public.book_estimate($1,$2)',[company,id]);await cancelNow(id);await db.query("update public.jobs set move_date='2020-01-06' where id=$1",[id]);await assert.rejects(restore(id),/has passed/);const before=Number((await details(id)).hourly_rate_cents);const r=await restore(id,'2028-06-10');assert.equal(r.moved,true);const j=await details(id);assert.equal(j.status,'booked');assert.ok(Number(j.hourly_rate_cents)>=before);
 const x=(await save(owner,{...payload,customer_name:'Clash A',move_date:'2028-07-03'})).rows[0].id,y=(await save(owner,{...payload,customer_name:'Clash B',move_date:'2028-07-03'})).rows[0].id;for(const k of [x,y])await asUser(owner,'select public.book_estimate($1,$2)',[company,k]);await dispatch(owner,x,{move_date:'2028-07-03',truck_id:'',crew_ids:[lead],crew_size:2});await dispatch(owner,y,{move_date:'2028-07-04',truck_id:'',crew_ids:[lead],crew_size:2});await cancelNow(y);await assert.rejects(restore(y,'2028-07-03'),/Scheduling conflict/);assert.equal((await details(y)).status,'cancelled');await restore(y);assert.equal((await details(y)).status,'booked')});
await db.exec(await readFile(new URL('../../supabase/migrations/20261128020000_review_emails.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261128020000_review_emails.sql',import.meta.url),'utf8'));
await test('Review emails can be logged',async()=>{await db.query("insert into public.customer_emails(company_id,job_id,to_email,kind,subject,status) values($1,$2,'c@x.test','review','Thank you','sent')",[company,j1]);await assert.rejects(db.query("insert into public.customer_emails(company_id,job_id,to_email,kind,subject,status) values($1,$2,'c@x.test','spam','x','sent')",[company,j1]))});// ---- Automatic thank-you emails and customer complaints
await db.exec(await readFile(new URL('../../supabase/migrations/20261128030000_reviews_complaints.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261128030000_reviews_complaints.sql',import.meta.url),'utf8'));
const asService=async(sql,params=[])=>{await db.exec('BEGIN');try{await db.exec('SET LOCAL ROLE service_role');const r=await db.query(sql,params);await db.exec('COMMIT');return r}catch(e){await db.exec('ROLLBACK');throw e}};
await db.exec('GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;');
const doneJob=(await save(owner,{...payload,customer_name:'Dana Done',first_name:'Dana',last_name:'Done',email:'dana@done.test',move_date:'2028-08-01'})).rows[0].id;
await db.query("update public.jobs set status='completed',actual_end_at=now()-interval '30 hours' where id=$1",[doneJob]);
const dueIds=async()=>(await asService('select job_id from public.due_review_jobs(100)')).rows.map(r=>r.job_id);
await test('Automatic thank-you emails are off until the office turns them on',async()=>{assert.ok(!(await dueIds()).includes(doneJob))});
await test('When on: due 24 hours after the move finished, during the daytime, once, never for old jobs or opted-out customers',async()=>{
 await db.query('update public.company_settings set auto_review_emails=true where company_id=$1',[company]);
 const hour=Number((await db.query("select extract(hour from now() at time zone 'America/Chicago')::int h")).rows[0].h);const daytime=hour>=9&&hour<=18;
 assert.equal((await dueIds()).includes(doneJob),daytime,'daytime only');
 if(daytime){await db.query("update public.jobs set actual_end_at=now()-interval '20 hours' where id=$1",[doneJob]);assert.ok(!(await dueIds()).includes(doneJob),'not before 24 hours');
  await db.query("update public.jobs set actual_end_at=now()-interval '8 days' where id=$1",[doneJob]);assert.ok(!(await dueIds()).includes(doneJob),'not for old moves');
  await db.query("update public.jobs set actual_end_at=now()-interval '30 hours' where id=$1",[doneJob]);
  await db.query("update public.customers set email_opt_out=true where id=(select customer_id from public.jobs where id=$1)",[doneJob]);assert.ok(!(await dueIds()).includes(doneJob),'opted out');
  await db.query("update public.customers set email_opt_out=false where id=(select customer_id from public.jobs where id=$1)",[doneJob]);assert.ok((await dueIds()).includes(doneJob));
  await db.query("insert into public.customer_emails(company_id,job_id,to_email,kind,subject,status) values($1,$2,'dana@done.test','review','Thank you','sent')",[company,doneJob]);assert.ok(!(await dueIds()).includes(doneJob),'only once')}
 await assert.rejects(asUser(owner,'select * from public.due_review_jobs(10)'));await assert.rejects(asUser(owner,"select public.configure_review_schedule($1,true,'https://x.supabase.co/functions/v1/movers-customer-email','https://app.themoverz.com/')",[company]));
 assert.equal((await asService("select public.configure_review_schedule($1,false,'','') r",[company])).rows[0].r,'saved (no scheduler here)');assert.equal((await asService("select public.cron_secret_ok('anything') ok")).rows[0].ok,false)});
await test('The problem page greets the customer by first name with only the link code; complaints are office-only and can be resolved',async()=>{
 const tok='P'.repeat(43);await db.query("insert into public.customer_feedback_links(token_hash,company_id,job_id) values(encode(sha256(convert_to($1,'UTF8')),'hex'),$2,$3)",[tok,company,doneJob]);
 const c=(await asAnon('select public.get_feedback_context($1) c',[tok])).rows[0].c;assert.equal(c.first_name,'Dana');assert.equal(c.sent_count,0);await assert.rejects(asAnon('select public.get_feedback_context($1)',['Q'.repeat(43)]),/not valid/);await assert.rejects(asAnon('select * from public.customer_feedback_links'));
 const id=(await db.query("insert into public.job_complaints(company_id,job_id,customer_name,message) values($1,$2,'Dana Done','Scratched table') returning id",[company,doneJob])).rows[0].id;
 assert.equal((await asUser(owner,'select message from public.job_complaints where id=$1',[id])).rows[0].message,'Scratched table');assert.equal((await asUser(lead,'select * from public.job_complaints')).rows.length,0);await assert.rejects(asAnon('select * from public.job_complaints'));
 await assert.rejects(asUser(lead,'select public.resolve_complaint($1,$2,$3)',[company,id,'x']),/Office access/);
 await asUser(owner,'select public.resolve_complaint($1,$2,$3)',[company,id,'Paid for the repair']);let k=(await db.query('select * from public.job_complaints where id=$1',[id])).rows[0];assert.deepEqual([k.status,k.resolution_note,k.resolved_by],['resolved','Paid for the repair',owner]);
 await asUser(owner,'select public.resolve_complaint($1,$2,null,true)',[company,id]);k=(await db.query('select * from public.job_complaints where id=$1',[id])).rows[0];assert.equal(k.status,'open');assert.equal(k.resolved_at,null)});// ---- Phase 2B/2C: signed work order on the crew leader's phone
await db.exec(await readFile(new URL('../../supabase/migrations/20261129000000_work_order.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261129000000_work_order.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261129010000_combined_liability_page.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261129010000_combined_liability_page.sql',import.meta.url),'utf8'));
const wJob=uuid(950),PNG='data:image/png;base64,'+'A'.repeat(200),TXT='THIS PROPOSAL IS FOR THE LISTED ITEMS AND SERVICES ONLY.';
await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents,deposit_paid_cents)
 VALUES('${wJob}','${company}','${customer}','Work Order','${todayCT}','08:00','1 A St','2 B St','residential','booked',2,'hourly',12000,10000,5000,5000);
INSERT INTO public.job_assignments VALUES('${company}','${wJob}','${lead}','Leader'),('${company}','${wJob}','${crewMover}','Mo Mover');`);
const sign=(user,page,mark,details={},job=wJob)=>asUser(user,'select public.sign_work_order($1,$2,$3,$4,$5,$6,$7,$8::jsonb) as id',[company,job,page,mark,page==='movers'?'Leader':'Customer A',PNG,TXT,JSON.stringify(details)]);
const bill=async()=>(await asUser(lead,'select public.crew_job_detail($1,$2) as d',[company,wJob])).rows[0].d.bill;
const ago=m=>new Date(Date.now()-m*60000).toISOString();
await test('No signed contract, no job: the crew leader cannot start until pages 1-4 and The Movers are signed',async()=>{
 await assert.rejects(asUser(lead,'select public.start_job($1,$2)',[company,wJob]),/Still needed: Proposal, Carrier's Liability & Terms, Order for Service, The Movers signature/);
 await assert.rejects(sign(crewMover,'proposal','signature'),/crew leader or the office/);
 await assert.rejects(sign(lead,'liability','signature',{proposal_type:'binding'}),/initials/);
 await assert.rejects(sign(lead,'liability','initials'),/type of proposal/);
 await assert.rejects(sign(lead,'delivery','signature'),/after the job is finished/);
 await assert.rejects(asUser(lead,'select public.sign_work_order($1,$2,$3,$4,$5,$6,$7)',[company,wJob,'proposal','signature','Customer A','',TXT]),/sign in the box/);
 await sign(lead,'proposal','signature');await sign(lead,'liability','initials',{proposal_type:'not_to_exceed'});
 // One set of initials covers Carrier's Liability and the Terms & Conditions receipt: no separate 'limitation' page.
 await assert.rejects(asUser(lead,'select public.start_job($1,$2)',[company,wJob]),/Still needed: Order for Service, The Movers signature/);
 await sign(lead,'order','signature');await sign(lead,'movers','signature');await asUser(lead,'select public.start_job($1,$2)',[company,wJob]);
 const j=await details(wJob);assert.equal(j.status,'in_progress');assert.equal(j.proposal_type,'not_to_exceed');
 assert.equal((await asUser(lead,'select page_text from public.job_signatures where job_id=$1 and page=$2',[wJob,'proposal'])).rows[0].page_text,TXT,'the exact text signed is kept');
 assert.equal((await asUser(crewMover,'select * from public.job_signatures where job_id=$1',[wJob])).rows.length,0,'movers cannot see signatures')});
await test('The bill follows the actual time: breaks, 2-hour minimum and 15-minute increments; pause and resume',async()=>{
 let b=(await asUser(lead,'select public.set_job_times($1,$2,$3,null,10) as b',[company,wJob,ago(187)])).rows[0].b;
 assert.equal(b.worked_minutes,177);assert.equal(b.billed_minutes,180);assert.equal(Number(b.labor_cents),36000);assert.equal(Number(b.subtotal_cents),46000);assert.equal(Number(b.owed_cents),41000,'deposit paid comes off');
 b=(await asUser(lead,'select public.set_job_times($1,$2,$3,null,0) as b',[company,wJob,ago(30)])).rows[0].b;assert.equal(b.billed_minutes,120,'minimum');
 await asUser(lead,'select public.pause_job($1,$2)',[company,wJob]);await assert.rejects(asUser(lead,'select public.pause_job($1,$2)',[company,wJob]),/already paused/);
 assert.ok((await details(wJob)).paused_at);await asUser(lead,'select public.pause_job($1,$2,true)',[company,wJob]);assert.equal((await details(wJob)).paused_at,null);
 await assert.rejects(asUser(crewMover,'select public.pause_job($1,$2)',[company,wJob]),/crew leader or the office/);
 await assert.rejects(asUser(lead,'select public.set_job_times($1,$2,$3,null,0)',[company,wJob,new Date(Date.now()+3600e3).toISOString()]),/future/);
 await assert.rejects(asUser(lead,'select public.set_job_times($1,$2,$3,null,500)',[company,wJob,ago(60)]),/breaks are longer/)});
await test('Crew leader adds packing materials with quantities and gives a discount of up to 20% with a reason',async()=>{
 const item=(await asUser(owner,"select id,unit_price_cents from public.price_items where company_id=$1 and active order by sort_order limit 1",[company])).rows[0];
 await asUser(lead,'select public.set_job_times($1,$2,$3,null,0)',[company,wJob,ago(180)]);
 let b=(await asUser(lead,'select public.set_job_items($1,$2,$3::jsonb) as b',[company,wJob,JSON.stringify([{item_id:item.id,quantity:3}])])).rows[0].b;
 assert.equal(Number(b.add_ons_cents),3*Number(item.unit_price_cents));await assert.rejects(asUser(crewMover,'select public.set_job_items($1,$2,$3::jsonb)',[company,wJob,'[]']));
 const gross=Number(b.subtotal_cents);
 await assert.rejects(asUser(lead,'select public.set_job_discount($1,$2,$3,$4)',[company,wJob,Math.floor(gross*0.2)+100,'Regular customer']),/up to 20%/);
 await assert.rejects(asUser(lead,'select public.set_job_discount($1,$2,$3,$4)',[company,wJob,1000,'']),/reason/);
 b=(await asUser(lead,'select public.set_job_discount($1,$2,$3,$4) as b',[company,wJob,Math.floor(gross*0.2),'Regular customer'])).rows[0].b;assert.equal(Number(b.subtotal_cents),gross-Math.floor(gross*0.2));
 await asUser(lead,'select public.set_job_discount($1,$2,0,null)',[company,wJob])});
await test('Delivery receipt after Finish; payment with 3% card fee and tip locks the job and saves the totals',async()=>{
 await assert.rejects(asUser(lead,"select public.record_job_payment($1,$2,'cash',100)",[company,wJob]),/Finish the job/);
 await asUser(lead,'select public.finish_job($1,$2)',[company,wJob]);await asUser(lead,'select public.set_job_times($1,$2,$3,$4,0)',[company,wJob,ago(185),ago(5)]);
 await sign(lead,'delivery','signature',{special_notes:'Small scratch on the dresser, was there before'});assert.equal((await details(wJob)).special_notes,'Small scratch on the dresser, was there before');
 const b=await bill();const bal=Number(b.balance_cents);assert.equal(b.billed_minutes,180);
 await assert.rejects(asUser(lead,"select public.record_job_payment($1,$2,'card',$3,0,$4)",[company,wJob,bal,Math.round(bal*0.05)]),/3%/);
 await assert.rejects(asUser(lead,"select public.record_job_payment($1,$2,'cash',$3,0,100)",[company,wJob,bal]),/card payments only/);
 await assert.rejects(asUser(lead,"select public.record_job_payment($1,$2,'check',$3)",[company,wJob,bal]),/check number/);
 await assert.rejects(asUser(lead,"select public.record_job_payment($1,$2,'cash',$3)",[company,wJob,bal+1]),/more than the balance/);
 await assert.rejects(asUser(lead,'insert into public.payment_records(company_id,job_id,method,amount_cents,payment_date) values($1,$2,$3,100,current_date)',[company,wJob,'cash']),'only through record_job_payment');
 const after=(await asUser(lead,"select public.record_job_payment($1,$2,'card',$3,2000,$4) as b",[company,wJob,bal,Math.round(bal*0.03)])).rows[0].b;
 assert.equal(Number(after.balance_cents),0);assert.equal(Number(after.card_fee_cents),Math.round(bal*0.03));assert.equal(Number(after.tip_cents),2000);
 const j=await details(wJob);assert.ok(j.locked_at);assert.equal(j.billed_minutes,180);assert.equal(Number(j.final_total_cents),Number(after.subtotal_cents));
 await assert.rejects(asUser(lead,'select public.set_job_items($1,$2,$3::jsonb)',[company,wJob,'[]']),/locked/);await assert.rejects(asUser(lead,'select public.set_job_times($1,$2,$3,$4,0)',[company,wJob,ago(100),ago(5)]),/locked/);
 await asUser(owner,'select public.set_job_times($1,$2,$3,$4,0)',[company,wJob,ago(185),ago(5)]);
 const d=(await asUser(lead,'select public.crew_job_detail($1,$2) as d',[company,wJob])).rows[0].d;assert.equal(d.locked,true);assert.equal(d.payments.length,1);assert.equal(d.signatures.length,5,'proposal, liability & terms, order, movers, delivery');
 for(const k of ['crew','quoted_total_cents','estimated_minutes'])assert.ok(!JSON.stringify(d).includes('"'+k+'"'),k+' removed');
 const m=(await asUser(crewMover,'select public.crew_job_detail($1,$2) as d',[company,wJob])).rows[0].d;for(const k of ['bill','signatures','payments','pricing'])assert.equal(m[k],undefined,k)});
await test('The signed work order PDF is filed on the job by the leader or office only',async()=>{
 const ok=`${company}/${wJob}/${lead}/work-order.pdf`;await asUser(lead,"select public.add_job_document($1,$2,'work_order',$3)",[company,wJob,ok]);
 await assert.rejects(asUser(lead,"select public.add_job_document($1,$2,'work_order',$3)",[company,wJob,`${company}/${wJob}/${owner}/x.pdf`]),/Invalid file location/);
 await assert.rejects(asUser(crewMover,"select public.add_job_document($1,$2,'work_order',$3)",[company,wJob,`${company}/${wJob}/${crewMover}/x.pdf`]),/crew leader or the office/);
 assert.equal((await asUser(owner,'select object_path from public.job_documents where job_id=$1',[wJob])).rows[0].object_path,ok);assert.equal((await asUser(crewMover,'select * from public.job_documents')).rows.length,0)});await test('Only the office records the deposit already paid',async()=>{await assert.rejects(asUser(lead,'select public.set_deposit_paid($1,$2,$3)',[company,wJob,1000]),/Office access/);const b=(await asUser(owner,'select public.set_deposit_paid($1,$2,$3) as b',[company,wJob,5000])).rows[0].b;assert.equal(Number(b.deposit_paid_cents),5000)});
// Training portal (owner request 2026-11-29)
await db.exec(await readFile(new URL('../../supabase/migrations/20261130000000_training.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261130000000_training.sql',import.meta.url),'utf8'));
const tVideo=uuid(900),tPdf=uuid(901),tPick=uuid(902),tNew=uuid(903);
const pdfPath=`${company}/items/${tPdf}/handbook.pdf`,pickPath=`${company}/items/${tPick}/safety.mp4`;
const ins=(u,id,extra)=>asUser(u,`insert into public.training_items(id,company_id,title,kind,video_url,object_path,file_name,audience,needs_signature) values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,company,extra.title,extra.kind,extra.video_url??null,extra.object_path??null,extra.file_name??null,extra.audience??'all_crew',extra.needs_signature??false]);
const myList=async u=>(await asUser(u,'select id,completed_at from public.my_training($1)',[company])).rows;
await test('Training: only the office adds items; files go in the item folder; YouTube links only',async()=>{
 await assert.rejects(ins(lead,tVideo,{title:'Welcome',kind:'video',video_url:'https://youtu.be/abc'}));
 await ins(owner,tVideo,{title:'Welcome',kind:'video',video_url:'https://www.youtube.com/watch?v=abc'});
 await assert.rejects(ins(owner,uuid(904),{title:'Bad link',kind:'video',video_url:'https://evil.test/v'}));
 await assert.rejects(ins(owner,uuid(905),{title:'Wrong folder',kind:'document',object_path:`${company}/items/${tVideo}/x.pdf`,needs_signature:true}));
 await assert.rejects(asUser(lead,"insert into storage.objects(bucket_id,name) values('training-files',$1)",[pdfPath]),undefined,'crew cannot upload items');
 await asUser(owner,"insert into storage.objects(bucket_id,name) values('training-files',$1),('training-files',$2)",[pdfPath,pickPath]);
 await ins(owner,tPdf,{title:'Employee handbook',kind:'document',object_path:pdfPath,file_name:'handbook.pdf',audience:'crew_leaders',needs_signature:true});
 await ins(owner,tPick,{title:'Lifting safety',kind:'video',object_path:pickPath,file_name:'safety.mp4',audience:'selected'});
 await asUser(owner,'insert into public.training_item_people(company_id,item_id,user_id) values($1,$2,$3)',[company,tPick,crewMover]);
 await assert.rejects(asUser(lead,'insert into public.training_item_people(company_id,item_id,user_id) values($1,$2,$3)',[company,tPick,lead]))});
await test('Training: each person sees only their items and files; other companies see nothing',async()=>{
 assert.deepEqual((await myList(lead)).map(r=>r.id).sort(),[tVideo,tPdf].sort(),'leader: all crew + leaders');
 assert.deepEqual((await myList(crewMover)).map(r=>r.id).sort(),[tVideo,tPick].sort(),'mover: all crew + picked');
 assert.equal((await asUser(other,'select * from public.my_training($1)',[company])).rows.length,0);
 assert.equal((await asUser(other,'select * from public.training_items')).rows.length,0);
 assert.deepEqual((await asUser(crewMover,'select id from public.training_items order by id')).rows.map(r=>r.id),[tVideo,tPick].sort());
 const files=async u=>(await asUser(u,"select name from storage.objects where bucket_id='training-files' order by name")).rows.map(r=>r.name);
 assert.deepEqual(await files(lead),[pdfPath]);assert.deepEqual(await files(crewMover),[pickPath]);assert.equal((await files(other)).length,0)});
await test('Training: a PDF needs name, signature and the signed copy; videos are just marked watched',async()=>{
 const PNG='data:image/png;base64,'+'A'.repeat(200),mine=`${company}/signed/${lead}/handbook-signed.pdf`;
 await assert.rejects(asUser(crewMover,'select public.complete_training($1,$2)',[company,tPdf]),/not assigned/);
 await assert.rejects(asUser(lead,'select public.complete_training($1,$2)',[company,tPdf]),/full name/);
 await assert.rejects(asUser(lead,'select public.complete_training($1,$2,$3,$4,$5)',[company,tPdf,'Lee Leader',PNG,mine]),/signed copy was not saved/);
 await assert.rejects(asUser(lead,"insert into storage.objects(bucket_id,name) values('training-files',$1)",[`${company}/signed/${crewMover}/x.pdf`]),undefined,'not into someone else\'s folder');
 await asUser(lead,"insert into storage.objects(bucket_id,name) values('training-files',$1)",[mine]);
 await asUser(lead,'select public.complete_training($1,$2,$3,$4,$5)',[company,tPdf,'Lee Leader',PNG,mine]);
 await asUser(lead,'select public.complete_training($1,$2,$3,$4,$5)',[company,tPdf,'Lee Leader',PNG,mine]);
 await asUser(crewMover,'select public.complete_training($1,$2)',[company,tPick]);
 const c=(await asUser(owner,'select item_id,user_id,signer_name,signed_object_path,item_title from public.training_completions order by item_title')).rows;
 assert.deepEqual(c.map(r=>[r.item_title,r.user_id,r.signer_name,r.signed_object_path]),[['Employee handbook',lead,'Lee Leader',mine],['Lifting safety',crewMover,null,null]]);
 assert.equal((await asUser(crewMover,'select * from public.training_completions')).rows.length,1,'crew see only their own');
 assert.ok((await myList(lead)).find(r=>r.id===tPdf).completed_at);
 assert.deepEqual((await asUser(owner,"select name from storage.objects where name like '%/signed/%'")).rows.map(r=>r.name),[mine],'office can open signed copies')});
await test('Training: office progress list; new hires get "all crew" items automatically; archive and delete rules',async()=>{
 await assert.rejects(asUser(lead,'select * from public.training_status($1)',[company]),/Office access/);
 const s=(await asUser(owner,'select item_id,user_id,completed_at from public.training_status($1)',[company])).rows;
 const crewCount=Number((await db.query(`select count(*) n from public.company_members where company_id='${company}' and active and role in ('crew_leader','mover')`)).rows[0].n);
 assert.equal(s.filter(r=>r.item_id===tVideo).length,crewCount,'every active crew member, nobody from the office');assert.equal(s.filter(r=>r.item_id===tPdf&&r.completed_at).length,1);
 const newHire=uuid(906);await db.exec(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES('${newHire}','newhire@example.test',now()); INSERT INTO public.company_members(company_id,user_id,display_name,role) VALUES('${company}','${newHire}','New Hire','mover');`);
 assert.deepEqual((await myList(newHire)).map(r=>r.id),[tVideo]);
 assert.equal((await asUser(owner,'delete from public.training_items where id=$1 returning id',[tPdf])).rows.length,0,'completed items cannot be deleted');
 await ins(owner,tNew,{title:'Draft',kind:'video',video_url:'https://youtu.be/x'});assert.equal((await asUser(owner,'delete from public.training_items where id=$1 returning id',[tNew])).rows.length,1);
 await asUser(owner,'update public.training_items set active=false where id=$1',[tVideo]);assert.ok(!(await myList(lead)).some(r=>r.id===tVideo),'archived items disappear for crew');
 assert.ok((await asUser(owner,'select 1 from public.training_items where id=$1',[tVideo])).rows.length,'office still sees archived')});

// Wages and labor cost (owner request 2026-11-29)
await db.exec(await readFile(new URL('../../supabase/migrations/20261201000000_wages.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261201000000_wages.sql',import.meta.url),'utf8'));
const pA=uuid(960),pB=uuid(961),pC=uuid(962),pD=uuid(963);
await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,flat_rate_cents,minimum_minutes,billing_increment_minutes,actual_start_at,actual_end_at) VALUES
('${pA}','${company}','${customer}','Pay A','2026-06-01','1 A','2 B','residential','completed',3,'hourly',12000,14500,NULL,120,15,'2026-06-01T13:00Z','2026-06-01T14:40Z'),
('${pB}','${company}','${customer}','Pay B','2026-06-01','1 A','2 B','residential','completed',2,'hourly',12000,14500,NULL,120,15,'2026-06-01T18:00Z','2026-06-01T21:10Z'),
('${pC}','${company}','${customer}','Pay C','2026-06-02','1 A','2 B','residential','completed',2,'hourly',12000,14500,NULL,120,15,'2026-06-02T13:00Z','2026-06-02T15:00Z'),
('${pD}','${company}','${customer}','Pay D','2026-06-02','1 A','2 B','residential','completed',2,'flat',NULL,NULL,50000,120,15,'2026-06-02T17:00Z','2026-06-02T19:00Z');
INSERT INTO public.job_assignments VALUES('${company}','${pA}','${lead}','Leader'),('${company}','${pA}','${crewMover}','Mo Mover'),('${company}','${pA}','${owner}','Owner'),
('${company}','${pB}','${lead}','Leader'),('${company}','${pB}','${crewMover}','Mo Mover'),('${company}','${pC}','${lead}','Leader'),('${company}','${pD}','${lead}','Leader'),('${company}','${pD}','${crewMover}','Mo Mover');
INSERT INTO public.payment_records(company_id,job_id,method,amount_cents,payment_date,tip_cents,recorded_by) VALUES('${company}','${pA}','cash',38500,'2026-06-01',3000,'${lead}');`);
const setPay=(u,...a)=>asUser(owner,'select public.set_pay_structure($1,$2,$3,$4,$5,$6,$7,$8,$9)',[company,u,...a]);
const cents=r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,typeof v==='string'&&/^\d+$/.test(v)?Number(v):v]));
await test('Pay structures: office only, checked, dated; an old-style wage change keeps travel settings',async()=>{
 await assert.rejects(asUser(lead,'select public.set_pay_structure($1,$2,$3,$4,$5)',[company,lead,'2026-01-01','hourly',5000]),/Office access/);
 await assert.rejects(setPay(crewMover,'2026-01-01','percent',null,'none',60,null,2000),/percentage/);
 await assert.rejects(setPay(lead,'2026-01-01','hourly',2000,'weekly',60,null,0),/travel/);
 await setPay(lead,'2026-01-01','hourly',2000,'per_job',60,null,0);
 await setPay(lead,'2026-06-02','hourly',2000,'per_day',60,null,0);
 await setPay(crewMover,'2026-01-01','percent',null,'none',60,70,2000);
 await asUser(owner,'select public.save_staff_profile($1,$2,$3)',[company,lead,JSON.stringify({hourly_rate_cents:2200,rate_effective_date:'2026-07-01'})]);
 const r=(await db.query(`select pay_type,hourly_rate_cents,travel_basis,travel_minutes from public.staff_pay_rates where user_id='${lead}' and effective_date='2026-07-01'`)).rows[0];
 assert.deepEqual(cents(r),{pay_type:'hourly',hourly_rate_cents:2200,travel_basis:'per_day',travel_minutes:60})});
await test('Wages: billed hours + travel (per job, then per day), 70% + service charge - $20, owner $0, tips split evenly',async()=>{
 const rows=(await asUser(owner,'select move_date::text d,customer_name c,CASE WHEN role=\'owner\' THEN \'Owner\' ELSE display_name END n,billed_minutes b,travel_minutes t,pay_cents p,tip_cents tip,pay_type pt,job_revenue_cents rev from public.labor_cost($1,$2,$3)',[company,'2026-06-01','2026-06-07'])).rows.map(cents);
 const get=(c,n)=>rows.find(r=>r.c===c&&r.n===n);
 assert.deepEqual([get('Pay A','Leader').b,get('Pay A','Leader').t,get('Pay A','Leader').p],[120,60,6000],'A: 2h minimum + 1h travel at $20');
 assert.deepEqual([get('Pay B','Leader').b,get('Pay B','Leader').p],[195,8500],'B: 3h10 billed as 3h15 + 1h travel');
 assert.equal(get('Pay A','Mo Mover').p,16800+12500,'70% of $240 labor + ($145 - $20)');
 assert.equal(get('Pay B','Mo Mover').p,27300+12500);
 assert.deepEqual([get('Pay A','Owner').p,get('Pay A','Owner').pt],[0,'salaried'],'owner counts as $0');
 assert.deepEqual(['Leader','Mo Mover','Owner'].map(n=>get('Pay A',n).tip),[1000,1000,1000],'$30 tip split 3 ways');
 assert.deepEqual([get('Pay C','Leader').t,get('Pay D','Leader').t],[60,0],'per-day travel: first job of the day only');
 assert.equal(get('Pay A','Leader').rev,38500,'revenue = $240 labor + $145 service charge')});
await db.exec(await readFile(new URL('../../supabase/migrations/20261201010000_flat_job_pay.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261201010000_flat_job_pay.sql',import.meta.url),'utf8'));
await test('Flat-rate jobs: pay is pending until the office types it in per person; only the office can, only for flat jobs',async()=>{
 const line=async(c,u)=>cents((await asUser(owner,'select pay_cents p,pay_pending pend,pay_type pt,travel_minutes t,no_pay_set miss from public.labor_cost($1,$2,$3) where customer_name=$4 and user_id=$5',[company,'2026-06-01','2026-06-07',c,u])).rows[0]);
 assert.deepEqual(await line('Pay D',crewMover),{p:0,pend:true,pt:'flat',t:0,miss:false},'pending, not "no pay set"');
 assert.deepEqual(await line('Pay A',crewMover),{p:29300,pend:false,pt:'percent',t:0,miss:false},'hourly jobs unchanged');
 await db.exec(`UPDATE public.jobs SET discount_cents=5000 WHERE id='${pA}'`);
 assert.equal((await line('Pay A',crewMover)).p,29300,'owner decision: a discount does not reduce percentage pay');
 await db.exec(`UPDATE public.jobs SET discount_cents=0 WHERE id='${pA}'`);
 const pay=JSON.stringify([{user_id:crewMover,amount_cents:25000},{user_id:lead,amount_cents:3000}]);
 await assert.rejects(asUser(lead,'select public.set_flat_job_pay($1,$2,$3)',[company,pD,pay]),/Office access/);
 await assert.rejects(asUser(owner,'select public.set_flat_job_pay($1,$2,$3)',[company,pA,pay]),/flat-rate jobs only/);
 await assert.rejects(asUser(owner,'select public.set_flat_job_pay($1,$2,$3)',[company,pD,JSON.stringify([{user_id:other,amount_cents:100}])]),/not on this job/);
 await asUser(owner,'select public.set_flat_job_pay($1,$2,$3)',[company,pD,pay]);
 assert.deepEqual(await line('Pay D',crewMover),{p:25000,pend:false,pt:'flat',t:0,miss:false});
 assert.deepEqual([(await line('Pay D',lead)).p,(await line('Pay C',lead)).t],[3000,60],'typed amount; per-day travel stays on the first hourly job');
 const mine=(await asUser(crewMover,'select pay_cents from public.my_wages($1,$2,$3) where customer_name=$4',[company,'2026-06-01','2026-06-07','Pay D'])).rows.map(cents);
 assert.equal(mine[0].pay_cents,25000,'crew see the typed amount');
 assert.equal((await asUser(crewMover,'select * from public.job_crew_pay')).rows.length,0,'crew cannot read the pay table directly');
 await asUser(owner,'select public.set_flat_job_pay($1,$2,$3)',[company,pD,JSON.stringify([{user_id:lead,amount_cents:null}])]);
 assert.equal((await line('Pay D',lead)).pend,true,'clearing it makes it pending again')});
await db.exec(await readFile(new URL('../../supabase/migrations/20261201020000_percent_minus_crew.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261201020000_percent_minus_crew.sql',import.meta.url),'utf8'));
await test('Percentage contractors: 70% of labor + (service charge - $20) - the hourly crew\'s pay on the same job',async()=>{
 const line=async(c,u)=>cents((await asUser(owner,'select pay_cents p,crew_deduction_cents d,below_zero z from public.labor_cost($1,$2,$3) where customer_name=$4 and user_id=$5',[company,'2026-06-01','2026-06-07',c,u])).rows[0]);
 assert.deepEqual(await line('Pay A',crewMover),{p:16800+12500-6000,d:6000,z:false},'A: $168 + $125 - Lee\'s $60 (2h + 1h travel); owner\'s $0 deducts nothing');
 assert.deepEqual(await line('Pay B',crewMover),{p:27300+12500-8500,d:8500,z:false},'B: minus Lee\'s $85, travel included');
 assert.equal((await line('Pay A',lead)).p,6000,'hourly crew are paid as before');
 await db.exec(`UPDATE public.jobs SET discount_cents=5000 WHERE id='${pA}'`);assert.equal((await line('Pay A',crewMover)).p,23300,'discounts never reduce it');await db.exec(`UPDATE public.jobs SET discount_cents=0 WHERE id='${pA}'`);
 await db.exec(`UPDATE public.payment_records SET tip_cents=90000 WHERE job_id='${pA}'`);assert.equal((await line('Pay A',crewMover)).p,23300,'tips are never deducted');await db.exec(`UPDATE public.payment_records SET tip_cents=3000 WHERE job_id='${pA}'`);
 await db.exec(`UPDATE public.staff_pay_rates SET hourly_rate_cents=20000 WHERE user_id='${lead}' AND effective_date='2026-01-01'`);
 assert.deepEqual(await line('Pay A',crewMover),{p:0,d:60000,z:true},'never below $0, and flagged');
 await db.exec(`UPDATE public.staff_pay_rates SET hourly_rate_cents=2000 WHERE user_id='${lead}' AND effective_date='2026-01-01'`);
 const mine=cents((await asUser(crewMover,'select pay_cents,percent_pay_cents,service_pay_cents,crew_deduction_cents from public.my_wages($1,$2,$3) where customer_name=$4',[company,'2026-06-01','2026-06-07','Pay A'])).rows[0]);
 assert.deepEqual(mine,{pay_cents:23300,percent_pay_cents:16800,service_pay_cents:12500,crew_deduction_cents:6000},'the contractor sees the same numbers, worked out from the whole crew');
 assert.equal(Number((await asUser(crewMover,'select pay_cents from public.my_wages($1,$2,$3) where customer_name=$4',[company,'2026-06-01','2026-06-07','Pay D'])).rows[0].pay_cents),25000,'flat-rate jobs still typed in')});
await test('Wages: crew see only their own lines; labor cost is office only; unset pay is flagged',async()=>{
 const mine=(await asUser(crewMover,'select customer_name,pay_cents from public.my_wages($1,$2,$3)',[company,'2026-06-01','2026-06-07'])).rows;
 assert.deepEqual(mine.map(r=>r.customer_name),['Pay A','Pay B','Pay D']);
 await assert.rejects(asUser(crewMover,'select * from public.labor_cost($1,$2,$3)',[company,'2026-06-01','2026-06-07']),/Office access/);
 await assert.rejects(asUser(other,'select * from public.my_wages($1,$2,$3)',[company,'2026-06-01','2026-06-07']),/Company access/);
 await assert.rejects(asUser(crewMover,'select * from public.my_wages($1,$2,$3)',[company,'2020-01-01','2026-06-07']),/shorter date range/);
 await db.exec(`DELETE FROM public.staff_pay_rates WHERE user_id='${crewMover}'`);
 const r=(await asUser(crewMover,'select pay_cents,no_pay_set from public.my_wages($1,$2,$3)',[company,'2026-06-01','2026-06-01'])).rows.map(cents);
 assert.deepEqual(r[0],{pay_cents:0,no_pay_set:true})});

// Day-before reminder (owner request 2026-12-02)
await db.exec(await readFile(new URL('../../supabase/migrations/20261202000000_premove_reminder.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261202000000_premove_reminder.sql',import.meta.url),'utf8'));
await test('Day-before reminder: booked jobs moving tomorrow, from 10 AM company time, once, only when switched on',async()=>{
 // Company clock set to noon today, whatever time the tests run.
 const utc=new Date().getUTCHours(),n=utc-12,tz=n>=0?`Etc/GMT+${n}`:`Etc/GMT${n}`;
 await db.exec(`UPDATE public.companies SET timezone='${tz}' WHERE id='${company}'`);
 const tomorrow=(await db.query(`select ((now() at time zone '${tz}')::date+1)::text d`)).rows[0].d;
 const cust=uuid(970),rA=uuid(971),rB=uuid(972),rC=uuid(973);
 await db.exec(`INSERT INTO public.customers(id,company_id,name,email) VALUES('${cust}','${company}','Remind Me','remind@example.test');
 INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents) VALUES
 ('${rA}','${company}','${cust}','Remind Me','${tomorrow}','1 A','2 B','residential','booked',2,'hourly',12000,14500),
 ('${rB}','${company}','${cust}','Remind Me','${tomorrow}','1 A','2 B','residential','cancelled',2,'hourly',12000,14500),
 ('${rC}','${company}','${cust}','Remind Me',('${tomorrow}'::date+1),'1 A','2 B','residential','booked',2,'hourly',12000,14500);`);
 const due=async()=>(await db.query('select job_id from public.due_reminder_jobs(50)')).rows.map(r=>r.job_id).filter(id=>[rA,rB,rC].includes(id));
 assert.deepEqual(await due(),[],'switched off: nothing');
 assert.equal((await db.query('select public.configure_email_schedule($1,$2,$3,$4,$5) r',[company,'premove',true,'x','y'])).rows[0].r,'saved (no scheduler here)');
 assert.deepEqual(await due(),[rA],'booked and moving tomorrow only (not cancelled, not the day after)');
 await db.exec(`INSERT INTO public.customer_emails(company_id,job_id,customer_id,to_email,kind,reason,subject,status) VALUES('${company}','${rA}','${cust}','remind@example.test','reminder','auto_day_before','Your move is tomorrow!','sent')`);
 assert.deepEqual(await due(),[],'sent once');
 assert.equal((await db.query(`select auto_review_emails a,auto_premove_emails p from public.company_settings where company_id='${company}'`)).rows[0].p,true);
 await db.query('select public.configure_email_schedule($1,$2,$3,$4,$5)',[company,'review',true,'x','y']);
 assert.deepEqual(Object.values((await db.query(`select auto_review_emails a,auto_premove_emails p from public.company_settings where company_id='${company}'`)).rows[0]),[true,true],'each switch is separate');
 await assert.rejects(db.query('select public.configure_email_schedule($1,$2,$3,$4,$5)',[company,'other',true,'x','y']),/Unknown automatic email/);
 await assert.rejects(asUser(owner,'select * from public.due_reminder_jobs(5)'),'not callable from the app');
 await db.exec(`UPDATE public.companies SET timezone='America/Chicago' WHERE id='${company}'`)});

// Day-before TEXT (owner request 2026-12-02)
await db.exec(await readFile(new URL('../../supabase/migrations/20261203000000_premove_texts.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261203000000_premove_texts.sql',import.meta.url),'utf8'));
const tCust=uuid(980),tJob=uuid(981),tNoConsent=uuid(982),tCust2=uuid(983);
await test('Texting permission: only the office can tick it; it records who and when; it can be removed',async()=>{
 await db.exec(`INSERT INTO public.customers(id,company_id,name,email,phone) VALUES('${tCust}','${company}','Text Me','textme@example.test','+14695550123'),('${tCust2}','${company}','No Texts','notext@example.test','+14695550124')`);
 await assert.rejects(asUser(lead,'select public.set_customer_sms_consent($1,$2,true)',[company,tCust]),/Office access/);
 await asUser(owner,'select public.set_customer_sms_consent($1,$2,true)',[company,tCust]);
 const c=(await asUser(owner,'select sms_consent_source s,sms_consent_by b,sms_consent_at is not null a from public.customers where id=$1',[tCust])).rows[0];
 assert.deepEqual(c,{s:'office',b:owner,a:true});
 await asUser(owner,'select public.set_customer_sms_consent($1,$2,false)',[company,tCust]);
 assert.equal((await db.query('select sms_consent_at from public.customers where id=$1',[tCust])).rows[0].sms_consent_at,null);
 await asUser(owner,'select public.set_customer_sms_consent($1,$2,true)',[company,tCust])});
await test('Written Proposal: the optional "text me" box records permission; agreeing without it does not',async()=>{
 const pj=uuid(984),pj2=uuid(985),tk='E'.repeat(43),tk2='F'.repeat(43),cA=uuid(986);
 await db.exec(`INSERT INTO public.customers(id,company_id,name,email,phone) VALUES('${cA}','${company}','Opt In','optin@example.test','+14695550125');
 INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents) VALUES
 ('${pj}','${company}','${cA}','Opt In','2028-05-05','1 A','2 B','residential','booked',2,'hourly',12000,14500),('${pj2}','${company}','${tCust2}','No Texts','2028-05-06','1 A','2 B','residential','booked',2,'hourly',12000,14500);`);
 for(const [t,j] of [[tk,pj],[tk2,pj2]])await db.query("insert into public.job_proposals(company_id,job_id,token_hash,content,to_email) values($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),'{}','x@example.test')",[company,j,t]);
 await asAnon('select public.agree_to_proposal($1,$2,$3,$4)',[tk,'Opt In','test',true]);
 await asAnon('select public.agree_to_proposal($1,$2,$3)',[tk2,'No Texts','test']);
 const r=(await db.query(`select id,sms_consent_source s from public.customers where id in ('${cA}','${tCust2}') order by name`)).rows;
 assert.deepEqual(r.map(x=>x.s),[null,'proposal'],'No Texts: none; Opt In: from the proposal page');
 assert.equal((await asUser(owner,'select agreed_sms from public.job_proposals where job_id=$1',[pj])).rows[0].agreed_sms,true)});
await test('Day-before texts: switched on, booked tomorrow, phone + permission, not STOPped, once (failed ones retry)',async()=>{
 const utc=new Date().getUTCHours(),n=utc-12,tz=n>=0?`Etc/GMT+${n}`:`Etc/GMT${n}`;
 await db.exec(`UPDATE public.companies SET timezone='${tz}' WHERE id='${company}'`);
 const tomorrow=(await db.query(`select ((now() at time zone '${tz}')::date+1)::text d`)).rows[0].d;
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents) VALUES
 ('${tJob}','${company}','${tCust}','Text Me','${tomorrow}','1 A','2 B','residential','booked',2,'hourly',12000,14500),
 ('${tNoConsent}','${company}','${tCust2}','No Texts','${tomorrow}','1 A','2 B','residential','booked',2,'hourly',12000,14500);`);
 const due=async()=>(await db.query('select job_id from public.due_reminder_texts(50)')).rows.map(r=>r.job_id).filter(id=>[tJob,tNoConsent].includes(id));
 assert.deepEqual(await due(),[],'switch off');
 await db.query('select public.configure_email_schedule($1,$2,$3,$4,$5)',[company,'premove_text',true,'x','y']);
 assert.deepEqual(await due(),[tJob],'only the customer who agreed to texts');
 const log=st=>db.exec(`INSERT INTO public.customer_texts(company_id,job_id,customer_id,to_phone,kind,reason,body,status) VALUES('${company}','${tJob}','${tCust}','+14695550123','reminder','auto_day_before','x','${st}')`);
 await log('failed');assert.deepEqual(await due(),[tJob],'a failed text is retried');
 await log('sent');assert.deepEqual(await due(),[],'sent once');
 await db.exec(`DELETE FROM public.customer_texts WHERE job_id='${tJob}'`);
 await db.exec(`INSERT INTO public.sms_suppressions(company_id,phone,blocked) VALUES('${company}','+14695550123',true)`);
 assert.deepEqual(await due(),[],'never to someone who replied STOP');
 await db.exec(`DELETE FROM public.sms_suppressions WHERE phone='+14695550123'`);
 await assert.rejects(asUser(owner,'select * from public.due_reminder_texts(5)'),'server only');
 await db.exec(`UPDATE public.companies SET timezone='America/Chicago' WHERE id='${company}'`)});
await test('Customer STOP replies are recorded; unknown numbers are ignored; delivery updates never go backwards; office-only log',async()=>{
 const id=(await db.query(`INSERT INTO public.customer_texts(company_id,job_id,customer_id,to_phone,kind,reason,body,status) VALUES('${company}','${tJob}','${tCust}','+14695550123','reminder','manual','x','reserved') RETURNING id`)).rows[0].id;
 const sid='SM'+'a'.repeat(32);
 await db.query('select public.finish_customer_text($1,$2,$3)',[id,sid,'delivered']);
 await db.query('select public.finish_customer_text($1,$2,$3)',[id,sid,'sent']);
 assert.equal((await db.query('select status from public.customer_texts where id=$1',[id])).rows[0].status,'delivered');
 await db.query('select public.record_sms_test_reply($1,$2,$3,$4,$5)',[company,'SM'+'b'.repeat(32),'+14695550123','STOP','STOP']);
 assert.equal((await db.query(`select blocked from public.sms_suppressions where phone='+14695550123'`)).rows[0].blocked,true);
 await db.query('select public.record_sms_test_reply($1,$2,$3,$4,$5)',[company,'SM'+'c'.repeat(32),'+14695559999','STOP','STOP']);
 assert.equal((await db.query(`select count(*)::int n from public.sms_suppressions where phone='+14695559999'`)).rows[0].n,0,'numbers we never texted are ignored');
 assert.equal((await asUser(lead,'select * from public.customer_texts')).rows.length,0);assert.ok((await asUser(owner,'select * from public.customer_texts')).rows.length>0);
 await db.exec(`DELETE FROM public.sms_suppressions WHERE phone='+14695550123'`)});

// Job search (owner request 2026-12-03)
await db.exec(await readFile(new URL('../../supabase/migrations/20261204000000_job_search.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261204000000_job_search.sql',import.meta.url),'utf8'));
await test('Job search: any job past or future by name, phone (any format), email, address or invoice #; filters; newest first; office only',async()=>{
 const find=async(q,extra=[])=>(await asUser(owner,'select id,customer_name,status,move_date::text d,total_matches from public.search_jobs($1,$2,$3,$4,$5,$6,$7)',[company,q,...(extra.length?extra:[null,null,'all',50,0])])).rows;
 await assert.rejects(asUser(lead,'select * from public.search_jobs($1,$2)',[company,'']),/Office access/);
 assert.ok((await find('text me')).some(r=>r.id===tJob),'name, any case');
 for(const p of ['(469) 555-0123','469-555-0123','4695550123','+1 469 555 0123','0123'])assert.ok((await find(p)).some(r=>r.id===tJob),'phone '+p);
 assert.ok((await find('TEXTME@example')).some(r=>r.id===tJob),'email');
 assert.ok((await find('public storage #210')).length>0,'any address on the job (stops)');
 const inv=tJob.replace(/-/g,'').slice(0,8).toUpperCase();assert.ok((await find('#'+inv.toLowerCase())).some(r=>r.id===tJob),'invoice number');
 const all=await find('');assert.ok(all.every(r=>r.status!=='estimate'),'no estimates');
 assert.deepEqual(all.map(r=>r.d),[...all.map(r=>r.d)].sort().reverse(),'newest move date first');
 assert.ok((await find('',[null,null,'cancelled',50,0])).every(r=>r.status==='cancelled'));
 const ranged=await find('',['2026-06-01','2026-06-02','all',50,0]);assert.ok(ranged.length&&ranged.every(r=>r.d>='2026-06-01'&&r.d<='2026-06-02'),'date range');
 const page1=await find('',[null,null,'all',2,0]),page2=await find('',[null,null,'all',2,2]);assert.equal(page1.length,2);assert.notEqual(page1[0].id,page2[0].id);assert.equal(Number(page1[0].total_matches),all.length,'total for "show more"');
 await assert.rejects(asUser(owner,'select * from public.search_jobs($1,$2,$3,$4)',[company,'','2026-06-02','2026-06-01']),/before the "from" date/);
 assert.equal((await asUser(other,'select * from public.search_jobs($1,$2)',[company2,'text me'])).rows.length,0,'other company sees none of ours')});

// Referral partners (owner request 2026-12-05)
await db.exec(await readFile(new URL('../../supabase/migrations/20261205000000_referral_partners.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261205000000_referral_partners.sql',import.meta.url),'utf8'));
const realtor=uuid(990),aptMgr=uuid(991),outsiderP=uuid(992);
await db.exec(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES('${realtor}','rita@realty.test',now()),('${aptMgr}','amy@apts.test',now()),('${outsiderP}','sam@nobody.test',now())`);
let pRita,pAmy;
await test('Partners: only the office adds them; commission is flat or %; emails are unique',async()=>{
 await assert.rejects(asUser(lead,'select public.save_partner($1,$2)',[company,JSON.stringify({name:'X',email:'x@x.test'})]),/Office access/);
 pRita=(await asUser(owner,'select public.save_partner($1,$2) id',[company,JSON.stringify({name:'Rita Realtor',company_name:'Rita Realty',email:'Rita@Realty.test',kind:'realtor',commission_type:'flat',commission_flat_cents:5000})])).rows[0].id;
 pAmy=(await asUser(owner,'select public.save_partner($1,$2) id',[company,JSON.stringify({name:'Amy Manager',company_name:'Oak Apartments',email:'amy@apts.test',kind:'apartment_manager',commission_type:'percent',commission_percent:10})])).rows[0].id;
 await assert.rejects(asUser(owner,'select public.save_partner($1,$2)',[company,JSON.stringify({name:'Dup',email:'rita@realty.test'})]),/already exists/);
 await assert.rejects(asUser(owner,'select public.save_partner($1,$2)',[company,JSON.stringify({name:'Bad',email:'b@b.test',commission_type:'percent',commission_percent:150})]),/percentage/)});
await test('Partner logins: linked only to the matching email, never a staff login',async()=>{
 await assert.rejects(asUser(owner,'select public.link_partner_login($1,$2,$3)',[company,pRita,outsiderP]),/does not match/);
 await assert.rejects(asUser(lead,'select public.link_partner_login($1,$2,$3)',[company,pRita,realtor]),/Office access/);
 await asUser(owner,'select public.link_partner_login($1,$2,$3)',[company,pRita,realtor]);await asUser(owner,'select public.link_partner_login($1,$2,$3)',[company,pAmy,aptMgr]);
 const pMover=(await asUser(owner,'select public.save_partner($1,$2) id',[company,JSON.stringify({name:'Mover too',email:'mover@example.test'})])).rows[0].id;
 await assert.rejects(asUser(owner,'select public.link_partner_login($1,$2,$3)',[company,pMover,mover]),/staff login/)});
await test('Partner portal: a partner sees only their own portal; others get nothing; partners see no company data',async()=>{
 const portal=async u=>(await asUser(u,'select public.partner_portal() p')).rows[0].p;
 assert.equal((await portal(realtor)).partner.name,'Rita Realtor');assert.equal(await portal(outsiderP),null);assert.equal(await portal(owner),null);
 for(const t of ['jobs','customers','referral_partners','partner_referrals','partner_payouts','company_members'])assert.equal((await asUser(realtor,`select * from public.${t}`)).rows.length,0,t);
 await assert.rejects(asUser(realtor,'select * from public.search_jobs($1,$2)',[company,'']),/Office access/)});
let rRita;
await test('Refer a client: phone or email required; terms locked in; office sees it as new',async()=>{
 await assert.rejects(asUser(realtor,'select public.submit_referral($1)',['Jo']),/phone number or email/);
 await assert.rejects(asUser(outsiderP,'select public.submit_referral($1,$2,$3)',['Jo','Buyer','469-555-0177']),/Partner access/);
 await assert.rejects(asUser(realtor,'select public.submit_referral($1,$2,$3)',['Jo','Buyer','555']),/10-digit/);
 rRita=(await asUser(realtor,'select public.submit_referral($1,$2,$3,$4,$5,$6,$7,$8) id',['Jo','Buyer','(469) 555-0177','jo@buyer.test',null,'1 Elm St, Plano','9 Oak Ave, Dallas','Moving in March'])).rows[0].id;
 const r=(await asUser(owner,'select * from public.list_partner_referrals($1)',[company])).rows.find(x=>x.id===rRita);
 assert.deepEqual([r.status,r.client_phone,r.partner_name,r.source,Number(r.commission_flat_cents)],['submitted','+14695550177','Rita Realtor','partner',5000]);
 const s=(await asUser(owner,'select * from public.partner_summary($1)',[company])).rows.find(x=>x.partner_id===pRita);assert.equal(Number(s.new_referrals),1);
 assert.equal((await asUser(realtor,'select public.partner_portal() p')).rows[0].p.referrals[0].status,'submitted')});
await test('Commission: earned only on a completed move; flat or % of the total; locked terms; override; closing pays nothing',async()=>{
 await db.exec(`UPDATE public.jobs SET final_total_cents=40000 WHERE id='${pB}'`);
 await asUser(owner,'select public.update_referral($1,$2,$3,$4)',[company,rRita,'link_job',pA]);
 await asUser(owner,'select public.save_partner($1,$2)',[company,JSON.stringify({id:pRita,name:'Rita Realtor',email:'rita@realty.test',commission_type:'flat',commission_flat_cents:9900})]);
 const ref=async id=>(await asUser(owner,'select * from public.list_partner_referrals($1)',[company])).rows.find(x=>x.id===id);
 assert.deepEqual([(await ref(rRita)).status,Number((await ref(rRita)).earned_cents)],['completed',5000],'old $50 terms kept after the partner\'s deal changed to $99');
 const rAmy=(await asUser(owner,'select public.credit_job_to_partner($1,$2,$3) id',[company,pAmy,pB])).rows[0].id;
 assert.equal(Number((await ref(rAmy)).earned_cents),4000,'10% of $400');
 await assert.rejects(asUser(owner,'select public.credit_job_to_partner($1,$2,$3)',[company,pRita,pB]),/already credited/);
 await asUser(owner,'select public.update_referral($1,$2,$3,null,null,$4)',[company,rAmy,'commission',2500]);assert.equal(Number((await ref(rAmy)).earned_cents),2500,'override');
 await asUser(owner,'select public.update_referral($1,$2,$3,null,$4)',[company,rAmy,'close','duplicate']);assert.deepEqual([(await ref(rAmy)).status,Number((await ref(rAmy)).earned_cents)],['closed',0]);
 await asUser(owner,'select public.update_referral($1,$2,$3)',[company,rAmy,'reopen']);
 const booked=(await asUser(realtor,'select public.submit_referral($1,$2,$3) id',['Kim','Lee','4695550178'])).rows[0].id;
 await asUser(owner,'select public.update_referral($1,$2,$3,$4)',[company,booked,'link_job',pC]);
 await db.exec(`UPDATE public.jobs SET status='booked' WHERE id='${pC}'`);assert.deepEqual([(await ref(booked)).status,Number((await ref(booked)).earned_cents)],['booked',0],'booked: not earned yet');
 await db.exec(`UPDATE public.jobs SET status='completed' WHERE id='${pC}'`)});
await test('Payouts: office records them; partner sees earned, paid, owed and this year; deleting a mistake works',async()=>{
 await assert.rejects(asUser(realtor,'select public.record_partner_payout($1,$2,$3,$4,$5)',[company,pRita,1000,'2026-12-05','zelle']),/Office access/);
 const pay=(await asUser(owner,'select public.record_partner_payout($1,$2,$3,$4,$5,$6) id',[company,pRita,3000,'2026-12-05','zelle','ZL123'])).rows[0].id;
 const p=(await asUser(realtor,'select public.partner_portal() p')).rows[0].p;
 assert.equal(p.totals.earned_cents,5000+9900,'Jo ($50, old terms) + Kim ($99, new terms)');assert.equal(p.totals.paid_cents,3000);assert.equal(p.payouts[0].reference,'ZL123');
 assert.ok(!JSON.stringify(p).match(/final_total|quoted|address|Elm St|40000/),'no prices or addresses for partners');
 const s=(await asUser(owner,'select * from public.partner_summary($1)',[company])).rows.find(x=>x.partner_id===pRita);assert.equal(Number(s.owed_cents),5000+9900-3000);
 await asUser(owner,'select public.delete_partner_payout($1,$2)',[company,pay]);assert.equal((await asUser(realtor,'select public.partner_portal() p')).rows[0].p.totals.paid_cents,0);
 await asUser(owner,'select public.save_partner($1,$2)',[company,JSON.stringify({id:pAmy,name:'Amy Manager',email:'amy@apts.test',active:false})]);
 assert.equal((await asUser(aptMgr,'select public.partner_portal() p')).rows[0].p,null,'deactivated partner loses access')});

// Menu badges (owner request 2026-12-05)
await db.exec(await readFile(new URL('../../supabase/migrations/20261205010000_nav_badges.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261205010000_nav_badges.sql',import.meta.url),'utf8'));
await test('Menu badges: new estimates by others and new bookings since you last looked; open referrals and complaints; office only',async()=>{
 const badges=async u=>(await asUser(u,'select public.nav_badges($1) b',[company])).rows[0].b;
 assert.equal(await badges(lead),null,'crew get no badges');assert.equal(await badges(realtor),null,'partners get no badges');
 const first=await badges(owner);assert.deepEqual([first.estimates,first.jobs],[0,0],'counters start at zero');
 await db.exec(`UPDATE public.user_seen SET seen_at=clock_timestamp() WHERE user_id='${owner}'`);
 await new Promise(r=>setTimeout(r,50)); // new jobs must be strictly later than "last looked" (clocks can tick coarsely)
 const e1=uuid(1001),e2=uuid(1002),b1=uuid(1003);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents) VALUES
  ('${e1}','${company}','${customer}','New A','2027-03-01','1 A','2 B','residential','estimate',2,'hourly',12000,14500),('${e2}','${company}','${customer}','Mine','2027-03-02','1 A','2 B','residential','estimate',2,'hourly',12000,14500),
  ('${b1}','${company}','${customer}','Booked B','2027-03-03','1 A','2 B','residential','estimate',2,'hourly',12000,14500)`);
 await db.exec(`UPDATE public.audit_log SET actor='${owner}' WHERE table_name='jobs' AND row_id='${e2}' AND action='INSERT'`);
 await db.exec(`UPDATE public.jobs SET status='booked' WHERE id='${b1}'`);
 const b=await badges(owner);assert.equal(b.estimates,1,'New A only: Mine was created by me, Booked B is booked now');assert.equal(b.jobs,1,'Booked B');
 assert.equal(b.referrals,Number((await db.query(`select count(*) n from public.partner_referrals where job_id is null and closed_reason is null`)).rows[0].n));
 await asUser(owner,'select public.mark_seen($1,$2)',[company,'jobs']);assert.equal((await badges(owner)).jobs,0,'opening Jobs clears it');assert.equal((await badges(owner)).estimates,1,'Estimates still waiting');
 await asUser(owner,'select public.mark_seen($1,$2)',[company,'estimates']);assert.equal((await badges(owner)).estimates,0);
 assert.ok((await db.query(`select booked_at from public.jobs where id='${b1}'`)).rows[0].booked_at,'booked time recorded')});

// "On the way" text (owner request 2026-12-05)
await db.exec(await readFile(new URL('../../supabase/migrations/20261206000000_on_the_way_text.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261206000000_on_the_way_text.sql',import.meta.url),'utf8'));
await test('On the way: the job’s crew leader and the office see whether the customer can be texted and the last text; others cannot',async()=>{
 const owJob=uuid(1010);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents)
  VALUES('${owJob}','${company}','${tCust}','Text Me',app_private.company_today('${company}'),'1 A','2 B','residential','booked',2,'hourly',12000,14500);
  INSERT INTO public.job_assignments VALUES('${company}','${owJob}','${lead}','Leader'),('${company}','${owJob}','${crewMover}','Mo Mover');`);
 const st=async u=>(await asUser(u,'select public.on_the_way_status($1,$2) s',[company,owJob])).rows[0].s;
 let s=await st(lead);assert.deepEqual([s.texting,s.status,s.today,s.last],['ok','booked',true,null]);
 assert.equal((await st(owner)).texting,'ok','office too');
 await assert.rejects(asUser(crewMover,'select public.on_the_way_status($1,$2)',[company,owJob]),/crew leader or the office/,'movers cannot');
 const otherJob=uuid(1011);await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents)
  VALUES('${otherJob}','${company}','${tCust}','Text Me',app_private.company_today('${company}'),'1 A','2 B','residential','booked',2,'hourly',12000,14500)`);
 await assert.rejects(asUser(lead,'select public.on_the_way_status($1,$2)',[company,otherJob]),/crew leader or the office/,'not their job');
 await assert.rejects(asUser(outsider,'select public.on_the_way_status($1,$2)',[company,owJob]),/crew leader or the office/);
 await db.exec(`INSERT INTO public.customer_texts(company_id,job_id,customer_id,to_phone,kind,reason,body,status,eta_minutes) VALUES('${company}','${owJob}','${tCust}','+14695550123','on_the_way','crew','The Movers: on the way','delivered',30)`);
 s=await st(lead);assert.deepEqual([s.last.eta_minutes,s.last.status],[30,'delivered']);
 await assert.rejects(db.exec(`INSERT INTO public.customer_texts(company_id,job_id,to_phone,kind,body) VALUES('${company}','${owJob}','+14695550123','marketing','x')`),/customer_texts_kind_check/);
 await db.exec(`INSERT INTO public.sms_suppressions(company_id,phone,blocked) VALUES('${company}','+14695550123',true) ON CONFLICT ON CONSTRAINT sms_suppressions_pkey DO UPDATE SET blocked=true`);
 assert.equal((await st(lead)).texting,'stopped','a STOP is shown');
 await db.exec(`UPDATE public.sms_suppressions SET blocked=false WHERE company_id='${company}' AND phone='+14695550123'`);
 await db.exec(`UPDATE public.customers SET sms_consent_at=NULL,sms_consent_source=NULL WHERE id='${tCust}'`);assert.equal((await st(lead)).texting,'no_consent');
 await db.exec(`UPDATE public.customers SET sms_consent_at=now(),sms_consent_source='office' WHERE id='${tCust}'`)});

// Messages: customers' replies in the app (owner request 2026-12-06)
await db.exec(await readFile(new URL('../../supabase/migrations/20261206010000_messages.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261206010000_messages.sql',import.meta.url),'utf8'));
await test('Messages: replies from customers are kept and counted unread until the office opens the conversation; office only',async()=>{
 const mCust=uuid(1020),ph='+14695550177',stranger='+14695550178';
 await db.exec(`INSERT INTO public.customers(id,company_id,name,phone) VALUES('${mCust}','${company}','Reply Person','${ph}')`);
 const before=(await asUser(owner,'select public.nav_badges($1) b',[company])).rows[0].b.messages;
 await db.query(`select public.record_sms_test_reply($1,$2,$3,$4,null)`,[company,'SM'+'a1'.repeat(16),ph,'Hi, can you come at 9 instead?']);
 await db.query(`select public.record_sms_test_reply($1,$2,$3,$4,null)`,[company,'SM'+'a1'.repeat(16),ph,'Hi, can you come at 9 instead?']);
 await db.query(`select public.record_sms_test_reply($1,$2,$3,$4,null)`,[company,'SM'+'a2'.repeat(16),stranger,'spam']);
 assert.equal(Number((await db.query(`select count(*) n from public.sms_test_messages where to_phone=$1`,[ph])).rows[0].n),1,'a customer’s number is kept once (even never texted)');
 assert.equal(Number((await db.query(`select count(*) n from public.sms_test_messages where to_phone=$1`,[stranger])).rows[0].n),0,'unknown numbers are ignored');
 assert.equal((await asUser(owner,'select public.nav_badges($1) b',[company])).rows[0].b.messages,before+1,'red badge');
 const threads=(await asUser(owner,'select public.message_threads($1) t',[company])).rows[0].t;const th=threads.find(t=>t.phone===ph);
 assert.deepEqual([th.name,th.unread,th.dir,th.last],['Reply Person',1,'in','Hi, can you come at 9 instead?']);
 await assert.rejects(asUser(lead,'select public.message_threads($1)',[company]),/Office access/);
 await assert.rejects(asUser(lead,'select public.open_message_thread($1,$2)',[company,ph]),/Office access/);
 await assert.rejects(asUser(owner,'select public.reply_target($1,$2)',[company,ph]),/permission denied/,'server only');
 await db.exec(`INSERT INTO public.customer_texts(company_id,job_id,customer_id,to_phone,kind,reason,body,status,sent_by) VALUES('${company}',NULL,'${mCust}','${ph}','office','office','Sure, 9 works!','delivered','${owner}')`);
 const t=(await asUser(owner,'select public.open_message_thread($1,$2) t',[company,ph])).rows[0].t;
 assert.deepEqual(t.messages.map(m=>[m.dir,m.body]),[['in','Hi, can you come at 9 instead?'],['out','Sure, 9 works!']],'oldest first');
 assert.ok(t.messages[1].by,'office replies show who sent them');
 assert.deepEqual([t.customer.name,t.customer.texts_ok,t.stopped,t.can_reply],['Reply Person',false,false,true],'they texted us recently, so we may reply');
 assert.equal((await asUser(owner,'select public.message_threads($1) t',[company])).rows[0].t.find(x=>x.phone===ph).unread,0,'opened = read');
 assert.equal((await asUser(owner,'select public.nav_badges($1) b',[company])).rows[0].b.messages,before);
 await db.query(`select public.record_sms_test_reply($1,$2,$3,$4,'STOP')`,[company,'SM'+'a3'.repeat(16),ph,'STOP']);
 const s=(await asUser(owner,'select public.open_message_thread($1,$2) t',[company,ph])).rows[0].t;assert.deepEqual([s.stopped,s.can_reply],[true,false],'never reply after STOP');
 await assert.rejects(asUser(owner,'select public.open_message_thread($1,$2)',[company,'555']),/Invalid phone/)});

// Square card payments (owner request 2026-12-06)
await db.exec(await readFile(new URL('../../supabase/migrations/20261207000000_square_payments.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261207000000_square_payments.sql',import.meta.url),'utf8'));
await test('Square: deposits add to deposit paid; balance payments after the move are recorded once with the card fee and lock the job',async()=>{
 const sqJob=uuid(1030);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents)
  VALUES('${sqJob}','${company}','${customer}','Square Deposit','2027-04-01','1 A','2 B','residential','booked',2,'hourly',12000,14500,5000)`);
 const info=async j=>(await db.query('select public.square_job_info($1,$2) i',[company,j])).rows[0].i;
 assert.equal((await info(sqJob)).deposit_due_cents,5000);
 await assert.rejects(asUser(owner,'select public.record_square_payment($1,$2,$3)',['ORD-X','PAY-X',100]),/permission denied/,'server only');
 await assert.rejects(asUser(owner,'select public.square_job_info($1,$2)',[company,sqJob]),/permission denied/);
 await db.exec(`INSERT INTO public.square_pay_links(company_id,job_id,kind,amount_cents,status,order_id,created_by) VALUES('${company}','${sqJob}','deposit',5000,'open','ORD-DEP','${owner}')`);
 const rec=async(o,p,a)=>(await db.query('select public.record_square_payment($1,$2,$3,$4) r',[o,p,a,'https://squareup.com/receipt/preview/x'])).rows[0].r;
 assert.equal(await rec('ORD-DEP','PAY-DEP',5000),'deposit');assert.equal(await rec('ORD-DEP','PAY-DEP',5000),'duplicate','Square resends: recorded once');
 assert.equal(Number((await db.query(`select deposit_paid_cents d from public.jobs where id=$1`,[sqJob])).rows[0].d),5000);
 assert.equal((await info(sqJob)).deposit_due_cents,0,'nothing more due');
 assert.equal(await rec('ORD-NOPE','PAY-NOPE',100),'unknown');
 await db.exec(`INSERT INTO public.square_pay_links(company_id,job_id,kind,amount_cents,status,order_id,created_by) VALUES('${company}','${sqJob}','custom',2500,'open','ORD-PRE','${owner}')`);
 assert.equal(await rec('ORD-PRE','PAY-PRE',2500),'deposit','paid before the move: counts as prepaid');
 assert.equal(Number((await db.query(`select deposit_paid_cents d from public.jobs where id=$1`,[sqJob])).rows[0].d),7500);
 await db.exec(`UPDATE public.jobs SET locked_at=NULL WHERE id='${pB}'`);
 await db.exec(`INSERT INTO public.square_pay_links(company_id,job_id,kind,amount_cents,card_fee_cents,status,order_id,created_by) VALUES('${company}','${pB}','balance',10000,300,'open','ORD-BAL','${owner}')`);
 assert.equal(await rec('ORD-BAL','PAY-BAL',10300),'payment');
 const p=(await db.query(`select method,amount_cents a,card_fee_cents f,status,reference,recorded_by from public.payment_records where reference='PAY-BAL'`)).rows[0];
 assert.deepEqual([p.method,Number(p.a),Number(p.f),p.status,p.recorded_by],['square',10000,300,'confirmed',owner]);
 assert.ok((await db.query(`select locked_at from public.jobs where id=$1`,[pB])).rows[0].locked_at,'job locked like a recorded payment');
 const l=(await db.query(`select status,paid_cents,receipt_url from public.square_pay_links where order_id='ORD-BAL'`)).rows[0];assert.deepEqual([l.status,Number(l.paid_cents)],['paid',10300]);
 assert.ok((await asUser(owner,'select count(*) n from public.square_pay_links',[])).rows[0].n>0,'office sees pay links');
 assert.equal(Number((await asUser(lead,'select count(*) n from public.square_pay_links',[])).rows[0].n),0,'crew do not');
 assert.equal((await db.query(`select public.square_proposal_job('bad') j`)).rows[0].j,null)});

// Square app charge by the crew (owner request 2026-12-06)
await db.exec(await readFile(new URL('../../supabase/migrations/20261207010000_square_pos.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261207010000_square_pos.sql',import.meta.url),'utf8'));
await test('Square app charge: crew leader starts it within the balance; Square-confirmed payments are recorded once with fee and tip and lock the job',async()=>{
 const posJob=uuid(1040);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,flat_rate_cents)
  VALUES('${posJob}','${company}','${customer}','Card Customer','2026-11-20','1 A','2 B','residential','completed',2,'flat',30000);
  INSERT INTO public.job_assignments VALUES('${company}','${posJob}','${lead}','Leader'),('${company}','${posJob}','${crewMover}','Mo Mover');`);
 const start=(u,a,f=0,t=0)=>asUser(u,'select public.start_pos_charge($1,$2,$3,$4,$5) c',[company,posJob,a,f,t]);
 await assert.rejects(start(crewMover,10000),/crew leader or the office/,'movers cannot charge');
 await assert.rejects(start(lead,30001),/more than the balance/);await assert.rejects(start(lead,10000,400),/3%/);
 const c=(await start(lead,10000,300,0)).rows[0].c;assert.match(c.token,/^[a-f0-9]{64}$/);assert.equal(c.total_cents,10300);
 await assert.rejects(asUser(lead,'select token_hash from public.square_pos_charges',[]),/permission denied/,'the code fingerprint stays hidden');
 assert.equal(Number((await asUser(lead,'select count(*) n from public.square_pos_charges where job_id=$1',[posJob])).rows[0].n),1,'leader sees their charge');
 assert.equal(Number((await asUser(crewMover,'select count(*) n from public.square_pos_charges',[])).rows[0].n),0);
 assert.equal((await db.query('select public.pos_charge_check($1,$2) r',[c.id,'0'.repeat(64)])).rows[0].r,null,'wrong code');
 assert.equal((await db.query('select public.pos_charge_check($1,$2) r',[c.id,c.token])).rows[0].r.amount_cents,10000);
 await assert.rejects(asUser(lead,'select public.pos_charge_check($1,$2)',[c.id,c.token]),/permission denied/,'server only');
 await assert.rejects(asUser(lead,'select public.record_pos_payment($1,$2,$3,$4,$5)',[c.id,'O','P',1,0]),/permission denied/);
 const rec=(id,o,p,a,t)=>db.query('select public.record_pos_payment($1,$2,$3,$4,$5) r',[id,o,p,a,t]).then(r=>r.rows[0].r);
 assert.equal(await rec(c.id,'ORD-POS','PAY-POS',10300,500),'payment');assert.equal(await rec(c.id,'ORD-POS','PAY-POS',10300,500),'duplicate','callback + notice: recorded once');
 const p=(await db.query(`select method,amount_cents a,card_fee_cents f,tip_cents t,recorded_by,notes from public.payment_records where reference='PAY-POS'`)).rows[0];
 assert.deepEqual([p.method,Number(p.a),Number(p.f),Number(p.t),p.recorded_by],['card',10000,300,500,lead],'$100 + $3 fee, $5 tip added in Square');
 assert.ok((await db.query(`select locked_at from public.jobs where id=$1`,[posJob])).rows[0].locked_at);
 const c2=(await start(lead,5000)).rows[0].c;assert.equal(await rec(c2.id,'ORD-POS','PAY-OTHER',5000,0),'duplicate','one Square order pays one charge');
 assert.equal(await rec(uuid(1041),'ORD-X','PAY-X',100,0),'unknown')});

// Truck colors + unassigned-truck alerts (owner request 2026-12-07)
await db.exec(await readFile(new URL('../../supabase/migrations/20261207020000_truck_colors.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261207020000_truck_colors.sql',import.meta.url),'utf8'));
await test('Truck colors: every truck gets a distinct color (never red); new trucks too; office can change it',async()=>{
 const colors=async()=>(await db.query(`select name,color from public.trucks where company_id=$1 order by name`,[company])).rows;
 const before=await colors();assert.ok(before.every(t=>/^#[0-9a-f]{6}$/.test(t.color)),'existing trucks colored');
 for(let i=0;i<14;i++)await asUser(owner,'insert into public.trucks(company_id,name) values($1,$2)',[company,'Color Truck '+String(i).padStart(2,'0')]);
 const all=await colors();assert.ok(all.every(t=>/^#[0-9a-f]{6}$/.test(t.color)),'all valid, even past the palette');
 const firstTwelve=all.slice(0,12).map(t=>t.color);assert.ok(new Set(all.map(t=>t.color)).size>=12,'distinct colors');
 assert.ok(!all.some(t=>['#ff0000','#dc2626','#b91c1c'].includes(t.color)),'red is kept for "no truck yet"');
 const t=all.find(x=>x.name==='Color Truck 00');await asUser(owner,`update public.trucks set color='#ABCDEF' where company_id=$1 and name=$2`,[company,'Color Truck 00']);
 assert.equal((await db.query(`select color from public.trucks where company_id=$1 and name='Color Truck 00'`,[company])).rows[0].color,'#abcdef','office picks a color');
 await assert.rejects(asUser(owner,`update public.trucks set color='red' where company_id=$1 and name=$2`,[company,'Color Truck 00']),/trucks_color_hex/);
 assert.ok(t&&firstTwelve.length)});
await test('Unassigned trucks: booked jobs needing a truck without one are counted for the office; under 24 hours counts as urgent',async()=>{
 const b=async()=>(await asUser(owner,'select public.nav_badges($1) b',[company])).rows[0].b;const base=await b();
 const soon=uuid(1050),later=uuid(1051),noTruck=uuid(1052);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,truck_needed) VALUES
  ('${soon}','${company}','${customer}','Soon','${new Date(Date.now()+6*3600e3).toISOString().slice(0,10)}',NULL,'1 A','2 B','residential','booked',2,'hourly',12000,14500,true),
  ('${later}','${company}','${customer}','Later','2030-06-01','09:00','1 A','2 B','residential','booked',2,'hourly',12000,14500,true),
  ('${noTruck}','${company}','${customer}','Labor only','2030-06-02','09:00','1 A','2 B','residential','booked',2,'hourly',12000,14500,false)`);
 let n=await b();assert.equal(n.unassigned-base.unassigned,2,'labor-only jobs need no truck');assert.ok(n.unassigned_urgent-base.unassigned_urgent>=0);
 assert.equal((await db.query(`select urgent from app_private.unassigned_trucks($1) where job_id=$2`,[company,later])).rows[0].urgent,false);
 const tr=(await db.query(`select id from public.trucks where company_id=$1 limit 1`,[company])).rows[0].id;
 await db.exec(`UPDATE public.jobs SET truck_id='${tr}' WHERE id IN ('${soon}','${later}')`);n=await b();assert.equal(n.unassigned,base.unassigned,'assigning a truck clears it');
 assert.equal((await asUser(lead,'select public.nav_badges($1) b',[company])).rows[0].b,null)});

await db.exec(await readFile(new URL('../../supabase/migrations/20261207030000_truck_alerts.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261207030000_truck_alerts.sql',import.meta.url),'utf8'));
await test('Truck alert emails: only with the switch on, only jobs under 24 hours without a truck, once per job and date',async()=>{
 const urgent=uuid(1060),later=uuid(1061);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,truck_needed) VALUES
  ('${urgent}','${company}','${customer}','Alert Me',app_private.company_today('${company}'),'23:59','1 A','2 B','residential','booked',2,'hourly',12000,14500,true),
  ('${later}','${company}','${customer}','Not Yet','2031-01-01','09:00','1 A','2 B','residential','booked',2,'hourly',12000,14500,true)`);
 const due=async()=>(await db.query('select job_id from public.due_truck_alerts(50)')).rows.map(r=>r.job_id);
 assert.ok(!(await due()).includes(urgent),'switch off: nothing');
 await db.exec(`UPDATE public.company_settings SET auto_truck_alerts=true WHERE company_id='${company}'`);
 const d=await due();assert.ok(d.includes(urgent),'under 24 hours');assert.ok(!d.includes(later),'not yet');
 await db.exec(`INSERT INTO public.truck_alerts(company_id,job_id,move_date) VALUES('${company}','${urgent}',app_private.company_today('${company}'))`);
 assert.ok(!(await due()).includes(urgent),'alerted once');
 await assert.rejects(asUser(owner,'select * from public.due_truck_alerts(5)',[]),/permission denied/,'server only');
 await db.exec(`UPDATE public.company_settings SET auto_truck_alerts=false WHERE company_id='${company}'`)});

// Employee stats: quality + attendance + time off (owner request 2026-12-07)
await db.exec(await readFile(new URL('../../supabase/migrations/20261208000000_employee_stats.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261208000000_employee_stats.sql',import.meta.url),'utf8'));
{
 const sa=uuid(1100),sb=uuid(1101),jA=uuid(1110),jB=uuid(1111),jC=uuid(1112),jD=uuid(1113);
 await db.exec(`INSERT INTO auth.users VALUES ('${sa}','stats-a@example.test',now()),('${sb}','stats-b@example.test',now());
  INSERT INTO public.company_members(company_id,user_id,display_name,role) VALUES('${company}','${sa}','Stats Mover','mover'),('${company}','${sb}','Stats Other','mover');
  INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,arrival_window_end,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,actual_start_at,special_notes) VALUES
  ('${jA}','${company}','${customer}','On Time Job','2026-03-10','08:00','10:00','1 A','2 B','residential','completed',2,'hourly',12000,14500,'2026-03-10T14:30Z','Scratched dresser'),
  ('${jB}','${company}','${customer}','Late Job','2026-03-11','08:00',NULL,'1 A','2 B','residential','completed',2,'hourly',12000,14500,'2026-03-11T15:00Z','  '),
  ('${jC}','${company}','${customer}','Future Job','2030-01-05','08:00','10:00','1 A','2 B','residential','booked',2,'hourly',12000,14500,NULL,NULL),
  ('${jD}','${company}','${customer}','Missed Job','2026-03-12','08:00','10:00','1 A','2 B','residential','booked',2,'hourly',12000,14500,NULL,NULL);
  INSERT INTO public.job_assignments VALUES('${company}','${jA}','${sa}','Stats Mover'),('${company}','${jB}','${sa}','Stats Mover'),('${company}','${jC}','${sa}','Stats Mover'),('${company}','${jD}','${sa}','Stats Mover'),('${company}','${jA}','${sb}','Stats Other');
  INSERT INTO public.job_complaints(company_id,job_id,customer_name,message) VALUES('${company}','${jB}','Late Job','They were late')`);
 const rec=(u,who,kind,day,job,note='')=>asUser(u,'select public.record_attendance($1,$2,$3,$4,$5,$6) id',[company,who,kind,day,job,note]);
 const onJob=async(j,u)=>(await db.query('select 1 from public.job_assignments where job_id=$1 and user_id=$2',[j,u])).rows.length===1;
 await test('Attendance: office records no-show / called off and the person comes off that job; left early keeps them; crew cannot record',async()=>{
  await assert.rejects(rec(lead,sa,'no_show',null,jD),/Only the office/);
  await rec(owner,sa,'no_show',null,jD,'No call');assert.equal(await onJob(jD,sa),false,'no-show removed from the job');
  assert.equal((await db.query('select day from public.attendance_events where job_id=$1',[jD])).rows[0].day.toISOString().slice(0,10),'2026-03-12','day = move date');
  await assert.rejects(rec(owner,sa,'no_show','2030-01-05',null),/today or earlier/,'no-show cannot be in the future');
  await rec(owner,sa,'called_off',null,jC);assert.equal(await onJob(jC,sa),false,'called off ahead of time');
  await rec(owner,sa,'left_early',null,jA);assert.equal(await onJob(jA,sa),true,'left early stays on the crew');
  await assert.rejects(rec(owner,sa,'left_early',null,jA),/already recorded/);
  await assert.rejects(rec(owner,sb,'no_show',null,jB),/not on this job/);
  await rec(owner,sb,'called_off','2026-03-15',null,'Sick');
  assert.equal((await asUser(sa,'select count(*)::int n from public.attendance_events')).rows[0].n,3,'crew see only their own records');
  const id=(await db.query(`select id from public.attendance_events where user_id=$1 and kind='called_off'`,[sb])).rows[0].id;
  await assert.rejects(asUser(sa,'select public.delete_attendance($1,$2)',[company,id]));await asUser(owner,'select public.delete_attendance($1,$2)',[company,id]);
  await rec(owner,sb,'called_off','2026-03-15',null,'Sick')});
 await test('Stats: completed jobs, on-time starts, complaints, damage notes and attendance per person; crew see only themselves',async()=>{
  const all=(await asUser(owner,'select * from public.employee_stats($1,$2,$3)',[company,'2026-03-01','2026-03-31'])).rows;
  const a=all.find(r=>r.user_id===sa);
  assert.deepEqual([a.jobs_worked,a.timed_jobs,a.on_time_jobs,a.complaint_jobs,a.damage_jobs,a.no_shows,a.called_off,a.left_early],[2,2,1,1,1,1,0,1],'9:30 in a 8-10 window is on time; 9:00 with no window end is late; blank note is not damage');
  assert.equal(all.find(r=>r.user_id===sb).called_off,1);
  await assert.rejects(asUser(sa,'select * from public.employee_stats($1,$2,$3)',[company,'2026-03-01','2026-03-31']),/Not allowed/);
  const mine=(await asUser(sa,'select * from public.my_stats($1,$2,$3)',[company,'2026-03-01','2026-03-31'])).rows;assert.deepEqual(mine.map(r=>r.user_id),[sa]);
  const jobs=(await asUser(sa,'select * from public.employee_stat_jobs($1,$2,$3,$4)',[company,sa,'2026-03-01','2026-03-31'])).rows;
  assert.deepEqual(jobs.map(j=>[j.customer_name,j.on_time,j.complaint,j.damage_note]),[['Late Job',false,true,null],['On Time Job',true,false,'Scratched dresser']]);
  await assert.rejects(asUser(sa,'select * from public.employee_stat_jobs($1,$2,$3,$4)',[company,sb,'2026-03-01','2026-03-31']),/Not allowed/)});
 await test('Time off: crew request ahead, no overlaps or past days; office sees job conflicts, approves or declines; badge counts waiting requests',async()=>{
  const today=(await db.query('select app_private.company_today($1) d',[company])).rows[0].d.toISOString().slice(0,10);
  const plus=n=>{const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
  const ask=(u,f,t)=>asUser(u,'select public.request_time_off($1,$2,$3,$4) id',[company,f,t,'Family trip']).then(r=>r.rows[0].id);
  const badge=async()=>(await asUser(owner,'select public.nav_badges($1) b',[company])).rows[0].b.time_off;const before=await badge();
  await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents) VALUES('${uuid(1114)}','${company}','${customer}','Conflict Job','${plus(6)}','1 A','2 B','residential','booked',2,'hourly',12000,14500);
   INSERT INTO public.job_assignments VALUES('${company}','${uuid(1114)}','${sa}','Stats Mover')`);
  const id=await ask(sa,plus(5),plus(7));assert.equal(await badge(),before+1);
  await assert.rejects(ask(sa,plus(7),plus(9)),/already asked/);await assert.rejects(ask(sa,plus(-1),plus(1)),/from today on/);await assert.rejects(ask(sa,plus(10),plus(50)),/31 days/);
  const list=(await asUser(owner,'select * from public.office_time_off($1,$2,$3)',[company,today,today])).rows;assert.equal(list.find(r=>r.id===id).jobs_those_days,1,'already on a job those days');
  await assert.rejects(asUser(sa,'select public.decide_time_off($1,$2,true)',[company,id]),/Only the office/);
  await asUser(owner,'select public.decide_time_off($1,$2,true,$3)',[company,id,'Enjoy']);assert.equal(await badge(),before);
  const s=(await asUser(sa,'select * from public.my_stats($1,$2,$3)',[company,plus(6),plus(30)])).rows[0];assert.equal(s.days_off,2,'only the days inside the range');
  assert.equal((await asUser(sb,'select count(*)::int n from public.time_off_requests')).rows[0].n,0,'others cannot see it');
  await asUser(sa,'select public.cancel_time_off($1,$2)',[company,id]);await assert.rejects(asUser(sa,'select public.cancel_time_off($1,$2)',[company,id]),/already closed/);
  const id2=await ask(sb,plus(1),plus(1));await asUser(owner,'select public.decide_time_off($1,$2,false,$3)',[company,id2,'Busy day']);
  assert.equal((await db.query('select status,decision_note from public.time_off_requests where id=$1',[id2])).rows[0].decision_note,'Busy day')});
}

// Crew points (owner request 2026-12-08)
await db.exec(await readFile(new URL('../../supabase/migrations/20261208010000_crew_points.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261208010000_crew_points.sql',import.meta.url),'utf8'));
{
 const sa=uuid(1100),sb=uuid(1101),jA=uuid(1110);
 await db.exec(`UPDATE public.companies SET points_start='2026-01-01' WHERE id='${company}'`);
 const bal=async u=>(await asUser(owner,'select balance from public.crew_points($1) where user_id=$2',[company,u])).rows[0].balance;
 const award=(u,who,kind,day,job=null,note='',amount=null)=>asUser(u,'select public.award_points($1,$2::uuid[],$3,$4,$5,$6,$7) n',[company,who,kind,day,job,note,amount]).then(r=>r.rows[0].n);
 const due=async()=>(await asUser(owner,'select public.nav_badges($1) b',[company])).rows[0].b.bonus_due;
 await test('Points: +5 a day worked, -50 no-show, -25 call-off (not on approved time off), counted from the start date',async()=>{
  assert.equal(await bal(sa),-65,'two days worked, one no-show, one call-off');assert.equal(await bal(sb),-20);
  await db.exec(`INSERT INTO public.time_off_requests(id,company_id,user_id,start_date,end_date,status) VALUES('${uuid(1120)}','${company}','${sb}','2026-03-14','2026-03-16','approved')`);
  assert.equal(await bal(sb),5,'call-off on an approved day off costs nothing');
  await db.exec(`DELETE FROM public.time_off_requests WHERE id='${uuid(1120)}'`);
  await db.exec(`UPDATE public.companies SET points_start='2026-03-11' WHERE id='${company}'`);assert.equal(await bal(sb),-25,'days before the start date do not count');
  await db.exec(`UPDATE public.companies SET points_start='2026-01-01' WHERE id='${company}'`)});
 await test('Points: office adds uniform / review / no-damage month once each; adjustments need a note; crew cannot add',async()=>{
  assert.equal(await award(owner,[sa,sb],'uniform','2026-03-10'),2);assert.equal(await award(owner,[sa],'uniform','2026-03-10'),0,'uniform once a day');
  assert.equal(await award(owner,[sa,sb],'review',null,jA),2);assert.equal(await award(owner,[sa],'review',null,jA),0,'review once per job');
  assert.equal(await award(owner,[sa],'no_damage_month','2026-03-20'),1);assert.equal(await award(owner,[sa],'no_damage_month','2026-03-02'),0,'once a month');
  assert.equal((await db.query(`select day from public.point_awards where kind='no_damage_month'`)).rows[0].day.toISOString().slice(0,10),'2026-03-01');
  await assert.rejects(award(lead,[sa],'uniform','2026-03-11'),/Only the office/);
  await assert.rejects(award(owner,[sa],'uniform','2030-01-01'),/today or earlier/);
  await assert.rejects(award(owner,[sa],'adjust','2026-03-20',null,'',100),/note/);
  await assert.rejects(award(owner,[sa],'bonus_paid','2026-03-20'),/Unknown/);
  assert.equal(await bal(sa),-65+3+25+250);assert.equal(await bal(sb),-20+3+25)});
 await test('Points: 500 makes a $25 bonus due (badge); office marks it paid and 500 comes off; crew see only their own',async()=>{
  const before=await due();
  await award(owner,[sa],'adjust','2026-03-20',null,'Helped on a Sunday',300);assert.equal(await bal(sa),513);assert.equal(await due(),before+1);
  await assert.rejects(asUser(owner,'select public.pay_points_bonus($1,$2)',[company,sb]),/bonus is at 500/);
  await assert.rejects(asUser(sa,'select public.pay_points_bonus($1,$2)',[company,sa]),/Only the office/);
  assert.equal((await asUser(owner,'select public.pay_points_bonus($1,$2) left',[company,sa])).rows[0].left,13);assert.equal(await due(),before);
  await assert.rejects(asUser(owner,'select public.pay_points_bonus($1,$2)',[company,sa]),/bonus is at 500/,'cannot pay twice');
  const me=(await asUser(sa,'select * from public.my_points($1)',[company])).rows;assert.deepEqual(me.map(r=>[r.user_id,r.balance,r.bonuses_paid]),[[sa,13,1]]);
  await assert.rejects(asUser(sa,'select * from public.crew_points($1)',[company]),/Not allowed/);
  await assert.rejects(asUser(sa,'select * from public.points_history($1,$2)',[company,sb]),/Not allowed/);
  const h=(await asUser(sa,'select * from public.points_history($1,$2)',[company,sa])).rows;assert.ok(h.some(r=>r.kind==='bonus_paid'&&r.points===-500&&r.entry_id));
  assert.equal((await asUser(sb,'select count(*)::int n from public.point_awards')).rows[0].n,2,'crew see only their own entries');
  const adj=h.find(r=>r.kind==='adjust').entry_id;
  await assert.rejects(asUser(sa,'select public.delete_points($1,$2)',[company,adj]),/Only the office/);
  await asUser(owner,'select public.delete_points($1,$2)',[company,adj]);assert.equal(await bal(sa),-287)});
}

// Office corrections for points and attendance (owner request 2026-12-08)
await db.exec(await readFile(new URL('../../supabase/migrations/20261209000000_points_corrections.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261209000000_points_corrections.sql',import.meta.url),'utf8'));
{
 const sa=uuid(1100),sb=uuid(1101);
 const bal=async u=>(await asUser(owner,'select balance from public.crew_points($1) where user_id=$2',[company,u])).rows[0].balance;
 const hist=async u=>(await asUser(owner,'select * from public.points_history($1,$2)',[company,u])).rows;
 const fix=(who,u,key,note='')=>asUser(who,'select public.fix_auto_points($1,$2,$3,$4) b',[company,u,key,note]).then(r=>r.rows[0].b);
 await test('Corrections: office cancels an automatic line once (kept in history), can undo it, and can set a total with a reason',async()=>{
  assert.equal(await fix(owner,sa,'show_up:2026-03-10'),-292);
  await assert.rejects(fix(owner,sa,'show_up:2026-03-10'),/already corrected/);
  await assert.rejects(fix(sa,sa,'show_up:2026-03-11'),/Only the office/);
  await assert.rejects(fix(owner,sa,'show_up:2020-01-01'),/no longer/);
  let h=await hist(sa);assert.equal(h.find(r=>r.auto_key==='show_up:2026-03-10').fixed,true);
  const ns=h.find(r=>r.kind==='no_show');assert.equal(await fix(owner,sa,ns.auto_key,'Car broke down, he called'),-242);
  h=await hist(sa);const corr=h.find(r=>r.is_fix&&r.points===50);assert.equal(corr.note,'Car broke down, he called');
  await asUser(owner,'select public.delete_points($1,$2)',[company,corr.entry_id]);assert.equal(await bal(sa),-292,'removing the correction undoes it');
  await assert.rejects(asUser(owner,'select public.set_points_total($1,$2,$3,$4)',[company,sa,1000,' ']),/note/);
  await assert.rejects(asUser(sa,'select public.set_points_total($1,$2,$3,$4)',[company,sa,1000,'x']),/Only the office/);
  await asUser(owner,'select public.set_points_total($1,$2,$3,$4)',[company,sa,1000,'From the paper sheet']);assert.equal(await bal(sa),1000,'big corrections allowed');
  await assert.rejects(asUser(owner,'select public.set_points_total($1,$2,$3,$4)',[company,sa,1000,'again']),/already have/);
  assert.ok((await hist(sa)).some(r=>r.kind==='adjust'&&r.note==='Set to 1000: From the paper sheet'))});
 await test('Corrections: office edits an attendance record (type, note, date when not on a job); points follow',async()=>{
  const before=await bal(sb);const id=(await db.query(`select id from public.attendance_events where user_id=$1 and kind='called_off'`,[sb])).rows[0].id;
  await assert.rejects(asUser(sb,'select public.update_attendance($1,$2,$3,$4,$5)',[company,id,'left_early','',null]),/Only the office/);
  await asUser(owner,'select public.update_attendance($1,$2,$3,$4,$5)',[company,id,'no_show','Did not call','2026-03-16']);
  const e=(await db.query('select kind,note,day from public.attendance_events where id=$1',[id])).rows[0];
  assert.deepEqual([e.kind,e.note,e.day.toISOString().slice(0,10)],['no_show','Did not call','2026-03-16']);
  assert.equal(await bal(sb),before-25,'no-show costs 25 more than a call-off');
  await assert.rejects(asUser(owner,'select public.update_attendance($1,$2,$3,$4,$5)',[company,id,'no_show','','2031-01-01']),/today or earlier/);
  const jobEvent=(await db.query(`select id,day from public.attendance_events where user_id=$1 and kind='no_show'`,[sa])).rows[0];
  await asUser(owner,'select public.update_attendance($1,$2,$3,$4,$5)',[company,jobEvent.id,'called_off','','2026-03-01']);
  assert.equal((await db.query('select day from public.attendance_events where id=$1',[jobEvent.id])).rows[0].day.toISOString(),jobEvent.day.toISOString(),'a job record keeps the move date')});
}

// Reserve My Spot: agree + pay the deposit online = booked (owner request 2026-12-08)
await db.exec(await readFile(new URL('../../supabase/migrations/20261209010000_reserve_online.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261209010000_reserve_online.sql',import.meta.url),'utf8'));
{
 const jR=uuid(1200),jP=uuid(1201),jO=uuid(1202),tR='R'.repeat(43),tP='P'.repeat(43),tO='O'.repeat(43);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents) VALUES
  ('${jR}','${company}','${customer}','Reserve Online','2030-02-01','08:00','1 A','2 B','residential','estimate',2,'hourly',12000,14500,5000),
  ('${jP}','${company}','${customer}','Past Date','2020-01-05','08:00','1 A','2 B','residential','estimate',2,'hourly',12000,14500,5000),
  ('${jO}','${company}','${customer}','Office Link','2030-02-02','08:00','1 A','2 B','residential','estimate',2,'hourly',12000,14500,5000);
  INSERT INTO public.job_proposals(company_id,job_id,token_hash,content,to_email) VALUES
  ('${company}','${jR}',encode(sha256(convert_to('${tR}','UTF8')),'hex'),'{"kind":"estimate","paragraphs":["Estimate"],"terms":["Term"]}','c@example.test'),
  ('${company}','${jP}',encode(sha256(convert_to('${tP}','UTF8')),'hex'),'{"kind":"estimate","paragraphs":["Estimate"],"terms":["Term"]}','c@example.test'),
  ('${company}','${jO}',encode(sha256(convert_to('${tO}','UTF8')),'hex'),'{"kind":"proposal","paragraphs":["Proposal"],"terms":["Term"]}','c@example.test');
  INSERT INTO public.square_pay_links(company_id,job_id,kind,amount_cents,status,order_id,books_job) VALUES
  ('${company}','${jR}','deposit',5000,'open','ord-reserve',true),('${company}','${jO}','deposit',5000,'open','ord-office',false)`);
 const get=async t=>(await db.query('select public.get_proposal($1) p',[t])).rows[0].p;
 const sq=async t=>(await db.query('select public.square_proposal_job($1) p',[t])).rows[0].p;
 const agree=t=>db.query('select public.agree_to_proposal($1,$2) a',[t,'Iris Faulk']);
 const pay=(o,p)=>db.query('select public.record_square_payment($1,$2,$3) r',[o,p,5000]).then(r=>r.rows[0].r);
 const job=async id=>(await db.query('select status,booked_online_at,booked_at,deposit_paid_cents from public.jobs where id=$1',[id])).rows[0];
 await test('Reserve My Spot: the customer agrees to the terms on an estimate, then the deposit link opens (marked to book the job)',async()=>{
  const p=await get(tR);assert.deepEqual([p.kind,p.date_passed,p.job_status],['estimate',false,'estimate']);
  assert.equal(await sq(tR),null,'no deposit button before agreeing');
  await agree(tR);const info=await sq(tR);assert.equal(info.books_job,true);assert.equal(info.deposit_due_cents,5000);
  assert.equal((await get(tP)).date_passed,true);await assert.rejects(agree(tP),/date has passed/);
  await assert.rejects(agree(tO),/can no longer be confirmed/,'a Written Proposal still needs a booked job')});
 await test('Reserve My Spot: paying the reservation deposit books the estimate once; an office deposit link does not book',async()=>{
  assert.equal(await pay('ord-office','pay-office'),'deposit');let o=await job(jO);assert.deepEqual([o.status,Number(o.deposit_paid_cents)],['estimate',5000]);
  assert.equal(await pay('ord-reserve','pay-reserve'),'booked_online');const r=await job(jR);
  assert.equal(r.status,'booked');assert.ok(r.booked_online_at,'stamped booked online');assert.ok(r.booked_at,'the Jobs badge counts it');assert.equal(Number(r.deposit_paid_cents),5000);
  assert.equal(await pay('ord-reserve','pay-reserve'),'duplicate','Square resending changes nothing');
  assert.equal((await get(tR)).job_status,'booked');assert.equal(await sq(tR),null,'no second deposit once booked')});
}

// Square app charges: matched by amount when the phone doesn't come back (owner's live test 2026-12-08)
await db.exec(await readFile(new URL('../../supabase/migrations/20261209020000_pos_match.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261209020000_pos_match.sql',import.meta.url),'utf8'));
{
 const jA=uuid(1200),jB=uuid(1202),cA1=uuid(1210),cA2=uuid(1211),cB=uuid(1212);
 const charge=(id,job,mins)=>db.exec(`INSERT INTO public.square_pos_charges(id,company_id,job_id,amount_cents,card_fee_cents,tip_cents,token_hash,created_by,created_at)
  VALUES('${id}','${company}','${job}',100,3,0,'${'a'.repeat(64)}','${owner}',now()-interval '${mins} minutes')`);
 const match=async(total,at='now()')=>(await db.query(`select public.match_pos_charge($1,${at}) m`,[total])).rows[0].m;
 await test('Square app charge: a payment without the tag matches the newest charge started for that exact total on one job',async()=>{
  await charge(cA1,jA,10);await charge(cA2,jA,5);
  assert.equal(await match(103),cA2,'newest charge on the job');
  assert.equal(await match(1103),null,'different total');
  assert.equal(await match(103,"now()-interval '2 hours'"),null,'only charges started in the 30 minutes before the payment');
  await charge(cB,jB,3);assert.equal(await match(103),null,'same total on two different jobs: left for the office');
  await db.exec(`DELETE FROM public.square_pos_charges WHERE id='${cB}'`);assert.equal(await match(103),cA2)});
 await test('Square app charge: once recorded it is never recorded twice, and stale tries on the same job are not matched',async()=>{
  assert.equal((await db.query('select public.record_pos_payment($1,$2,$3,$4) r',[cA2,'ord-match','pay-match',103])).rows[0].r,'payment');
  assert.equal(await match(103),null,'the job already has this card payment: the older try is not used');
  assert.equal((await db.query('select public.record_pos_payment($1,$2,$3,$4) r',[cA1,'ord-match-2','pay-match',103])).rows[0].r,'duplicate','same Square payment');
  assert.equal((await db.query(`select count(*)::int n from public.payment_records where reference='pay-match'`)).rows[0].n,1)});
}

// Load/unload jobs get their own terms (owner request 2026-12-08)
await db.query(`UPDATE public.company_settings SET proposal_terms=$1 WHERE company_id=$2`,
 ['Remove **JEWELRY**.\nWhen **LOADING** a **TRUCK/POD** provided by the customer, bring **ROPE/STRAPS**.\nCheck **TVs**.\n\n**NO REFUNDS.**',company]);
await db.exec(await readFile(new URL('../../supabase/migrations/20261209030000_load_terms.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261209030000_load_terms.sql',import.meta.url),'utf8'));
{
 const terms=async()=>(await db.query('select proposal_terms,load_terms from public.company_settings where company_id=$1',[company])).rows[0];
 await test('Load/unload terms start as the old terms; the LOADING a TRUCK/POD line leaves the regular terms only',async()=>{
  const t=await terms();
  assert.equal(t.proposal_terms,'Remove **JEWELRY**.\nCheck **TVs**.\n\n**NO REFUNDS.**');
  assert.match(t.load_terms,/\*\*LOADING\*\* a \*\*TRUCK\/POD\*\*/);assert.match(t.load_terms,/JEWELRY/)});
 await test('Load/unload terms: the office saves them; crew cannot; empty is refused',async()=>{
  await asUser(owner,'select public.save_load_terms($1,$2)',[company,'  Bring **STRAPS**.\r\n  ']);
  assert.equal((await terms()).load_terms,'Bring **STRAPS**.');
  await assert.rejects(asUser(lead,'select public.save_load_terms($1,$2)',[company,'x']),/Office access required/);
  await assert.rejects(asUser(owner,'select public.save_load_terms($1,$2)',[company,'   ']),/cannot be empty/)});
}

// Delete an unwanted estimate (owner request 2026-12-08)
await db.exec(await readFile(new URL('../../supabase/migrations/20261209040000_delete_estimate.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261209040000_delete_estimate.sql',import.meta.url),'utf8'));
{
 const jD=uuid(1300),jB=uuid(1301),jM=uuid(1302),jP=uuid(1303),jL=uuid(1304);
 const est=(id,name,status='estimate')=>`('${id}','${company}','${customer}','${name}','2030-03-01','08:00','1 A','2 B','residential','${status}',2,'hourly',12000,14500,5000)`;
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents) VALUES
  ${est(jD,'Delete Me')},${est(jB,'Booked Job','booked')},${est(jM,'Has Money')},${est(jP,'Has Photo')},${est(jL,'Open Link')};
  INSERT INTO public.job_stops(company_id,job_id,position,kind,address) VALUES('${company}','${jD}',1,'pickup','1 A'),('${company}','${jD}',2,'dropoff','2 B');
  INSERT INTO public.job_proposals(company_id,job_id,token_hash,content,to_email) VALUES('${company}','${jD}',encode(sha256(convert_to('${'DelEstimate'.repeat(4)}','UTF8')),'hex'),'{"kind":"estimate"}','c@example.test');
  INSERT INTO public.square_pay_links(company_id,job_id,kind,amount_cents,status,created_at) VALUES('${company}','${jD}','deposit',5000,'open',now()-interval '10 days'),('${company}','${jL}','deposit',5000,'open',now());
  UPDATE public.jobs SET deposit_paid_cents=5000 WHERE id='${jM}';
  INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path) VALUES('${company}','${jP}','${owner}','${company}/${jP}/${owner}/a.jpg');`);
 const del=(who,id)=>asUser(who,'select public.delete_estimate($1,$2)',[company,id]);
 const exists=async id=>(await db.query('select count(*)::int n from public.jobs where id=$1',[id])).rows[0].n===1;
 await test('Delete estimate: the office removes it with its stops, sent links and an old unpaid pay link; the customer stays',async()=>{
  await assert.rejects(del(lead,jD),/Office access required/);assert.ok(await exists(jD));
  await del(owner,jD);assert.equal(await exists(jD),false);
  assert.equal((await db.query('select count(*)::int n from public.job_stops where job_id=$1',[jD])).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from public.job_proposals where job_id=$1',[jD])).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from public.customers where id=$1',[customer])).rows[0].n,1,'customer kept')});
 await test('Delete estimate: refused for booked jobs, money, photos, and a deposit page opened in the last 7 days',async()=>{
  await assert.rejects(del(owner,jB),/Only estimates can be deleted/);
  await assert.rejects(del(owner,jM),/payment on it/);
  await assert.rejects(del(owner,jP),/photos, documents/);
  await assert.rejects(del(owner,jL),/last 7 days/);
  for(const id of [jB,jM,jP,jL])assert.ok(await exists(id))});
}

// Deleted estimates are kept and can be restored (owner request 2026-12-08)
await db.exec(await readFile(new URL('../../supabase/migrations/20261209050000_deleted_estimates.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261209050000_deleted_estimates.sql',import.meta.url),'utf8'));
{
 const jD=uuid(1300),jR=uuid(1310);
 const count=async(t,id,col='job_id')=>(await db.query(`select count(*)::int n from public.${t} where ${col}=$1`,[id])).rows[0].n;
 const list=async who=>(await asUser(who,'select * from public.list_deleted_estimates($1)',[company])).rows;
 const restore=(who,id)=>asUser(who,'select public.restore_estimate($1,$2)',[company,id]);
 await test('Deleted estimates: one deleted before this change is recovered from the history with its addresses, and restores',async()=>{
  const r=(await list(owner)).find(x=>x.job_id===jD);assert.ok(r,'listed under Deleted');assert.equal(r.customer_name,'Delete Me');
  await restore(owner,jD);
  assert.equal((await db.query('select status from public.jobs where id=$1',[jD])).rows[0].status,'estimate');
  assert.equal(await count('job_stops',jD),2,'addresses back');assert.equal(await count('job_proposals',jD),1,'sent link back');
  assert.ok(!(await list(owner)).some(x=>x.job_id===jD),'no longer under Deleted')});
 await test('Deleted estimates: deleting keeps a copy; the office restores it exactly; crew cannot see or restore',async()=>{
  await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents,quoted_total_cents) VALUES
   ('${jR}','${company}','${customer}','Restore Me','2030-04-01','09:00','3 C','4 D','residential','estimate',3,'hourly',15000,9500,7500,61500);
   INSERT INTO public.job_stops(company_id,job_id,position,kind,address,unit) VALUES('${company}','${jR}',1,'pickup','3 C','12B'),('${company}','${jR}',2,'dropoff','4 D',null);`);
  const before=(await db.query('select to_jsonb(j) - \'row_version\' - \'updated_at\' j from public.jobs j where id=$1',[jR])).rows[0].j;
  await asUser(owner,'select public.delete_estimate($1,$2)',[company,jR]);
  assert.equal(await count('jobs',jR,'id'),0,'gone from the estimates list, calendars and searches');assert.equal(await count('job_stops',jR),0);
  const r=(await list(owner)).find(x=>x.job_id===jR);assert.equal(r.customer_name,'Restore Me');assert.equal(Number(r.quoted_total_cents),61500);assert.ok(r.deleted_by_name!==undefined);
  await assert.rejects(asUser(lead,'select * from public.list_deleted_estimates($1)',[company]),/Office access required/);
  await assert.rejects(restore(lead,jR),/Office access required/);
  await restore(owner,jR);
  const after=(await db.query('select to_jsonb(j) - \'row_version\' - \'updated_at\' j from public.jobs j where id=$1',[jR])).rows[0].j;
  assert.deepEqual(after,before,'the estimate comes back exactly as it was');
  assert.deepEqual((await db.query('select position,address,unit from public.job_stops where job_id=$1 order by position',[jR])).rows,[{position:1,address:'3 C',unit:'12B'},{position:2,address:'4 D',unit:null}]);
  await assert.rejects(restore(owner,jR),/not found/,'restoring twice is refused');
  await asUser(owner,'select public.delete_estimate($1,$2)',[company,jR]);await restore(owner,jR);assert.equal(await count('jobs',jR,'id'),1,'delete and restore again')});
}

// Automatic proposal type and maximum price (owner request 2026-12-09, Texas 43 TAC 218.56)
await db.exec(await readFile(new URL('../../supabase/migrations/20261210000000_proposal_label.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261210000000_proposal_label.sql',import.meta.url),'utf8'));
{
 const jH=uuid(1400),jF=uuid(1410);
 const prop=async id=>(await db.query('select app_private.job_proposal($1,$2) p',[company,id])).rows[0].p;
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,flat_rate_cents,service_charge_cents,deposit_required_cents,quoted_total_cents) VALUES
  ('${jH}','${company}','${customer}','Hourly Label','2030-05-01','09:00','1 A','2 B','residential','booked',2,'hourly',11000,null,12000,5000,34000),
  ('${jF}','${company}','${customer}','Flat Label','2030-05-02','09:00','1 A','2 B','residential','booked',3,'flat',null,65000,0,5000,90000);
  INSERT INTO public.job_line_items(company_id,job_id,position,name,unit_label,unit_price_cents,quantity,total_cents) VALUES('${company}','${jF}',1,'Upright piano','each',25000,1,25000);`);
 await test('Proposal label: hourly = Not-to-exceed at the company maximum ($10,000 to start), flat = Binding at flat rate + add-ons',async()=>{
  assert.deepEqual(await prop(jH),{type:'not_to_exceed',max_cents:1000000});
  assert.deepEqual(await prop(jF),{type:'binding',max_cents:90000})});
 await test('Proposal label: the office changes the hourly maximum; crew cannot; amounts outside $500 to $100,000 are refused',async()=>{
  await asUser(owner,'select public.save_hourly_max($1,$2)',[company,650000]);
  assert.deepEqual(await prop(jH),{type:'not_to_exceed',max_cents:650000});
  await assert.rejects(asUser(lead,'select public.save_hourly_max($1,$2)',[company,700000]),/Office access required/);
  await assert.rejects(asUser(owner,'select public.save_hourly_max($1,$2)',[company,100]),/between \$500 and \$100,000/);
  await asUser(owner,'select public.save_hourly_max($1,$2)',[company,1000000])});
 await test('Proposal label: signing sets the type from the pricing (a wrong type from the phone is ignored) and saves the maximum',async()=>{
  const img='data:image/png;base64,'+'A'.repeat(200);
  await asUser(owner,'select public.sign_work_order($1,$2,$3,$4,$5,$6,$7,$8)',[company,jF,'liability','initials','Flat Label',img,'Carrier liability page text',JSON.stringify({proposal_type:'not_to_exceed'})]);
  assert.equal((await db.query('select proposal_type from public.jobs where id=$1',[jF])).rows[0].proposal_type,'binding');
  const d=(await db.query("select details from public.job_signatures where job_id=$1 and page='liability'",[jF])).rows[0].details;
  assert.equal(d.proposal_type,'binding');assert.equal(Number(d.max_cents),90000);
  const det=(await asUser(owner,'select public.crew_job_detail($1,$2) d',[company,jH])).rows[0].d;
  assert.deepEqual(det.proposal,{type:'not_to_exceed',max_cents:1000000},'the crew contract gets the label and maximum')});
}

// Crew privacy after the move (owner request 2026-12-09)
await db.exec(await readFile(new URL('../../supabase/migrations/20261210030000_crew_privacy.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261210030000_crew_privacy.sql',import.meta.url),'utf8'));
{
 const jDone=uuid(1700),jRecent=uuid(1701),jCancelPast=uuid(1702),jCancelSoon=uuid(1703);
 const d=(await db.query('select app_private.company_today($1)::text t,(app_private.company_today($1)-1)::text y,(app_private.company_today($1)+2)::text n',[company])).rows[0];
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents,quoted_total_cents,actual_start_at,actual_end_at) VALUES
  ('${jDone}','${company}','${customer}','Done Customer','${d.t}','08:00','1 A','2 B','residential','completed',2,'hourly',11000,12000,5000,34000,now()-interval '5 hours',now()-interval '61 minutes'),
  ('${jRecent}','${company}','${customer}','Recent Customer','${d.t}','08:00','1 A','2 B','residential','completed',2,'hourly',11000,12000,5000,34000,now()-interval '3 hours',now()-interval '20 minutes'),
  ('${jCancelPast}','${company}','${customer}','Cancelled Past','${d.y}','08:00','1 A','2 B','residential','cancelled',2,'hourly',11000,12000,5000,34000,NULL,NULL),
  ('${jCancelSoon}','${company}','${customer}','Cancelled Soon','${d.n}','08:00','1 A','2 B','residential','cancelled',2,'hourly',11000,12000,5000,34000,NULL,NULL);
  INSERT INTO public.job_assignments VALUES('${company}','${jDone}','${lead}','Leader'),('${company}','${jRecent}','${lead}','Leader'),('${company}','${jCancelPast}','${lead}','Leader'),('${company}','${jCancelSoon}','${lead}','Leader');
  INSERT INTO public.job_signatures(company_id,job_id,page,mark,signer_name,image,page_text,signed_by) VALUES
   ('${company}','${jDone}','order','signature','Done Customer','data:image/png;base64,${'A'.repeat(120)}','Work order page text','${lead}'),
   ('${company}','${jRecent}','order','signature','Recent Customer','data:image/png;base64,${'A'.repeat(120)}','Work order page text','${lead}');`);
 const ids=[jDone,jRecent,jCancelPast,jCancelSoon];
 const listed=async user=>(await asUser(user,'select id from public.crew_jobs($1,$2::date-3,$2::date+5)',[company,d.t])).rows.map(r=>r.id).filter(x=>ids.includes(x)).sort();
 await test('Crew privacy: a finished job disappears for the crew 1 hour after finishing; a cancelled one after its date; the office keeps all',async()=>{
  assert.deepEqual(await listed(lead),[jRecent,jCancelSoon].sort());
  assert.deepEqual(await listed(owner),[...ids].sort(),'the office still sees everything');
  await assert.rejects(asUser(lead,'select public.crew_job_detail($1,$2)',[company,jDone]),/not assigned to you/);
  assert.ok((await asUser(lead,'select public.crew_job_detail($1,$2) d',[company,jRecent])).rows[0].d.customer,'still there within the hour');
  assert.equal((await asUser(lead,'select count(*)::int n from public.jobs where id=$1',[jDone])).rows[0].n,0,'not through the table either');
  assert.equal((await asUser(lead,'select count(*)::int n from public.job_stops where job_id=$1',[jDone])).rows[0].n,0)});
 await test('Crew privacy: crew leaders lose the signed pages with the job; finishing without a time hides it at once',async()=>{
  assert.equal((await asUser(lead,'select count(*)::int n from public.job_signatures where job_id=$1',[jRecent])).rows[0].n,1);
  assert.equal((await asUser(lead,'select count(*)::int n from public.job_signatures where job_id=$1',[jDone])).rows[0].n,0);
  assert.equal((await asUser(owner,'select count(*)::int n from public.job_signatures where job_id=$1',[jDone])).rows[0].n,1,'office keeps them');
  await db.query('update public.jobs set actual_end_at=NULL where id=$1',[jRecent]);
  assert.equal((await asUser(lead,'select count(*)::int n from public.job_signatures where job_id=$1',[jRecent])).rows[0].n,0);
  await db.query("update public.jobs set actual_end_at=now()-interval '20 minutes' where id=$1",[jRecent])});
 await test('Crew privacy: "My stats" lists the crew member\'s finished jobs without customer names; the office sees the names',async()=>{
  const mine=(await asUser(lead,'select job_id,customer_name from public.employee_stat_jobs($1,$2,$3::date-1,$3::date+1)',[company,lead,d.t])).rows.filter(r=>ids.includes(r.job_id));
  assert.equal(mine.length,2);assert.ok(mine.every(r=>r.customer_name===null));
  const office=(await asUser(owner,'select job_id,customer_name from public.employee_stat_jobs($1,$2,$3::date-1,$3::date+1)',[company,lead,d.t])).rows.filter(r=>ids.includes(r.job_id));
  assert.deepEqual(office.map(r=>r.customer_name).sort(),['Done Customer','Recent Customer'])});
}

// Crew privacy part 2: no customer names on the crew's wages, points or attendance (owner 2026-12-09)
await db.exec(await readFile(new URL('../../supabase/migrations/20261210040000_crew_privacy_names.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261210040000_crew_privacy_names.sql',import.meta.url),'utf8'));
{
 const jA=uuid(1700),today=(await db.query('select app_private.company_today($1)::text t',[company])).rows[0].t;
 await asUser(owner,"select public.record_attendance($1,$2,'called_off',$3::date,$4,'test note')",[company,lead,today,jA]);
 await test('Crew privacy: crew read their own attendance without the customer name; the office keeps it',async()=>{
  assert.equal((await asUser(lead,'select count(*)::int n from public.attendance_events',[])).rows[0].n,0,'no direct reading');
  const mine=(await asUser(lead,'select * from public.my_attendance($1,$2::date-1,$2::date+1)',[company,today])).rows;
  assert.ok(mine.some(r=>r.kind==='called_off'&&r.note==='test note'));assert.ok(mine.every(r=>!('job_label' in r)));
  const office=(await asUser(owner,'select job_label from public.attendance_events where user_id=$1 and day=$2::date',[lead,today])).rows;
  assert.ok(office.some(r=>r.job_label==='Done Customer'),'office still sees which job')});
 await test('Crew privacy: wages and points lines carry no customer names for crew; the office still sees them',async()=>{
  const pay=(await asUser(lead,'select customer_name from public.my_wages($1,$2::date-400,$2::date+1)',[company,today])).rows;
  assert.ok(pay.every(r=>r.customer_name===null));
  const pts=(await asUser(lead,'select label from public.points_history($1,$2,500)',[company,lead])).rows;
  const ptsOffice=(await asUser(owner,'select label from public.points_history($1,$2,500)',[company,lead])).rows;
  assert.equal(pts.length,ptsOffice.length,'same lines');assert.ok(pts.every(r=>r.label===null));
  await assert.rejects(asUser(lead,'select * from public.points_history($1,$2,10)',[company,mover]),/Not allowed/)});
}

// Inventory list and photos on estimates and jobs (owner request 2026-12-09)
await db.exec(await readFile(new URL('../../supabase/migrations/20261210010000_photos_inventory.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261210010000_photos_inventory.sql',import.meta.url),'utf8'));
{
 const jI=uuid(1500),jE=uuid(1510);
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents,quoted_total_cents) VALUES
  ('${jI}','${company}','${customer}','Inventory Job','2030-06-01','09:00','1 A','2 B','residential','booked',2,'hourly',11000,12000,5000,34000),
  ('${jE}','${company}','${customer}','Photo Estimate','2030-06-02','09:00','1 A','2 B','residential','estimate',2,'hourly',11000,12000,5000,34000);`);
 await test('Inventory: the office saves it (trimmed); crew cannot; too long is refused; the crew phone gets it',async()=>{
  await asUser(owner,'select public.set_job_inventory($1,$2,$3)',[company,jI,'  Sofa\r\nTV 65 inch\n\n']);
  assert.equal((await db.query('select inventory from public.jobs where id=$1',[jI])).rows[0].inventory,'Sofa\nTV 65 inch');
  await assert.rejects(asUser(lead,'select public.set_job_inventory($1,$2,$3)',[company,jI,'x']),/Office access required/);
  await assert.rejects(asUser(owner,'select public.set_job_inventory($1,$2,$3)',[company,jI,'x'.repeat(10001)]),/too long/);
  const det=(await asUser(owner,'select public.crew_job_detail($1,$2) d',[company,jI])).rows[0].d;
  assert.equal(det.inventory,'Sofa\nTV 65 inch');assert.ok(det.proposal,'the proposal label is still there')});
 await test('Photos: customer photos have no staff uploader and must be in the customer folder; staff photos keep their own folder',async()=>{
  await db.exec(`INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path,category) VALUES('${company}','${jI}',NULL,'${company}/${jI}/customer/a.jpg','customer')`);
  await assert.rejects(db.exec(`INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path,category) VALUES('${company}','${jI}',NULL,'${company}/${jI}/someone/b.jpg','customer')`),/job_photos_path_valid/);
  await assert.rejects(db.exec(`INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path,category) VALUES('${company}','${jI}',NULL,'${company}/${jI}/customer/c.jpg','before')`),/job_photos_path_valid/,'only customer photos may have no uploader');
  await assert.rejects(db.exec(`INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path,category) VALUES('${company}','${jI}','${owner}','${company}/${jI}/customer/d.jpg','other')`),/job_photos_path_valid/,'staff photos stay in their own folder');
  await db.exec(`INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path,category) VALUES('${company}','${jI}','${owner}','${company}/${jI}/${owner}/e.jpg','other')`)});
 await test('Photos: an estimate with photos and a photo link can still be deleted, and both come back on restore',async()=>{
  await db.exec(`INSERT INTO public.job_photos(company_id,job_id,uploaded_by,object_path,category) VALUES('${company}','${jE}',NULL,'${company}/${jE}/customer/f.jpg','customer');
   INSERT INTO public.customer_photo_links(token_hash,company_id,job_id) VALUES('${'a'.repeat(64)}','${company}','${jE}');`);
  await asUser(owner,'select public.delete_estimate($1,$2)',[company,jE]);
  assert.equal((await db.query('select count(*)::int n from public.job_photos where job_id=$1',[jE])).rows[0].n,0);
  await asUser(owner,'select public.restore_estimate($1,$2)',[company,jE]);
  assert.equal((await db.query('select count(*)::int n from public.job_photos where job_id=$1',[jE])).rows[0].n,1,'photo back');
  assert.equal((await db.query('select count(*)::int n from public.customer_photo_links where job_id=$1',[jE])).rows[0].n,1,'link back')});
 await test('Photos: customers and crew cannot read the photo links table',async()=>{
  await assert.rejects(asUser(lead,'select * from public.customer_photo_links',[]),/permission denied/)});
}

// Crew job texts (owner request 2026-12-09; rules from SCOPE 7e)
await db.exec(await readFile(new URL('../../supabase/migrations/20261210020000_crew_texts.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261210020000_crew_texts.sql',import.meta.url),'utf8'));
{
 const tA=uuid(1600),tB=uuid(1601),jSoon=uuid(1610),jSecond=uuid(1611),jFar=uuid(1612);
 await db.exec(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES('${tA}','text-a@example.test',now()),('${tB}','text-b@example.test',now());
  INSERT INTO public.company_members(company_id,user_id,display_name,role) VALUES('${company}','${tA}','Text Lead','crew_leader'),('${company}','${tB}','Text Mover','mover');
  INSERT INTO public.staff_profiles(company_id,user_id,phone) VALUES('${company}','${tA}','+14695550301'),('${company}','${tB}','+14695550302');`);
 // jSoon starts in 3 hours (report time in 2 hours: texted right away); jSecond is the same person's later job that day;
 // jFar is 30 days out (not due yet).
 const t=(await db.query("select to_char((now() at time zone 'America/Chicago')+interval '3 hours','YYYY-MM-DD') d,to_char((now() at time zone 'America/Chicago')+interval '3 hours','HH24:MI') h,((now() at time zone 'America/Chicago')::date+30)::text far")).rows[0];
 await db.exec(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents,quoted_total_cents) VALUES
  ('${jSoon}','${company}','${customer}','Soon Job','${t.d}','${t.h}','1 A','2 B','residential','booked',2,'hourly',11000,12000,5000,34000),
  ('${jSecond}','${company}','${customer}','Second Job','${t.d}',NULL,'1 A','2 B','residential','booked',2,'hourly',11000,12000,5000,34000),
  ('${jFar}','${company}','${customer}','Far Job','${t.far}','09:00','1 A','2 B','residential','booked',2,'hourly',11000,12000,5000,34000);
  INSERT INTO public.job_assignments VALUES('${company}','${jSoon}','${tA}','Text Lead'),('${company}','${jSoon}','${tB}','Text Mover'),('${company}','${jSecond}','${tA}','Text Lead'),('${company}','${jFar}','${tA}','Text Lead');`);
 const due=async()=>(await db.query('select job_id,user_id,kind,phone from public.due_crew_texts(200) where user_id in ($1,$2) order by kind,job_id',[tA,tB])).rows;
 const logText=(job,user,kind,status='queued')=>db.query("INSERT INTO public.crew_texts(company_id,job_id,user_id,to_phone,kind,move_date,arrival_time,body,status) SELECT j.company_id,j.id,$2,p.phone,$3,j.move_date,j.arrival_time,'test',$4 FROM public.jobs j JOIN public.staff_profiles p ON p.company_id=j.company_id AND p.user_id=$2 WHERE j.id=$1",[job,user,kind,status]);
 await test('Crew texts: each person agrees in their own app; other companies cannot; crew cannot read the text log',async()=>{
  let me=(await asUser(tA,'select public.my_job_texts($1) v',[company])).rows[0].v;assert.equal(me.agreed_at,null);assert.equal(me.has_phone,true);assert.equal(me.phone_end,'0301');
  me=(await asUser(tA,'select public.set_my_job_texts($1,true) v',[company])).rows[0].v;assert.ok(me.agreed_at,'agreement saved with the time');
  await assert.rejects(asUser(other,'select public.set_my_job_texts($1,true)',[company]),/Not a member/);
  assert.equal((await asUser(tA,'select count(*)::int n from public.crew_texts',[])).rows[0].n,0)});
 await test('Crew texts: nothing while the switch is off; then only the first job of the day, only people who agreed',async()=>{
  assert.equal((await due()).length,0,'switch off');
  const r=(await db.query("select public.configure_email_schedule($1,'crew_text',true,'https://abc.supabase.co/functions/v1/movers-customer-email','https://x.test/') v",[company])).rows[0].v;assert.match(r,/saved|scheduled/);
  const d=await due();assert.deepEqual(d.map(x=>[x.job_id,x.user_id,x.kind]),[[jSoon,tA,'assignment']],'tB never agreed; jSecond is a second job; jFar is 30 days out');
  assert.equal(d[0].phone,'+14695550301')});
 await test('Crew texts: sent once; a new arrival time or date after that sends an UPDATE right away, even 30 days out',async()=>{
  await logText(jSoon,tA,'assignment');assert.equal((await due()).length,0,'not twice');
  await logText(jFar,tA,'assignment');assert.equal((await due()).length,0);
  await db.query("update public.jobs set arrival_time=arrival_time+interval '30 minutes' where id=$1",[jSoon]);
  await db.query("update public.jobs set move_date=move_date+1 where id=$1",[jFar]);
  assert.deepEqual((await due()).map(x=>[x.job_id,x.kind]).sort(),[[jFar,'update'],[jSoon,'update']].sort());
  await logText(jSoon,tA,'update');await logText(jFar,tA,'update');assert.equal((await due()).length,0)});
 await test('Crew texts: taken off a job, or the job cancelled, after a text went out sends one "no longer on this job" text',async()=>{
  await db.query('delete from public.job_assignments where job_id=$1 and user_id=$2',[jSoon,tA]);
  await db.query("update public.jobs set status='cancelled' where id=$1",[jFar]);
  const d=await due();assert.deepEqual(d.map(x=>[x.job_id,x.kind]).sort(),[[jFar,'removed'],[jSoon,'removed'],[jSecond,'assignment']].sort(),'jSecond is now the first job of the day');
  await logText(jSoon,tA,'removed');await logText(jFar,tA,'removed');await logText(jSecond,tA,'assignment');assert.equal((await due()).length,0)});
 await test('Crew texts: never after STOP (replies from crew numbers are recorded); START turns them back on; failures stop after 3 tries',async()=>{
  await asUser(tB,'select public.set_my_job_texts($1,true)',[company]);
  assert.deepEqual((await due()).map(x=>[x.job_id,x.user_id]),[[jSoon,tB]]);
  await db.query("select public.record_sms_test_reply($1,$2,'+14695550302','STOP','STOP')",[company,'SM'+'c'.repeat(32)]);
  assert.equal((await due()).length,0,'STOP from a crew number that was never texted is still recorded');
  await db.query("select public.record_sms_test_reply($1,$2,'+14695550302','START','START')",[company,'SM'+'d'.repeat(32)]);
  assert.equal((await due()).length,1);
  for(let i=0;i<3;i++)await logText(jSoon,tB,'assignment','failed');
  assert.equal((await due()).length,0,'three failures in 36 hours: no more tries');
  await asUser(tB,'select public.set_my_job_texts($1,false)',[company]);
  assert.equal((await asUser(tB,'select public.my_job_texts($1) v',[company])).rows[0].v.agreed_at,null,'turned off')});
}
// Crew texting confirmation (owner's Twilio campaign, 2026-12-10)
await db.exec(await readFile(new URL('../../supabase/migrations/20261211000000_crew_welcome_text.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261211000000_crew_welcome_text.sql',import.meta.url),'utf8'));
{
 const tA=uuid(1600),tB=uuid(1601);
 const due=async()=>(await db.query('select job_id,user_id,kind from public.due_crew_texts(200) where user_id in ($1,$2) order by (kind=$3) desc,kind,job_id',[tA,tB,'welcome'])).rows.map(x=>[x.job_id,x.user_id,x.kind]);
 const logWelcome=(user,status='queued')=>db.query("INSERT INTO public.crew_texts(company_id,job_id,user_id,to_phone,kind,move_date,body,status) SELECT company_id,NULL,user_id,phone,'welcome',NULL,'test',$2 FROM public.staff_profiles WHERE company_id=$3 AND user_id=$1",[user,status,company]);
 await test('Crew confirmation: everyone who agreed gets one confirmation text, then never again',async()=>{
  assert.deepEqual(await due(),[[null,tA,'welcome']],'tA agreed earlier and has no confirmation yet; tB turned texts off');
  await logWelcome(tA);assert.deepEqual(await due(),[],'sent once')});
 await test('Crew confirmation: agreeing again after turning texts off sends a new one, and it comes before job texts',async()=>{
  await asUser(tA,'select public.set_my_job_texts($1,false)',[company]);assert.deepEqual(await due(),[]);
  await asUser(tA,'select public.set_my_job_texts($1,true)',[company]);
  const d=await due();assert.deepEqual(d[0],[null,tA,'welcome']);assert.equal(d.filter(x=>x[2]==='welcome').length,1)});
 await test('Crew confirmation: never after STOP; a failing number is tried at most 3 times; nothing while the switch is off',async()=>{
  await asUser(tB,'select public.set_my_job_texts($1,true)',[company]);
  assert.ok((await due()).some(x=>x[1]===tB&&x[2]==='welcome'));
  await db.query("select public.record_sms_test_reply($1,$2,'+14695550302','STOP','STOP')",[company,'SM'+'e'.repeat(32)]);
  assert.ok(!(await due()).some(x=>x[1]===tB),'STOP');
  await db.query("select public.record_sms_test_reply($1,$2,'+14695550302','START','START')",[company,'SM'+'f'.repeat(32)]);
  for(let i=0;i<3;i++)await logWelcome(tB,'failed');
  assert.ok(!(await due()).some(x=>x[1]===tB&&x[2]==='welcome'),'three failures: no more tries');
  await db.query("select public.configure_email_schedule($1,'crew_text',false,'https://abc.supabase.co/functions/v1/movers-customer-email','https://x.test/')",[company]);
  assert.deepEqual(await due(),[],'switch off')});
 await test('Crew confirmation: the log keeps confirmations job-free and job texts tied to a job',async()=>{
  await assert.rejects(db.query("INSERT INTO public.crew_texts(company_id,job_id,user_id,to_phone,kind,move_date,body) VALUES($1,NULL,$2,'+14695550301','assignment',NULL,'x')",[company,tA]),/crew_texts_job_shape/);
  await assert.rejects(db.query("INSERT INTO public.crew_texts(company_id,job_id,user_id,to_phone,kind,move_date,body) SELECT company_id,id,$2,'+14695550301','welcome',NULL,'x' FROM public.jobs WHERE company_id=$1 LIMIT 1",[company,tA]),/crew_texts_job_shape/)});
}
// Crew text timing (owner, 2026-12-11): quiet hours, and nothing after the report time
await db.exec(await readFile(new URL('../../supabase/migrations/20261212000000_crew_text_timing.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261212010000_crew_report_time.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261212010000_crew_report_time.sql',import.meta.url),'utf8'));
{
 const tC=uuid(1620),tD=uuid(1621),jPast=uuid(1630),jOk=uuid(1631),jEarly=uuid(1632),jLate=uuid(1633);
 await db.exec(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES('${tC}','text-c@example.test',now()),('${tD}','text-d@example.test',now());
  INSERT INTO public.company_members(company_id,user_id,display_name,role) VALUES('${company}','${tC}','Timing C','mover'),('${company}','${tD}','Timing D','mover');
  INSERT INTO public.staff_profiles(company_id,user_id,phone) VALUES('${company}','${tC}','+14695550303'),('${company}','${tD}','+14695550304');`);
 // Make the company's local hour H (a fixed-offset zone), so the checks do not depend on when they run.
 const localHour=async H=>{const u=(await db.query("select extract(hour from now() at time zone 'UTC')::int h")).rows[0].h;let k=H-u;if(k>14)k-=24;if(k<-12)k+=24;
  await db.exec(`UPDATE public.companies SET timezone='Etc/GMT${k>0?'-':'+'}${Math.abs(k)}' WHERE id='${company}'`);
  return (await db.query("select (now() at time zone c.timezone) t,to_char(now() at time zone c.timezone,'YYYY-MM-DD') d,to_char((now() at time zone c.timezone)::date+1,'YYYY-MM-DD') tomorrow from public.companies c where c.id=$1",[company])).rows[0]};
 const job=(id,name,date,time)=>db.query(`INSERT INTO public.jobs(id,company_id,customer_id,customer_name,move_date,arrival_time,pick_up_address,drop_off_address,move_type,status,crew_size,pricing_model,hourly_rate_cents,service_charge_cents,deposit_required_cents,quoted_total_cents) VALUES($1,$2,$3,$4,$5,$6,'1 A','2 B','residential','booked',2,'hourly',11000,12000,5000,34000)`,[id,company,customer,name,date,time]);
 const due=async()=>(await db.query('select job_id,user_id,kind from public.due_crew_texts(200) where user_id in ($1,$2) order by (kind=$3) desc,kind,job_id',[tC,tD,'welcome'])).rows.map(x=>[x.job_id,x.user_id,x.kind]);
 const logText=(job,user,kind)=>db.query("INSERT INTO public.crew_texts(company_id,job_id,user_id,to_phone,kind,move_date,arrival_time,body,status) SELECT j.company_id,j.id,$2,p.phone,$3,j.move_date,j.arrival_time,'test','queued' FROM public.jobs j JOIN public.staff_profiles p ON p.company_id=j.company_id AND p.user_id=$2 WHERE j.id=$1",[job,user,kind]);
 const logWelcome=user=>db.query("INSERT INTO public.crew_texts(company_id,job_id,user_id,to_phone,kind,move_date,body,status) SELECT company_id,NULL,user_id,phone,'welcome',NULL,'test','queued' FROM public.staff_profiles WHERE company_id=$2 AND user_id=$1",[user,company]);
 await db.query("select public.configure_email_schedule($1,'crew_text',true,'https://abc.supabase.co/functions/v1/movers-customer-email','https://x.test/')",[company]);
 await asUser(tC,'select public.set_my_job_texts($1,true)',[company]);await asUser(tD,'select public.set_my_job_texts($1,true)',[company]);
 await logWelcome(tC);await logWelcome(tD);
 await test('Crew text timing: no job text once the report time has passed; a later job the same day still gets one',async()=>{
  const now=await localHour(12);
  const at=m=>new Date(now.t.getTime()+m*60000).toTimeString().slice(0,5); // local wall-clock time, m minutes from now
  // Crew report 30 minutes before arrival: jPast arrives in 20 minutes (reported 10 minutes ago), jOk in 40 (reports in 10).
  await job(jPast,'Past Report',now.d,at(20));await job(jOk,'Ok Report',now.d,at(40));
  await db.exec(`INSERT INTO public.job_assignments VALUES('${company}','${jPast}','${tC}','Timing C'),('${company}','${jOk}','${tD}','Timing D')`);
  assert.deepEqual(await due(),[[jOk,tD,'assignment']],'jPast: crew reported 10 minutes ago');
  await logText(jOk,tD,'assignment');await logText(jPast,tC,'assignment');
  await db.query('delete from public.job_assignments where job_id in ($1,$2)',[jPast,jOk]);
  assert.deepEqual(await due(),[[jOk,tD,'removed']],'no "no longer on this job" text after the report time either');
  await logText(jOk,tD,'removed');assert.deepEqual(await due(),[]);
  await logText(jPast,tC,'removed'); // the later checks move the clock back to 7 AM, when jPast lies ahead again
 });
 await test('Crew text timing: 9 PM to 7 AM only jobs arriving before 9 AM are texted; the confirmation is never held',async()=>{
  const night=await localHour(23);
  await job(jEarly,'Early Job',night.tomorrow,'08:00');await job(jLate,'Late Job',night.tomorrow,'10:00');
  await db.exec(`INSERT INTO public.job_assignments VALUES('${company}','${jEarly}','${tC}','Timing C'),('${company}','${jLate}','${tD}','Timing D')`);
  assert.deepEqual(await due(),[[jEarly,tC,'assignment']],'jLate (arrival 10 AM) waits for the morning');
  await logText(jEarly,tC,'assignment');
  await asUser(tD,'select public.set_my_job_texts($1,false)',[company]);await asUser(tD,'select public.set_my_job_texts($1,true)',[company]);
  assert.deepEqual(await due(),[[null,tD,'welcome']],'agreeing at night: confirmation right away');await logWelcome(tD);
  const morning=await localHour(7);
  await db.query('update public.jobs set move_date=$2 where id=$1',[jLate,morning.d]);
  assert.deepEqual(await due(),[[jLate,tD,'assignment']],'7 AM: the held text goes out');
  await db.exec(`UPDATE public.companies SET timezone='America/Chicago' WHERE id='${company}'`)});
}
// Customer list A to Z with pages (owner, 2026-12-11)
await db.exec(await readFile(new URL('../../supabase/migrations/20261213000000_customer_list_pages.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261213000000_customer_list_pages.sql',import.meta.url),'utf8'));
await test('Customer list: A to Z by the name as shown, in pages that together cover everyone once',async()=>{
 const page=async(size,skip)=>(await asUser(owner,'select id,name,total_matches from public.search_customers($1,$2,$3,false,$4)',[company,'',size,skip])).rows;
 const all=await page(500,0);assert.ok(all.length>=3,'enough customers to page through');
 const key=n=>n.trim().toLowerCase();
 for(let i=1;i<all.length;i++)assert.ok(key(all[i-1].name)<=key(all[i].name),`${all[i-1].name} before ${all[i].name}`);
 const size=2,seen=[];for(let skip=0;skip<all.length;skip+=size){const p=await page(size,skip);assert.equal(Number(p[0].total_matches),all.length,'every page knows the total');seen.push(...p.map(x=>x.id))}
 assert.deepEqual(seen,all.map(x=>x.id),'pages in order, nobody twice, nobody missing');
 assert.equal((await page(size,all.length)).length,0,'past the last page: empty');
 assert.equal((await asUser(owner,'select count(*)::int n from public.search_customers($1,$2)',[company,''])).rows[0].n>0,true,'old two-argument calls still work')});
// Import contacts from a file inside the app (owner, 2026-12-11)
await db.exec(await readFile(new URL('../../supabase/migrations/20261213010000_contact_import.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../supabase/migrations/20261213010000_contact_import.sql',import.meta.url),'utf8'));
{
 const known=uuid(1700),knownSq=uuid(1701);
 await db.query(`INSERT INTO public.customers(id,company_id,name,phone,email,tags,office_notes) VALUES($1,$2,'Known Person','+14695550711',NULL,'{}','Gate code 4'),($3,$2,'Unnamed (Square 0001)',NULL,NULL,'{}',NULL)`,[known,company,knownSq]);
 await db.query(`UPDATE public.customers SET square_customer_id='SQ-KNOWN' WHERE id=$1`,[knownSq]);
 const run=(rows,dry=true,user=owner)=>asUser(user,'select public.import_contacts($1,$2,$3::jsonb,$4) v',[company,'leads.xlsx',JSON.stringify(rows),dry]).then(r=>r.rows[0].v);
 const rows=[
  {first_name:'Known',last_name:'Person',phone:'(469) 555-0711',email:'Known@Example.test',notes:'Gate code 4'},      // same phone: adds the email only
  {first_name:'Brand',last_name:'New',phone:'469.555.0712',tags:['vip','bogus'],referral_source:'yelp',notes:'Piano'}, // new
  {first_name:'Brand',phone:'4695550712',email:'brand@example.test'},                                                   // same as the row above: fills its email
  {first_name:'Sam',square_customer_id:'SQ-KNOWN',square_history:{transaction_count:2}},                              // Square ID: real name replaces "Unnamed", history added
  {notes:'nothing to identify'},                                                                                       // skipped
  {first_name:'Known',last_name:'Person',phone:'4695550711'}];                                                         // nothing new
 const count=async()=>(await db.query('select count(*)::int n from public.customers where company_id=$1',[company])).rows[0].n;
 let importId;
 await test('Contact import: office only (crew and other companies are refused); at most 5,000 rows',async()=>{
  await assert.rejects(run(rows,true,lead),/Office access/);await assert.rejects(run(rows,true,other),/Office access/);
  await assert.rejects(run([],true),/1 to 5,000/)});
 await test('Contact import: the preview counts exactly and changes nothing',async()=>{
  const before=await count();const p=await run(rows,true);
  assert.deepEqual([p.rows,p.added,p.updated,p.unchanged,p.skipped],[6,1,3,1,1]);assert.equal(p.import_id,undefined);
  assert.equal(await count(),before,'nothing saved');
  assert.equal((await db.query('select email from public.customers where id=$1',[known])).rows[0].email,null);
  assert.equal((await asUser(owner,'select count(*)::int n from public.list_contact_imports($1)',[company])).rows[0].n,0)});
 await test('Contact import: new people added, existing ones only get what they were missing, nothing overwritten',async()=>{
  const before=await count();const r=await run(rows,false);importId=r.import_id;
  assert.deepEqual([r.added,r.updated,r.unchanged,r.skipped],[1,3,1,1]);assert.equal(await count(),before+1);
  const k=(await db.query('select name,phone,email,office_notes,import_batch_id from public.customers where id=$1',[known])).rows[0];
  assert.deepEqual([k.name,k.phone,k.email,k.office_notes,k.import_batch_id],['Known Person','+14695550711','known@example.test','Gate code 4',null],'note already there; not marked as imported');
  const n=(await db.query("select name,phone,email,tags,referral_source,office_notes,needs_contact_info from public.customers where import_batch_id=$1",[importId])).rows;
  assert.deepEqual(n,[{name:'Brand New',phone:'+14695550712',email:'brand@example.test',tags:['vip'],referral_source:'yelp',office_notes:'Imported note: Piano',needs_contact_info:false}]);
  const s=(await db.query('select name,square_history from public.customers where id=$1',[knownSq])).rows[0];
  assert.equal(s.name,'Sam');assert.deepEqual(s.square_history,{transaction_count:2});
  const list=(await asUser(owner,'select file_name,added,updated,still_there::int from public.list_contact_imports($1)',[company])).rows;
  assert.deepEqual(list,[{file_name:'leads.xlsx',added:1,updated:3,still_there:1}]);
  assert.equal((await run(rows,true)).added,0,'importing the same file again adds nobody')});
 await test('Contact import: undo removes the people it added (not those with a move since), once',async()=>{
  await assert.rejects(asUser(lead,'select public.undo_contact_import($1,$2)',[company,importId]),/Office access/);
  const u=(await asUser(owner,'select public.undo_contact_import($1,$2) v',[company,importId])).rows[0].v;assert.deepEqual(u,{removed:1,kept:0});
  assert.equal((await db.query('select count(*)::int n from public.customers where import_batch_id=$1',[importId])).rows[0].n,0);
  assert.equal((await db.query('select email from public.customers where id=$1',[known])).rows[0].email,'known@example.test','filled gaps stay');
  await assert.rejects(asUser(owner,'select public.undo_contact_import($1,$2)',[company,importId]),/already undone/)});
}
console.log(checks.length+' database checks passed');await db.close();
