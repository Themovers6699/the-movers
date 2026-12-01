import {useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {describePay,usd,type PayStructure,type PayType,type TravelBasis} from './pay';

export type PayRow=PayStructure&{user_id:string;effective_date:string;created_by:string|null};
const money=/^\d+(\.\d{1,2})?$/;

/** Office: a person's pay structure (hourly + travel, or % of the job + service charge minus an amount), saved from a date. */
export default function PayEditor({companyId,userId,name,history,today,salaried,nameOf,onSaved}:{companyId:string;userId:string;name:string;history:PayRow[];today:string;salaried:boolean;nameOf:(id:string|null)=>string;onSaved:()=>void}){
 const current=history.find(r=>r.effective_date<=today)??null;
 const [f,setF]=useState({pay_type:(current?.pay_type??'hourly') as PayType,rate:current&&current.pay_type==='hourly'?String(current.hourly_rate_cents/100):'',
  travel:(current?.travel_basis??'per_job') as TravelBasis,travelHours:String((current?.travel_minutes??60)/60),
  percent:current?.job_percent!=null?String(current.job_percent):'70',keep:String((current?.service_charge_deduction_cents??2000)/100),from:today});
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState('');
 const set=(p:Partial<typeof f>)=>{setMsg('');setF(x=>({...x,...p}))};
 const example=f.pay_type==='percent'
  ?`Example: a 3-hour job at $120/hour with a $120 service charge pays ${usd(Math.round(120*3*Number(f.percent||0)))} + ${usd(Math.max(0,12000-Math.round(Number(f.keep||0)*100)))} = ${usd(Math.round(120*3*Number(f.percent||0))+Math.max(0,12000-Math.round(Number(f.keep||0)*100)))}.`
  :f.rate&&money.test(f.rate)?`Example: a 3-hour job pays ${usd(Math.round(Number(f.rate)*100*3))}${f.travel==='none'?'':` + ${usd(Math.round(Number(f.rate)*100*Number(f.travelHours||0)))} travel${f.travel==='per_day'?' (once that day)':''}`}.`:'';

 async function save(){setError('');setMsg('');
  try{
   if(!f.from)throw Error('Choose the date this pay starts.');
   const travel=Math.round(Number(f.travelHours)*60);
   if(f.pay_type==='hourly'){if(!money.test(f.rate))throw Error('Enter the hourly rate as a number, e.g. 20 or 18.50');if(f.travel!=='none'&&!(travel>=0&&travel<=480))throw Error('Travel time must be between 0 and 8 hours.')}
   else{if(!/^\d+(\.\d{1,2})?$/.test(f.percent)||Number(f.percent)>100)throw Error('Enter the percentage, e.g. 70');if(!money.test(f.keep))throw Error('Enter the service charge amount to keep, e.g. 20')}
   setBusy(true);
   const r=await supabase.rpc('set_pay_structure',{target_company:companyId,target_user:userId,effective:f.from,pay_type:f.pay_type,
    hourly_rate_cents:f.pay_type==='hourly'?Math.round(Number(f.rate)*100):0,travel_basis:f.pay_type==='hourly'?f.travel:'none',travel_minutes:f.pay_type==='hourly'?travel:60,
    job_percent:f.pay_type==='percent'?Number(f.percent):null,service_charge_deduction_cents:f.pay_type==='percent'?Math.round(Number(f.keep)*100):0});
   if(r.error)throw r.error;setMsg(`Pay saved for ${name}, starting ${f.from}.`);onSaved()}
  catch(e){setError(errorText(e,'Could not save the pay.'))}finally{setBusy(false)}}

 return <div className="payeditor">
  <h3>Pay</h3>
  {salaried?<p className="muted">Salaried owner: counts as $0 labor on jobs (paid outside the app).</p>:<>
  <p>Current pay: <b>{describePay(current)}</b>{current?` · since ${current.effective_date}`:''}</p>
  <div className="miniswitch" role="group" aria-label="How they are paid">{([['hourly','Hourly'],['percent','% of the job']] as [PayType,string][]).map(([v,l])=><button type="button" key={v} className="yes" aria-pressed={f.pay_type===v} onClick={()=>set({pay_type:v})}>{l}</button>)}</div>
  {f.pay_type==='hourly'?<div className="fields">
   <label>Hourly rate ($)<input inputMode="decimal" value={f.rate} onChange={e=>set({rate:e.target.value})} placeholder="e.g. 20"/></label>
   <label>Travel time<select value={f.travel} onChange={e=>set({travel:e.target.value as TravelBasis})}><option value="per_job">Paid per job</option><option value="per_day">Paid once per day</option><option value="none">Not paid</option></select></label>
   {f.travel!=='none'&&<label>Travel hours<input inputMode="decimal" value={f.travelHours} onChange={e=>set({travelHours:e.target.value})}/></label>}
  </div>:<div className="fields">
   <label>Percent of the job's hourly labor (%)<input inputMode="decimal" value={f.percent} onChange={e=>set({percent:e.target.value})}/></label>
   <label>Service charge minus ($)<input inputMode="decimal" value={f.keep} onChange={e=>set({keep:e.target.value})}/></label>
  </div>}
  <p className="muted">{f.pay_type==='hourly'?<>Paid for the same hours the customer is billed (minimum and rounding included), plus travel. {example}</>
   :<>Percent of the customer’s hourly rate × billed hours, plus the service charge minus the amount above, <b>minus the pay of the hourly crew on the same job</b> (their hours and travel). Never below $0. {example.replace('pays','pays before crew pay')}</>} Flat-rate jobs: you enter everyone’s pay per job on the Labor cost page.</p>
  <div className="fields"><label>Starts on<input type="date" value={f.from} onChange={e=>set({from:e.target.value})}/></label>
   <button type="button" className="primary" disabled={busy} onClick={save}>{busy?'Saving…':'Save pay'}</button></div>
  <p className="error" role="alert">{error}</p><p className="success" role="status">{msg}</p>
  {history.length>0&&<div className="tablewrap"><table><thead><tr><th>Starts on</th><th>Pay</th><th>Set by</th></tr></thead><tbody>{history.map(r=><tr key={r.effective_date}><td>{r.effective_date}</td><td>{describePay(r)}</td><td>{nameOf(r.created_by)}</td></tr>)}</tbody></table></div>}
  <p className="muted">Changing pay keeps the old pay for jobs before the start date.</p>
  </>}
 </div>;
}
