// Employee stats + attendance helpers (owner request 2026-12-07). Dates are plain YYYY-MM-DD strings.
import {addDays,periodEnd,periodStart} from './pay.ts';

export type RangeKey='week'|'month'|'last_month'|'year'|'custom';
export const RANGES:[RangeKey,string][]=[['week','This week'],['month','This month'],['last_month','Last month'],['year','This year'],['custom','Custom']];

/** The from/to dates for a preset, counted from today. Weeks run Monday to Sunday like pay weeks. */
export function rangeFor(k:Exclude<RangeKey,'custom'>,today:string):{from:string;to:string}{
 if(k==='week'){const s=periodStart(today,'week');return {from:s,to:periodEnd(s,'week')}}
 if(k==='month'){const s=periodStart(today,'month');return {from:s,to:periodEnd(s,'month')}}
 if(k==='last_month'){const s=periodStart(addDays(periodStart(today,'month'),-1),'month');return {from:s,to:periodEnd(s,'month')}}
 const s=periodStart(today,'year');return {from:s,to:periodEnd(s,'year')};
}

export type AttendanceKind='no_show'|'called_off'|'left_early';
export const ATTENDANCE:[AttendanceKind,string,string][]=[
 ['no_show','No-show','Scheduled, didn’t come and didn’t call'],
 ['called_off','Called off','Scheduled, but called or texted that they can’t come'],
 ['left_early','Left early','Left before the job or day was finished'],
];
export const attendanceLabel=(k:string)=>ATTENDANCE.find(a=>a[0]===k)?.[1]??k;

export type TimeOffStatus='pending'|'approved'|'declined'|'cancelled';
export const TIME_OFF_LABEL:Record<TimeOffStatus,string>={pending:'Waiting for the office',approved:'Approved',declined:'Declined',cancelled:'Cancelled'};
export const TIME_OFF_BADGE:Record<TimeOffStatus,string>={pending:'badge-pending',approved:'badge-on',declined:'badge-off',cancelled:'badge-done'};

/** "Dec 24" or "Dec 24 – 26" (with the year when it isn't the current one). */
export function dayRange(from:string,to:string,thisYear=String(new Date().getFullYear())){
 const f=(k:string,o:Intl.DateTimeFormatOptions)=>new Date(k+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',...o});
 const yr=to.slice(0,4)!==thisYear?`, ${to.slice(0,4)}`:'';
 if(from===to)return f(from,{weekday:'short',month:'short',day:'numeric'})+yr;
 if(from.slice(0,7)===to.slice(0,7))return `${f(from,{month:'short',day:'numeric'})} – ${f(to,{day:'numeric'})}${yr}`;
 return `${f(from,{month:'short',day:'numeric'})} – ${f(to,{month:'short',day:'numeric'})}${yr}`;
}
/** Number of calendar days from..to, both included. */
export const dayCount=(from:string,to:string)=>Math.round((Date.parse(to+'T12:00:00Z')-Date.parse(from+'T12:00:00Z'))/864e5)+1;

/** Whole-number percentage, or a dash when there is nothing to count. */
export const percent=(part:number,whole:number)=>whole>0?`${Math.round(part/whole*100)}%`:'—';

export type StatRow={user_id:string;display_name:string;role:string;active:boolean;jobs_worked:number;leader_jobs:number;timed_jobs:number;on_time_jobs:number;
 complaint_jobs:number;damage_jobs:number;no_shows:number;called_off:number;left_early:number;days_off:number;pending_requests:number};

/** Green / amber / red for the on-time rate: 90%+ good, 75%+ watch, below that needs attention. */
export function onTimeTone(r:Pick<StatRow,'on_time_jobs'|'timed_jobs'>):'good'|'watch'|'bad'|'none'{
 if(!r.timed_jobs)return 'none';const p=r.on_time_jobs/r.timed_jobs;return p>=0.9?'good':p>=0.75?'watch':'bad';
}
/** Red: any no-show, or 3+ call-offs in the range. Amber: any call-off or leaving early. */
export function attendanceTone(r:Pick<StatRow,'no_shows'|'called_off'|'left_early'>):'good'|'watch'|'bad'{
 if(r.no_shows>0||r.called_off>=3)return 'bad';if(r.called_off>0||r.left_early>0)return 'watch';return 'good';
}

// ---- Crew points (owner request 2026-12-08) ----
export const BONUS_AT=500,BONUS_DOLLARS=25;
export type PointKind='show_up'|'no_show'|'called_off'|'uniform'|'review'|'no_damage_month'|'adjust'|'bonus_paid';
/** What each kind is worth and who records it (auto = worked out from jobs and attendance). */
export const POINT_RULES:{kind:PointKind;label:string;points:number|null;auto:boolean;hint:string}[]=[
 {kind:'show_up',label:'Showed up to work',points:5,auto:true,hint:'Each day worked on a completed job'},
 {kind:'uniform',label:'Wore the uniform',points:3,auto:false,hint:'Per day; crew can take a Uniform photo on the job'},
 {kind:'review',label:'Positive review',points:25,auto:false,hint:'Per job, for each crew member on it'},
 {kind:'no_damage_month',label:'No damage all month',points:250,auto:false,hint:'Once per month'},
 {kind:'no_show',label:'No call, no show',points:-50,auto:true,hint:'From attendance'},
 {kind:'called_off',label:'Called off without approval',points:-25,auto:true,hint:'From attendance; approved days off cost nothing'},
];
export const pointLabel=(k:string)=>k==='adjust'?'Adjustment':k==='bonus_paid'?`$${BONUS_DOLLARS} bonus paid`:POINT_RULES.find(r=>r.kind===k)?.label??k;
/** "+5", "-50". */
export const signed=(n:number)=>(n>0?'+':n<0?'−':'')+Math.abs(n);
/** How far along to the next bonus, 0-100 (negative balances show 0, 500+ shows 100). */
export const bonusProgress=(balance:number)=>Math.max(0,Math.min(100,Math.round(balance/BONUS_AT*100)));
/** Bonuses waiting to be handed over (more than one if the office hasn't paid out for a while). */
export const bonusesDue=(balance:number)=>balance>=BONUS_AT?Math.floor(balance/BONUS_AT):0;
export type PointsRow={user_id:string;display_name:string;role:string;active:boolean;balance:number;earned_this_month:number;bonuses_paid:number;last_bonus:string|null};
/** auto_key: an automatic line (can be corrected once; fixed = already corrected). is_fix: an office correction. */
export type PointsEntry={day:string;kind:PointKind;points:number;label:string|null;note:string;entry_id:string|null;auto_key?:string|null;fixed?:boolean;is_fix?:boolean};
