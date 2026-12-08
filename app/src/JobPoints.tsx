import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {errorText} from './access';

type Person={user_id:string;display_name:string};

/** Office, on a job's page (move day or later): uniform points (+3 each, once a day) and positive-review points
 *  (+25 each, once per job). Shows who took a Uniform photo on this job as proof. */
export default function JobPoints({companyId,jobId,crew,today,moveDate}:{companyId:string;jobId:string;crew:Person[];today:string;moveDate:string}){
 const [uniform,setUniform]=useState<string[]>([]),[reviewed,setReviewed]=useState<string[]>([]),[photos,setPhotos]=useState<string[]>([]),[pick,setPick]=useState<string[]>([]);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[rev,setRev]=useState(0),[note,setNote]=useState('');
 const ids=crew.map(p=>p.user_id),key=ids.join(',');
 useEffect(()=>{let live=true;if(!ids.length||!moveDate)return;
  Promise.all([supabase.from('point_awards').select('user_id,kind,job_id').eq('company_id',companyId).in('user_id',ids).or(`and(kind.eq.uniform,day.eq.${moveDate}),and(kind.eq.review,job_id.eq.${jobId})`),
   supabase.from('job_photos').select('uploaded_by').eq('company_id',companyId).eq('job_id',jobId).eq('category','uniform')])
   .then(([a,p])=>{if(!live)return;if(a.error){setError(errorText(a.error,'Could not load points.'));return}
    const rows=a.data??[];setUniform(rows.filter(r=>r.kind==='uniform').map(r=>r.user_id));setReviewed(rows.filter(r=>r.kind==='review').map(r=>r.user_id));
    const withPhoto=[...new Set((p.data??[]).map(r=>r.uploaded_by as string))];setPhotos(withPhoto);
    // Start with everyone who sent a uniform photo and hasn't had the points yet.
    setPick(withPhoto.filter(id=>ids.includes(id)&&!rows.some(r=>r.kind==='uniform'&&r.user_id===id)))});
  return()=>{live=false}
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[companyId,jobId,moveDate,key,rev]);
 if(moveDate>today)return null;
 async function award(kind:'uniform'|'review',who:string[]){if(!who.length||busy)return;setBusy(true);setError('');setMsg('');
  try{const r=await supabase.rpc('award_points',{target_company:companyId,target_users:who,kind,day:null,target_job:jobId,note:kind==='review'?note:'',amount:null});if(r.error)throw r.error;
   const n=r.data as number;setMsg(kind==='uniform'?`Uniform points (+3) added for ${n} ${n===1?'person':'people'}.`:`Review points (+25) added for ${n} ${n===1?'person':'people'}.`);
   setPick([]);setNote('');setRev(x=>x+1);window.dispatchEvent(new Event('movers:badges'))}
  catch(x){setError(errorText(x,'Could not add points.'))}finally{setBusy(false)}}
 const notReviewed=ids.filter(id=>!reviewed.includes(id));
 return <section className="panel jobpanel">
  <h2>Crew points</h2>
  {error&&<p role="alert" className="error">{error}</p>}
  {msg&&<p className="success" role="status">{msg}</p>}
  {!crew.length?<p className="muted">No crew on this job.</p>:<>
   <h3>Uniform <small className="muted">+3 each</small></h3>
   <div className="checkgrid">{crew.map(p=>{const done=uniform.includes(p.user_id);return <label key={p.user_id} className="inlinecheck">
    <input type="checkbox" disabled={done||busy} checked={done||pick.includes(p.user_id)} onChange={e=>setPick(x=>e.target.checked?[...x,p.user_id]:x.filter(y=>y!==p.user_id))}/>
    {p.display_name}{done?<small className="muted"> · added</small>:photos.includes(p.user_id)?<small className="photoproof"> · uniform photo sent</small>:null}</label>})}</div>
   <p><button type="button" className="secondary" disabled={busy||!pick.length} onClick={()=>award('uniform',pick)}>Add uniform points{pick.length?` (${pick.length})`:''}</button></p>
   <p className="muted">Crew can prove it with a <b>Uniform</b> photo under Photos on this job.</p>
   <h3>Positive review <small className="muted">+25 each</small></h3>
   {notReviewed.length?<div className="timeoffactions"><input aria-label="Review note (optional)" maxLength={300} placeholder="Where (optional), e.g. Google" value={note} onChange={e=>setNote(e.target.value)}/>
    <button type="button" className="approvebtn" disabled={busy} onClick={()=>award('review',notReviewed)}>+25 to the crew ({notReviewed.length})</button></div>
    :<p className="muted">Review points already added for everyone on this job.</p>}
  </>}
 </section>;
}
