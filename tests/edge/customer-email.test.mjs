// movers-customer-email handler tests. Supabase and Resend are mocked; nothing is sent.
import {test,beforeEach} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';
import ts from '../../app/node_modules/typescript/lib/typescript.js';
const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEYS:'{"default":"public"}',SUPABASE_SECRET_KEYS:'{"default":"secret"}',RESEND_API_KEY:'re_test_only'};
globalThis.Deno={env:{get:n=>env[n]},serve:()=>{}};
const co='00000000-0000-4000-8000-000000000001',jobId='00000000-0000-4000-8000-000000000002',SITE='https://the-movers-login-dev.vercel.app';
const TERMS='Please remove any **JEWELRY**.\n**ALL ITEMS** inside the **REFRIGERATORS** must be removed.\n\n**NO REFUNDS AFTER THE SERVICES ARE RENDERED.**';
const sha=t=>createHash('sha256').update(t).digest('hex');
let s;
const baseJob={id:jobId,company_id:co,status:'booked',customer_id:'cust',customer_name:'Iris Faulk',move_date:'2026-11-30',arrival_time:'14:00:00',arrival_window_end:'15:00:00',pick_up_address:'8440 Grand Canyon Dr Plano, TX 75025',drop_off_address:'1210 W McDermott Dr Allen, TX 75013',crew_size:2,pricing_model:'hourly',hourly_rate_cents:11000,flat_rate_cents:null,service_charge_cents:12000,deposit_required_cents:5000,minimum_minutes:120,billing_increment_minutes:15};
beforeEach(()=>{s={role:'owner',active:true,job:{...baseJob},customer:{first_name:'Iris',last_name:'Faulk',name:'Iris Faulk',email:'iris@example.test',phone:'+14695550101'},
 stops:[{position:1,kind:'pickup',address:'8440 Grand Canyon Dr Plano, TX 75025',unit:null},{position:2,kind:'dropoff',address:'1210 W McDermott Dr Allen, TX 75013',unit:null}],
 lines:[],sends:[],deleted:[],inserted:{},links:[],due:[],soon:[],texts:[],suppressed:[],twilio:[],twilioFail:false,recentComplaints:0,rpcs:[],resendOk:true,pdfOk:true,assigned:false,docs:[]};env.RESEND_API_KEY='re_test_only';
 for(const k of ['TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_FROM_NUMBER','TWILIO_MESSAGING_SERVICE_SID'])delete env[k]});
const twilioOn=()=>Object.assign(env,{TWILIO_ACCOUNT_SID:'AC'+'a'.repeat(32),TWILIO_AUTH_TOKEN:'fake-test-only',TWILIO_FROM_NUMBER:'+14695551234'});
const rows=t=>(s.inserted[t]??=[]);
function builder(table){const st={op:'select',row:null,f:{},head:false};
 const many=()=>{if(st.op==='insert'){rows(table).push(st.row);if(table==='customer_feedback_links')s.links.push(st.row);if(table==='customer_photo_links')(s.photoLinks??=[]).push(st.row);if(table==='job_photos'&&s.photoInsertError)return {error:s.photoInsertError};return {error:null}}
  if(st.op==='delete'){s.deleted.push(st.f.id??st.f.token_hash);return {error:null}}
  if(st.head)return {count:table==='job_photos'?(st.since?(s.recentPhotos??0):(s.photoCount??0)):s.recentComplaints,error:null};
  if(st.op==='update'){s.updates=[...(s.updates??[]),{table,row:st.row}];return {error:null}}
  return {data:table==='job_stops'?s.stops:table==='job_line_items'?s.lines:table==='job_assignments'?(s.assigned?[{user_id:'office-user'}]:[]):table==='job_documents'?s.docs:table==='customer_texts'?(s.otw??[]):table==='sms_suppressions'?s.suppressed.map(p=>({phone:p,blocked:true})):[],error:null}};
 const one=()=>{if(st.op==='insert'){rows(table).push(st.row);return {data:{id:'proposal-'+rows(table).length},error:null}}
  switch(table){case 'company_members':return {data:{role:s.role,active:s.active},error:null};case 'jobs':return {data:s.job,error:null};case 'customers':return {data:s.customer,error:null};
   case 'company_settings':return {data:{proposal_terms:TERMS,load_terms:s.loadTerms??'',hourly_max_cents:s.hourlyMax??1000000},error:null};
   case 'customer_feedback_links':{const l=s.links.find(x=>x.token_hash===st.f.token_hash);return l?{data:l,error:null}:{data:null,error:{message:'none'}}}
   case 'customer_photo_links':{const l=(s.photoLinks??[]).find(x=>x.token_hash===st.f.token_hash);return {data:l??null,error:null}}}
  return {data:null,error:null}};
 const b={select(_c,o){if(o?.head)st.head=true;return b},eq(k,v){st.f[k]=v;return b},gte(){st.since=true;return b},maybeSingle:async()=>one(),order(){return b},limit(){return b},insert(r){st.op='insert';st.row=r;return b},update(r){st.op='update';st.row=r;return b},delete(){st.op='delete';return b},
  single:async()=>one(),then(res,rej){return Promise.resolve(many()).then(res,rej)}};return b}
globalThis.__emailCreateClient=()=>({storage:{from:bucket=>({download:async p=>bucket==='job-photos'?(s.photoBytes?{data:new Blob([s.photoBytes]),error:null}:{data:null,error:{message:'not found'}}):p==='missing.pdf'?{data:null,error:{message:'not found'}}:{data:new Blob([new Uint8Array(3000).fill(37)]),error:null},
  createSignedUploadUrl:async p=>{(s.slots??=[]).push(p);return {data:{token:'upload-token',path:p},error:null}},remove:async ps=>{(s.removed??=[]).push(...ps);return {data:[],error:null}}})},auth:{getUser:async t=>t==='bad'?{data:{user:null},error:{message:'bad'}}:{data:{user:{id:'office-user'}},error:null}},from:builder,
 rpc:async(name,args)=>{s.rpcs.push([name,args]);if(name==='cron_secret_ok')return {data:args.secret==='cron-secret',error:null};if(name==='due_review_jobs')return {data:s.due,error:null};if(name==='due_reminder_jobs')return {data:s.soon,error:null};if(name==='due_reminder_texts')return {data:s.texts,error:null};if(name==='due_crew_texts')return {data:s.crewDue??[],error:null};if(name==='finish_crew_text')return {data:null,error:null};if(name==='finish_customer_text')return {data:null,error:null};if(name==='reply_target')return {data:s.target,error:null};if(name==='due_truck_alerts')return {data:s.truckAlerts??[],error:null};if(name==='square_job_info')return {data:s.payInfo??{status:s.job.status,bill:{balance_cents:0,paid_cents:41250,deposit_paid_cents:0,subtotal_cents:41250}},error:null};if(name==='configure_email_schedule')return {data:'scheduled',error:null};return {data:null,error:{message:'unknown'}}}});
globalThis.fetch=async(url,opts)=>{
 if(String(url).startsWith('https://api.twilio.com/')){s.twilio.push({url:String(url),form:new URLSearchParams(String(opts.body)),auth:opts.headers.Authorization});
  return new Response(JSON.stringify(s.twilioFail?{code:21610,message:'unsubscribed'}:{sid:'SM'+'e'.repeat(32),status:'queued'}),{status:s.twilioFail?400:201})}
 if(['/docs/rights-and-responsibilities.pdf','/docs/limitation-of-liability.pdf','/docs/pre-move-checklist.pdf'].some(p=>String(url).endsWith(p)))return s.pdfOk&&!String(url).endsWith(s.pdfMissing??'#')?new Response(new Uint8Array(5000).fill(37)):new Response('missing',{status:404});
 s.sends.push({url,body:JSON.parse(opts.body),auth:opts.headers.Authorization});return new Response(JSON.stringify(s.resendOk?{id:'email_123'}:{message:'Domain not verified'}),{status:s.resendOk?200:403})};
let source=await readFile(new URL('../../supabase/functions/movers-customer-email/index.ts',import.meta.url),'utf8');
source=source.replace(/import \{createClient\} from '[^']+';/,"const createClient=(...args:any[])=>globalThis.__emailCreateClient(...args);");
const fn=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64'));
const call=(body={},headers={})=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{Authorization:'Bearer t',Origin:SITE,...headers},body:JSON.stringify({company_id:co,job_id:jobId,reason:'booked',...body})}));
test('Office only; crew and other websites are refused before anything is sent',async()=>{s.role='crew_leader';assert.equal((await call()).status,403);s.role='owner';assert.equal((await call({},{Origin:'https://evil.test'})).status,403);assert.equal((await call({},{Authorization:''})).status,401);assert.equal((await call({},{Authorization:'Bearer bad'})).status,401);assert.equal(s.sends.length,0)});
test('Clear message when the email service is not set up or the customer has no email',async()=>{delete env.RESEND_API_KEY;assert.match((await (await call()).json()).error,/not set up yet/);env.RESEND_API_KEY='re_test_only';s.customer.email='';const r=await call();assert.equal(r.status,400);assert.match((await r.json()).error,/no email address/);assert.equal(s.sends.length,0)});
test('Window and money formats match the owner\'s email',()=>{assert.equal(fn.shortWindow('14:00:00','15:00:00'),'2-3PM');assert.equal(fn.shortWindow('11:00','13:00'),'11AM-1PM');assert.equal(fn.shortWindow('08:30','09:30'),'8:30-9:30AM');assert.equal(fn.shortWindow('14:00',null),'2PM');assert.equal(fn.mdy('2026-11-30'),'11/30/2026');assert.equal(fn.dollars(5000,true),'$50.00');assert.equal(fn.dollars(11000),'$110')});
test('A booked job gets the full Written Proposal: details, terms, I-agree link and the TxDMV PDF',async()=>{const r=await call();assert.equal(r.status,200);const m=s.sends[0].body;
 assert.equal(m.subject,'Written Proposal');assert.deepEqual(m.to,['iris@example.test']);assert.equal(m.reply_to,'move@themoverz.com');
 for(const t of ['This is a written proposal for <b>IRIS FAULK</b> provided by <b>THE MOVERS</b>','<b>MOVE DATE &amp; ARRIVAL WINDOW- 11/30/2026 @ 2-3PM</b>','<b>PICK-UP LOCATION- 8440 GRAND CANYON DR PLANO, TX 75025</b>','<b>DROP-OFF LOCATION- 1210 W MCDERMOTT DR ALLEN, TX 75013</b>','<b>2-MAN</b> crew @ <b>$110/HR</b> plus a <b>$120 SERVICE CHARGE</b>. A <b>2-HOUR</b> minimum is required, any additional time will be billed in <b>15-MINUTE</b> increments. <b>DEPOSIT REQUIRED-$50.00</b>','<b>***</b> Please remove any <b>JEWELRY</b>.','<b>NO REFUNDS AFTER THE SERVICES ARE RENDERED.</b>','I have read and agree to the terms','On the next page you can also choose to get <b>text reminders</b> about your move (optional).','THANK YOU FOR CHOOSING THE MOVERS','Our Faith Can Move Mountains','7700 Windrose Ave #G300, Plano, TX 75024',SITE+'/brand/email-proposal.jpg'])assert.ok(m.html.includes(t),t);
 assert.deepEqual(m.attachments.map(a=>a.filename),['rights&responsibilities.pdf','The-Movers-Limitation-of-Liability.pdf']);assert.ok(m.attachments.every(a=>a.content.length>1000));
 assert.ok(m.html.includes('<b>ATTACHED-</b> The TX DMV'),'the email says what is attached');assert.ok(m.html.includes('<b>HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY</b> (Terms &amp; Conditions)'));
 const link=m.html.match(/href="([^"]+\?agree=([A-Za-z0-9_-]+))"/);assert.ok(link&&link[1].startsWith(SITE+'/?agree='));
 assert.equal(rows('job_proposals').length,1);assert.equal(rows('job_proposals')[0].token_hash,createHash('sha256').update(link[2]).digest('hex'),'only the hash is stored');assert.ok(!JSON.stringify(rows('job_proposals')[0]).includes(link[2]));
 assert.equal(rows('job_proposals')[0].content.terms[2],'','blank line kept between groups');assert.equal(rows('customer_emails')[0].kind,'proposal')});
test('After a date change the subject and first line say it is updated',async()=>{await call({reason:'date_changed'});const m=s.sends[0].body;assert.equal(m.subject,'Updated Written Proposal');assert.match(m.html,/THIS IS AN UPDATED WRITTEN PROPOSAL/)});
test('Estimates get the short email: no terms, no PDF, no agreement link',async()=>{s.job.status='estimate';await call({reason:'manual'});const m=s.sends[0].body;assert.equal(m.subject,'Moving Estimate from The Movers');assert.match(m.html,/This is a moving estimate for <b>IRIS FAULK<\/b>/);assert.match(m.html,/DEPOSIT REQUIRED-\$50.00/);assert.ok(!m.html.includes('JEWELRY'));assert.equal(m.attachments,undefined);assert.ok(!m.html.includes('?agree='));assert.equal(rows('job_proposals').length,0);assert.ok(m.html.includes(SITE+'/brand/email-estimate.jpg'));s.job.status='cancelled';assert.equal((await call()).status,400)});
test('Flat rate, extra stops, one-address jobs and add-ons',async()=>{Object.assign(s.job,{pricing_model:'flat',flat_rate_cents:65000,crew_size:3});s.stops.splice(1,0,{position:2,kind:'pickup',address:'5 Storage Ln',unit:'B12'});s.lines=[{name:'Upright piano',quantity:1,total_cents:25000}];await call();let h=s.sends[0].body.html;
 for(const t of ['<b>3-MAN</b> crew for a <b>FLAT RATE OF $650</b>','PICK-UP LOCATION 1- 8440','PICK-UP LOCATION 2- 5 STORAGE LN, UNIT B12','<b>DROP-OFF LOCATION- 1210','<b>ADDITIONAL ITEMS-</b> 1 UPRIGHT PIANO ($250)'])assert.ok(h.includes(t),t);
 s.stops=[{position:1,kind:'pickup',address:'1 Elm St',unit:null}];await call();h=s.sends[1].body.html;assert.ok(h.includes('<b>LOCATION- 1 ELM ST</b>'));
 s.job.arrival_time=null;await call();assert.ok(s.sends[2].body.html.includes('MOVE DATE- 11/30/2026 (ARRIVAL WINDOW TO BE CONFIRMED)'))});
test('Nothing is sent without both PDFs; a failed send removes its proposal and is logged',async()=>{s.pdfOk=false;const r=await call();assert.equal(r.status,502);assert.equal(s.sends.length,0);
 s.pdfOk=true;s.pdfMissing='/docs/limitation-of-liability.pdf';const r2=await call();assert.equal(r2.status,502);assert.match((await r2.json()).error,/Limitation of Liability PDF/);assert.equal(s.sends.length,0);delete s.pdfMissing;s.pdfOk=true;s.resendOk=false;assert.equal((await call()).status,502);assert.equal(s.deleted.at(-1),'proposal-1');assert.equal(s.deleted.length,2,'the photo link is removed too');assert.equal(rows('customer_emails').at(-1).status,'failed');assert.match(rows('customer_emails').at(-1).error,/Domain not verified/)});
test('Customer-provided text is escaped in the email',async()=>{s.customer.first_name='<script>alert(1)</script>';s.stops[0].address='1 Elm <b>St</b>';await call();const h=s.sends[0].body.html;assert.ok(!h.includes('<script>'));assert.ok(h.includes('&lt;B&gt;'))});
test('The unit goes right after the street, before the city',()=>{assert.equal(fn.withUnit('8888 Mermaid Ave, Dallas, TX 75201','1328'),'8888 MERMAID AVE, UNIT 1328, DALLAS, TX 75201');assert.equal(fn.withUnit('8888 Mermaid Ave, Dallas, TX 75201, USA','Apt 1328'),'8888 MERMAID AVE, UNIT 1328, DALLAS, TX 75201, USA');assert.equal(fn.withUnit('8888 Mermaid Ave Unit 1328, Dallas, TX 75201','1328'),'8888 MERMAID AVE UNIT 1328, DALLAS, TX 75201','not repeated');assert.equal(fn.withUnit('8440 Grand Canyon Dr Plano, TX 75025','12'),'8440 GRAND CANYON DR PLANO, TX 75025, UNIT 12');assert.equal(fn.withUnit('1 Elm St, Plano, TX',null),'1 ELM ST, PLANO, TX')});
const reviewEmail=async()=>{s.job.status='completed';const r=await call({reason:'manual'});assert.equal(r.status,200);return s.sends.at(-1).body};
test('Thank-you email: problem button first, then all four review links for everyone; opted-out customers are skipped',async()=>{const m=await reviewEmail();assert.equal(m.subject,'Thank you for moving with The Movers!');
 for(const t of [SITE+'/brand/email-review.jpg','Hi Iris,','for your move on <b>11/30/2026</b>','Questions or concerns regarding your move?','Please tell us first. We read every message and will do our best to make it right.','Click to message us directly','https://g.page/r/CU84UO3dB-NqEBM/review','https://www.facebook.com/themoverstx/reviews','https://www.yelp.com/biz/the-movers-plano?osq=the+movers&amp;override_cta=Get+pricing+%26+availability','https://writeyour.review/3X7jWr2','Review us on Google','Review us on BBB'])assert.ok(m.html.includes(t),t);
 assert.ok(m.html.indexOf('Click to message us directly')<m.html.indexOf('Review us on Google'),'problem button comes first');
 const link=m.html.match(/href="([^"]+\?problem=([A-Za-z0-9_-]+))"/);assert.ok(link&&link[1].startsWith(SITE+'/?problem='));assert.equal(s.links[0].token_hash,sha(link[2]),'only the hash is stored');
 assert.equal(m.attachments,undefined);assert.equal(rows('customer_emails')[0].kind,'review');assert.match(m.text,/Review us on Yelp: https:\/\/www\.yelp\.com/);assert.match(m.text,/\?problem=/);
 s.customer.email_opt_out=true;const r2=await call({reason:'manual'});assert.equal(r2.status,400);assert.match((await r2.json()).error,/opt-out/);assert.equal(s.sends.length,1)});
const problem=(body,headers={})=>call({mode:'problem',company_id:undefined,job_id:undefined,...body},{Authorization:'',...headers});
test('A customer problem report is saved and emailed to the office, with the customer as reply-to',async()=>{const m=await reviewEmail();const token=m.html.match(/\?problem=([A-Za-z0-9_-]+)/)[1];s.sends=[];
 const r=await problem({token,message:'The <b>dresser</b> got scratched.',phone:'469-555-0101'});assert.equal(r.status,200);
 const c=rows('job_complaints')[0];assert.deepEqual([c.company_id,c.job_id,c.customer_name,c.message,c.contact_phone],[co,jobId,'Iris Faulk','The <b>dresser</b> got scratched.','469-555-0101']);
 const e=s.sends[0].body;assert.deepEqual(e.to,['move@themoverz.com']);assert.equal(e.reply_to,'iris@example.test');assert.match(e.subject,/Customer message: Iris Faulk \(move 11\/30\/2026\)/);assert.ok(e.html.includes('The &lt;b&gt;dresser&lt;/b&gt; got scratched.'));assert.ok(!e.html.includes('<b>dresser'))});
test('Problem reports: bad links, empty messages, floods and other websites are refused',async()=>{const m=await reviewEmail();const token=m.html.match(/\?problem=([A-Za-z0-9_-]+)/)[1];
 assert.equal((await problem({token:'X'.repeat(43),message:'help please'})).status,400);assert.equal((await problem({token:'short',message:'help please'})).status,400);
 assert.equal((await problem({token,message:'  '})).status,400);assert.equal((await problem({token,message:'x'.repeat(5001)})).status,400);
 assert.equal((await problem({token,message:'help please'},{Origin:'https://evil.test'})).status,403);
 s.recentComplaints=5;assert.equal((await problem({token,message:'help please'})).status,429);assert.equal(rows('job_complaints').length,0)});
test('Automatic run: only with the scheduler secret; sends each due thank-you email',async()=>{s.job.status='completed';s.due=[{company_id:co,job_id:jobId}];
 const auto=h=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json',...h},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.equal((await auto({})).status,403);assert.equal((await auto({'x-movers-cron':'wrong'})).status,403);assert.equal(s.sends.length,0);
 const r=await auto({'x-movers-cron':'cron-secret'});assert.deepEqual(await r.json(),{ok:true,sent:1,failed:0});const l=rows('customer_emails')[0];assert.deepEqual([l.kind,l.reason,l.sent_by],['review','auto_24h',null]);assert.ok(s.sends[0].body.html.includes(SITE+'/?problem='))});
test('Turning the automatic emails on is office-only and registers this function and site',async()=>{s.role='crew_leader';assert.equal((await call({mode:'schedule',enabled:true})).status,403);s.role='owner';const r=await call({mode:'schedule',enabled:true});assert.equal(r.status,200);
 const [,a]=s.rpcs.find(x=>x[0]==='configure_email_schedule');assert.deepEqual(a,{target_company:co,which:'review',enabled:true,function_url:'https://example.supabase.co/functions/v1/movers-customer-email',site:SITE+'/'});
 await call({mode:'schedule',which:'premove',enabled:true});assert.equal(s.rpcs.filter(x=>x[0]==='configure_email_schedule').at(-1)[1].which,'premove','the day-before switch')});
const reminder=()=>call({kind:'reminder',reason:'manual'});
test('Day-before reminder: banner picture, move details, the checklist in the email AND as a PDF; booked jobs only',async()=>{
 s.lines=[{name:'Upright piano',quantity:1,total_cents:25000}];const r=await reminder();assert.equal(r.status,200);const m=s.sends[0].body;
 assert.equal(m.subject,'Your move is coming up! Getting ready checklist');assert.deepEqual(m.to,['iris@example.test']);
 assert.ok(!/tomorrow/i.test(m.html+m.text+m.subject),'the date, never "tomorrow" (same-day jobs)');
 for(const t of [SITE+'/brand/email-reminder-v2.png','Hi Iris,','is on <b>Monday, November 30</b>','See you soon!','<b>MOVE DATE &amp; ARRIVAL WINDOW- 11/30/2026 @ 2-3PM</b>','<b>PICK-UP LOCATION- 8440 GRAND CANYON DR PLANO, TX 75025</b>','<b>DROP-OFF LOCATION- 1210 W MCDERMOTT DR ALLEN, TX 75013</b>',
  'GETTING READY FOR YOUR MOVE','<b>Parking for our truck.</b>','<b>Children and pets.</b>','jewelry, cash, watches, guns, perfume and glass items','<b>Refrigerators.</b>','<b>Grills.</b>','customers are not allowed inside our moving trucks','also attached as a PDF','469-200-6699','7700 Windrose Ave #G300'])assert.ok(m.html.includes(t),t);
 assert.ok(!m.html.includes('$110')&&!m.html.includes('DEPOSIT')&&!m.html.includes('UPRIGHT PIANO'),'no prices in the reminder');
 assert.ok(!m.html.includes('?agree='),'no agreement link');
 assert.deepEqual(m.attachments.map(a=>a.filename),['The-Movers-Pre-Move-Checklist.pdf']);assert.match(m.text,/1\. Parking for our truck\./);
 assert.equal(rows('customer_emails')[0].kind,'reminder');assert.equal(rows('job_proposals').length,0,'not a new proposal');
 s.job.status='estimate';const e=await reminder();assert.equal(e.status,400);assert.match((await e.json()).error,/booked jobs only/)});
test('Day-before reminder goes to customers who opted out of marketing emails (it is about their booked move); nothing is sent without the PDF',async()=>{
 s.customer.email_opt_out=true;assert.equal((await reminder()).status,200);s.pdfMissing='/docs/pre-move-checklist.pdf';const r=await reminder();assert.equal(r.status,502);assert.match((await r.json()).error,/checklist PDF/);assert.equal(s.sends.length,1)});
test('Automatic run sends due day-before reminders as well as thank-you emails',async()=>{s.soon=[{company_id:co,job_id:jobId}];
 const r=await fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json','x-movers-cron':'cron-secret'},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.deepEqual(await r.json(),{ok:true,sent:1,failed:0});const l=rows('customer_emails')[0];assert.deepEqual([l.kind,l.reason,l.sent_by],['reminder','auto_day_before',null])});
const workOrder=()=>call({mode:'work_order',reason:undefined});
test('Signed work order: the job’s crew leader or the office emails the saved PDF to the customer',async()=>{s.job.status='completed';s.docs=[{object_path:'co/job/user/work-order.pdf'}];
 s.role='mover';assert.equal((await workOrder()).status,403);s.role='crew_leader';s.assigned=false;assert.equal((await workOrder()).status,403,'not their job');s.assigned=true;
 const r=await workOrder();assert.equal(r.status,200);const m=s.sends[0].body;assert.deepEqual(m.to,['iris@example.test']);assert.equal(m.reply_to,'move@themoverz.com');assert.match(m.subject,/Your signed work order – The Movers \(move 11\/30\/2026\)/);
 assert.equal(m.attachments[0].filename,'The-Movers-work-order-11-30-2026.pdf');assert.ok(m.attachments[0].content.length>1000);assert.match(m.html,/Hi Iris,/);assert.equal(rows('customer_emails')[0].kind,'work_order');
 assert.ok(m.html.includes(SITE+'/brand/email-work-order.jpg'),'its own "move complete" banner');assert.ok(!m.html.includes('email-proposal.jpg'),'not the proposal banner');
 s.role='owner';s.assigned=false;assert.equal((await workOrder()).status,200,'office can resend')});
test('Work order email: nothing saved yet, or no customer email, gives a clear message',async()=>{s.role='owner';s.docs=[];s.job.status='completed';let r=await workOrder();assert.equal(r.status,400);assert.match((await r.json()).error,/Save the signed work order first/);
 s.docs=[{object_path:'missing.pdf'}];assert.equal((await workOrder()).status,502);s.docs=[{object_path:'x.pdf'}];s.customer.email='';r=await workOrder();assert.equal(r.status,400);assert.match((await r.json()).error,/no email address/);assert.equal(s.sends.length,0)});
// ---- Day-before TEXT (Twilio mocked; nothing is sent)
const textNow=()=>call({channel:'text',kind:'reminder',reason:'manual'});
test('Day-before text: the owner\'s wording, plain characters, never more than 2 Twilio segments',()=>{
 const t=fn.buildReminderText({move_date:'2026-12-03',arrival_time:'14:00:00',arrival_window_end:'15:00:00'});
 assert.equal(t,'The Movers: Your move is Thu 12/03, arrival 2-3PM. Please: clear parking for our truck; keep kids & pets safe; remove jewelry, cash, watches, guns, perfume & glass from dressers; empty fridge & grill grease tray. Checklist in your email. Questions? 469-200-6699. Reply STOP to opt out');
 assert.deepEqual(fn.smsSegments(t),{plain:true,chars:284,segments:2});assert.ok(!/tomorrow/i.test(t),'no "tomorrow" (same-day jobs)');
 for(const [a,b] of [['11:30','12:30'],['10:30','11:30'],[null,null],['08:00',null]]){const x=fn.buildReminderText({move_date:'2026-12-30',arrival_time:a,arrival_window_end:b});const m=fn.smsSegments(x);assert.ok(m.plain&&m.segments<=2,`${a}-${b}: ${m.chars} chars`)}
 assert.match(fn.buildReminderText({move_date:'2026-12-30',arrival_time:null,arrival_window_end:null}),/arrival TBD\./);
 assert.deepEqual(fn.smsSegments('Café ’quote’'),{plain:false,chars:12,segments:1},'a curly quote would switch to Unicode');
 assert.equal(fn.smsSegments('x'.repeat(161)).segments,2)});
test('Day-before text: needs Twilio set up, a valid phone, texting permission, and no STOP',async()=>{
 s.customer.sms_consent_at='2026-12-01T10:00:00Z';
 let r=await textNow();assert.equal(r.status,503);assert.match((await r.json()).error,/Texting is not set up/);
 twilioOn();s.customer.phone='555';r=await textNow();assert.equal(r.status,400);assert.match((await r.json()).error,/no valid mobile number/);
 s.customer.phone='+14695550101';s.customer.sms_consent_at=null;r=await textNow();assert.equal(r.status,400);assert.match((await r.json()).error,/agreed to texts/);
 s.customer.sms_consent_at='2026-12-01T10:00:00Z';s.suppressed=['+14695550101'];r=await textNow();assert.equal(r.status,400);assert.match((await r.json()).error,/replied STOP/);
 s.suppressed=[];s.job.status='estimate';r=await textNow();assert.equal(r.status,400);assert.match((await r.json()).error,/booked jobs only/);
 assert.equal(s.twilio.length,0,'nothing went to Twilio')});
test('Day-before text: sent through Twilio with a delivery callback, and logged',async()=>{
 twilioOn();s.customer.sms_consent_at='2026-12-01T10:00:00Z';const r=await textNow();assert.equal(r.status,200);const out=await r.json();assert.equal(out.segments,2);
 const [t]=s.twilio;assert.match(t.url,/\/Accounts\/ACa{32}\/Messages\.json$/);assert.equal(t.form.get('To'),'+14695550101');assert.equal(t.form.get('From'),'+14695551234');
 assert.match(t.form.get('Body'),/^The Movers: Your move is Mon 11\/30, arrival 2-3PM\./);assert.match(t.form.get('StatusCallback'),/movers-sms-webhook\?text_id=proposal-1$/);
 const log=rows('customer_texts')[0];assert.deepEqual([log.kind,log.reason,log.to_phone,log.sent_by],['reminder','manual','+14695550101','office-user']);
 assert.deepEqual(s.rpcs.find(x=>x[0]==='finish_customer_text')[1].new_status,'queued');assert.equal(s.sends.length,0,'no email');
 s.twilioFail=true;const f=await textNow();assert.equal(f.status,502);assert.match((await f.json()).error,/21610/);assert.equal(s.rpcs.filter(x=>x[0]==='finish_customer_text').at(-1)[1].new_status,'failed')});
test('Automatic run sends due texts only when Twilio is set up; the text switch cannot be turned on without it',async()=>{
 s.texts=[{company_id:co,job_id:jobId}];s.customer.sms_consent_at='2026-12-01T10:00:00Z';
 const auto=()=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json','x-movers-cron':'cron-secret'},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.deepEqual(await (await auto()).json(),{ok:true,sent:0,failed:0});assert.equal(s.twilio.length,0);
 const off=await call({mode:'schedule',which:'premove_text',enabled:true});assert.equal(off.status,503);
 twilioOn();assert.deepEqual(await (await auto()).json(),{ok:true,sent:1,failed:0});assert.equal(rows('customer_texts')[0].reason,'auto_day_before');
 assert.equal((await call({mode:'schedule',which:'premove_text',enabled:true})).status,200)});

// ---- "On the way" text (owner request 2026-12-05; Twilio mocked, nothing is sent)
const todayChicago=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const onTheWay=(eta=30)=>call({mode:'on_the_way',eta_minutes:eta,reason:undefined});
const otwReady=()=>{twilioOn();s.job.move_date=todayChicago();s.customer.sms_consent_at='2026-12-01T10:00:00Z';s.role='crew_leader';s.assigned=true};
test('On the way: wording is one plain text segment, with the first name when it fits',()=>{
 assert.equal(fn.buildOnTheWayText('Iris',30),'The Movers: Hi Iris! Your moving crew is on the way and should arrive in about 30 minutes. Questions? 469-200-6699. Reply STOP to opt out');
 assert.match(fn.buildOnTheWayText('Iris',60),/about 1 hour\./);assert.match(fn.buildOnTheWayText('Iris',90),/about 1 1\/2 hours\./);
 for(const n of ['','José','Mary-Kate O\'Neil','A'.repeat(40)]){const t=fn.buildOnTheWayText(n,45);const m=fn.smsSegments(t);assert.ok(m.plain&&m.segments===1,n+': '+t)}
 assert.match(fn.buildOnTheWayText('José',15),/^The Movers: Hi! /,'an accent would switch to Unicode, so no name')});
test('On the way: only the job’s crew leader or the office; booked, today, with texting permission and no STOP',async()=>{
 otwReady();s.role='mover';assert.equal((await onTheWay()).status,403);s.role='crew_leader';s.assigned=false;assert.equal((await onTheWay()).status,403,'not their job');s.assigned=true;
 let r=await onTheWay(20);assert.equal(r.status,400);assert.match((await r.json()).error,/how many minutes/);
 s.job.move_date='2020-01-01';r=await onTheWay();assert.equal(r.status,400);assert.match((await r.json()).error,/isn’t today/);s.job.move_date=todayChicago();
 s.job.status='in_progress';r=await onTheWay();assert.match((await r.json()).error,/haven’t started/);s.job.status='booked';
 s.customer.sms_consent_at=null;r=await onTheWay();assert.equal(r.status,400);assert.match((await r.json()).error,/agreed to texts.*call the customer instead/);s.customer.sms_consent_at='2026-12-01T10:00:00Z';
 s.suppressed=['+14695550101'];r=await onTheWay();assert.match((await r.json()).error,/replied STOP/);s.suppressed=[];
 delete env.TWILIO_ACCOUNT_SID;r=await onTheWay();assert.equal(r.status,503);assert.equal(s.twilio.length,0,'nothing went to Twilio')});
test('On the way: sent and logged with the minutes; no repeat within 10 minutes; at most 3 per move',async()=>{
 otwReady();let r=await onTheWay(45);assert.equal(r.status,200);const out=await r.json();assert.equal(out.segments,1);
 assert.match(s.twilio[0].form.get('Body'),/^The Movers: Hi Iris! Your moving crew is on the way and should arrive in about 45 minutes\./);
 const log=rows('customer_texts')[0];assert.deepEqual([log.kind,log.reason,log.eta_minutes,log.sent_by,log.to_phone],['on_the_way','crew',45,'office-user','+14695550101']);
 s.otw=[{created_at:new Date(Date.now()-3*60000).toISOString(),status:'delivered'}];r=await onTheWay();assert.equal(r.status,409);assert.match((await r.json()).error,/Already texted at .*10 minutes/);
 s.otw=[{created_at:new Date(Date.now()-3*60000).toISOString(),status:'failed'}];assert.equal((await onTheWay()).status,200,'a failed text does not block a retry');
 s.otw=[1,2,3].map(h=>({created_at:new Date(Date.now()-h*3600000).toISOString(),status:'delivered'}));r=await onTheWay();assert.equal(r.status,409);assert.match((await r.json()).error,/3 times/);
 s.otw=[];s.role='owner';s.assigned=false;assert.equal((await onTheWay()).status,200,'the office can send it too')});

// ---- Office replies from the Messages page (owner request 2026-12-06; Twilio mocked)
const replyTo=(body,phone='+14695550101')=>call({mode:'reply',phone,body,job_id:undefined,reason:undefined});
test('Office reply: office only, never after STOP, only to customers who agreed or texted lately',async()=>{
 twilioOn();s.target={stopped:false,can_reply:true,customer:{id:'cust'},job:{id:jobId}};
 s.role='crew_leader';assert.equal((await replyTo('Hi')).status,403);s.role='owner';
 s.target={...s.target,stopped:true,can_reply:false};let r=await replyTo('Hi');assert.equal(r.status,400);assert.match((await r.json()).error,/replied STOP/);
 s.target={...s.target,stopped:false,can_reply:false};r=await replyTo('Hi');assert.match((await r.json()).error,/hasn’t agreed to texts/);
 s.target={...s.target,can_reply:true};r=await replyTo('   ');assert.match((await r.json()).error,/Type a message/);
 r=await replyTo('x'.repeat(481));assert.match((await r.json()).error,/shorter/);
 assert.equal((await replyTo('Hi','555')).status,400);assert.equal(s.twilio.length,0,'nothing went to Twilio')});
test('Office reply: sent as plain text, logged with who sent it and the customer’s job; daily limit',async()=>{
 twilioOn();s.target={stopped:false,can_reply:true,customer:{id:'cust'},job:{id:jobId}};
 const r=await replyTo('Sure — we’ll be there at 9… “see you”');assert.equal(r.status,200);
 assert.equal(s.twilio[0].form.get('Body'),'Sure - we\'ll be there at 9... "see you"');assert.equal(fn.smsSegments(s.twilio[0].form.get('Body')).plain,true);
 const log=rows('customer_texts')[0];assert.deepEqual([log.kind,log.reason,log.job_id,log.customer_id,log.sent_by,log.eta_minutes],['office','office',jobId,'cust','office-user',undefined]);
 s.target={...s.target,customer:null,job:null};await replyTo('Hello');assert.equal(rows('customer_texts')[1].job_id,null,'a number with no job is fine');
 s.otw=Array.from({length:40},()=>({id:'x'}));const lim=await replyTo('Again');assert.equal(lim.status,429)});

// ---- Office alert: booked jobs without a truck, under 24 hours away (owner request 2026-12-07)
test('Truck alert: one email to the office listing the jobs; remembered so each job alerts once; has its own switch',async()=>{
 s.truckAlerts=[{company_id:co,job_id:'j1',customer_name:'Daddy Shark',move_date:'2026-12-08',arrival_time:'08:00:00',arrival_window_end:'09:00:00'},{company_id:co,job_id:'j2',customer_name:'Iris Faulk',move_date:'2026-12-08',arrival_time:null,arrival_window_end:null}];
 const auto=()=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json','x-movers-cron':'cron-secret'},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.deepEqual(await (await auto()).json(),{ok:true,sent:1,failed:0});
 const m=s.sends.at(-1).body;assert.equal(m.subject,'Truck needed: 2 jobs start within 24 hours');assert.deepEqual(m.to,['move@themoverz.com']);
 for(const t of ['no truck yet','Daddy Shark · Tue, Dec 8 · arrival 8-9AM','Iris Faulk · Tue, Dec 8 · arrival not set','Open The Movers app to assign a truck',SITE+'/'])assert.ok(m.html.includes(t),t);
 assert.deepEqual(rows('truck_alerts')[0].map(r=>[r.job_id,r.move_date]),[['j1','2026-12-08'],['j2','2026-12-08']],'remembered: no repeat');
 assert.equal(fn.buildTruckAlert([s.truckAlerts[0]],SITE+'/').subject,'Truck needed: 1 job starts within 24 hours');
 s.resendOk=false;s.inserted={};assert.deepEqual(await (await auto()).json(),{ok:true,sent:0,failed:1});assert.equal(rows('truck_alerts').length,0,'not remembered when the email failed (tries again)');
 s.resendOk=true;s.truckAlerts=[];const r=await call({mode:'schedule',which:'truck_alert',enabled:true});assert.equal(r.status,200);
 assert.equal(s.rpcs.find(x=>x[0]==='configure_email_schedule'&&x[1].which==='truck_alert')[1].enabled,true)});

// ---- Receipt safety (owner request 2026-12-07): never send the work order before the money is in
test('Work order email is refused unless the move is finished and paid in full',async()=>{
 s.job.status='completed';s.docs=[{object_path:'co/job/user/work-order.pdf'}];s.role='owner';
 const bill=(b)=>({status:'completed',bill:{balance_cents:0,paid_cents:0,deposit_paid_cents:0,subtotal_cents:43000,...b}});
 s.payInfo=bill({balance_cents:38000,deposit_paid_cents:5000});let r=await workOrder();assert.equal(r.status,400);assert.match((await r.json()).error,/Not paid in full: \$380\.00 is still due/);
 s.payInfo=bill({});r=await workOrder();assert.match((await r.json()).error,/No payment is recorded/);
 s.payInfo={...bill({paid_cents:43000}),status:'booked'};r=await workOrder();assert.match((await r.json()).error,/not finished yet/);
 assert.equal(s.sends.length,0,'nothing was emailed');
 s.payInfo=bill({deposit_paid_cents:43000});assert.equal((await workOrder()).status,200,'paid entirely by the deposit counts');
 s.payInfo=bill({paid_cents:38000,deposit_paid_cents:5000});assert.equal((await workOrder()).status,200);
 assert.equal(fn.paidInFull(null),'Could not check the payment for this job. Try again.')});

// ---- Reserve My Spot (owner request 2026-12-08)
test('Reserve My Spot: estimates get the button when card payments are set up, a deposit is due and the date is ahead',async()=>{
 Object.assign(env,{SQUARE_ACCESS_TOKEN:'EAAA-test-only',SQUARE_LOCATION_ID:'LOC123'});
 try{
  s.job.status='estimate';s.job.move_date='2099-06-01';
  assert.equal((await call({reason:'manual'})).status,200);const m=s.sends[0].body;
  assert.equal(m.subject,'Moving Estimate from The Movers');assert.ok(m.html.includes('Reserve My Spot'));assert.ok(m.html.includes('booked as soon as the deposit is paid'));
  assert.ok(!m.html.includes('JEWELRY'),'the email stays short');assert.equal(m.attachments,undefined);
  const link=m.html.match(/href="([^"]+?agree=([A-Za-z0-9_-]+))"/);assert.ok(link&&link[1].startsWith(SITE+'/?agree='));assert.ok(m.text.includes(link[1]));
  const row=rows('job_proposals')[0];assert.equal(row.token_hash,sha(link[2]));assert.equal(row.content.kind,'estimate');
  assert.equal(row.content.terms[0],'Please remove any **JEWELRY**.','the page shows the terms they agree to');
  s.sends=[];s.inserted={};s.job.move_date='2020-01-01';await call({reason:'manual'});assert.ok(!s.sends[0].body.html.includes('Reserve My Spot'),'date passed: no button');
  s.sends=[];s.job.move_date='2099-06-01';s.job.deposit_required_cents=0;await call({reason:'manual'});assert.ok(!s.sends[0].body.html.includes('Reserve My Spot'),'no deposit: no button');
  s.sends=[];s.job.deposit_required_cents=5000;delete env.SQUARE_LOCATION_ID;await call({reason:'manual'});assert.ok(!s.sends[0].body.html.includes('Reserve My Spot'),'card payments not set up: no button');
 }finally{delete env.SQUARE_ACCESS_TOKEN;delete env.SQUARE_LOCATION_ID}});

// ---- Load/unload jobs: their own terms and wording (owner request 2026-12-08)
test('Load/unload jobs: own terms, "Loading Only" in the subject and first lines; other jobs are unchanged',async()=>{
 s.loadTerms='When **LOADING** a **TRUCK/POD** provided by the customer, bring **ROPE/STRAPS**.';
 s.job={...baseJob,service_type:'load_only'};
 assert.equal((await call()).status,200);let m=s.sends.at(-1).body;
 assert.equal(m.subject,'Written Proposal (Loading Only)');assert.match(m.html,/SERVICE- LOADING ONLY/);assert.match(m.html,/ROPE\/STRAPS/);assert.doesNotMatch(m.html,/JEWELRY/);
 assert.match(m.html,/This job should be completed/);
 assert.deepEqual(rows('job_proposals').at(-1).content.terms,[s.loadTerms],'the agreement page keeps the load/unload terms');
 s.job={...baseJob,service_type:'unload_only',status:'estimate'};
 assert.equal((await call()).status,200);m=s.sends.at(-1).body;assert.equal(m.subject,'Moving Estimate from The Movers (Unloading Only)');assert.match(m.html,/UNLOADING ONLY/);
 s.job={...baseJob,service_type:'full_move'};
 assert.equal((await call()).status,200);m=s.sends.at(-1).body;
 assert.equal(m.subject,'Written Proposal');assert.match(m.html,/JEWELRY/);assert.doesNotMatch(m.html,/ROPE|SERVICE-/);assert.match(m.html,/This move should be completed/);
 s.loadTerms='';s.job={...baseJob,service_type:'load_only'};
 assert.equal((await call()).status,200);assert.match(s.sends.at(-1).body.html,/JEWELRY/,'no load/unload terms saved yet: the regular ones are used')});
test('Estimates and Written Proposals say Binding or Not-to-exceed with the maximum price (Texas 218.56)',async()=>{
 await call();let h=s.sends[0].body.html;
 assert.match(h,/TYPE OF PROPOSAL- NOT-TO-EXCEED\.<\/b> You pay only for the actual time used, and the most you will be required to pay is <b>\$10,000\.00<\/b>, not counting the 3% card fee/);
 s.sends=[];s.hourlyMax=650000;s.job.status='estimate';await call({reason:'manual'});h=s.sends[0].body.html;
 assert.match(h,/TYPE OF PROPOSAL- NOT-TO-EXCEED\.<\/b>.*<b>\$6,500\.00<\/b>/,'estimates too, with the Pricing page amount');
 s.sends=[];Object.assign(s.job,{status:'booked',pricing_model:'flat',flat_rate_cents:65000});s.lines=[{name:'Upright piano',quantity:1,total_cents:25000}];await call();h=s.sends[0].body.html;
 assert.match(h,/TYPE OF PROPOSAL- BINDING\.<\/b> The most you will be required to pay is <b>\$900\.00<\/b> \(the flat rate plus the additional items listed\)/,'flat rate + add-ons');
 assert.ok(!/NOT-TO-EXCEED/.test(h));
 assert.deepEqual(fn.proposalMax({pricing_model:'flat',flat_rate_cents:65000},[],1000000),{type:'binding',max_cents:65000});
 assert.match(fn.maximumParagraph({pricing_model:'flat',flat_rate_cents:65000},[],1000000),/\(the flat rate\), not counting/)});
test('Inventory list: printed in the Written Proposal (line by line), not in the short estimate',async()=>{
 s.job.inventory='Living room: sofa, TV\n\n  Garage: 20 boxes  ';await call();let h=s.sends[0].body.html;
 assert.match(h,/<b>INVENTORY \(THE ITEMS THIS PROPOSAL COVERS\)-<\/b><br>Living room: sofa, TV<br>Garage: 20 boxes<\/p>/);
 assert.match(s.sends[0].body.text,/INVENTORY \(THE ITEMS THIS PROPOSAL COVERS\)-\nLiving room: sofa, TV\nGarage: 20 boxes/);
 assert.ok(rows('job_proposals')[0].content.paragraphs.some(p=>p.includes('Garage: 20 boxes')),'kept with the proposal the customer agrees to');
 s.sends=[];s.job.status='estimate';await call({reason:'manual'});assert.ok(!s.sends[0].body.html.includes('INVENTORY'));
 s.sends=[];s.job.status='booked';s.job.inventory='';await call();assert.ok(!s.sends[0].body.html.includes('INVENTORY'),'no empty heading')});
test('Estimates and Written Proposals carry a "Send us photos" link; thank-you emails do not',async()=>{
 await call();const m=s.sends[0].body;assert.match(m.html,/Upload photos/);assert.doesNotMatch(m.html,/flat rate: one set price/);assert.match(m.html,/inquiring about a flat rate quote or are concerned about a specific item you need moved\./);assert.match(m.html,/\?photos=[A-Za-z0-9_-]{40,}/);assert.match(m.text,/specific item you need moved: https:\/\/.*\?photos=/);
 assert.equal(s.photoLinks.length,1);assert.equal(s.photoLinks[0].job_id,jobId);assert.match(s.photoLinks[0].token_hash,/^[0-9a-f]{64}$/,'only a hash is kept');
 s.sends=[];s.job.status='estimate';await call({reason:'manual'});assert.match(s.sends[0].body.html,/\?photos=/);
 s.sends=[];s.job.status='completed';await call();assert.ok(!s.sends[0].body.html.includes('?photos='))});
const photoToken=async()=>{s.job.status='estimate';await call({reason:'manual'});const t=s.sends[0].body.html.match(/\?photos=([A-Za-z0-9_-]+)/)[1];s.sends=[];return t};
const jpeg=()=>{const b=new Uint8Array(5000);b[0]=0xFF;b[1]=0xD8;return b};
test('Customer photos: the link opens the page; a photo is uploaded to the job\'s customer folder and saved as "From customer"; the office gets one email',async()=>{
 const token=await photoToken();
 let r=await call({mode:'photo_info',token});assert.equal(r.status,200);let b=await r.json();assert.equal(b.first_name,'Iris');assert.equal(b.count,0);assert.equal(b.max,30);assert.equal(b.open,true);
 r=await call({mode:'photo_start',token});b=await r.json();assert.equal(r.status,200);assert.equal(b.upload_token,'upload-token');assert.match(b.path,new RegExp(`^${co}/${jobId}/customer/[0-9a-f-]{36}\.jpg$`));
 s.photoBytes=jpeg();r=await call({mode:'photo_done',token,path:b.path});assert.equal(r.status,200);
 const row=rows('job_photos').at(-1);assert.equal(row.category,'customer');assert.equal(row.uploaded_by,null);assert.equal(row.object_path,b.path);
 assert.equal(s.sends.length,1);assert.match(s.sends[0].body.subject,/^Customer photos: Iris Faulk/);
 s.recentPhotos=2;s.sends=[];await call({mode:'photo_done',token,path:b.path});assert.equal(s.sends.length,0,'one email per batch')});
test('Customer photos: bad links, other folders, non-photos, closed moves, and too many photos are refused',async()=>{
 assert.equal((await call({mode:'photo_info',token:'short'})).status,400);
 assert.equal((await call({mode:'photo_info',token:'x'.repeat(43)})).status,400,'unknown code');
 assert.equal((await call({mode:'photo_info',token:'x'.repeat(43)},{Origin:''})).status,403,'browser pages only');
 const token=await photoToken();
 assert.equal((await call({mode:'photo_done',token,path:`${co}/other-job/customer/${'a'.repeat(8)}-aaaa-aaaa-aaaa-${'a'.repeat(12)}.jpg`})).status,400,'another job\'s folder');
 const path=`${co}/${jobId}/customer/${'b'.repeat(8)}-bbbb-bbbb-bbbb-${'b'.repeat(12)}.jpg`;
 s.photoBytes=new TextEncoder().encode('<html>not a photo</html>'.repeat(10));const r=await call({mode:'photo_done',token,path});assert.equal(r.status,400);assert.match((await r.json()).error,/Only photos/);assert.deepEqual(s.removed,[path],'the file is deleted');
 assert.equal(rows('job_photos').length,0);
 s.recentPhotos=29;assert.equal((await call({mode:'photo_start',token})).status,200,'no hourly limit: a customer can send all 30 at once');s.recentPhotos=0;
 s.photoCount=30;assert.equal((await call({mode:'photo_start',token})).status,429,'30 per move');s.photoCount=0;
 s.job.status='completed';assert.equal((await call({mode:'photo_start',token})).status,400);assert.equal((await (await call({mode:'photo_info',token})).json()).open,false)});

// ---- Crew job texts (owner request 2026-12-09)
const crewRow=(o={})=>({company_id:co,job_id:jobId,user_id:'crew-1',phone:'+14695550199',kind:'assignment',move_date:'2026-12-12',arrival_time:'08:00:00',arrival_window_end:'10:00:00',customer_name:'Iris Faulk',...o});
test('Crew texts: report time is 30 minutes before the window, plain text in at most 2 segments',()=>{
 assert.equal(fn.reportTime('08:00:00'),'7:30AM');assert.equal(fn.reportTime('13:30'),'1PM');assert.equal(fn.reportTime('00:15'),'11:45PM');assert.equal(fn.reportTime(null),'');
 assert.equal(fn.crewCustomer('Iris Faulk'),'Iris F.');assert.equal(fn.crewCustomer('Cher'),'Cher');assert.equal(fn.crewCustomer('Zoë Ñandú'),'');
 const a=fn.buildCrewText(crewRow());assert.equal(a,'The Movers: You are on a job Sat 12/12 for Iris F. Report time 7:30AM (customer arrival 8-10AM). Details in the crew app. Reply STOP to opt out');for(const k of ['assignment','update','removed'])for(const n of ['Iris Faulk','Cher',''])assert.ok(!fn.buildCrewText(crewRow({kind:k,customer_name:n})).includes('..'),k+' '+n);assert.ok(fn.buildCrewText(crewRow({customer_name:''})).includes('on a job Sat 12/12. Report'));assert.ok(fn.buildCrewText(crewRow({kind:'removed',customer_name:''})).includes('the Sat 12/12 job. Questions'));assert.ok(fn.buildCrewText(crewRow({kind:'removed',customer_name:'Cher'})).includes('job for Cher. Questions'));assert.ok(fn.buildCrewText(crewRow({customer_name:'Cher'})).includes('for Cher. Report'));
 const u=fn.buildCrewText(crewRow({kind:'update'}));assert.match(u,/^The Movers UPDATE: Your job for Iris F\. is now Sat 12\/12\. Report time 7:30AM/);
 const r=fn.buildCrewText(crewRow({kind:'removed'}));assert.match(r,/^The Movers: You are no longer on the Sat 12\/12 job for Iris F\./);
 const t=fn.buildCrewText(crewRow({arrival_time:null,arrival_window_end:null}));assert.match(t,/Report time: the office will confirm/);
 for(const x of [a,u,r,t]){const g=fn.smsSegments(x);assert.ok(g.plain&&g.segments<=2,x);assert.match(x,/Reply STOP to opt out$/)}});
test('Crew texts: the scheduler sends what the database says is due, logged with a delivery callback',async()=>{twilioOn();s.crewDue=[crewRow(),crewRow({user_id:'crew-2',phone:'+14695550198',kind:'removed'})];
 const r=await fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json','x-movers-cron':'cron-secret'},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.equal(r.status,200);assert.equal(s.twilio.length,2);assert.equal(s.twilio[0].form.get('To'),'+14695550199');assert.match(s.twilio[0].form.get('Body'),/You are on a job/);
 assert.match(s.twilio[0].form.get('StatusCallback'),/movers-sms-webhook\?crew_text_id=/);assert.match(s.twilio[1].form.get('Body'),/no longer on/);
 assert.equal(rows('crew_texts').length,2);assert.equal(rows('crew_texts')[0].kind,'assignment');assert.equal(rows('crew_texts')[0].arrival_time,'08:00:00');
 assert.ok(s.rpcs.some(([n,a])=>n==='finish_crew_text'&&a.new_status==='queued'))});
test('Crew texts: the "I agree" confirmation is one plain segment, has no job, and goes out first',async()=>{twilioOn();
 const w=fn.buildCrewText(crewRow({kind:'welcome',job_id:null,move_date:null,arrival_time:null,arrival_window_end:null,customer_name:null}));
 assert.equal(w,fn.CREW_WELCOME_TEXT);assert.match(w,/^The Movers: You're signed up/);assert.match(w,/Msg & data rates may apply/);assert.match(w,/HELP/);assert.match(w,/STOP to opt out\.$/);
 const g=fn.smsSegments(w);assert.ok(g.plain&&g.segments===1,'one plain segment');
 s.crewDue=[crewRow({kind:'welcome',job_id:null,move_date:null,arrival_time:null,arrival_window_end:null,customer_name:null}),crewRow()];
 const r=await fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json','x-movers-cron':'cron-secret'},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.equal(r.status,200);assert.equal(s.twilio.length,2);assert.equal(s.twilio[0].form.get('Body'),fn.CREW_WELCOME_TEXT);assert.match(s.twilio[1].form.get('Body'),/You are on a job/);
 const logged=rows('crew_texts');assert.equal(logged[0].kind,'welcome');assert.equal(logged[0].job_id,null);assert.equal(logged[0].move_date,null)});
test('Crew texts: nothing is sent when Twilio is not set up, and the switch needs Twilio to turn on',async()=>{s.crewDue=[crewRow()];
 await fn.handler(new Request('https://example.supabase.co/functions/v1/movers-customer-email',{method:'POST',headers:{'Content-Type':'application/json','x-movers-cron':'cron-secret'},body:JSON.stringify({mode:'scheduled',site:SITE+'/'})}));
 assert.equal(s.twilio.length,0);assert.equal(rows('crew_texts').length,0);
 const r=await call({mode:'schedule',which:'crew_text',enabled:true});assert.equal(r.status,503);
 twilioOn();const ok=await call({mode:'schedule',which:'crew_text',enabled:true});assert.equal(ok.status,200);assert.ok(s.rpcs.some(([n,a])=>n==='configure_email_schedule'&&a.which==='crew_text'&&a.enabled===true))});
