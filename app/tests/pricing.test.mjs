import {test} from 'node:test';import assert from 'node:assert/strict';import {priceEstimate,formulaExample} from '../src/pricing.ts';
const s={minimum_minutes:120,billing_increment_minutes:15,standard_deposit_cents:5000,out_of_town_deposit_percent:50};
const r={crew_size:2,weekday_rate_cents:11000,weekend_rate_cents:12000,service_base_cents:7500,service_cents_per_mile:120,round_service_up_to_cents:500};
test('Two-hour minimum and 123 dollars rounded to 125 service charge',()=>assert.deepEqual(priceEstimate(r,s,'2026-11-16',30,40,null,false),{hourly:11000,service:12500,billed:120,total:34500,addOns:0,deposit:5000}));
test('Quarter-hour billing begins immediately after minimum',()=>{assert.equal(priceEstimate(r,s,'2026-11-16',121,40,null,false).billed,135);assert.equal(priceEstimate(r,s,'2026-11-16',135,40,null,false).billed,135)});
test('Saturday and Sunday use weekend rate',()=>{for(const d of ['2026-11-14','2026-11-15'])assert.equal(priceEstimate(r,s,d,120,0,null,false).hourly,12000)});
test('Service exact five dollar boundary does not round again',()=>assert.equal(priceEstimate(r,s,'2026-11-16',120,0,null,false).service,7500));
test('Flat quote includes service and outtown deposit is half',()=>assert.deepEqual(priceEstimate(r,s,'2026-11-16',NaN,NaN,123450,true),{hourly:null,service:0,billed:0,total:123450,addOns:0,deposit:61725}));
test('Invalid mileage and hourly long-distance are rejected',()=>{assert.throws(()=>priceEstimate(r,s,'2026-11-16',120,NaN,null,false));assert.throws(()=>priceEstimate(r,s,'2026-11-16',120,-1,null,false));assert.throws(()=>priceEstimate(r,s,'2026-11-16',120,4,null,true))});
test('Manual service charge and add-ons in the live preview match the server rules',()=>{
 const rate={crew_size:2,weekday_rate_cents:11000,weekend_rate_cents:12000,service_base_cents:7500,service_cents_per_mile:120,round_service_up_to_cents:500};
 const settings={depot_address:'d',minimum_minutes:120,billing_increment_minutes:15,standard_deposit_cents:5000,out_of_town_deposit_percent:50};
 const auto=priceEstimate(rate,settings,'2026-11-18',121,40,null,false,{addOnsCents:18250});
 assert.equal(auto.service,12500);assert.equal(auto.addOns,18250);assert.equal(auto.total,Math.round(11000*135/60)+12500+18250);
 const manual=priceEstimate(rate,settings,'2026-11-18',121,NaN,null,false,{manualServiceCents:9900});
 assert.equal(manual.service,9900);assert.equal(manual.total,Math.round(11000*135/60)+9900);
 assert.throws(()=>priceEstimate(rate,settings,'2026-11-18',121,NaN,null,false),/round-trip miles, or enter the service charge manually/);
 const flat=priceEstimate(rate,settings,'2026-11-18',0,NaN,200000,true,{addOnsCents:30000});
 assert.equal(flat.total,230000);assert.equal(flat.deposit,115000);
});

test('Service charge formula example matches quote math (owner: $75 + $1.25/mile now, $95 + $1.35/mile next year)',()=>{
 assert.equal(formulaExample({base:'75',perMile:'1.25',roundTo:'5'}),'Example: 30 round-trip miles → $112.50 → $115');
 assert.equal(formulaExample({base:'95',perMile:'1.35',roundTo:'5'}),'Example: 30 round-trip miles → $135.50 → $140');
 assert.equal(formulaExample({base:'95',perMile:'1.35',roundTo:'5'},40),'Example: 40 round-trip miles → $149 → $150');
 assert.equal(formulaExample({base:'100',perMile:'1',roundTo:'5'}),'Example: 30 round-trip miles → $130','no rounding needed');
 assert.equal(formulaExample({base:'x',perMile:'1',roundTo:'5'}),'','incomplete numbers show nothing');
 const rate={crew_size:2,weekday_rate_cents:11000,weekend_rate_cents:12000,service_base_cents:9500,service_cents_per_mile:135,round_service_up_to_cents:500};
 const s={depot_address:'x',minimum_minutes:120,billing_increment_minutes:15,standard_deposit_cents:5000,out_of_town_deposit_percent:50};
 assert.equal(priceEstimate(rate,s,'2027-01-05',120,30,null,false).service,14000,'a quote uses the same $140')});
