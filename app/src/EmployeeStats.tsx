import {Fragment,useEffect,useMemo,useState} from 'react';
import {supabase} from './supabase';
import {errorText,roleLabel,type Role} from './access';
import {shortDate} from './pay';
import StatsRange,{useStatsRange} from './StatsRange';
import {ATTENDANCE,attendanceLabel,attendanceTone,dayCount,dayRange,onTimeTone,percent,type AttendanceKind,type StatRow,type TimeOffStatus,TIME_OFF_BADGE,TIME_OFF_LABEL} from './stats';

type Request={id:string;user_id:string;display_name:string;start_date:string;end_date:string;reason:string;status:TimeOffStatus;created_at:string;decided_at:string|null;decision_note:string;jobs_those_days:number};
type Event={id:string;user_id:string;day:string;kind:AttendanceKind;job_id:string|null;job_label:string|null;note:string;recorded_at:string};
type Member={user_id:string;display_name:string;role:Role;active:boolean};
type StatJob={job_id:string;move_date:string;customer_name:string;started_at:string|null;on_time:boolean|null;complaint:boolean;damage_note:string|null};
const TONE={good:'badge-on',watch:'badge-pending',bad:'badge-off',none:'badge-done'};
const time=(iso:string|null,tz:string)=>iso?new Date(iso).toLocaleTimeString('en-US',{timeZone:tz,hour:'numeric',minute:'2-digit'}):'—';

/** Office: quality + attendance for each crew member over a date range, time-off requests, and recording attendance. */
export default function EmployeeStats({companyId,timezone='America/Chicago',onChanged}:{companyId:string;timezone?:string;onChanged?:()=>void}){
 const rs=useStatsRange(timezone),{from,to}=rs.range;
 const [rows,setRows]=useState<StatRow[]>([]),[requests,setRequests]=useState<Request[]>([]),[events,setEvents]=useState<Event[]>([]),[members,setMembers]=useState<Member[]>([]);
 const [loading,setLoading]=useState(true),[error,setError]=useState(''),[msg,setMsg]=useState(''),[busy,setBusy]=useState(''),[rev,setRev]=useState(0);
 const [open,setOpen]=useState(''),[jobs,setJobs]=useState<StatJob[]|null>(null),[notes,setNotes]=useState<Record<string,string>>({});
 const [edit,setEdit]=useState<{id:string;kind:AttendanceKind;note:string;day:string;onJob:boolean}|null>(null);
 const [form,setForm]=useState({user_id:'',kind:'called_off' as AttendanceKind,day:rs.today,note:''}),[showForm,setShowForm]=useState(false);

 useEffect(()=>{let live=true;setLoading(true);setError('');
  Promise.all([supabase.rpc('employee_stats',{target_company:companyId,from_date:from,to_date:to}),supabase.rpc('office_time_off',{target_company:companyId,from_date:from,to_date:to}),
   supabase.from('attendance_events').select('id,user_id,day,kind,job_id,job_label,note,recorded_at').eq('company_id',companyId).gte('day',from).lte('day',to).order('day',{ascending:false}),
   supabase.from('company_members').select('user_id,display_name,role,active').eq('company_id',companyId).order('display_name')])
   .then(([s,t,e,m])=>{if(!live)return;const bad=[s,t,e,m].find(r=>r.error);if(bad)throw bad.error;
    setRows((s.data??[]) as StatRow[]);setRequests((t.data??[]) as Request[]);setEvents((e.data??[]) as Event[]);setMembers((m.data??[]) as Member[])})
   .catch((x:unknown)=>{if(live)setError(errorText(x,'Could not load employee stats.'))}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,from,to,rev]);
 // One person's jobs, loaded when their row is opened.
 useEffect(()=>{let live=true;setJobs(null);if(!open)return;
  Promise.resolve(supabase.rpc('employee_stat_jobs',{target_company:companyId,target_user:open,from_date:from,to_date:to})).then(r=>{if(live)setJobs(r.error?[]:(r.data??[]) as StatJob[])});
  return()=>{live=false}},[open,companyId,from,to,rev]);

 const waiting=requests.filter(r=>r.status==='pending'),upcoming=requests.filter(r=>r.status==='approved');
 const crew=members.filter(m=>['crew_leader','mover','owner'].includes(m.role)&&m.active);
 const team=useMemo(()=>rows.reduce((t,r)=>({timed:t.timed+r.timed_jobs,onTime:t.onTime+r.on_time_jobs,ns:t.ns+r.no_shows,co:t.co+r.called_off,le:t.le+r.left_early,off:t.off+r.days_off}),{timed:0,onTime:0,ns:0,co:0,le:0,off:0}),[rows]);
 const nameOf=(id:string)=>members.find(m=>m.user_id===id)?.display_name??'Former staff';

 async function run(key:string,fn:()=>PromiseLike<{error:unknown}>,done:string){setBusy(key);setError('');setMsg('');
  try{const r=await fn();if(r.error)throw r.error;setMsg(done);setRev(n=>n+1);onChanged?.();window.dispatchEvent(new Event('movers:badges'))}catch(e){setError(errorText(e,'Could not save.'))}finally{setBusy('')}}
 const decide=(r:Request,approve:boolean)=>run(r.id,()=>supabase.rpc('decide_time_off',{target_company:companyId,target_id:r.id,approve,note:notes[r.id]??''}),
  approve?`Approved: ${r.display_name}, ${dayRange(r.start_date,r.end_date)}.`:r.status==='approved'?`Time off withdrawn for ${r.display_name}.`:`Declined: ${r.display_name}, ${dayRange(r.start_date,r.end_date)}.`);
 async function record(e:React.FormEvent){e.preventDefault();if(!form.user_id){setError('Choose the person.');return}
  await run('record',()=>supabase.rpc('record_attendance',{target_company:companyId,target_user:form.user_id,kind:form.kind,day:form.day,target_job:null,note:form.note}),`${attendanceLabel(form.kind)} recorded for ${nameOf(form.user_id)}.`);
  setForm(f=>({...f,note:''}))}
 async function saveEdit(e:React.FormEvent){e.preventDefault();if(!edit)return;const x=edit;
  await run('edit',()=>supabase.rpc('update_attendance',{target_company:companyId,target_id:x.id,kind:x.kind,note:x.note,day:x.onJob?null:x.day}),'Attendance record updated.');setEdit(null)}
 const removeEvent=(ev:Event)=>{if(!window.confirm(`Remove this ${attendanceLabel(ev.kind).toLowerCase()} record for ${nameOf(ev.user_id)}?${ev.job_id?' It does not put them back on the job; do that on the job page if needed.':''}`))return;
  run(ev.id,()=>supabase.rpc('delete_attendance',{target_company:companyId,target_id:ev.id}),'Record removed.')};

 return <section className="panel">
  <div className="sectionheading"><h2>Employee stats</h2></div>
  <StatsRange state={rs}/>
  <p className="muted">{dayRange(from,to)} · completed jobs only. <b>On time</b> = the crew pressed Start job by the end of the arrival window (or within 30 minutes of the arrival time when there's no window end).</p>
  {error&&<p role="alert" className="error">{error}</p>}
  {msg&&<p className="success" role="status">{msg}</p>}

  {waiting.length>0&&<div className="timeoffinbox"><h3>Time-off requests waiting <span className="count">{waiting.length}</span></h3>
   {waiting.map(r=><div className="timeoffcard" key={r.id}>
    <div><b>{r.display_name}</b> · {dayRange(r.start_date,r.end_date)} <small className="muted">({dayCount(r.start_date,r.end_date)} day{dayCount(r.start_date,r.end_date)===1?'':'s'}, asked {new Date(r.created_at).toLocaleDateString('en-US',{month:'short',day:'numeric'})})</small>
     {r.reason&&<p className="muted">“{r.reason}”</p>}
     {r.jobs_those_days>0&&<p className="warning">Already on {r.jobs_those_days} job{r.jobs_those_days===1?'':'s'} those days. If you approve, change the crew on {r.jobs_those_days===1?'that job':'those jobs'}.</p>}</div>
    <div className="timeoffactions"><input aria-label={`Note to ${r.display_name} (optional)`} placeholder="Note to them (optional)" maxLength={300} value={notes[r.id]??''} onChange={e=>setNotes(n=>({...n,[r.id]:e.target.value}))}/>
     <button type="button" className="approvebtn" disabled={!!busy} onClick={()=>decide(r,true)}>✓ Approve</button>
     <button type="button" className="declinebtn" disabled={!!busy} onClick={()=>decide(r,false)}>Decline</button></div>
   </div>)}</div>}

  {loading?<p>Loading…</p>:<>
   <div className="kpis">
    <div><span>On-time starts</span><b>{percent(team.onTime,team.timed)}</b><small>{team.onTime} of {team.timed} timed crew jobs</small></div>
    <div><span>No-shows</span><b className={team.ns?'kpi-bad':''}>{team.ns}</b></div>
    <div><span>Called off</span><b>{team.co}</b></div>
    <div><span>Left early</span><b>{team.le}</b></div>
    <div><span>Days off approved</span><b>{team.off}</b></div>
   </div>
   {!rows.length?<div className="empty"><h3>No crew to show yet.</h3><p>Add crew on the Staff tab.</p></div>:
   <div className="tablewrap"><table className="statstable"><thead><tr><th>Name</th><th>Jobs</th><th>On time</th><th>Complaints</th><th>Damage notes</th><th>No-shows</th><th>Called off</th><th>Left early</th><th>Days off</th></tr></thead><tbody>
    {rows.map(r=>{const isOpen=open===r.user_id,mine=events.filter(e=>e.user_id===r.user_id);return <Fragment key={r.user_id}>
     <tr className={'clickrow'+(isOpen?' open':'')} onClick={()=>setOpen(isOpen?'':r.user_id)}>
      <td><button type="button" className="linkbtn" aria-expanded={isOpen}>{isOpen?'▾':'▸'} {r.display_name}</button> <small className="muted">· {roleLabel(r.role as Role)}{!r.active?' · inactive':''}</small>{r.pending_requests>0&&<span className="badge badge-pending">Time off asked</span>}</td>
      <td>{r.jobs_worked}</td>
      <td><span className={'badge '+TONE[onTimeTone(r)]}>{percent(r.on_time_jobs,r.timed_jobs)}</span> <small className="muted">{r.timed_jobs?`${r.on_time_jobs}/${r.timed_jobs}`:''}</small></td>
      <td>{r.complaint_jobs?<span className="badge badge-off">{r.complaint_jobs}</span>:0}</td>
      <td>{r.damage_jobs?<span className="badge badge-pending">{r.damage_jobs}</span>:0}</td>
      <td>{r.no_shows?<span className="badge badge-off">{r.no_shows}</span>:0}</td>
      <td>{r.called_off?<span className={'badge '+TONE[attendanceTone({...r,no_shows:0,left_early:0})]}>{r.called_off}</span>:0}</td>
      <td>{r.left_early?<span className="badge badge-pending">{r.left_early}</span>:0}</td>
      <td>{r.days_off||0}</td></tr>
     {isOpen&&<tr className="detailrow"><td colSpan={9}><div className="statdetail">
      <div><h4>Attendance</h4>{mine.length?<ul className="plainlist">{mine.map(ev=><li key={ev.id}><span className={'badge '+(ev.kind==='no_show'?'badge-off':'badge-pending')}>{attendanceLabel(ev.kind)}</span> {shortDate(ev.day)}{ev.job_label?` · ${ev.job_label}`:''}{ev.note?<small className="muted"> · {ev.note}</small>:null}
       <button type="button" className="linkbtn smallbtn" disabled={!!busy} onClick={()=>setEdit({id:ev.id,kind:ev.kind,note:ev.note,day:ev.day,onJob:!!ev.job_id})}>Edit</button>
       <button type="button" className="linkbtn smallbtn" disabled={!!busy} onClick={()=>removeEvent(ev)}>Remove</button>
       {edit?.id===ev.id&&<form className="settotal" onSubmit={saveEdit}>
        <select aria-label="What happened" value={edit.kind} onChange={e=>setEdit(x=>x&&({...x,kind:e.target.value as AttendanceKind}))}>{ATTENDANCE.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select>
        {!edit.onJob&&<input aria-label="Date" type="date" required value={edit.day} onChange={e=>setEdit(x=>x&&({...x,day:e.target.value}))}/>}
        <input aria-label="Note" maxLength={500} value={edit.note} placeholder="Note" onChange={e=>setEdit(x=>x&&({...x,note:e.target.value}))}/>
        <button className="secondary" disabled={busy==='edit'}>{busy==='edit'?'Saving…':'Save'}</button><button type="button" className="linkbtn" onClick={()=>setEdit(null)}>Cancel</button>
        {edit.onJob&&<small className="muted">Changing the type doesn't change the job's crew.</small>}</form>}</li>)}</ul>:<p className="muted">Nothing recorded in these dates.</p>}</div>
      <div><h4>Jobs ({r.jobs_worked})</h4>{jobs===null?<p>Loading…</p>:jobs.length?<ul className="plainlist">{jobs.map(j=><li key={j.job_id}>{shortDate(j.move_date)} · {j.customer_name}
        {' '}{j.on_time===null?<small className="muted">no start time</small>:<span className={'badge '+(j.on_time?'badge-on':'badge-off')}>{j.on_time?'On time':'Late'} {time(j.started_at,timezone)}</span>}
        {j.complaint&&<span className="badge badge-off">Complaint</span>}{j.damage_note&&<small className="muted"> · Note: {j.damage_note}</small>}</li>)}</ul>:<p className="muted">No completed jobs in these dates.</p>}</div>
     </div></td></tr>}</Fragment>})}
   </tbody></table></div>}

   {upcoming.length>0&&<><h3>Approved time off</h3><ul className="plainlist">{upcoming.map(r=><li key={r.id}><span className={'badge '+TIME_OFF_BADGE[r.status]}>{TIME_OFF_LABEL[r.status]}</span> <b>{r.display_name}</b> · {dayRange(r.start_date,r.end_date)}{r.reason?<small className="muted"> · {r.reason}</small>:null}
    {r.start_date>rs.today&&<button type="button" className="linkbtn smallbtn" disabled={!!busy} onClick={()=>{if(window.confirm(`Withdraw ${r.display_name}'s approved time off (${dayRange(r.start_date,r.end_date)})? They will see it as declined.`))decide(r,false)}}>Withdraw</button>}</li>)}</ul></>}

   <h3>Record attendance</h3>
   {!showForm?<p><button type="button" className="secondary" onClick={()=>setShowForm(true)}>+ Record a no-show, call-off or early leave</button></p>:
   <form onSubmit={record} className="attendanceform">
    <p className="muted">For someone who missed a specific job, use <b>Crew attendance</b> on that job's page instead: it also takes them off the job's crew.</p>
    <div className="fields">
     <label>Person<select required value={form.user_id} onChange={e=>setForm(f=>({...f,user_id:e.target.value}))}><option value="">Choose…</option>{crew.map(m=><option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></label>
     <label>What happened<select value={form.kind} onChange={e=>setForm(f=>({...f,kind:e.target.value as AttendanceKind}))}>{ATTENDANCE.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
     <label>Date<input type="date" required value={form.day} max={form.kind==='called_off'?undefined:rs.today} onChange={e=>setForm(f=>({...f,day:e.target.value}))}/></label>
     <label>Note (optional)<input maxLength={500} value={form.note} onChange={e=>setForm(f=>({...f,note:e.target.value}))} placeholder="e.g. sick, family emergency"/></label>
    </div>
    <div className="formactions"><button className="primary" disabled={busy==='record'}>{busy==='record'?'Saving…':'Save'}</button><button type="button" className="secondary" onClick={()=>setShowForm(false)}>Close</button></div>
   </form>}
  </>}
 </section>;
}
