import {test} from 'node:test';import assert from 'node:assert/strict';import {shortTime,dayLines,dayItems,truckLook,textOn,UNASSIGNED,NO_TRUCK,initials,offOn} from '../src/availability.ts';
test('Arrival times are abbreviated A/P',()=>{assert.equal(shortTime('08:00:00'),'8A');assert.equal(shortTime('12:00'),'12P');assert.equal(shortTime('13:30'),'1:30P');assert.equal(shortTime('00:15'),'12:15A');assert.equal(shortTime(null),'TBD')});
test('Each booked job is one line: movers and earliest arrival, earliest first',()=>{assert.deepEqual(dayLines([{id:'a',move_date:'2026-12-21',crew_size:2,arrival_time:'12:00:00'},{id:'b',move_date:'2026-12-21',crew_size:3,arrival_time:'08:00:00'},{id:'c',move_date:'2026-12-21',crew_size:4,arrival_time:null}]),['3M-8A','2M-12P','4M-TBD'])});

test('Truck colors: jobs take their truck color; no truck yet = red; labor-only = gray; readable text on any color',()=>{
 const trucks=[{id:'t1',name:'Truck 1',color:'#2563eb'},{id:'t2',name:'Box truck',color:'#f1c55b'}];
 assert.deepEqual(truckLook({truck_id:'t1',truck_needed:true},trucks),{kind:'truck',color:'#2563eb',name:'Truck 1'});
 assert.deepEqual(truckLook({truck_id:null,truck_needed:true},trucks),{kind:'unassigned',color:UNASSIGNED,name:'No truck yet'});
 assert.deepEqual(truckLook({truck_id:'gone',truck_needed:true},trucks).kind,'unassigned','a deleted truck counts as no truck');
 assert.deepEqual(truckLook({truck_id:null,truck_needed:false},trucks),{kind:'none',color:NO_TRUCK,name:'No truck needed'});
 const items=dayItems([{id:'b',move_date:'2026-12-09',crew_size:3,arrival_time:null,truck_id:null,truck_needed:true},{id:'a',move_date:'2026-12-09',crew_size:2,arrival_time:'08:00:00',truck_id:'t2',truck_needed:true}],trucks);
 assert.deepEqual(items.map(i=>[i.label,i.kind,i.color]),[['2M-8A','truck','#f1c55b'],['3M-TBD','unassigned',UNASSIGNED]]);
 assert.equal(textOn('#2563eb'),'#ffffff');assert.equal(textOn('#f1c55b'),'#173043')});
test('Days off: initials for the estimate calendar, and who is off on a day',()=>{
 assert.equal(initials('Logan Priess'),'LP');assert.equal(initials(' logan  van priess '),'LVP');assert.equal(initials('Logan'),'LO');assert.equal(initials(''),'?');
 const list=[{user_id:'1',name:'Zed Moore',start_date:'2026-12-24',end_date:'2026-12-26'},{user_id:'2',name:'Logan Priess',start_date:'2026-12-25',end_date:'2026-12-25'}];
 assert.deepEqual(offOn(list,'2026-12-25').map(o=>o.name),['Logan Priess','Zed Moore']);
 assert.deepEqual(offOn(list,'2026-12-26').map(o=>o.name),['Zed Moore']);assert.deepEqual(offOn(list,'2026-12-27'),[]);
});
