import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {formatWindow} from './windows';
import {formatPhone} from './phone';
import CrewJob from './CrewJob';
import JobTexts from './JobTexts';
import {toDo,type MyItem} from './MyTraining';
import {mapsUrl,telUrl,stopDetails,dayLabel,STATUS_LABELS,SERVICE_LABELS} from './crew';

type JobRow={id:string;move_date:string;arrival_time:string|null;arrival_window_end:string|null;status:string;service_type:string;truck_needed:boolean;truck_name:string|null;customer_name:string;first_address:string;last_address:string;stop_count:number;crew_names:string[];i_am_leader:boolean};
type Detail={id:string;move_date:string;arrival_time:string|null;arrival_window_end:string|null;status:string;service_type:string;truck_needed:boolean;customer_name:string;instructions:string|null;actual_start_at:string|null;actual_end_at:string|null;i_am_leader:boolean;truck:string|null;
 crew:{name:string;role:string}[];stops:{position:number;kind:string;address:string;location_type:string|null;bedrooms:number|null;floor:number|null;unit:string|null;access_notes:string|null}[];
 notes:{id:string;body:string;created_at:string;author:string;mine:boolean}[];
 customer?:{name:string;phone:string|null;phone2:string|null;email:string|null}|null;
 pricing?:{pricing_model:string;crew_size:number;hourly_rate_cents:number|null;flat_rate_cents:number|null;service_charge_cents:number|null;add_ons_cents:number;quoted_total_cents:number|null;deposit_required_cents:number|null};
 add_ons?:{name:string;unit_label:string;quantity:number;total_cents:number}[]};
const money=(c:number|null|undefined)=>c==null?'—':(c/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const todayIn=(tz:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const addDays=(key:string,n:number)=>{const d=new Date(key+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const time=(iso:string|null)=>iso?new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):'';

// Phone-first crew screens: my jobs list → job page. Data comes from crew_jobs / crew_job_detail, which only return
// what the person's role may see (movers: no prices, no customer contact).
export default function CrewHome({companyId,userId,timezone='America/Chicago',onOpenTraining}:{companyId:string;userId:string;timezone?:string;onOpenTraining?:()=>void}){
 const today=todayIn(timezone);
 const [training,setTraining]=useState(0);
 // Reminder only (owner decision): unfinished required training never blocks the crew's jobs.
 useEffect(()=>{let live=true;Promise.resolve(supabase.rpc('my_training',{target_company:companyId})).then(r=>{if(live&&!r.error)setTraining(toDo((r.data??[]) as MyItem[]))}).catch(()=>{});return()=>{live=false}},[companyId]);
 const [jobs,setJobs]=useState<JobRow[]>([]),[openId,setOpenId]=useState<string|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{let live=true;setLoading(true);setError('');
  Promise.resolve(supabase.rpc('crew_jobs',{target_company:companyId,from_date:addDays(today,-1),to_date:addDays(today,120)}))
   .then(r=>{if(!live)return;if(r.error)throw r.error;const rows=(r.data??[]) as JobRow[];setJobs(rows);setOpenId(o=>o&&!rows.some(x=>x.id===o)?null:o)}).catch((e:unknown)=>{if(live)setError(errorText(e,'Could not load your jobs.'))}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,revision,today]);
 // Refresh on return to the app and every minute, so a finished job leaves the list on time.
 useEffect(()=>{const fn=()=>setRevision(n=>n+1);window.addEventListener('focus',fn);const t=setInterval(fn,60000);return()=>{window.removeEventListener('focus',fn);clearInterval(t)}},[]);

 if(openId)return <CrewJob companyId={companyId} jobId={openId} userId={userId} onBack={()=>{setOpenId(null);setRevision(n=>n+1)}}/>;
 // No past jobs for crew (owner 2026-12-09): finished jobs disappear 1 hour after the crew finishes (enforced by the database).
 const visible=jobs.filter(j=>j.move_date>=today||j.status==='in_progress');
 return <section className="panel crew">
  <div className="sectionheading"><h2>My jobs</h2></div>
  {training>0&&<div className="trainingbanner" role="status"><span aria-hidden="true">📚</span><span>You have <b>{training}</b> required training item{training===1?'':'s'} to finish.</span>{onOpenTraining&&<button type="button" className="primary" onClick={onOpenTraining}>Open training</button>}</div>}
  <JobTexts companyId={companyId}/>
  {error&&<p role="alert" className="error">{error}</p>}
  {loading?<p>Loading your jobs…</p>:!visible.length?<div className="empty"><h3>No jobs assigned yet.</h3><p>The office will assign you to jobs. They appear here as soon as they do.</p></div>:
  <div className="crewlist">{visible.map(j=><button type="button" key={j.id} className={'crewcard status-'+j.status+(j.move_date===today&&j.status!=='cancelled'?' today':'')} onClick={()=>setOpenId(j.id)}>
   <span className="crewcardtop"><b>{dayLabel(today,j.move_date)}</b> · {formatWindow(j.arrival_time,j.arrival_window_end)}<span className={'badge '+(j.status==='in_progress'?'badge-pending':j.status==='completed'?'badge-done':j.status==='cancelled'?'badge-off':'badge-on')}>{STATUS_LABELS[j.status]??j.status}</span></span>
   <strong>{j.customer_name}</strong>
   <span className="crewroute">{j.first_address}{j.stop_count>1?<> → {j.last_address}</>:null}{j.stop_count>2?<small> (+{j.stop_count-2} more)</small>:null}</span>
   <span className="muted">{j.service_type!=='full_move'?SERVICE_LABELS[j.service_type]+' · ':''}{j.truck_needed?(j.truck_name??'Truck not assigned yet'):'No truck'}{j.i_am_leader?' · You lead':''}</span>
  </button>)}</div>}
 </section>;
}
