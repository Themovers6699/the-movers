import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import type {DayOff} from './availability';

/** Approved time off touching from..to, with each person's name (office only; crew get nothing). */
export function useDaysOff(companyId:string,from:string,to:string,enabled=true,refresh=0){
 const [list,setList]=useState<DayOff[]>([]);
 useEffect(()=>{if(!enabled||!from||!to){setList([]);return}let live=true;(async()=>{
  const r=await supabase.from('time_off_requests').select('user_id,start_date,end_date').eq('company_id',companyId).eq('status','approved').lte('start_date',to).gte('end_date',from);
  if(r.error||!live)return;const rows=r.data??[];const ids=[...new Set(rows.map(x=>x.user_id as string))];
  const m=ids.length?await supabase.from('company_members').select('user_id,display_name').eq('company_id',companyId).in('user_id',ids):{data:[],error:null};
  if(!live)return;const names=new Map(((m.data??[]) as {user_id:string;display_name:string}[]).map(x=>[x.user_id,x.display_name]));
  setList(rows.map(x=>({user_id:x.user_id as string,name:names.get(x.user_id as string)??'Crew member',start_date:x.start_date as string,end_date:x.end_date as string})))})();
  return()=>{live=false}},[companyId,from,to,enabled,refresh]);
 return list;
}
