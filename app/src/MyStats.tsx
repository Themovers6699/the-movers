import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {shortDate} from './pay';
import StatsRange,{useStatsRange} from './StatsRange';
import {attendanceLabel,BONUS_AT,BONUS_DOLLARS,dayRange,onTimeTone,percent,POINT_RULES,signed,type AttendanceKind,type PointsEntry,type PointsRow,type StatRow} from './stats';
import {PointsBar,PointsHistory} from './CrewPoints';

type Event={id:string;day:string;kind:AttendanceKind;job_label:string|null;note:string};
type StatJob={job_id:string;move_date:string;customer_name:string|null;on_time:boolean|null;complaint:boolean;damage_note:string|null};
const TONE={good:'kpi-good',watch:'kpi-watch',bad:'kpi-bad',none:''};

/** Crew: my own numbers for a date range (never anyone else's). */
export default function MyStats({companyId,userId,timezone='America/Chicago'}:{companyId:string;userId:string;timezone?:string}){
 const rs=useStatsRange(timezone),{from,to}=rs.range;
 const [s,setS]=useState<StatRow|null>(null),[events,setEvents]=useState<Event[]>([]),[jobs,setJobs]=useState<StatJob[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
 useEffect(()=>{let live=true;setLoading(true);setError('');
  Promise.all([supabase.rpc('my_stats',{target_company:companyId,from_date:from,to_date:to}),
   supabase.from('attendance_events').select('id,day,kind,job_label,note').eq('company_id',companyId).eq('user_id',userId).gte('day',from).lte('day',to).order('day',{ascending:false}),
   supabase.rpc('employee_stat_jobs',{target_company:companyId,target_user:userId,from_date:from,to_date:to})])
   .then(([a,b,c])=>{if(!live)return;const bad=[a,b,c].find(r=>r.error);if(bad)throw bad.error;
    setS(((a.data??[]) as StatRow[])[0]??null);setEvents((b.data??[]) as Event[]);setJobs((c.data??[]) as StatJob[])})
   .catch((x:unknown)=>{if(live)setError(errorText(x,'Could not load your stats.'))}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,userId,from,to]);
 // Points don't depend on the date range: they add up until the next $25 bonus.
 const [pts,setPts]=useState<PointsRow|null>(null),[hist,setHist]=useState<PointsEntry[]>([]);
 useEffect(()=>{let live=true;
  Promise.all([supabase.rpc('my_points',{target_company:companyId}),supabase.rpc('points_history',{target_company:companyId,target_user:userId,max_rows:30})])
   .then(([a,b])=>{if(!live)return;if(!a.error)setPts(((a.data??[]) as PointsRow[])[0]??null);if(!b.error)setHist((b.data??[]) as PointsEntry[])});
  return()=>{live=false}},[companyId,userId]);
 return <section className="panel crew">
  {pts&&<div className="mypoints">
   <div className="mypointshead"><span>My points</span><b className={pts.balance<0?'neg':''}>{pts.balance}</b><small>of {BONUS_AT}</small></div>
   <PointsBar balance={pts.balance}/>
   <p>{pts.balance>=BONUS_AT?<b>You earned a ${BONUS_DOLLARS} bonus! The office has been told and will hand it to you.</b>:pts.balance<0?`Earn ${BONUS_AT-pts.balance} more points for a ${BONUS_DOLLARS} bonus.`:`${BONUS_AT-pts.balance} more points to a ${BONUS_DOLLARS} bonus.`}
    {pts.bonuses_paid>0&&<small className="muted"> Bonuses received: {pts.bonuses_paid}.</small>}</p>
   <details><summary>How to earn points</summary><ul className="plainlist">{POINT_RULES.map(r=><li key={r.kind}><span className={'pts '+(r.points!>0?'pts-plus':'pts-minus')}>{signed(r.points!)}</span> {r.label} <small className="muted">· {r.hint}</small></li>)}</ul></details>
   <details><summary>My recent points</summary><PointsHistory entries={hist}/></details>
  </div>}
  <div className="sectionheading"><h2>My stats</h2></div>
  <StatsRange state={rs}/>
  <p className="muted">{dayRange(from,to)} · completed jobs. On time = the crew started by the end of the arrival window.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  {loading?<p>Loading…</p>:s&&<>
   <div className="kpis">
    <div><span>Jobs completed</span><b>{s.jobs_worked}</b></div>
    <div><span>On-time starts</span><b className={TONE[onTimeTone(s)]}>{percent(s.on_time_jobs,s.timed_jobs)}</b><small>{s.timed_jobs?`${s.on_time_jobs} of ${s.timed_jobs} jobs`:'No timed jobs yet'}</small></div>
    <div><span>Complaints</span><b className={s.complaint_jobs?'kpi-bad':''}>{s.complaint_jobs}</b><small>jobs with a customer complaint</small></div>
    <div><span>Damage notes</span><b className={s.damage_jobs?'kpi-watch':''}>{s.damage_jobs}</b><small>on the delivery receipt</small></div>
    <div><span>No-shows</span><b className={s.no_shows?'kpi-bad':''}>{s.no_shows}</b></div>
    <div><span>Called off</span><b className={s.called_off?'kpi-watch':''}>{s.called_off}</b></div>
    <div><span>Left early</span><b className={s.left_early?'kpi-watch':''}>{s.left_early}</b></div>
    <div><span>Days off</span><b>{s.days_off}</b><small>approved</small></div>
   </div>
   {events.length>0&&<><h3>Attendance</h3><ul className="plainlist">{events.map(ev=><li key={ev.id}><span className={'badge '+(ev.kind==='no_show'?'badge-off':'badge-pending')}>{attendanceLabel(ev.kind)}</span> {shortDate(ev.day)}{ev.job_label?` · ${ev.job_label}`:''}{ev.note?<small className="muted"> · {ev.note}</small>:null}</li>)}</ul></>}
   {jobs.length>0&&<><h3>My jobs</h3><ul className="plainlist">{jobs.map(j=><li key={j.job_id}>{shortDate(j.move_date)} · {j.customer_name??'Customer name hidden'}{' '}
    {j.on_time!==null&&<span className={'badge '+(j.on_time?'badge-on':'badge-off')}>{j.on_time?'On time':'Late'}</span>}{j.complaint&&<span className="badge badge-off">Complaint</span>}{j.damage_note&&<span className="badge badge-pending">Damage note</span>}</li>)}</ul></>}
  </>}
 </section>;
}
