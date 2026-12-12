import {useEffect,useMemo,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {REFERRALS,TAGS} from './Customers';
import {FIELDS,buildContacts,guessMapping,isSquareExport,readSheet,type Field,type Sheet} from './contactImport';

type Preview={rows:number;added:number;updated:number;unchanged:number;skipped:number;samples:{file_name:string;customer:string;matched_by:string;adds:string[]}[];import_id?:string};
type PastImport={id:string;file_name:string;created_at:string;created_by_name:string|null;rows_read:number;added:number;updated:number;unchanged:number;skipped:number;undone_at:string|null;removed:number|null;still_there:number};
const MAX=5000;
const mapKey=(headers:string[])=>'movers:contactmap:'+headers.join('\u0001');
const when=(at:string)=>new Date(at).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
const n=(x:number)=>x.toLocaleString('en-US');

/** Customers page: import contacts from an Excel or CSV file (owner + office admins; owner 2026-12-11). Contacts only. */
export default function ImportContacts({companyId,onClose,onImported}:{companyId:string;onClose:()=>void;onImported:()=>void}){
 const [fileName,setFileName]=useState(''),[sheet,setSheet]=useState<Sheet|null>(null),[mapping,setMapping]=useState<Field[]>([]);
 const [tags,setTags]=useState<string[]>([]),[referral,setReferral]=useState('');
 const [preview,setPreview]=useState<Preview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [past,setPast]=useState<PastImport[]>([]),[revision,setRevision]=useState(0);

 useEffect(()=>{let live=true;supabase.rpc('list_contact_imports',{target_company:companyId}).then(r=>{if(live&&!r.error)setPast((r.data??[]) as PastImport[])});return()=>{live=false}},[companyId,revision]);
 // Any change to the columns or options means the preview no longer matches.
 useEffect(()=>setPreview(null),[mapping,tags,referral]);

 const square=sheet?isSquareExport(sheet.headers):false;
 const contacts=useMemo(()=>sheet?buildContacts(sheet,mapping,{tags,referral_source:referral||undefined}):[],[sheet,mapping,tags,referral]);
 const hasKey=mapping.some(f=>['first_name','last_name','full_name','phone','phone2','email'].includes(f));
 const example=(i:number)=>sheet?.rows.map(r=>r[i]).find(v=>v?.trim())??'';

 async function choose(file:File|undefined){setError('');setMessage('');setPreview(null);setSheet(null);if(!file)return;
  setBusy(true);try{const s=await readSheet(file.name,await file.arrayBuffer());
   if(s.rows.length>MAX)throw new Error(`This file has ${n(s.rows.length)} rows. Up to ${n(MAX)} can be imported at once: split it into smaller files.`);
   let saved:Field[]|null=null;try{const v=JSON.parse(localStorage.getItem(mapKey(s.headers))??'null');if(Array.isArray(v)&&v.length===s.headers.length)saved=v}catch{/* ignore */}
   setFileName(file.name);setSheet(s);setMapping(saved??guessMapping(s.headers))}
  catch(e){setError(errorText(e,'Could not read this file.'))}finally{setBusy(false)}}
 const setField=(i:number,f:Field)=>setMapping(m=>m.map((x,k)=>k===i?f:(f!=='notes'&&f!=='ignore'&&x===f?'ignore':x)));
 const toggleTag=(t:string)=>setTags(xs=>xs.includes(t)?xs.filter(x=>x!==t):[...xs,t]);

 async function run(dry:boolean){if(busy||!sheet)return;setBusy(true);setError('');setMessage('');
  try{
   if(!dry&&!window.confirm(`Import ${n(contacts.length)} rows from ${fileName}? ${n(preview?.added??0)} new customers will be added and ${n(preview?.updated??0)} existing customers will get missing details.`))return;
   const r=await supabase.rpc('import_contacts',{target_company:companyId,file_name:fileName,contacts,dry_run:dry});if(r.error)throw r.error;
   const p=r.data as Preview;
   if(dry){setPreview(p);try{localStorage.setItem(mapKey(sheet.headers),JSON.stringify(mapping))}catch{/* ignore */}}
   else{setMessage(`Imported ${fileName}: ${n(p.added)} new customers added, ${n(p.updated)} existing customers updated, ${n(p.unchanged)} already up to date, ${n(p.skipped)} rows skipped.`);
    setSheet(null);setPreview(null);setFileName('');setRevision(x=>x+1);onImported()}}
  catch(e){setError(errorText(e,dry?'Could not check this file.':'Could not import this file. Nothing was saved.'))}finally{setBusy(false)}}

 async function undo(p:PastImport){if(busy)return;
  if(!window.confirm(`Undo the import of ${p.file_name}? The ${n(p.still_there)} customers it added are removed, except anyone who has an estimate or move since. Details it filled in on existing customers stay.`))return;
  setBusy(true);setError('');setMessage('');
  try{const r=await supabase.rpc('undo_contact_import',{target_company:companyId,import_id:p.id});if(r.error)throw r.error;const u=r.data as {removed:number;kept:number};
   setMessage(`Import undone: ${n(u.removed)} customers removed${u.kept?`, ${n(u.kept)} kept because they have an estimate or move`:''}.`);setRevision(x=>x+1);onImported()}
  catch(e){setError(errorText(e,'Could not undo this import.'))}finally{setBusy(false)}}

 return <section className="panel contactimport">
  <div className="sectionheading"><h2>Import contacts</h2><button type="button" className="secondary" onClick={onClose}>Close</button></div>
  <p className="muted">Excel (.xlsx) or CSV, up to {n(MAX)} rows. Anyone already in the app (same phone, email or Square ID) only gets the details they're missing. Nothing already saved is changed. Contacts only: moves are not imported.</p>
  <p role="alert" className="error">{error}</p><p role="status" className="success">{message}</p>
  <label>Choose a file<input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy} onChange={e=>{choose(e.target.files?.[0]);e.target.value=''}}/></label>
  {busy&&!sheet&&<p>Reading the file…</p>}
  {sheet&&<>
   <p><b>{n(sheet.rows.length)}</b> rows in <b>{fileName}</b>.{square&&<> <span className="badge badge-on">Square customer export</span> Square link, email opt-outs and visit history come along.</>}</p>
   <h3>Which column is which?</h3>
   <div className="tablewrap"><table className="importmap"><thead><tr><th>Column in your file</th><th>Example</th><th>Import as</th></tr></thead><tbody>
    {sheet.headers.map((h,i)=><tr key={i} className={mapping[i]==='ignore'?'inactive':''}><td><b>{h}</b></td><td className="muted">{example(i)||'—'}</td>
     <td><select aria-label={`Import ${h} as`} value={mapping[i]} disabled={busy} onChange={e=>setField(i,e.target.value as Field)}>{FIELDS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></td></tr>)}
   </tbody></table></div>
   {!hasKey&&<p className="warning">Choose at least one column for a name, phone or email.</p>}
   <div className="fields">
    <div className="field"><span className="fieldlabel">Tag everyone in this file (optional)</span><div className="tagpicker">{TAGS.map(([v,l])=><button type="button" key={v} aria-pressed={tags.includes(v)} className={'tagpill '+(tags.includes(v)?'tag-'+v:'')} onClick={()=>toggleTag(v)}>{tags.includes(v)?'✓ ':''}{l}</button>)}</div></div>
    <label>How did they hear about us? (optional, everyone in this file)<select value={referral} onChange={e=>setReferral(e.target.value)}><option value="">Leave as is</option>{REFERRALS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
   </div>
   <div className="formactions"><button type="button" className="sendbtn" disabled={busy||!hasKey} onClick={()=>run(true)}>{busy?'Checking…':'Check the file (nothing is saved)'}</button></div>
   {preview&&<div className="importpreview">
    <h3>What will happen</h3>
    <ul>
     <li><b>{n(preview.added)}</b> new customers added</li>
     <li><b>{n(preview.updated)}</b> existing customers get missing details</li>
     <li><b>{n(preview.unchanged)}</b> already in the app with nothing new</li>
     {preview.skipped>0&&<li><b>{n(preview.skipped)}</b> rows skipped (no name, phone or email)</li>}
    </ul>
    {preview.samples.length>0&&<><p className="muted">Existing customers that would be updated{preview.updated>preview.samples.length?` (first ${preview.samples.length})`:''}:</p>
     <div className="tablewrap"><table><thead><tr><th>In your file</th><th>Customer in the app</th><th>Matched by</th><th>Adds</th></tr></thead><tbody>
      {preview.samples.map((s,i)=><tr key={i}><td>{s.file_name||'—'}</td><td>{s.customer}</td><td>{s.matched_by}</td><td>{s.adds.join(', ')}</td></tr>)}
     </tbody></table></div></>}
    <div className="formactions"><button type="button" className="primary" disabled={busy||preview.added+preview.updated===0} onClick={()=>run(false)}>{busy?'Importing…':preview.added+preview.updated===0?'Nothing new to import':`Import ${n(preview.added+preview.updated)} contacts`}</button></div>
   </div>}
  </>}
  {past.length>0&&<><h3>Recent imports</h3>
   <div className="tablewrap"><table><thead><tr><th>When</th><th>File</th><th>By</th><th>Added</th><th>Updated</th><th></th></tr></thead><tbody>
    {past.map(p=><tr key={p.id}><td>{when(p.created_at)}</td><td>{p.file_name}</td><td>{p.created_by_name??'—'}</td><td>{n(p.added)}</td><td>{n(p.updated)}</td>
     <td>{p.undone_at?<span className="muted">Undone {when(p.undone_at)} ({n(p.removed??0)} removed)</span>:<button type="button" className="secondary" disabled={busy} onClick={()=>undo(p)}>Undo</button>}</td></tr>)}
   </tbody></table></div></>}
 </section>;
}
