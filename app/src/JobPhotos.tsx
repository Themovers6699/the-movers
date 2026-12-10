import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {fitWithin} from './crew';

type Photo={id:string;object_path:string;category:string;caption:string|null;created_at:string;taken_at:string|null;latitude:number|null;longitude:number|null;url?:string};
/** Where the phone is now (asks permission once); null if refused, unavailable or slow. */
const here=()=>new Promise<GeolocationPosition|null>(ok=>{if(!('geolocation' in navigator))return ok(null);navigator.geolocation.getCurrentPosition(p=>ok(p),()=>ok(null),{enableHighAccuracy:true,timeout:8000,maximumAge:60000})});
const when=(t:string)=>new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const mapLink=(p:Photo)=>p.latitude!=null&&p.longitude!=null?`https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`:null;
const CATEGORIES:[string,string][]=[['before','Before'],['after','After'],['damage','Damage'],['uniform','Uniform'],['other','Other']];
/** Photos customers send from the link in their emails (owner 2026-12-09); staff cannot pick this type. */
const LABELS:[string,string][]=[...CATEGORIES,['customer','From customer']];

/** Shrink a phone photo to max 1600 px JPEG before upload (faster on mobile data, smaller storage). */
export async function compress(file:File):Promise<Blob>{
 const bmp=await createImageBitmap(file);const {width,height}=fitWithin(bmp.width,bmp.height);
 const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
 canvas.getContext('2d')!.drawImage(bmp,0,0,width,height);bmp.close?.();
 return await new Promise((ok,fail)=>canvas.toBlob(b=>b?ok(b):fail(Error('Could not process the photo')),'image/jpeg',0.82));
}

// Private job photos: assigned crew and office can view; crew leaders and movers can add (owner decision).
// The office adds photos too, from a computer or phone (owner 2026-12-09), and can delete any photo.
export default function JobPhotos({companyId,jobId,userId,canAdd=true,office=false}:{companyId:string;jobId:string;userId:string;canAdd?:boolean;office?:boolean}){
 const [photos,setPhotos]=useState<Photo[]>([]),[category,setCategory]=useState(office?'other':'before'),[busy,setBusy]=useState(''),[error,setError]=useState(''),[revision,setRevision]=useState(0),[open,setOpen]=useState<Photo|null>(null);
 const input=useRef<HTMLInputElement|null>(null);
 useEffect(()=>{let live=true;(async()=>{try{
  const r=await supabase.from('job_photos').select('id,object_path,category,caption,created_at,taken_at,latitude,longitude').eq('company_id',companyId).eq('job_id',jobId).order('created_at',{ascending:false});
  if(r.error)throw r.error;const rows=(r.data??[]) as Photo[];
  if(rows.length){const s=await supabase.storage.from('job-photos').createSignedUrls(rows.map(p=>p.object_path),3600);if(s.error)throw s.error;const urls=new Map((s.data??[]).map(x=>[x.path,x.signedUrl]));rows.forEach(p=>p.url=urls.get(p.object_path)??undefined)}
  if(live)setPhotos(rows)}catch(e){if(live)setError(errorText(e,'Could not load photos.'))}})();return()=>{live=false}},[companyId,jobId,revision]);

 async function upload(files:FileList|null){if(!files?.length)return;setError('');
  // The office uploads from a desk: no location; its own login decides the folder.
  const me=userId||(await supabase.auth.getUser()).data.user?.id;if(!me){setError('Sign in again to add photos.');return}
  setBusy(office?'Uploading…':'Getting location…');const pos=office?null:await here();
  for(const [i,file] of [...files].entries()){
   setBusy(`Uploading ${i+1} of ${files.length}…`);
   try{const blob=await compress(file);const path=`${companyId}/${jobId}/${me}/${crypto.randomUUID()}.jpg`;
    const up=await supabase.storage.from('job-photos').upload(path,blob,{contentType:'image/jpeg',upsert:false});if(up.error)throw up.error;
    const taken=file.lastModified&&Math.abs(Date.now()-file.lastModified)<7*86400000?new Date(file.lastModified).toISOString():new Date().toISOString();
    const row=await supabase.from('job_photos').insert({company_id:companyId,job_id:jobId,object_path:path,category,taken_at:taken,latitude:pos?.coords.latitude??null,longitude:pos?.coords.longitude??null,accuracy_m:pos?Math.round(pos.coords.accuracy):null});if(row.error)throw row.error}
   catch(e){setError(errorText(e,'A photo could not be uploaded. Check your signal and try again.'));break}}
  setBusy('');if(input.current)input.current.value='';setRevision(n=>n+1)}
 async function remove(p:Photo){if(!window.confirm('Delete this photo? This cannot be undone.'))return;setError('');
  try{const s=await supabase.storage.from('job-photos').remove([p.object_path]);if(s.error)throw s.error;
   const r=await supabase.from('job_photos').delete().eq('company_id',companyId).eq('id',p.id);if(r.error)throw r.error;setOpen(null);setRevision(n=>n+1)}
  catch(e){setError(errorText(e,'The photo could not be deleted.'))}}

 const label=(c:string)=>LABELS.find(x=>x[0]===c)?.[1]??c;
 return <section className="panel jobpanel"><div className="sectionheading"><h2>Photos ({photos.length})</h2></div>
  {canAdd&&<div className="photoadd">
   <div className="miniswitch" role="group" aria-label="Photo type">{CATEGORIES.map(([v,l])=><button type="button" key={v} className="yes" aria-pressed={category===v} onClick={()=>setCategory(v)}>{l}</button>)}</div>
   <label className="primary camerabtn">📷 {busy||(office?'Add photos':'Take or add photos')}<input ref={input} type="file" accept="image/*" {...(office?{}:{capture:'environment' as const})} multiple hidden disabled={!!busy} onChange={e=>upload(e.target.files)}/></label>
  </div>}
  {error&&<p role="alert" className="error">{error}</p>}
  {photos.length?<div className="photogrid">{photos.map(p=><button type="button" key={p.id} className="photothumb" onClick={()=>setOpen(p)}>{p.url?<img src={p.url} alt={`${label(p.category)} photo`} loading="lazy"/>:<span>Photo</span>}<span className={'phototag tag-'+p.category}>{label(p.category)}</span><span className="photometa">{when(p.taken_at??p.created_at)}{mapLink(p)?' · 📍':''}</span></button>)}</div>:<p className="muted">No photos yet.{office?' Add photos the customer sent you, or they can send their own from the link in their estimate email.':canAdd?' Take "before" photos of furniture and walls when you arrive.':''}</p>}
  {open&&<div className="photoviewer" role="dialog" aria-label="Photo" onClick={()=>setOpen(null)}>{open.url&&<img src={open.url} alt="Job photo"/>}<p>{label(open.category)} · {open.category==='customer'?'sent':'taken'} {when(open.taken_at??open.created_at)}{mapLink(open)&&<> · <a href={mapLink(open)!} target="_blank" rel="noopener noreferrer" onClick={e=>e.stopPropagation()}>📍 see location on map</a></>}{!mapLink(open)&&open.category!=='customer'&&' · location not recorded'}</p><div className="photoactions"><button type="button" className="secondary">Close</button>{office&&<button type="button" className="danger" onClick={e=>{e.stopPropagation();remove(open)}}>Delete photo</button>}</div></div>}
 </section>;
}
