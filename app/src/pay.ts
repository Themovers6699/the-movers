// Pay structures and pay periods (owner decisions 2026-11-29). The pay math itself lives in the database
// (app_private.pay_lines) so the crew page, the office page and any export always agree.

export type PayType='hourly'|'percent';
export type TravelBasis='none'|'per_job'|'per_day';
export type PayStructure={pay_type:PayType;hourly_rate_cents:number;travel_basis:TravelBasis;travel_minutes:number;job_percent:number|null;service_charge_deduction_cents:number};
export type Period='week'|'month'|'year';

export const usd=(c:number|null|undefined)=>{const v=Number(c??0)/100;return v.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:v%1?2:0,maximumFractionDigits:2})};
export const usd2=(c:number|null|undefined)=>(Number(c??0)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
/** 195 -> "3h 15m", 60 -> "1h", 0 -> "0h". */
export const hours=(min:number)=>{const h=Math.floor(min/60),m=Math.round(min%60);return m?`${h}h ${String(m).padStart(2,'0')}m`:`${h}h`};
const travelText=(p:Pick<PayStructure,'travel_basis'|'travel_minutes'>)=>p.travel_basis==='none'?'':` + ${hours(p.travel_minutes)} travel ${p.travel_basis==='per_job'?'per job':'per day'}`;

/** "$20/h + 1h travel per job" or "70% of the job + service charge − $20 − crew pay". */
export function describePay(p:PayStructure|null|undefined){
 if(!p)return 'Not set';
 if(p.pay_type==='percent')return `${Number(p.job_percent??0)}% of the job + service charge${p.service_charge_deduction_cents?` − ${usd(p.service_charge_deduction_cents)}`:''} − crew pay`;
 return `${usd(p.hourly_rate_cents)}/h${travelText(p)}`;
}

// Dates are plain YYYY-MM-DD strings (the move date), handled at noon UTC so time zones never shift the day.
const d=(key:string)=>new Date(key+'T12:00:00Z');
const key=(x:Date)=>x.toISOString().slice(0,10);
export const addDays=(k:string,n:number)=>{const x=d(k);x.setUTCDate(x.getUTCDate()+n);return key(x)};
/** First day of the pay period containing the date. Weeks start Monday. */
export function periodStart(k:string,p:Period){
 if(p==='year')return k.slice(0,4)+'-01-01';
 if(p==='month')return k.slice(0,7)+'-01';
 const dow=(d(k).getUTCDay()+6)%7;return addDays(k,-dow); // Monday = 0
}
export function periodEnd(start:string,p:Period){
 if(p==='week')return addDays(start,6);
 const x=d(start);if(p==='month'){x.setUTCMonth(x.getUTCMonth()+1,0)}else{x.setUTCFullYear(x.getUTCFullYear(),11,31)}return key(x);
}
/** Start of the period before (-1) or after (+1). */
export function shiftPeriod(start:string,p:Period,n:number){
 if(p==='week')return addDays(start,7*n);
 const x=d(start);if(p==='month')x.setUTCMonth(x.getUTCMonth()+n,1);else x.setUTCFullYear(x.getUTCFullYear()+n,0,1);return key(x);
}
const fmt=(k:string,o:Intl.DateTimeFormatOptions)=>d(k).toLocaleDateString('en-US',{timeZone:'UTC',...o});
/** "Nov 24 – 30, 2026", "Dec 29, 2025 – Jan 4, 2026", "November 2026", "2026". */
export function periodLabel(start:string,p:Period){
 if(p==='year')return start.slice(0,4);
 if(p==='month')return fmt(start,{month:'long',year:'numeric'});
 const end=periodEnd(start,'week');
 if(start.slice(0,4)!==end.slice(0,4))return `${fmt(start,{month:'short',day:'numeric',year:'numeric'})} – ${fmt(end,{month:'short',day:'numeric',year:'numeric'})}`;
 if(start.slice(0,7)!==end.slice(0,7))return `${fmt(start,{month:'short',day:'numeric'})} – ${fmt(end,{month:'short',day:'numeric'})}, ${end.slice(0,4)}`;
 return `${fmt(start,{month:'short',day:'numeric'})} – ${fmt(end,{day:'numeric'})}, ${end.slice(0,4)}`;
}
export const shortDate=(k:string)=>fmt(k,{weekday:'short',month:'short',day:'numeric'});
/** How far back the crew's Wages page looks for each view. */
export const LOOKBACK:Record<Period,number>={week:12,month:12,year:3};

/** Totals of pay lines. */
export type Line={move_date:string;billed_minutes:number;travel_minutes:number;pay_cents:number;tip_cents:number};
export function totals<T extends Line>(rows:T[]){
 return rows.reduce((t,r)=>({jobs:t.jobs+1,minutes:t.minutes+Number(r.billed_minutes),travel:t.travel+Number(r.travel_minutes),pay:t.pay+Number(r.pay_cents),tips:t.tips+Number(r.tip_cents)}),{jobs:0,minutes:0,travel:0,pay:0,tips:0});
}
/** Lines grouped by pay period, newest first. */
export function byPeriod<T extends Line>(rows:T[],p:Period){
 const map=new Map<string,T[]>();for(const r of rows){const s=periodStart(r.move_date,p);if(!map.has(s))map.set(s,[]);map.get(s)!.push(r)}
 return [...map.entries()].sort((a,b)=>b[0].localeCompare(a[0])).map(([start,list])=>({start,label:periodLabel(start,p),rows:list,...totals(list)}));
}
