import {UNASSIGNED,NO_TRUCK,textOn,type Truck,type TruckLook} from './availability';

/** Colors for a job chip: its truck's color; no truck yet = red stripes; no truck needed = gray (owner request 2026-12-07). */
export function chipStyle(l:Pick<TruckLook,'kind'|'color'>):React.CSSProperties{
 if(l.kind==='unassigned')return {background:`repeating-linear-gradient(135deg,${UNASSIGNED} 0 6px,#ef4444 6px 12px)`,color:'#fff'};
 return {background:l.color,color:textOn(l.color)};
}

/** Color key under a calendar: each active truck, then "No truck yet" and "No truck needed". */
export default function TruckLegend({trucks}:{trucks:Truck[]}){
 return <div className="trucklegend" aria-label="Truck colors">
  {trucks.filter(t=>t.active!==false).map(t=><span key={t.id}><i style={{background:t.color}}/>{t.name}</span>)}
  <span><i style={chipStyle({kind:'unassigned',color:UNASSIGNED})}/>No truck yet</span>
  <span><i style={{background:NO_TRUCK}}/>No truck needed</span>
 </div>;
}
