// SOURCE_READY_NOT_RUN. A real committed admission can still return 403 during
// the post-commit authority read. Such a response is not proof of non-admission.
// Only isolated access grants change; no response or business fact is replaced.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {chooseWorkbenchSelect} from './helpers/heroui-workbench-controls.mjs';
import {createT18Directory,applyT18ForwardCheck} from './helpers/t18-verified-fixture.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import type {PostgresPool,PostgresPoolClient,PostgresQueryResult} from '../app/server/src/platform/postgres-pool.mjs';
import type {P2016EnabledRuntime} from '../app/server/src/p2-016-runtime.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;pool:PostgresPool;runtime:P2016EnabledRuntime;principals:{id:string}[];certificateSpki:string;browserCookies:{name:string;value:string;url:string}[]}
function isObject(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function object(value:unknown):Record<string,unknown>{if(!isObject(value))assert.fail('object required');return value;}
function string(value:unknown):string{if(typeof value!=='string'||!value)assert.fail('nonempty string required');return value;}
const description='合成经核实代录：打印机无法打印',location='合成门诊二楼';
const holdTimeoutMs=30_000; // Shared by the original 403 and the start of the held GET.

const trace=`(()=>{
  if(globalThis.__t18PostcommitInstalled)return;
  globalThis.__t18PostcommitInstalled=true;globalThis.__t18PostcommitRows=[];
  const original=globalThis.fetch,inFlightCapabilities=new Set(),gate=Promise.withResolvers();
  let sequence=0,restoreCommitOrder=null,submitting=false,allowCapabilities=false;
  globalThis.__t18PendingCapabilityOrders=after=>globalThis.__t18PostcommitRows.filter(row=>
    row.method==='GET'&&row.path==='/api/workbench/reports/capabilities'&&row.startOrder>after&&
    row.held&&row.heldAt<=globalThis.__t18HoldDeadline&&row.aborted===false&&row.status===null).map(row=>row.startOrder);
  globalThis.__t18ReleaseCapabilities=()=>{allowCapabilities=true;gate.resolve();};
  globalThis.__t18MarkRestoreCommit=function markT18RestoreCommit(){
    if(restoreCommitOrder!==null)throw Error('T18_DUPLICATE_RESTORE_COMMIT');
    restoreCommitOrder=++sequence;
    debugger; // The fixture holds this frame through the database's COMMIT reply.
  };
  globalThis.__t18ReleaseRestoredCapabilities=after=>{
    if(restoreCommitOrder===null||allowCapabilities)throw Error('T18_INVALID_RESTORE_RELEASE');
    const orders=globalThis.__t18PendingCapabilityOrders(after).filter(order=>order<restoreCommitOrder);
    const releaseOrder=++sequence;
    globalThis.__t18ReleaseCapabilities();
    return {restoreCommitOrder,releaseOrder,orders};
  };
  globalThis.fetch=async(input,options)=>{
    const url=new URL(input instanceof Request?input.url:String(input),location.href),method=options?.method??(input instanceof Request?input.method:'GET');
    const tracked=url.origin===location.origin&&(url.pathname==='/api/workbench/reporter-candidates'||url.pathname.startsWith('/api/workbench/reports'));
    const row={path:url.pathname,method,startOrder:++sequence,responseOrder:null,status:null,
      body:method==='POST'&&options?.body?JSON.parse(options.body):null,result:null,held:false,networkFailed:false};
    if(tracked)globalThis.__t18PostcommitRows.push(row);
    const capability=tracked&&method==='GET'&&url.pathname==='/api/workbench/reports/capabilities';
    if(tracked&&method==='POST'&&url.pathname==='/api/workbench/reports'){
      submitting=true;await Promise.allSettled([...inFlightCapabilities]);
    }
    let heldSignal;
    const onAbort=()=>{row.aborted=true;};
    if(capability&&submitting&&!allowCapabilities){
      heldSignal=options?.signal;
      if(heldSignal===undefined&&input instanceof Request)heldSignal=input.signal;
      row.held=true;row.heldAt=performance.now();row.aborted=heldSignal?.aborted===true;
      heldSignal?.addEventListener('abort',onAbort,{once:true});
      await gate.promise;
    }
    const send=(async()=>{
      try{
        const response=await original(input,options);
        if(tracked){
          row.status=response.status;
          try{row.result=await response.clone().json();}catch{}
          // Record delivery to the application after decoding the trace copy of the real response.
          row.responseOrder=++sequence;
        }
        return response;
      }catch(error){row.networkFailed=true;throw error;}
    })();
    if(capability)inFlightCapabilities.add(send);
    try{return await send;}finally{
      heldSignal?.removeEventListener('abort',onAbort);
      if(capability)inFlightCapabilities.delete(send);
    }
  };
})()`;
const releaseCapabilities='globalThis.__t18ReleaseCapabilities?.()';
// Inspect only real IndexedDB metadata. Never seed a pending command/draft or
// alter the real encrypted contents/key, and never restore data during denial.
const copies=`new Promise((resolve,reject)=>{
  const request=indexedDB.open('wecom-workbench-drafts-v1');request.onerror=()=>reject(request.error);
  request.onsuccess=()=>{const db=request.result,tx=db.transaction(['drafts','operations']),drafts=tx.objectStore('drafts').getAll(),operations=tx.objectStore('operations').getAll();
    tx.onerror=()=>{db.close();reject(tx.error);};tx.oncomplete=()=>{db.close();resolve({
      drafts:drafts.result.filter(row=>row.kind==='intake'&&row.purpose==='manual-report').map(row=>({principal:row.principal,id:row.id,algorithm:row.key?.algorithm?.name,extractable:row.key?.extractable,bytes:row.ciphertext?.byteLength,plaintext:JSON.stringify(row).includes('合成经核实代录')})),
      operations:operations.result.filter(row=>row.kind==='intake'&&row.purpose==='manual-report').map(row=>({principal:row.principal,id:row.id,commandId:row.commandId}))});};};
})`;
async function image(browser:Browser,evidence:string,name:string){await writeFile(join(evidence,name),Buffer.from(await browser.screenshot(),'base64'));}
async function fill(browser:Browser,label:string,value:string){
  if(label==='报修来源'){await chooseWorkbenchSelect(browser,'[data-field-label="报修来源"]',value);return;}
  await browser.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify('[aria-label="'+label+'"]')});if(!input)throw Error('T18_POSTCOMMIT_FIELD_MISSING');
    const kind=input instanceof HTMLTextAreaElement?HTMLTextAreaElement:input instanceof HTMLSelectElement?HTMLSelectElement:HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event(kind===HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function externalCounts(pool:PostgresPool){
  const row=(await pool.query<{communications:number;outbox:number;deliveries:number;notifications:number;notification_deliveries:number}>(`SELECT
    (SELECT count(*)::integer FROM communication.message) AS communications,(SELECT count(*)::integer FROM communication.outbox) AS outbox,
    (SELECT count(*)::integer FROM communication.delivery) AS deliveries,(SELECT count(*)::integer FROM notification.outbox) AS notifications,
    (SELECT count(*)::integer FROM notification.delivery) AS notification_deliveries`)).rows[0];assert.ok(row);return row;
}
async function admissionFacts(pool:PostgresPool,actorId:string){
  const row=(await pool.query<{receipts:number;intakes:number;tickets:number;received_events:number;created_events:number;ticket_events:number;ticket_rows:unknown}>(`WITH manual AS (
      SELECT id FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT' AND manual_actor_principal_id=$1::uuid
    ), core AS (SELECT t.id,t.ticket_no,t.status,t.version FROM pilot_ticket.ticket t JOIN manual m ON m.id=t.source_intake_id)
    SELECT (SELECT count(*)::integer FROM pilot_ticket.ticket_command_receipt WHERE command_type='WORKBENCH_MANUAL_REPORT' AND actor_principal_id=$1::uuid) AS receipts,
      (SELECT count(*)::integer FROM manual) AS intakes,(SELECT count(*)::integer FROM core) AS tickets,
      (SELECT count(*)::integer FROM intake.service_intake_event e JOIN manual m ON m.id=e.intake_id WHERE e.event_type='intake.received') AS received_events,
      (SELECT count(*)::integer FROM pilot_ticket.ticket_event e JOIN core t ON t.id=e.ticket_id WHERE e.event_type='ticket.created') AS created_events,
      (SELECT count(*)::integer FROM pilot_ticket.ticket_event e JOIN core t ON t.id=e.ticket_id) AS ticket_events,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id::text,'number',ticket_no,'status',status,'version',version) ORDER BY id) FROM core),'[]'::jsonb) AS ticket_rows`,[actorId])).rows[0];assert.ok(row);return row;
}
async function commitAtBrowserCutoff(browser:Browser,client:PostgresPoolClient){
  await browser.command('Debugger.enable');
  let paused=false;
  let result:PostgresQueryResult|undefined;
  let error:unknown;
  try{
    // Post a page task so the evaluate command can finish before the breakpoint.
    const [event]=await Promise.all([
      browser.waitForEvent('Debugger.paused'),
      browser.evaluate('void scheduler.postTask(globalThis.__t18MarkRestoreCommit)'),
    ]);
    paused=true;
    const frames=object(event).callFrames;
    assert.ok(Array.isArray(frames));
    assert.equal(object(frames[0]).functionName,'markT18RestoreCommit');
    result=await client.query('COMMIT');
    assert.equal(result.command,'COMMIT');
  }catch(failure){error=failure;}
  await closeBrowserTestResources([
    ()=>paused&&browser.command('Debugger.resume'),
    ()=>browser.command('Debugger.disable'),
  ],error);
  assert.ok(result);
  return result;
}

function markRestoreClient(client:PostgresPoolClient,browser:Browser):PostgresPoolClient{
  // Only this checkout belongs to the measured upsert. Its preparatory SQL runs with the page live.
  const query=new Proxy(client.query,{apply(execute,_receiver,args:unknown[]){
    if(args.length===1&&args[0]==='COMMIT')return commitAtBrowserCutoff(browser,client);
    return Reflect.apply(execute,client,args);
  }});
  return new Proxy(client,{get(target,key){
    if(key==='query')return query;
    const value:unknown=Reflect.get(target,key,target);
    return typeof value==='function'?value.bind(target):value;
  }});
}

function isolatePostcommitRead(server:P2016EnabledRuntime['server'],pool:PostgresPool,actorId:string){
  const listeners=server.listeners('request');
  assert.equal(listeners.length,1);
  const listener=listeners.find((fn):fn is (request:IncomingMessage,response:ServerResponse)=>unknown=>typeof fn==='function');
  assert.ok(listener);
  const handler=listener.bind(server);
  const checkoutScope=new AsyncLocalStorage<string|{restorePage:Browser}>(),admittedRequests=new Set<Promise<unknown>>();
  const originalConnect=pool.connect,connect=originalConnect.bind(pool);
  const pendingHttp=new Map<ServerResponse,IncomingMessage>();
  const revocations:Promise<void>[]=[],grantClients=new Set<PostgresPoolClient>();
  const revocationBudgetMs=5_000; // The isolated fixture pool's checkout budget.
  const postStopped=new Error('T18_ORIGINAL_POST_STOPPED');
  let resume!:()=>void;
  const restored=new Promise<void>(resolve=>{resume=resolve;});
  let post:Promise<unknown>|undefined,revokedFor:string|null=null,open=false,stopped=false;
  let postActive=false,membershipMayBeRevoked=false;

  async function revokeCommitted(commandId:string){
    const grant=await connect();
    if(stopped){grant.release();return;}
    grantClients.add(grant);
    let committed=false;
    try{
      // A blocked DELETE stays reversible. Only a COMMIT already sent before stop can take effect.
      await grant.query(`BEGIN;
        SELECT pg_catalog.set_config('statement_timeout',LEAST(NULLIF(setting::integer,0),${revocationBudgetMs})::text,true)
        FROM pg_catalog.pg_settings WHERE name='statement_timeout'`);
      if(stopped)return;
      const revoked=await grant.query<{client_command_id:string}>(`DELETE FROM pilot_ticket.pilot_team_member m
        USING pilot_ticket.ticket_command_receipt r
        WHERE m.team_id='PILOT_IT' AND m.principal_id=$1::uuid AND r.actor_principal_id=m.principal_id
          AND r.command_scope=$2 AND r.client_command_id=$3::uuid AND r.command_type='WORKBENCH_MANUAL_REPORT' AND r.state='COMMITTED'
        RETURNING r.client_command_id`,[actorId,'P2_016:'+actorId,commandId]);
      if(stopped)return;
      // Once COMMIT is sent, a missing acknowledgement cannot rule out the deletion.
      if(revoked.rowCount!==0)membershipMayBeRevoked=true;
      await grant.query('COMMIT');
      committed=true;
      if(revoked.rowCount){assert.equal(revoked.rowCount,1);revokedFor=string(revoked.rows[0]?.client_command_id);}
    }finally{if(grantClients.delete(grant))grant.release(!committed);}
  }
  async function checkReceipt(commandId:string){
    // The original POST still gets its native client only after the separate receipt check settles.
    if(stopped)throw postStopped;
    const client=await connect();
    try{
      if(!stopped&&commandId&&revokedFor===null){
        const revocation=revokeCommitted(commandId);
        revocations.push(revocation);
        await revocation;
      }
      if(stopped)throw postStopped;
      return client;
    }catch(error){client.release();throw error;}
  }
  type CheckoutCallback=Parameters<PostgresPool['connect']>[0];
  function checkout():Promise<PostgresPoolClient>;
  function checkout(callback:CheckoutCallback):Promise<void>;
  function checkout(callback?:CheckoutCallback){
    const scope=checkoutScope.getStore();
    if(scope===undefined)return callback?connect(callback):connect();
    if(typeof scope!=='string'){
      const mark=(client:PostgresPoolClient)=>markRestoreClient(client,scope.restorePage);
      return callback?connect((error,client,release)=>callback(error,client&&mark(client),release)):connect().then(mark);
    }
    if(callback){
      const refuse=()=>callback(postStopped,undefined,()=>{});
      if(stopped)return Promise.resolve().then(refuse);
      return connect((error,client,release)=>{
        if(!error&&client&&stopped){client.release();refuse();return;}
        callback(error,client,release); // pg's pool.query owns a delivered client and its release.
      });
    }
    return checkReceipt(scope);
  }
  function restoreCheckout(){pool.connect=originalConnect;checkoutScope.disable();}
  async function dispatch(request:IncomingMessage,response:ServerResponse){
    if(stopped){request.destroy();response.destroy();return;}
    pendingHttp.set(response,request);
    response.once('close',()=>pendingHttp.delete(response));
    if(!open&&!post&&request.method==='POST'&&request.url==='/api/workbench/reports'){
      const id=request.headers['idempotency-key'];
      post=Promise.all([...admittedRequests]).then(async()=>{
        if(stopped||response.destroyed){response.destroy();return;}
        postActive=true;
        try{return await checkoutScope.run(typeof id==='string'?id:'',()=>handler(request,response));}
        finally{postActive=false;if(stopped)restoreCheckout();}
      });
      return post;
    }
    // An EventSource keeps authorizing after its handshake. Queue that real handshake from first
    // navigation; finite requests already inside the server must finish before the POST is admitted.
    if(!open&&(post||request.url?.split('?')[0]==='/api/realtime/events'))await restored;
    if(stopped||response.destroyed){response.destroy();return;}
    const running=Promise.resolve(handler(request,response));
    admittedRequests.add(running);
    try{return await running;}finally{admittedRequests.delete(running);}
  }
  async function drainPostWork(){
    const pending=post?[post,...revocations]:revocations;
    if(!pending.length)return;
    let timer:NodeJS.Timeout|undefined;
    let drainError:unknown;
    try{
      const settled=await Promise.race([
        Promise.allSettled(pending),
        new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('T18_POST_AND_REVOCATION_DRAIN_TIMEOUT')),revocationBudgetMs);
        }),
      ]);
      const errors=settled.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
      if(errors.length)throw new AggregateError(errors,'T18_POST_OR_REVOCATION_FAILED');
    }catch(error){drainError=error;}finally{clearTimeout(timer);}
    await closeBrowserTestResources([...grantClients].map(grant=>()=>{
      if(grantClients.delete(grant))grant.release(true);
    }),drainError);
  }
  server.removeListener('request',listener);server.on('request',dispatch);pool.connect=checkout;
  return {
    get revokedFor(){return revokedFor;},
    get membershipMayBeRevoked(){return membershipMayBeRevoked;},
    get postActive(){return postActive;},
    restoreWithCutoff<T>(page:Browser,restore:()=>Promise<T>){return checkoutScope.run({restorePage:page},restore);},
    grantRestored(){open=true;resume();},
    stop(){
      stopped=true;if(!postActive)restoreCheckout();resume();
      return closeBrowserTestResources([...pendingHttp].flatMap(([response,request])=>[
        ()=>request.destroy(),()=>response.destroy(),
      ]));
    },
    drainPostWork,
    detach(){server.removeListener('request',dispatch);server.on('request',listener);},
  };
}

test('a real post-commit 403 preserves the original verified command for explicit GET reconciliation without duplicate admission',{timeout:240000},async()=>{
  if(process.platform==='win32')assert.match(resolve(tmpdir()),/^D:[\\/]/iu,'browser profile and evidence must stay on D');
  const evidence=await mkdtemp(join(tmpdir(),'t18-postcommit-refusal-')),authority=createT18Directory();
  await withWeb01Fixture(async({origin,pool,runtime,principals,certificateSpki,browserCookies}:Fixture)=>{
    const principal=principals[0];assert.ok(principal);authority.setPrincipal(principal.id);await applyT18ForwardCheck(pool);
    const access=createPilotAccessService({pool});
    // Preserve the real authenticated principal ID while making creation depend
    // on membership. ADMIN/DISPATCHER would legitimately bypass this condition.
    const restore=()=>access.upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['HANDLER'],resolverTeamIds:['PILOT_IT']});
    const handler=await restore();assert.equal(handler.id,principal.id);assert.deepEqual(handler.roles,['HANDLER']);assert.deepEqual(handler.resolver_team_ids,['PILOT_IT']);
    const gate=isolatePostcommitRead(runtime.server,pool,principal.id);
    let browser:Browser|undefined,error:unknown,stage='FIXTURE_READY';
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("Boolean(document.querySelector('[data-manual-report-form]'))&&document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      const inventory:unknown=JSON.parse(await readFile(new URL('../web/admin-workbench/asset-inventory.json',import.meta.url),'utf8'));
      assert.ok(Array.isArray(inventory)&&inventory.every(item=>typeof item==='string'));
      const scripts:unknown=await browser.evaluate("[...document.scripts].filter(item=>item.src).map(item=>new URL(item.src).pathname)");
      assert.ok(Array.isArray(scripts)&&scripts.some(item=>typeof item==='string'&&item.startsWith('/workbench/app/assets/')&&item.endsWith('.js')&&inventory.includes(item.slice('/workbench/app/'.length))));
      assert.equal(await browser.evaluate('isSecureContext&&Boolean(crypto.subtle)'),true);
      await browser.evaluate(trace);await fill(browser,'报修来源','ON_SITE');await fill(browser,'故障描述',description);await fill(browser,'故障位置',location);
      await fill(browser,'报修人姓名','合成');
      await browser.waitFor("[...document.querySelectorAll('[role=option]')].some(row=>row.textContent.includes('合成成员甲')&&row.textContent.includes('合成门诊'))");
      await browser.evaluate("(()=>{const option=[...document.querySelectorAll('[role=option]')].find(row=>row.textContent.includes('合成成员甲')&&row.textContent.includes('合成门诊'));if(!option)throw Error('T18_POSTCOMMIT_OPTION_MISSING');option.click();})()");
      await browser.waitFor("Boolean(document.querySelector('[data-selected-reporter]'))&&document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      const before=await admissionFacts(pool,principal.id),outward=await externalCounts(pool);
      assert.equal(before.receipts,0);assert.equal(before.intakes,0);assert.equal(before.tickets,0);
      assert.deepEqual(outward,{communications:0,outbox:0,deliveries:0,notifications:0,notification_deliveries:0});
      await image(browser,evidence,'01-explicit-verified-intent.png');stage='AWAITING_POSTCOMMIT_AUTHORITY_READ';
      await browser.evaluate(`globalThis.__t18HoldDeadline=performance.now()+${holdTimeoutMs};document.querySelector('[data-action=submit-manual-report]').click()`);
      // This single wait owns both phases. Return terminal failures to Node assertions immediately.
      const observed=object(await browser.waitFor(`(()=>{
        const rows=globalThis.__t18PostcommitRows,posts=rows.filter(row=>row.method==='POST'&&row.path==='/api/workbench/reports');
        const post=posts[0];
        if(!post)return false;
        if(posts.length!==1||post.networkFailed||(post.status!==null&&post.status!==403))return {posts};
        if(post.responseOrder===null)return false;
        if(post.result?.error?.code!=='P2_016_FORBIDDEN')return {posts};
        const [firstHeldOrder]=globalThis.__t18PendingCapabilityOrders(post.responseOrder);
        return firstHeldOrder&&{posts,firstHeldOrder};
      })()`,{timeoutMs:holdTimeoutMs}));
      const {posts,firstHeldOrder}=observed;assert.ok(Array.isArray(posts)&&posts.length===1);
      const post=object(posts[0]);
      assert.equal(post.networkFailed,false,'the original POST must receive an HTTP response');
      assert.equal(post.status,403,'the original POST must return a real post-commit 403');
      assert.equal(object(object(post.result).error).code,'P2_016_FORBIDDEN');
      assert.ok(typeof post.responseOrder==='number'&&typeof firstHeldOrder==='number'&&firstHeldOrder>post.responseOrder,
        'the held capability GET must start after the original 403');
      const command=object(post.body),commandId=string(command.client_command_id);
      assert.equal(gate.revokedFor,commandId,'the revoking connection saw this exact committed command before the 403');
      assert.deepEqual(command,{schema_version:1,client_command_id:commandId,source:'ON_SITE',description,location:{text:location,unknown:false},
        reporter:{verification:'VERIFIED_SELECTION',candidate_ref:authority.candidate.candidate_ref,candidate_version:authority.candidate.candidate_version}});
      const receipt=(await pool.query<{state:string;result:unknown}>(`SELECT state,result_snapshot AS result FROM pilot_ticket.ticket_command_receipt
        WHERE command_scope=$1 AND client_command_id=$2::uuid AND command_type='WORKBENCH_MANUAL_REPORT'`,['P2_016:'+principal.id,commandId])).rows[0];assert.ok(receipt);
      assert.equal(receipt.state,'COMMITTED','the actual ledger committed before the observed 403; this is not a rejected admission');
      const admitted=object(receipt.result);assert.equal(admitted.client_command_id,commandId);assert.equal(admitted.reporter_verification,'VERIFIED');assert.equal(admitted.external_notification,false);
      assert.equal(object(admitted.ticket).status,'QUEUED');assert.equal(admitted.review,null);
      assert.equal((await pool.query('SELECT 1 FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid',[principal.id])).rowCount,0);
      const committed=await admissionFacts(pool,principal.id);assert.equal(committed.receipts,1);assert.equal(committed.intakes,1);assert.equal(committed.tickets,1);
      assert.equal(committed.received_events,1);assert.equal(committed.created_events,1);assert.ok(committed.ticket_events>=1);assert.deepEqual(await externalCounts(pool),outward);
      stage='ACTUAL_COMMITTED_POST_403';
      // The server has genuinely revoked creation. Restore via the existing
      // access Port, then release the still-unissued capability GET unchanged.
      // No private data is seeded or restored while creation is revoked.
      const restored=await gate.restoreWithCutoff(browser,restore);assert.equal(restored.id,principal.id);assert.deepEqual(restored.resolver_team_ids,['PILOT_IT']);
      gate.grantRestored();
      const {restoreCommitOrder,releaseOrder,orders:releasedOrders}=object(await browser.evaluate(`globalThis.__t18ReleaseRestoredCapabilities(${post.responseOrder})`));
      assert.ok(typeof restoreCommitOrder==='number'&&typeof releaseOrder==='number'&&post.responseOrder<restoreCommitOrder&&restoreCommitOrder<releaseOrder,
        'the 403, restoration COMMIT and capability release must be ordered in the page trace');
      assert.ok(Array.isArray(releasedOrders)&&releasedOrders.length>0,'a capability GET held before restoration must still be pending at release');
      const heldStartOrder:unknown=await browser.waitFor(`(()=>{
        const completed=globalThis.__t18PostcommitRows.find(row=>${JSON.stringify(releasedOrders)}.includes(row.startOrder)&&row.method==='GET'&&
          row.path==='/api/workbench/reports/capabilities'&&row.held&&row.aborted===false&&row.networkFailed===false&&
          row.responseOrder>${releaseOrder}&&row.status===200&&row.result?.can_create===true);
        return completed&&document.querySelector('[data-toast-source=manual-report]')?.textContent.includes('结果未知')&&completed.startOrder;
      })()`);
      assert.ok(typeof heldStartOrder==='number'&&heldStartOrder>post.responseOrder&&heldStartOrder<restoreCommitOrder&&releasedOrders.includes(heldStartOrder));
      stage='ACTUAL_CREATION_GRANT_RESTORED';await image(browser,evidence,'02-committed-403-reconciliation-required.png');
      const retained=object(await browser.evaluate(copies));assert.ok(Array.isArray(retained.operations));
      assert.equal(retained.operations.length,1,'a post-commit refusal cannot erase the original operation UUID as a known failure');
      const operation=object(retained.operations[0]);assert.equal(operation.principal,principal.id);assert.equal(operation.commandId,commandId);
      assert.ok(Array.isArray(retained.drafts));for(const entry of retained.drafts){const draft=object(entry);assert.equal(draft.principal,principal.id);assert.equal(draft.algorithm,'AES-GCM');assert.equal(draft.extractable,false);assert.equal(draft.plaintext,false);}
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=check-manual-report-receipt]'))&&document.querySelector('[data-toast-source=manual-report]')?.textContent.includes('结果未知')"),true);
      assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-report]')?.disabled"),true,'fresh creation permission must not permit a second intent while the original outcome is unresolved');
      await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
      assert.equal(await browser.evaluate("globalThis.__t18PostcommitRows.filter(row=>row.method==='POST'&&row.path==='/api/workbench/reports').length"),1);
      assert.equal(await browser.evaluate("globalThis.__t18PostcommitRows.filter(row=>row.path.startsWith('/api/workbench/reports/commands/')).length"),0,'receipt reconciliation remains an explicit user action');
      await browser.waitFor("document.querySelector('[data-action=check-manual-report-receipt]')?.disabled===false");
      await browser.evaluate("document.querySelector('[data-action=check-manual-report-receipt]').click()");
      const receiptPath='/api/workbench/reports/commands/'+commandId;
      await browser.waitFor(`document.querySelector('[data-manual-report-result][data-outcome=queued]')?.textContent.includes('待接单')&&globalThis.__t18PostcommitRows.some(row=>row.method==='GET'&&row.path===${JSON.stringify(receiptPath)}&&row.status===200&&row.result?.state==='COMMITTED')`);
      await browser.waitFor(`(async()=>{const current=await (${copies});return current.drafts.length===0&&current.operations.length===0;})()`);
      const reads:unknown=await browser.evaluate("globalThis.__t18PostcommitRows.filter(row=>row.path.startsWith('/api/workbench/reports/commands/'))");assert.ok(Array.isArray(reads)&&reads.length>=1);
      for(const read of reads){const row=object(read),result=object(row.result);assert.equal(row.path,receiptPath);assert.equal(row.method,'GET');assert.equal(row.status,200);assert.equal(result.state,'COMMITTED');assert.equal(result.client_command_id,commandId);assert.deepEqual(result.result,{...admitted,replayed:true});}
      assert.equal(await browser.evaluate("globalThis.__t18PostcommitRows.filter(row=>row.method==='POST'&&row.path==='/api/workbench/reports').length"),1);
      assert.equal(authority.calls.verify,1,'receipt GET does not rerun Directory verification or admit a second report');
      assert.deepEqual(await admissionFacts(pool,principal.id),committed,'Core, Intake, original receipt and event counts are unchanged by reconciliation');
      assert.deepEqual((await pool.query<{state:string;result:unknown}>(`SELECT state,result_snapshot AS result FROM pilot_ticket.ticket_command_receipt
        WHERE command_scope=$1 AND client_command_id=$2::uuid AND command_type='WORKBENCH_MANUAL_REPORT'`,['P2_016:'+principal.id,commandId])).rows[0],receipt,'the original committed receipt is unchanged by GET');
      assert.deepEqual(await externalCounts(pool),outward,'admission and receipt GET do not create external communication/outbox/delivery');
      stage='ORIGINAL_UUID_EXPLICIT_GET_SETTLED';await image(browser,evidence,'03-original-receipt-cleared.png');
      console.log('T18_POSTCOMMIT_REFUSAL_EVIDENCE '+JSON.stringify({evidence,stage,post_status:403,post_403_order:post.responseOrder,
        held_capability_get_order:heldStartOrder,restore_commit_order:restoreCommitOrder,capability_release_order:releaseOrder,
        receipt_state:'COMMITTED',post_count:1,external_notification:false}));
    }catch(failure){error=failure;if(browser)try{await image(browser,evidence,'failure-actual-ui.png');}
      catch(captureError){error=new AggregateError([failure,captureError],'T18_FAILURE_CAPTURE_FAILED');}
      console.log('T18_POSTCOMMIT_REFUSAL_DIAGNOSTIC '+JSON.stringify({evidence,stage}));}
    await closeBrowserTestResources([
      ()=>gate.stop(),
      ()=>gate.drainPostWork(),
      async()=>{await browser?.evaluate(releaseCapabilities);},
      async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});},
      ()=>gate.detach(),
      async()=>{
        if(gate.membershipMayBeRevoked){
          assert.ok(!gate.postActive,'membership restoration requires the original POST to have settled');
          const restored=await restore();assert.deepEqual(restored.resolver_team_ids,['PILOT_IT']);return;
        }
        const teams=await pool.query<{team_id:string}>('SELECT team_id FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid',[principal.id]);
        assert.deepEqual(teams.rows.map(row=>row.team_id),['PILOT_IT']);
      },
    ],error);
  },{workbenchManualReportsEnabled:true,workbenchReporterCandidatesEnabled:true,manualReporterDirectory:authority.directory,workbenchDraftRecoveryEnabled:true,
    workbenchManualReviewEnabled:true,workbenchRealtimeEnabled:true,realWorkbenchAuthentication:true});
});
