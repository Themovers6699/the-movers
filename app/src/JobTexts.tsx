import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

type Status={agreed_at:string|null;has_phone:boolean;phone_end:string|null;stopped:boolean};

/** Crew job texts (owner request 2026-12-09): the crew member agrees once, in their own app; saved with the time.
 *  Before agreeing: a card with the "I agree" button. After: one quiet line with a way to turn the texts off. */
export default function JobTexts({companyId}:{companyId:string}){
 const [s,setS]=useState<Status|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{let live=true;Promise.resolve(supabase.rpc('my_job_texts',{target_company:companyId})).then(r=>{if(live&&!r.error)setS(r.data as Status)}).catch(()=>{});return()=>{live=false}},[companyId]);
 async function set(agree:boolean){if(busy)return;if(!agree&&!window.confirm('Stop getting job texts? You can turn them back on here any time.'))return;
  setBusy(true);setError('');
  try{const r=await supabase.rpc('set_my_job_texts',{target_company:companyId,agree});if(r.error)throw r.error;setS(r.data as Status)}
  catch(e){setError(errorText(e,'Could not save. Check your signal and try again.'))}finally{setBusy(false)}}
 if(!s)return null;
 if(s.agreed_at)return <div className="jobtexts on" role="status">
  <span aria-hidden="true">💬</span>
  <span>{s.stopped?<>You replied STOP, so job texts are paused. Text <b>START</b> to our business number to get them again.</>
   :s.has_phone?<>Job texts are on, to your number ending in <b>{s.phone_end}</b>.</>
   :<>Job texts are on, but the office has no mobile number for you yet. Ask them to add it.</>}</span>
  <button type="button" className="linkbtn" disabled={busy} onClick={()=>set(false)}>Turn off</button>
  {error&&<p role="alert" className="error">{error}</p>}
 </div>;
 return <div className="jobtexts">
  <h3>💬 Get your jobs by text</h3>
  <p>We text you <b>the day before each job</b> with your <b>report time</b>, and again if a job changes or you are taken off it.</p>
  <p className="muted small">By tapping “I agree”, you agree to receive automated text messages from The Movers about your job assignments{s.has_phone?<> at your number ending in {s.phone_end}</>:' at the mobile number on your staff profile'}. Agreeing is optional. Message frequency varies; message and data rates may apply. Reply STOP to opt out, HELP for help.</p>
  {!s.has_phone&&<p className="warning">The office doesn’t have your mobile number yet. Ask them to add it so the texts can reach you.</p>}
  {error&&<p role="alert" className="error">{error}</p>}
  <button type="button" className="primary" disabled={busy} onClick={()=>set(true)}>{busy?'Saving…':'I agree'}</button>
 </div>;
}
