import {Fragment,useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText,roleLabel,type Role} from './access';
import {shortDate} from './pay';
import {todayIn} from './StatsRange';
import {BONUS_AT,BONUS_DOLLARS,bonusesDue,bonusProgress,pointLabel,POINT_RULES,signed,type PointsEntry,type PointsRow} from './stats';

type AddKind='uniform'|'review'|'no_damage_month'|'adjust';
const ADD:[AddKind,string][]=[['uniform','Wore the uniform (+3)'],['review','Positive review (+25)'],['no_damage_month','No damage all month (+250)'],['adjust','Other (enter points)']];

/** Points bar: how close to the next $25 bonus. */
export function PointsBar({balance}:{balance:number}){
 const p=bonusProgress(balance);
 return <span className="pointsbar" role="img" aria-label={`${balance} of ${BONUS_AT} points`}><span style={{width:p+'%'}} className={balance>=BONUS_AT?'full':''}/></span>;
}

/** One person's point history list (office can remove what the office added). */
export function PointsHistory({entries,onRemove,onFix,busy}:{entries:PointsEntry[];onRemove?:(e:PointsEntry)=>void;onFix?:(e:PointsEntry)=>void;busy?:boolean}){
 if(!entries.length)return <p className="muted">No points yet.</p>;
 return <ul className="plainlist pointslist">{entries.map((e,i)=><li key={e.entry_id??e.auto_key??`${e.kind}${e.day}${i}`} className={e.fixed?'fixed':''}>
  <span className={'pts '+(e.points>0?'pts-plus':'pts-minus')}>{signed(e.points)}</span>
  <span><b>{e.is_fix?'Correction':pointLabel(e.kind)}</b> · {shortDate(e.day)}{e.label?` · ${e.label}`:''}{e.note&&e.kind!=='bonus_paid'?<small className="muted"> · {e.note}</small>:null}{e.fixed&&<small className="badge badge-done">corrected</small>}</span>
  {onFix&&e.auto_key&&!e.fixed&&<button type="button" className="linkbtn smallbtn" disabled={busy} onClick={()=>onFix(e)}>Correct</button>}
  {onRemove&&e.entry_id&&<button type="button" className="linkbtn smallbtn" disabled={busy} onClick={()=>onRemove(e)}>{e.is_fix?'Undo':'Remove'}</button>}
 </li>)}</ul>;
}

/** Office: everyone's points, bonuses due, and adding points by hand. */
export default function CrewPoints({companyId,timezone='America/Chicago',onChanged}:{companyId:string;timezone?:string;onChanged?:()=>void}){
 const today=todayIn(timezone);
 const [rows,setRows]=useState<PointsRow[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[msg,setMsg]=useState(''),[busy,setBusy]=useState(''),[rev,setRev]=useState(0);
 const [open,setOpen]=useState(''),[history,setHistory]=useState<PointsEntry[]|null>(null),[setTo,setSetTo]=useState({total:'',note:''});
 const [form,setForm]=useState({who:[] as string[],kind:'uniform' as AddKind,day:today,month:today.slice(0,7),amount:'',note:''}),[showForm,setShowForm]=useState(false);
 useEffect(()=>{let live=true;setLoading(true);setError('');
  Promise.resolve(supabase.rpc('crew_points',{target_company:companyId})).then(r=>{if(!live)return;if(r.error)setError(errorText(r.error,'Could not load points.'));else setRows((r.data??[]) as PointsRow[])}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false}},[companyId,rev]);
 useEffect(()=>{let live=true;setHistory(null);if(!open)return;
  Promise.resolve(supabase.rpc('points_history',{target_company:companyId,target_user:open,max_rows:100})).then(r=>{if(live)setHistory(r.error?[]:(r.data??[]) as PointsEntry[])});
  return()=>{live=false}},[open,companyId,rev]);

 async function run(key:string,fn:()=>PromiseLike<{error:unknown;data?:unknown}>,done:(data:unknown)=>string){setBusy(key);setError('');setMsg('');
  try{const r=await fn();if(r.error)throw r.error;setMsg(done(r.data));setRev(n=>n+1);onChanged?.();window.dispatchEvent(new Event('movers:badges'));return true}
  catch(e){setError(errorText(e,'Could not save.'));return false}finally{setBusy('')}}
 const name=(id:string)=>rows.find(r=>r.user_id===id)?.display_name??'Former staff';
 const pay=(r:PointsRow)=>{if(!window.confirm(`Mark the $${BONUS_DOLLARS} bonus as paid to ${r.display_name}? ${BONUS_AT} points come off (${r.balance} → ${r.balance-BONUS_AT}).`))return;
  run(r.user_id,()=>supabase.rpc('pay_points_bonus',{target_company:companyId,target_user:r.user_id}),left=>`Bonus marked paid for ${r.display_name}. They now have ${left} points.`)};
 const fixLine=(e:PointsEntry)=>{const why=window.prompt(`Cancel "${pointLabel(e.kind)}" (${signed(e.points)}) on ${shortDate(e.day)} for ${name(open)}? The line stays in the history, marked corrected.\n\nReason (optional):`,'');if(why===null)return;
  run('fix'+e.auto_key,()=>supabase.rpc('fix_auto_points',{target_company:companyId,target_user:open,line_key:e.auto_key,note:why}),b=>`Corrected. ${name(open)} now has ${b} points.`)};
 async function setTotal(ev:React.FormEvent){ev.preventDefault();const n=Number(setTo.total);if(!setTo.total||!Number.isInteger(n)){setError('Enter a whole number of points.');return}
  if(!window.confirm(`Set ${name(open)}'s points to ${n}?`))return;
  if(await run('set',()=>supabase.rpc('set_points_total',{target_company:companyId,target_user:open,new_total:n,note:setTo.note}),()=>`${name(open)} now has ${n} points.`))setSetTo({total:'',note:''})}
 const remove=(e:PointsEntry)=>{if(!window.confirm(e.is_fix?`Undo this correction (${signed(e.points)}) for ${name(open)}?`:`Remove "${pointLabel(e.kind)}" (${signed(e.points)}) from ${name(open)}?`))return;
  run(e.entry_id!,()=>supabase.rpc('delete_points',{target_company:companyId,target_id:e.entry_id}),()=>'Removed.')};
 async function add(ev:React.FormEvent){ev.preventDefault();if(!form.who.length){setError('Choose at least one person.');return}
  const day=form.kind==='no_damage_month'?form.month+'-01':form.day;
  const ok=await run('add',()=>supabase.rpc('award_points',{target_company:companyId,target_users:form.who,kind:form.kind,day,target_job:null,note:form.note,amount:form.kind==='adjust'?Number(form.amount):null}),
   n=>{const skipped=form.who.length-(n as number);return `Points added for ${n} ${n===1?'person':'people'}.${skipped?` ${skipped} already had them for that ${form.kind==='no_damage_month'?'month':'day'}.`:''}`});
  if(ok)setForm(f=>({...f,who:[],note:'',amount:''}))}
 const due=rows.filter(r=>r.balance>=BONUS_AT),crew=rows.filter(r=>r.active);

 return <section className="panel">
  <div className="sectionheading"><h2>Crew points</h2></div>
  <p className="muted">At <b>{BONUS_AT} points</b> a crew member earns a <b>${BONUS_DOLLARS} bonus</b>. When you hand it over, press <b>Mark bonus paid</b> and {BONUS_AT} points come off.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  {msg&&<p className="success" role="status">{msg}</p>}

  {due.length>0&&<div className="timeoffinbox bonusinbox"><h3>Bonus due <span className="count">{due.length}</span></h3>
   {due.map(r=><div className="timeoffcard" key={r.user_id}><div><b>{r.display_name}</b> · {r.balance} points{bonusesDue(r.balance)>1?<b> · {bonusesDue(r.balance)} bonuses (${bonusesDue(r.balance)*BONUS_DOLLARS})</b>:null}</div>
    <div className="timeoffactions"><button type="button" className="approvebtn" disabled={!!busy} onClick={()=>pay(r)}>${BONUS_DOLLARS} paid: take off {BONUS_AT} points</button></div></div>)}</div>}

  <details className="pointrules"><summary>How points are earned</summary><ul className="plainlist">{POINT_RULES.map(r=><li key={r.kind}><span className={'pts '+(r.points!>0?'pts-plus':'pts-minus')}>{signed(r.points!)}</span> <b>{r.label}</b> <small className="muted">· {r.hint} · {r.auto?'counted automatically':'added by the office'}</small></li>)}</ul></details>

  {loading?<p>Loading…</p>:!rows.length?<div className="empty"><h3>No crew yet.</h3><p>Add crew under Staff.</p></div>:
  <div className="tablewrap"><table className="statstable"><thead><tr><th>Name</th><th>Points</th><th>Toward ${BONUS_DOLLARS}</th><th>This month</th><th>Bonuses paid</th></tr></thead><tbody>
   {rows.map(r=>{const isOpen=open===r.user_id;return <Fragment key={r.user_id}>
    <tr className={'clickrow'+(isOpen?' open':'')} onClick={()=>{setOpen(isOpen?'':r.user_id);setSetTo({total:'',note:''})}}>
     <td><button type="button" className="linkbtn" aria-expanded={isOpen}>{isOpen?'▾':'▸'} {r.display_name}</button> <small className="muted">· {roleLabel(r.role as Role)}{!r.active?' · inactive':''}</small>{r.balance>=BONUS_AT&&<span className="badge badge-on">Bonus due</span>}</td>
     <td><b className={r.balance<0?'neg':''}>{r.balance}</b></td>
     <td><PointsBar balance={r.balance}/></td>
     <td>{signed(r.earned_this_month)}</td>
     <td>{r.bonuses_paid}{r.last_bonus?<small className="muted"> · last {shortDate(r.last_bonus)}</small>:null}</td></tr>
    {isOpen&&<tr className="detailrow"><td colSpan={5}>
     <p className="muted">Something wrong? <b>Correct</b> cancels an automatic line, <b>Remove</b> takes off points the office added, or set the total below.</p>
     {history===null?<p>Loading…</p>:<PointsHistory entries={history} busy={!!busy} onRemove={remove} onFix={fixLine}/>}
     <form className="settotal" onSubmit={setTotal}><b>Set points to</b>
      <input aria-label="New points total" type="number" step={1} min={-5000} max={5000} required value={setTo.total} onChange={e=>setSetTo(x=>({...x,total:e.target.value}))} placeholder={String(r.balance)}/>
      <input aria-label="Reason" required maxLength={250} value={setTo.note} onChange={e=>setSetTo(x=>({...x,note:e.target.value}))} placeholder="Reason, e.g. counted wrong"/>
      <button className="secondary" disabled={busy==='set'}>{busy==='set'?'Saving…':'Save'}</button></form>
    </td></tr>}
   </Fragment>})}
  </tbody></table></div>}

  <h3>Add points</h3>
  {!showForm?<p><button type="button" className="secondary" onClick={()=>setShowForm(true)}>+ Add points (uniform, review, no-damage month)</button></p>:
  <form onSubmit={add} className="attendanceform">
   <p className="muted">For a job, you can also add uniform and review points on that job's page under <b>Crew points</b>.</p>
   <div className="field"><span className="fieldlabel">People</span><div className="checkgrid">{crew.map(r=><label key={r.user_id} className="inlinecheck"><input type="checkbox" checked={form.who.includes(r.user_id)}
    onChange={e=>setForm(f=>({...f,who:e.target.checked?[...f.who,r.user_id]:f.who.filter(x=>x!==r.user_id)}))}/>{r.display_name}</label>)}</div></div>
   <div className="fields">
    <label>For<select value={form.kind} onChange={e=>setForm(f=>({...f,kind:e.target.value as AddKind}))}>{ADD.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
    {form.kind==='no_damage_month'?<label>Month<input type="month" required max={today.slice(0,7)} value={form.month} onChange={e=>setForm(f=>({...f,month:e.target.value}))}/></label>
     :<label>Date<input type="date" required max={today} value={form.day} onChange={e=>setForm(f=>({...f,day:e.target.value}))}/></label>}
    {form.kind==='adjust'&&<label>Points (use − to take off)<input required type="number" min={-500} max={500} step={1} value={form.amount} onChange={e=>setForm(f=>({...f,amount:e.target.value}))} placeholder="e.g. 10 or -10"/></label>}
    <label>Note{form.kind==='adjust'?'':' (optional)'}<input required={form.kind==='adjust'} maxLength={300} value={form.note} onChange={e=>setForm(f=>({...f,note:e.target.value}))} placeholder={form.kind==='review'?'e.g. Google review from the Smiths':'e.g. photo checked'}/></label>
   </div>
   <div className="formactions"><button className="primary" disabled={busy==='add'||!form.who.length}>{busy==='add'?'Saving…':`Add points${form.who.length?` for ${form.who.length}`:''}`}</button><button type="button" className="secondary" onClick={()=>setShowForm(false)}>Close</button></div>
  </form>}
 </section>;
}
