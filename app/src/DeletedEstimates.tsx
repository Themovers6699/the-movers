import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

/** Estimates > Deleted (owner request 2026-12-08): every deleted estimate, newest first, with who deleted it and a
 *  Restore button that puts it back in the Estimates list exactly as it was. */
type Row={job_id:string;customer_name:string;move_date:string|null;quoted_total_cents:number|null;deposit_required_cents:number|null;deleted_at:string;deleted_by_name:string|null};
const money=(n:number|null)=>n==null?'—':(Number(n)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const stamp=(t:string)=>new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});

export default function DeletedEstimates({companyId,onRestored}:{companyId:string;onRestored:()=>void}){
 const [rows,setRows]=useState<Row[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{let live=true;setLoading(true);supabase.rpc('list_deleted_estimates',{target_company:companyId}).then(r=>{if(!live)return;
  if(r.error)setError(errorText(r.error,'Could not load the deleted estimates.'));else setRows((r.data??[]) as Row[]);setLoading(false)});return()=>{live=false}},[companyId,revision]);
 async function restore(r:Row){if(busy||!window.confirm(`Restore the estimate for ${r.customer_name}? It goes back to the Estimates list exactly as it was.`))return;
  setBusy(true);setError('');setMessage('');
  try{const x=await supabase.rpc('restore_estimate',{target_company:companyId,target_job:r.job_id});if(x.error)throw x.error;setMessage(`Estimate for ${r.customer_name} restored. It is back in the Estimates list.`);setRevision(v=>v+1);onRestored()}
  catch(e){setError(errorText(e,'Could not restore this estimate.'))}finally{setBusy(false)}}
 return <>
  <p className="muted">Deleted estimates are kept here. <b>Restore</b> puts one back in the Estimates list with its addresses, add-ons and history.</p>
  <p className="error" role="alert">{error}</p><p className="success" role="status">{message}</p>
  {loading?<p className="muted">Loading…</p>:!rows.length?<div className="empty"><h3>No deleted estimates</h3><p>Estimates you delete will show up here.</p></div>
  :<div className="tablewrap"><table><thead><tr><th>Deleted</th><th>Customer</th><th>Move date</th><th>Estimate</th><th>Deposit</th><th>Actions</th></tr></thead>
   <tbody>{rows.map(r=><tr key={r.job_id}><td>{stamp(r.deleted_at)}{r.deleted_by_name&&<small className="muted"><br/>by {r.deleted_by_name}</small>}</td><td>{r.customer_name}</td><td>{r.move_date??'—'}</td>
    <td>{money(r.quoted_total_cents)}</td><td>{money(r.deposit_required_cents)}</td><td className="actions"><button className="secondary" disabled={busy} onClick={()=>restore(r)}>Restore</button></td></tr>)}</tbody></table></div>}
 </>;
}
