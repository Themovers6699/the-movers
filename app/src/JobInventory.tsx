import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

/** Inventory list on an estimate or job (owner 2026-12-09: a simple text box). The office types or pastes it; the
 *  crew sees it on the phone; it is printed in the Written Proposal email ("the items this proposal covers"). */
export default function JobInventory({companyId,jobId}:{companyId:string;jobId:string}){
 const [saved,setSaved]=useState(''),[text,setText]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{let live=true;
  supabase.from('jobs').select('inventory').eq('company_id',companyId).eq('id',jobId).single()
   .then(r=>{if(!live)return;if(r.error)setError(errorText(r.error,'Could not load the inventory.'));else{const v=r.data?.inventory??'';setSaved(v);setText(v)}setLoading(false)});
  return()=>{live=false}},[companyId,jobId]);
 async function save(){if(busy)return;setBusy(true);setError('');setMessage('');
  try{const r=await supabase.rpc('set_job_inventory',{target_company:companyId,target_job:jobId,inventory:text});if(r.error)throw r.error;
   const v=text.replace(/\r/g,'').trim();setSaved(v);setText(v);setMessage('Inventory saved. Send an updated Written Proposal if the customer should see the change.')}
  catch(e){setError(errorText(e,'The inventory could not be saved.'))}finally{setBusy(false)}}
 const lines=text.split('\n').filter(l=>l.trim()).length,changed=text.replace(/\r/g,'').trim()!==saved;
 return <section className="panel jobpanel"><div className="sectionheading"><h2>Inventory list</h2>{lines>0&&<span className="count">{lines} line{lines===1?'':'s'}</span>}</div>
  {loading?<p>Loading…</p>:<>
   <label>One item per line. The crew sees this list, and it is included in the Written Proposal email.
    <textarea className="inventorybox" rows={8} maxLength={10000} value={text} onChange={e=>{setText(e.target.value);setMessage('')}}
     placeholder={'For example:\nLiving room: sofa (3-seat), TV 65 inch, coffee table\nBedroom 1: queen bed (needs disassembly), dresser\nGarage: 20 medium boxes, gun safe 600 lbs'}/></label>
   <p role="alert" className="error">{error}</p><p role="status" className="success">{message}</p>
   <button type="button" className="primary" disabled={busy||!changed} onClick={save}>{busy?'Saving…':'Save inventory'}</button>
  </>}
 </section>;
}
