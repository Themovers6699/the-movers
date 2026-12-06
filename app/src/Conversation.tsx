import {useEffect,useRef,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

export type Thread={phone:string;customer:{id:string;name:string;texts_ok:boolean}|null;stopped:boolean;can_reply:boolean;job:{id:string;move_date:string;status:string}|null;
 messages:{dir:'in'|'out';body:string;at:string;status?:string;kind?:string;eta?:number|null;by?:string|null}[]};
const KIND:Record<string,string>={reminder:'Day-before text',on_the_way:'On the way'};
const STATUS:Record<string,string>={delivered:'Delivered',sent:'Sent',failed:'Not delivered',undelivered:'Not delivered'};
export const msgTime=(iso:string)=>{const d=new Date(iso),today=new Date().toDateString()===d.toDateString();
 return today?d.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):d.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})};
/** Tell the app to refresh the red menu badges (a conversation was read or a reply was sent). */
export const badgesChanged=()=>window.dispatchEvent(new Event('movers:badges'));

/** A customer's text conversation: their replies and our texts, oldest first, with a reply box (owner request 2026-12-06).
 *  Opening it marks their replies read. Checks for new texts every 20 seconds while open. */
export default function Conversation({companyId,phone,jobId,onThread}:{companyId:string;phone:string;jobId?:string;onThread?:(t:Thread)=>void}){
 const [t,setT]=useState<Thread|null>(null),[text,setText]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[rev,setRev]=useState(0);
 const box=useRef<HTMLDivElement>(null),count=useRef(-1);
 useEffect(()=>{let live=true;const load=()=>supabase.rpc('open_message_thread',{target_company:companyId,target_phone:phone}).then(r=>{if(!live)return;if(r.error){setError(errorText(r.error,'Could not load the messages.'));return}
   const th=r.data as Thread;setT(th);onThread?.(th);if(th.messages.some(m=>m.dir==='in'))badgesChanged()});
  load();const timer=setInterval(load,20000);return()=>{live=false;clearInterval(timer)}},[companyId,phone,rev]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const n=t?.messages.length??0;if(n!==count.current&&box.current)box.current.scrollTop=box.current.scrollHeight;count.current=n},[t]);
 async function send(e:React.FormEvent){e.preventDefault();if(busy||!text.trim())return;setBusy(true);setError('');
  try{const r=await supabase.functions.invoke('movers-customer-email',{body:{mode:'reply',company_id:companyId,phone,body:text,...(jobId?{job_id:jobId}:{})}});
   if(r.error){let m='The text could not be sent.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   setText('');setRev(n=>n+1)}
  catch(e){setError(errorText(e,'The text could not be sent.'))}finally{setBusy(false)}}
 if(!t)return error?<p role="alert" className="error">{error}</p>:<p className="muted">Loading messages…</p>;
 return <div className="conversation">
  <div className="chat" ref={box} aria-live="polite">
   {t.messages.length===0&&<p className="muted chatempty">No texts with this number yet.</p>}
   {t.messages.map((m,i)=><div key={i} className={'bubble '+m.dir}>
    {m.dir==='out'&&m.kind&&KIND[m.kind]&&<span className="bubblekind">{KIND[m.kind]}</span>}
    <span className="bubbletext">{m.body}</span>
    <small>{msgTime(m.at)}{m.dir==='out'?` · ${m.kind==='office'?(m.by??'Office'):'Automatic / crew'}${m.status&&STATUS[m.status]?' · '+STATUS[m.status]:''}`:''}</small>
   </div>)}
  </div>
  {t.stopped?<p className="warning">This customer replied <b>STOP</b>, so no texts can be sent. They can text START to your business number to sign up again.</p>
  :!t.can_reply?<p className="muted">You can reply once the customer agrees to texts (tick “Customer agreed to texts” on their job) or texts you first.</p>
  :<form className="replybox" onSubmit={send}>
    <textarea rows={2} maxLength={480} value={text} placeholder="Type a reply…" aria-label="Reply" onChange={e=>setText(e.target.value)}
     onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();(e.currentTarget.form as HTMLFormElement).requestSubmit()}}}/>
    <button className="sendbtn" disabled={busy||!text.trim()}>{busy?'Sending…':'Send'}</button>
   </form>}
  {text.length>300&&<p className="muted">{480-text.length} characters left</p>}
  {error&&<p role="alert" className="error">{error}</p>}
 </div>;
}
