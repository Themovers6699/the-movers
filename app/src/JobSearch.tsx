import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {formatWindow} from './windows';
import {formatPhone} from './phone';

type Hit={id:string;customer_name:string;phone:string|null;email:string|null;move_date:string;arrival_time:string|null;arrival_window_end:string|null;status:string;
 first_address:string;last_address:string;stop_count:number;quoted_total_cents:number|null;final_total_cents:number|null;invoice_number:string;total_matches:number};
const STATUS:[string,string][]=[['all','All jobs'],['booked','Booked'],['in_progress','In progress'],['completed','Completed'],['cancelled','Cancelled']];
const BADGE:Record<string,string>={booked:'badge-on',in_progress:'badge-pending',completed:'badge-done',cancelled:'badge-off'};
const day=(k:string)=>new Date(k+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric',year:'numeric'});
const money=(c:number|null)=>c==null?'':(Number(c)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const PAGE=50;

/** Jobs → Search: any job, past or future, by name, phone, email, address or invoice number (newest first). */
export default function JobSearch({companyId,onOpen}:{companyId:string;onOpen:(id:string)=>void}){
 const [q,setQ]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState(''),[status,setStatus]=useState('all'),[hits,setHits]=useState<Hit[]>([]),[total,setTotal]=useState(0),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const seq=useRef(0);
 async function run(skip:number){const n=++seq.current;setLoading(true);setError('');
  try{const r=await supabase.rpc('search_jobs',{target_company:companyId,query:q.trim(),from_date:from||null,to_date:to||null,status_filter:status,max_rows:PAGE,skip});
   if(r.error)throw r.error;if(n!==seq.current)return;const rows=(r.data??[]) as Hit[];
   setHits(old=>skip?[...old,...rows]:rows);setTotal(rows.length?Number(rows[0].total_matches):skip?total:0)}
  catch(e){if(n===seq.current)setError(errorText(e,'Could not search jobs.'))}finally{if(n===seq.current)setLoading(false)}}
 // Search as you type (short pause), and whenever a filter changes.
 useEffect(()=>{const t=setTimeout(()=>run(0),300);return()=>clearTimeout(t)},[q,from,to,status,companyId]); // eslint-disable-line react-hooks/exhaustive-deps
 return <div className="jobsearch">
  <div className="searchbar">
   <input type="search" autoFocus aria-label="Search all jobs" placeholder="Name, phone, email, address or invoice #" value={q} onChange={e=>setQ(e.target.value)}/>
   <label className="inlinefield">From<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
   <label className="inlinefield">To<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
   <select aria-label="Status" value={status} onChange={e=>setStatus(e.target.value)}>{STATUS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
   {(q||from||to||status!=='all')&&<button type="button" className="linkbtn" onClick={()=>{setQ('');setFrom('');setTo('');setStatus('all')}}>Clear</button>}
  </div>
  <p className="error" role="alert">{error}</p>
  <p className="muted">{loading&&!hits.length?'Searching…':`${total.toLocaleString()} job${total===1?'':'s'}${q||from||to||status!=='all'?' found':''} · newest first`}</p>
  {hits.length>0&&<div className="tablewrap"><table className="clickable searchtable"><thead><tr><th>Move date</th><th>Customer</th><th>Route</th><th>Status</th><th>Total</th><th>Invoice #</th></tr></thead><tbody>
   {hits.map(h=><tr key={h.id} tabIndex={0} onClick={()=>onOpen(h.id)} onKeyDown={e=>{if(e.key==='Enter')onOpen(h.id)}}>
    <td><b>{day(h.move_date)}</b><br/><small className="muted">{formatWindow(h.arrival_time,h.arrival_window_end)}</small></td>
    <td><b>{h.customer_name}</b><br/><small className="muted">{[formatPhone(h.phone),h.email].filter(Boolean).join(' · ')}</small></td>
    <td><small>{h.first_address}{h.stop_count>1&&h.last_address!==h.first_address?<> → {h.last_address}</>:null}{h.stop_count>2?` (+${h.stop_count-2})`:''}</small></td>
    <td><span className={'badge '+(BADGE[h.status]??'badge-done')}>{h.status.replace('_',' ')}</span></td>
    <td>{money(h.final_total_cents??h.quoted_total_cents)}</td>
    <td><small>#{h.invoice_number}</small></td></tr>)}
  </tbody></table></div>}
  {!loading&&!hits.length&&!error&&<div className="empty"><h3>No jobs found.</h3><p>Try part of the name, the last 4 digits of the phone, a street name, or clear the dates.</p></div>}
  {hits.length<total&&<button type="button" className="secondary" disabled={loading} onClick={()=>run(hits.length)}>{loading?'Loading…':`Show ${Math.min(PAGE,total-hits.length)} more`}</button>}
 </div>;
}
