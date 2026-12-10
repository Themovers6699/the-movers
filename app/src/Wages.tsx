import {useEffect,useMemo,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {byPeriod,hours,LOOKBACK,periodEnd,periodStart,shiftPeriod,shortDate,usd2,type Period} from './pay';

type Row={job_id:string;move_date:string;customer_name:string|null;crew_count:number;billed_minutes:number;travel_minutes:number;pay_type:string;
 percent_pay_cents:number;service_pay_cents:number;crew_deduction_cents:number;pay_cents:number;tip_cents:number;no_pay_set:boolean;pay_pending:boolean};
const todayIn=(tz:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const VIEWS:[Period,string][]=[['week','Weekly'],['month','Monthly'],['year','Yearly']];

/** Crew: my hours and earnings from completed jobs, by week (Mon–Sun), month or year. */
export default function Wages({companyId,timezone='America/Chicago'}:{companyId:string;timezone?:string}){
 const today=todayIn(timezone);
 const [view,setView]=useState<Period>('week'),[rows,setRows]=useState<Row[]>([]),[open,setOpen]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const current=periodStart(today,view),from=shiftPeriod(current,view,-(LOOKBACK[view]-1)),to=periodEnd(current,view);
 useEffect(()=>{let live=true;setLoading(true);setError('');
  Promise.resolve(supabase.rpc('my_wages',{target_company:companyId,from_date:from,to_date:to})).then(r=>{if(!live)return;if(r.error)throw r.error;setRows(((r.data??[]) as Row[]).map(x=>({...x,pay_cents:Number(x.pay_cents),tip_cents:Number(x.tip_cents)})))})
   .catch((e:unknown)=>{if(live)setError(errorText(e,'Could not load your wages.'))}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,from,to]);
 const groups=useMemo(()=>byPeriod(rows,view),[rows,view]);
 const now=groups.find(g=>g.start===current);
 const missing=rows.some(r=>r.no_pay_set),pending=rows.filter(r=>r.pay_pending).length;
 return <section className="panel crew">
  <div className="sectionheading"><h2>My wages</h2>
   <div className="miniswitch" role="group" aria-label="Show by">{VIEWS.map(([v,l])=><button type="button" key={v} className="yes" aria-pressed={view===v} onClick={()=>{setView(v);setOpen('')}}>{l}</button>)}</div></div>
  <p className="muted">Hours the customer was billed, plus travel. Tips are split evenly among everyone on the job. Completed jobs only.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  {missing&&<p className="warning">Your pay isn't set up in the app for some jobs yet, so they show $0. The office will add it.</p>}
  {pending>0&&<p className="notice">{pending} flat-rate job{pending===1?'':'s'} marked <b>Pending</b>: the office hasn't entered your pay for {pending===1?'it':'them'} yet. Totals don't include {pending===1?'it':'them'} until then.</p>}
  {loading?<p>Loading…</p>:<>
   <div className="wagehero"><span>{view==='week'?'This week':view==='month'?'This month':'This year'}</span><b>{usd2((now?.pay??0)+(now?.tips??0))}</b>
    <small>{now?`${now.jobs} job${now.jobs===1?'':'s'} · ${hours(now.minutes+now.travel)} paid · ${usd2(now.pay)} pay + ${usd2(now.tips)} tips`:'No completed jobs yet'}</small></div>
   {!groups.length?<div className="empty"><h3>No completed jobs in this time.</h3><p>Your hours and pay show up here after each job is finished.</p></div>:
   <div className="wagelist">{groups.map(g=><article key={g.start} className="wageperiod">
    <button type="button" className="wagehead" aria-expanded={open===g.start} onClick={()=>setOpen(open===g.start?'':g.start)}>
     <span><b>{g.label}</b><small className="muted">{g.jobs} job{g.jobs===1?'':'s'} · {hours(g.minutes)} work{g.travel?` + ${hours(g.travel)} travel`:''}</small></span>
     <span className="wageamt"><b>{usd2(g.pay+g.tips)}</b><small className="muted">{usd2(g.pay)} pay · {usd2(g.tips)} tips</small></span><span aria-hidden="true">{open===g.start?'▴':'▾'}</span></button>
    {open===g.start&&<div className="tablewrap"><table className="wagetable"><thead><tr><th>Date</th><th>Job</th><th>Hours</th><th>Travel</th><th>Pay</th><th>Tips</th></tr></thead><tbody>
     {g.rows.map(r=><tr key={r.job_id}><td>{shortDate(r.move_date)}</td><td>{r.customer_name??'Customer name hidden'}</td><td>{hours(r.billed_minutes)}</td><td>{r.pay_type==='flat'?'—':r.travel_minutes?hours(r.travel_minutes):'—'}</td>
      <td>{r.pay_pending?<span className="badge badge-pending">Pending</span>:<>{usd2(r.pay_cents)}{r.pay_type==='percent'&&<small className="muted"> ({usd2(r.percent_pay_cents)} + {usd2(r.service_pay_cents)} service{Number(r.crew_deduction_cents)?` − ${usd2(r.crew_deduction_cents)} crew pay`:''})</small>}{r.pay_type==='flat'&&<small className="muted"> (flat-rate job)</small>}</>}</td><td>{usd2(r.tip_cents)}</td></tr>)}
    </tbody></table></div>}
   </article>)}</div>}
  </>}
 </section>;
}
