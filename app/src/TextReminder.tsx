import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {formatPhone} from './phone';
import Conversation from './Conversation';

type Customer={id:string;phone:string|null;sms_consent_at:string|null;sms_consent_source:string|null};
type Sent={id:string;status:string;created_at:string;reason:string|null;error:string|null;kind:string;eta_minutes:number|null};
const label=(t:Sent)=>t.kind==='on_the_way'?`On the way text${t.eta_minutes?` (about ${t.eta_minutes===60?'1 hour':t.eta_minutes===90?'1½ hours':t.eta_minutes+' min'})`:''}`:'Day-before text';
const when=(t:string)=>new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const STATUS:Record<string,string>={reserved:'sending…',accepted:'sending…',queued:'sending…',sending:'sending…',sent:'sent',delivered:'delivered ✓',undelivered:'not delivered',failed:'failed'};

/** Job email panel: the customer's texting permission, STOP status, "send the day-before text now", and text history. */
export default function TextReminder({companyId,jobId,booked}:{companyId:string;jobId:string;booked:boolean}){
 const [c,setC]=useState<Customer|null>(null),[stopped,setStopped]=useState(false),[sent,setSent]=useState<Sent[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0);
 useEffect(()=>{let live=true;(async()=>{
  const j=await supabase.from('jobs').select('customer_id').eq('company_id',companyId).eq('id',jobId).single();
  if(!live||j.error||!j.data?.customer_id){setC(null);return}
  const [cr,tr]=await Promise.all([supabase.from('customers').select('id,phone,sms_consent_at,sms_consent_source').eq('company_id',companyId).eq('id',j.data.customer_id).single(),
   supabase.from('customer_texts').select('id,status,created_at,reason,error,kind,eta_minutes').eq('company_id',companyId).eq('job_id',jobId).order('created_at',{ascending:false}).limit(8)]);
  if(!live)return;const cust=(cr.data??null) as Customer|null;setC(cust);setSent((tr.data??[]) as Sent[]);
  if(cust?.phone){const sr=await supabase.from('sms_suppressions').select('blocked').eq('company_id',companyId).eq('phone',cust.phone);if(live)setStopped((sr.data??[]).some((x:{blocked:boolean})=>x.blocked))}
 })();return()=>{live=false}},[companyId,jobId,rev]);
 if(!c)return null;
 const validPhone=!!c.phone&&/^\+1[2-9][0-9]{9}$/.test(c.phone);
 async function consent(on:boolean){if(!on&&!window.confirm('Remove texting permission? This customer will stop getting texts from The Movers (day-before and on the way).'))return;setBusy(true);setError('');setMsg('');
  try{const r=await supabase.rpc('set_customer_sms_consent',{target_company:companyId,target_customer:c!.id,consent:on});if(r.error)throw r.error;setMsg(on?'Saved: the customer agreed to texts.':'Saved: no texts for this customer.');setRev(n=>n+1)}
  catch(e){setError(errorText(e,'Could not save.'))}finally{setBusy(false)}}
 async function sendNow(){if(!window.confirm('Send the day-before reminder text to '+formatPhone(c!.phone)+' now?'))return;setBusy(true);setError('');setMsg('');
  try{const r=await supabase.functions.invoke('movers-customer-email',{body:{company_id:companyId,job_id:jobId,channel:'text',kind:'reminder'}});
   if(r.error){let m='Could not send the text.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   if(r.data?.error)throw Error(r.data.error);setMsg(`Text sent to ${formatPhone(r.data?.to)} (${r.data?.segments} segment${r.data?.segments===1?'':'s'}).`);setRev(n=>n+1)}
  catch(e){setError(errorText(e,'Could not send the text.'))}finally{setBusy(false)}}
 // Its own panel near the bottom of the job, above Change history (owner request 2026-12-06), so the deposit and
 // work order sections come first.
 return <section className="panel jobpanel textpanel">
  <h2>Text messages</h2>
  {!validPhone?<p className="muted">No mobile number on file, so no texts. Add one on the Customers screen.</p>:<>
   <label className="inlinecheck"><input type="checkbox" checked={!!c.sms_consent_at} disabled={busy} onChange={e=>consent(e.target.checked)}/>Customer agreed to get texts about their move ({formatPhone(c.phone)})</label>
   {c.sms_consent_at&&<p className="muted">Agreed {when(c.sms_consent_at)} · {c.sms_consent_source==='proposal'?'on the Written Proposal page':'recorded by the office'}</p>}
   {stopped&&<p className="warning">This customer replied <b>STOP</b>, so no texts will be sent. They can text START to your business number to sign up again.</p>}
   {booked&&c.sms_consent_at&&!stopped&&<div className="btnrow"><button type="button" className="sendbtn" disabled={busy} onClick={sendNow}><span aria-hidden="true">💬</span> {busy?'Sending…':sent.some(t=>t.kind==='reminder')?'Resend day-before text':'Send day-before text'}</button></div>}
  </>}
  {validPhone?<Conversation key={rev} companyId={companyId} phone={c.phone!} jobId={jobId}/>
   :sent.length>0&&<ul className="historylist">{sent.map(t=><li key={t.id}>{label(t)} · {STATUS[t.status]??t.status}{t.error&&t.status==='failed'?` (error ${t.error})`:''} · {when(t.created_at)}{t.reason==='auto_day_before'?' · automatic':t.reason==='crew'?' · sent by the crew':''}</li>)}</ul>}
  <p className="error" role="alert">{error}</p><p className="success" role="status">{msg}</p>
 </section>;
}
