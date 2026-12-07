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
  // Not a pay link: a crew charge started in the Square app carries "MV-<charge id>" in its note. Recorded here too, in
  // case the phone never came back to the app (recorded once either way).
  const crew=r.data==='unknown'&&typeof payment.note==='string'?/MV-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(payment.note):null;
  if(crew){
   const tip=Number(payment.tip_money?.amount??0),paid=Number(payment.amount_money?.amount??amount-tip);
   const p=await admin.rpc('record_pos_payment',{p_charge:crew[1],p_order_id:String(payment.order_id),p_payment_id:String(payment.id),p_paid_cents:paid,p_square_tip_cents:tip});
   if(p.error)return new Response('Try again',{status:503});
  }
  return new Response('ok');
 }catch{return new Response('Webhook processing failed',{status:503})}
}
Deno.serve(handler);
