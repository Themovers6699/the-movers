import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';

import {dayLines,type Booked} from './availability';

const pad=(n:number)=>String(n).padStart(2,'0');
const iso=(y:number,m:number,d:number)=>`${y}-${pad(m+1)}-${pad(d)}`;
const todayIso=()=>{const t=new Date();return iso(t.getFullYear(),t.getMonth(),t.getDate())};
const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
const label=(v:string)=>v?new Date(v+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric',year:'numeric'}):'Choose a date';

/** Move-date field with a month calendar showing what is already booked each day (crew size + earliest arrival). */
export default function MoveDatePicker({companyId,value,onChange,excludeJobId,disabled}:{companyId:string;value:string;onChange:(v:string)=>void;excludeJobId?:string;disabled?:boolean}){
 const start=value||todayIso();
 const [open,setOpen]=useState(false),[ym,setYm]=useState<[number,number]>([Number(start.slice(0,4)),Number(start.slice(5,7))-1]),[jobs,setJobs]=useState<Booked[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const box=useRef<HTMLDivElement|null>(null);
 const [y,m]=ym;const days=new Date(y,m+1,0).getDate(),lead=new Date(y,m,1).getDay();
 useEffect(()=>{if(!open)return;let live=true;setLoading(true);setError('');
  supabase.from('jobs').select('id,move_date,crew_size,arrival_time').eq('company_id',companyId).in('status',['booked','in_progress']).gte('move_date',iso(y,m,1)).lte('move_date',iso(y,m,days)).then(r=>{if(!live)return;setLoading(false);if(r.error)setError('Could not load bookings.');else setJobs(((r.data??[]) as Booked[]).filter(j=>j.id!==excludeJobId))});
  return()=>{live=false}},[open,companyId,y,m,days,excludeJobId]);
 useEffect(()=>{if(!open)return;const close=(e:MouseEvent)=>{if(box.current&&!box.current.contains(e.target as Node))setOpen(false)};const esc=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false)};
  document.addEventListener('mousedown',close);document.addEventListener('keydown',esc);return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',esc)}},[open]);
 const move=(n:number)=>setYm(([yy,mm])=>{const d=new Date(yy,mm+n,1);return [d.getFullYear(),d.getMonth()]});
 const today=todayIso();
 return <div className="datepicker" ref={box}>
  <div className="pair"><button type="button" className="datefield" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={()=>{if(!open&&value)setYm([Number(value.slice(0,4)),Number(value.slice(5,7))-1]);setOpen(o=>!o)}}>📅 {label(value)}</button>
   {/* The separate typed-date box was removed (owner 2026-12-07: one calendar, the one with the booked jobs). This
       invisible field only keeps the browser's "please choose a date" check, pointing at the button. */}
   <input type="text" required tabIndex={-1} aria-hidden="true" value={value} onChange={()=>{}} className="daterequired" onInvalid={e=>{e.preventDefault();if(!disabled)setOpen(true)}}/></div>
  {open&&<div className="datepop" role="dialog" aria-label="Choose the move date">
   <div className="datehead"><button type="button" className="secondary" aria-label="Previous month" onClick={()=>move(-1)}>‹</button><b>{MONTHS[m]} {y}</b><button type="button" className="secondary" aria-label="Next month" onClick={()=>move(1)}>›</button></div>
   <div className="dategrid">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=><span key={d} className="dow">{d}</span>)}
    {Array.from({length:lead},(_,i)=><span key={'x'+i}/>)}
    {Array.from({length:days},(_,i)=>{const d=iso(y,m,i+1);const lines=dayLines(jobs.filter(j=>j.move_date.slice(0,10)===d));const busy=lines.length;
     return <button type="button" key={d} className={'dateday'+(d===value?' selected':'')+(d===today?' today':'')+(d<today?' past':'')+(busy?' busy':'')} onClick={()=>{onChange(d);setOpen(false)}} aria-label={`${label(d)}${busy?`, ${busy} booked: ${lines.join(', ')}`:', nothing booked'}`}>
      <span className="daynum">{i+1}</span>{lines.slice(0,4).map((l,k)=><span key={k} className="dayjob">{l}</span>)}{lines.length>4&&<span className="daymore">+{lines.length-4} more</span>}
     </button>})}
   </div>
   <p className="datefoot muted">{loading?'Loading bookings…':error||'Booked jobs: crew size and earliest arrival (2M-8A = 2 movers at 8 AM). Click a day to choose it.'}</p>
   <div className="formactions"><button type="button" className="secondary" onClick={()=>{const t=today;setYm([Number(t.slice(0,4)),Number(t.slice(5,7))-1])}}>This month</button><button type="button" className="secondary" onClick={()=>setOpen(false)}>Close</button></div>
  </div>}
 </div>;
}
