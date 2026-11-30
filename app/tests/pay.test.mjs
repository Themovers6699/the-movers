import {test} from 'node:test';import assert from 'node:assert/strict';
import {describePay,hours,periodStart,periodEnd,shiftPeriod,periodLabel,byPeriod,totals,usd} from '../src/pay.ts';

test('Pay structure in plain words',()=>{
 assert.equal(describePay({pay_type:'hourly',hourly_rate_cents:2000,travel_basis:'per_job',travel_minutes:60,job_percent:null,service_charge_deduction_cents:0}),'$20/h + 1h travel per job');
 assert.equal(describePay({pay_type:'hourly',hourly_rate_cents:1850,travel_basis:'per_day',travel_minutes:90,job_percent:null,service_charge_deduction_cents:0}),'$18.50/h + 1h 30m travel per day');
 assert.equal(describePay({pay_type:'hourly',hourly_rate_cents:2000,travel_basis:'none',travel_minutes:60,job_percent:null,service_charge_deduction_cents:0}),'$20/h');
 assert.equal(describePay({pay_type:'percent',hourly_rate_cents:0,travel_basis:'none',travel_minutes:60,job_percent:70,service_charge_deduction_cents:2000}),'70% of the job + service charge − $20 − crew pay');
 assert.equal(describePay(null),'Not set')});
test('Hours and money',()=>{assert.equal(hours(195),'3h 15m');assert.equal(hours(60),'1h');assert.equal(hours(0),'0h');assert.equal(usd(29300),'$293');assert.equal(usd(8550),'$85.50')});
test('Weeks run Monday to Sunday; months and years',()=>{
 assert.equal(periodStart('2026-11-29','week'),'2026-11-23','Sunday belongs to the week that started Monday');
 assert.equal(periodStart('2026-11-30','week'),'2026-11-30','Monday starts a new week');
 assert.equal(periodEnd('2026-11-23','week'),'2026-11-29');
 assert.equal(periodStart('2026-11-29','month'),'2026-11-01');assert.equal(periodEnd('2026-02-01','month'),'2026-02-28');assert.equal(periodEnd('2028-02-01','month'),'2028-02-29');
 assert.equal(periodStart('2026-11-29','year'),'2026-01-01');assert.equal(periodEnd('2026-01-01','year'),'2026-12-31');
 assert.equal(shiftPeriod('2026-11-23','week',-1),'2026-11-16');assert.equal(shiftPeriod('2026-01-01','month',-1),'2025-12-01');assert.equal(shiftPeriod('2026-01-01','year',1),'2027-01-01')});
test('Period labels',()=>{
 assert.equal(periodLabel('2026-11-23','week'),'Nov 23 – 29, 2026');assert.equal(periodLabel('2026-11-30','week'),'Nov 30 – Dec 6, 2026');
 assert.equal(periodLabel('2025-12-29','week'),'Dec 29, 2025 – Jan 4, 2026');assert.equal(periodLabel('2026-11-01','month'),'November 2026');assert.equal(periodLabel('2026-01-01','year'),'2026')});
test('Grouping by period, newest first, with totals',()=>{
 const rows=[{move_date:'2026-11-24',billed_minutes:120,travel_minutes:60,pay_cents:6000,tip_cents:1000},{move_date:'2026-11-29',billed_minutes:195,travel_minutes:60,pay_cents:8500,tip_cents:0},{move_date:'2026-12-01',billed_minutes:120,travel_minutes:0,pay_cents:4000,tip_cents:500}];
 const g=byPeriod(rows,'week');assert.deepEqual(g.map(x=>[x.start,x.jobs,x.minutes,x.travel,x.pay,x.tips]),[['2026-11-30',1,120,0,4000,500],['2026-11-23',2,315,120,14500,1000]]);
 assert.deepEqual(byPeriod(rows,'month').map(x=>x.label),['December 2026','November 2026']);assert.equal(totals(rows).pay,18500)});
