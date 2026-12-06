import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

type Status={texting:'ok'|'no_phone'|'no_consent'|'stopped';status:string;today:boolean;last:{sent_at:string;eta_minutes:number|null;status:string}|null};
const ETAS=[15,30,45,60,90];
const etaLabel=(m:number)=>m===60?'1 hr':m===90?'1½ hr':`${m} min`;
const time=(iso:string)=>new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
const DELIVERY:Record<string,string>={delivered:'delivered',sent:'sent',failed:'did not go through',undelivered:'did not go through'};
const NO_TEXT:Record<string,string>={no_phone:'This customer has no mobile number on file.',no_consent:'This customer hasn’t agreed to texts.',stopped:'This customer replied STOP to our texts.'};

/** Move day, before the job starts: the crew leader texts the customer "your crew is on the way, about N minutes"
 *  (owner request 2026-12-05). Same rules as the day-before text; the server enforces them. */
export default function OnTheWay({companyId,jobId}:{companyId:string;jobId:string}){
 const [s,setS]=useState<Status|null>(null),[eta,setEta]=useState(30),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[rev,setRev]=useState(0);
 useEffect(()=>{let live=true;supabase.rpc('on_the_way_status',{target_company:companyId,target_job:jobId}).then(r=>{if(live&&!r.error)setS(r.data as Status)});return()=>{live=false}},[companyId,jobId,rev]);
 if(!s||!s.today||s.status!=='booked')return null;
 async function send(){if(busy)return;setBusy(true);setError('');setMessage('');
  try{const r=await supabase.functions.invoke('movers-customer-email',{body:{mode:'on_the_way',company_id:companyId,job_id:jobId,eta_minutes:eta}});
   if(r.error){let m='The text could not be sent. Please call the customer.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   setMessage(`Texted the customer: arriving in about ${etaLabel(eta)}.`);setRev(n=>n+1)}
  catch(e){setError(errorText(e,'The text could not be sent. Please call the customer.'))}finally{setBusy(false)}}
 const last=s.last;
 return <section className="panel ontheway">
  <div className="sectionheading"><h2>On the way</h2>{last&&<span className={'badge '+(['failed','undelivered'].includes(last.status)?'badge-off':'badge-done')}>Texted {time(last.sent_at)}</span>}</div>
  {s.texting!=='ok'?<p className="muted">{NO_TEXT[s.texting]} Please call them to say you’re on the way.</p>:<>
   <p className="muted">Heading out? Let the customer know when to expect you.</p>
   <span className="fieldlabel">Arriving in about</span>
   <div className="miniswitch etas" role="group" aria-label="Arriving in about">{ETAS.map(m=><button type="button" key={m} className="yes" aria-pressed={eta===m} onClick={()=>setEta(m)}>{etaLabel(m)}</button>)}</div>
   <button type="button" className="primary bigbtn" disabled={busy} onClick={send}>{busy?'Sending…':last?'Send an updated time':'Text the customer: we’re on the way'}</button>
   {last&&<p className="muted">Last text {time(last.sent_at)}{last.eta_minutes?` · about ${etaLabel(last.eta_minutes)}`:''}{DELIVERY[last.status]?` · ${DELIVERY[last.status]}`:''}</p>}
  </>}
  {error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status" className="success">{message}</p>}
 </section>;
}
