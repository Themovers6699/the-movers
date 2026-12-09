import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import type {Detail} from './CrewJob';
import {money,hhmm,proposalLabel} from './workorder';

const PAGES:[string,string][]=[['proposal','Proposal'],['liability','Carrier’s Liability & Terms'],['order','Order for Service'],['movers','The Movers'],['delivery','Delivery Receipt']];
const stamp=(t:string)=>new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
const methodName=(m:string)=>({cash:'Cash',card:'Card',zelle:'Zelle',check:'Check',square:'Square'} as Record<string,string>)[m]??m;

/** Office view of the crew's work order: contract signatures, times, charges, payments, signed PDF, deposit paid. */
export default function OfficeWorkOrder({companyId,jobId,status}:{companyId:string;jobId:string;status:string}){
 const [d,setD]=useState<Detail|null>(null),[dep,setDep]=useState(''),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0),[busy,setBusy]=useState(false);
 useEffect(()=>{let live=true;supabase.rpc('crew_job_detail',{target_company:companyId,target_job:jobId}).then(r=>{if(!live)return;if(r.error)setError(errorText(r.error,'Could not load the work order.'));else{const x=r.data as Detail;setD(x);setDep(String(Number(x.bill?.deposit_paid_cents??0)/100))}});return()=>{live=false}},[companyId,jobId,rev]);
 if(!['booked','in_progress','completed'].includes(status))return null;
 if(!d)return error?<section className="panel jobpanel"><p className="error">{error}</p></section>:null;
 const b=d.bill;const sig=(k:string)=>d.signatures?.find(s=>s.page===k);
 async function saveDeposit(){const cents=Math.round(Number(dep.replace(/[$,]/g,''))*100);if(!Number.isFinite(cents)||cents<0){setError('Enter the deposit amount.');return}
  setBusy(true);setError('');setMsg('');try{const r=await supabase.rpc('set_deposit_paid',{target_company:companyId,target_job:jobId,cents});if(r.error)throw r.error;setMsg('Deposit saved.');setRev(n=>n+1);window.dispatchEvent(new Event('movers:deposit'))}catch(e){setError(errorText(e,'Could not save the deposit.'))}finally{setBusy(false)}}
 // Receipt = the signed work order PDF (owner request 2026-12-07). Never before the money is in: finished move, something
 // paid (deposit or payments), nothing still due. The server checks the same before emailing.
 const due=Number(b?.balance_cents??0),paidTotal=Number(b?.paid_cents??0)+Number(b?.deposit_paid_cents??0),hasDoc=(d.documents??[]).length>0;
 const notReady=d.status!=='completed'?'':!b?'Could not check the payment.':due>0?`Not paid in full: ${money(due)} is still due. Record the payment or send a Square pay link first, then send the receipt.`:paidTotal<=0?'No payment is recorded on this job yet, so there is no receipt to send.':'';
 const email=d.customer?.email?.trim()??'';
 function confirmSend(){if(!email){setError('This customer has no email address. Add one on the job (Customer section) first.');return false}
  const unsigned=!sig('delivery')?'\n\nNote: the customer did not sign the delivery receipt; the PDF will show it as not signed.':'';
  return window.confirm(`Email the signed work order (receipt) to ${email}?\n\nPaid: ${money(paidTotal)} · Balance due: ${money(due)}${unsigned}`)}
 async function emailIt(){const r=await supabase.functions.invoke('movers-customer-email',{body:{mode:'work_order',company_id:companyId,job_id:jobId}});
  if(r.error){let m='The email could not be sent.';try{const x=await r.error.context.json();m=x.error??m}catch{/* keep generic */}throw Error(m)}
  return (r.data as {to?:string})?.to??email}
 /** Resend the saved signed work order (owner request 2026-12-06). */
 async function sendCopy(){if(!confirmSend())return;setBusy(true);setError('');setMsg('');
  try{setMsg(`Copy of the signed work order emailed to ${await emailIt()}.`)}catch(e){setError(errorText(e,'The email could not be sent.'))}finally{setBusy(false)}}
 /** No saved work order (paid online, recorded in the office, or the crew's phone never saved it): build the same PDF
  *  here, save it to the job's files, then (optionally) email it. */
 async function createReceipt(send:boolean){if(send&&!confirmSend())return;if(!d)return;setBusy(true);setError('');setMsg('');
  try{const s=await supabase.auth.getSession();const uid=s.data.session?.user.id;if(!uid)throw Error('Your login expired. Sign in again.');
   const {buildWorkOrderPdf}=await import('./workOrderPdf');const blob=await buildWorkOrderPdf(d);
   const path=`${companyId}/${d.id}/${uid}/work-order-${d.invoice_number}-${Date.now()}.pdf`;
   const up=await supabase.storage.from('job-documents').upload(path,blob,{contentType:'application/pdf',upsert:false});if(up.error)throw up.error;
   const r=await supabase.rpc('add_job_document',{target_company:companyId,target_job:d.id,kind:'work_order',object_path:path});if(r.error)throw r.error;
   setRev(n=>n+1);setMsg(send?`Receipt created, saved to the job and emailed to ${await emailIt()}.`:'A fresh copy of the signed work order was saved to the job. "Send copy to customer" now sends this copy.')}
  catch(e){setError(errorText(e,'The receipt could not be created. Try again.'))}finally{setBusy(false)}}
 async function open(path:string){const s=await supabase.storage.from('job-documents').createSignedUrl(path,600);if(s.error){setError(errorText(s.error,'Could not open the file.'));return}window.open(s.data.signedUrl,'_blank','noopener')}
 return <section className="panel jobpanel">
  <div className="sectionheading"><h2>Work order</h2>{d.locked?<span className="badge badge-done">Paid</span>:<span className="badge badge-pending">{d.status==='booked'?'Not started':d.status==='in_progress'?'In progress':'Awaiting payment'}</span>}</div>
  <h3>Contract</h3>
  <ul className="plainlist">{PAGES.map(([k,l])=>{const s=sig(k);return <li key={k}>{s?'✓':'○'} {l}{s?<> · {s.mark==='initials'?'initialed':'signed'} by <b>{s.signer_name}</b> · {stamp(s.signed_at)}</>:<span className="muted"> · not signed yet</span>}</li>})}</ul>
  {d.proposal&&<p className="muted">Type of proposal: {proposalLabel(d.proposal_type??d.proposal.type)} · Maximum price {money(d.proposal.max_cents)} <span className="muted">(set automatically from the pricing)</span></p>}
  {d.actual_start_at&&<p>Start {new Date(d.actual_start_at).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}{d.actual_end_at?` · Finish ${new Date(d.actual_end_at).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}`:''}{b?` · ${hhmm(b.worked_minutes)} worked, billed ${hhmm(b.billed_minutes)}`:''}{d.break_minutes?` · ${d.break_minutes} min breaks`:''}</p>}
  {b&&<table className="billtable"><tbody>
   <tr><td>Sub-total</td><td>{money(b.subtotal_cents)}</td></tr>
   <tr><td>Deposit paid</td><td>{money(b.deposit_paid_cents)}</td></tr>
   <tr><td>Paid at the job</td><td>{money(b.paid_cents)}</td></tr>
   {Number(b.card_fee_cents)>0&&<tr><td>Card fees</td><td>{money(b.card_fee_cents)}</td></tr>}
   {Number(b.tip_cents)>0&&<tr><td>Tips</td><td>{money(b.tip_cents)}</td></tr>}
   <tr className="strong"><td>Balance due</td><td>{money(b.balance_cents)}</td></tr></tbody></table>}
  {(d.payments??[]).length>0&&<ul className="plainlist">{d.payments!.map((p,i)=><li key={i}>{methodName(p.method)} {money(p.amount_cents)}{p.card_fee_cents?` + ${money(p.card_fee_cents)} fee`:''}{p.tip_cents?` + ${money(p.tip_cents)} tip`:''}{p.reference?` · #${p.reference}`:''} · {stamp(p.recorded_at)}</li>)}</ul>}
  {d.special_notes&&<p><b>Special notes (delivery):</b> {d.special_notes}</p>}
  <div className="fields"><label>Deposit already paid ($)<input inputMode="decimal" value={dep} onChange={e=>setDep(e.target.value)}/></label></div>
  <button type="button" className="secondary" disabled={busy} onClick={saveDeposit}>Save deposit</button>
  {(hasDoc||d.status==='completed')&&<><h3>Receipt (signed work order)</h3>
   {hasDoc&&<div className="btnrow">{d.documents!.map(x=><button type="button" key={x.id} className="secondary" onClick={()=>open(x.object_path)}>📄 Signed work order · {stamp(x.created_at)}</button>)}</div>}
   {notReady?<p className="warning">{notReady}</p>
   :d.status==='completed'&&<div className="btnrow receiptbtns">
     {hasDoc?<button type="button" className="sendbtn" disabled={busy} onClick={sendCopy}>{busy?'Sending…':'Send copy to customer'}</button>
      :<button type="button" className="sendbtn" disabled={busy} onClick={()=>createReceipt(true)}>{busy?'Working…':'Create & send receipt'}</button>}
     {hasDoc&&<button type="button" className="linkbtn" disabled={busy} title="Use this if the job's details changed after the receipt was saved" onClick={()=>createReceipt(false)}>Make a fresh copy</button>}
    </div>}
   {!hasDoc&&!notReady&&d.status==='completed'&&<p className="muted">No receipt was saved from the crew's phone (for example, paid online or recorded in the office). This creates the same signed work order and emails it.</p>}</>}
  {error&&<p className="error" role="alert">{error}</p>}{msg&&<p className="success">{msg}</p>}
 </section>;
}
