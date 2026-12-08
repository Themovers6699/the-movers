import {useState} from 'react';
import {RANGES,rangeFor,type RangeKey} from './stats';

export const todayIn=(tz:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());

/** Date range state: a preset (This week / This month / Last month / This year) or custom from/to dates. */
export function useStatsRange(timezone:string){
 const today=todayIn(timezone);
 const [key,setKey]=useState<RangeKey>('month'),[custom,setCustom]=useState(()=>rangeFor('month',today));
 const range=key==='custom'?custom:rangeFor(key,today);
 return {today,key,setKey,range,custom,setCustom};
}

/** Pill buttons for the presets; Custom shows two date boxes. */
export default function StatsRange({state}:{state:ReturnType<typeof useStatsRange>}){
 const {key,setKey,custom,setCustom,range}=state;
 return <div className="statsrange">
  <div className="miniswitch" role="group" aria-label="Dates">{RANGES.map(([k,l])=><button type="button" key={k} className="yes" aria-pressed={key===k}
   onClick={()=>{if(k==='custom')setCustom(range);setKey(k)}}>{l}</button>)}</div>
  {key==='custom'&&<div className="pair even customrange">
   <label>From<input type="date" value={custom.from} max={custom.to} onChange={e=>e.target.value&&setCustom(c=>({...c,from:e.target.value}))}/></label>
   <label>To<input type="date" value={custom.to} min={custom.from} onChange={e=>e.target.value&&setCustom(c=>({...c,to:e.target.value}))}/></label></div>}
 </div>;
}
