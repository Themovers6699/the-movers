import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

type Link={id:string;kind:'deposit'|'balance'|'custom';amount_cents:number;card_fee_cents:number;status:string;url:string|null;created_at:string;paid_cents:number|null;paid_at:string|null;receipt_url:string|null};
const usd=(c:number)=>'$'+(Number(c)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const stamp=(t:string)=>new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const KIND:Record<string,string>={deposit:'Deposit',balance:'Balance',custom:'Payment'};
const cents=(s:string)=>{const t=s.trim().replace(/[$,]/g,'');return /^\d+(\.\d{1,2})?$/.test(t)?Math.round(Number(t)*100):NaN};
async function call(fn:string,body:Record<string,unknown>){
 const r=await supabase.functions.invoke(fn,{body});
 if(r.error){let m='Something went wrong. Try again.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
 return r.data;
}

/** Office: Square pay links for a job (owner request 2026-12-06). The customer pays on Square's page; the payment then
 *  records itself on the job (deposit before the move, payment with 3% card fee after it). */
export default function SquarePay({companyId,jobId,status}:{companyId:string;jobId:string;status:string}){
 const done=status==='completed';
 const [links,setLinks]=useState<Link[]>([]),[kind,setKind]=useState<'deposit'|'balance'|'custom'>(done?'balance':'deposit'),[amount,setAmount]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0),[phone,setPhone]=useState<string|null>(null);
 useEffect(()=>{let live=true;const load=()=>supabase.from('square_pay_links').select('id,kind,amount_cents,card_fee_cents,status,url,created_at,paid_cents,paid_at,receipt_url').eq('company_id',companyId).eq('job_id',jobId).order('created_at',{ascending:false}).limit(20)
  .then(r=>{if(live&&!r.error)setLinks((r.data??[]) as Link[])});
  load();const t=setInterval(load,20000);return()=>{live=false;clearInterval(t)}},[companyId,jobId,rev]);
 useEffect(()=>{supabase.from('jobs').select('customer_id').eq('company_id',companyId).eq('id',jobId).single().then(j=>{if(j.data?.customer_id)supabase.from('customers').select('phone').eq('company_id',companyId).eq('id',j.data.customer_id).single().then(c=>setPhone(c.data?.phone??null))})},[companyId,jobId]);
 if(status==='cancelled')return null;
 const run=async(f:()=>Promise<string>)=>{if(busy)return;setBusy(true);setError('');setMsg('');try{setMsg(await f())}catch(e){setError(errorText(e,'Something went wrong. Try again.'))}finally{setBusy(false)}};
 const create=()=>run(async()=>{const a=amount.trim()?cents(amount):NaN;
  if(kind==='custom'&&!(a>=100))throw Error('Enter the amount (at least $1.00).');if(kind==='deposit'&&amount.trim()&&!(a>=100))throw Error('Enter the deposit amount (at least $1.00), or leave it empty for the deposit due.');
  const d=await call('movers-square',{mode:'office_link',company_id:companyId,job_id:jobId,kind,...(kind!=='balance'&&amount.trim()?{amount_cents:a}:{})});
  setAmount('');setRev(n=>n+1);return d.reused?`This pay link for ${usd(d.total_cents)} is already open. Copy, email or text it below.`:`Pay link created for ${usd(d.total_cents)}${d.card_fee_cents?` (includes ${usd(d.card_fee_cents)} card fee)`:''}. Copy, email or text it below.`});
 const copy=(l:Link)=>run(async()=>{await navigator.clipboard.writeText(l.url!);return 'Link copied. Paste it in a text or email.'});
 const email=(l:Link)=>run(async()=>{if(!window.confirm(`Email this ${usd(l.amount_cents+l.card_fee_cents)} pay link to the customer?`))return '';const d=await call('movers-square',{mode:'office_email',company_id:companyId,link_id:l.id});return `Pay link emailed to ${d.to}.`});
 const text=(l:Link)=>run(async()=>{const total=usd(l.amount_cents+l.card_fee_cents),what=l.kind==='deposit'?'your deposit':l.kind==='balance'?'your balance':'your payment';
  if(!window.confirm(`Text this ${total} pay link to the customer?`))return '';
  await call('movers-customer-email',{mode:'reply',company_id:companyId,job_id:jobId,phone,body:`The Movers: Here is your secure link to pay ${what} of ${total}: ${l.url} Questions? 469-200-6699`});return 'Pay link texted to the customer.'});
 return <section className="panel jobpanel squarepay">
  <div className="sectionheading"><h2>Card payments (Square)</h2></div>
  <p className="muted">Create a secure Square link the customer pays by card. Paid links record themselves here and on the work order. {done?'After the move, a 3% card fee is added.':'Deposits have no card fee.'}</p>
  <div className="payrow">
   <select aria-label="What the payment is for" value={kind} onChange={e=>{setKind(e.target.value as typeof kind);setAmount('')}}>
    <option value="deposit">Deposit (no card fee)</option>
    {done&&<option value="balance">Balance due (+3% card fee)</option>}
    <option value="custom">{done?'Other amount (+3% card fee)':'Other amount (no card fee)'}</option>
   </select>
   {kind!=='balance'&&<input aria-label="Amount" inputMode="decimal" placeholder={kind==='deposit'?'Deposit due':'Amount $'} value={amount} onChange={e=>setAmount(e.target.value)}/>}
   <button type="button" className="sendbtn" disabled={busy} onClick={create}>{busy?'Working…':'Create pay link'}</button>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}{msg&&<p className="success" role="status">{msg}</p>}
  {links.length>0&&<ul className="paylinks">{links.map(l=><li key={l.id} className={'paylink '+l.status}>
   <div><b>{KIND[l.kind]} {usd(l.amount_cents+l.card_fee_cents)}</b>{l.card_fee_cents>0&&<small className="muted"> (incl. {usd(l.card_fee_cents)} card fee)</small>}
    <small className="muted"> · created {stamp(l.created_at)}</small></div>
   {l.status==='paid'?<span className="badge badge-done">Paid {l.paid_at?stamp(l.paid_at):''}</span>:l.status==='open'?<span className="badge badge-pending">Waiting for payment</span>:<span className="badge badge-off">{l.status==='failed'?'Not created':'Cancelled'}</span>}
   {l.status==='paid'&&l.receipt_url&&<a href={l.receipt_url} target="_blank" rel="noopener noreferrer">Square receipt</a>}
   {l.status==='open'&&l.url&&<span className="btnrow"><button type="button" className="secondary" disabled={busy} onClick={()=>copy(l)}>Copy link</button><button type="button" className="secondary" disabled={busy} onClick={()=>email(l)}>Email</button>{phone&&<button type="button" className="secondary" disabled={busy} onClick={()=>text(l)}>Text</button>}</span>}
  </li>)}</ul>}
 </section>;
}
