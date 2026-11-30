import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import SignaturePad from './SignaturePad';
import {BUCKET,buildSignedPdf,safeFileName,youtubeEmbed,youtubeId} from './training';
import {COMPANY} from './workorder';

export type MyItem={id:string;title:string;description:string|null;kind:'video'|'document';video_url:string|null;object_path:string|null;file_name:string|null;
 required:boolean;needs_signature:boolean;completed_at:string|null;signed_object_path:string|null};
const day=(t:string)=>new Date(t).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
/** Required items the person still has to finish (for the reminder banner). */
export const toDo=(list:MyItem[])=>list.filter(i=>i.required&&!i.completed_at).length;

async function signedUrl(path:string){const s=await supabase.storage.from(BUCKET).createSignedUrl(path,3600);if(s.error)throw s.error;return s.data.signedUrl}

/** Crew: my training videos and PDFs. */
export default function MyTraining({companyId,userId}:{companyId:string;userId:string}){
 const [items,setItems]=useState<MyItem[]>([]),[openId,setOpenId]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[rev,setRev]=useState(0);
 useEffect(()=>{let live=true;setLoading(true);Promise.resolve(supabase.rpc('my_training',{target_company:companyId})).then(r=>{if(!live)return;if(r.error)throw r.error;setItems((r.data??[]) as MyItem[]);setError('')})
  .catch((e:unknown)=>{if(live)setError(errorText(e,'Could not load your training.'))}).finally(()=>{if(live)setLoading(false)});return()=>{live=false}},[companyId,rev]);
 const open=items.find(i=>i.id===openId);
 if(open)return <ItemView key={open.id} item={open} companyId={companyId} userId={userId} onBack={()=>{setOpenId('');setRev(n=>n+1)}}/>;
 const todo=items.filter(i=>!i.completed_at),done=items.filter(i=>i.completed_at),left=toDo(items);
 return <section className="panel crew">
  <div className="sectionheading"><h2>My training</h2>{items.length>0&&<span className={'badge '+(left?'badge-pending':'badge-on')}>{left?`${left} required left`:'All required done'}</span>}</div>
  {error&&<p role="alert" className="error">{error}</p>}
  {loading?<p>Loading your training…</p>:!items.length?<div className="empty"><h3>No training assigned.</h3><p>When the office adds training videos or documents for you, they show up here.</p></div>:<>
   {todo.length>0&&<><h3>To do</h3><div className="crewlist">{todo.map(i=><Card key={i.id} item={i} onOpen={()=>setOpenId(i.id)}/>)}</div></>}
   {done.length>0&&<><h3>Finished</h3><div className="crewlist">{done.map(i=><Card key={i.id} item={i} onOpen={()=>setOpenId(i.id)}/>)}</div></>}
  </>}
 </section>;
}

function Card({item:i,onOpen}:{item:MyItem;onOpen:()=>void}){
 return <button type="button" className={'crewcard trainingitem'+(i.completed_at?' done':'')} onClick={onOpen}>
  <span className="crewcardtop"><span aria-hidden="true">{i.kind==='document'?'📄':'🎬'}</span> {i.kind==='document'?(i.needs_signature?'Read & sign':'Read'):'Watch'}
   <span className={'badge '+(i.completed_at?'badge-on':i.required?'badge-pending':'badge-done')}>{i.completed_at?'✓ Done':i.required?'Required':'Optional'}</span></span>
  <strong>{i.title}</strong>
  {i.description&&<span className="muted">{i.description}</span>}
  {i.completed_at&&<span className="muted">Finished {day(i.completed_at)}</span>}
 </button>;
}

function ItemView({item,companyId,userId,onBack}:{item:MyItem;companyId:string;userId:string;onBack:()=>void}){
 const [url,setUrl]=useState(''),[copyUrl,setCopyUrl]=useState(''),[watched,setWatched]=useState(false),[opened,setOpened]=useState(false),[name,setName]=useState(''),[png,setPng]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[doneMsg,setDoneMsg]=useState('');
 const yt=item.video_url?youtubeId(item.video_url):null,done=!!item.completed_at||!!doneMsg;
 // Links are prepared up front: phones (Safari) block a new tab opened after waiting for the network.
 useEffect(()=>{if(item.object_path)signedUrl(item.object_path).then(setUrl).catch(e=>setError(errorText(e,item.kind==='video'?'Could not load the video.':'Could not load the PDF.')));
  if(item.signed_object_path)signedUrl(item.signed_object_path).then(setCopyUrl).catch(()=>{})},[item]);
 async function finish(){setBusy(true);setError('');let uploaded='';
  try{
   if(item.needs_signature){
    if(name.trim().length<2)throw Error('Type your full name.');if(!png)throw Error('Please sign in the box.');
    let original:ArrayBuffer|null=null;try{const r=await fetch(await signedUrl(item.object_path!));if(r.ok)original=await r.arrayBuffer()}catch{/* signature page alone */}
    const bytes=await buildSignedPdf(original,{title:item.title,signerName:name.trim(),signaturePng:png,signedAt:new Date(),company:`${COMPANY.name} · ${COMPANY.street}, ${COMPANY.city} · ${COMPANY.phone}`});
    const path=`${companyId}/signed/${userId}/${safeFileName(item.title).slice(0,50)}-${Date.now()}.pdf`;
    const up=await supabase.storage.from(BUCKET).upload(path,new Blob([bytes.slice().buffer as ArrayBuffer],{type:'application/pdf'}),{contentType:'application/pdf',upsert:false});if(up.error)throw up.error;uploaded=path;
    const r=await supabase.rpc('complete_training',{target_company:companyId,item:item.id,signer_name:name.trim(),image:png,signed_path:path});if(r.error)throw r.error;uploaded='';
    setDoneMsg('Signed. Thank you! A signed copy was saved for you and the office.');
   }else{const r=await supabase.rpc('complete_training',{target_company:companyId,item:item.id});if(r.error)throw r.error;setDoneMsg(item.kind==='video'?'Marked as watched. Thank you!':'Marked as read. Thank you!')}
  }catch(e){if(uploaded)await supabase.storage.from(BUCKET).remove([uploaded]);setError(errorText(e,'Could not save. Please try again.'))}finally{setBusy(false)}}

 return <section className="panel crew">
  <button type="button" className="secondary" onClick={onBack}>‹ All training</button>
  <h2>{item.title}</h2>
  {item.description&&<p className="muted">{item.description}</p>}
  {item.kind==='video'?<>
   {yt?<div className="videobox"><iframe src={youtubeEmbed(yt)} title={item.title} allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin"/></div>
   :url?<video className="trainingvideo" src={url} controls playsInline preload="metadata" onEnded={()=>setWatched(true)}/>:!error&&<p>Loading the video…</p>}
   {!done&&<>{!yt&&!watched&&<p className="muted">Watch to the end. The button below unlocks when the video finishes.</p>}
    <button type="button" className="primary bigbtn" disabled={busy||(!yt&&!watched)} onClick={finish}>{busy?'Saving…':'✓ I watched this video'}</button></>}
  </>:<>
   {url?<a className="secondary bigbtn buttonlink" href={url} target="_blank" rel="noopener noreferrer" onClick={()=>setOpened(true)}>📄 Open the PDF{item.file_name?` (${item.file_name})`:''}</a>:!error&&<p>Loading the PDF…</p>}
   {!done&&(item.needs_signature?<div className="signform">
    <p>After reading it, sign below:</p>
    <p className="contracttext">I have read and understand “{item.title}”, and I agree to follow it.</p>
    <label>Your full name<input value={name} maxLength={100} autoComplete="name" onChange={e=>setName(e.target.value)}/></label>
    <SignaturePad label="Sign here" onChange={setPng}/>
    {!opened&&<p className="muted">Open the PDF first. The Sign button unlocks after you open it.</p>}
    <button type="button" className="primary bigbtn" disabled={busy||!opened||!png||name.trim().length<2} onClick={finish}>{busy?'Saving your signed copy…':'Sign'}</button>
   </div>:<>{!opened&&<p className="muted">Open the PDF first. The button unlocks after you open it.</p>}<button type="button" className="primary bigbtn" disabled={busy||!opened} onClick={finish}>{busy?'Saving…':'✓ I have read this'}</button></>)}
  </>}
  {error&&<p role="alert" className="error">{error}</p>}
  {done&&<div className="agreed">✓ {doneMsg||`Finished ${day(item.completed_at!)}`}
   {copyUrl&&!doneMsg&&<> · <a href={copyUrl} target="_blank" rel="noopener noreferrer">View my signed copy</a></>}</div>}
 </section>;
}
