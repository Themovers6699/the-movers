import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {ATTENDANCE,attendanceLabel,type AttendanceKind} from './stats';

type Person={user_id:string;display_name:string};
type Event={id:string;user_id:string;kind:AttendanceKind;note:string;recorded_at:string};

/** Office, on a job's page: mark a crew member as a no-show, called off or left early. No-show / called off also
 *  takes them off this job's crew (onRemoved keeps the open job form in step, so a later Save doesn't put them back). */
export default function JobAttendance({companyId,jobId,crew,today,moveDate,onRemoved}:{companyId:string;jobId:string;crew:Person[];today:string;moveDate:string;onRemoved:(userId:string)=>void}){
 const [events,setEvents]=useState<Event[]>([]),[names,setNames]=useState<Record<string,string>>({}),[pick,setPick]=useState(''),[kind,setKind]=useState<AttendanceKind>('no_show'),[note,setNote]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0);
 useEffect(()=>{let live=true;
  Promise.resolve(supabase.from('attendance_events').select('id,user_id,kind,note,recorded_at').eq('company_id',companyId).eq('job_id',jobId).order('recorded_at')).then(async r=>{if(!live||r.error)return;
   const rows=(r.data??[]) as Event[];setEvents(rows);
   // People already taken off the crew are no longer in `crew`: look their names up.
   const ids=[...new Set(rows.map(e=>e.user_id))];if(!ids.length)return;
   const m=await supabase.from('company_members').select('user_id,display_name').eq('company_id',companyId).in('user_id',ids);
   if(live&&!m.error)setNames(Object.fromEntries((m.data??[]).map(x=>[x.user_id,x.display_name])))});
  return()=>{live=false}},[companyId,jobId,rev]);
 const future=moveDate>today,kinds=ATTENDANCE.filter(([k])=>!future||k==='called_off');
 const chosenKind=future?'called_off':kind;
 const name=(id:string)=>crew.find(p=>p.user_id===id)?.display_name??names[id]??'Former crew member';

 async function save(e:React.FormEvent){e.preventDefault();if(!pick||busy)return;const who=name(pick),removes=chosenKind!=='left_early';
  if(removes&&!window.confirm(`Mark ${who} as "${attendanceLabel(chosenKind)}"? This also takes ${who} off this job's crew.`))return;
  setBusy(true);setError('');setMsg('');
  try{const r=await supabase.rpc('record_attendance',{target_company:companyId,target_user:pick,kind:chosenKind,day:null,target_job:jobId,note});if(r.error)throw r.error;
   if(removes)onRemoved(pick);setMsg(`${attendanceLabel(chosenKind)} recorded for ${who}.${removes?` ${who} is off this job's crew; add a replacement under Assign crew members if needed.`:''}`);
   setPick('');setNote('');setRev(n=>n+1)}catch(x){setError(errorText(x,'Could not record attendance.'))}finally{setBusy(false)}}

 return <section className="panel jobpanel">
  <h2>Crew attendance</h2>
  {error&&<p role="alert" className="error">{error}</p>}
  {msg&&<p className="success" role="status">{msg}</p>}
  {events.length>0&&<ul className="plainlist">{events.map(ev=><li key={ev.id}><span className={'badge '+(ev.kind==='no_show'?'badge-off':'badge-pending')}>{attendanceLabel(ev.kind)}</span> <b>{name(ev.user_id)}</b>{ev.note?<small className="muted"> · {ev.note}</small>:null}</li>)}</ul>}
  {crew.length?<form onSubmit={save}>
   <div className="fields">
    <label>Crew member<select value={pick} onChange={e=>setPick(e.target.value)}><option value="">Choose…</option>{crew.map(p=><option key={p.user_id} value={p.user_id}>{p.display_name}</option>)}</select></label>
    <label>What happened<select value={chosenKind} disabled={future} onChange={e=>setKind(e.target.value as AttendanceKind)}>{kinds.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
    <label>Note (optional)<input maxLength={500} value={note} placeholder="e.g. sick" onChange={e=>setNote(e.target.value)}/></label>
   </div>
   <button className="secondary" disabled={!pick||busy}>{busy?'Saving…':'Record'}</button>
   <p className="muted">{future?'Before the move date you can record a call-off. ':''}No-show and called off take the person off this job's crew and show in Employee stats (they also cost points: no-show −50, called off −25); left early keeps them on it.</p>
  </form>:<p className="muted">No crew assigned to this job.</p>}
 </section>;
}
