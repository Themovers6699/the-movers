import {createClient} from 'npm:@supabase/supabase-js@2.119.0';

// Square pay links (owner request 2026-12-06). The customer pays on Square's own secure page; card details never
// touch this app. movers-square-webhook records the payment on the job when Square says it is complete.
// Requests:
//  * {mode:'deposit_info'|'deposit_pay', token}  customer, from the Written Proposal page (no login; the proposal link code).
//  * {mode:'office_link', company_id, job_id, kind:'deposit'|'balance'|'custom', amount_cents?}  owner / office admin.
//  * {mode:'office_email', company_id, link_id}  owner / office admin: email the pay link to the customer.
//  * {mode:'pos_start', company_id, job_id, amount_cents, card_fee_cents, tip_cents}  crew leader / office: start a charge
//    in the Square Point of Sale app (live app only; needs SQUARE_APPLICATION_ID and the /square-return/ callback
//    registered in Square). {mode:'pos_finish', charge_id, token, order_id}  the phone back from the Square app.
// Owner decision: 3% card fee on the balance only (never on deposits); a custom amount after the move counts as balance.
// Secrets: SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT ('sandbox' on the testing app, 'production' live).
// Optional: SQUARE_VERSION. Email: RESEND_API_KEY, CUSTOMER_EMAIL_FROM, CUSTOMER_REPLY_TO.

const env=(name:string)=>Deno.env.get(name)??'';
function platformKey(kind:'public'|'secret'){
 const raw=env(kind==='public'?'SUPABASE_PUBLISHABLE_KEYS':'SUPABASE_SECRET_KEYS');
 if(raw){try{const keys=JSON.parse(raw);if(keys.default)return keys.default;}catch{}}
 return env(kind==='public'?'SUPABASE_ANON_KEY':'SUPABASE_SERVICE_ROLE_KEY');
}
function allowed(origin:string){return origin==='https://app.themoverz.com'||origin==='https://the-movers-login-dev.vercel.app'||/^https:\/\/the-movers-login-[a-z0-9]+-the-movers\.vercel\.app$/.test(origin)}
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const esc=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const usd=(c:number)=>'$'+(c/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const mdy=(d:string)=>{const [y,m,day]=String(d).slice(0,10).split('-');return `${m}/${day}/${y}`};
/** 3% card fee, rounded to the cent (same as the crew's card option). */
export const cardFee=(cents:number)=>Math.round(cents*0.03);

export function square(){
 const token=env('SQUARE_ACCESS_TOKEN'),location=env('SQUARE_LOCATION_ID'),mode=env('SQUARE_ENVIRONMENT')||'sandbox';
 if(!token||!location||!['sandbox','production'].includes(mode))return null;
 return {token,location,base:mode==='production'?'https://connect.squareup.com':'https://connect.squareupsandbox.com',version:env('SQUARE_VERSION')||'2025-01-23'};
}
type Info={books_job?:boolean;company_id:string;job_id:string;status:string;move_date:string;invoice:string;deposit_due_cents:number;bill:{balance_cents:number}|null;customer:{name:string;first_name:string;email:string|null;phone:string|null}};
type Admin=ReturnType<typeof createClient>;
type Result={status:number;body:Record<string,unknown>};

/** Title the customer sees on Square's page. */
export function linkTitle(kind:string,info:Info){
 return kind==='deposit'?`The Movers - deposit for your move on ${mdy(info.move_date)}`:kind==='balance'?`The Movers - balance for your move on ${mdy(info.move_date)}`:`The Movers - payment for your move on ${mdy(info.move_date)}`;
}

/** Create (or reuse an open, unpaid link for the same amount) and return Square's page address. */
/** booksJob: a "Reserve My Spot" deposit; paying it books the estimate (record_square_payment). */
async function payLink(admin:Admin,info:Info,kind:'deposit'|'balance'|'custom',amount:number,fee:number,createdBy:string|null,redirect:string,booksJob=false):Promise<Result>{
 const sq=square();if(!sq)return {status:503,body:{error:'Card payments are not set up yet (Square settings are missing).'}};
 const open=await admin.from('square_pay_links').select('id,url').eq('company_id',info.company_id).eq('job_id',info.job_id).eq('kind',kind).eq('status','open').eq('amount_cents',amount).eq('card_fee_cents',fee).eq('books_job',booksJob);
 const reuse=((open.data??[]) as {id:string;url:string}[])[0];
 if(reuse)return {status:200,body:{ok:true,id:reuse.id,url:reuse.url,amount_cents:amount,card_fee_cents:fee,total_cents:amount+fee,reused:true}};
 const ins=await admin.from('square_pay_links').insert({company_id:info.company_id,job_id:info.job_id,kind,amount_cents:amount,card_fee_cents:fee,created_by:createdBy,books_job:booksJob}).select('id').single();
 if(ins.error||!ins.data)return {status:500,body:{error:'Could not start the payment. Try again.'}};
 const id=ins.data.id as string;
 const phone=info.customer.phone&&/^\+1[2-9][0-9]{9}$/.test(info.customer.phone)?info.customer.phone:undefined;
 const email=info.customer.email&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(info.customer.email)?info.customer.email:undefined;
 const body={idempotency_key:id,
  quick_pay:{name:linkTitle(kind,info),price_money:{amount:amount+fee,currency:'USD'},location_id:sq.location},
  description:`Job ${info.invoice}${fee?` (includes ${usd(fee)} card fee)`:''}`,payment_note:`Job ${info.invoice} - ${kind}`,
  checkout_options:{redirect_url:redirect,ask_for_shipping_address:false,allow_tipping:false},
  ...(email||phone?{pre_populated_data:{...(email?{buyer_email:email}:{}),...(phone?{buyer_phone_number:phone}:{})}}:{})};
 try{
  const r=await fetch(sq.base+'/v2/online-checkout/payment-links',{method:'POST',signal:AbortSignal.timeout(20000),
   headers:{Authorization:'Bearer '+sq.token,'Square-Version':sq.version,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const out=await r.json().catch(()=>({}));const pl=out?.payment_link;
  if(!r.ok||!pl?.url||!pl?.order_id){await admin.from('square_pay_links').update({status:'failed'}).eq('id',id);
   return {status:502,body:{error:'Square did not create the payment page'+(out?.errors?.[0]?.detail?`: ${out.errors[0].detail}`:'.')}}}
  const upd=await admin.from('square_pay_links').update({status:'open',square_link_id:pl.id??null,url:pl.url,order_id:pl.order_id}).eq('id',id);
  if(upd.error)return {status:500,body:{error:'Could not save the payment page. Try again.'}};
  return {status:200,body:{ok:true,id,url:pl.url,amount_cents:amount,card_fee_cents:fee,total_cents:amount+fee}};
 }catch{await admin.from('square_pay_links').update({status:'failed'}).eq('id',id);return {status:502,body:{error:'Could not reach Square. Try again.'}}}
}

/** Ask Square about an order paid in the Square app: it must be complete, at our location, in dollars. Returns what was
 *  paid (without any tip added in the Square app) and the tip separately. */
export async function confirmSquareOrder(orderId:string):Promise<{payment_id:string;paid_cents:number;tip_cents:number}|{status:number;error:string}>{
 const sq=square();if(!sq)return {status:503,error:'Square is not set up.'};
 try{
  const r=await fetch(sq.base+'/v2/orders/'+encodeURIComponent(orderId),{signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+sq.token,'Square-Version':sq.version}});
  const out=await r.json().catch(()=>({}));const o=out?.order;
  if(!r.ok||!o)return {status:502,error:'Square could not confirm this payment yet. Check the job in a minute; do not charge again.'};
  if(o.location_id!==sq.location)return {status:400,error:'This payment was taken at a different Square location. Tell the office.'};
  const tenders=((o.tenders??[]) as {id:string;payment_id?:string;amount_money?:{amount:number;currency:string};tip_money?:{amount:number}}[]).filter(t=>t.amount_money?.currency==='USD');
  const total=tenders.reduce((s,t)=>s+Number(t.amount_money?.amount??0),0),tip=tenders.reduce((s,t)=>s+Number(t.tip_money?.amount??0),0);
  if(o.state!=='COMPLETED'||!tenders.length||total<=0)return {status:400,error:'Square says this payment is not complete. Check the Square app; do not record it twice.'};
  return {payment_id:String(tenders[0].payment_id||tenders[0].id),paid_cents:total-tip,tip_cents:tip};
 }catch{return {status:502,error:'Could not reach Square to confirm the payment. Check the job in a minute; do not charge again.'}}
}

/** Email a pay link to the customer (Resend), in the house style. */
export function payEmail(first:string,kind:string,total:number,fee:number,moveDate:string,url:string,site:string){
 const what=kind==='deposit'?'your deposit':kind==='balance'?'the balance for your move':'your payment';
 const subject=kind==='deposit'?'Pay your deposit - The Movers':kind==='balance'?'Your balance - The Movers':'Payment request - The Movers';
 const P=(h:string,x='')=>`<p style="margin:0 0 16px 0;font-size:15px;line-height:1.55;${x}">${h}</p>`;
 const html=`<!DOCTYPE html><html lang="en"><body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;"><tr><td>
<img src="${esc(site)}brand/logo-email.png" alt="The Movers" width="130" style="display:block;width:130px;height:auto;border:0;margin:0 0 20px 0;">
${P(`Hi ${esc(first||'there')},`)}${P(`Here is a secure link to pay ${what} (move on <b>${esc(mdy(moveDate))}</b>) by card:`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px 0;"><tr><td style="background:#f5f7f9;border-left:4px solid #1a3041;border-radius:6px;padding:14px 16px;font-size:15px;">Amount: <b>${usd(total)}</b>${fee?` <span style="color:#666666;">(includes ${usd(fee)} card fee)</span>`:''}</td></tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px 0;"><tr><td style="background:#1a3041;border-radius:8px;"><a href="${esc(url)}" style="display:inline-block;min-width:240px;padding:13px 24px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;text-align:center;">Pay ${usd(total)} securely</a></td></tr></table>
${P('The payment page is run by Square. We never see your card number. Square emails you a receipt.','font-size:13px;color:#666666;')}
${P('Questions? Call us at <b>469-200-6699</b> or reply to this email.')}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:20px;border-top:1px solid #dddddd;padding-top:16px;width:100%;"><tr><td style="font-size:13px;line-height:1.6;color:#333333;"><b style="font-size:15px;color:#1a1a1a;">The Movers</b><br>Our Faith Can Move Mountains<br>7700 Windrose Ave #G300, Plano, TX 75024<br>469-200-6699 · <a href="https://www.themoverz.com" style="color:#1a3041;">www.themoverz.com</a></td></tr></table>
</td></tr></table></td></tr></table></body></html>`;
 const text=[`Hi ${first||'there'},`,'',`Here is a secure link to pay ${what} (move on ${mdy(moveDate)}) by card:`,`Amount: ${usd(total)}${fee?` (includes ${usd(fee)} card fee)`:''}`,url,'','The payment page is run by Square. Square emails you a receipt.','Questions? Call 469-200-6699 or reply to this email.','','The Movers · 7700 Windrose Ave #G300, Plano, TX 75024'].join('\n');
 return {subject,html,text};
}

export async function handler(req:Request){
 const origin=req.headers.get('origin')??'';
 const headers:Record<string,string>={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
 if(origin&&allowed(origin))headers['Access-Control-Allow-Origin']=origin;
 const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
 if(!origin||!allowed(origin))return reply({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'POST required'},405);
 try{
  const url=env('SUPABASE_URL'),publicKey=platformKey('public'),secretKey=platformKey('secret');
  if(!url||!publicKey||!secretKey)return reply({error:'Server environment is incomplete'},503);
  const raw=await req.text();if(raw.length>4000)return reply({error:'Request too large'},413);
  let data;try{data=JSON.parse(raw)}catch{return reply({error:'Invalid request'},400)}
  if(!data||typeof data!=='object')return reply({error:'Invalid request'},400);
  const admin=createClient(url,secretKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const site=origin+'/';

  // Customer: deposit from the Written Proposal page, or from a "Reserve My Spot" estimate (books the job when paid).
  if(data.mode==='deposit_info'||data.mode==='deposit_pay'){
   const token=String(data.token??'');if(!/^[A-Za-z0-9_-]{32,100}$/.test(token))return reply({error:'This link is not valid.'},400);
   const r=await admin.rpc('square_proposal_job',{token});
   const info=r.data as Info|null;
   if(r.error||!info)return reply({enabled:false,due_cents:0});
   const due=Number(info.deposit_due_cents)||0;
   if(data.mode==='deposit_info')return reply({enabled:!!square()&&due>=100,due_cents:due});
   if(due<100)return reply({error:'Your deposit is already paid. Thank you!'},400);
   const p=await payLink(admin,info,'deposit',due,0,null,site+'?agree='+encodeURIComponent(token)+'&paid=1',info.books_job===true);
   return reply(p.body,p.status);
  }

  // Crew card charge, back from the Square app (step 2). No login needed (the phone may come back in a different browser):
  // the charge's one-time code proves which charge it is, and Square itself confirms the money.
  if(data.mode==='pos_finish'){
   if(!uuid(data.charge_id)||typeof data.token!=='string')return reply({error:'This payment could not be matched. Record it on the job by hand.'},400);
   const ck=await admin.rpc('pos_charge_check',{p_charge:data.charge_id,p_token:data.token});
   const charge=ck.data as {status:string;amount_cents:number;card_fee_cents:number;tip_cents:number;paid_cents:number|null}|null;
   if(ck.error||!charge)return reply({error:'This payment could not be matched. Record it on the job by hand.'},400);
   if(charge.status==='paid')return reply({ok:true,result:'duplicate',paid_cents:charge.paid_cents});
   const orderId=typeof data.order_id==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(data.order_id)?data.order_id:'';
   if(!orderId)return reply({ok:true,result:'pending'}); // e.g. an offline payment: Square's notice records it later
   const v=await confirmSquareOrder(orderId);if('error' in v)return reply({error:v.error},v.status);
   const r=await admin.rpc('record_pos_payment',{p_charge:data.charge_id,p_order_id:orderId,p_payment_id:v.payment_id,p_paid_cents:v.paid_cents,p_square_tip_cents:v.tip_cents});
   if(r.error)return reply({error:'Square took the payment, but it could not be saved. Call the office; do not charge again.'},500);
   return reply({ok:true,result:r.data,paid_cents:v.paid_cents+v.tip_cents});
  }

  // Office.
  const auth=req.headers.get('authorization')??'';
  if(!auth.startsWith('Bearer '))return reply({error:'Sign in first'},401);
  if(!uuid(data.company_id))return reply({error:'Invalid company'},400);
  const userClient=createClient(url,publicKey,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const verified=await userClient.auth.getUser(auth.slice(7));
  if(verified.error||!verified.data.user)return reply({error:'Your login expired. Sign in again.'},401);
  // Crew leader (or office) starts a card charge in the Square app. The database checks who may and how much.
  if(data.mode==='pos_start'){
   const sq=square(),appId=env('SQUARE_APPLICATION_ID');
   if(!sq||!appId)return reply({error:'Charging in the Square app is not set up yet. Run the card in Square yourself, then record it below.'},503);
   if(env('SQUARE_ENVIRONMENT')!=='production')return reply({error:'The Square app charge only works on the live app (Square has no test mode for it). Record the payment below.'},503);
   if(!uuid(data.job_id))return reply({error:'Invalid job'},400);
   const n=(x:unknown)=>Math.round(Number(x??0));
   const r=await userClient.rpc('start_pos_charge',{target_company:data.company_id,target_job:data.job_id,amount_cents:n(data.amount_cents),card_fee_cents:n(data.card_fee_cents),tip_cents:n(data.tip_cents)});
   if(r.error)return reply({error:r.error.message},400);
   const c=r.data as {id:string;token:string;total_cents:number;invoice:string};
   return reply({ok:true,charge_id:c.id,state:`${c.id}.${c.token}`,total_cents:c.total_cents,app_id:appId,callback_url:origin+'/square-return/',note:`MV-${c.id} Job ${c.invoice}`});
  }
  const me=await admin.from('company_members').select('role,active').eq('company_id',data.company_id).eq('user_id',verified.data.user.id).single();
  if(me.error||!me.data?.active||!['owner','office_admin'].includes(me.data.role))return reply({error:'Office access required'},403);

  if(data.mode==='office_link'){
   if(!uuid(data.job_id))return reply({error:'Invalid job'},400);
   const kind=['deposit','balance','custom'].includes(data.kind)?data.kind as 'deposit'|'balance'|'custom':null;if(!kind)return reply({error:'Choose what the payment is for'},400);
   const r=await admin.rpc('square_job_info',{target_company:data.company_id,target_job:data.job_id});
   const info=r.data as Info|null;if(r.error||!info)return reply({error:'Job not found'},404);
   if(info.status==='cancelled')return reply({error:'This job is cancelled.'},400);
   const typed=Math.round(Number(data.amount_cents));
   let amount:number,fee=0;
   if(kind==='balance'){
    if(info.status!=='completed')return reply({error:'The balance link is for finished moves. Use a deposit or custom amount before the move.'},400);
    amount=Number(info.bill?.balance_cents??0);if(amount<100)return reply({error:'Nothing is owed on this job.'},400);fee=cardFee(amount);
   }else{
    amount=kind==='deposit'&&!data.amount_cents?Number(info.deposit_due_cents):typed;
    if(!Number.isSafeInteger(amount)||amount<100||amount>10000000)return reply({error:'Enter an amount of at least $1.00.'},400);
    if(kind==='custom'&&info.status==='completed')fee=cardFee(amount); // after the move it is toward the balance
   }
   const p=await payLink(admin,info,kind,amount,fee,verified.data.user.id,site+'?paid=1');
   return reply(p.body,p.status);
  }

  if(data.mode==='office_email'){
   if(!uuid(data.link_id))return reply({error:'Invalid payment link'},400);
   const key=env('RESEND_API_KEY');if(!key)return reply({error:'Emails are not set up yet.'},503);
   const l=await admin.from('square_pay_links').select('id,job_id,kind,amount_cents,card_fee_cents,status,url').eq('company_id',data.company_id).eq('id',data.link_id).single();
   if(l.error||!l.data||l.data.status!=='open'||!l.data.url)return reply({error:'This payment link is not open.'},400);
   const r=await admin.rpc('square_job_info',{target_company:data.company_id,target_job:l.data.job_id});const info=r.data as Info|null;
   const to=String(info?.customer.email??'').trim();if(!info||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))return reply({error:'This customer has no email address. Add one on the Customers screen first.'},400);
   const total=Number(l.data.amount_cents)+Number(l.data.card_fee_cents);
   const mail=payEmail(info.customer.first_name,l.data.kind,total,Number(l.data.card_fee_cents),info.move_date,l.data.url,site);
   const sent=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[to],reply_to:env('CUSTOMER_REPLY_TO')||'move@themoverz.com',subject:mail.subject,html:mail.html,text:mail.text})});
   const out=await sent.json().catch(()=>({}));
   await admin.from('customer_emails').insert({company_id:data.company_id,job_id:l.data.job_id,to_email:to,kind:'pay_link',reason:'manual',subject:mail.subject,status:sent.ok?'sent':'failed',provider_id:out?.id??null,error:sent.ok?null:String(out?.message??sent.status).slice(0,500),sent_by:verified.data.user.id});
   if(!sent.ok)return reply({error:'The email could not be sent: '+(out?.message??sent.status)},502);
   return reply({ok:true,to});
  }
  return reply({error:'Unknown request'},400);
 }catch{return reply({error:'Could not start the payment. Try again.'},500)}
}
Deno.serve(handler);
