import {useEffect,useMemo,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {formatWindow} from './windows';
import {formatPhone} from './phone';
import JobPhotos from './JobPhotos';
import SignaturePad from './SignaturePad';
import WorkOrderFile from './WorkOrderFile';
import OnTheWay from './OnTheWay';
import {platform,squareAppLink,type Start} from './squarepos';
import {mapsUrl,telUrl,stopDetails,STATUS_LABELS,SERVICE_LABELS} from './crew';
import {contractPages,DELIVERY,withProposalType,proposalOf,money,hhmm,cardFee,quoteLine,splitQuote,type Page,type PageKey,type Quote,type Proposal} from './workorder';

export type Bill={worked_minutes:number;billed_minutes:number;hourly_rate_cents:number|null;labor_cents:number;service_charge_cents:number;flat_rate_cents:number|null;add_ons_cents:number;discount_cents:number;subtotal_cents:number;deposit_paid_cents:number;owed_cents:number;paid_cents:number;card_fee_cents:number;tip_cents:number;balance_cents:number};
export type Signature={page:PageKey;mark:string;signer_name:string;image:string;signed_at:string;details:Record<string,string>;page_text?:string};
export type Detail={inventory?:string;id:string;invoice_number:string;move_date:string;arrival_time:string|null;arrival_window_end:string|null;status:string;service_type:string;truck_needed:boolean;customer_name:string;instructions:string|null;
 actual_start_at:string|null;actual_end_at:string|null;paused_at:string|null;break_minutes:number;locked:boolean;i_am_leader:boolean;truck:string|null;
 stops:{position:number;kind:string;address:string;location_type:string|null;bedrooms:number|null;floor:number|null;unit:string|null;access_notes:string|null}[];
 notes:{id:string;body:string;created_at:string;author:string;mine:boolean}[];
 customer?:{name:string;phone:string|null;phone2:string|null;email:string|null}|null;
 pricing?:Quote&{deposit_required_cents:number|null};
 add_ons?:{item_id:string|null;name:string;unit_label:string;unit_price_cents:number;quantity:number;total_cents:number}[];
 proposal_type?:string|null;proposal?:Proposal|null;discount_cents?:number;discount_reason?:string|null;special_notes?:string|null;bill?:Bill;missing_signatures?:string[];signatures?:Signature[];
 payments?:{method:string;amount_cents:number;tip_cents:number;card_fee_cents:number;reference:string|null;recorded_at:string}[];
 documents?:{id:string;kind:string;object_path:string;created_at:string}[]};
type PriceItem={id:string;name:string;category:string;unit_label:string;unit_price_cents:number;active:boolean};
const clock=(iso:string|null)=>iso?new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):'—';
const stamp=(iso:string)=>new Date(iso).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const localInput=(iso:string|null)=>{if(!iso)return '';const d=new Date(iso);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,16)};
const dollarsToCents=(s:string)=>{const v=s.trim().replace(/[$,]/g,'');return /^\d+(\.\d{1,2})?$/.test(v)?Math.round(Number(v)*100):NaN};

/** Same math as the database bill, ticking live while the clock runs. */
export function liveBill(d:Detail,now=Date.now()):Bill|null{
 const b=d.bill,q=d.pricing;if(!b||!q)return null;if(d.status!=='in_progress'||!d.actual_start_at)return b;
 const worked=Math.max(0,Math.floor((now-Date.parse(d.actual_start_at))/60000)-d.break_minutes-(d.paused_at?Math.floor((now-Date.parse(d.paused_at))/60000):0));
 if(q.pricing_model!=='hourly')return {...b,worked_minutes:worked};
 const billed=Math.max(q.minimum_minutes,Math.ceil(worked/q.billing_increment_minutes)*q.billing_increment_minutes);
 const labor=Math.round((q.hourly_rate_cents??0)*billed/60),subtotal=Math.max(0,labor+Number(b.service_charge_cents)+Number(b.add_ons_cents)-Number(b.discount_cents));
 return {...b,worked_minutes:worked,billed_minutes:billed,labor_cents:labor,subtotal_cents:subtotal,owed_cents:Math.max(0,subtotal-Number(b.deposit_paid_cents)),balance_cents:Math.max(0,subtotal-Number(b.deposit_paid_cents)-Number(b.paid_cents))};
}

export default function CrewJob({companyId,jobId,userId,onBack}:{companyId:string;jobId:string;userId:string;onBack:()=>void}){
 const [d,setD]=useState<Detail|null>(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[,tick]=useState(0);
 useEffect(()=>{let live=true;Promise.resolve(supabase.rpc('crew_job_detail',{target_company:companyId,target_job:jobId}))
  .then(r=>{if(!live)return;if(r.error)throw r.error;setD(r.data as Detail)}).catch((e:unknown)=>{if(live)setError(errorText(e,'Could not load this job.'))});return()=>{live=false}},[companyId,jobId,revision]);
 useEffect(()=>{if(d?.status!=='in_progress')return;const t=setInterval(()=>tick(n=>n+1),15000);return()=>clearInterval(t)},[d?.status]);
 const reload=()=>setRevision(n=>n+1);
 async function run(fn:string,args:Record<string,unknown>,ok:string,confirm?:string){if(busy)return false;if(confirm&&!window.confirm(confirm))return false;setBusy(true);setError('');setMessage('');
  try{const r=await supabase.rpc(fn,{target_company:companyId,target_job:jobId,...args});if(r.error)throw r.error;setMessage(ok);reload();return true}
  catch(e){setError(errorText(e,'Could not save. Check your signal and try again.'));return false}finally{setBusy(false)}}
 if(!d)return <section className="panel crew"><button type="button" className="secondary" onClick={onBack}>← My jobs</button>{error?<p role="alert" className="error">{error}</p>:<p>Loading job…</p>}</section>;
 const call=telUrl(d.customer?.phone),call2=telUrl(d.customer?.phone2),lead=d.i_am_leader&&!!d.pricing;
 const signed=(k:PageKey)=>d.signatures?.find(s=>s.page===k);
 return <div className="crew">
  <div className="crewtop"><button type="button" className="secondary" onClick={onBack}>← My jobs</button><span className={'badge '+(d.status==='in_progress'?'badge-pending':d.status==='completed'?'badge-done':d.status==='cancelled'?'badge-off':'badge-on')}>{STATUS_LABELS[d.status]??d.status}</span></div>
  {error&&<p role="alert" className="error sticky">{error}</p>}<p role="status" className="success">{message}</p>

  <section className="panel"><span className="eyebrow">Customer</span>
   <h2>{d.customer_name}</h2>
   <p className="crewwhen"><b>{new Date(d.move_date+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric'})}</b> · arrive {formatWindow(d.arrival_time,d.arrival_window_end)}</p>
   {d.service_type!=='full_move'&&<p className="muted">{SERVICE_LABELS[d.service_type]??d.service_type}{d.truck_needed?'':' · No truck needed'}</p>}
   {d.customer&&<div className="contactbtns">{call&&<a className="secondary contactbtn" href={call}>📞 {formatPhone(d.customer.phone)}</a>}{call2&&<a className="secondary contactbtn" href={call2}>📞 {formatPhone(d.customer.phone2)}</a>}{d.customer.email&&<a className="secondary contactbtn" href={'mailto:'+d.customer.email}>✉ {d.customer.email}</a>}</div>}
   <div className="stoplist">{d.stops.map(s=><div className={'stopcard '+s.kind} key={s.position}>
    <div className="stophead"><span className="stopnum">{s.position}</span><b>{s.kind==='pickup'?'Pick-up':'Drop-off'}</b></div>
    <a className="mapslink" href={mapsUrl(s.address)} target="_blank" rel="noopener noreferrer">📍 {s.address}</a>
    {stopDetails(s)&&<p className="muted">{stopDetails(s)}</p>}{s.access_notes&&<p className="accessnote">🔑 {s.access_notes}</p>}
   </div>)}</div>
   {d.instructions&&<p className="accessnote">📝 {d.instructions}</p>}
  </section>
  {/* Inventory list from the office (owner 2026-12-09). */}
  {d.inventory?.trim()&&<section className="panel"><h2>Inventory list</h2><p className="inventorylist">{d.inventory}</p></section>}

  {d.i_am_leader&&d.status==='booked'&&<OnTheWay companyId={companyId} jobId={jobId}/>}
  {lead&&<Contract d={d} busy={busy} onSign={(args,ok)=>run('sign_work_order',args,ok)}/>}
  {lead&&<Pricing d={d} busy={busy} companyId={companyId} run={run}/>}
  {!lead&&d.status==='booked'&&d.i_am_leader===false&&<p className="muted panel">The crew leader handles the contract, times and payment.</p>}
  {lead&&d.status==='completed'&&<Delivery d={d} busy={busy} signed={signed('delivery')} onSign={(args,ok)=>run('sign_work_order',args,ok)}/>}
  {lead&&d.status==='completed'&&signed('delivery')&&<Payment d={d} busy={busy} run={run} companyId={companyId}/>}
  {lead&&d.status==='completed'&&d.bill&&Number(d.bill.balance_cents)===0&&Number(d.bill.paid_cents)>0&&<WorkOrderFile companyId={companyId} userId={userId} d={d} onSaved={reload}/>}

  <JobPhotos companyId={companyId} jobId={jobId} userId={userId}/>
  <Notes companyId={companyId} jobId={jobId} d={d} onSaved={reload}/>
  {lead&&<NextStep d={d} busy={busy} run={run} signedDelivery={!!signed('delivery')}/>}
 </div>;
}

const goTo=(id:string)=>document.getElementById(id)?.scrollIntoView({behavior:'smooth',block:'start'});
/** Crew phone polish (owner request 2026-12-06): a bar that stays at the bottom of the screen with the crew leader's
 *  next step, so Start / Pause / Finish never need scrolling. */
function NextStep({d,busy,run,signedDelivery}:{d:Detail;busy:boolean;signedDelivery:boolean;run:(fn:string,args:Record<string,unknown>,ok:string,confirm?:string)=>Promise<boolean>}){
 const missing=d.missing_signatures??[],b=liveBill(d);
 let text:React.ReactNode=null,actions:React.ReactNode=null;
 if(d.status==='booked'&&missing.length){text=<>Contract: <b>{missing.length}</b> signature{missing.length===1?'':'s'} left</>;actions=<button type="button" className="go" onClick={()=>goTo('contract')}>Sign</button>}
 else if(d.status==='booked'){text='Contract signed. Ready to start.';actions=<button type="button" className="go" disabled={busy} onClick={()=>run('start_job',{},'Job started. The clock is running.','Start the job now? The start time is recorded.')}>Start job</button>}
 else if(d.status==='in_progress'){text=<>{d.paused_at?'Paused':'Clock'} <b>{b?hhmm(b.worked_minutes):''}</b></>;
  actions=<>{d.paused_at?<button type="button" className="alt" disabled={busy} onClick={()=>run('pause_job',{resume:true},'Clock running again.')}>Resume</button>
   :<button type="button" className="alt" disabled={busy} onClick={()=>run('pause_job',{resume:false},'Clock paused.')}>Pause</button>}
   <button type="button" className="go" disabled={busy} onClick={()=>run('finish_job',{},'Job finished. Have the customer sign the delivery receipt.','Finish the job now? The finish time is recorded.')}>Finish</button></>}
 else if(d.status==='completed'&&!signedDelivery&&!d.locked){text='Next: delivery receipt';actions=<button type="button" className="go" onClick={()=>goTo('delivery')}>Sign</button>}
 else if(d.status==='completed'&&b&&Number(b.balance_cents)>0){text=<>Collect <b>{money(b.balance_cents)}</b></>;actions=<button type="button" className="go" onClick={()=>goTo('payment')}>Payment</button>}
 if(!text)return null;
 return <div className="crewbar" role="region" aria-label="Next step"><span className="crewbartext">{text}</span><span className="crewbaractions">{actions}</span></div>;
}

/** Contract page text; a quote block at the top is shown in bold. */
function ContractText({text}:{text:string}){
 const [quote,rest]=splitQuote(text);
 return <div className="contracttext">{quote&&<b className="contractquote">{quote}</b>}{quote&&rest?'\n\n':''}{rest}</div>;
}

/** Swipe through the contract: one block per page, signed or initialed on the phone. */
function Contract({d,busy,onSign}:{d:Detail;busy:boolean;onSign:(args:Record<string,unknown>,ok:string)=>Promise<boolean>}){
 const pages=useMemo(()=>contractPages(d.pricing!,d.proposal),[d.pricing,d.proposal]);
 // Set automatically from the pricing (owner 2026-12-09); the crew no longer chooses it.
 const ptype=proposalOf(d.pricing!,d.proposal).type;
 const firstOpen=Math.max(0,pages.findIndex(p=>!d.signatures?.some(s=>s.page===p.key)));
 const [idx,setIdx]=useState(firstOpen),[name,setName]=useState(''),[png,setPng]=useState(''),[again,setAgain]=useState(false),[padKey,setPadKey]=useState(0);
 const page=pages[idx],sig=d.signatures?.find(s=>s.page===page.key),done=pages.filter(p=>d.signatures?.some(s=>s.page===p.key)).length;
 const canSign=d.status==='booked'||d.status==='in_progress';
 useEffect(()=>{setName(page.signer==='customer'?(d.signatures?.find(s=>s.page!=='movers')?.signer_name??d.customer?.name??d.customer_name):(d.signatures?.find(s=>s.page==='movers')?.signer_name??''));setPng('');setAgain(false);setPadKey(k=>k+1)},[idx]); // eslint-disable-line react-hooks/exhaustive-deps
 async function sign(){const text=page.key==='liability'?withProposalType(page.text,ptype):page.text;
  const ok=await onSign({page:page.key,mark:page.mark,signer_name:name,image:png,page_text:text,details:{}},`${page.title}: ${page.mark==='initials'?'initialed':'signed'}.`);
  if(ok){const next=pages.findIndex((p,i)=>i>idx&&!d.signatures?.some(s=>s.page===p.key));if(next>=0)setIdx(next)}}
 return <section className="panel contract" id="contract">
  <div className="sectionheading"><h2>Contract</h2><span className={'badge '+(done===pages.length?'badge-done':'badge-pending')}>{done} of {pages.length} signed</span></div>
  {done<pages.length&&d.status==='booked'&&<p className="warning">The customer must sign all pages before you can start the job.</p>}
  <div className="pager"><button type="button" className="secondary pagerbtn" aria-label="Previous page" disabled={idx===0} onClick={()=>setIdx(i=>i-1)}>‹</button>
   <div className="pagerdots">{pages.map((p,i)=><button type="button" key={p.key} aria-label={`Page ${i+1}: ${p.title}`} aria-current={i===idx} className={'pagerdot'+(d.signatures?.some(s=>s.page===p.key)?' done':'')+(i===idx?' current':'')} onClick={()=>setIdx(i)}>{d.signatures?.some(s=>s.page===p.key)?'✓':i+1}</button>)}</div>
   <button type="button" className="secondary pagerbtn" aria-label="Next page" disabled={idx===pages.length-1} onClick={()=>setIdx(i=>i+1)}>›</button></div>
  <h3>Page {idx+1} of {pages.length} · {page.title}</h3>
  <ContractText text={sig&&!again&&sig.page_text?sig.page_text:page.key==='liability'?withProposalType(page.text,ptype):page.text}/>
  {sig&&!again?<div className="signedbox"><img src={sig.image} alt={`${sig.mark} of ${sig.signer_name}`}/><p>✓ {sig.mark==='initials'?'Initialed':'Signed'} by <b>{sig.signer_name}</b> · {stamp(sig.signed_at)}</p>
    {canSign&&d.status==='booked'&&<button type="button" className="secondary" onClick={()=>{setAgain(true);setPadKey(k=>k+1)}}>Sign again</button>}</div>
  :canSign?<div className="signform">
    <label>{page.signer==='movers'?'Crew leader name':page.mark==='initials'?'Customer name':'Customer name (print)'}<input value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
    <SignaturePad key={padKey} label={page.signer==='movers'?'Crew leader signature for The Movers':page.mark==='initials'?'Customer initials':'Customer signature'} height={page.mark==='initials'?120:170} onChange={setPng}/>
    <button type="button" className="primary bigbtn" disabled={busy||!png||name.trim().length<1} onClick={sign}>{page.mark==='initials'?'Save initials':'Save signature'} · {page.title}</button>
   </div>:<p className="muted">Not signed.</p>}
 </section>;
}

function Pricing({d,busy,companyId,run}:{d:Detail;busy:boolean;companyId:string;run:(fn:string,args:Record<string,unknown>,ok:string,confirm?:string)=>Promise<boolean>}){
 const q=d.pricing!,b=liveBill(d)!,locked=d.locked;const missing=d.missing_signatures??[];
 const [editTimes,setEditTimes]=useState(false),[start,setStart]=useState(''),[end,setEnd]=useState(''),[breaks,setBreaks]=useState('0');
 const [items,setItems]=useState<{item_id:string;quantity:string}[]>([]),[catalog,setCatalog]=useState<PriceItem[]>([]),[editItems,setEditItems]=useState(false);
 const [disc,setDisc]=useState(''),[reason,setReason]=useState(''),[editDisc,setEditDisc]=useState(false);
 useEffect(()=>{setItems((d.add_ons??[]).filter(a=>a.item_id).map(a=>({item_id:a.item_id!,quantity:String(Number(a.quantity))})))},[d.add_ons]);
 useEffect(()=>{if(!editItems||catalog.length)return;supabase.from('price_items').select('id,name,category,unit_label,unit_price_cents,active').eq('company_id',companyId).order('sort_order').then(r=>{if(!r.error)setCatalog((r.data??[]) as PriceItem[])})},[editItems,companyId,catalog.length]);
 const item=(id:string)=>catalog.find(c=>c.id===id);
 const open=!locked&&d.status!=='cancelled';
 return <section className="panel">
  <div className="sectionheading"><h2>Pricing &amp; time</h2>{locked&&<span className="badge badge-done">Paid · locked</span>}</div>
  <p className="quoteline">{q.pricing_model==='flat'?<>Flat rate <b>{money(q.flat_rate_cents)}</b> · {q.crew_size} movers</>:<><b>{money(q.hourly_rate_cents)}/hour</b> · {q.crew_size} movers · service charge <b>{money(q.service_charge_cents)}</b><br/><small className="muted">{q.minimum_minutes/60}-hour minimum, then {q.billing_increment_minutes}-minute increments</small></>}</p>

  <div className="timerow">
   <div><span className="fieldlabel">Start</span><b>{clock(d.actual_start_at)}</b></div>
   <div><span className="fieldlabel">Finish</span><b>{clock(d.actual_end_at)}</b></div>
   <div><span className="fieldlabel">Time worked</span><b>{d.actual_start_at?hhmm(b.worked_minutes):'—'}</b>{d.break_minutes>0&&<small className="muted"> ({d.break_minutes} min breaks)</small>}</div>
  </div>
  {d.paused_at&&<p className="warning">⏸ Clock paused since {clock(d.paused_at)}</p>}
  {d.status==='booked'&&<><button type="button" className="primary bigbtn" disabled={busy||missing.length>0} onClick={()=>run('start_job',{},'Job started. The clock is running.','Start the job now? The start time is recorded.')}>▶ Start job</button>
   {missing.length>0&&<p className="muted">To start, the contract needs: {missing.join(', ')}.</p>}</>}
  {d.status==='in_progress'&&<div className="btnrow">
   {d.paused_at?<button type="button" className="primary bigbtn" disabled={busy} onClick={()=>run('pause_job',{resume:true},'Clock running again.')}>▶ Resume</button>
    :<button type="button" className="secondary bigbtn" disabled={busy} onClick={()=>run('pause_job',{resume:false},'Clock paused.')}>⏸ Pause</button>}
   <button type="button" className="primary bigbtn finish" disabled={busy} onClick={()=>run('finish_job',{},'Job finished. Have the customer sign the delivery receipt.','Finish the job now? The finish time is recorded.')}>■ Finish job</button></div>}
  {open&&d.actual_start_at&&(editTimes?<div className="editbox">
    <div className="fields"><label>Start<input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label>
     {d.status==='completed'&&<label>Finish<input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label>}
     <label>Breaks (minutes)<input type="number" min="0" max="1440" value={breaks} onChange={e=>setBreaks(e.target.value)}/></label></div>
    <div className="formactions"><button type="button" className="primary" disabled={busy||!start} onClick={async()=>{if(await run('set_job_times',{start_at:new Date(start).toISOString(),end_at:d.status==='completed'&&end?new Date(end).toISOString():null,breaks:Number(breaks)||0},'Times updated.'))setEditTimes(false)}}>Save times</button><button type="button" className="secondary" onClick={()=>setEditTimes(false)}>Cancel</button></div>
   </div>:<button type="button" className="linkbtn" onClick={()=>{setStart(localInput(d.actual_start_at));setEnd(localInput(d.actual_end_at));setBreaks(String(d.break_minutes));setEditTimes(true)}}>✎ Edit times</button>)}

  <h3>Add-ons &amp; packing materials</h3>
  {(d.add_ons??[]).length?<ul className="plainlist">{d.add_ons!.map((a,i)=><li key={i}>{Number(a.quantity)} × {a.name} <span className="muted">@ {money(a.unit_price_cents)}</span> = <b>{money(a.total_cents)}</b></li>)}</ul>:<p className="muted">None yet.</p>}
  {open&&(editItems?<div className="editbox">
    {items.map((l,i)=>{const it=item(l.item_id);return <div className="addonrow" key={i}>
     <select aria-label={`Item ${i+1}`} value={l.item_id} onChange={e=>setItems(x=>x.map((y,k)=>k===i?{...y,item_id:e.target.value}:y))}><option value="">Choose…</option>
      <optgroup label="Packing materials">{catalog.filter(c=>c.category==='material'&&(c.active||c.id===l.item_id)).map(c=><option key={c.id} value={c.id}>{c.name} · {money(c.unit_price_cents)}/{c.unit_label}</option>)}</optgroup>
      <optgroup label="Add-ons & fees">{catalog.filter(c=>c.category!=='material'&&(c.active||c.id===l.item_id)).map(c=><option key={c.id} value={c.id}>{c.name} · {money(c.unit_price_cents)}</option>)}</optgroup></select>
     <div className="qty"><button type="button" className="secondary" aria-label="Less" onClick={()=>setItems(x=>x.map((y,k)=>k===i?{...y,quantity:String(Math.max(1,Number(y.quantity)-1))}:y))}>−</button>
      <input aria-label={`Quantity ${i+1}`} inputMode="decimal" value={l.quantity} onChange={e=>setItems(x=>x.map((y,k)=>k===i?{...y,quantity:e.target.value}:y))}/>
      <button type="button" className="secondary" aria-label="More" onClick={()=>setItems(x=>x.map((y,k)=>k===i?{...y,quantity:String(Number(y.quantity)+1)}:y))}>+</button></div>
     <span className="addontotal">{it?money(Math.round(it.unit_price_cents*Number(l.quantity||0))):''}</span>
     <button type="button" className="iconbtn iconbtn-remove" aria-label={`Remove item ${i+1}`} onClick={()=>setItems(x=>x.filter((_,k)=>k!==i))}>✕</button></div>})}
    <button type="button" className="secondary" onClick={()=>setItems(x=>[...x,{item_id:'',quantity:'1'}])}>+ Add item</button>
    <div className="formactions"><button type="button" className="primary" disabled={busy||items.some(l=>!l.item_id||!(Number(l.quantity)>0))} onClick={async()=>{if(await run('set_job_items',{items:items.map(l=>({item_id:l.item_id,quantity:Number(l.quantity)}))},'Items saved.'))setEditItems(false)}}>Save items</button><button type="button" className="secondary" onClick={()=>setEditItems(false)}>Cancel</button></div>
   </div>:<button type="button" className="secondary" onClick={()=>setEditItems(true)}>+ Add or change items</button>)}

  <h3>Total</h3>
  <table className="billtable"><tbody>
   {q.pricing_model==='hourly'?<tr><td>Labor: {q.crew_size} men @ {money(q.hourly_rate_cents)}/hr × {hhmm(b.billed_minutes)}</td><td>{money(b.labor_cents)}</td></tr>:<tr><td>Flat rate</td><td>{money(b.flat_rate_cents)}</td></tr>}
   {q.pricing_model==='hourly'&&<tr><td>Service charge</td><td>{money(b.service_charge_cents)}</td></tr>}
   {Number(b.add_ons_cents)>0&&<tr><td>Add-ons &amp; materials</td><td>{money(b.add_ons_cents)}</td></tr>}
   {Number(b.discount_cents)>0&&<tr><td>Discount{d.discount_reason?` (${d.discount_reason})`:''}</td><td>−{money(b.discount_cents)}</td></tr>}
   <tr className="strong"><td>Sub-total</td><td>{money(b.subtotal_cents)}</td></tr>
   {Number(b.deposit_paid_cents)>0&&<tr><td>Deposit paid</td><td>−{money(b.deposit_paid_cents)}</td></tr>}
   <tr className="strong"><td>Owed</td><td>{money(b.owed_cents)}</td></tr>
  </tbody></table>
  {d.status==='in_progress'&&q.pricing_model==='hourly'&&<p className="muted">The total updates as the clock runs (billed time {hhmm(b.billed_minutes)}).</p>}
  {open&&d.status!=='booked'&&(editDisc?<div className="editbox"><div className="fields"><label>Discount ($)<input inputMode="decimal" value={disc} onChange={e=>setDisc(e.target.value)} placeholder="0"/></label><label>Reason<input maxLength={300} value={reason} onChange={e=>setReason(e.target.value)} placeholder="e.g. Took longer because of the elevator"/></label></div>
    <p className="muted">Up to 20% of the total ({money(Math.floor((Number(b.subtotal_cents)+Number(b.discount_cents))*0.2))}).</p>
    <div className="formactions"><button type="button" className="primary" disabled={busy||Number.isNaN(dollarsToCents(disc||'0'))} onClick={async()=>{if(await run('set_job_discount',{cents:dollarsToCents(disc||'0'),reason},'Discount saved.'))setEditDisc(false)}}>Save discount</button><button type="button" className="secondary" onClick={()=>setEditDisc(false)}>Cancel</button></div></div>
   :<button type="button" className="linkbtn" onClick={()=>{setDisc(Number(b.discount_cents)?String(Number(b.discount_cents)/100):'');setReason(d.discount_reason??'');setEditDisc(true)}}>{Number(b.discount_cents)>0?'✎ Change discount':'+ Give a discount'}</button>)}
 </section>;
}

function Delivery({d,busy,signed,onSign}:{d:Detail;busy:boolean;signed?:Signature;onSign:(args:Record<string,unknown>,ok:string)=>Promise<boolean>}){
 const [notes,setNotes]=useState(d.special_notes??''),[png,setPng]=useState(''),[name,setName]=useState(d.signatures?.find(s=>s.page==='order')?.signer_name??d.customer?.name??d.customer_name);
 const page:Page=DELIVERY;
 return <section className="panel contract" id="delivery"><div className="sectionheading"><h2>Delivery receipt</h2>{signed&&<span className="badge badge-done">Signed</span>}</div>
  <div className="contracttext">{page.text}</div>
  {signed?<><p><b>Special notes:</b> {signed.details?.special_notes||'None'}</p><div className="signedbox"><img src={signed.image} alt={`Signature of ${signed.signer_name}`}/><p>✓ Signed by <b>{signed.signer_name}</b> · {stamp(signed.signed_at)}</p></div></>
  :d.locked?<p className="muted">Not signed.</p>:<div className="signform">
   <label>Special notes (damage or anything not in good condition)<textarea rows={3} maxLength={2000} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Leave empty if everything was delivered in good condition"/></label>
   <label>Customer name (print)<input value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
   <SignaturePad label="Customer signature at destination" onChange={setPng}/>
   <button type="button" className="primary bigbtn" disabled={busy||!png||!name.trim()} onClick={()=>onSign({page:'delivery',mark:'signature',signer_name:name,image:png,page_text:page.text+(notes.trim()?`\n\nSPECIAL NOTES: ${notes.trim()}`:''),details:{special_notes:notes.trim()}},'Delivery receipt signed. Now collect payment.')}>Save signature · Delivery receipt</button>
  </div>}
 </section>;
}

const METHODS:[string,string][]=[['cash','💵 Cash'],['card','💳 Card'],['zelle','Zelle'],['check','Check']];
function Payment({d,busy,run,companyId}:{d:Detail;busy:boolean;companyId:string;run:(fn:string,args:Record<string,unknown>,ok:string,confirm?:string)=>Promise<boolean>}){
 const [charging,setCharging]=useState(false),[chargeError,setChargeError]=useState('');
 /** Open the Square app with this exact amount (owner request 2026-12-06); Square sends the phone back to /square-return/. */
 async function chargeInSquare(amountCents:number,feeCents:number,tipCents:number){
  const p=platform(navigator.userAgent);setChargeError('');
  if(p==='other'){setChargeError('The Square app charge works on the crew phone or tablet. On a computer, run the card in Square and record it below.');return}
  setCharging(true);
  try{const r=await supabase.functions.invoke('movers-square',{body:{mode:'pos_start',company_id:companyId,job_id:d.id,amount_cents:amountCents,card_fee_cents:feeCents,tip_cents:tipCents}});
   if(r.error){let m='Could not open the Square app.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   const link=squareAppLink(p,r.data as Start);if(!link)throw Error('Could not open the Square app.');
   window.location.href=link;setTimeout(()=>setCharging(false),4000)}
  catch(e){setChargeError(errorText(e,'Could not open the Square app.'));setCharging(false)}}
 const b=d.bill!;const bal=Number(b.balance_cents);
 const [method,setMethod]=useState(''),[amount,setAmount]=useState((bal/100).toFixed(2)),[fee,setFee]=useState(true),[tip,setTip]=useState(''),[ref,setRef]=useState('');
 useEffect(()=>{setAmount((bal/100).toFixed(2))},[bal]);
 const cents=dollarsToCents(amount),tipC=tip.trim()?dollarsToCents(tip):0,feeC=method==='card'&&fee&&!Number.isNaN(cents)?cardFee(cents):0;
 const charge=(Number.isNaN(cents)?0:cents)+feeC+(Number.isNaN(tipC)?0:tipC);
 return <section className="panel" id="payment"><div className="sectionheading"><h2>Collect payment</h2>{bal===0&&<span className="badge badge-done">Paid</span>}</div>
  <table className="billtable"><tbody>
   <tr><td>Sub-total</td><td>{money(b.subtotal_cents)}</td></tr>
   {Number(b.deposit_paid_cents)>0&&<tr><td>Deposit paid</td><td>−{money(b.deposit_paid_cents)}</td></tr>}
   <tr><td>Owed</td><td>{money(b.owed_cents)}</td></tr>
   {Number(b.paid_cents)>0&&<tr><td>Paid so far</td><td>−{money(b.paid_cents)}</td></tr>}
   {Number(b.card_fee_cents)>0&&<tr><td>Card fee</td><td>{money(b.card_fee_cents)}</td></tr>}
   {Number(b.tip_cents)>0&&<tr><td>Tip</td><td>{money(b.tip_cents)}</td></tr>}
   <tr className="strong"><td>Balance due</td><td>{money(bal)}</td></tr>
  </tbody></table>
  {(d.payments??[]).length>0&&<ul className="plainlist">{d.payments!.map((p,i)=><li key={i}>✓ {METHODS.find(m=>m[0]===p.method)?.[1]??p.method} {money(p.amount_cents)}{p.card_fee_cents>0?` + ${money(p.card_fee_cents)} card fee`:''}{p.tip_cents>0?` + ${money(p.tip_cents)} tip`:''}{p.reference?` · #${p.reference}`:''} · {stamp(p.recorded_at)}</li>)}</ul>}
  {bal>0&&<div className="payform">
   <div className="methodbtns" role="group" aria-label="Payment method">{METHODS.map(([v,l])=><button type="button" key={v} className="secondary" aria-pressed={method===v} onClick={()=>setMethod(v)}>{l}</button>)}</div>
   {method&&<>
    <div className="fields"><label>Amount toward the bill ($)<input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
     <label>Tip ($, optional)<input inputMode="decimal" value={tip} onChange={e=>setTip(e.target.value)} placeholder="0"/></label>
     {method==='check'&&<label>Check number<input value={ref} maxLength={40} onChange={e=>setRef(e.target.value)}/></label>}
     {method==='zelle'&&<label>Zelle confirmation (optional)<input value={ref} maxLength={60} onChange={e=>setRef(e.target.value)}/></label>}</div>
    {method==='card'&&<label className="checkline"><input type="checkbox" checked={fee} onChange={e=>setFee(e.target.checked)}/> Add 3% card fee ({money(Number.isNaN(cents)?0:cardFee(cents))})</label>}
    {method==='card'&&<div className="squarecharge">
     <button type="button" className="primary bigbtn" disabled={busy||charging||Number.isNaN(cents)||cents<=0||cents>bal||Number.isNaN(tipC)} onClick={()=>chargeInSquare(cents,feeC,tipC||0)}>{charging?'Opening Square…':`Charge ${money(charge)} in Square`}</button>
     <p className="muted">Opens the Square app with this amount. After the card goes through, Square brings you back in a few seconds and the payment is recorded on the job by itself. If Square stays on its screen, tap New Sale. Don’t record it by hand: it shows on the job within a couple of minutes either way.</p>
     {chargeError&&<p className="error" role="alert">{chargeError}</p>}
     <p className="muted"><b>Already charged in Square another way?</b> Record it with the button below.</p></div>}
    <p className="chargebox">{method==='card'?'Charge the card':'Collect'}: <b>{money(charge)}</b></p>
    <button type="button" className="primary bigbtn" disabled={busy||Number.isNaN(cents)||cents<=0||cents>bal||Number.isNaN(tipC)||(method==='check'&&!ref.trim())}
     onClick={()=>run('record_job_payment',{method,amount_cents:cents,tip_cents:tipC||0,card_fee_cents:feeC,reference:ref||null},cents===bal?'Payment recorded. The job is paid.':'Partial payment recorded.',`Record ${money(charge)} paid by ${method}? After this, times and items are locked.`)}>Record payment</button>
   </>}
  </div>}
 </section>;
}

function Notes({companyId,jobId,d,onSaved}:{companyId:string;jobId:string;d:Detail;onSaved:()=>void}){
 const [note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function add(e:React.FormEvent){e.preventDefault();if(!note.trim()||busy)return;setBusy(true);setError('');
  try{const r=await supabase.rpc('add_job_note',{target_company:companyId,target_job:jobId,note});if(r.error)throw r.error;setNote('');onSaved()}
  catch(e){setError(errorText(e,'Could not save the note. Check your signal and try again.'))}finally{setBusy(false)}}
 return <section className="panel"><h2>Notes</h2>
  {d.notes.length?<ul className="notelist">{d.notes.map(n=><li key={n.id}><p>{n.body}</p><small>{n.mine?'You':n.author} · {stamp(n.created_at)}</small></li>)}</ul>:<p className="muted">No notes yet.</p>}
  {error&&<p role="alert" className="error">{error}</p>}
  <form onSubmit={add}><label>Add a note<textarea rows={2} maxLength={2000} value={note} onChange={e=>setNote(e.target.value)} placeholder="Damage found, customer requests, parking, anything the office should know…"/></label><button className="primary" disabled={busy||!note.trim()}>Save note</button></form>
 </section>;
}

export {quoteLine};
