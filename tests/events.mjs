import assert from 'node:assert/strict';
import { getRound, changeRound } from '../lib/events.mjs';

const day = 86400000;
const start = Date.parse('2028-01-31T00:05:00+05:30');
const feb = Date.parse('2028-02-29T00:05:00+05:30');
const march = Date.parse('2028-03-31T00:05:00+05:30');
const series = { start, until:null, revision:0 };
assert.equal(getRound('monthly', series, start - 1).state, 'scheduled');
assert.equal(getRound('monthly', series, start).end, feb);
assert.equal(getRound('monthly', series, feb - 1).from, start);
assert.equal(getRound('monthly', series, feb).end, march);
assert.equal(getRound('monthly', series, march).previous.from, feb);
assert.equal(getRound('monthly', series, Date.parse('2029-02-28T00:05:00+05:30')).end, Date.parse('2029-03-31T00:05:00+05:30'));
for (const kind of ['weekly','monthly']) {
  let at = start;
  for (let i=0; i<500; i++) {
    const r=getRound(kind,series,at);
    assert.equal(r.from,at);
    assert.ok(r.end > at);
    if (kind==='weekly') assert.equal(r.end-at,day*7);
    assert.equal(getRound(kind,series,r.end-1).from,at);
    assert.deepEqual(getRound(kind,series,r.end).previous,{from:at,end:r.end});
    at=r.end;
  }
}
const stop = {action:'stopRenewal',revision:0,from:start,state:'live'};
const stopped = changeRound('weekly',series,stop,start+1);
assert.equal(getRound('weekly',stopped,start+7*day).state,'ended');
assert.equal(getRound('weekly',stopped,start+20*day).from,start);
assert.throws(()=>changeRound('weekly',series,stop,start+7*day),e=>e.status===409);
assert.throws(()=>changeRound('weekly',stopped,stop,start+1),e=>e.status===409);
const schedule={action:'schedule',revision:1,from:start,state:'ended',start:start+10*day};
const next=changeRound('weekly',stopped,schedule,start+9*day);
assert.deepEqual(next.previous,{from:start,end:start+7*day});
assert.throws(()=>changeRound('weekly',stopped,{...schedule,start:0},start+9*day),e=>e.status===400);
console.log('Passed 1,000 consecutive round boundaries, IST month ends, renewal and stale controls.');
