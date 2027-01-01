// Public configured Directory Port and request budgets. No live provider.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {createReporterSearchQuota,createReporterSearchQueue,ReporterSearchBusy} from '../app/server/src/manual-reporter-search-budget.mjs';
import {createSelectionBudget} from '../app/server/src/workbench-reporter-candidates.mjs';
const principal=randomUUID(),otherPrincipal=randomUUID();

test('V2 selection shares a bounded slot with admission, including a late provider response',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const limiter=createSelectionBudget();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  let waiting:AbortSignal|undefined;
  const first=limiter.prepareSelected(principal,async signal=>{waiting=signal;await gate;return 'late';});
  await Promise.resolve();
  const denied=assert.rejects(first,{status:503});
  t.mock.timers.tick(8001);await denied;
  assert.ok(waiting?.aborted);
  await assert.rejects(limiter.prepareSelected(otherPrincipal,async()=>true),{status:503});
  release();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(await limiter.prepareSelected(otherPrincipal,async()=>true),true);
});

test('V2 revalidation and admission share per-operator request limits without sharing authorization',async()=>{
  const service=createSelectionBudget();
  for(let i=0;i<10;i++)assert.equal(await service.prepareSelected(principal,async()=>i),i);
  await assert.rejects(service.prepareSelected(principal,async()=>0),{status:503});
  for(let i=0;i<127;i++)await service.prepareSelected(randomUUID(),async()=>true);
  await assert.rejects(service.prepareSelected(randomUUID(),async()=>true),{status:503});
});

class SearchConnection extends EventEmitter {
  destroyed=false;
  disconnect(){this.destroyed=true;this.emit('close');}
}
const busy=(error:unknown)=>error instanceof ReporterSearchBusy&&error.code==='P2_016_SEARCH_RATE_LIMITED'
  &&error.status===429&&Number.isInteger(error.retrySeconds)&&error.retrySeconds>0;

test('MRD-09 finite FIFO drops disconnected and expired requests without reassigning any active SQL work',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let now=0;
  const enter=createReporterSearchQueue(()=>now);
  const active=Array.from({length:3},()=>new SearchConnection());
  const leases=await Promise.all(active.map(enter));
  const waiting=Array.from({length:13},()=>new SearchConnection());
  const queued=waiting.map(enter);
  await assert.rejects(enter(new SearchConnection()),busy);
  active[0]?.disconnect();
  await assert.rejects(enter(new SearchConnection()),busy,'disconnecting an active request does not settle SQL');
  waiting[0]?.disconnect();
  assert.equal(await queued[0],null);
  const replacement=new SearchConnection(),retry=enter(replacement);
  leases[0]?.();
  const oldest=await queued[1];assert.ok(oldest,'FIFO next request starts');
  const expired=[...queued.slice(2),retry].map(p=>assert.rejects(p,busy));
  now=2_000;
  leases[1]?.(); // elapsed deadline even if the timer callback has not run yet
  t.mock.timers.tick(2_000);
  await Promise.all(expired);
  for(const client of [...waiting,...active,replacement])assert.equal(client.listenerCount('close'),0);
  oldest();leases[2]?.();
  const next=await Promise.all(active.map(()=>enter(new SearchConnection())));
  for(const release of next){assert.ok(release);release();}
});

test('MRD-09 queue timeout does not need a slot release and global starts refill without a boundary burst',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let now=0;
  const enter=createReporterSearchQueue(()=>now);
  const active=await Promise.all([1,2,3].map(()=>enter(new SearchConnection())));
  const pending=new SearchConnection(),expired=assert.rejects(enter(pending),busy);
  t.mock.timers.tick(2_000);
  await expired;assert.equal(pending.listenerCount('close'),0);
  for(const release of active)release?.();
  for(let i=4;i<128;i++)(await enter(new SearchConnection()))?.();
  await assert.rejects(enter(new SearchConnection()),busy);
  now=31;await assert.rejects(enter(new SearchConnection()),busy);
  now=32;(await enter(new SearchConnection()))?.();
  await assert.rejects(enter(new SearchConnection()),busy);
});

test('MRD-09 employee, single-character and continuation quotas survive spelling and session changes',()=>{
  let now=0;
  const spend=createReporterSearchQuota(()=>now);
  for(let i=0;i<8;i++)spend(principal,i%2?['陈','内科']:['陈'],false);
  assert.throws(()=>spend(principal,["陈'"],false),busy);
  assert.throws(()=>spend(principal,['chen'],true),busy);
  spend(otherPrincipal,['陈'],false);
  spend(principal,['chen'],false);
  now=2_999;assert.throws(()=>spend(principal,['陈'],false),busy);
  now=3_000;spend(principal,['陈'],false);
  for(let i=0;i<24;i++)spend(otherPrincipal,i%2?['z','m']:['zm'],false);
  assert.throws(()=>spend(otherPrincipal,['zhang'],false),busy);
  assert.throws(()=>spend(otherPrincipal,['zhang','ming'],false),busy);
  assert.throws(()=>spend(otherPrincipal,['zm'],true),busy);
  now+=250;spend(otherPrincipal,['zhang'],false);
  for(let i=2;i<256;i++)spend(randomUUID(),['li'],false);
  assert.throws(()=>spend(randomUUID(),['li'],false),busy);
  now+=60_000;spend(randomUUID(),['li'],false);
});
