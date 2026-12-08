import {useState} from 'react';
import type {Role} from './access';
import Staff from './Staff';
import EmployeeStats from './EmployeeStats';
import CrewPoints from './CrewPoints';

type View='people'|'stats'|'points';

/** Staff & access: the staff list, employee stats and crew points in one place (owner 2026-12-08). */
export default function StaffArea({companyId,myUserId,myRole,timezone,badges,onChanged,onBadges}:{companyId:string;myUserId:string;myRole:Role;timezone:string;
 badges:{time_off:number;bonus_due:number};onChanged:()=>void;onBadges:()=>void}){
 const [view,setView]=useState<View>(()=>badges.time_off?'stats':badges.bonus_due?'points':'people');
 const tab=(v:View,label:string,n=0,what='')=><button type="button" role="tab" aria-selected={view===v} className={view===v?'selected':''} onClick={()=>setView(v)}>
  {label}{n>0&&<span className="navbadge" aria-label={`${n} ${what}`}>{n}</span>}</button>;
 return <>
  <div className="subtabs" role="tablist" aria-label="Staff & access">
   {tab('people','Staff')}{tab('stats','Employee stats',badges.time_off,'time-off requests waiting')}{tab('points','Crew points',badges.bonus_due,'bonuses due')}
  </div>
  {view==='people'?<Staff companyId={companyId} myUserId={myUserId} myRole={myRole} timezone={timezone} onChanged={onChanged}/>
   :view==='stats'?<EmployeeStats companyId={companyId} timezone={timezone} onChanged={onBadges}/>
   :<CrewPoints companyId={companyId} timezone={timezone} onChanged={onBadges}/>}
 </>;
}
