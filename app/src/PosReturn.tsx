import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {readSquareReturn} from './squarepos';

const usd=(c:number)=>'$'+(c/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

/** The phone back from the Square app (?pos=1): ask the server to confirm the payment with Square and record it on the
 *  job (owner request 2026-12-06). Works even if this browser is not signed in (the charge's one-time code is used). */
export default function PosReturn(){
 const [msg,setMsg]=useState<{kind:'busy'|'ok'|'warn'|'error';text:string}>({kind:'busy',text:'Confirming the payment with Square…'});
 useEffect(()=>{const back=readSquareReturn(location.search);
  // Remove Square's answer from the address bar so a refresh or the back button cannot resend it.
  history.replaceState(null,'','/?pos=1');
  if(back.error){setMsg({kind:'warn',text:back.error+' Nothing was recorded. You can try again from the job.'});return}
  if(!back.charge_id){setMsg({kind:'error',text:'This payment could not be matched to a job. Check the Square app; if the card was charged, record it on the job by hand.'});return}
  supabase.functions.invoke('movers-square',{body:{mode:'pos_finish',charge_id:back.charge_id,token:back.token,order_id:back.order_id}}).then(async r=>{
   if(r.error){let m='Could not confirm the payment. Check the job in a minute; do not charge the card again.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}setMsg({kind:'error',text:m});return}
   const d=r.data as {result:string;paid_cents?:number};
   if(d.result==='pending')setMsg({kind:'warn',text:'Square took the payment offline. It will show on the job as soon as Square sends it (usually within a few minutes). Do not charge again.'});
   else setMsg({kind:'ok',text:`Payment of ${usd(Number(d.paid_cents??0))} recorded on the job. Have the customer check their receipt from Square.`})})},[]);
 return <div className="proposalpage"><div className="proposalcard"><section className="agreebox top">
  <h2 className="agreetitle">Card payment</h2>
  <p className={msg.kind==='ok'?'agreed':msg.kind==='busy'?'muted':msg.kind==='warn'?'warning':'error'} role="status">{msg.kind==='ok'?'✓ ':''}{msg.text}</p>
  {msg.kind!=='busy'&&<p><a className="primary pdflink" href="/">Back to my jobs</a></p>}
 </section></div></div>;
}
