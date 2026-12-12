import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

type Which='review'|'premove'|'premove_text'|'truck_alert'|'crew_text';
const COPY:Record<Which,{title:string;label:string;on:string;off:string;body:React.ReactNode}>={
 truck_alert:{title:'Truck alert to the office',label:'Email the office about jobs without a truck',
  on:'On. The office gets an email when a booked job still has no truck less than 24 hours before arrival.',off:'Off. Jobs without a truck still show on the Jobs page and the Jobs menu badge.',
  body:<>Email the office (<b>move@themoverz.com</b>) when a booked job that needs a truck <b>still has none less than 24 hours before its arrival time</b>. Checked every 15 minutes; one email lists every such job, and each job is emailed once per move date.</>},
 crew_text:{title:'Crew job texts',label:'Automatic crew job texts',
  on:'On. Crew members who agreed get one confirmation text first, then their job text the day before, from 10 AM, plus update texts when a job changes. No job texts from 9 PM to 7 AM unless the job starts before 9 AM.',off:'Off. Crew see their jobs in the crew app only.',
  body:<>Text each crew member <b>the day before their job, from 10 AM</b>, with their <b>report time (30 minutes before the arrival window)</b>. Someone assigned less than 24 hours ahead is texted <b>right away</b>. Only the <b>first job of their day</b> is texted. If the date or arrival time changes after the text went out, they get an <b>update text</b>; if they are taken off the job or it is cancelled, they get a <b>“no longer on this job”</b> text. Only crew who tapped <b>“I agree”</b> in their crew app, with a mobile number on their staff profile, and never anyone who replied STOP.</>},
 premove_text:{title:'Day-before reminder text',label:'Automatic day-before texts',
  on:'On. Customers who agreed to texts get the reminder text the day before their move, from 10 AM.',off:'Off. You can still send it by hand from a booked job.',
  body:<>Text booked customers the day before their move (from 10 AM): their arrival window and the key checklist points, in at most <b>2 text segments</b>. Only customers who <b>agreed to texts</b> get it (ticked on the job, or on the Written Proposal page), and never anyone who replied STOP.</>},
 premove:{title:'Day-before reminder email',label:'Automatic day-before reminders',
  on:'On. Booked customers get the reminder and checklist the day before their move, from 10 AM.',off:'Off. You can still send it by hand from a booked job.',
  body:<>Send booked customers a reminder <b>the day before their move</b> (from 10 AM): their move date, arrival window and addresses, plus the <b>“Getting ready for your move”</b> checklist, with the checklist also attached as a PDF. Once per move date. A job moved to a new date gets a new reminder.</>},
 review:{title:'Thank-you & review emails',label:'Automatic thank-you emails',
  on:'On. Customers get the thank-you email about 24 hours after the crew finishes their move.',off:'Off. You can still send it by hand from a completed job.',
  body:<>Send the thank-you email automatically <b>24 hours after the crew finishes a move</b>. It goes out between 9 AM and 7 PM, once per move, and never to customers who opted out of emails. It invites the customer to message you first with any questions or concerns, then shows your Google, Facebook, Yelp and BBB review links.</>},
};

/** Settings: the automatic customer emails (day-before reminder, thank-you & review). */
export default function ReviewSettings({companyId}:{companyId:string}){
 return <><AutoEmail companyId={companyId} which="truck_alert"/><AutoEmail companyId={companyId} which="premove"/><AutoEmail companyId={companyId} which="premove_text"/><AutoEmail companyId={companyId} which="crew_text"/><AutoEmail companyId={companyId} which="review"/></>;
}

function AutoEmail({companyId,which}:{companyId:string;which:Which}){
 const col=which==='review'?'auto_review_emails':which==='premove_text'?'auto_premove_texts':which==='truck_alert'?'auto_truck_alerts':which==='crew_text'?'auto_crew_texts':'auto_premove_emails',c=COPY[which];
 const [on,setOn]=useState<boolean|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{supabase.from('company_settings').select(col).eq('company_id',companyId).single().then(r=>{if(r.error)setError(errorText(r.error,'Could not load the setting.'));else setOn(!!(r.data as Record<string,unknown>)[col])})},[companyId,col]);
 async function set(next:boolean){if(busy||next===on)return;setBusy(true);setError('');setMessage('');
  try{const r=await supabase.functions.invoke('movers-customer-email',{body:{mode:'schedule',which,company_id:companyId,enabled:next}});
   if(r.error){let m='Could not change the setting.';try{const b=await r.error.context.json();m=b.error??m}catch{/* keep generic */}throw Error(m)}
   setOn(next);setMessage(next?c.on:c.off)}
  catch(e){setError(errorText(e,'Could not change the setting.'))}finally{setBusy(false)}}
 return <section className="panel">
  <div className="sectionheading"><h2>{c.title}</h2></div>
  <p>{c.body}</p>
  <div className="field"><span className="fieldlabel">{c.label}</span><div className="miniswitch" role="group" aria-label={c.label}><button type="button" className="yes" aria-pressed={on===true} disabled={busy||on===null} onClick={()=>set(true)}>On</button><button type="button" className="no" aria-pressed={on===false} disabled={busy||on===null} onClick={()=>set(false)}>Off</button></div></div>
  <p className="error" role="alert">{error}</p><p className="success" role="status">{message}</p>
 </section>;
}
