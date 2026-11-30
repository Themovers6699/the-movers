import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText,roleLabel,type Role} from './access';
import {AUDIENCES,audienceLabel,BUCKET,fileProblem,safeFileName,youtubeId,type Audience} from './training';

type Item={id:string;title:string;description:string|null;kind:'video'|'document';video_url:string|null;object_path:string|null;file_name:string|null;
 audience:Audience;required:boolean;needs_signature:boolean;sort_order:number;active:boolean;created_at:string};
type Status={item_id:string;user_id:string;display_name:string;role:Role;completed_at:string|null;signed_object_path:string|null};
type Member={user_id:string;display_name:string;role:Role};
type Source='upload'|'youtube'|'pdf';
type Form={id:string|null;title:string;description:string;source:Source;url:string;file:File|null;audience:Audience;people:string[];required:boolean;needsSignature:boolean};
const blank:Form={id:null,title:'',description:'',source:'upload',url:'',file:null,audience:'all_crew',people:[],required:true,needsSignature:true};
const day=(t:string)=>new Date(t).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});

/** Office: training videos and PDFs for the crew, who gets each one, and who has finished. */
export default function Training({companyId}:{companyId:string}){
 const [items,setItems]=useState<Item[]>([]),[status,setStatus]=useState<Status[]>([]),[people,setPeople]=useState<Member[]>([]),[people2,setPeople2]=useState<Record<string,string[]>>({});
 const [form,setForm]=useState<Form|null>(null),[showArchived,setShowArchived]=useState(false),[open,setOpen]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0),[loading,setLoading]=useState(true);
 useEffect(()=>{let live=true;setLoading(true);(async()=>{try{
  const [i,s,m,p]=await Promise.all([supabase.from('training_items').select('*').eq('company_id',companyId).order('sort_order').order('created_at'),
   supabase.rpc('training_status',{target_company:companyId}),
   supabase.from('company_members').select('user_id,display_name,role').eq('company_id',companyId).eq('active',true).order('display_name'),
   supabase.from('training_item_people').select('item_id,user_id').eq('company_id',companyId)]);
  for(const r of [i,s,m,p])if(r.error)throw r.error;if(!live)return;
  setItems((i.data??[]) as Item[]);setStatus((s.data??[]) as Status[]);setPeople((m.data??[]) as Member[]);
  const map:Record<string,string[]>={};for(const x of (p.data??[]) as {item_id:string;user_id:string}[])(map[x.item_id]??=[]).push(x.user_id);setPeople2(map);setError('')}
  catch(e){if(live)setError(errorText(e,'Could not load training.'))}finally{if(live)setLoading(false)}})();return()=>{live=false}},[companyId,rev]);

 const set=(patch:Partial<Form>)=>setForm(f=>f?{...f,...patch}:f);
 function edit(it:Item){setMsg('');setError('');setForm({id:it.id,title:it.title,description:it.description??'',source:it.kind==='document'?'pdf':it.video_url?'youtube':'upload',url:it.video_url??'',file:null,
  audience:it.audience,people:people2[it.id]??[],required:it.required,needsSignature:it.needs_signature})}

 async function save(){if(!form)return;setError('');setMsg('');
  const title=form.title.trim();if(!title){setError('Give it a title.');return}
  if(form.audience==='selected'&&!form.people.length){setError('Pick at least one person, or choose a different group.');return}
  const kind=form.source==='pdf'?'document':'video';let uploaded='';
  setBusy('save');try{
   if(form.id){ // edit: text, who and required (the file stays, so signed copies always match it)
    const u=await supabase.from('training_items').update({title,description:form.description.trim()||null,audience:form.audience,required:form.required,
     ...(kind==='document'?{needs_signature:form.needsSignature}:{})}).eq('company_id',companyId).eq('id',form.id);if(u.error)throw u.error;
    await savePeople(form.id,form.audience==='selected'?form.people:[]);setMsg(`"${title}" saved.`);
   }else{
    const id=crypto.randomUUID();let video_url:string|null=null,object_path:string|null=null,file_name:string|null=null;
    if(form.source==='youtube'){if(!youtubeId(form.url)){setError('That doesn’t look like a YouTube video link. Copy it from the Share button on YouTube.');return}video_url=form.url.trim()}
    else{if(!form.file){setError(form.source==='pdf'?'Choose the PDF file.':'Choose the video file.');return}
     const problem=fileProblem(form.file,kind);if(problem){setError(problem);return}
     file_name=form.file.name.slice(0,200);object_path=`${companyId}/items/${id}/${safeFileName(form.file.name)}`;
     setBusy('upload');const up=await supabase.storage.from(BUCKET).upload(object_path,form.file,{contentType:form.file.type||'application/pdf',upsert:false});
     if(up.error)throw up.error;uploaded=object_path;setBusy('save')}
    const sort=items.reduce((n,x)=>Math.max(n,x.sort_order),0)+1;
    const ins=await supabase.from('training_items').insert({id,company_id:companyId,title,description:form.description.trim()||null,kind,video_url,object_path,file_name,
     audience:form.audience,required:form.required,needs_signature:kind==='document'&&form.needsSignature,sort_order:sort});
    if(ins.error)throw ins.error;uploaded='';
    if(form.audience==='selected')await savePeople(id,form.people);
    setMsg(`"${title}" added. The crew it’s assigned to will see it in their Training tab.`)}
   setForm(null);setRev(n=>n+1)}
  catch(e){if(uploaded)await supabase.storage.from(BUCKET).remove([uploaded]);setError(errorText(e,'Could not save. Nothing was added.'))}
  finally{setBusy('')}}
 async function savePeople(itemId:string,ids:string[]){
  const del=await supabase.from('training_item_people').delete().eq('company_id',companyId).eq('item_id',itemId);if(del.error)throw del.error;
  if(ids.length){const r=await supabase.from('training_item_people').insert(ids.map(user_id=>({company_id:companyId,item_id:itemId,user_id})));if(r.error)throw r.error}}
 async function setActive(it:Item,active:boolean){setBusy(it.id);setError('');try{const r=await supabase.from('training_items').update({active}).eq('company_id',companyId).eq('id',it.id);if(r.error)throw r.error;setMsg(active?`"${it.title}" is back on the crew’s list.`:`"${it.title}" archived. The crew no longer see it; finished records are kept.`);setRev(n=>n+1)}catch(e){setError(errorText(e,'Could not update.'))}finally{setBusy('')}}
 async function remove(it:Item){if(!window.confirm(`Delete "${it.title}"? Nobody has finished it yet, so nothing else is lost.`))return;setBusy(it.id);setError('');
  try{const r=await supabase.from('training_items').delete().eq('company_id',companyId).eq('id',it.id).select('id');if(r.error)throw r.error;
   if(!r.data?.length)throw Error('Someone has already finished this item, so it can’t be deleted. Archive it instead.');
   if(it.object_path)await supabase.storage.from(BUCKET).remove([it.object_path]);setMsg(`"${it.title}" deleted.`);setRev(n=>n+1)}
  catch(e){setError(errorText(e,'Could not delete.'))}finally{setBusy('')}}
 async function openFile(path:string){const s=await supabase.storage.from(BUCKET).createSignedUrl(path,600);if(s.error){setError(errorText(s.error,'Could not open the file.'));return}window.open(s.data.signedUrl,'_blank','noopener')}
 /** Swap with the neighbour, then number the list 1, 2, 3… (only rows whose number changes are saved). */
 async function move(it:Item,dir:-1|1){const list=items.filter(x=>x.active);const i=list.findIndex(x=>x.id===it.id),j=i+dir;if(j<0||j>=list.length)return;
  [list[i],list[j]]=[list[j],list[i]];setBusy(it.id);
  try{for(const [n,x] of list.entries())if(x.sort_order!==n+1){const r=await supabase.from('training_items').update({sort_order:n+1}).eq('company_id',companyId).eq('id',x.id);if(r.error)throw r.error}setRev(n=>n+1)}
  catch(e){setError(errorText(e,'Could not reorder.'))}finally{setBusy('')}}

 const shown=items.filter(x=>x.active!==showArchived);
 return <section className="panel">
  <div className="sectionheading"><h2>Training</h2>{!form&&<button type="button" className="primary" onClick={()=>{setMsg('');setError('');setForm({...blank})}}>+ Add training</button>}</div>
  <p className="muted">Videos and PDFs for your crew. Each person sees their items under <b>Training</b> in their app. Unfinished required items show a reminder on their jobs screen.</p>
  <p className="error" role="alert">{error}</p><p className="success" role="status">{msg}</p>

  {form&&<div className="trainingform">
   <h3>{form.id?'Edit training item':'Add training'}</h3>
   <label>Title<input maxLength={150} value={form.title} onChange={e=>set({title:e.target.value})} placeholder="e.g. Welcome to The Movers"/></label>
   <label>Short description (optional)<textarea maxLength={2000} rows={2} value={form.description} onChange={e=>set({description:e.target.value})} placeholder="What it covers, how long it takes"/></label>
   {!form.id&&<><span className="fieldlabel">What are you adding?</span>
    <div className="miniswitch" role="group" aria-label="Type">{([['upload','Video file'],['youtube','YouTube link'],['pdf','PDF to read/sign']] as [Source,string][]).map(([v,l])=><button type="button" key={v} className="yes" aria-pressed={form.source===v} onClick={()=>set({source:v,file:null})}>{l}</button>)}</div>
    {form.source==='youtube'?<label>YouTube link<input inputMode="url" value={form.url} onChange={e=>set({url:e.target.value})} placeholder="https://youtu.be/…"/><small className="muted">Tip: set the video to <b>Unlisted</b> on YouTube so only people with the link can watch it.</small></label>
    :<label>{form.source==='pdf'?'PDF file':'Video file'} (up to 50 MB)<input type="file" accept={form.source==='pdf'?'application/pdf,.pdf':'video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm'} onChange={e=>{const f=e.target.files?.[0]??null;set({file:f});setError(f?fileProblem(f,form.source==='pdf'?'document':'video'):'')}}/>
     {form.source==='upload'&&<small className="muted">MP4 plays on every phone. Longer videos: use a YouTube link instead.</small>}</label>}</>}
   {form.source==='pdf'&&<label className="inlinecheck"><input type="checkbox" checked={form.needsSignature} onChange={e=>set({needsSignature:e.target.checked})}/>They must sign it (a signed copy is saved for you)</label>}
   <label>Who needs this?<select value={form.audience} onChange={e=>set({audience:e.target.value as Audience})}>{AUDIENCES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
   {form.audience==='selected'&&<fieldset className="peoplepick"><legend>Pick people</legend>{people.map(p=><label key={p.user_id} className="inlinecheck"><input type="checkbox" checked={form.people.includes(p.user_id)} onChange={e=>set({people:e.target.checked?[...form.people,p.user_id]:form.people.filter(x=>x!==p.user_id)})}/>{p.display_name} <span className="muted">· {roleLabel(p.role)}</span></label>)}</fieldset>}
   {form.audience==='all_crew'&&<small className="muted">New crew members get it automatically.</small>}
   <label className="inlinecheck"><input type="checkbox" checked={form.required} onChange={e=>set({required:e.target.checked})}/>Required (shows a reminder until it’s done)</label>
   <div className="formactions"><button type="button" className="primary" disabled={!!busy} onClick={save}>{busy==='upload'?'Uploading… (large videos take a few minutes)':busy==='save'?'Saving…':form.id?'Save changes':'Add'}</button><button type="button" className="secondary" disabled={!!busy} onClick={()=>{setForm(null);setError('')}}>Cancel</button></div>
  </div>}

  <div className="sectionheading"><h3>{showArchived?'Archived':'Current training'}</h3><label className="inlinecheck"><input type="checkbox" checked={showArchived} onChange={e=>setShowArchived(e.target.checked)}/>Show archived</label></div>
  {loading?<p>Loading…</p>:!shown.length?<div className="empty"><h3>{showArchived?'Nothing archived.':'No training yet.'}</h3><p>{showArchived?'':'Click “+ Add training” to upload your first video or PDF.'}</p></div>
  :<div className="traininglist">{shown.map((it,idx)=>{const rows=status.filter(s=>s.item_id===it.id),done=rows.filter(s=>s.completed_at).length,expanded=open===it.id;
   return <article key={it.id} className={'trainingcard'+(it.active?'':' archived')}>
    <div className="trainingtop"><span className="trainingicon" aria-hidden="true">{it.kind==='document'?'📄':'🎬'}</span><div className="trainingtitle"><b>{it.title}</b>
     <small className="muted">{it.kind==='document'?(it.needs_signature?'PDF · signature':'PDF · read'):it.video_url?'YouTube video':'Video'} · {audienceLabel(it.audience)}{it.audience==='selected'?` (${(people2[it.id]??[]).length})`:''}{it.required?' · Required':' · Optional'}</small></div>
     {it.active&&<span className={'badge '+(rows.length&&done===rows.length?'badge-on':done?'badge-pending':'badge-off')}>{done} of {rows.length} done</span>}</div>
    {it.description&&<p className="muted">{it.description}</p>}
    <div className="formactions">
     {it.active&&<button type="button" className="secondary" onClick={()=>setOpen(expanded?'':it.id)}>{expanded?'Hide progress':'Who’s done?'}</button>}
     {it.object_path?<button type="button" className="secondary" onClick={()=>openFile(it.object_path!)}>Open</button>:it.video_url&&<a className="secondary buttonlink" href={it.video_url} target="_blank" rel="noopener noreferrer">Open on YouTube</a>}
     <button type="button" className="secondary" disabled={!!busy} onClick={()=>edit(it)}>Edit</button>
     {it.active&&!showArchived&&<><button type="button" className="secondary" aria-label="Move up" disabled={!!busy||idx===0} onClick={()=>move(it,-1)}>↑</button><button type="button" className="secondary" aria-label="Move down" disabled={!!busy||idx===shown.length-1} onClick={()=>move(it,1)}>↓</button></>}
     {it.active?<button type="button" className="secondary" disabled={busy===it.id} onClick={()=>setActive(it,false)}>Archive</button>:<button type="button" className="secondary" disabled={busy===it.id} onClick={()=>setActive(it,true)}>Restore</button>}
     {done===0&&<button type="button" className="danger" disabled={busy===it.id} onClick={()=>remove(it)}>Delete</button>}
    </div>
    {expanded&&(rows.length?<ul className="progresslist">{rows.map(r=><li key={r.user_id}><span>{r.completed_at?'✅':'⏳'} {r.display_name} <span className="muted">· {roleLabel(r.role)}</span></span>
      <span>{r.completed_at?<>{it.kind==='document'&&it.needs_signature?'Signed':'Done'} {day(r.completed_at)}{r.signed_object_path&&<> · <button type="button" className="linkbtn" onClick={()=>openFile(r.signed_object_path!)}>Signed copy</button></>}</>:<span className="muted">Not yet</span>}</span></li>)}</ul>
     :<p className="muted">Nobody is assigned yet.</p>)}
   </article>})}</div>}
 </section>;
}
