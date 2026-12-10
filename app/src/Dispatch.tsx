import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';
import Estimates from './Estimates';
import CancelledJobs from './CancelledJobs';
import {truckLook,UNASSIGNED} from './availability';
import TruckLegend,{chipStyle} from './TruckLegend';
import {calendarDays,occursOn,movePage,loadRange,addDays} from './calendar';
import {offOn,dayItems,initials} from './availability';
// Compact calendar (owner request 2026-12-09): a small month grid like the estimate date picker, so a phone shows
// the whole month at once; tap a day to list its jobs below. The choice is remembered on each device.
const COMPACT_KEY='movers.compactCalendar';
const startCompact=()=>{try{const v=localStorage.getItem(COMPACT_KEY);if(v==='1'||v==='0')return v==='1'}catch{/* private mode */}return typeof window!=='undefined'&&window.innerWidth<700};
import {useDaysOff} from './daysOff';
import {formatWindow} from './windows';
import EmailPrompt from './EmailPrompt';
import JobSearch from './JobSearch';
import {errorText} from './access';
const SERVICE_LABELS:Record<string,string>={load_only:'Load only',unload_only:'Unload only',pack_only:'Pack only',same_complex:'Same complex'};
type Job={booked_online_at?:string|null;id:string;customer_name:string;move_date:string;arrival_time:string|null;scheduled_minutes:number;status:string;truck_id:string|null;truck_label:string|null;crew_size:number;quoted_total_cents:number|null;arrival_window_end:string|null;service_type:string;truck_needed:boolean;row_version:number};
type Assignment={job_id:string;user_id:string;crew_display_name:string};
type Truck={id:string;name:string;active:boolean;color:string};
const today=(timezone='America/Chicago')=>new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const fmt=(key:string)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'}).format(new Date(key+'T12:00:00Z'));
const money=(n:number|null)=>n===null?'Not quoted':(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
export default function Dispatch({companyId,calendar=false,onSaved,timezone='America/Chicago'}:{companyId:string;calendar?:boolean;onSaved:()=>void;timezone?:string}){
 const [notice,setNotice]=useState('');
 const [jobs,setJobs]=useState<Job[]>([]),[assignments,setAssignments]=useState<Assignment[]>([]),[trucks,setTrucks]=useState<Truck[]>([]),[selected,setSelected]=useState(''),[revision,setRevision]=useState(0),[view,setView]=useState<'day'|'week'|'month'>('month'),[date,setDate]=useState(()=>today(timezone)),[error,setError]=useState(''),[loading,setLoading]=useState(true),[showCancelled,setShowCancelled]=useState(false),[manage,setManage]=useState(false),[truckName,setTruckName]=useState(''),[busy,setBusy]=useState(false),[search,setSearch]=useState(''),[mode,setMode]=useState<'upcoming'|'calendar'|'search'|'cancelled'>('calendar'),[upDays,setUpDays]=useState(7),[dragging,setDragging]=useState(''),[dropDay,setDropDay]=useState(''),[emailFor,setEmailFor]=useState<{id:string;name:string;detail:string}|null>(null);
 // Jobs page: Calendar (default, owner 2026-12-08: most used) | Upcoming (grouped by day from today) | Search | Cancelled.
 const isCal=mode==='calendar',now=today(timezone);
 const [compact,setCompactState]=useState(startCompact);
 const setCompact=(v:boolean)=>{setCompactState(v);try{localStorage.setItem(COMPACT_KEY,v?'1':'0')}catch{/* private mode */}};
 // Upcoming also loads the last 14 days, to catch jobs still in progress or past jobs never finished.
 const [from,to]=isCal?loadRange(compact?'month':view,date,true,''):[addDays(now,-14),addDays(now,upDays)];
 // Load only the dates on screen (plus a week before, for multi-day jobs). With years of past moves imported,
 // loading everything would hit the 1,000-row API limit and slow the page down.
 useEffect(()=>{if(mode==='search'||mode==='cancelled'){setLoading(false);return}let live=true;setLoading(true);setError('');(async()=>{try{
  const [jr,tr]=await Promise.all([supabase.from('jobs').select('*').eq('company_id',companyId).neq('status','estimate').gte('move_date',from).lte('move_date',to).order('move_date').order('arrival_time').limit(1000),supabase.from('trucks').select('id,name,active,color').eq('company_id',companyId).order('name')]);
  if(jr.error)throw jr.error;if(tr.error)throw tr.error;
  const list=(jr.data??[]) as Job[];const ids=list.map(j=>j.id);const found:Assignment[]=[];
  for(let i=0;i<ids.length;i+=100){const ar=await supabase.from('job_assignments').select('job_id,user_id,crew_display_name').eq('company_id',companyId).in('job_id',ids.slice(i,i+100));if(ar.error)throw ar.error;found.push(...((ar.data??[]) as Assignment[]))}
  if(!live)return;setJobs(list);setAssignments(found);setTrucks(tr.data??[]);if(list.length>=1000)setError('Showing the first 1,000 jobs in this range.');
 }catch(e){if(live)setError(e instanceof Error?e.message:typeof e==='object'&&e&&'message' in e?String((e as {message:unknown}).message):'Could not load dispatch.')}finally{if(live)setLoading(false)}})();return()=>{live=false}},[companyId,revision,from,to,mode]);
 // Approved days off (owner 2026-12-08): an orange "Name – Off" line on each day, so jobs aren't booked short-handed.
 const daysOff=useDaysOff(companyId,from,to,mode==='calendar'||mode==='upcoming',revision);
 const offLine=(day:string)=>{const off=offOn(daysOff,day);return off.length?<div className="offlist">{off.map(o=><span key={o.user_id} className="offchip">{o.name} – Off</span>)}</div>:null};
 useEffect(()=>{const fn=()=>{if(!selected)setRevision(n=>n+1)};window.addEventListener('focus',fn);const timer=setInterval(fn,60000);return()=>{window.removeEventListener('focus',fn);clearInterval(timer)}},[selected]);
 // Booked jobs that need a truck and have none yet (owner request 2026-12-07); "urgent" = less than 24 hours before arrival.
 const [noTruck,setNoTruck]=useState<{id:string;customer_name:string;move_date:string;arrival_time:string|null;urgent:boolean}[]>([]);
 useEffect(()=>{let live=true;supabase.from('jobs').select('id,customer_name,move_date,arrival_time').eq('company_id',companyId).eq('status','booked').eq('truck_needed',true).is('truck_id',null).gte('move_date',now).order('move_date').order('arrival_time').limit(50)
  .then(r=>{if(!live||r.error)return;const p=new Intl.DateTimeFormat('en-US',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
   const nowMin=Number(p.find(x=>x.type==='hour')?.value)*60+Number(p.find(x=>x.type==='minute')?.value);
   setNoTruck(((r.data??[]) as {id:string;customer_name:string;move_date:string;arrival_time:string|null}[]).map(j=>{const days=(Date.parse(j.move_date+'T00:00:00Z')-Date.parse(now+'T00:00:00Z'))/86400000;
    const [h,m]=(j.arrival_time??'08:00').slice(0,5).split(':').map(Number);return {...j,urgent:days*1440+h*60+m-nowMin<1440}}))});
  return()=>{live=false}},[companyId,revision,now,timezone]);
 // Truck color picker (Manage trucks): shown at once, saved a moment after the last change.
 const colorTimer=useRef<Record<string,number>>({});
 function setTruckColor(t:Truck,color:string){setTrucks(ts=>ts.map(x=>x.id===t.id?{...x,color}:x));window.clearTimeout(colorTimer.current[t.id]);
  colorTimer.current[t.id]=window.setTimeout(async()=>{const r=await supabase.from('trucks').update({color}).eq('company_id',companyId).eq('id',t.id);if(r.error)setError('Could not save the truck color.')},600)}
 const refresh=()=>{setRevision(n=>n+1);onSaved()};
 async function saveTruck(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');try{const r=await supabase.from('trucks').insert({company_id:companyId,name:truckName.trim()});if(r.error)throw r.error;setTruckName('');refresh()}catch(e){setError(typeof e==='object'&&e&&'message'in e?String(e.message):'Could not add truck.')}finally{setBusy(false)}}
 async function editTruck(t:Truck){const name=window.prompt('Truck name',t.name);if(!name?.trim())return;setBusy(true);setError('');try{const r=await supabase.from('trucks').update({name:name.trim()}).eq('company_id',companyId).eq('id',t.id).select('id').single();if(r.error)throw r.error;refresh()}catch(e){setError(typeof e==='object'&&e&&'message'in e?String(e.message):'Could not update truck.')}finally{setBusy(false)}}
 const money2=(c:number|null|undefined)=>c==null?'':(c/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
 // Drag a booked job's card onto another day: same conflict check and pricing as editing the job by hand.
 async function dropOn(day:string,id:string){setDragging('');setDropDay('');const j=jobs.find(x=>x.id===id);if(!j||j.move_date===day||busy)return;
  if(!window.confirm(`Move ${j.customer_name} from ${fmt(j.move_date)} to ${fmt(day)}?`))return;
  setBusy(true);setError('');setNotice('');
  try{const r=await supabase.rpc('reschedule_job',{target_company:companyId,target_job:id,new_date:day,expected_version:j.row_version});if(r.error)throw r.error;
   const d=r.data as {changed:boolean;old_rate_cents:number|null;new_rate_cents:number|null;new_total_cents:number|null};
   const rate=d.old_rate_cents!==d.new_rate_cents&&d.new_rate_cents!=null?` The ${d.new_rate_cents>(d.old_rate_cents??0)?'weekend':'weekday'} rate now applies: ${money2(d.new_rate_cents)}/hour (was ${money2(d.old_rate_cents)}). New estimated total ${money2(d.new_total_cents)}.`:'';
   setNotice(`${j.customer_name} moved to ${fmt(day)}.${rate}`);refresh();
   setEmailFor({id,name:j.customer_name,detail:`Moved to ${fmt(day)}.${rate}`})}
  catch(e){setError(errorText(e,'Could not move the job.'))}finally{setBusy(false)}}
 const visible=jobs.filter(j=>(showCancelled||j.status!=='cancelled')&&j.customer_name.toLowerCase().includes(search.toLowerCase()));
 /** Upcoming: in progress, past jobs never finished, then each day from today (empty days shown too). */
 function upcoming(){
  const inProgress=visible.filter(j=>j.status==='in_progress'),stale=visible.filter(j=>j.status==='booked'&&j.move_date<now);
  const days=Array.from({length:upDays},(_,i)=>addDays(now,i));
  const label=(d:string)=>d===now?'Today':d===addDays(now,1)?'Tomorrow':'';
  const group=(key:string,title:React.ReactNode,list:Job[],cls='',day='')=><section key={key} className={'upgroup '+cls}><h3>{title}<span className="count">{list.length} job{list.length===1?'':'s'}</span></h3>{day&&offLine(day)}{list.length?<div className="upcards">{list.map(jobCard)}</div>:<p className="no-jobs">No jobs</p>}</section>;
  return <div className="upcoming">
   {inProgress.length>0&&group('progress','In progress',inProgress,'progress')}
   {stale.length>0&&group('stale',<>Past date, not finished <small className="muted">· open each to finish or cancel it</small></>,stale,'stale')}
   {days.map(d=>group(d,<>{label(d)&&<b>{label(d)} · </b>}{fmt(d)}</>,visible.filter(j=>j.status!=='in_progress'&&occursOn(j,d)),d===now?'today':'',d))}
   {upDays<120&&<button type="button" className="secondary morebtn" onClick={()=>setUpDays(n=>Math.min(120,n+7))}>Show the next 7 days</button>}
  </div>}
 /** Compact calendar: the month as a small grid (like the estimate date picker), the chosen day's jobs below it. */
 function compactCalendar(){
  const month=date.slice(0,7),first=month+'-01',lead=new Date(first+'T12:00:00Z').getUTCDay(),count=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate();
  const days=Array.from({length:count},(_,i)=>addDays(first,i));
  const active=(d:string)=>visible.filter(j=>j.status!=='cancelled'&&occursOn(j,d));
  const picked=visible.filter(j=>occursOn(j,date)),pickedActive=picked.filter(j=>j.status!=='cancelled');
  const movers=new Set(pickedActive.flatMap(j=>assignments.filter(a=>a.job_id===j.id).map(a=>a.user_id)));
  return <div className="compactcal">
   <div className="datehead"><button type="button" className="secondary" aria-label="Previous month" onClick={()=>setDate(movePage(date,'month',-1))}>‹</button><b>{new Date(first+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',month:'long',year:'numeric'})}</b><button type="button" className="secondary" aria-label="Next month" onClick={()=>setDate(movePage(date,'month',1))}>›</button></div>
   <div className="dategrid">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=><span key={d} className="dow">{d}</span>)}
    {Array.from({length:lead},(_,i)=><span key={'x'+i}/>)}
    {days.map(d=>{const items=dayItems(active(d),trucks),off=offOn(daysOff,d);
     return <button type="button" key={d} className={'dateday'+(d===date?' selected':'')+(d===now?' today':'')+(d<now?' past':'')+(items.length?' busy':'')} aria-pressed={d===date} onClick={()=>setDate(d)} aria-label={`${fmt(d)}: ${items.length?`${items.length} job${items.length===1?'':'s'}`:'no jobs'}${off.length?`, off: ${off.map(o=>o.name).join(', ')}`:''}`}>
      <span className="daynum">{Number(d.slice(8))}</span>{off.slice(0,2).map(o=><span key={'off'+o.user_id} className="dayjob dayoff" title={`${o.name}: day off`}>{initials(o.name)}-Off</span>)}{off.length>2&&<span className="dayoff dayjob">+{off.length-2} off</span>}{items.slice(0,3).map(x=><span key={x.id} className={'dayjob truckchip '+x.kind} style={chipStyle(x)} title={x.name}>{x.label}</span>)}{items.length>3&&<span className="daymore">+{items.length-3} more</span>}
     </button>})}
   </div>
   <TruckLegend trucks={trucks}/>
   <section className="upgroup compactday"><h3>{date===now&&<b>Today · </b>}{fmt(date)}<span className="count">{pickedActive.length} job{pickedActive.length===1?'':'s'} · {movers.size} movers</span></h3>{offLine(date)}{picked.length?<div className="upcards">{picked.map(jobCard)}</div>:<p className="no-jobs">No jobs</p>}</section>
  </div>}
 function jobCard(j:Job){const crew=assignments.filter(a=>a.job_id===j.id);const look=truckLook(j,trucks);return <button className={'dispatch-job truck-'+look.kind+' '+(j.status==='cancelled'?'cancelled':'')+(dragging===j.id?' dragging':'')} key={j.id} style={{borderLeftColor:look.kind==='unassigned'?UNASSIGNED:look.color}} onClick={()=>setSelected(j.id)} draggable={isCal&&!compact&&j.status==='booked'} title={isCal&&!compact&&j.status==='booked'?'Drag to another day to reschedule':undefined} onDragStart={e=>{e.dataTransfer.setData('text/plain',j.id);e.dataTransfer.effectAllowed='move';setDragging(j.id)}} onDragEnd={()=>{setDragging('');setDropDay('')}}><span className="jobtop">{formatWindow(j.arrival_time,j.arrival_window_end)} · {j.status.replaceAll('_',' ')}</span><strong>{j.customer_name}</strong>{SERVICE_LABELS[j.service_type]&&<small className="servicetag">{SERVICE_LABELS[j.service_type]}</small>}{j.booked_online_at&&<small className="onlinetag" title="The customer agreed to the terms and paid the deposit online">Booked online</small>}{j.scheduled_minutes>1440&&<small>Starts {fmt(j.move_date)}</small>}<span className="truckchip" style={chipStyle(look)}>{look.kind==='unassigned'?(j.truck_label??'No truck yet'):look.name}</span><span>{crew.length?crew.map(a=>a.crew_display_name).join(', '):'Crew unassigned'}</span><small>{j.scheduled_minutes/60} scheduled hours · {money(j.quoted_total_cents)}</small>{crew.length!==j.crew_size&&<small className="warning">{crew.length}/{j.crew_size} movers assigned</small>}</button>}
 if(selected)return <Estimates key={selected} companyId={companyId} timezone={timezone} initialJobId={selected} onClose={()=>{setSelected('');setRevision(n=>n+1)}} onSaved={()=>{setNotice('Job updated. Rescheduled jobs appear on their new date.');onSaved()}}/>;
 const tabs=<div className="viewswitch" role="tablist" aria-label="Jobs view">{([['calendar','Calendar'],['upcoming','Upcoming'],['search','Search'],['cancelled','Cancelled']] as const).map(([v,l])=><button key={v} type="button" role="tab" aria-selected={mode===v} className={mode===v?'selected':''} onClick={()=>setMode(v)}>{v==='search'?'🔍 ':''}{l}</button>)}</div>;
 // Cancelled jobs used to be a separate menu item (owner request 2026-12-06: one Jobs page).
 if(mode==='cancelled')return <CancelledJobs companyId={companyId} timezone={timezone} onChanged={onSaved} tabs={tabs}/>;
 return <>{emailFor&&<EmailPrompt companyId={companyId} jobId={emailFor.id} kind="proposal" customerName={emailFor.name} detail={emailFor.detail} onClose={()=>setEmailFor(null)}/>}<p role="status" className="success">{notice}</p><section className="panel"><div className="sectionheading"><h2>Jobs</h2>{tabs}</div>{noTruck.length>0&&<div className={'unassignedbox'+(noTruck.some(x=>x.urgent)?' urgent':'')} role="alert">
   <b>{noTruck.length} booked {noTruck.length===1?'job has':'jobs have'} no truck yet.</b> Every job needs a truck at least 24 hours before it starts.
   <ul>{noTruck.map(x=><li key={x.id}><button type="button" className="linkbtn" onClick={()=>setSelected(x.id)}>{x.customer_name} · {fmt(x.move_date)}{x.arrival_time?` · ${formatWindow(x.arrival_time,null)}`:''}</button>{x.urgent&&<span className="urgenttag">URGENT: less than 24 hours</span>}</li>)}</ul></div>}<p className="muted">{mode==='search'?'Find any job, past or future. Click a job to open it.':<>Open a job to edit details, change its date, assign a truck and crew, or cancel it. Times use {timezone}.{isCal&&compact?' Tap a day to see its jobs.':isCal?' Drag a booked job onto another day to reschedule it.':''}</>}</p><p className="error" role="alert">{error}</p>{mode!=='search'&&<div className="dispatch-toolbar">{isCal&&<><div className="miniswitch compactswitch" role="group" aria-label="Calendar size"><button type="button" className="yes" aria-pressed={!compact} onClick={()=>setCompact(false)}>Full</button><button type="button" className="yes" aria-pressed={compact} onClick={()=>setCompact(true)}>📱 Compact</button></div>{compact?<button className="secondary" onClick={()=>setDate(today(timezone))}>Today</button>:<><select aria-label="Calendar view" value={view} onChange={e=>setView(e.target.value as typeof view)}><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></select><button className="secondary" aria-label="Previous period" onClick={()=>setDate(movePage(date,view,-1))}>←</button><input aria-label="Calendar date" type="date" value={date} onChange={e=>{if(e.target.value)setDate(e.target.value)}}/><button className="secondary" aria-label="Next period" onClick={()=>setDate(movePage(date,view,1))}>→</button><button className="secondary" onClick={()=>setDate(today(timezone))}>Today</button></>}</>}<input aria-label="Filter by customer" placeholder="Filter by customer" value={search} onChange={e=>setSearch(e.target.value)}/><label className="inlinecheck"><input type="checkbox" checked={showCancelled} onChange={e=>setShowCancelled(e.target.checked)}/>Show cancelled</label><button className="secondary" onClick={refresh}>Refresh</button></div>}{mode==='search'?<JobSearch companyId={companyId} onOpen={setSelected}/>:loading?<p>Loading schedule…</p>:isCal&&compact?compactCalendar():isCal?<div className="calendar-scroll"><TruckLegend trucks={trucks}/><div className={'calendar-grid '+view}>{calendarDays(date,view).map(day=>{const matches=visible.filter(j=>occursOn(j,day));const activeJobs=matches.filter(j=>j.status!=='cancelled');const resourceTrucks=new Set(activeJobs.flatMap(j=>j.truck_id?[j.truck_id]:[]));const resourceCrew=new Set(activeJobs.flatMap(j=>assignments.filter(a=>a.job_id===j.id).map(a=>a.user_id)));return <section key={day} className={'calendar-day '+(day===today(timezone)?'today':'')+(dragging?' droptarget':'')+(dropDay===day?' dropover':'')} onDragOver={e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';if(dropDay!==day)setDropDay(day)}}} onDragLeave={()=>{if(dropDay===day)setDropDay('')}} onDrop={e=>{e.preventDefault();const id=e.dataTransfer.getData('text/plain');if(id)dropOn(day,id)}}><h3>{fmt(day)}</h3><small>{activeJobs.length} jobs · {resourceTrucks.size} trucks · {resourceCrew.size} movers</small>{offLine(day)}{matches.map(jobCard)}{!matches.length&&<p className="no-jobs">No jobs</p>}</section>})}</div></div>:upcoming()}</section><section className="panel"><button className="secondary" onClick={()=>setManage(v=>!v)}>{manage?'Hide trucks':'Manage trucks'}</button>{manage&&<><h3>Fleet</h3><p>Rename Truck 1 and Truck 2 to match your fleet. Crew members are registered under Staff & access.</p>{trucks.map(t=><div className="truckrow" key={t.id}><label className="truckcolor" title="Truck color on the calendars"><input type="color" aria-label={`${t.name} color`} value={t.color} onChange={e=>setTruckColor(t,e.target.value)}/></label><span>{t.name}{!t.active?' (inactive)':''}</span><button className="secondary" disabled={busy} onClick={()=>editTruck(t)}>Rename</button></div>)}<form onSubmit={saveTruck}><label>New truck name<input required maxLength={100} value={truckName} onChange={e=>setTruckName(e.target.value)}/></label><button className="primary" disabled={busy}>Add truck</button></form></>}</section></>
}
