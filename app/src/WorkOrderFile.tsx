import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import type {Detail} from './CrewJob';

async function emailWorkOrder(companyId:string,jobId:string){
 const r=await supabase.functions.invoke('movers-customer-email',{body:{mode:'work_order',company_id:companyId,job_id:jobId}});
 if(r.error){let m='The email could not be sent.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
 return r.data as {to:string};
}

/** After payment: create the signed work order PDF, save it in the job's files and email it to the customer (once). */
export default function WorkOrderFile({companyId,userId,d,onSaved}:{companyId:string;userId:string;d:Detail;onSaved:()=>void}){
 const doc=d.documents?.find(x=>x.kind==='work_order');
 const [state,setState]=useState<'idle'|'saving'|'emailing'|'done'|'error'>(doc?'done':'idle'),[msg,setMsg]=useState(''),[error,setError]=useState('');
 const started=useRef(false);
 async function create(){setError('');setState('saving');
  try{const {buildWorkOrderPdf}=await import('./workOrderPdf');const blob=await buildWorkOrderPdf(d);
   const path=`${companyId}/${d.id}/${userId}/work-order-${d.invoice_number}-${Date.now()}.pdf`;
   const up=await supabase.storage.from('job-documents').upload(path,blob,{contentType:'application/pdf',upsert:false});if(up.error)throw up.error;
   const r=await supabase.rpc('add_job_document',{target_company:companyId,target_job:d.id,kind:'work_order',object_path:path});if(r.error)throw r.error;
   if(d.customer?.email){setState('emailing');const e=await emailWorkOrder(companyId,d.id);setMsg(`Saved to the job and emailed to ${e.to}.`)}else setMsg('Saved to the job. The customer has no email on file; the office can send it.');
   setState('done');onSaved()}
  catch(e){setError(errorText(e,'The work order could not be saved. Check your signal and try again.'));setState('error')}}
 useEffect(()=>{if(!doc&&!started.current){started.current=true;create()}},[]); // eslint-disable-line react-hooks/exhaustive-deps
 async function open(){if(!doc)return;const s=await supabase.storage.from('job-documents').createSignedUrl(doc.object_path,600);if(s.error){setError(errorText(s.error,'Could not open the file.'));return}window.open(s.data.signedUrl,'_blank','noopener')}
 async function resend(){setError('');setState('emailing');try{const e=await emailWorkOrder(companyId,d.id);setMsg(`Emailed to ${e.to}.`);setState('done')}catch(e){setError(errorText(e,'The email could not be sent.'));setState('done')}}
 return <section className="panel"><div className="sectionheading"><h2>Signed work order</h2>{doc&&<span className="badge badge-done">Saved</span>}</div>
  {state==='saving'&&<p>Creating the signed work order…</p>}{state==='emailing'&&<p>Emailing the customer…</p>}
  {msg&&<p className="success">{msg}</p>}{error&&<p className="error" role="alert">{error}</p>}
  <div className="btnrow">{doc&&<button type="button" className="secondary" onClick={open}>📄 Open work order</button>}
   {doc&&d.customer?.email&&<button type="button" className="secondary" disabled={state==='emailing'} onClick={resend}>✉ Email it again</button>}
   {state==='error'&&!doc&&<button type="button" className="primary" onClick={create}>Try again</button>}</div>
 </section>;
}
