import {Fragment,useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {COMPANY} from './workorder';

type Proposal={content:{kind:string;paragraphs:string[];terms:string[]};sent_at:string;agreed_at:string|null;agreed_name:string|null;newest:boolean;job_status:string;kind?:string;date_passed?:boolean};

/** Text with **bold** marks -> React (no HTML is injected). */
export function Rich({text}:{text:string}){return <>{text.split(/\*\*(.+?)\*\*/g).map((part,i)=>i%2?<b key={i}>{part}</b>:<Fragment key={i}>{part}</Fragment>)}</>}
const when=(t:string)=>new Date(t).toLocaleString('en-US',{dateStyle:'long',timeStyle:'short'});
const Phone=()=><a href="tel:+14692006699">469-200-6699</a>;

const usd=(c:number)=>'$'+(c/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
/** After agreeing: pay the deposit by card on Square's secure page (owner request 2026-12-06; no card fee on deposits).
 *  Square sends the customer back here with &paid=1. */
function DepositPay({token,reserve=false}:{token:string;reserve?:boolean}){
 const paid=new URLSearchParams(location.search).get('paid')==='1';
 const [info,setInfo]=useState<{enabled:boolean;due_cents:number}|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{supabase.functions.invoke('movers-square',{body:{mode:'deposit_info',token}}).then(r=>{if(!r.error&&r.data)setInfo(r.data)})},[token]);
 if(paid)return <p className="agreed">✓ Thank you! Your deposit payment was received{reserve?' and your move is booked':''}. Square is emailing you a receipt.</p>;
 if(!info?.enabled)return null;
 async function pay(){setBusy(true);setError('');
  try{const r=await supabase.functions.invoke('movers-square',{body:{mode:'deposit_pay',token}});
   if(r.error){let m='The payment page could not be opened. Please call us at 469-200-6699.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   window.location.assign((r.data as {url:string}).url)}
  catch(e){setError(errorText(e,'The payment page could not be opened. Please call us at 469-200-6699.'));setBusy(false)}}
 return <div className="depositpay">
  {reserve?<p><b>Last step:</b> pay your <b>{usd(info.due_cents)}</b> deposit by card. <b>Your move is booked as soon as it's paid.</b></p>
   :<p><b>Secure your move date:</b> pay your <b>{usd(info.due_cents)}</b> deposit by card now.</p>}
  <button type="button" className="primary" disabled={busy} onClick={pay}>{busy?'Opening secure payment…':reserve?`Pay ${usd(info.due_cents)} deposit and book`:`Pay ${usd(info.due_cents)} deposit`}</button>
  <p className="muted">You will pay on Square's secure page. We never see your card number.</p>
  {error&&<p className="error" role="alert">{error}</p>}
 </div>;
}

/** Where Square sends customers after paying an office pay link (?paid=1). No login, nothing private shown. */
export function PaidPage(){
 return <div className="proposalpage"><div className="proposalcard">
  <section className="agreebox top"><h2 className="agreetitle">Thank you for your payment!</h2>
   <p className="agreed">✓ Your payment to The Movers was received. Square is emailing you a receipt.</p>
   <p>Questions? Call us at <Phone/>.</p></section>
  <footer className="proposalfoot"><img src="/brand/logo-email.png" alt="The Movers"/><div><b>The Movers</b><br/>Our Faith Can Move Mountains<br/>{COMPANY.street}, {COMPANY.city}<br/><Phone/> · <a href="https://www.themoverz.com">www.themoverz.com</a></div></footer>
 </div></div>;
}

/** Public page the customer opens from the Written Proposal email (?agree=<code>). No login. */
export default function ProposalPage({token}:{token:string}){
 const [p,setP]=useState<Proposal|null>(null),[error,setError]=useState(''),[name,setName]=useState(''),[checked,setChecked]=useState(false),[texts,setTexts]=useState(false),[busy,setBusy]=useState(false),[formError,setFormError]=useState('');
 useEffect(()=>{supabase.rpc('get_proposal',{token}).then(r=>{if(r.error)setError(errorText(r.error,'This link could not be opened.'));else setP(r.data as Proposal)})},[token]);
 // "Reserve My Spot" from an estimate email (owner 2026-12-08): agree to the terms, then pay the deposit; paying books the move.
 const res=p?.kind==='estimate',paidBack=new URLSearchParams(location.search).get('paid')==='1';
 const form=(label:string)=><form onSubmit={agree}>
  <p className="muted">{res?'Please read your estimate and the terms below, then agree here. Next you will pay your deposit to book the move.':'Please read your proposal and the terms below, then confirm here.'}</p>
  <label>Your full name<input required minLength={2} maxLength={100} autoComplete="name" value={name} onChange={e=>setName(e.target.value)}/></label>
  <label className="checkline"><input type="checkbox" required checked={checked} onChange={e=>setChecked(e.target.checked)}/> I have read and agree to the {res?'estimate':'proposal'} and terms below and the Rights &amp; Responsibilities pamphlet.</label>
  {/* Optional, separate from agreeing to the terms (texting permission, owner decision 2026-12-02). */}
  <label className="checkline optin"><input type="checkbox" checked={texts} onChange={e=>setTexts(e.target.checked)}/> <span><b>Optional:</b> Yes, text me reminders about my move from The Movers at the phone number on file. Texts come from <b>{COMPANY.textFrom}</b>. Message frequency varies (usually 1–2 texts per move). Msg &amp; data rates may apply. Reply STOP to opt out, HELP for help.</span></label>
  <p className="error" role="alert">{formError}</p>
  <button className="primary" disabled={busy||!checked||name.trim().length<2}>{busy?'Saving…':label}</button>
 </form>;
 const reserveBox=()=>!p?null
  :p.job_status==='booked'||p.job_status==='in_progress'?<p className="agreed">✓ {p.agreed_name?<>Thank you, <b>{p.agreed_name}</b>. </>:null}Your move is booked! {paidBack?'Square is emailing you a receipt. ':''}We look forward to moving you. Questions? Call us at <Phone/>.</p>
  :paidBack&&p.agreed_at?<p className="agreed">✓ Thank you, <b>{p.agreed_name}</b>! Your deposit payment was received and your move is being booked. Square is emailing you a receipt.</p>
  :!p.newest?<p className="warning">This estimate was replaced by a newer one. Please open the link in your <b>latest</b> email from The Movers.</p>
  :p.job_status!=='estimate'?<p className="warning">This estimate can no longer be reserved online. Please call us at <Phone/>.</p>
  :p.date_passed?<p className="warning">This move date has passed. Please call us at <Phone/> to choose a new date.</p>
  :p.agreed_at?<><p className="agreed">✓ Thank you, <b>{p.agreed_name}</b>. You agreed to these terms on {when(p.agreed_at)}.</p><DepositPay token={token} reserve/></>
  :form('Agree and continue to deposit');
 async function agree(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setFormError('');
  try{const r=await supabase.rpc('agree_to_proposal',{token,signer_name:name,user_agent:navigator.userAgent.slice(0,300),sms_opt_in:texts});if(r.error)throw r.error;
   const d=r.data as {agreed_at:string;agreed_name:string};setP(old=>old&&{...old,agreed_at:d.agreed_at,agreed_name:d.agreed_name})}
  catch(e){setFormError(errorText(e,'Could not record your agreement. Please try again or call 469-200-6699.'))}finally{setBusy(false)}}
 return <div className="proposalpage"><div className="proposalcard">
  {error?<><img className="proposalbanner" src="/brand/email-proposal.jpg" alt="The Movers: Time to move!"/><h1>Written Proposal</h1><p className="error">{error}</p><p>Questions? Call us at <Phone/> or reply to the email we sent you.</p></>
  :!p?<p>Loading your proposal…</p>
  :<>
   {/* The yellow agreement box is the very first thing customers see (owner, 2026-12-03); picture and proposal follow. */}
   <section className="agreebox top">
    <h2 className="agreetitle">{res?'Reserve your spot with The Movers':'Confirm your move with The Movers'}</h2>
    {res?reserveBox()
    :p.agreed_at?<><p className="agreed">✓ Thank you, <b>{p.agreed_name}</b>. You agreed to these terms on {when(p.agreed_at)}. We look forward to your move!</p>{p.job_status==='booked'&&p.newest&&<DepositPay token={token}/>}</>
    :!p.newest?<p className="warning">This proposal was replaced by a newer one. Please open the link in your <b>latest</b> email from The Movers.</p>
    :p.job_status!=='booked'?<p className="warning">This move can no longer be confirmed online. Please call us at <Phone/>.</p>
    :form('I agree to the terms')}
   </section>
   <img className="proposalbanner" src={res?'/brand/email-estimate.jpg':'/brand/email-proposal.jpg'} alt={res?'The Movers: Let’s get you moving':'The Movers: Time to move!'}/>
   <h1>{res?'Your Moving Estimate':'Written Proposal'}</h1>
   {p.content.paragraphs.map((x,i)=><p key={i}><Rich text={x}/></p>)}
   <div className="proposalterms">{p.content.terms.map((t,i)=>t?<p key={i}><b>***</b> <Rich text={t}/></p>:<div key={i} className="gap"/>)}</div>
   <p><a className="pdflink" href="/docs/rights-and-responsibilities.pdf" target="_blank" rel="noopener">📄 Your Rights &amp; Responsibilities When You Move in Texas (PDF)</a></p>
   {res&&<p><a className="pdflink" href="/docs/limitation-of-liability.pdf" target="_blank" rel="noopener">📄 Household Goods Carrier Limitation of Liability (PDF)</a></p>}
  </>}
  <footer className="proposalfoot"><img src="/brand/logo-email.png" alt="The Movers"/><div><b>The Movers</b><br/>Our Faith Can Move Mountains<br/>{COMPANY.street}, {COMPANY.city}<br/><Phone/> · <a href="https://www.themoverz.com">www.themoverz.com</a></div></footer>
 </div></div>;
}
