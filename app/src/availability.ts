// Short booking labels for the move-date calendar (owner request 2026-11-29): "2M-8A" = 2 movers, earliest arrival 8 AM.
export type Booked={id:string;move_date:string;crew_size:number;arrival_time:string|null;truck_id?:string|null;truck_needed?:boolean|null};
const pad=(n:number)=>String(n).padStart(2,'0');
/** "08:00" -> "8A", "12:30" -> "12:30P"; no time yet -> "TBD". */
export const shortTime=(t:string|null)=>{if(!t)return 'TBD';const [h,m]=t.slice(0,5).split(':').map(Number);return `${h%12||12}${m?':'+pad(m):''}${h<12?'A':'P'}`};
const byTime=(a:Booked,b:Booked)=>(a.arrival_time??'99').localeCompare(b.arrival_time??'99');
/** One line per booked job on a day, earliest arrival first; jobs without a time last. */
export const dayLines=(jobs:Booked[])=>[...jobs].sort(byTime).map(j=>`${j.crew_size}M-${shortTime(j.arrival_time)}`);

// Truck colors (owner request 2026-12-07): each job shows in its truck's color; no truck yet = striped red; no truck needed = gray.
export type Truck={id:string;name:string;color:string;active?:boolean};
export type TruckLook={kind:'truck'|'unassigned'|'none';color:string;name:string};
export const UNASSIGNED='#dc2626',NO_TRUCK='#64748b';
export function truckLook(j:{truck_id?:string|null;truck_needed?:boolean|null},trucks:Truck[]):TruckLook{
 if(j.truck_needed===false)return {kind:'none',color:NO_TRUCK,name:'No truck needed'};
 const t=j.truck_id?trucks.find(x=>x.id===j.truck_id):undefined;
 return t?{kind:'truck',color:t.color,name:t.name}:{kind:'unassigned',color:UNASSIGNED,name:'No truck yet'};
}
/** Calendar items for a day: label + truck look, earliest arrival first. */
export const dayItems=(jobs:Booked[],trucks:Truck[])=>[...jobs].sort(byTime).map(j=>({id:j.id,label:`${j.crew_size}M-${shortTime(j.arrival_time)}`,...truckLook(j,trucks)}));
/** Readable text on a colored chip: white on dark colors, navy on light ones. */
export function textOn(hex:string){const n=parseInt(hex.slice(1),16),r=n>>16&255,g=n>>8&255,b=n&255;return (r*299+g*587+b*114)/1000>150?'#173043':'#ffffff'}

// Approved days off on the calendars (owner request 2026-12-08): the estimate calendar shows "LP-Off", the jobs
// calendar shows the full name, both in orange, so jobs aren't booked without enough people.
export type DayOff={user_id:string;name:string;start_date:string;end_date:string};
/** "Logan Priess" -> "LP"; one name -> first two letters ("Logan" -> "LO"); up to 3 letters for long names. */
export function initials(name:string){const w=name.trim().split(/\s+/).filter(Boolean);if(!w.length)return '?';
 if(w.length===1)return w[0].slice(0,2).toUpperCase();return w.slice(0,3).map(x=>x[0]).join('').toUpperCase()}
/** People off on a day (YYYY-MM-DD), by name. */
export const offOn=(list:DayOff[],day:string)=>list.filter(o=>o.start_date<=day&&o.end_date>=day).sort((a,b)=>a.name.localeCompare(b.name));
