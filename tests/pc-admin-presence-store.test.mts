import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';
import {ModuleKind,ScriptTarget,transpileModule} from 'typescript';
import type {WorkbenchActivityBatchView,WorkbenchActivityPerson,WorkbenchActivityTarget} from '../contracts/workbench_activity_contracts.js';

const root=process.env.TS_MIGRATION_TEST_SOURCE_ROOT??process.cwd();
const code=transpileModule(readFileSync(resolve(root,'app/pc-admin/src/features/activity/presence-store.ts'),'utf8'),{
  compilerOptions:{module:ModuleKind.CommonJS,target:ScriptTarget.ES2022},
}).outputText;
const target:WorkbenchActivityTarget={kind:'ticket',id:'00000000-0000-4000-8000-000000000001'};
const other:WorkbenchActivityTarget={kind:'ticket',id:'00000000-0000-4000-8000-000000000002'};
const emptyBatch:WorkbenchActivityBatchView={schema_version:1,items:[]};
const owner={principal_id:'operator',authorization_revision:'1',activity_enabled:true};
type People=readonly WorkbenchActivityPerson[];
type Subscribe=(listener:()=>void)=>()=>void;

function hold<T>(){
  let release:((value:T)=>void)|undefined;
  const promise=new Promise<T>(resolve=>{release=resolve;});
  assert.ok(release);
  return {promise,release};
}

async function setup(t:TestContext,leaseMs=15_000,column?:string){
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:100_000});
  const peer:WorkbenchActivityPerson={display_name:'Peer',mode:'VIEWING',field:null,expires_epoch_ms:String(Date.now()+leaseMs)};
  const populated:WorkbenchActivityBatchView={schema_version:1,items:[{...target,people:[peer]}]};
  const batch=t.mock.fn(async(_owner:typeof owner,targets:readonly WorkbenchActivityTarget[]):Promise<WorkbenchActivityBatchView>=>
    targets.some(item=>item.id===target.id)?populated:emptyBatch);
  const timeout=t.mock.fn(setTimeout);
  let hooks:{effect?:()=>()=>void;subscribe?:Subscribe;read?:()=>People}={};
  // Capture the first render before running the passive registration, as React does.
  const dependencies=new Map<string,unknown>([
    ['react',{
      useEffect:(setup:()=>()=>void)=>{hooks.effect=setup;},
      useCallback:(fn:unknown)=>fn,
      useSyncExternalStore:(subscribe:Subscribe,read:()=>People)=>{hooks.subscribe=subscribe;hooks.read=read;return read();},
    }],
    ['../../desktop/host',{isWorkbenchVisible:()=>true}],
    ['./client',{readActivityBatch:batch}],
  ]);
  const store:Partial<{
    usePresence:(target:WorkbenchActivityTarget,active:boolean,column?:string)=>People;
    presenceTransport:(principal:typeof owner,live:boolean)=>void;
    presenceHint:()=>void;
    presenceDiagnostics:{size:()=>number;rendered:()=>number;expiryRunning:()=>boolean};
    PRESENCE_RENDER_DELAY_MS:number;
    PRESENCE_MIN_READ_GAP_MS:number;
    PRESENCE_EXPIRY_CHECK_MS:number;
  }>={};
  runInNewContext(code,{
    exports:store,require:(name:string)=>{assert.ok(dependencies.has(name),name);return dependencies.get(name);},
    document:{hidden:false},navigator:{onLine:true},Date,AbortController,queueMicrotask,
    setTimeout:timeout,clearTimeout,setInterval,clearInterval,
  });
  const {usePresence,presenceTransport,presenceHint,presenceDiagnostics,PRESENCE_RENDER_DELAY_MS:renderDelay,
    PRESENCE_MIN_READ_GAP_MS:readGap,PRESENCE_EXPIRY_CHECK_MS:expiryCheck}=store;
  assert.ok(usePresence&&presenceTransport&&presenceHint&&presenceDiagnostics&&renderDelay&&readGap&&expiryCheck);
  const mount=(item=target,position=column)=>{
    hooks={};
    const snapshot=usePresence(item,true,position);
    const {effect,subscribe,read}=hooks;
    assert.ok(effect&&subscribe&&read);
    return {snapshot,unmount:effect(),subscribe,read};
  };
  presenceTransport(owner,true);
  const first=mount();
  assert.equal(first.snapshot.length,0);
  t.mock.timers.tick(renderDelay);
  await nextTurn();
  const cached=first.read();
  assert.deepEqual(Array.from(cached),[peer]);
  assert.equal(batch.mock.callCount(),1);
  const notifications:People[]=[];
  t.after(first.subscribe(()=>notifications.push(first.read())));
  return {first,mount,cached,notifications,batch,timeout,readGap,presenceTransport,presenceHint,presenceDiagnostics,expiryCheck};
}

test('a same-tick card move keeps cached people and schedules only the normal registration read',async t=>{
  const {first,mount,cached,notifications,batch,timeout,readGap}=await setup(t);
  const previousTimers=timeout.mock.callCount();
  first.unmount();
  const destination=mount();
  assert.equal(destination.snapshot,cached);
  await Promise.resolve();
  assert.equal(destination.read(),cached);
  assert.deepEqual(notifications,[]);
  assert.equal(timeout.mock.callCount(),previousTimers+1);
  t.mock.timers.tick(readGap-1);
  assert.equal(batch.mock.callCount(),1);
  t.mock.timers.tick(1);
  await nextTurn();
  assert.equal(batch.mock.callCount(),2);
  assert.deepEqual(notifications,[]);
  destination.unmount();
});

test('a real unmount clears the cached key on the next microtask and publishes EMPTY once',async t=>{
  const {first,cached,notifications,batch,timeout,readGap,presenceDiagnostics}=await setup(t);
  const previousTimers=timeout.mock.callCount();
  first.unmount();
  assert.equal(first.read(),cached);
  assert.equal(presenceDiagnostics.rendered(),1);
  assert.deepEqual(notifications,[]);

  await Promise.resolve();
  const empty=first.read();
  assert.equal(empty,first.snapshot);
  assert.equal(empty.length,0);
  assert.equal(notifications.length,1);
  assert.equal(notifications[0],empty);
  assert.equal(presenceDiagnostics.size(),0);
  assert.equal(presenceDiagnostics.rendered(),0);
  assert.equal(presenceDiagnostics.expiryRunning(),false);
  assert.equal(timeout.mock.callCount(),previousTimers);
  t.mock.timers.tick(readGap);
  assert.equal(batch.mock.callCount(),1);
  assert.equal(notifications.length,1);
});

test('an identity change clears immediately during a pending unmount and the new registration survives',async t=>{
  const {first,mount,cached,notifications,batch,readGap,presenceTransport,presenceDiagnostics}=await setup(t);
  first.unmount();
  assert.equal(first.read(),cached);
  presenceTransport({...owner,authorization_revision:'2'},true);
  assert.equal(first.read(),first.snapshot);
  assert.equal(presenceDiagnostics.rendered(),0);
  const destination=mount();
  assert.equal(destination.snapshot.length,0);
  assert.equal(notifications.length,1);
  assert.equal(notifications[0],destination.snapshot);
  await Promise.resolve();
  t.mock.timers.tick(readGap);
  await nextTurn();
  assert.equal(batch.mock.callCount(),2);
  assert.equal(destination.read()[0]?.display_name,'Peer');
  assert.equal(notifications.length,2);
  destination.unmount();
});

function assertClearedWhileRendered(store:Awaited<ReturnType<typeof setup>>,card:typeof store.first){
  const empty=store.first.snapshot;
  assert.equal(store.presenceDiagnostics.rendered(),1);
  assert.equal(store.presenceDiagnostics.size(),0);
  assert.equal(card.read(),empty);
  assert.equal(store.notifications.length,1);
  assert.equal(store.notifications[0],empty);
}

test('a batch omitting a still-rendered target revokes its unexpired presence after a column move',async t=>{
  const store=await setup(t);
  // A successful batch omits unreadable targets and targets without people (ADR-0057).
  store.batch.mock.mockImplementation(async()=>({schema_version:1,items:[]}));
  store.first.unmount();
  const destination=store.mount();
  await Promise.resolve();
  assert.equal(destination.read(),store.cached);
  assert.deepEqual(store.notifications,[]);

  t.mock.timers.tick(store.readGap);
  assert.equal(store.batch.mock.callCount(),2);
  assert.ok(Number(store.cached[0]?.expires_epoch_ms)>Date.now());
  await nextTurn();
  assertClearedWhileRendered(store,destination);
});

test('an authorization revision bump clears the moved card synchronously and fences out the old batch',async t=>{
  const store=await setup(t);
  store.presenceHint();
  t.mock.timers.tick(store.readGap);
  assert.equal(store.batch.mock.callCount(),2); // Old revision's populated response is in flight.
  store.first.unmount();
  const destination=store.mount();
  assert.equal(destination.snapshot,store.cached);
  assert.deepEqual(store.notifications,[]);

  store.batch.mock.mockImplementation(async()=>({schema_version:1,items:[]}));
  store.presenceTransport({...owner,authorization_revision:'2'},true);
  assertClearedWhileRendered(store,destination);
  await nextTurn(); // The old revision’s response has settled.
  assertClearedWhileRendered(store,destination);
  t.mock.timers.tick(store.readGap);
  await nextTurn();
  assert.equal(store.batch.mock.callCount(),3);
  assertClearedWhileRendered(store,destination);
});

for(const moved of [false,true]){
  test('the expiry check clears an expired lease '+(moved?'after a same-tick column move':'on a continuously rendered card'),async t=>{
    const store=await setup(t,3_000);
    let card=store.first;
    if(moved){
      card.unmount();
      card=store.mount();
    }
    // Settle the normal post-move read while the peer still has the same valid lease.
    t.mock.timers.tick(store.readGap);
    await nextTurn();
    const expiresAt=Number(store.cached[0]?.expires_epoch_ms);
    assert.ok(Date.now()<expiresAt);
    assert.equal(card.read(),store.cached);
    assert.deepEqual(store.notifications,[]);
    const expectedReads=moved?2:1;
    assert.equal(store.batch.mock.callCount(),expectedReads);
    assert.equal(store.presenceDiagnostics.expiryRunning(),true);

    t.mock.timers.tick(store.expiryCheck-store.readGap);
    assert.ok(Date.now()>expiresAt);
    assertClearedWhileRendered(store,card);
    assert.equal(store.presenceDiagnostics.expiryRunning(),false);
    assert.equal(store.batch.mock.callCount(),expectedReads);
  });
}

const requestedIds=(targets:readonly WorkbenchActivityTarget[]|undefined)=>Array.from(targets??[],item=>item.id);

test('with 101 targets the moved card retains its original batch position and loses a departed peer',async t=>{
  const store=await setup(t);
  const ids=[target.id];
  for(let n=2;n<=101;n++){
    const id='00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    store.mount({kind:'ticket',id});
    ids.push(id);
  }
  const expected=ids.slice(0,100);
  t.mock.timers.tick(store.readGap);
  await nextTurn();
  assert.equal(store.presenceDiagnostics.rendered(),101);
  const original=store.batch.mock.calls[1]?.arguments[1];
  assert.deepEqual(requestedIds(original),expected);
  assert.equal(store.first.read(),store.cached);
  store.first.unmount();
  const destination=store.mount();
  assert.equal(destination.snapshot,store.cached);
  assert.deepEqual(store.notifications,[]);
  await Promise.resolve();
  assert.equal(destination.read(),store.cached);
  store.batch.mock.mockImplementation(async()=>emptyBatch);
  t.mock.timers.tick(store.readGap);
  await nextTurn();
  assert.equal(store.batch.mock.callCount(),3);
  const revalidated=store.batch.mock.calls[2]?.arguments[1];
  assert.deepEqual(requestedIds(revalidated),expected);
  assert.equal(revalidated?.[0],original?.[0]);
  assert.equal(destination.read(),store.first.snapshot);
  assert.deepEqual(store.notifications,[store.first.snapshot]);
});

test('an in-flight reply and its queued read skip a key awaiting final cleanup',async t=>{
  const store=await setup(t);
  const reply=hold<WorkbenchActivityBatchView>();
  const peer=store.cached[0];
  assert.ok(peer);
  store.batch.mock.mockImplementationOnce(()=>reply.promise);
  store.mount(other);
  t.mock.timers.tick(store.readGap);
  await nextTurn();
  assert.deepEqual(requestedIds(store.batch.mock.calls[1]?.arguments[1]),[target.id,other.id]);
  store.presenceHint();
  t.mock.timers.tick(store.readGap);
  assert.equal(store.batch.mock.callCount(),2);

  // Queue the reply continuation ahead of the final unregister's cleanup microtask.
  reply.release({schema_version:1,items:[{...target,people:[{...peer,display_name:'New peer'}]}]});
  await Promise.resolve();
  assert.equal(store.batch.mock.callCount(),2);
  assert.equal(store.first.read(),store.cached);
  store.first.unmount();
  await nextTurn();
  assert.equal(store.batch.mock.callCount(),3);
  assert.deepEqual(requestedIds(store.batch.mock.calls[2]?.arguments[1]),[other.id]);
  assert.deepEqual(store.notifications,[store.first.snapshot]);
  assert.equal(store.presenceDiagnostics.rendered(),1);
});

test('#235 cross-commit handoff is read immediately, cools down and disappears on failed verification',async t=>{
  const s=await setup(t,15000,'pending');
  s.first.unmount();await nextTurn();
  assert.equal(s.first.read().length,0);
  t.mock.timers.tick(270);
  s.batch.mock.mockImplementationOnce(async()=>{throw Error('OFFLINE');});
  const moved=s.mount(target,'active');
  assert.equal(moved.snapshot,s.cached);
  t.mock.timers.tick(s.readGap-271);
  assert.equal(s.batch.mock.callCount(),1);
  t.mock.timers.tick(1);await nextTurn();
  assert.equal(s.batch.mock.callCount(),2);
  assert.equal(moved.read().length,0);
});

test('#235 a hanging earlier batch cannot block a moved card or repopulate a revoked lease',async t=>{
  const s=await setup(t,15000,'pending');
  const delayed=hold<WorkbenchActivityBatchView>();
  s.batch.mock.mockImplementationOnce(()=>delayed.promise);
  s.mount(other);t.mock.timers.tick(s.readGap);await nextTurn();
  s.first.unmount();await nextTurn();t.mock.timers.tick(50);
  s.batch.mock.mockImplementationOnce(async()=>emptyBatch);
  const moved=s.mount(target,'active');
  assert.equal(moved.snapshot,s.cached);
  t.mock.timers.tick(s.readGap-50);await nextTurn();
  assert.equal(s.batch.mock.callCount(),3);assert.equal(moved.read().length,0);
  delayed.release({schema_version:1,items:[{...target,people:[...s.cached]}]});await nextTurn();
  assert.equal(moved.read().length,0);
});

test('#235 stale peer is excluded on the first render, before effects or the five-second sweep',async t=>{
  const s=await setup(t,650,'pending');
  s.first.unmount();await nextTurn();t.mock.timers.tick(151);
  assert.equal(s.mount(target,'active').snapshot.length,0);
});

test('#235 cross-commit cache cannot cross a permission change',async t=>{
  const s=await setup(t,15000,'pending');
  s.first.unmount();await nextTurn();
  s.presenceTransport({...owner,authorization_revision:'2'},true);
  assert.equal(s.mount(target,'active').snapshot.length,0);
});
