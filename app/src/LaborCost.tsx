import {useEffect,useMemo,useState} from 'react';
import {supabase} from './supabase';
import {errorText,roleLabel,type Role} from './access';
import {hours,periodEnd,periodLabel,periodStart,shiftPeriod,shortDate,usd2,type Period} from './pay';

type Row={job_id:string;move_date:string;customer_name:string;user_id:string;display_name:string;role:Role;crew_count:number;billed_minutes:number;travel_minutes:number;
 pay_type:string;pay_cents:number;tip_cents:number;no_pay_set:boolean;salaried:boolean;job_revenue_cents:number};
const todayIn=(tz:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const VIEWS:[Period,string][]=[['week','Weekly'],['month','Monthly'],['year','Yearly']];
const pct=(a:number,b:number)=>b>0?`${Math.round(a/b*1000)/10}%`:'—';

/** Office: what the crew cost for a week, month or year: per person and per job, against job revenue. */
export default function LaborCost({companyId,timezone='America/Chicago'}:{companyId:string;timezone?:string}){
 const today=todayIn(timezone);
 const [view,setView]=useState<Period>('week'),[start,setStart]=useState(periodStart(today,'week')),[rows,setRows]=useState<Row[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const end=periodEnd(start,view),isCurrent=start===periodStart(today,view);
 useEffect(()=>{let live=true;setLoading(true);setError('');
  Promise.resolve(supabase.rpc('labor_cost',{target_company:companyId,from_date:start,to_date:end})).then(r=>{if(!live)return;if(r.error)throw r.error;
   setRows(((r.data??[]) as Row[]).map(x=>({...x,pay_cents:Number(x.pay_cents),tip_cents:Number(x.tip_cents),job_revenue_cents:Number(x.job_revenue_cents)})))})
   .catch((e:unknown)=>{if(live)setError(errorText(e,'Could not load labor cost.'))}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,start,end]);

 const people=useMemo(()=>{const m=new Map<string,{name:string;role:Role;jobs:number;minutes:number;travel:number;pay:number;tips:number;missing:boolean;salaried:boolean}>();
  for(const r of rows){const p=m.get(r.user_id)??{name:r.display_name,role:r.role,jobs:0,minutes:0,travel:0,pay:0,tips:0,missing:false,salaried:r.salaried};
   p.jobs++;p.minutes+=r.billed_minutes;p.travel+=r.travel_minutes;p.pay+=r.pay_cents;p.tips+=r.tip_cents;p.missing||=r.no_pay_set;m.set(r.user_id,p)}
  return [...m.entries()].map(([id,p])=>({id,...p})).sort((a,b)=>b.pay-a.pay||a.name.localeCompare(b.name))},[rows]);
 const jobs=useMemo(()=>{const m=new Map<string,{date:string;customer:string;crew:string[];labor:number;tips:number;revenue:number}>();
  for(const r of rows){const j=m.get(r.job_id)??{date:r.move_date,customer:r.customer_name,crew:[],labor:0,tips:0,revenue:r.job_revenue_cents};
   j.crew.push(r.display_name);j.labor+=r.pay_cents;j.tips+=r.tip_cents;m.set(r.job_id,j)}
  return [...m.entries()].map(([id,j])=>({id,...j})).sort((a,b)=>a.date.localeCompare(b.date))},[rows]);
 const labor=people.reduce((s,p)=>s+p.pay,0),tips=people.reduce((s,p)=>s+p.tips,0),revenue=jobs.reduce((s,j)=>s+j.revenue,0);
 const missing=people.filter(p=>p.missing);

 return <section className="panel">
  <div className="sectionheading"><h2>Labor cost</h2>
   <div className="miniswitch" role="group" aria-label="Show by">{VIEWS.map(([v,l])=><button type="button" key={v} className="yes" aria-pressed={view===v} onClick={()=>{setView(v);setStart(periodStart(today,v))}}>{l}</button>)}</div></div>
  <div className="periodnav"><button type="button" className="secondary" aria-label="Previous" onClick={()=>setStart(shiftPeriod(start,view,-1))}>‹</button>
   <b>{periodLabel(start,view)}</b>
   <button type="button" className="secondary" aria-label="Next" disabled={isCurrent} onClick={()=>setStart(shiftPeriod(start,view,1))}>›</button>
   {!isCurrent&&<button type="button" className="linkbtn" onClick={()=>setStart(periodStart(today,view))}>Back to {view==='week'?'this week':view==='month'?'this month':'this year'}</button>}</div>
  <p className="muted">Completed jobs only. Pay follows each person's pay structure (Staff & access). The owner counts as $0. Revenue is each job's total before tips and card fees.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  {missing.length>0&&<p className="warning">No pay set for {missing.map(p=>p.name).join(', ')}. Their jobs count as $0 until you add their pay under <b>Staff &amp; access</b>.</p>}
  {loading?<p>Loading…</p>:!rows.length?<div className="empty"><h3>No completed jobs in this {view}.</h3><p>Labor cost appears here once jobs are finished.</p></div>:<>
   <div className="kpis">
    <div><span>Labor cost</span><b>{usd2(labor)}</b></div>
    <div><span>Revenue</span><b>{usd2(revenue)}</b></div>
    <div><span>Labor % of revenue</span><b>{pct(labor,revenue)}</b></div>
    <div><span>Tips to crew</span><b>{usd2(tips)}</b><small>paid by customers</small></div>
   </div>
   <h3>By person</h3>
   <div className="tablewrap"><table><thead><tr><th>Name</th><th>Jobs</th><th>Hours</th><th>Travel</th><th>Pay</th><th>Tips</th><th>Total</th></tr></thead><tbody>
    {people.map(p=><tr key={p.id}><td>{p.name} <small className="muted">· {p.salaried?'Owner (salaried)':roleLabel(p.role)}</small>{p.missing&&<span className="badge badge-off">No pay set</span>}</td><td>{p.jobs}</td><td>{hours(p.minutes)}</td><td>{p.travel?hours(p.travel):'—'}</td><td>{usd2(p.pay)}</td><td>{usd2(p.tips)}</td><td><b>{usd2(p.pay+p.tips)}</b></td></tr>)}
    <tr className="strong"><td>Total</td><td>{jobs.length} jobs</td><td>{hours(people.reduce((s,p)=>s+p.minutes,0))}</td><td>{hours(people.reduce((s,p)=>s+p.travel,0))}</td><td>{usd2(labor)}</td><td>{usd2(tips)}</td><td><b>{usd2(labor+tips)}</b></td></tr>
   </tbody></table></div>
   <h3>By job</h3>
   <div className="tablewrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Crew</th><th>Labor cost</th><th>Revenue</th><th>Labor %</th></tr></thead><tbody>
    {jobs.map(j=><tr key={j.id}><td>{shortDate(j.date)}</td><td>{j.customer}</td><td>{j.crew.join(', ')}</td><td>{usd2(j.labor)}</td><td>{usd2(j.revenue)}</td><td><span className={'badge '+(j.revenue>0&&j.labor/j.revenue>0.5?'badge-off':'badge-on')}>{pct(j.labor,j.revenue)}</span></td></tr>)}
   </tbody></table></div>
  </>}
 </section>;
}
