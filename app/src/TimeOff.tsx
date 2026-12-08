import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {addDays} from './pay';
import {todayIn} from './StatsRange';
import {dayCount,dayRange,TIME_OFF_BADGE,TIME_OFF_LABEL,type TimeOffStatus} from './stats';

type Request={id:string;start_date:string;end_date:string;reason:string;status:TimeOffStatus;decision_note:string;created_at:string};

/** Crew: ask for days off; see the office's answer; cancel before it starts. */
export default function TimeOff({companyId,userId,timezone='America/Chicago'}:{companyId:string;userId:string;timezone?:string}){
 const today=todayIn(timezone);
 const [list,setList]=useState<Request[]>([]),[from,setFrom]=useState(''),[to,setTo]=useState(''),[reason,setReason]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0),[loading,setLoading]=useState(true);
 useEffect(()=>{let live=true;
  Promise.resolve(supabase.from('time_off_requests').select('id,start_date,end_date,reason,status,decision_note,created_at').eq('company_id',companyId).eq('user_id',userId).order('start_date',{ascending:false}).limit(50))
   .then(r=>{if(!live)return;if(r.error)setError(errorText(r.error,'Could not load your requests.'));else setList((r.data??[]) as Request[])}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,userId,rev]);
 async function send(e:React.FormEvent){e.preventDefault();if(busy)return;const last=to||from;setBusy(true);setError('');setMsg('');
  try{const r=await supabase.rpc('request_time_off',{target_company:companyId,from_date:from,to_date:last,reason});if(r.error)throw r.error;
   setMsg(`Request sent for ${dayRange(from,last)}. The office will answer here.`);setFrom('');setTo('');setReason('');setRev(n=>n+1)}
  catch(x){setError(errorText(x,'Could not send the request.'))}finally{setBusy(false)}}
 async function cancel(r:Request){if(!window.confirm(`Cancel your time-off request for ${dayRange(r.start_date,r.end_date)}?`))return;setBusy(true);setError('');setMsg('');
  try{const x=await supabase.rpc('cancel_time_off',{target_company:companyId,target_id:r.id});if(x.error)throw x.error;setMsg('Request cancelled.');setRev(n=>n+1)}
  catch(x){setError(errorText(x,'Could not cancel.'))}finally{setBusy(false)}}
 const upcoming=list.filter(r=>r.end_date>=today),past=list.filter(r=>r.end_date<today);
 const row=(r:Request)=><li key={r.id} className="timeoffitem">
  <div><b>{dayRange(r.start_date,r.end_date)}</b> <small className="muted">({dayCount(r.start_date,r.end_date)} day{dayCount(r.start_date,r.end_date)===1?'':'s'})</small> <span className={'badge '+TIME_OFF_BADGE[r.status]}>{TIME_OFF_LABEL[r.status]}</span>
   {r.reason&&<small className="muted"> · {r.reason}</small>}
   {r.decision_note&&<p className="notice">Office: {r.decision_note}</p>}</div>
  {(r.status==='pending'||(r.status==='approved'&&r.start_date>today))&&<button type="button" className="secondary smallbtn" disabled={busy} onClick={()=>cancel(r)}>Cancel</button>}
 </li>;
 return <section className="panel crew">
  <div className="sectionheading"><h2>Time off</h2></div>
  {error&&<p role="alert" className="error">{error}</p>}
  {msg&&<p className="success" role="status">{msg}</p>}
  <form onSubmit={send} className="timeoffform">
   <h3>Ask for days off</h3>
   <div className="pair even">
    <label>First day off<input type="date" required min={today} value={from} onChange={e=>{setFrom(e.target.value);if(to&&to<e.target.value)setTo('')}}/></label>
    <label>Last day off<input type="date" min={from||today} max={from?addDays(from,30):undefined} value={to} onChange={e=>setTo(e.target.value)}/></label>
   </div>
   <small className="muted">One day only? Leave “Last day off” empty.</small>
   <label>Reason (optional)<input maxLength={300} value={reason} onChange={e=>setReason(e.target.value)} placeholder="e.g. doctor appointment, family trip"/></label>
   <button className="primary" disabled={busy||!from}>{busy?'Sending…':'Send request'}</button>
  </form>
  <h3>My requests</h3>
  {loading?<p>Loading…</p>:!list.length?<p className="muted">No requests yet.</p>:<>
   {upcoming.length>0&&<ul className="plainlist timeofflist">{upcoming.map(row)}</ul>}
   {past.length>0&&<details><summary>Past requests ({past.length})</summary><ul className="plainlist timeofflist">{past.map(row)}</ul></details>}
  </>}
 </section>;
}
