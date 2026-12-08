import {createClient} from 'npm:@supabase/supabase-js@2.119.0';

// Square tells us a payment happened (owner request 2026-12-06). Every message is checked against Square's signature
// (HMAC-SHA256 of this function's public address + the exact body, with SQUARE_WEBHOOK_SIGNATURE_KEY). A completed
// payment for one of our pay links is recorded on the job by record_square_payment(), once, however often Square resends.
// Subscribe in Square Developer > Webhooks to: payment.created, payment.updated.

const env=(name:string)=>Deno.env.get(name)??'';
function secretKey(){try{const keys=JSON.parse(env('SUPABASE_SECRET_KEYS')||'{}');if(keys.default)return keys.default}catch{}return env('SUPABASE_SERVICE_ROLE_KEY')}

export async function validSquareSignature(key:string,notificationUrl:string,body:string,signature:string){
 try{
  const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(key),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const bytes=Uint8Array.from(atob(signature),c=>c.charCodeAt(0));
  return await crypto.subtle.verify('HMAC',k,bytes,new TextEncoder().encode(notificationUrl+body));
 }catch{return false}
}

const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const t12=(t:string|null)=>{if(!t)return '';const [h,m]=t.slice(0,5).split(':').map(Number);return `${h%12||12}${m?':'+String(m).padStart(2,'0'):''}${h<12?' AM':' PM'}`};
type BookedJob={customer_name:string;move_date:string;arrival_time:string|null;arrival_window_end:string|null;crew_size:number};
/** Office email: a customer reserved online (owner 2026-12-08: book it and alert the office). sameDay = booked jobs that day, this one included. */
export function bookedOnlineEmail(j:BookedJob,paidCents:number,sameDay:number,appUrl:string){
 const date=new Date(j.move_date.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric',year:'numeric'});
 const time=j.arrival_time?`${t12(j.arrival_time)}${j.arrival_window_end?' - '+t12(j.arrival_window_end):''}`:'no arrival time yet';
 const paid='$'+(paidCents/100).toFixed(2);
 const subject=`Booked online: ${j.customer_name}, ${date}`;
 const lines=[`${j.customer_name} reserved their move online: they agreed to your terms and paid the ${paid} deposit, so the job is now booked.`,
  `Move: ${date}, ${time}, ${j.crew_size} movers.`,
  sameDay>1?`That day now has ${sameDay} booked jobs. Check you have enough crew and trucks, and call the customer if the day is full.`:'No other jobs are booked that day.',
  `Next: assign the crew and truck in the app: ${appUrl}`];
 const html=`<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;max-width:600px">
<h2 style="margin:0 0 12px 0;color:#1a3041">New move booked online</h2>${lines.map((x,i)=>`<p style="margin:0 0 12px 0;${i===2&&sameDay>1?'background:#fff6e0;border-left:4px solid #dba931;padding:10px 12px;':''}">${esc(x)}</p>`).join('')}</div>`;
 return {subject,html,text:lines.join('\n\n')};
}
async function alertOffice(admin:ReturnType<typeof createClient>,orderId:string,paidCents:number){
 const key=env('RESEND_API_KEY');if(!key)return;
 const l=await admin.from('square_pay_links').select('company_id,job_id').eq('order_id',orderId).single();if(l.error||!l.data)return;
 const j=await admin.from('jobs').select('customer_name,move_date,arrival_time,arrival_window_end,crew_size').eq('company_id',l.data.company_id).eq('id',l.data.job_id).single();if(j.error||!j.data)return;
 const day=await admin.from('jobs').select('id',{count:'exact',head:true}).eq('company_id',l.data.company_id).eq('move_date',j.data.move_date).in('status',['booked','in_progress']);
 const mail=bookedOnlineEmail(j.data as BookedJob,paidCents,day.count??1,env('APP_SITE_URL')||'https://app.themoverz.com');
 await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
  body:JSON.stringify({from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[env('OFFICE_EMAIL')||env('CUSTOMER_REPLY_TO')||'move@themoverz.com'],subject:mail.subject,html:mail.html,text:mail.text})});
}

export async function handler(req:Request){
 if(req.method!=='POST')return new Response('POST required',{status:405});
 try{
  const url=env('SUPABASE_URL'),key=env('SQUARE_WEBHOOK_SIGNATURE_KEY');
  if(!url||!key||!secretKey())return new Response('Not configured',{status:503});
  const body=await req.text();if(body.length>200000)return new Response('Too large',{status:413});
  // The exact address saved in Square (override with SQUARE_WEBHOOK_URL if it ever differs).
  const notificationUrl=env('SQUARE_WEBHOOK_URL')||url.replace(/\/$/,'')+'/functions/v1/movers-square-webhook';
  if(!await validSquareSignature(key,notificationUrl,body,req.headers.get('x-square-hmacsha256-signature')??''))return new Response('Invalid signature',{status:403});
  let event;try{event=JSON.parse(body)}catch{return new Response('Invalid body',{status:400})}
  const payment=event?.data?.object?.payment;
  if(!['payment.created','payment.updated'].includes(event?.type)||!payment||payment.status!=='COMPLETED'||!payment.order_id)return new Response('ok');
  const amount=Number(payment.total_money?.amount??payment.amount_money?.amount);
  if(!Number.isSafeInteger(amount)||amount<=0||(payment.total_money?.currency??payment.amount_money?.currency)!=='USD')return new Response('ok');
  const admin=createClient(url,secretKey(),{auth:{persistSession:false,autoRefreshToken:false}});
  const r=await admin.rpc('record_square_payment',{p_order_id:String(payment.order_id),p_payment_id:String(payment.id),p_amount_cents:amount,p_receipt_url:typeof payment.receipt_url==='string'?payment.receipt_url:null});
  if(r.error)return new Response('Try again',{status:503}); // Square retries
  // A "Reserve My Spot" deposit just booked the estimate: tell the office (a failed email never fails the webhook).
  if(r.data==='booked_online')await alertOffice(admin,String(payment.order_id),amount).catch(()=>{});
  // Not a pay link: a crew charge started in the Square app carries "MV-<charge id>" in its note. Recorded here too, in
  // case the phone never came back to the app (recorded once either way).
  const crew=r.data==='unknown'&&typeof payment.note==='string'?/MV-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(payment.note):null;
  const tip=Number(payment.tip_money?.amount??0),paid=Number(payment.amount_money?.amount??amount-tip);
  let charge=crew?.[1]??null;
  // No tag (Square's app doesn't always pass our note on, owner's test 2026-12-08): the charge just started in our app
  // for this exact total. The database only answers when that is unambiguous and not already entered by hand.
  if(!charge&&r.data==='unknown'&&Number.isSafeInteger(paid)&&paid>0){
   const m=await admin.rpc('match_pos_charge',{p_total_cents:paid,p_paid_at:typeof payment.created_at==='string'?payment.created_at:null});
   if(!m.error&&typeof m.data==='string')charge=m.data;
  }
  if(charge){
   const p=await admin.rpc('record_pos_payment',{p_charge:charge,p_order_id:String(payment.order_id),p_payment_id:String(payment.id),p_paid_cents:paid,p_square_tip_cents:tip});
   if(p.error)return new Response('Try again',{status:503});
  }
  return new Response('ok');
 }catch{return new Response('Webhook processing failed',{status:503})}
}
Deno.serve(handler);
