// Square pay links + webhook tests. Supabase, Square and Resend are mocked: no network, no charges, no emails.
import {test,beforeEach} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {createHmac} from 'node:crypto';
import ts from '../../app/node_modules/typescript/lib/typescript.js';
const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEYS:'{"default":"public"}',SUPABASE_SECRET_KEYS:'{"default":"secret"}',RESEND_API_KEY:'re_test',
 SQUARE_ACCESS_TOKEN:'EAAA-test-only',SQUARE_LOCATION_ID:'LOC123',SQUARE_ENVIRONMENT:'sandbox',SQUARE_WEBHOOK_SIGNATURE_KEY:'whsec-test-only'};
globalThis.Deno={env:{get:n=>env[n]},serve:()=>{}};
const co='00000000-0000-4000-8000-000000000001',jobId='00000000-0000-4000-8000-000000000002',SITE='https://the-movers-login-dev.vercel.app',TOKEN='T'.repeat(43);
let s;
const baseInfo=()=>({company_id:co,job_id:jobId,status:'booked',move_date:'2027-01-05',invoice:'ABCD1234',deposit_due_cents:5000,bill:{balance_cents:41250},customer:{name:'Iris Faulk',first_name:'Iris',email:'iris@example.test',phone:'+14695550101'}});
beforeEach(()=>{s={role:'owner',active:true,info:baseInfo(),proposal:true,links:[],inserted:[],updates:[],rpcs:[],square:[],squareFail:false,emails:[],logged:[],openLinks:[],link:null,rpcError:false,rpcResult:null,order:null}});
const builder=table=>{const st={op:'select',row:null,f:{}};const b={select(){return b},eq(k,v){st.f[k]=v;return b},in(){return b},
 insert(r){st.op='insert';st.row=r;return b},update(r){st.op='update';st.row=r;return b},
 single:async()=>{if(st.op==='insert'){if(table==='square_pay_links'){s.inserted.push(st.row);return {data:{id:'00000000-0000-4000-8000-0000000000aa'},error:null}}s.logged.push(st.row);return {data:null,error:null}}
  if(table==='company_members')return {data:{role:s.role,active:s.active},error:null};if(table==='jobs')return s.job?{data:s.job,error:null}:{data:null,error:{message:'none'}};if(table==='square_pay_links')return s.link?{data:s.link,error:null}:{data:null,error:{message:'none'}};return {data:null,error:null}},
 then(res,rej){let out;if(st.op==='update'){s.updates.push({table,row:st.row,f:st.f});out={error:null}}else if(st.op==='insert'){s.logged.push({table,...st.row});out={error:null}}else out={data:table==='square_pay_links'?s.openLinks:[],error:null};return Promise.resolve(out).then(res,rej)}};return b};
globalThis.__sq=()=>({auth:{getUser:async()=>({data:{user:{id:'office-user'}},error:null})},from:builder,
 rpc:async(name,args)=>{s.rpcs.push([name,args]);if(s.rpcError)return {data:null,error:{message:'db down'}};if(s.rpcResult?.[name])return s.rpcResult[name];if(name==='square_proposal_job')return {data:s.proposal?s.info:null,error:null};if(name==='square_job_info')return {data:s.info,error:null};if(name==='record_square_payment')return {data:'payment',error:null};return {data:null,error:{message:'unexpected'}}}});
globalThis.fetch=async(url,opts)=>{const u=String(url);
 if(u.includes('/v2/orders/')){s.square.push({url:u,headers:opts?.headers});return new Response(JSON.stringify(s.order??{errors:[{code:'NOT_FOUND'}]}),{status:s.order?200:404})}
 if(u.includes('squareup')){s.square.push({url:u,body:JSON.parse(opts.body),headers:opts.headers});return new Response(JSON.stringify(s.squareFail?{errors:[{detail:'Location not active'}]}:{payment_link:{id:'PL1',url:'https://square.link/u/abc',order_id:'ORDER1'}}),{status:s.squareFail?400:200})}
 s.emails.push(JSON.parse(opts.body));return new Response('{"id":"em1"}')};
const load=async name=>{let src=await readFile(new URL(`../../supabase/functions/${name}/index.ts`,import.meta.url),'utf8');
 src=src.replace(/import \{createClient\} from '[^']+';/,"const createClient=(...args:any[])=>globalThis.__sq(...args);");
 return import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64'))};
const fn=await load('movers-square'),hook=await load('movers-square-webhook');
const call=(body,headers={})=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-square',{method:'POST',headers:{Origin:SITE,...headers},body:JSON.stringify(body)}));
const office=(body)=>call({company_id:co,job_id:jobId,...body},{Authorization:'Bearer t'});

test('Customer deposit: shown only when Square is set up and a deposit is due; pays the deposit with no card fee and comes back to the proposal',async()=>{
 assert.deepEqual(await (await call({mode:'deposit_info',token:TOKEN})).json(),{enabled:true,due_cents:5000});
 s.proposal=false;assert.deepEqual(await (await call({mode:'deposit_info',token:TOKEN})).json(),{enabled:false,due_cents:0},'old, replaced or not-booked proposals: no button');s.proposal=true;
 const r=await call({mode:'deposit_pay',token:TOKEN});assert.equal(r.status,200);const out=await r.json();assert.equal(out.url,'https://square.link/u/abc');
 const [sq]=s.square;assert.equal(sq.url,'https://connect.squareupsandbox.com/v2/online-checkout/payment-links','sandbox on the testing app');
 assert.equal(sq.headers.Authorization,'Bearer EAAA-test-only');assert.deepEqual(sq.body.quick_pay.price_money,{amount:5000,currency:'USD'},'no fee on deposits');
 assert.equal(sq.body.quick_pay.location_id,'LOC123');assert.equal(sq.body.checkout_options.redirect_url,SITE+'/?agree='+TOKEN+'&paid=1');
 assert.deepEqual(sq.body.pre_populated_data,{buyer_email:'iris@example.test',buyer_phone_number:'+14695550101'});
 assert.equal(sq.body.idempotency_key,'00000000-0000-4000-8000-0000000000aa','one Square link per saved row');
 assert.deepEqual([s.inserted[0].kind,s.inserted[0].amount_cents,s.inserted[0].card_fee_cents,s.inserted[0].created_by],['deposit',5000,0,null]);
 assert.deepEqual(s.updates.at(-1).row,{status:'open',square_link_id:'PL1',url:'https://square.link/u/abc',order_id:'ORDER1'});
 s.info.deposit_due_cents=0;assert.equal((await call({mode:'deposit_pay',token:TOKEN})).status,400,'already paid');
 assert.equal((await call({mode:'deposit_info',token:'bad'})).status,400);
 assert.equal((await fn.handler(new Request('https://x/',{method:'POST',headers:{Origin:'https://evil.test'},body:'{}'}))).status,403)});
test('Office links: office only; balance after the move gets the 3% fee; deposits and pre-move amounts do not; open links are reused',async()=>{
 s.role='crew_leader';assert.equal((await office({mode:'office_link',kind:'deposit'})).status,403);s.role='owner';
 assert.equal((await call({mode:'office_link',company_id:co,job_id:jobId,kind:'deposit'})).status,401,'needs a login');
 let r=await office({mode:'office_link',kind:'balance'});assert.equal(r.status,400);assert.match((await r.json()).error,/finished moves/);
 s.info.status='completed';r=await office({mode:'office_link',kind:'balance'});let out=await r.json();
 assert.deepEqual([out.amount_cents,out.card_fee_cents,out.total_cents],[41250,1238,42488]);assert.deepEqual(s.square.at(-1).body.quick_pay.price_money,{amount:42488,currency:'USD'});
 assert.match(s.square.at(-1).body.description,/includes \$12\.38 card fee/);assert.equal(s.inserted.at(-1).created_by,'office-user');assert.equal(s.square.at(-1).body.checkout_options.redirect_url,SITE+'/?paid=1');
 out=await (await office({mode:'office_link',kind:'custom',amount_cents:10000})).json();assert.equal(out.card_fee_cents,300,'custom amount after the move is toward the balance');
 s.info.status='booked';out=await (await office({mode:'office_link',kind:'custom',amount_cents:10000})).json();assert.equal(out.card_fee_cents,0,'before the move: no fee');
 out=await (await office({mode:'office_link',kind:'deposit',amount_cents:7500})).json();assert.deepEqual([out.amount_cents,out.card_fee_cents],[7500,0]);
 assert.equal((await office({mode:'office_link',kind:'custom',amount_cents:50})).status,400,'at least $1');
 const before=s.square.length;s.openLinks=[{id:'L-open',url:'https://square.link/u/old'}];out=await (await office({mode:'office_link',kind:'deposit',amount_cents:7500})).json();
 assert.deepEqual([out.url,out.reused,s.square.length],['https://square.link/u/old',true,before],'same open link, no second Square page');s.openLinks=[];
 s.info.status='cancelled';assert.equal((await office({mode:'office_link',kind:'deposit'})).status,400)});
test('Office links: Square errors are reported and the row marked failed; missing settings say so',async()=>{
 s.squareFail=true;const r=await office({mode:'office_link',kind:'deposit'});assert.equal(r.status,502);assert.match((await r.json()).error,/Location not active/);assert.equal(s.updates.at(-1).row.status,'failed');
 delete env.SQUARE_ACCESS_TOKEN;assert.equal((await office({mode:'office_link',kind:'deposit'})).status,503);env.SQUARE_ACCESS_TOKEN='EAAA-test-only'});
test('Office email: sends the open link with amount and fee, logged with the job emails',async()=>{
 s.link={id:'L1',job_id:jobId,kind:'balance',amount_cents:41250,card_fee_cents:1238,status:'open',url:'https://square.link/u/abc'};
 const r=await office({mode:'office_email',link_id:'00000000-0000-4000-8000-0000000000bb'});assert.equal(r.status,200);
 const m=s.emails[0];assert.deepEqual(m.to,['iris@example.test']);assert.equal(m.subject,'Your balance - The Movers');
 for(const t of ['Hi Iris,','$424.88','includes $12.38 card fee','https://square.link/u/abc','Pay $424.88 securely','01/05/2027'])assert.ok(m.html.includes(t),t);
 assert.equal(s.logged.at(-1).kind,'pay_link');
 s.link={...s.link,status:'paid'};assert.equal((await office({mode:'office_email',link_id:'00000000-0000-4000-8000-0000000000bb'})).status,400,'paid links are not re-sent');
 s.link={...s.link,status:'open'};s.info.customer.email='';assert.match((await (await office({mode:'office_email',link_id:'00000000-0000-4000-8000-0000000000bb'})).json()).error,/no email/)});

const NOTIFY='https://example.supabase.co/functions/v1/movers-square-webhook';
const sign=body=>createHmac('sha256',env.SQUARE_WEBHOOK_SIGNATURE_KEY).update(NOTIFY+body).digest('base64');
const event=(status='COMPLETED',type='payment.updated')=>JSON.stringify({type,data:{object:{payment:{id:'PAYID1',status,order_id:'ORDER1',total_money:{amount:42488,currency:'USD'},amount_money:{amount:42488,currency:'USD'},receipt_url:'https://squareup.com/receipt/preview/PAYID1'}}}});
const post=(body,sig=sign(body))=>hook.handler(new Request(NOTIFY,{method:'POST',headers:{'x-square-hmacsha256-signature':sig,'Content-Type':'application/json'},body}));
test('Webhook: only messages signed by Square count; completed payments are recorded with the full amount and receipt',async()=>{
 assert.equal((await post(event(),'bad')).status,403);assert.equal((await post(event(),sign(event()+' '))).status,403,'a changed body fails');assert.equal(s.rpcs.length,0);
 assert.equal((await post(event('APPROVED'))).status,200);assert.equal(s.rpcs.length,0,'not complete yet: nothing recorded');
 assert.equal((await post(event())).status,200);assert.deepEqual(s.rpcs[0],['record_square_payment',{p_order_id:'ORDER1',p_payment_id:'PAYID1',p_amount_cents:42488,p_receipt_url:'https://squareup.com/receipt/preview/PAYID1'}]);
 assert.equal((await post(JSON.stringify({type:'refund.created',data:{}}))).status,200);assert.equal(s.rpcs.length,1,'other events ignored');
 s.rpcError=true;assert.equal((await post(event())).status,503,'database trouble: Square retries');
 delete env.SQUARE_WEBHOOK_SIGNATURE_KEY;assert.equal((await post(event(),'x')).status,503);env.SQUARE_WEBHOOK_SIGNATURE_KEY='whsec-test-only'});

// ---- Crew charge in the Square app (step 2)
const live=()=>Object.assign(env,{SQUARE_ENVIRONMENT:'production',SQUARE_APPLICATION_ID:'sq0idp-test-only'});
const order=(o={})=>({order:{id:'ORD9',location_id:'LOC123',state:'COMPLETED',tenders:[{id:'TND1',payment_id:'PAY9',type:'CARD',amount_money:{amount:10800,currency:'USD'},tip_money:{amount:500}}],...o}});
test('Crew charge start: live app only; the database decides who and how much; the phone gets what the Square app needs',async()=>{
 env.SQUARE_ENVIRONMENT='sandbox';env.SQUARE_APPLICATION_ID='sq0idp-test-only';
 let r=await office({mode:'pos_start',amount_cents:10000,card_fee_cents:300});assert.equal(r.status,503);assert.match((await r.json()).error,/only works on the live app/);
 live();s.rpcResult={start_pos_charge:{data:{id:'00000000-0000-4000-8000-0000000000cc',token:'a'.repeat(64),total_cents:10300,invoice:'ABCD1234'},error:null}};
 r=await office({mode:'pos_start',amount_cents:10000,card_fee_cents:300,tip_cents:0});assert.equal(r.status,200);const out=await r.json();
 assert.deepEqual(out,{ok:true,charge_id:'00000000-0000-4000-8000-0000000000cc',state:'00000000-0000-4000-8000-0000000000cc.'+'a'.repeat(64),total_cents:10300,app_id:'sq0idp-test-only',callback_url:SITE+'/square-return/',note:'MV-00000000-0000-4000-8000-0000000000cc Job ABCD1234'});
 assert.deepEqual(s.rpcs.at(-1),['start_pos_charge',{target_company:co,target_job:jobId,amount_cents:10000,card_fee_cents:300,tip_cents:0}]);
 s.rpcResult={start_pos_charge:{data:null,error:{message:'Only the crew leader or the office can charge the card'}}};r=await office({mode:'pos_start',amount_cents:10000});
 assert.equal(r.status,400);assert.match((await r.json()).error,/crew leader or the office/);
 delete env.SQUARE_APPLICATION_ID;assert.equal((await office({mode:'pos_start',amount_cents:1})).status,503);env.SQUARE_ENVIRONMENT='sandbox'});
test('Crew charge finish: needs the one-time code; Square must confirm a completed order at our location; tip kept separate; recorded once',async()=>{
 live();const id='00000000-0000-4000-8000-0000000000cc',fin=b=>call({mode:'pos_finish',charge_id:id,token:'a'.repeat(64),...b});
 s.rpcResult={pos_charge_check:{data:null,error:null}};assert.equal((await fin({order_id:'ORD9ABCDEF'})).status,400,'wrong code');
 s.rpcResult={pos_charge_check:{data:{status:'started',amount_cents:10000,card_fee_cents:300,tip_cents:0},error:null},record_pos_payment:{data:'payment',error:null}};
 assert.deepEqual(await (await fin({})).json(),{ok:true,result:'pending'},'offline payment: Square notice records it later');
 s.order=order();let r=await fin({order_id:'ORD9ABCDEF'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,result:'payment',paid_cents:10800});
 assert.match(s.square.at(-1).url,/https:\/\/connect\.squareup\.com\/v2\/orders\/ORD9ABCDEF$/,'asks the live Square');
 assert.deepEqual(s.rpcs.at(-1),['record_pos_payment',{p_charge:id,p_order_id:'ORD9ABCDEF',p_payment_id:'PAY9',p_paid_cents:10300,p_square_tip_cents:500}]);
 s.order=order({location_id:'OTHER'});assert.match((await (await fin({order_id:'ORD9ABCDEF'})).json()).error,/different Square location/);
 s.order=order({state:'OPEN'});assert.match((await (await fin({order_id:'ORD9ABCDEF'})).json()).error,/not complete/);
 s.rpcResult.pos_charge_check.data.status='paid';assert.equal((await (await fin({order_id:'ORD9ABCDEF'})).json()).result,'duplicate');env.SQUARE_ENVIRONMENT='sandbox'});
test('Webhook: a crew charge (note MV-<charge>) is recorded from Square\'s notice if the phone never came back',async()=>{
 s.rpcResult={record_square_payment:{data:'unknown',error:null},record_pos_payment:{data:'payment',error:null}};
 const body=JSON.stringify({type:'payment.updated',data:{object:{payment:{id:'PAY9',status:'COMPLETED',order_id:'ORD9',note:'MV-00000000-0000-4000-8000-0000000000cc Job ABCD1234',amount_money:{amount:10300,currency:'USD'},tip_money:{amount:500,currency:'USD'},total_money:{amount:10800,currency:'USD'}}}}});
 assert.equal((await post(body)).status,200);
 assert.deepEqual(s.rpcs.at(-1),['record_pos_payment',{p_charge:'00000000-0000-4000-8000-0000000000cc',p_order_id:'ORD9',p_payment_id:'PAY9',p_paid_cents:10300,p_square_tip_cents:500}]);
 s.rpcResult={record_square_payment:{data:'payment',error:null}};const n=s.rpcs.length;await post(event());assert.equal(s.rpcs.length,n+1,'pay-link payments do not touch crew charges')});

// ---- Reserve My Spot (owner request 2026-12-08)
test('Reserve My Spot: the deposit link from a reservation is marked to book the job; other deposit links are not',async()=>{
 s.info={...baseInfo(),status:'estimate',books_job:true};
 const r=await call({mode:'deposit_pay',token:TOKEN});assert.equal(r.status,200);assert.equal(s.inserted[0].books_job,true);
 s.info=baseInfo();s.inserted=[];await call({mode:'deposit_pay',token:TOKEN});assert.equal(s.inserted[0].books_job,false,'Written Proposal deposit: unchanged')});
test('Reserve My Spot: when the deposit books the job the office gets an email; a plain deposit sends nothing',async()=>{
 env.OFFICE_EMAIL='office@example.test';
 s.link={company_id:co,job_id:jobId};s.job={customer_name:'Iris Faulk',move_date:'2027-01-05',arrival_time:'08:00:00',arrival_window_end:'10:00:00',crew_size:2};
 s.rpcResult={record_square_payment:{data:'deposit',error:null}};assert.equal((await post(event())).status,200);assert.equal(s.emails.length,0);
 s.rpcResult={record_square_payment:{data:'booked_online',error:null}};assert.equal((await post(event())).status,200);
 const m=s.emails[0];assert.deepEqual(m.to,['office@example.test']);assert.equal(m.subject,'Booked online: Iris Faulk, Tuesday, January 5, 2027');
 assert.ok(m.text.includes('paid the $424.88 deposit, so the job is now booked'));assert.match(m.text,/8 AM - 10 AM, 2 movers/);
 s.emails=[];s.job=null;assert.equal((await post(event())).status,200,'an email problem never fails the webhook');assert.equal(s.emails.length,0);
 delete env.OFFICE_EMAIL});
test('Reserve My Spot: the office email warns when the day already has other jobs',()=>{
 const j={customer_name:'A & B',move_date:'2027-01-05',arrival_time:null,arrival_window_end:null,crew_size:3};
 assert.match(hook.bookedOnlineEmail(j,5000,3,'https://app.example').text,/That day now has 3 booked jobs/);
 assert.match(hook.bookedOnlineEmail(j,5000,1,'https://app.example').text,/No other jobs are booked that day/);
 assert.match(hook.bookedOnlineEmail(j,5000,1,'https://app.example').html,/A &amp; B/,'names are escaped')});

// ---- Square app charge without the tag (owner's live test 2026-12-08)
const posEvent=()=>JSON.stringify({type:'payment.updated',data:{object:{payment:{id:'PAYPOS',status:'COMPLETED',order_id:'ORDPOS',created_at:'2026-12-08T19:02:50Z',total_money:{amount:103,currency:'USD'},amount_money:{amount:103,currency:'USD'}}}}});
test('Webhook: a Square app payment with no tag is matched to the charge started for that exact amount',async()=>{
 const id='00000000-0000-4000-8000-0000000000cc';
 s.rpcResult={record_square_payment:{data:'unknown',error:null},match_pos_charge:{data:id,error:null},record_pos_payment:{data:'payment',error:null}};
 assert.equal((await post(posEvent())).status,200);
 assert.deepEqual(s.rpcs.find(x=>x[0]==='match_pos_charge')[1],{p_total_cents:103,p_paid_at:'2026-12-08T19:02:50Z'});
 assert.equal(s.rpcs.find(x=>x[0]==='record_pos_payment')[1].p_charge,id);
 s.rpcs=[];s.rpcResult={record_square_payment:{data:'unknown',error:null},match_pos_charge:{data:null,error:null}};
 assert.equal((await post(posEvent())).status,200);assert.ok(!s.rpcs.some(x=>x[0]==='record_pos_payment'),'no clear match: nothing recorded (the office records it)');
 s.rpcs=[];s.rpcResult={record_square_payment:{data:'payment',error:null}};
 assert.equal((await post(posEvent())).status,200);assert.ok(!s.rpcs.some(x=>x[0]==='match_pos_charge'),'pay links are never matched by amount')});
