import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {formatPhone} from './phone';
import Conversation,{msgTime,type Thread} from './Conversation';
import Estimates from './Estimates';

type Row={phone:string;name:string|null;last:string;at:string;dir:'in'|'out';unread:number};

/** Messages (owner request 2026-12-06): every customer text conversation, newest first, unread replies on top of mind. */
export default function Messages({companyId}:{companyId:string}){
 const [rows,setRows]=useState<Row[]|null>(null),[sel,setSel]=useState(''),[q,setQ]=useState(''),[error,setError]=useState(''),[thread,setThread]=useState<Thread|null>(null),[viewJob,setViewJob]=useState(''),[rev,setRev]=useState(0);
 useEffect(()=>{let live=true;const load=()=>supabase.rpc('message_threads',{target_company:companyId}).then(r=>{if(!live)return;if(r.error)setError(errorText(r.error,'Could not load messages.'));else setRows(r.data as Row[])});
  load();const t=setInterval(load,20000);return()=>{live=false;clearInterval(t)}},[companyId,rev]);
 if(viewJob)return <Estimates key={viewJob} companyId={companyId} initialJobId={viewJob} onSaved={()=>{}} onClose={()=>setViewJob('')}/>;
 const needle=q.trim().toLowerCase(),digits=q.replace(/\D/g,'');
 const shown=(rows??[]).filter(r=>!needle||(r.name??'').toLowerCase().includes(needle)||(digits.length>=3&&r.phone.includes(digits)));
 const unread=(rows??[]).reduce((n,r)=>n+r.unread,0);
 const pick=(p:string)=>{setSel(p);setThread(null);setRows(rs=>rs?.map(r=>r.phone===p?{...r,unread:0}:r)??null)};
 return <section className="panel msgpage">
  <div className="sectionheading"><h2>Messages</h2>{unread>0&&<span className="badge badge-pending">{unread} unread</span>}</div>
  <p className="muted">Texts with customers from (469) 336-6933. Replies show up here within a minute.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  <div className={'msglayout'+(sel?' open':'')}>
   <div className="threadcol">
    <input type="search" placeholder="Search name or number" aria-label="Search conversations" value={q} onChange={e=>setQ(e.target.value)}/>
    {!rows?<p className="muted">Loading…</p>:shown.length===0?<p className="muted">{rows.length?'No matches.':'No texts yet. Customer replies will appear here.'}</p>:
    <ul className="threadlist">{shown.map(r=><li key={r.phone}><button type="button" className={(sel===r.phone?'current ':'')+(r.unread?'unread':'')} onClick={()=>pick(r.phone)}>
     <span className="threadtop"><b>{r.name??formatPhone(r.phone)}</b><small>{msgTime(r.at)}</small></span>
     <span className="threadlast">{r.dir==='out'?'You: ':''}{r.last}</span>
     {r.unread>0&&<span className="threadcount" aria-label={`${r.unread} unread`}>{r.unread}</span>}
    </button></li>)}</ul>}
   </div>
   <div className="chatcol">
    {!sel?<p className="muted chatempty">Choose a conversation.</p>:<>
     <div className="chathead"><button type="button" className="secondary backbtn" onClick={()=>{setSel('');setRev(n=>n+1)}}>← All messages</button>
      <div><b>{thread?.customer?.name??formatPhone(sel)}</b><small className="muted">{formatPhone(sel)}</small></div>
      {thread?.job&&<button type="button" className="secondary" onClick={()=>setViewJob(thread.job!.id)}>Open job ({new Date(thread.job.move_date+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric'})})</button>}</div>
     <Conversation key={sel} companyId={companyId} phone={sel} onThread={setThread}/>
    </>}
   </div>
  </div>
 </section>;
}
