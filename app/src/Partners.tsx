import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {formatPhone} from './phone';
import Estimates from './Estimates';
import {STATUS} from './PartnerPortal';

// Office: referral partners (owner request 2026-12-05). Partners, new referrals inbox (create an estimate from a
// referral), credit existing jobs, commission overrides, recorded payouts, all-time and yearly totals.
type Partner={id:string;name:string;company_name:string|null;email:string;phone:string|null;kind:string;commission_type:'flat'|'percent';commission_flat_cents:number;
 commission_percent:number;notes:string|null;active:boolean;user_id:string|null;invited_at:string|null};
type Sum={partner_id:string;referrals:number;new_referrals:number;completed:number;earned_cents:number;paid_cents:number;owed_cents:number;earned_this_year_cents:number;paid_this_year_cents:number};
type Ref={id:string;partner_id:string;partner_name:string;source:string;client_first:string;client_last:string|null;client_phone:string|null;client_email:string|null;
 move_date:string|null;from_address:string|null;to_address:string|null;notes:string|null;job_id:string|null;job_status:string|null;job_move_date:string|null;job_total_cents:number|null;
 status:string;closed_reason:string|null;commission_type:string;commission_flat_cents:number;commission_percent:number;commission_override_cents:number|null;earned_cents:number;created_at:string};
type Payout={id:string;partner_id:string;amount_cents:number;paid_on:string;method:string;reference:string|null;note:string|null};
const KINDS:[string,string][]=[['realtor','Realtor'],['apartment_manager','Apartment manager'],['other','Other']];
const METHODS:[string,string][]=[['zelle','Zelle'],['check','Check'],['cash','Cash'],['other','Other']];
const CLOSE:[string,string][]=[['not_moving','Not moving / not interested'],['no_answer','Could not reach'],['duplicate','Duplicate'],['other','Other']];
const usd=(c:number|null|undefined)=>(Number(c??0)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const day=(k:string|null)=>k?new Date(k.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'}):'—';
const deal=(p:{commission_type:string;commission_flat_cents:number;commission_percent:number})=>p.commission_type==='flat'?`${usd(p.commission_flat_cents)} per move`:`${Number(p.commission_percent)}% of the job`;
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Chicago'});
const blankP={id:'',name:'',company_name:'',email:'',phone:'',kind:'realtor',commission_type:'flat' as 'flat'|'percent',flat:'50',percent:'10',notes:'',active:true};

export default function Partners({companyId}:{companyId:string}){
 const [partners,setPartners]=useState<Partner[]>([]),[sums,setSums]=useState<Record<string,Sum>>({}),[refs,setRefs]=useState<Ref[]>([]),[payouts,setPayouts]=useState<Payout[]>([]);
 const [open,setOpen]=useState(''),[form,setForm]=useState<typeof blankP|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0),[loading,setLoading]=useState(true);
 const [estimateFor,setEstimateFor]=useState<Ref|null>(null),[viewJob,setViewJob]=useState(''),[pay,setPay]=useState({amount:'',date:today(),method:'zelle',reference:'',note:''}),[linking,setLinking]=useState<{ref?:string;partner?:string}|null>(null);
 useEffect(()=>{let live=true;setLoading(true);(async()=>{try{
  const [p,s,r,x]=await Promise.all([supabase.from('referral_partners').select('*').eq('company_id',companyId).order('name'),supabase.rpc('partner_summary',{target_company:companyId}),
   supabase.rpc('list_partner_referrals',{target_company:companyId}),supabase.from('partner_payouts').select('*').eq('company_id',companyId).order('paid_on',{ascending:false})]);
  for(const q of [p,s,r,x])if(q.error)throw q.error;if(!live)return;
  setPartners((p.data??[]) as Partner[]);setSums(Object.fromEntries(((s.data??[]) as Sum[]).map(v=>[v.partner_id,v])));setRefs((r.data??[]) as Ref[]);setPayouts((x.data??[]) as Payout[]);setError('')}
  catch(e){if(live)setError(errorText(e,'Could not load partners.'))}finally{if(live)setLoading(false)}})();return()=>{live=false}},[companyId,rev]);
 const reload=()=>setRev(n=>n+1);
 async function run(fn:()=>PromiseLike<{error:unknown}>,ok:string){setBusy(true);setError('');setMsg('');try{const r=await fn();if(r.error)throw r.error;setMsg(ok);reload();return true}catch(e){setError(errorText(e,'Could not save.'));return false}finally{setBusy(false)}}
 async function savePartner(){if(!form)return;const f=form;
  const ok=await run(()=>supabase.rpc('save_partner',{target_company:companyId,partner:{id:f.id||null,name:f.name,company_name:f.company_name,email:f.email,phone:f.phone,kind:f.kind,
   commission_type:f.commission_type,commission_flat_cents:Math.round(Number(f.flat||0)*100),commission_percent:Number(f.percent||0),notes:f.notes,active:f.active}}),`Saved ${f.name.trim()}.`);
  if(ok)setForm(null)}
 async function invite(p:Partner){setBusy(true);setError('');setMsg('');
  try{const r=await supabase.functions.invoke('movers-partner-invite',{body:{company_id:companyId,partner_id:p.id}});
   if(r.error){let m='Could not send the invite.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   setMsg(r.data?.invited?`Invite email sent to ${p.email}. They choose a password, then see their portal.`:r.data?.note??'Done.');reload()}
  catch(e){setError(errorText(e,'Could not send the invite.'))}finally{setBusy(false)}}
 const upd=(ref:string,action:string,extra:Record<string,unknown>={},ok='Saved.')=>run(()=>supabase.rpc('update_referral',{target_company:companyId,target_referral:ref,action,...extra}),ok);
 function editFrom(p:Partner){setForm({id:p.id,name:p.name,company_name:p.company_name??'',email:p.email,phone:p.phone??'',kind:p.kind,commission_type:p.commission_type,
  flat:String(p.commission_flat_cents/100),percent:String(Number(p.commission_percent)),notes:p.notes??'',active:p.active})}

 if(viewJob)return <Estimates key={viewJob} companyId={companyId} initialJobId={viewJob} onClose={()=>{setViewJob('');reload()}} onSaved={reload}/>;
 if(estimateFor){const r=estimateFor;const partner=partners.find(p=>p.id===r.partner_id);
  return <Estimates key={'ref'+r.id} companyId={companyId} onSaved={()=>{}} onClose={()=>setEstimateFor(null)}
   prefill={{first_name:r.client_first,last_name:r.client_last??'',phone:formatPhone(r.client_phone),email:r.client_email??'',move_date:r.move_date??'',from:r.from_address??'',to:r.to_address??'',
    referral_source:partner?.kind==='apartment_manager'?'apartment_manager':partner?.kind==='realtor'?'realtor':'other'}}
   onCreated={async id=>{setEstimateFor(null);await upd(r.id,'link_job',{p_job:id},`Estimate created for ${r.client_first} and linked to ${r.partner_name}.`)}}/>}

 const inbox=refs.filter(r=>r.status==='submitted'),sel=partners.find(p=>p.id===open);
 return <section className="panel jobpanel">
  <div className="sectionheading"><h2>Partners</h2>{!form&&<button type="button" className="primary" onClick={()=>{setMsg('');setError('');setForm({...blankP})}}>+ Add partner</button>}</div>
  <p className="muted">Apartment managers and realtors who refer clients. Each has a portal to refer clients, follow their progress and see what they've earned. Commission counts only completed moves; payouts you make are recorded here.</p>
  <p className="error" role="alert">{error}</p><p className="success" role="status">{msg}</p>

  {form&&<div className="trainingform">
   <h3>{form.id?'Edit partner':'Add partner'}</h3>
   <div className="fields">
    <label>Name<input maxLength={150} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
    <label>Company / property<input maxLength={150} value={form.company_name} onChange={e=>setForm({...form,company_name:e.target.value})}/></label>
    <label>Email (their login)<input type="email" maxLength={254} value={form.email} disabled={!!form.id&&!!partners.find(p=>p.id===form.id)?.user_id} onChange={e=>setForm({...form,email:e.target.value})}/></label>
    <label>Phone<input type="tel" maxLength={40} value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
    <label>Type<select value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}>{KINDS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
   </div>
   <span className="fieldlabel">Commission (applies to new referrals; earlier ones keep their terms)</span>
   <div className="miniswitch" role="group" aria-label="Commission type">{([['flat','Flat amount per move'],['percent','% of the job total']] as const).map(([v,l])=><button type="button" key={v} className="yes" aria-pressed={form.commission_type===v} onClick={()=>setForm({...form,commission_type:v})}>{l}</button>)}</div>
   <div className="fields">{form.commission_type==='flat'?<label>Amount per completed move ($)<input inputMode="decimal" value={form.flat} onChange={e=>setForm({...form,flat:e.target.value})}/></label>
    :<label>Percent of the final job total (%)<input inputMode="decimal" value={form.percent} onChange={e=>setForm({...form,percent:e.target.value})}/></label>}</div>
   <label>Private notes (office only)<textarea maxLength={2000} rows={2} value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label>
   {form.id&&<label className="inlinecheck"><input type="checkbox" checked={form.active} onChange={e=>setForm({...form,active:e.target.checked})}/>Active (unticked: they can't log in or refer)</label>}
   <div className="formactions"><button type="button" className="primary" disabled={busy} onClick={savePartner}>{busy?'Saving…':'Save partner'}</button><button type="button" className="secondary" onClick={()=>setForm(null)}>Cancel</button></div>
  </div>}

  {inbox.length>0&&<><h3>New referrals <span className="badge badge-pending">{inbox.length}</span></h3>
   <div className="traininglist">{inbox.map(r=><article key={r.id} className="trainingcard">
    <div className="trainingtop"><div className="trainingtitle"><b>{r.client_first} {r.client_last??''}</b><small className="muted">from {r.partner_name} · {day(r.created_at)}{r.move_date?` · moving ${day(r.move_date)}`:''}</small></div></div>
    <p className="muted">{[formatPhone(r.client_phone),r.client_email].filter(Boolean).join(' · ')}{r.from_address||r.to_address?<><br/>{r.from_address??'?'} → {r.to_address??'?'}</>:null}{r.notes&&<><br/>“{r.notes}”</>}</p>
    <div className="formactions"><button type="button" className="sendbtn" disabled={busy} onClick={()=>{setMsg('');setEstimateFor(r)}}>Create estimate</button>
     <button type="button" className="secondary" disabled={busy} onClick={()=>setLinking({ref:r.id})}>Link an existing job</button>
     <select aria-label="Close referral" value="" disabled={busy} onChange={e=>{if(e.target.value)upd(r.id,'close',{p_reason:e.target.value},'Referral closed.')}}><option value="">Close…</option>{CLOSE.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></div>
    {linking?.ref===r.id&&<JobPicker companyId={companyId} onPick={id=>{setLinking(null);upd(r.id,'link_job',{p_job:id},'Job linked to the referral.')}} onCancel={()=>setLinking(null)}/>}
   </article>)}</div></>}

  <h3>All partners</h3>
  {loading?<p>Loading…</p>:!partners.length?<div className="empty"><h3>No partners yet.</h3><p>Click “+ Add partner”, then send them an invite.</p></div>:
  <div className="tablewrap"><table className="clickable"><thead><tr><th>Partner</th><th>Deal</th><th>Referrals</th><th>Earned</th><th>Paid</th><th>Owed</th><th>Paid this year</th><th>Login</th></tr></thead><tbody>
   {partners.map(p=>{const s=sums[p.id];return <tr key={p.id} tabIndex={0} className={open===p.id?'selected':''} onClick={()=>setOpen(open===p.id?'':p.id)} onKeyDown={e=>{if(e.key==='Enter')setOpen(open===p.id?'':p.id)}}>
    <td><b>{p.name}</b>{!p.active&&<span className="badge badge-off">Off</span>}<br/><small className="muted">{p.company_name??KINDS.find(k=>k[0]===p.kind)?.[1]}</small></td><td>{deal(p)}</td>
    <td>{s?.referrals??0}{Number(s?.new_referrals)>0&&<span className="badge badge-pending">{s!.new_referrals} new</span>}<br/><small className="muted">{s?.completed??0} completed</small></td>
    <td>{usd(s?.earned_cents)}</td><td>{usd(s?.paid_cents)}</td><td><b>{usd(s?.owed_cents)}</b></td><td>{usd(s?.paid_this_year_cents)}</td>
    <td>{p.user_id?<span className="badge badge-on">Has login</span>:p.invited_at?<span className="badge badge-pending">Invited</span>:<span className="badge badge-done">Not invited</span>}</td></tr>})}
  </tbody></table></div>}

  {sel&&<PartnerDetail key={sel.id} p={sel} s={sums[sel.id]} refs={refs.filter(r=>r.partner_id===sel.id)} payouts={payouts.filter(x=>x.partner_id===sel.id)} busy={busy}
   onEdit={()=>editFrom(sel)} onInvite={()=>invite(sel)} onOpenJob={setViewJob} upd={upd}
   onCredit={()=>setLinking({partner:sel.id})} crediting={linking?.partner===sel.id}
   picker={<JobPicker companyId={companyId} onPick={id=>{setLinking(null);run(()=>supabase.rpc('credit_job_to_partner',{target_company:companyId,target_partner:sel.id,target_job:id}),`Job credited to ${sel.name}.`)}} onCancel={()=>setLinking(null)}/>}
   pay={pay} setPay={setPay} onPay={()=>run(()=>supabase.rpc('record_partner_payout',{target_company:companyId,target_partner:sel.id,amount_cents:Math.round(Number(pay.amount)*100),paid_on:pay.date,method:pay.method,reference:pay.reference||null,note:pay.note||null}),`Payment of ${usd(Math.round(Number(pay.amount)*100))} recorded for ${sel.name}.`).then(ok=>{if(ok)setPay({amount:'',date:today(),method:'zelle',reference:'',note:''})})}
   onDeletePay={id=>{if(window.confirm('Delete this payment record?'))run(()=>supabase.rpc('delete_partner_payout',{target_company:companyId,target_payout:id}),'Payment record deleted.')}}/>}
 </section>;
}

function PartnerDetail({p,s,refs,payouts,busy,onEdit,onInvite,onOpenJob,upd,onCredit,crediting,picker,pay,setPay,onPay,onDeletePay}:{p:Partner;s?:Sum;refs:Ref[];payouts:Payout[];busy:boolean;onEdit:()=>void;onInvite:()=>void;onOpenJob:(id:string)=>void;
 upd:(ref:string,action:string,extra?:Record<string,unknown>,ok?:string)=>Promise<boolean>;onCredit:()=>void;crediting:boolean;picker:React.ReactNode;
 pay:{amount:string;date:string;method:string;reference:string;note:string};setPay:(v:{amount:string;date:string;method:string;reference:string;note:string})=>void;onPay:()=>void;onDeletePay:(id:string)=>void}){
 function override(r:Ref){const v=window.prompt(`Commission for ${r.client_first} (blank = automatic: ${r.commission_type==='flat'?usd(r.commission_flat_cents):Number(r.commission_percent)+'%'}):`,r.commission_override_cents==null?'':String(r.commission_override_cents/100));
  if(v===null)return;const t=v.trim();if(t&&!/^\d+(\.\d{1,2})?$/.test(t)){window.alert('Enter an amount like 50 or 75.50');return}upd(r.id,'commission',{p_cents:t?Math.round(Number(t)*100):null},'Commission updated.')}
 return <div className="partnerdetail">
  <div className="sectionheading"><h3>{p.name}{p.company_name?` · ${p.company_name}`:''}</h3><div className="btnrow">
   <button type="button" className="secondary" onClick={onEdit}>Edit</button>
   <button type="button" className="sendbtn" disabled={busy||!p.active} onClick={onInvite}>{p.user_id?'Send login link again':p.invited_at?'Resend invite':'Send portal invite'}</button></div></div>
  <p className="muted">{p.email}{p.phone?` · ${formatPhone(p.phone)}`:''} · {deal(p)} · earned this year {usd(s?.earned_this_year_cents)}</p>
  {p.notes&&<p className="muted">Notes: {p.notes}</p>}
  <h3>Referrals</h3>
  {!refs.length?<p className="muted">No referrals yet.</p>:<div className="tablewrap"><table><thead><tr><th>Client</th><th>Referred</th><th>Move date</th><th>Progress</th><th>Commission</th><th></th></tr></thead><tbody>
   {refs.map(r=><tr key={r.id}><td><b>{r.client_first} {r.client_last??''}</b>{r.source==='office'&&<small className="muted"> · added by office</small>}</td><td>{day(r.created_at)}</td><td>{day(r.job_move_date??r.move_date)}</td>
    <td><span className={'badge '+(STATUS[r.status]?.[1]??'badge-done')}>{STATUS[r.status]?.[0]??r.status}</span></td>
    <td>{r.status==='completed'?<b>{usd(r.earned_cents)}</b>:<span className="muted">{deal(r)}</span>}{r.commission_override_cents!=null&&<small className="muted"> (set by hand)</small>}</td>
    <td className="btnrow">{r.job_id&&<button type="button" className="linkbtn" onClick={()=>onOpenJob(r.job_id!)}>Open job</button>}
     <button type="button" className="linkbtn" onClick={()=>override(r)}>Adjust</button>
     {r.status==='closed'&&<button type="button" className="linkbtn" onClick={()=>upd(r.id,'reopen',{},'Referral reopened.')}>Reopen</button>}</td></tr>)}
  </tbody></table></div>}
  <button type="button" className="secondary" disabled={busy} onClick={onCredit}>Credit an existing job to {p.name.split(' ')[0]}</button>
  {crediting&&picker}
  <h3>Payments</h3>
  <div className="fields payform">
   <label>Amount ($)<input inputMode="decimal" value={pay.amount} onChange={e=>setPay({...pay,amount:e.target.value})} placeholder={s&&s.owed_cents>0?String(s.owed_cents/100):'50'}/></label>
   <label>Date paid<input type="date" value={pay.date} onChange={e=>setPay({...pay,date:e.target.value})}/></label>
   <label>How<select value={pay.method} onChange={e=>setPay({...pay,method:e.target.value})}>{METHODS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
   <label>Reference (check #, Zelle ID)<input maxLength={100} value={pay.reference} onChange={e=>setPay({...pay,reference:e.target.value})}/></label>
  </div>
  <div className="formactions"><button type="button" className="primary" disabled={busy||!/^\d+(\.\d{1,2})?$/.test(pay.amount.trim())||Number(pay.amount)<=0} onClick={onPay}>Record payment</button>
   <span className="muted">Owed now: <b>{usd(s?.owed_cents)}</b></span></div>
  {payouts.length>0&&<div className="tablewrap"><table><thead><tr><th>Date</th><th>Amount</th><th>How</th><th>Reference</th><th></th></tr></thead><tbody>
   {payouts.map(x=><tr key={x.id}><td>{day(x.paid_on)}</td><td><b>{usd(x.amount_cents)}</b></td><td>{METHODS.find(m=>m[0]===x.method)?.[1]??x.method}</td><td>{x.reference??''}</td>
    <td><button type="button" className="linkbtn" onClick={()=>onDeletePay(x.id)}>Delete</button></td></tr>)}
  </tbody></table></div>}
 </div>;
}

/** Pick a job by searching (name, phone, address, invoice #). */
function JobPicker({companyId,onPick,onCancel}:{companyId:string;onPick:(id:string)=>void;onCancel:()=>void}){
 const [q,setQ]=useState(''),[hits,setHits]=useState<{id:string;customer_name:string;move_date:string;status:string;invoice_number:string}[]>([]);
 useEffect(()=>{if(q.trim().length<2){setHits([]);return}const t=setTimeout(async()=>{const r=await supabase.rpc('search_jobs',{target_company:companyId,query:q.trim(),max_rows:8});setHits((r.data??[]) as typeof hits)},300);return()=>clearTimeout(t)},[q,companyId]); // eslint-disable-line react-hooks/exhaustive-deps
 return <div className="jobpicker"><input autoFocus placeholder="Search jobs: name, phone, address or invoice #" value={q} onChange={e=>setQ(e.target.value)}/>
  {hits.length>0&&<ul className="plainlist">{hits.map(h=><li key={h.id}><button type="button" className="linkbtn" onClick={()=>onPick(h.id)}>{h.customer_name} · {day(h.move_date)} · {h.status} · #{h.invoice_number}</button></li>)}</ul>}
  <button type="button" className="linkbtn" onClick={onCancel}>Cancel</button></div>;
}
