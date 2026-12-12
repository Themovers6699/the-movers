import {createClient} from 'npm:@supabase/supabase-js@2.119.0';

// Customer emails, in the owner's own format (owner's sample 2026-11-27):
//  * estimate  -> short "Moving Estimate": banner, name, date/window, addresses, pricing, signature, and (when card
//                 payments are set up) a "Reserve My Spot" button: agree to the terms + pay the deposit = booked.
//  * booked    -> full "Written Proposal": the same plus the *** terms (company_settings.proposal_terms; load_terms for
//                 "Load only"/"Unload only" jobs, which also say so in the subject and first lines), an
//                 "I agree" link, and two PDFs attached (TxDMV Rights & Responsibilities, Limitation of Liability). A copy of exactly what was
//                 sent is kept in job_proposals so the customer's agreement can be proven later.
//  * completed -> "Thank you": a "Click to message us directly" button first, then review links (Google, Facebook, Yelp,
//                 BBB) shown to everyone (no review gating). Skipped for customers who opted out.
// Requests:
//  * office (signed-in owner/office admin): send one of the above for a job; or {mode:'schedule'} to turn the
//    automatic thank-you emails on/off.
//  * {mode:'scheduled'} from pg_cron with the x-movers-cron secret: day-before reminders (booked jobs moving
//    tomorrow, from 10 AM, checklist PDF attached) and thank-you emails due 24 hours after the move.
//  * office {kind:'reminder'} sends the day-before reminder now; {mode:'schedule',which:'review'|'premove'} switches.
//  * {mode:'problem'} from the customer's problem page (link code, no login): saved in job_complaints and emailed
//    to the office inbox with the customer as reply-to.
//  * {mode:'photo_info'|'photo_start'|'photo_done'} from the customer's "Send us photos" page (link code, no login).
// The gateway JWT check is off (config.toml) because cron and customers have no login; every mode checks its own key.
//  * Day-before TEXT (Twilio, same secrets as movers-sms-admin): scheduled with the reminders, or office {channel:'text'}.
//  * {mode:'on_the_way',eta_minutes} from the job's crew leader (or office): "your crew is on the way, about N minutes".
//  * office {mode:'reply',phone,body[,job_id]}: a typed text to a customer (Messages page or the job's conversation).
//  * Crew job TEXTS: sent by the 15-minute scheduler (due_crew_texts decides who and which kind); switch which:'crew_text'.
// Secrets: RESEND_API_KEY (required). Optional: CUSTOMER_EMAIL_FROM, CUSTOMER_REPLY_TO, OFFICE_EMAIL, APP_SITE_URL.

const env=(name:string)=>Deno.env.get(name)??'';
function platformKey(kind:'public'|'secret'){
 const raw=env(kind==='public'?'SUPABASE_PUBLISHABLE_KEYS':'SUPABASE_SECRET_KEYS');
 if(raw){try{const keys=JSON.parse(raw);if(keys.default)return keys.default;}catch{}}
 return env(kind==='public'?'SUPABASE_ANON_KEY':'SUPABASE_SERVICE_ROLE_KEY');
}
function allowed(origin:string){return origin==='https://app.themoverz.com'||origin==='https://the-movers-login-dev.vercel.app'||/^https:\/\/the-movers-login-[a-z0-9]+-the-movers\.vercel\.app$/.test(origin)||/^https:\/\/the-movers-[a-z0-9]+-the-movers\.vercel\.app$/.test(origin)}
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const esc=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
/** Text with **bold** marks -> safe HTML; line breaks are kept (the inventory list). */
export const rich=(s:string)=>esc(s).replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/\n/g,'<br>');
const plain=(s:string)=>s.replace(/\*\*/g,'');
export const dollars=(c:number|null|undefined,cents=false)=>{const v=Number(c??0)/100;return '$'+v.toLocaleString('en-US',{minimumFractionDigits:cents||v%1?2:0,maximumFractionDigits:2})};
const hours=(m:number)=>String(Math.round(m/60*100)/100);
export const mdy=(d:string)=>{const [y,m,day]=d.slice(0,10).split('-');return `${m}/${day}/${y}`};
/** "2-3PM", "11AM-1PM", "8:30-9:30AM", "2PM". */
export function shortWindow(a:string|null,b:string|null){
 if(!a)return '';
 const part=(t:string)=>{const [h,m]=t.slice(0,5).split(':').map(Number);return {n:`${h%12||12}${m?':'+String(m).padStart(2,'0'):''}`,ap:h<12?'AM':'PM'}};
 const s=part(a);if(!b)return s.n+s.ap;const e=part(b);
 return s.ap===e.ap?`${s.n}-${e.n}${e.ap}`:`${s.n}${s.ap}-${e.n}${e.ap}`;
}

/** Upper-case address with the unit right after the street (owner request):
 *  "8888 Mermaid Ave, Dallas, TX 75201" + "1328" -> "8888 MERMAID AVE, UNIT 1328, DALLAS, TX 75201".
 *  When the street and city aren't separated by a comma, the unit goes at the end. */
export function withUnit(address:string,unit:string|null){
 const a=address.trim().toUpperCase(),u=(unit??'').trim().toUpperCase().replace(/^(UNIT|APT\.?|APARTMENT|STE\.?|SUITE|#)\s*/,'');
 if(!u||new RegExp(`(UNIT|APT\\.?|APARTMENT|STE\\.?|SUITE|#)\\s*${u.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`).test(a))return a;
 const parts=a.split(',');
 return parts.length>=3?[parts[0].trim(),`UNIT ${u}`,...parts.slice(1).map(p=>p.trim())].join(', '):`${a}, UNIT ${u}`;
}

type Job={id:string;company_id:string;status:string;service_type?:string|null;customer_id:string|null;customer_name:string;move_date:string;arrival_time:string|null;arrival_window_end:string|null;pick_up_address:string;drop_off_address:string;crew_size:number;pricing_model:string;hourly_rate_cents:number|null;flat_rate_cents:number|null;service_charge_cents:number|null;deposit_required_cents:number|null;minimum_minutes:number;billing_increment_minutes:number;inventory?:string|null};
type Stop={position:number;kind:string;address:string;unit:string|null};
type Line={name:string;quantity:number;total_cents:number};
export type Kind='estimate'|'proposal'|'review'|'reminder';
// ---- Day-before TEXT (owner request 2026-12-02): plain characters only, never more than 2 Twilio segments.
const GSM='@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',GSM_EXT='^{}\\[~]|€';
/** Characters and Twilio segments: 160 for one plain-text segment, 153 each when split; any other character
 *  switches the whole text to Unicode (70, then 67 per segment). */
export function smsSegments(t:string){
 let n=0;for(const c of t){if(GSM.includes(c))n++;else if(GSM_EXT.includes(c))n+=2;else{const u=[...t].length;return {plain:false,chars:u,segments:u<=70?1:Math.ceil(u/67)}}}
 return {plain:true,chars:n,segments:n<=160?1:Math.ceil(n/153)};
}
/** The owner's text (2026-12-02), with a 1-segment fallback if a long date or window ever pushes it past 2 segments. */
export function buildReminderText(job:{move_date:string;arrival_time:string|null;arrival_window_end:string|null}){
 const day=new Date(job.move_date.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'short'})+' '+mdy(job.move_date).slice(0,5);
 const w=shortWindow(job.arrival_time,job.arrival_window_end)||'TBD';
 // No "tomorrow" (owner 2026-12-06): a same-day job sent by hand would read wrong; the day and date say it all.
 const full=`The Movers: Your move is ${day}, arrival ${w}. Please: clear parking for our truck; keep kids & pets safe; remove jewelry, cash, watches, guns, perfume & glass from dressers; empty fridge & grill grease tray. Checklist in your email. Questions? 469-200-6699. Reply STOP to opt out`;
 const s=smsSegments(full);if(s.plain&&s.segments<=2)return full;
 return `The Movers: Your move is ${day}, arrival ${w}. Your checklist is in your email. Questions? 469-200-6699. Reply STOP to opt out`;
}
const twilio=()=>{const sid=env('TWILIO_ACCOUNT_SID'),token=env('TWILIO_AUTH_TOKEN'),from=env('TWILIO_FROM_NUMBER'),service=env('TWILIO_MESSAGING_SERVICE_SID');
 return /^AC[a-f0-9]{32}$/i.test(sid)&&token&&/^\+1[2-9][0-9]{9}$/.test(from)&&(!service||/^MG[a-f0-9]{32}$/i.test(service))?{sid,token,from,service}:null};
/** "On the way" text (owner request 2026-12-05): one plain segment; the customer's first name only when it keeps it so. */
export const ETA_CHOICES=[15,30,45,60,90];
export function buildOnTheWayText(first:string,eta:number){
 const when=eta===60?'1 hour':eta===90?'1 1/2 hours':`${eta} minutes`;
 const make=(name:string)=>`The Movers: Hi${name}! Your moving crew is on the way and should arrive in about ${when}. Questions? 469-200-6699. Reply STOP to opt out`;
 const n=first.trim();const named=/^[A-Za-z][A-Za-z' .-]{0,24}$/.test(n)?make(' '+n):'';
 const s=named?smsSegments(named):null;return s&&s.plain&&s.segments===1?named:make('');
}
// ---- Crew job texts (owner request 2026-12-09, SCOPE 7e): the day before from 10 AM (right away when assigned less
// than 24 hours ahead), first job of the person's day only; an UPDATE text when the date or arrival time changes after
// a text went out, and a "no longer on this job" text when taken off it or the job is cancelled.
// 'welcome' (owner's Twilio campaign, 2026-12-10): the one confirmation text after the crew member taps "I agree"; no job.
export type CrewTextKind='welcome'|'assignment'|'update'|'removed';
export type CrewDue={company_id:string;job_id:string|null;user_id:string;phone:string;kind:CrewTextKind;move_date:string|null;arrival_time:string|null;arrival_window_end:string|null;customer_name:string|null};
export const CREW_WELCOME_TEXT='The Movers: You\'re signed up for texts about your crew job assignments. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.';
/** "7:30AM", "7AM": 30 minutes before the arrival window starts (owner 2026-12-11). */
export function reportTime(arrival:string|null){
 if(!arrival)return '';const [h,m]=arrival.slice(0,5).split(':').map(Number);const t=((h*60+m-30)%1440+1440)%1440;
 return shortWindow(`${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`,null);
}
/** "John S." from "John Smith"; empty when the name has characters that would make the text Unicode. */
export function crewCustomer(name:string){
 const w=name.trim().split(/\s+/).filter(Boolean);if(!w.length)return '';
 const s=w.length>1?`${w[0]} ${w[w.length-1][0]}.`:w[0];
 return /^[A-Za-z][A-Za-z' .-]{0,30}$/.test(s)?s:'';
}
export function buildCrewText(d:Pick<CrewDue,'kind'|'move_date'|'arrival_time'|'arrival_window_end'|'customer_name'>){
 if(d.kind==='welcome'||!d.move_date)return CREW_WELCOME_TEXT;
 const day=new Date(d.move_date.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'short'})+' '+mdy(d.move_date).slice(0,5);
 const who=crewCustomer(d.customer_name??''),forWho=who?` for ${who}`:'';
 const end=(x:string)=>x.endsWith('.')?x:x+'.'; // "for Iris F." already ends the sentence
 if(d.kind==='removed')return `${end(`The Movers: You are no longer on the ${day} job${forWho}`)} Questions? Call the office at 469-200-6699. Reply STOP to opt out`;
 const report=reportTime(d.arrival_time),w=shortWindow(d.arrival_time,d.arrival_window_end);
 const when=report?`Report time ${report} (customer arrival ${w}).`:'Report time: the office will confirm.';
 const head=d.kind==='update'?`The Movers UPDATE: Your job${forWho} is now ${day}.`:end(`The Movers: You are on a job ${day}${forWho}`);
 return `${head} ${when} Details in the crew app. Reply STOP to opt out`;
}
/** Log, then send one crew text through Twilio with a delivery callback. */
async function sendCrewText(admin:Admin,tw:NonNullable<ReturnType<typeof twilio>>,d:CrewDue):Promise<number>{
 const body=buildCrewText(d);
 const ins=await admin.from('crew_texts').insert({company_id:d.company_id,job_id:d.job_id,user_id:d.user_id,to_phone:d.phone,kind:d.kind,move_date:d.move_date,arrival_time:d.arrival_time,body}).select('id').single();
 if(ins.error||!ins.data)return 500;
 const id=ins.data.id as string;
 const done=(sid:string|null,status:string,err:string|null)=>admin.rpc('finish_crew_text',{text_id:id,message_sid:sid,new_status:status,provider_error:err});
 try{
  const form=new URLSearchParams({To:d.phone,From:tw.from,Body:body,StatusCallback:env('SUPABASE_URL').replace(/\/$/,'')+'/functions/v1/movers-sms-webhook?crew_text_id='+id});
  if(tw.service)form.set('MessagingServiceSid',tw.service);
  const r=await fetch('https://api.twilio.com/2010-04-01/Accounts/'+tw.sid+'/Messages.json',{method:'POST',headers:{Authorization:'Basic '+btoa(tw.sid+':'+tw.token),'Content-Type':'application/x-www-form-urlencoded'},body:form,signal:AbortSignal.timeout(20000)});
  const remote=await r.json().catch(()=>({}));
  if(!r.ok){await done(null,'failed',String(remote.code??r.status));return 502}
  if(typeof remote.sid!=='string'||!/^SM[a-f0-9]{32}$/i.test(remote.sid))return 502;
  await done(remote.sid,['accepted','queued','sending','sent','delivered'].includes(remote.status)?remote.status:'queued',null);
  return 200;
 }catch{
  // Unknown outcome: left as "reserved" (counts as sent) so nobody gets the same text twice.
  await admin.from('crew_texts').update({error:'NETWORK_OR_TIMEOUT',updated_at:new Date().toISOString()}).eq('id',id);
  return 502;
 }
}
type Customer={phone:string;customer_id:string|null;first:string};
/** Texting permission and STOP checks shared by every customer text. */
async function textableCustomer(admin:Admin,companyId:string,customerId:string|null):Promise<Customer|Result>{
 const cr=customerId?await admin.from('customers').select('phone,sms_consent_at,first_name,name').eq('company_id',companyId).eq('id',customerId).single():{data:null};
 const phone=String(cr.data?.phone??'');
 if(!/^\+1[2-9][0-9]{9}$/.test(phone))return {status:400,body:{error:'This customer has no valid mobile number. Add one on the Customers screen first.'}};
 if(!cr.data?.sms_consent_at)return {status:400,body:{error:'This customer hasn’t agreed to texts yet. Tick “Customer agreed to texts” first.'}};
 const stop=await admin.from('sms_suppressions').select('blocked').eq('company_id',companyId).eq('phone',phone);
 if((stop.data??[]).some((x:{blocked:boolean})=>x.blocked))return {status:400,body:{error:'This customer replied STOP, so no texts can be sent. They can text START to the business number to sign up again.'}};
 return {phone,customer_id:customerId,first:String(cr.data?.first_name||String(cr.data?.name??'').split(' ')[0]||'')};
}
/** On-the-way text for one booked job moving today: the job's crew leader (or the office); no repeat within 10 minutes, at most 3 per job. */
async function sendOnTheWay(admin:Admin,companyId:string,jobId:string,eta:number,sentBy:string):Promise<Result>{
 const tw=twilio();if(!tw)return {status:503,body:{error:'Texting is not set up yet. Please call the customer instead.'}};
 if(!ETA_CHOICES.includes(eta))return {status:400,body:{error:'Choose how many minutes until you arrive.'}};
 const jr=await admin.from('jobs').select('id,status,customer_id,move_date').eq('company_id',companyId).eq('id',jobId).single();
 if(jr.error||!jr.data)return {status:404,body:{error:'Job not found'}};
 if(jr.data.status!=='booked')return {status:400,body:{error:'The “on the way” text is for booked jobs that haven’t started yet.'}};
 const co=await admin.from('companies').select('timezone').eq('id',companyId).single();
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:String(co.data?.timezone||'America/Chicago'),year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 if(String(jr.data.move_date).slice(0,10)!==today)return {status:400,body:{error:'This move isn’t today, so the “on the way” text can’t be sent.'}};
 const c=await textableCustomer(admin,companyId,jr.data.customer_id);if('status' in c)return {...c,body:{...c.body,error:String(c.body.error)+' Please call the customer instead.'}};
 const prev=await admin.from('customer_texts').select('created_at,status').eq('company_id',companyId).eq('job_id',jobId).eq('kind','on_the_way');
 const sent=((prev.data??[]) as {created_at:string;status:string}[]).filter(t=>!['failed','undelivered'].includes(t.status));
 const last=sent.map(t=>Date.parse(t.created_at)).sort((a,b)=>b-a)[0];
 if(last&&Date.now()-last<10*60000){const at=new Date(last).toLocaleTimeString('en-US',{timeZone:String(co.data?.timezone||'America/Chicago'),hour:'numeric',minute:'2-digit'});
  return {status:409,body:{error:`Already texted at ${at}. You can send an update 10 minutes after that.`}}}
 if(sent.length>=3)return {status:409,body:{error:'Already texted 3 times for this move. Please call the customer instead.'}};
 return deliverText(admin,tw,companyId,jobId,c,'on_the_way','crew',buildOnTheWayText(c.first,eta),sentBy,eta);
}
/** Day-before text for one booked job: only with texting permission, never to a number that replied STOP. Logged in customer_texts. */
async function sendText(admin:Admin,companyId:string,jobId:string,reason:string,sentBy:string|null):Promise<Result>{
 const tw=twilio();if(!tw)return {status:503,body:{error:'Texting is not set up yet (Twilio settings are missing in Edge Function Secrets).'}};
 const jr=await admin.from('jobs').select('id,status,customer_id,move_date,arrival_time,arrival_window_end').eq('company_id',companyId).eq('id',jobId).single();
 if(jr.error||!jr.data)return {status:404,body:{error:'Job not found'}};
 if(jr.data.status!=='booked')return {status:400,body:{error:'The day-before text is for booked jobs only'}};
 const c=await textableCustomer(admin,companyId,jr.data.customer_id);if('status' in c)return c;
 const body=buildReminderText(jr.data as {move_date:string;arrival_time:string|null;arrival_window_end:string|null});
 return deliverText(admin,tw,companyId,jobId,c,'reminder',reason,body,sentBy,null);
}
/** Office reply: typed text made plain (curly quotes and long dashes from phones would make it the costly Unicode kind). */
export const plainReply=(s:string)=>s.replace(/[‘’ʼ]/g,"'").replace(/[“”]/g,'"').replace(/[–—]/g,'-').replace(/…/g,'...').replace(/ /g,' ').replace(/\r\n/g,'\n').trim();
/** Office reply to a number (owner request 2026-12-06): never after STOP; only customers who agreed to texts or texted us in the last 30 days. */
async function sendReply(admin:Admin,companyId:string,phone:string,text:string,jobId:string|null,sentBy:string):Promise<Result>{
 const tw=twilio();if(!tw)return {status:503,body:{error:'Texting is not set up yet (Twilio settings are missing in Edge Function Secrets).'}};
 if(!/^\+1[2-9][0-9]{9}$/.test(phone))return {status:400,body:{error:'Invalid phone number'}};
 const body=plainReply(text);
 if(!body)return {status:400,body:{error:'Type a message first.'}};
 if(body.length>480||smsSegments(body).segments>4)return {status:400,body:{error:'Please keep the message shorter (about 3 text messages at most).'}};
 const t=await admin.rpc('reply_target',{target_company:companyId,target_phone:phone});
 if(t.error||!t.data)return {status:500,body:{error:'Could not check this number. Try again.'}};
 const info=t.data as {stopped:boolean;can_reply:boolean;customer:{id:string}|null;job:{id:string}|null};
 if(info.stopped)return {status:400,body:{error:'This customer replied STOP, so no texts can be sent. They can text START to the business number to sign up again.'}};
 if(!info.can_reply)return {status:400,body:{error:'This customer hasn’t agreed to texts and hasn’t texted you lately. Please call them, or tick “Customer agreed to texts” on their job first.'}};
 const recent=await admin.from('customer_texts').select('id').eq('company_id',companyId).eq('to_phone',phone).eq('kind','office').gte('created_at',new Date(Date.now()-86400000).toISOString());
 if(((recent.data??[]) as unknown[]).length>=40)return {status:429,body:{error:'Too many texts to this number today. Please call them instead.'}};
 return deliverText(admin,tw,companyId,jobId??info.job?.id??null,{phone,customer_id:info.customer?.id??null,first:''},'office','office',body,sentBy,null);
}
/** Log, then send through Twilio with a delivery callback. */
async function deliverText(admin:Admin,tw:NonNullable<ReturnType<typeof twilio>>,companyId:string,jobId:string|null,c:Customer,kind:string,reason:string,body:string,sentBy:string|null,eta:number|null):Promise<Result>{
 const phone=c.phone;
 const ins=await admin.from('customer_texts').insert({company_id:companyId,job_id:jobId,customer_id:c.customer_id,to_phone:phone,kind,reason,body,sent_by:sentBy,...(eta?{eta_minutes:eta}:{})}).select('id').single();
 if(ins.error||!ins.data)return {status:500,body:{error:'Could not log the text. Nothing was sent.'}};
 const id=ins.data.id as string;
 const done=(sid:string|null,status:string,err:string|null)=>admin.rpc('finish_customer_text',{text_id:id,message_sid:sid,new_status:status,provider_error:err});
 try{
  const form=new URLSearchParams({To:phone,From:tw.from,Body:body,StatusCallback:env('SUPABASE_URL').replace(/\/$/,'')+'/functions/v1/movers-sms-webhook?text_id='+id});
  if(tw.service)form.set('MessagingServiceSid',tw.service);
  const r=await fetch('https://api.twilio.com/2010-04-01/Accounts/'+tw.sid+'/Messages.json',{method:'POST',headers:{Authorization:'Basic '+btoa(tw.sid+':'+tw.token),'Content-Type':'application/x-www-form-urlencoded'},body:form,signal:AbortSignal.timeout(20000)});
  const remote=await r.json().catch(()=>({}));
  if(!r.ok){await done(null,'failed',String(remote.code??r.status));return {status:502,body:{error:`Twilio did not accept the text (error ${remote.code??r.status}).`}}}
  if(typeof remote.sid!=='string'||!/^SM[a-f0-9]{32}$/i.test(remote.sid))return {status:502,body:{error:'Twilio’s answer was unclear. Check the Twilio message log before sending again.'}};
  await done(remote.sid,['accepted','queued','sending','sent','delivered'].includes(remote.status)?remote.status:'queued',null);
  return {status:200,body:{ok:true,to:phone,text:body,segments:smsSegments(body).segments}};
 }catch{
  // Unknown outcome: left as "reserved" (not retried automatically) so the customer never gets it twice.
  await admin.from('customer_texts').update({error:'NETWORK_OR_TIMEOUT',updated_at:new Date().toISOString()}).eq('id',id);
  return {status:502,body:{error:'Not sure the text went out (network problem). Check the Twilio message log before sending again.'}};
 }
}

/** The same checklist as a printable PDF (made by tools/docs/pre-move-checklist.cjs), attached to the reminder. */
export const PREMOVE_PDF={path:'docs/pre-move-checklist.pdf',filename:'The-Movers-Pre-Move-Checklist.pdf'};
/** Day-before-the-move checklist (owner's "Getting ready for your move" list, 2026-12-02; item 7 added as a suggestion). */
export const PREMOVE_CHECKLIST:[string,string][]=[
 ['Parking for our truck','Please make sure there is room for our truck to park in the driveway or on the street, as close to your door as possible.'],
 ['Children and pets','For everyone’s safety, please keep children out of the rooms and doorways we are working in, and keep pets secured during pick-up and delivery.'],
 ['Valuables and fragile items','Please remove any jewelry, cash, watches, guns, perfume and glass items from dressers and nightstands before the movers arrive.'],
 ['Refrigerators','Please empty everything out of your refrigerator before we move it.'],
 ['Grills','Please empty the ash and grease (including the grease trap) from your grill before the movers arrive.'],
 ['Our trucks','For safety reasons, customers are not allowed inside our moving trucks.'],
 ['Elevators and parking passes','Moving to or from an apartment or high-rise? Please reserve the elevator and loading area, and arrange any parking pass we will need.']];
export type Content={kind:Kind;updated:boolean;paragraphs:string[];terms:string[];service?:'load_only'|'unload_only'};
/** Load/unload jobs (owner 2026-12-08) get their own terms and say what the job is in the subject and first lines. */
export const loadService=(job:Pick<Job,'service_type'>)=>job.service_type==='load_only'||job.service_type==='unload_only'?job.service_type:undefined;
const SERVICE_WORDS={load_only:['LOADING ONLY','Loading Only'],unload_only:['UNLOADING ONLY','Unloading Only']} as const;
/** The terms for this job: load/unload jobs use the load/unload terms (the regular ones if those are empty). */
export const termsFor=(job:Pick<Job,'service_type'>,set:{proposal_terms?:string|null;load_terms?:string|null}|null)=>
 (loadService(job)&&(set?.load_terms??'').trim()?set?.load_terms:set?.proposal_terms)??'';
/** Review pages (owner, 2026-11-28). */
export const REVIEW_LINKS:[string,string][]=[
 ['Google','https://g.page/r/CU84UO3dB-NqEBM/review'],
 ['Facebook','https://www.facebook.com/themoverstx/reviews'],
 ['Yelp','https://www.yelp.com/biz/the-movers-plano?osq=the+movers&override_cta=Get+pricing+%26+availability'],
 ['BBB','https://writeyour.review/3X7jWr2']];
const BANNER:Record<Kind,[string,string]>={estimate:['brand/email-estimate.jpg','The Movers: Let’s get you moving'],proposal:['brand/email-proposal.jpg','The Movers: Time to move!'],review:['brand/email-review.jpg','Thanks for moving with The Movers!'],reminder:['brand/email-reminder-v2.png','Moving day is almost here. You’re all set: your move date and arrival time are confirmed below.']};
/** PDFs attached to every Written Proposal. The Limitation of Liability is page 2 of the paper contract (owner,
 *  2026-11-28); the crew's work order only asks the customer to initial that they received it. */
export const PROPOSAL_PDFS=[
 {path:'docs/rights-and-responsibilities.pdf',filename:'rights&responsibilities.pdf',label:'Rights & Responsibilities'},
 {path:'docs/limitation-of-liability.pdf',filename:'The-Movers-Limitation-of-Liability.pdf',label:'Limitation of Liability'}];
/** Company address in every customer email signature (owner, 2026-11-28; same as COMPANY in app/src/workorder.ts). */
export const ADDRESS='7700 Windrose Ave #G300, Plano, TX 75024';
const office=()=>env('OFFICE_EMAIL')||env('CUSTOMER_REPLY_TO')||'move@themoverz.com';

/** "Reserve My Spot" (owner 2026-12-08): estimates get the button when card payments are set up, a deposit is due and
 *  the date is ahead. The link opens the agreement page; paying the deposit there books the job. */
export function canReserve(job:Pick<Job,'deposit_required_cents'|'move_date'>,today:string){
 return !!env('SQUARE_ACCESS_TOKEN')&&!!env('SQUARE_LOCATION_ID')&&Number(job.deposit_required_cents??0)>=100&&job.move_date.slice(0,10)>=today}
const chicagoToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const termLines=(terms:string)=>terms.replace(/\r/g,'').split('\n').map(t=>t.trim());
/** Texas 43 TAC §218.56 (owner 2026-12-09): every estimate and Written Proposal says Binding or Not-to-exceed and the
 *  maximum price. Flat rate = Binding, max = flat rate + add-ons; hourly = Not-to-exceed, max = the Pricing page amount
 *  (company_settings.hourly_max_cents). Same rule as app_private.job_proposal() in the database. */
export function proposalMax(job:Pick<Job,'pricing_model'|'flat_rate_cents'>,lines:Pick<Line,'total_cents'>[],hourlyMaxCents:number){
 return job.pricing_model==='flat'
  ?{type:'binding' as const,max_cents:Number(job.flat_rate_cents??0)+lines.reduce((t,l)=>t+Number(l.total_cents),0)}
  :{type:'not_to_exceed' as const,max_cents:hourlyMaxCents}}
export function maximumParagraph(job:Pick<Job,'pricing_model'|'flat_rate_cents'>,lines:Pick<Line,'total_cents'>[],hourlyMaxCents:number){
 const m=proposalMax(job,lines,hourlyMaxCents);
 return m.type==='binding'
  ?`**TYPE OF PROPOSAL- BINDING.** The most you will be required to pay is **${dollars(m.max_cents,true)}** (the flat rate${lines.length?' plus the additional items listed':''}), not counting the 3% card fee if you choose to pay by card.`
  :`**TYPE OF PROPOSAL- NOT-TO-EXCEED.** You pay only for the actual time used, and the most you will be required to pay is **${dollars(m.max_cents,true)}**, not counting the 3% card fee if you choose to pay by card.`}
/** The office's inventory text as tidy lines (blank lines dropped, at most 200 lines). */
export const inventoryLines=(t:string|null|undefined)=>(t??'').replace(/\r/g,'').split('\n').map(x=>x.trim()).filter(Boolean).slice(0,200);
/** The email body as paragraphs with **bold** marks (the proposal's copy is also shown on the agreement page). */
export function buildContent(kind:Kind,job:Job,name:string,stops:Stop[],lines:Line[],terms:string,updated:boolean,firstName='',hourlyMaxCents=1000000):Content{
 const p:string[]=[];
 if(kind==='review'){const hi=(firstName||name).trim();
  return {kind,updated:false,terms:[],paragraphs:[`Hi ${hi},`,
   `Thank you for choosing **THE MOVERS** for your move on **${mdy(job.move_date)}**! We hope everything arrived safely and that you're settling in well.`,
   'Reviews from customers like you help other families find a mover they can trust. Would you take a minute to share your experience?']}}
 // The date, not "tomorrow" (owner 2026-12-06): same-day jobs sent by hand would read wrong.
 if(kind==='reminder')p.push(`Hi ${(firstName||name).trim()},`,`Your move with **THE MOVERS** is on **${new Date(job.move_date.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric'})}**! Here are your move details and a short checklist to help everything go smoothly.`);
 else if(updated)p.push(kind==='proposal'?'**THIS IS AN UPDATED WRITTEN PROPOSAL. IT REPLACES ANY EARLIER PROPOSAL FOR THIS MOVE.**':'**THIS IS AN UPDATED ESTIMATE. IT REPLACES ANY EARLIER ESTIMATE FOR THIS MOVE.**');
 const svc=loadService(job);
 if(kind!=='reminder')p.push(`This is a ${kind==='proposal'?'written proposal':'moving estimate'} for **${name.toUpperCase()}** provided by **THE MOVERS**`);
 if(svc&&kind!=='reminder')p.push(`**SERVICE- ${SERVICE_WORDS[svc][0]}**`);
 const w=shortWindow(job.arrival_time,job.arrival_window_end);
 p.push(w?`**MOVE DATE & ARRIVAL WINDOW- ${mdy(job.move_date)} @ ${w}**`:`**MOVE DATE- ${mdy(job.move_date)} (ARRIVAL WINDOW TO BE CONFIRMED)**`);
 const list=stops.length?stops:[{position:1,kind:'pickup',address:job.pick_up_address,unit:null},{position:2,kind:'dropoff',address:job.drop_off_address,unit:null}].filter(s=>s.address);
 const count=(k:string)=>list.filter(s=>s.kind===k).length;const seen:Record<string,number>={};
 for(const s of list){seen[s.kind]=(seen[s.kind]??0)+1;
  const label=list.length===1?'LOCATION':`${s.kind==='pickup'?'PICK-UP':'DROP-OFF'} LOCATION${count(s.kind)>1?' '+seen[s.kind]:''}`;
  p.push(`**${label}- ${withUnit(s.address,s.unit)}**`)}
 if(kind==='reminder')return {kind,updated:false,paragraphs:p,terms:PREMOVE_CHECKLIST.map(([t,x])=>`**${t}.** ${x}`)};
 const dep=`**DEPOSIT REQUIRED-${dollars(job.deposit_required_cents,true)}**`;
 if(job.pricing_model==='flat')p.push(`This ${svc?'job':'move'} will be completed by a **${job.crew_size}-MAN** crew for a **FLAT RATE OF ${dollars(job.flat_rate_cents)}**. ${dep}`);
 else{const sc=Number(job.service_charge_cents??0);
  p.push(`This ${svc?'job':'move'} should be completed by a **${job.crew_size}-MAN** crew @ **${dollars(job.hourly_rate_cents)}/HR**${sc>0?` plus a **${dollars(sc)} SERVICE CHARGE**`:''}. A **${hours(job.minimum_minutes)}-HOUR** minimum is required, any additional time will be billed in **${job.billing_increment_minutes}-MINUTE** increments. ${dep}`)}
 if(lines.length)p.push(`**ADDITIONAL ITEMS-** ${lines.map(l=>`${Number(l.quantity)} ${l.name.toUpperCase()} (${dollars(l.total_cents)})`).join(', ')}`);
 p.push(maximumParagraph(job,lines,hourlyMaxCents));
 // Inventory list (owner 2026-12-09): in the Written Proposal, so the customer agrees to the items it covers.
 if(kind==='proposal'){const inv=inventoryLines(job.inventory);if(inv.length)p.push('**INVENTORY (THE ITEMS THIS PROPOSAL COVERS)-**\n'+inv.join('\n'))}
 if(kind==='proposal')p.push('**ATTACHED-** The TX DMV "Rights and Responsibilities" pamphlet and our **HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY** (Terms & Conditions). Please read both. On moving day you will be asked to initial that you received them.');
 return {kind,updated,paragraphs:p,terms:kind==='proposal'?terms.replace(/\r/g,'').split('\n').map(t=>t.trim()):[],...(svc?{service:svc}:{})};
}

const P=(html:string,extra='')=>`<p style="margin:0 0 16px 0;font-size:15px;line-height:1.55;${extra}">${html}</p>`;
const button=(href:string,label:string,bg:string,fg:string)=>`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 10px 0;"><tr><td style="background:${bg};border-radius:8px;"><a href="${esc(href)}" style="display:inline-block;min-width:240px;padding:13px 24px;font-size:15px;font-weight:bold;color:${fg};text-decoration:none;text-align:center;">${label}</a></td></tr></table>`;
const signature=(site:string)=>`<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:20px;border-top:1px solid #dddddd;padding-top:16px;width:100%;"><tr>
<td style="width:130px;vertical-align:middle;"><img src="${esc(site)}brand/logo-email.png" alt="The Movers" width="110" style="display:block;width:110px;height:auto;border:0;"></td>
<td style="vertical-align:middle;font-size:13px;line-height:1.6;color:#333333;"><b style="font-size:15px;color:#1a1a1a;">The Movers</b><br>Our Faith Can Move Mountains<br>${ADDRESS}<br>469-200-6699<br><a href="mailto:move@themoverz.com" style="color:#1a3041;">move@themoverz.com</a><br><a href="https://www.themoverz.com" style="color:#1a3041;">www.themoverz.com</a></td></tr></table>`;
const page=(inner:string)=>`<!DOCTYPE html><html lang="en"><body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;"><tr><td>
${inner}
</td></tr></table></td></tr></table></body></html>`;

export function buildEmail(c:Content,site:string,agreeUrl:string|null,problemUrl:string|null=null,photosUrl:string|null=null){
 const base=c.kind==='review'?'Thank you for moving with The Movers!':c.kind==='reminder'?'Your move is coming up! Getting ready checklist':c.kind==='proposal'?(c.updated?'Updated Written Proposal':'Written Proposal'):(c.updated?'Updated Moving Estimate':'Moving Estimate from The Movers');
 const subject=c.service&&(c.kind==='proposal'||c.kind==='estimate')?`${base} (${SERVICE_WORDS[c.service][1]})`:base;
 const banner=`<img src="${esc(site)}${BANNER[c.kind][0]}" alt="${esc(BANNER[c.kind][1])}" width="600" style="display:block;width:600px;max-width:100%;height:auto;border:0;margin:0 0 24px 0;border-radius:6px;">`;
 let body:string;
 if(c.kind==='review'){
  const problem=`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 22px 0;"><tr><td style="background:#fff6e0;border-left:4px solid #dba931;border-radius:6px;padding:16px 18px;">
<p style="margin:0 0 6px 0;font-size:16px;"><b>Questions or concerns regarding your move?</b></p>
<p style="margin:0 0 14px 0;font-size:15px;line-height:1.5;">Please tell us first. We read every message and will do our best to make it right.</p>
${problemUrl?button(problemUrl,'Click to message us directly','#dba931','#1a3041'):''}<p style="margin:4px 0 0 0;font-size:14px;">Or call us at <b>469-200-6699</b>, or simply reply to this email.</p></td></tr></table>`;
  body=c.paragraphs.slice(0,2).map(x=>P(rich(x))).join('\n')+problem+P(rich(c.paragraphs[2]??''))
   +REVIEW_LINKS.map(([n,u])=>button(u,`&#9733; Review us on ${esc(n)}`,'#1a3041','#ffffff')).join('');
 }else if(c.kind==='reminder'){
  const list=`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 20px 0;"><tr><td style="background:#f5f7f9;border-left:4px solid #1a3041;border-radius:6px;padding:16px 18px;">
<p style="margin:0 0 10px 0;font-size:16px;"><b>GETTING READY FOR YOUR MOVE</b></p>
<ol style="margin:0;padding-left:22px;font-size:15px;line-height:1.55;">${c.terms.map(t=>`<li style="margin:0 0 8px 0;">${rich(t)}</li>`).join('')}</ol></td></tr></table>`;
  body=c.paragraphs.map(x=>P(rich(x))).join('\n')+list+P('The checklist is also attached as a PDF you can print or save.','font-size:14px;color:#555555;')+P('Questions, or has anything changed? Just reply to this email or call us at <b>469-200-6699</b>. See you soon!');
 }else{
  const termsHtml=c.terms.length?`<div style="margin:4px 0 18px 0;font-size:14px;line-height:1.55;">${c.terms.map(t=>t?`<div><b>***</b> ${rich(t)}</div>`:'<div style="height:18px"></div>').join('')}</div>`:'';
  const agree=agreeUrl&&c.kind==='estimate'?button(agreeUrl,'Reserve My Spot','#dba931','#1a3041')
   +P('Ready to book? Click <b>Reserve My Spot</b>, agree to our terms and pay your deposit by card. <b>Your move is booked as soon as the deposit is paid.</b>')
   +P('Questions first? Just reply to this email or call <b>469-200-6699</b>.','font-size:14px;color:#555555;')
   :agreeUrl?button(agreeUrl,'I have read and agree to the terms','#dba931','#1a3041')+P('<b>*** PLEASE CLICK THE BUTTON ABOVE, OR RESPOND TO THIS EMAIL, TO CONFIRM THAT YOU HAVE READ AND AGREE TO THE TERMS ***</b>')
   +P('On the next page you can also choose to get <b>text reminders</b> about your move (optional).','font-size:14px;color:#555555;')
   :P('Ready to book, or have questions? Just reply to this email or call <b>469-200-6699</b>.');
  // Customer photos (owner 2026-12-09): a box under the booking button.
  const photos=photosUrl?`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0 18px 0;"><tr><td style="background:#f5f7f9;border-left:4px solid #1a3041;border-radius:6px;padding:16px 18px;">
<p style="margin:0 0 6px 0;font-size:16px;"><b>Upload photos</b></p>
<p style="margin:0 0 14px 0;font-size:15px;line-height:1.5;">Please upload photos here if you're inquiring about a flat rate quote or are concerned about a specific item you need moved.</p>
${button(photosUrl,'Upload photos','#1a3041','#ffffff')}</td></tr></table>`:'';
  body=c.paragraphs.map(x=>P(rich(x))).join('\n')+termsHtml+agree+photos;
 }
 const html=page(banner+body+P('<b>THANK YOU FOR CHOOSING THE MOVERS</b>','margin-top:18px;')+signature(site));
 const text=c.kind==='reminder'
  ?[...c.paragraphs.map(plain),'','GETTING READY FOR YOUR MOVE (also attached as a PDF):',...c.terms.map((t,i)=>`${i+1}. ${plain(t)}`),'','Questions, or has anything changed? Reply to this email or call 469-200-6699. See you soon!']
  :c.kind==='review'
  ?[...c.paragraphs.slice(0,2),'','Questions or concerns regarding your move? Please tell us first. We read every message and will do our best to make it right. Message us directly:',problemUrl??'','(or call 469-200-6699, or reply to this email)','',c.paragraphs[2]??'',...REVIEW_LINKS.map(([n,u])=>`Review us on ${n}: ${u}`)].map(plain)
  :[...c.paragraphs.map(plain),'',...c.terms.map(t=>t?'*** '+plain(t):''),'',
   agreeUrl&&c.kind==='estimate'?`Ready to book? Reserve your spot here: ${agreeUrl}
Agree to our terms and pay your deposit by card. Your move is booked as soon as the deposit is paid.
Questions first? Reply to this email or call 469-200-6699.`
   :agreeUrl?`To confirm that you have read and agree to the terms, open: ${agreeUrl}\n(or simply respond to this email)\nOn that page you can also choose to get text reminders about your move (optional).`:'Ready to book, or have questions? Reply to this email or call 469-200-6699.',
   ...(photosUrl?['',"Please upload photos here if you're inquiring about a flat rate quote or are concerned about a specific item you need moved: "+photosUrl]:[])];
 return {subject,html,text:[...text,'','THANK YOU FOR CHOOSING THE MOVERS','','The Movers · Our Faith Can Move Mountains',ADDRESS,'469-200-6699 · move@themoverz.com · www.themoverz.com'].join('\n')};
}

/** Email to the office about a customer's problem report. */
export function buildComplaintEmail(customer:string,moveDate:string,message:string,phone:string,email:string,appUrl:string){
 const subject=`Customer message: ${customer} (move ${mdy(moveDate)})`;
 const html=page(`<h2 style="margin:0 0 12px 0;">A customer sent a message about their move</h2>
${P(`<b>${esc(customer)}</b> · move on ${esc(mdy(moveDate))}<br>${email?`Email: ${esc(email)}<br>`:''}${phone?`Phone: ${esc(phone)}`:''}`)}
<div style="margin:0 0 16px 0;padding:14px 16px;background:#f5f7f9;border-radius:8px;font-size:15px;line-height:1.55;white-space:pre-wrap;">${esc(message)}</div>
${P(`Reply to this email to answer ${esc(customer)} directly. It is also listed under <b>Complaints</b> in the app: <a href="${esc(appUrl)}">${esc(appUrl)}</a>`)}`);
 const text=[`A customer sent a message about their move`,`${customer} · move on ${mdy(moveDate)}`,email?`Email: ${email}`:'',phone?`Phone: ${phone}`:'','',message,'',`Reply to this email to answer the customer. Also listed under Complaints in the app: ${appUrl}`].filter(x=>x!==undefined).join('\n');
 return {subject,html,text};
}

const b64=(bytes:Uint8Array)=>{let s='';for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s)};
const b64url=(bytes:Uint8Array)=>b64(bytes).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const sha256hex=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2,'0')).join('');
type Admin=ReturnType<typeof createClient>;
type Result={status:number;body:Record<string,unknown>};
const resend=(key:string,payload:Record<string,unknown>)=>fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},signal:AbortSignal.timeout(30000),body:JSON.stringify(payload)});

/** Sends the right email for one job and logs it. sentBy is null for automatic emails. want='reminder' sends the
 *  day-before-the-move checklist instead of the job's usual email (booked jobs only). */
async function sendForJob(admin:Admin,resendKey:string,companyId:string,jobId:string,reason:string,sentBy:string|null,site:string,want?:'reminder'):Promise<Result>{
 const jr=await admin.from('jobs').select('*').eq('company_id',companyId).eq('id',jobId).single();
 if(jr.error||!jr.data)return {status:404,body:{error:'Job not found'}};
 const job=jr.data as Job;
 if(want==='reminder'&&job.status!=='booked')return {status:400,body:{error:'The day-before reminder is for booked jobs only'}};
 const kind:Kind|null=want==='reminder'?'reminder':job.status==='estimate'?'estimate':job.status==='booked'?'proposal':job.status==='completed'?'review':null;
 if(!kind)return {status:400,body:{error:'Emails can be sent for estimates, booked jobs and completed jobs only'}};
 const cr=job.customer_id?await admin.from('customers').select('first_name,last_name,name,email,email_opt_out').eq('company_id',companyId).eq('id',job.customer_id).single():{data:null,error:null};
 const to=(cr.data?.email??'').trim();
 if(!to)return {status:400,body:{error:'This customer has no email address. Add one on the Customers screen first.'}};
 if(kind==='review'&&cr.data?.email_opt_out)return {status:400,body:{error:'This customer asked not to receive emails like this (email opt-out), so no review request was sent.'}};
 const [sr,lr,setr]=await Promise.all([admin.from('job_stops').select('position,kind,address,unit').eq('company_id',companyId).eq('job_id',job.id).order('position'),
  admin.from('job_line_items').select('name,quantity,total_cents').eq('company_id',companyId).eq('job_id',job.id).order('position'),
  admin.from('company_settings').select('proposal_terms,load_terms,hourly_max_cents').eq('company_id',companyId).single()]);
 const terms=termsFor(job,setr.data);
 const name=[cr.data?.first_name,cr.data?.last_name].filter(Boolean).join(' ')||cr.data?.name||job.customer_name;
 const content=buildContent(kind,job,name,(sr.data??[]) as Stop[],(lr.data??[]) as Line[],terms,reason==='date_changed',cr.data?.first_name??'',Number(setr.data?.hourly_max_cents??1000000));

 let agreeUrl:string|null=null,problemUrl:string|null=null,proposalId:string|null=null,linkHash:string|null=null,attachments:{filename:string;content:string}[]|undefined;
 if(kind==='proposal'){
  attachments=[];
  for(const d of PROPOSAL_PDFS){
   const pdf=await fetch(site+d.path,{signal:AbortSignal.timeout(15000)}).catch(()=>null);
   const bytes=pdf?.ok?new Uint8Array(await pdf.arrayBuffer()):null;
   if(!bytes||bytes.length<1000||bytes.length>10_000_000)return {status:502,body:{error:`Could not load the ${d.label} PDF to attach. Nothing was sent; try again.`}};
   attachments.push({filename:d.filename,content:b64(bytes)})}
  const token=b64url(crypto.getRandomValues(new Uint8Array(32)));agreeUrl=site+'?agree='+token;
  const ins=await admin.from('job_proposals').insert({company_id:companyId,job_id:job.id,token_hash:await sha256hex(token),content,to_email:to,sent_by:sentBy}).select('id').single();
  if(ins.error||!ins.data)return {status:500,body:{error:'Could not save the proposal. Nothing was sent.'}};
  proposalId=ins.data.id;
 }
 if(kind==='estimate'&&canReserve(job,chicagoToday())){
  // The page shows the estimate plus the terms the customer agrees to; the email itself stays short.
  const token=b64url(crypto.getRandomValues(new Uint8Array(32)));agreeUrl=site+'?agree='+token;
  const ins=await admin.from('job_proposals').insert({company_id:companyId,job_id:job.id,token_hash:await sha256hex(token),content:{...content,terms:termLines(terms)},to_email:to,sent_by:sentBy}).select('id').single();
  if(ins.error||!ins.data)return {status:500,body:{error:'Could not save the reservation link. Nothing was sent.'}};
  proposalId=ins.data.id;
 }
 if(kind==='reminder'){
  const pdf=await fetch(site+PREMOVE_PDF.path,{signal:AbortSignal.timeout(15000)}).catch(()=>null);
  const bytes=pdf?.ok?new Uint8Array(await pdf.arrayBuffer()):null;
  if(!bytes||bytes.length<1000||bytes.length>10_000_000)return {status:502,body:{error:'Could not load the checklist PDF to attach. Nothing was sent; try again.'}};
  attachments=[{filename:PREMOVE_PDF.filename,content:b64(bytes)}];
 }
 if(kind==='review'){
  const token=b64url(crypto.getRandomValues(new Uint8Array(32)));problemUrl=site+'?problem='+token;linkHash=await sha256hex(token);
  const ins=await admin.from('customer_feedback_links').insert({token_hash:linkHash,company_id:companyId,job_id:job.id});
  if(ins.error)return {status:500,body:{error:'Could not prepare the problem-report link. Nothing was sent.'}};
 }
 // "Send us photos" link in estimates and Written Proposals (owner 2026-12-09).
 let photosUrl:string|null=null,photoHash:string|null=null;
 if(kind==='estimate'||kind==='proposal'){
  const token=b64url(crypto.getRandomValues(new Uint8Array(32)));photoHash=await sha256hex(token);
  const ins=await admin.from('customer_photo_links').insert({token_hash:photoHash,company_id:companyId,job_id:job.id});
  if(ins.error){if(proposalId)await admin.from('job_proposals').delete().eq('id',proposalId);return {status:500,body:{error:'Could not prepare the photo link. Nothing was sent.'}}}
  photosUrl=site+'?photos='+token;
 }
 const mail=buildEmail(content,site,agreeUrl,problemUrl,photosUrl);
 const sent=await resend(resendKey,{from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[to],reply_to:env('CUSTOMER_REPLY_TO')||'move@themoverz.com',subject:mail.subject,html:mail.html,text:mail.text,...(attachments?{attachments}:{})});
 const body=await sent.json().catch(()=>({}));
 if(!sent.ok&&photoHash)await admin.from('customer_photo_links').delete().eq('token_hash',photoHash);
 if(!sent.ok&&proposalId)await admin.from('job_proposals').delete().eq('id',proposalId);
 if(!sent.ok&&linkHash)await admin.from('customer_feedback_links').delete().eq('token_hash',linkHash);
 await admin.from('customer_emails').insert({company_id:companyId,job_id:job.id,customer_id:job.customer_id,to_email:to,kind,reason,subject:mail.subject,status:sent.ok?'sent':'failed',provider_id:body?.id??null,error:sent.ok?null:String(body?.message??sent.status).slice(0,500),sent_by:sentBy});
 if(!sent.ok)return {status:502,body:{error:'The email could not be sent: '+(body?.message??'provider error')}};
 return {status:200,body:{ok:true,to,subject:mail.subject,kind}};
}

/** Email of the signed work order (latest saved PDF) to the customer. */
type TruckAlert={company_id:string;job_id:string;customer_name:string;move_date:string;arrival_time:string|null;arrival_window_end:string|null};
/** Office email: booked jobs with no truck yet, less than 24 hours before arrival. */
export function buildTruckAlert(rows:TruckAlert[],site:string){
 const n=rows.length,line=(r:TruckAlert)=>`${r.customer_name} · ${new Date(r.move_date.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'})} · arrival ${shortWindow(r.arrival_time,r.arrival_window_end)||'not set'}`;
 const subject=`Truck needed: ${n} job${n===1?'':'s'} start${n===1?'s':''} within 24 hours`;
 const html=page(`<img src="${esc(site)}brand/logo-email.png" alt="The Movers" width="130" style="display:block;width:130px;height:auto;border:0;margin:0 0 20px 0;">
${P(`<b style="color:#b91c1c;">${n===1?'This booked job has':'These booked jobs have'} no truck yet</b> and ${n===1?'starts':'start'} in less than 24 hours:`)}
<ul style="margin:0 0 18px 0;padding-left:22px;font-size:15px;line-height:1.6;">${rows.map(r=>`<li>${esc(line(r))}</li>`).join('')}</ul>
${button(site,'Open The Movers app to assign a truck','#1a3041','#ffffff')}
${P('Assign a truck on each job (Jobs page). You get this email once per job and move date.','font-size:13px;color:#666666;')}`);
 const text=[subject,'',...rows.map(r=>'- '+line(r)),'','Assign a truck on each job in The Movers app: '+site].join('\n');
 return {subject,html,text};
}

export function buildWorkOrderEmail(firstName:string,moveDate:string,site:string){
 const subject=`Your signed work order – The Movers (move ${mdy(moveDate)})`;
 // Its own banner (owner's picture 2026-12-06: "Your move is complete. Thank you for moving with us."), not the proposal's.
 const html=page(`<img src="${esc(site)}brand/email-work-order.jpg" alt="Your move is complete. Thank you for moving with us." width="600" style="display:block;width:600px;max-width:100%;height:auto;border:0;margin:0 0 24px 0;border-radius:6px;">
${P(`Hi ${esc(firstName)},`)}${P(`Thank you for moving with <b>THE MOVERS</b>! Attached is your signed work order for your move on <b>${esc(mdy(moveDate))}</b>, with the times, charges, payment and signatures. Please keep it for your records.`)}
${P('Questions about your move or your bill? Just reply to this email or call us at <b>469-200-6699</b>.')}${P('<b>THANK YOU FOR CHOOSING THE MOVERS</b>','margin-top:18px;')}${signature(site)}`);
 const text=[`Hi ${firstName},`,'',`Thank you for moving with THE MOVERS! Attached is your signed work order for your move on ${mdy(moveDate)}. Please keep it for your records.`,'','Questions? Reply to this email or call 469-200-6699.','','The Movers · '+ADDRESS,'469-200-6699 · www.themoverz.com'].join('\n');
 return {subject,html,text};
}

type PayInfo={status:string;bill:{balance_cents:number;paid_cents:number;deposit_paid_cents:number;subtotal_cents:number}|null};
const usd=(c:number)=>'$'+(Number(c)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
/** Why a receipt cannot be sent yet, or '' when the job is completed and paid in full. */
export function paidInFull(i:PayInfo|null){
 if(!i||!i.bill)return 'Could not check the payment for this job. Try again.';
 if(i.status!=='completed')return 'The move is not finished yet, so there is no receipt to send.';
 if(Number(i.bill.balance_cents)>0)return `Not paid in full: ${usd(i.bill.balance_cents)} is still due. Record the payment or send a Square pay link first.`;
 if(Number(i.bill.paid_cents)+Number(i.bill.deposit_paid_cents)<=0)return 'No payment is recorded on this job yet.';
 return '';
}

async function sendWorkOrder(admin:Admin,resendKey:string,companyId:string,jobId:string,sentBy:string,site:string):Promise<Result>{
 const jr=await admin.from('jobs').select('customer_id,customer_name,move_date').eq('company_id',companyId).eq('id',jobId).single();
 if(jr.error||!jr.data)return {status:404,body:{error:'Job not found'}};
 // Never a receipt before the money is in (owner 2026-12-07): finished move, something paid, nothing still due.
 const pay=paidInFull((await admin.rpc('square_job_info',{target_company:companyId,target_job:jobId})).data as PayInfo|null);
 if(pay)return {status:400,body:{error:pay}};
 const cr=jr.data.customer_id?await admin.from('customers').select('first_name,name,email').eq('company_id',companyId).eq('id',jr.data.customer_id).single():{data:null};
 const to=(cr.data?.email??'').trim();
 if(!to)return {status:400,body:{error:'This customer has no email address.'}};
 const dr=await admin.from('job_documents').select('object_path').eq('company_id',companyId).eq('job_id',jobId).eq('kind','work_order').order('created_at',{ascending:false}).limit(1);
 const path=(dr.data??[])[0]?.object_path;
 if(!path)return {status:400,body:{error:'Save the signed work order first.'}};
 const file=await admin.storage.from('job-documents').download(path);
 if(file.error||!file.data)return {status:502,body:{error:'Could not read the saved work order. Try again.'}};
 const bytes=new Uint8Array(await file.data.arrayBuffer());
 const mail=buildWorkOrderEmail(cr.data?.first_name||String(cr.data?.name??jr.data.customer_name).split(' ')[0],jr.data.move_date,site);
 const sent=await resend(resendKey,{from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[to],reply_to:env('CUSTOMER_REPLY_TO')||'move@themoverz.com',subject:mail.subject,html:mail.html,text:mail.text,
  attachments:[{filename:`The-Movers-work-order-${mdy(jr.data.move_date).replace(/\//g,'-')}.pdf`,content:b64(bytes)}]});
 const body=await sent.json().catch(()=>({}));
 await admin.from('customer_emails').insert({company_id:companyId,job_id:jobId,customer_id:jr.data.customer_id,to_email:to,kind:'work_order',reason:'manual',subject:mail.subject,status:sent.ok?'sent':'failed',provider_id:body?.id??null,error:sent.ok?null:String(body?.message??sent.status).slice(0,500),sent_by:sentBy});
 if(!sent.ok)return {status:502,body:{error:'The email could not be sent: '+(body?.message??'provider error')}};
 return {status:200,body:{ok:true,to,subject:mail.subject}};
}

// ---- Customer photos (owner 2026-12-09): the "Send us photos" link in estimate and Written Proposal emails opens a
// page (?photos=<code>, no login). The phone shrinks each photo, asks 'photo_start' for a one-time upload slot in the
// job's customer/ folder, uploads straight to storage, then 'photo_done' checks the file really is a photo and saves
// it on the job (category 'customer'). At most 30 per move, all at once if they like (owner 2026-12-09); the office gets one email per batch.
export const PHOTO_MAX=30;
const PHOTO_BYTES=8_000_000;
const BAD_PHOTO_LINK='This photo link is not valid. Please text or email your photos to The Movers, or call 469-200-6699.';
export function buildPhotoAlert(name:string,moveDate:string,site:string){
 const subject=`Customer photos: ${name} (move ${mdy(moveDate)})`;
 const html=page(`<img src="${esc(site)}brand/logo-email.png" alt="The Movers" width="130" style="display:block;width:130px;height:auto;border:0;margin:0 0 20px 0;">
${P(`<b>${esc(name)}</b> sent photos for the move on <b>${esc(mdy(moveDate))}</b>.`)}
${button(site,'Open The Movers app','#1a3041','#ffffff')}
${P('Open the estimate or job: the photos are under Photos, marked "From customer". You get one email per batch of photos.','font-size:13px;color:#666666;')}`);
 return {subject,html,text:[subject,'','Open the estimate or job in The Movers app to see them (Photos, "From customer"): '+site].join('\n')};
}
async function customerPhotos(admin:Admin,resendKey:string,data:Record<string,unknown>,site:string):Promise<Result>{
 const bad={status:400,body:{error:BAD_PHOTO_LINK}};
 const token=String(data.token??'');
 if(!/^[A-Za-z0-9_-]{32,100}$/.test(token))return bad;
 const link=await admin.from('customer_photo_links').select('company_id,job_id').eq('token_hash',await sha256hex(token)).maybeSingle();
 if(link.error||!link.data)return bad;
 const {company_id,job_id}=link.data as {company_id:string;job_id:string};
 const jr=await admin.from('jobs').select('status,move_date,customer_id,customer_name').eq('company_id',company_id).eq('id',job_id).single();
 if(jr.error||!jr.data)return bad;
 const job=jr.data as {status:string;move_date:string;customer_id:string|null;customer_name:string};
 const open=['estimate','booked','in_progress'].includes(job.status);
 const mine=()=>admin.from('job_photos').select('id',{count:'exact',head:true}).eq('company_id',company_id).eq('job_id',job_id).eq('category','customer');
 const count=(await mine()).count??0;
 if(data.mode==='photo_info'){
  const cr=job.customer_id?await admin.from('customers').select('first_name').eq('company_id',company_id).eq('id',job.customer_id).maybeSingle():{data:null};
  return {status:200,body:{ok:true,first_name:(cr.data as {first_name?:string}|null)?.first_name||job.customer_name.split(' ')[0],move_date:job.move_date,count,max:PHOTO_MAX,open}};
 }
 if(!open)return {status:400,body:{error:'This move is no longer taking photos. Please call The Movers at 469-200-6699.'}};
 if(count>=PHOTO_MAX)return {status:429,body:{error:`You have sent the most photos we can take for one move (${PHOTO_MAX}). Thank you!`}};
 const prefix=`${company_id}/${job_id}/customer/`;
 if(data.mode==='photo_start'){
  const path=prefix+crypto.randomUUID()+'.jpg';
  const slot=await admin.storage.from('job-photos').createSignedUploadUrl(path);
  if(slot.error||!slot.data)return {status:502,body:{error:'The photo could not be sent right now. Please try again.'}};
  return {status:200,body:{ok:true,path,upload_token:slot.data.token}};
 }
 const path=String(data.path??'');
 if(!path.startsWith(prefix)||!/^[0-9a-f-]{36}\.jpg$/.test(path.slice(prefix.length)))return {status:400,body:{error:'The photo could not be saved. Please try again.'}};
 const file=await admin.storage.from('job-photos').download(path);
 if(file.error||!file.data)return {status:400,body:{error:'The photo did not arrive. Please try again.'}};
 const bytes=new Uint8Array(await file.data.arrayBuffer());
 if(bytes.length<100||bytes.length>PHOTO_BYTES||bytes[0]!==0xFF||bytes[1]!==0xD8){
  await admin.storage.from('job-photos').remove([path]);
  return {status:400,body:{error:'Only photos can be sent here.'}};
 }
 const ins=await admin.from('job_photos').insert({company_id,job_id,object_path:path,category:'customer',uploaded_by:null,taken_at:new Date().toISOString()});
 if(ins.error)return (ins.error as {code?:string}).code==='23505'?{status:200,body:{ok:true,count}}:{status:500,body:{error:'The photo could not be saved. Please try again.'}};
 // One office email per batch: only for the first customer photo in 30 minutes.
 const batch=(await mine().gte('created_at',new Date(Date.now()-1800000).toISOString())).count??0;
 if(batch<=1){const mail=buildPhotoAlert(job.customer_name,job.move_date,site);
  await resend(resendKey,{from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[office()],subject:mail.subject,html:mail.html,text:mail.text}).catch(()=>null)}
 return {status:200,body:{ok:true,count:count+1}};
}

export async function handler(req:Request){
 const origin=req.headers.get('origin')??'';
 const headers:Record<string,string>={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
 if(origin&&allowed(origin))headers['Access-Control-Allow-Origin']=origin;
 const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
 if(origin&&!allowed(origin))return reply({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'POST required'},405);
 try{
  const url=env('SUPABASE_URL'),publicKey=platformKey('public'),secretKey=platformKey('secret'),resendKey=env('RESEND_API_KEY');
  if(!url||!publicKey||!secretKey)return reply({error:'Server environment is incomplete'},503);
  if(!resendKey)return reply({error:'Customer emails are not set up yet (RESEND_API_KEY missing in Edge Function Secrets).'},503);
  const raw=await req.text();if(raw.length>12000)return reply({error:'Request too large'},413);
  let data;try{data=JSON.parse(raw)}catch{return reply({error:'Invalid request'},400)}
  if(!data||typeof data!=='object')return reply({error:'Invalid request'},400);
  const admin=createClient(url,secretKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const siteOf=(s:string)=>(s&&allowed(s.replace(/\/$/,''))?s.replace(/\/$/,''):(env('APP_SITE_URL')||'https://app.themoverz.com').replace(/\/$/,''))+'/';

  // 1. Automatic thank-you emails (pg_cron, every 15 minutes).
  if(data.mode==='scheduled'){
   const ok=await admin.rpc('cron_secret_ok',{secret:req.headers.get('x-movers-cron')??''});
   if(ok.error||ok.data!==true)return reply({error:'Not allowed'},403);
   const [due,soon,texts]=await Promise.all([admin.rpc('due_review_jobs',{max_rows:20}),admin.rpc('due_reminder_jobs',{max_rows:20}),admin.rpc('due_reminder_texts',{max_rows:20})]);
   if(due.error||soon.error||texts.error)return reply({error:'Could not list due emails'},500);
   const site=siteOf(String(data.site??''));const results=[];
   for(const d of (soon.data??[]) as {company_id:string;job_id:string}[])results.push((await sendForJob(admin,resendKey,d.company_id,d.job_id,'auto_day_before',null,site,'reminder')).status);
   if(twilio())for(const d of (texts.data??[]) as {company_id:string;job_id:string}[])results.push((await sendText(admin,d.company_id,d.job_id,'auto_day_before',null)).status);
   // Crew job texts (owner request 2026-12-09): the database decides who is due, by the owner's rules.
   const tw=twilio();
   if(tw){const crew=await admin.rpc('due_crew_texts',{max_rows:50});
    for(const d of (crew.error?[]:crew.data??[]) as CrewDue[])results.push(await sendCrewText(admin,tw,d))}
   for(const d of (due.data??[]) as {company_id:string;job_id:string}[])results.push((await sendForJob(admin,resendKey,d.company_id,d.job_id,'auto_24h',null,site)).status);
   // Office alert: booked jobs with no truck, less than 24 hours away (owner request 2026-12-07). One email per run.
   const alerts=await admin.rpc('due_truck_alerts',{max_rows:50});
   const rows=(alerts.error?[]:alerts.data??[]) as TruckAlert[];
   if(rows.length){const mail=buildTruckAlert(rows,site);
    const sent=await resend(resendKey,{from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[office()],subject:mail.subject,html:mail.html,text:mail.text}).catch(()=>null);
    if(sent?.ok){await admin.from('truck_alerts').insert(rows.map(r=>({company_id:r.company_id,job_id:r.job_id,move_date:r.move_date})));results.push(200)}else results.push(502)}
   return reply({ok:true,sent:results.filter(s=>s===200).length,failed:results.filter(s=>s!==200).length});
  }

  // 2. Customer problem report (no login; the link code from the thank-you email).
  if(data.mode==='problem'){
   if(!origin)return reply({error:'Not allowed'},403);
   const token=String(data.token??''),message=String(data.message??'').trim(),phone=String(data.phone??'').trim().slice(0,40);
   if(!/^[A-Za-z0-9_-]{32,100}$/.test(token))return reply({error:'This link is not valid. Please call The Movers at 469-200-6699.'},400);
   if(message.length<3)return reply({error:'Please tell us what happened.'},400);
   if(message.length>5000)return reply({error:'Please keep the message under 5,000 characters.'},400);
   const link=await admin.from('customer_feedback_links').select('company_id,job_id').eq('token_hash',await sha256hex(token)).single();
   if(link.error||!link.data)return reply({error:'This link is not valid. Please call The Movers at 469-200-6699.'},400);
   const {company_id,job_id}=link.data as {company_id:string;job_id:string};
   const recent=await admin.from('job_complaints').select('id',{count:'exact',head:true}).eq('company_id',company_id).eq('job_id',job_id).gte('created_at',new Date(Date.now()-86400000).toISOString());
   if((recent.count??0)>=5)return reply({error:'We already received several messages today. We will contact you soon, or call us at 469-200-6699.'},429);
   const jr=await admin.from('jobs').select('customer_id,customer_name,move_date').eq('company_id',company_id).eq('id',job_id).single();
   if(jr.error||!jr.data)return reply({error:'This link is not valid. Please call The Movers at 469-200-6699.'},400);
   const cr=jr.data.customer_id?await admin.from('customers').select('name,email,phone').eq('company_id',company_id).eq('id',jr.data.customer_id).single():{data:null};
   const name=cr.data?.name||jr.data.customer_name;
   const ins=await admin.from('job_complaints').insert({company_id,job_id,customer_id:jr.data.customer_id,customer_name:name,message,contact_phone:phone||null});
   if(ins.error)return reply({error:'Your message could not be saved. Please call us at 469-200-6699.'},500);
   const mail=buildComplaintEmail(name,jr.data.move_date,message,phone||cr.data?.phone||'',cr.data?.email??'',siteOf(origin));
   const email=(cr.data?.email??'').trim();
   await resend(resendKey,{from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[office()],...(email?{reply_to:email}:{}),subject:mail.subject,html:mail.html,text:mail.text}).catch(()=>null);
   return reply({ok:true});
  }

  // 2b. Customer photos (no login; the link code from an estimate or Written Proposal email).
  if(data.mode==='photo_info'||data.mode==='photo_start'||data.mode==='photo_done'){
   if(!origin)return reply({error:'Not allowed'},403);
   const r=await customerPhotos(admin,resendKey,data,siteOf(origin));return reply(r.body,r.status);
  }

  // 3. Office requests: signed-in owner or office admin of the company.
  const auth=req.headers.get('authorization')??'';
  if(!auth.startsWith('Bearer '))return reply({error:'Sign in first'},401);
  if(!uuid(data.company_id))return reply({error:'Invalid company'},400);
  const userClient=createClient(url,publicKey,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const verified=await userClient.auth.getUser(auth.slice(7));
  if(verified.error||!verified.data.user)return reply({error:'Your login expired. Sign in again.'},401);
  // Signed work order PDF to the customer: the job's crew leader or the office.
  if(data.mode==='work_order'){
   if(!uuid(data.job_id))return reply({error:'Invalid job'},400);
   const uid=verified.data.user.id;
   const [mem,asg]=await Promise.all([admin.from('company_members').select('role,active').eq('company_id',data.company_id).eq('user_id',uid).single(),
    admin.from('job_assignments').select('user_id').eq('company_id',data.company_id).eq('job_id',data.job_id).eq('user_id',uid)]);
   const role=mem.data?.active?mem.data.role:'';
   if(!(['owner','office_admin'].includes(role)||(role==='crew_leader'&&(asg.data??[]).length>0)))return reply({error:'Only the crew leader or the office can send the work order'},403);
   const r=await sendWorkOrder(admin,resendKey,data.company_id,data.job_id,uid,siteOf(origin));
   return reply(r.body,r.status);
  }
  // "On the way" text to the customer: the job's crew leader or the office.
  if(data.mode==='on_the_way'){
   if(!uuid(data.job_id))return reply({error:'Invalid job'},400);
   const uid=verified.data.user.id;
   const [mem,asg]=await Promise.all([admin.from('company_members').select('role,active').eq('company_id',data.company_id).eq('user_id',uid).single(),
    admin.from('job_assignments').select('user_id').eq('company_id',data.company_id).eq('job_id',data.job_id).eq('user_id',uid)]);
   const role=mem.data?.active?mem.data.role:'';
   if(!(['owner','office_admin'].includes(role)||(role==='crew_leader'&&(asg.data??[]).length>0)))return reply({error:'Only the crew leader or the office can text the customer'},403);
   const r=await sendOnTheWay(admin,data.company_id,data.job_id,Number(data.eta_minutes),uid);
   return reply(r.body,r.status);
  }
  const me=await userClient.from('company_members').select('role,active').eq('company_id',data.company_id).eq('user_id',verified.data.user.id).single();
  if(me.error||!me.data?.active||!['owner','office_admin'].includes(me.data.role))return reply({error:'Office access required'},403);

  if(data.mode==='schedule'){
   const which=['premove','premove_text','truck_alert','crew_text'].includes(data.which)?data.which:'review';
   if((which==='premove_text'||which==='crew_text')&&data.enabled===true&&!twilio())return reply({error:'Texting is not set up on this app yet (Twilio settings are missing in Edge Function Secrets).'},503);
   const r=await admin.rpc('configure_email_schedule',{target_company:data.company_id,which,enabled:data.enabled===true,function_url:url.replace(/\/$/,'')+'/functions/v1/movers-customer-email',site:siteOf(origin)});
   if(r.error)return reply({error:'Could not change the automatic emails setting.'},500);
   return reply({ok:true,enabled:data.enabled===true,result:r.data});
  }
  if(data.mode==='reply'){
   if(typeof data.body!=='string'||typeof data.phone!=='string')return reply({error:'Invalid request'},400);
   const r=await sendReply(admin,data.company_id,data.phone,data.body,uuid(data.job_id)?data.job_id:null,verified.data.user.id);
   return reply(r.body,r.status);
  }
  if(!uuid(data.job_id))return reply({error:'Invalid company or job'},400);
  if(data.channel==='text'){const r=await sendText(admin,data.company_id,data.job_id,'manual',verified.data.user.id);return reply(r.body,r.status)}
  const reason=['date_changed','booked','manual'].includes(data.reason)?data.reason:'manual';
  const r=await sendForJob(admin,resendKey,data.company_id,data.job_id,reason,verified.data.user.id,siteOf(origin),data.kind==='reminder'?'reminder':undefined);
  return reply(r.body,r.status);
 }catch{return reply({error:'Could not send the email. Check Edge Function logs.'},500)}
}
Deno.serve(handler);
