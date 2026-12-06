import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';
import {COMPANY} from './workorder';

// Referral partner portal (owner request 2026-12-05): refer a client, follow each referral's progress, and see
// commission earned and payouts. Partners see client name, move date, progress and commission only.
type Portal={partner:{name:string;company_name:string|null;kind:string;commission_type:'flat'|'percent';commission_flat_cents:number;commission_percent:number};
 referrals:{id:string;client:string;move_date:string|null;status:string;submitted_at:string;completed_on:string|null;earned_cents:number}[];
 payouts:{paid_on:string;amount_cents:number;method:string;reference:string|null}[];
 totals:{earned_cents:number;paid_cents:number;earned_this_year_cents:number;paid_this_year_cents:number;referrals:number;completed:number}};
export const STATUS:Record<string,[string,string]>={submitted:['Received','badge-pending'],estimate:['Estimate in progress','badge-pending'],booked:['Booked','badge-on'],
 completed:['Completed','badge-done'],cancelled:['Cancelled','badge-off'],closed:['Closed','badge-off']};
const METHOD:Record<string,string>={zelle:'Zelle',check:'Check',cash:'Cash',other:'Other'};
const usd=(c:number)=>(Number(c)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const day=(k:string|null)=>k?new Date(k.slice(0,10)+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'}):'Not set';
const blank={first:'',last:'',phone:'',email:'',date:'',from:'',to:'',notes:''};

export default function PartnerPortal({email,onSignOut}:{email:string;onSignOut:()=>void}){
 const [p,setP]=useState<Portal|null>(null),[error,setError]=useState(''),[form,setForm]=useState(blank),[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[formError,setFormError]=useState(''),[rev,setRev]=useState(0);
 useEffect(()=>{supabase.rpc('partner_portal').then(r=>{if(r.error)setError(errorText(r.error,'Could not load your portal.'));else setP(r.data as Portal)})},[rev]);
 const set=(k:keyof typeof blank,v:string)=>setForm(f=>({...f,[k]:v}));
 async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setFormError('');setMsg('');
  try{const r=await supabase.rpc('submit_referral',{client_first:form.first,client_last:form.last||null,client_phone:form.phone||null,client_email:form.email||null,
    move_date:form.date||null,from_address:form.from||null,to_address:form.to||null,notes:form.notes||null});
   if(r.error)throw r.error;setMsg(`Thank you! We received ${form.first.trim()}'s referral and will reach out to them soon.`);setForm(blank);setRev(n=>n+1)}
  catch(e){setFormError(errorText(e,'Could not send the referral. Please try again.'))}finally{setBusy(false)}}
 const deal=p?(p.partner.commission_type==='flat'?`${usd(p.partner.commission_flat_cents)} for every completed move you refer`:`${Number(p.partner.commission_percent)}% of every completed move you refer`):'';
 const owed=p?Math.max(0,p.totals.earned_cents-p.totals.paid_cents):0;
 return <div className="partnerpage">
  <header className="partnerhead"><img src="/brand/logo-dark.png" alt="The Movers"/><div className="partnerwho"><b>Partner portal</b><small>{email}</small></div><button type="button" className="secondary" onClick={onSignOut}>Sign out</button></header>
  {error?<p className="error">{error}</p>:!p?<p>Loading your portal…</p>:<>
   <h1>Welcome, {p.partner.name.split(' ')[0]}</h1>
   <p className="muted">{p.partner.company_name?`${p.partner.company_name} · `:''}You earn <b>{deal}</b>. Thank you for sending your clients to {COMPANY.name}!</p>
   <div className="kpis">
    <div><span>Owed to you</span><b>{usd(owed)}</b></div>
    <div><span>Paid this year</span><b>{usd(p.totals.paid_this_year_cents)}</b></div>
    <div><span>All-time earned</span><b>{usd(p.totals.earned_cents)}</b><small>{usd(p.totals.paid_cents)} paid so far</small></div>
    <div><span>Referrals</span><b>{p.totals.referrals}</b><small>{p.totals.completed} completed moves</small></div>
   </div>
   <section className="panel jobpanel"><h2>Refer a client</h2>
    <form onSubmit={submit} className="referform">
     <div className="fields">
      <label>Client first name<input required maxLength={100} value={form.first} onChange={e=>set('first',e.target.value)}/></label>
      <label>Last name<input maxLength={100} value={form.last} onChange={e=>set('last',e.target.value)}/></label>
      <label>Phone<input type="tel" maxLength={40} value={form.phone} onChange={e=>set('phone',e.target.value)} placeholder="(469) 555-0100"/></label>
      <label>Email<input type="email" maxLength={254} value={form.email} onChange={e=>set('email',e.target.value)}/></label>
      <label>Move date (if known)<input type="date" value={form.date} onChange={e=>set('date',e.target.value)}/></label>
     </div>
     <label>Moving from (optional)<input maxLength={300} value={form.from} onChange={e=>set('from',e.target.value)} placeholder="Street, city"/></label>
     <label>Moving to (optional)<input maxLength={300} value={form.to} onChange={e=>set('to',e.target.value)} placeholder="Street, city"/></label>
     <label>Notes for our office (optional)<textarea maxLength={2000} rows={2} value={form.notes} onChange={e=>set('notes',e.target.value)} placeholder="Best time to call, size of the home, anything helpful"/></label>
     <p className="muted">We need a phone number or an email so we can reach your client.</p>
     <p className="error" role="alert">{formError}</p><p className="success" role="status">{msg}</p>
     <button className="primary" disabled={busy||!form.first.trim()||(!form.phone.trim()&&!form.email.trim())}>{busy?'Sending…':'Send referral'}</button>
    </form>
   </section>
   <section className="panel jobpanel"><h2>Your referrals</h2>
    {!p.referrals.length?<p className="muted">No referrals yet. Use the form above to send your first one.</p>:
    <div className="tablewrap"><table><thead><tr><th>Client</th><th>Referred</th><th>Move date</th><th>Progress</th><th>You earned</th></tr></thead><tbody>
     {p.referrals.map(r=><tr key={r.id}><td><b>{r.client}</b></td><td>{day(r.submitted_at)}</td><td>{day(r.move_date)}</td>
      <td><span className={'badge '+(STATUS[r.status]?.[1]??'badge-done')}>{STATUS[r.status]?.[0]??r.status}</span>{r.completed_on&&<small className="muted"> · {day(r.completed_on)}</small>}</td>
      <td>{r.status==='completed'?<b>{usd(r.earned_cents)}</b>:<span className="muted">{['cancelled','closed'].includes(r.status)?'—':'When the move is done'}</span>}</td></tr>)}
    </tbody></table></div>}
   </section>
   <section className="panel jobpanel"><h2>Payments to you</h2>
    {!p.payouts.length?<p className="muted">No payments yet. Payments are sent after referred moves are completed.</p>:
    <div className="tablewrap"><table><thead><tr><th>Date</th><th>Amount</th><th>How</th><th>Reference</th></tr></thead><tbody>
     {p.payouts.map((x,i)=><tr key={i}><td>{day(x.paid_on)}</td><td><b>{usd(x.amount_cents)}</b></td><td>{METHOD[x.method]??x.method}</td><td>{x.reference??''}</td></tr>)}
    </tbody></table></div>}
    <p className="muted">Questions about a referral or a payment? Call us at {COMPANY.phone}.</p>
   </section>
  </>}
 </div>;
}
