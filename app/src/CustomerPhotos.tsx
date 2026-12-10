import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {COMPANY} from './workorder';
import {compress} from './JobPhotos';

const Phone=()=><a href="tel:+14692006699">469-200-6699</a>;
const mdy=(d:string)=>{const [y,m,day]=d.slice(0,10).split('-');return `${Number(m)}/${Number(day)}/${y}`};
type Info={first_name:string;move_date:string;count:number;max:number;open:boolean};
async function call(body:Record<string,unknown>){
 const r=await supabase.functions.invoke('movers-customer-email',{body});
 if(r.error){let m='Something went wrong.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
 return r.data;
}

/** Public page from the "Send us photos" button in estimate and Written Proposal emails (?photos=<code>). No login.
 *  Owner request 2026-12-09: customers send photos so the office can quote a flat rate and plan for special items; they land on the job, marked
 *  "From customer". Each photo is shrunk on the phone first (faster, and at most about 1 MB). */
export default function CustomerPhotos({token}:{token:string}){
 const [info,setInfo]=useState<Info|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(''),[formError,setFormError]=useState(''),[sent,setSent]=useState(0);
 const input=useRef<HTMLInputElement|null>(null);
 useEffect(()=>{call({mode:'photo_info',token}).then(d=>setInfo(d as Info)).catch(e=>setError(errorText(e,'This link could not be opened.')))},[token]);
 async function upload(files:FileList|null){if(!files?.length||!info)return;setFormError('');let done=0;
  const list=[...files].slice(0,Math.max(0,info.max-info.count));
  for(const [i,file] of list.entries()){
   setBusy(`Sending ${i+1} of ${list.length}…`);
   try{
    if(!file.type.startsWith('image/'))throw Error('Only photos can be sent here.');
    const blob=await compress(file);
    const slot=await call({mode:'photo_start',token}) as {path:string;upload_token:string};
    const up=await supabase.storage.from('job-photos').uploadToSignedUrl(slot.path,slot.upload_token,blob,{contentType:'image/jpeg'});if(up.error)throw up.error;
    const r=await call({mode:'photo_done',token,path:slot.path}) as {count:number};
    done++;setInfo(x=>x&&{...x,count:r.count});
   }catch(e){setFormError(errorText(e,'A photo could not be sent. Check your signal and try again.'));break}}
  setSent(n=>n+done);setBusy('');if(input.current)input.current.value=''}
 const left=info?Math.max(0,info.max-info.count):0;
 return <div className="proposalpage"><div className="proposalcard">
  <img className="proposalbanner" src="/brand/email-estimate.jpg" alt="The Movers"/>
  <h1>Send photos to The Movers</h1>
  {error?<><p className="error">{error}</p><p>You can also text or email your photos, or call us at <Phone/>.</p></>
  :!info?<p>Loading…</p>
  :!info.open?<p>This move is no longer taking photos. Please call us at <Phone/>.</p>
  :<div className="problemform">
    <p>Hi {info.first_name}, send us photos of the rooms and items you are moving on {mdy(info.move_date)}, and we can give you a flat rate: one set price, so you know the full cost before moving day. Have a piano, gun safe, artwork or other special items? Include photos of those too, so we bring the right crew and equipment.</p>
    {sent>0&&<p className="agreed">✓ Thank you! {sent} photo{sent===1?'':'s'} received. You can send more anytime.</p>}
    {left>0?<label className="primary camerabtn">📷 {busy||'Choose or take photos'}<input ref={input} type="file" accept="image/*" multiple hidden disabled={!!busy} onChange={e=>upload(e.target.files)}/></label>
     :<p className="muted">You have sent the most photos we can take for one move ({info.max}). Thank you!</p>}
    <p className="muted">{info.count} of {info.max} photos sent so far.</p>
    <p className="error" role="alert">{formError}</p>
   </div>}
  <footer className="proposalfoot"><img src="/brand/logo-email.png" alt="The Movers"/><div><b>The Movers</b><br/>Our Faith Can Move Mountains<br/>{COMPANY.street}, {COMPANY.city}<br/><Phone/> · <a href="https://www.themoverz.com">www.themoverz.com</a></div></footer>
 </div></div>;
}
