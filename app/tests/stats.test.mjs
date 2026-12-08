import {test} from 'node:test';import assert from 'node:assert/strict';
import {rangeFor,dayRange,dayCount,percent,onTimeTone,attendanceTone,attendanceLabel} from '../src/stats.ts';

test('Date range presets: weeks Monday to Sunday, last month across the new year',()=>{
 assert.deepEqual(rangeFor('week','2026-12-09'),{from:'2026-12-07',to:'2026-12-13'});
 assert.deepEqual(rangeFor('month','2026-12-09'),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(rangeFor('last_month','2027-01-15'),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(rangeFor('last_month','2026-03-31'),{from:'2026-02-01',to:'2026-02-28'});
 assert.deepEqual(rangeFor('year','2026-12-09'),{from:'2026-01-01',to:'2026-12-31'});
});
test('Days off in plain words',()=>{
 assert.equal(dayRange('2026-12-24','2026-12-24','2026'),'Thu, Dec 24');
 assert.equal(dayRange('2026-12-24','2026-12-26','2026'),'Dec 24 – 26');
 assert.equal(dayRange('2026-12-30','2027-01-02','2026'),'Dec 30 – Jan 2, 2027');
 assert.equal(dayCount('2026-12-30','2027-01-02'),4);assert.equal(dayCount('2026-03-07','2026-03-09'),3,'daylight saving change');
});
test('Percent and colors',()=>{
 assert.equal(percent(9,10),'90%');assert.equal(percent(0,0),'—');
 assert.equal(onTimeTone({on_time_jobs:9,timed_jobs:10}),'good');assert.equal(onTimeTone({on_time_jobs:8,timed_jobs:10}),'watch');
 assert.equal(onTimeTone({on_time_jobs:1,timed_jobs:2}),'bad');assert.equal(onTimeTone({on_time_jobs:0,timed_jobs:0}),'none');
 assert.equal(attendanceTone({no_shows:1,called_off:0,left_early:0}),'bad');assert.equal(attendanceTone({no_shows:0,called_off:1,left_early:0}),'watch');
 assert.equal(attendanceTone({no_shows:0,called_off:3,left_early:0}),'bad');assert.equal(attendanceTone({no_shows:0,called_off:0,left_early:0}),'good');
 assert.equal(attendanceLabel('no_show'),'No-show');
});
