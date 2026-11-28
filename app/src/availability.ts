// Short booking labels for the move-date calendar (owner request 2026-11-29): "2M-8A" = 2 movers, earliest arrival 8 AM.
export type Booked={id:string;move_date:string;crew_size:number;arrival_time:string|null};
const pad=(n:number)=>String(n).padStart(2,'0');
/** "08:00" -> "8A", "12:30" -> "12:30P"; no time yet -> "TBD". */
export const shortTime=(t:string|null)=>{if(!t)return 'TBD';const [h,m]=t.slice(0,5).split(':').map(Number);return `${h%12||12}${m?':'+pad(m):''}${h<12?'A':'P'}`};
/** One line per booked job on a day, earliest arrival first; jobs without a time last. */
export const dayLines=(jobs:Booked[])=>[...jobs].sort((a,b)=>(a.arrival_time??'99').localeCompare(b.arrival_time??'99')).map(j=>`${j.crew_size}M-${shortTime(j.arrival_time)}`);
