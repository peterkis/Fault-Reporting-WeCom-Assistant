import {chooseWorkbenchSelect,clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {Server} from 'node:http';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;pool:PostgresPool;runtime:{server:Server};principals:{id:string}[];certificateSpki:string;browserCookies:{name:string;value:string;url:string}[]}
function object(value:unknown):Record<string,unknown>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function string(value:unknown):string{assert.equal(typeof value,'string');assert.ok(value);return value as string;}
const trace="(()=>{globalThis.__t17Requests=[];const original=fetch;globalThis.fetch=(path,init)=>{globalThis.__t17Requests.push({path:String(path),method:init?.method??'GET',body:init?.body?JSON.parse(init.body):null});return original(path,init);};})()";
const copies="new Promise((resolve,reject)=>{const open=indexedDB.open('wecom-workbench-drafts-v1');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction(['drafts','operations']),drafts=tx.objectStore('drafts').getAll(),operations=tx.objectStore('operations').getAll();tx.oncomplete=()=>{db.close();resolve({drafts:drafts.result.map(row=>({firstSavedAt:row.firstSavedAt,expiresAt:row.expiresAt})),operations:operations.result.map(row=>({commandId:row.commandId,purpose:row.purpose}))});};};})";
const pending="new Promise((resolve,reject)=>{const open=indexedDB.open('wecom-workbench-drafts-v1');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,read=db.transaction('drafts').objectStore('drafts').getAll();read.onsuccess=async()=>{db.close();try{const row=read.result.find(row=>row.purpose==='manual-report'),aad=new TextEncoder().encode(JSON.stringify([row.schema,row.scope,row.firstSavedAt,row.expiresAt,row.revision]));resolve(JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:aad},row.key,row.ciphertext))));}catch(error){reject(error);}};};})";
async function type(browser:Browser,label:string,value:string){await browser.evaluate(`(()=>{const input=document.querySelector('[aria-label="${label}"]'),type=input instanceof HTMLTextAreaElement?HTMLTextAreaElement:HTMLInputElement;Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);}
async function reload(browser:Browser){const previous=await browser.evaluate('performance.timeOrigin');await browser.command('Page.reload');await browser.waitFor(`performance.timeOrigin!==${previous}&&document.readyState==='complete'`);}
test('a truly committed manual report with an unreadable HTTP acknowledgement restores its immutable intent, expires sensitive input at fixed 24h and only reads its original receipt',async()=>{
  await withWeb01Fixture(async({origin,pool,runtime,principals,certificateSpki,browserCookies}:Fixture)=>{
    const principal=principals[0];assert.ok(principal);let browser:Browser|undefined,error:unknown,posts=0;const receipts:string[]=[];
    runtime.server.prependListener('request',(request,response)=>{
      if(request.method==='POST'&&request.url==='/api/workbench/reports'){
        posts++;const end=response.end.bind(response);
        response.end=(chunk?:string|Uint8Array|(()=>void))=>response.statusCode===202?end('{'):typeof chunk==='function'?end(chunk):end(chunk);
      }
      if(request.method==='GET'&&request.url?.startsWith('/api/workbench/reports/commands/'))receipts.push(request.url);
    });
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿仅在当前浏览器')");
      await type(browser,'报修人姓名','T17 UNKNOWN actual reporter');await type(browser,'联系方式','合成人工联系5566');await type(browser,'故障描述','T17 UNKNOWN actual intent：打印机无法打印');await browser.evaluate("document.querySelector('[aria-label=\"位置暂不清楚\"]').click()");
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");const saved=object(await browser.evaluate(copies));
      await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:trace});await browser.evaluate(trace);await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
      await browser.waitFor("document.querySelector('[data-toast-source=manual-report]')?.textContent.includes('结果未知')");
      const sent=await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST')");assert.ok(Array.isArray(sent));assert.equal(sent.length,1);const command=object(object(sent[0]).body),id=string(command.client_command_id);
      assert.equal(posts,1);assert.equal(command.source,'PHONE');assert.ok(!Object.hasOwn(command,'actor_principal_id'));assert.deepEqual(object(await browser.evaluate(pending)),{schema:1,pending:command});
      const facts=async()=>{const row=(await pool.query<{intakes:number;tickets:number;receipts:number;state:string;actor:string}>(`SELECT count(DISTINCT i.id)::integer AS intakes,count(DISTINCT t.id)::integer AS tickets,count(DISTINCT r.id)::integer AS receipts,min(r.state) AS state,min(i.manual_actor_principal_id::text) AS actor
        FROM pilot_ticket.ticket_command_receipt r LEFT JOIN intake.service_intake i ON i.manual_command_receipt_id=r.id LEFT JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id
        WHERE r.command_scope=$1 AND r.client_command_id=$2::uuid AND r.command_type='WORKBENCH_MANUAL_REPORT'`,['P2_016:'+principal.id,id])).rows[0];assert.ok(row);return row;};
      assert.deepEqual(await facts(),{intakes:1,tickets:1,receipts:1,state:'COMMITTED',actor:principal.id});
      await reload(browser);await browser.waitFor("document.querySelector('[aria-label=\"故障描述\"]')?.value==='T17 UNKNOWN actual intent：打印机无法打印'&&Boolean(document.querySelector('[data-action=check-manual-report-receipt]'))");
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=\"故障描述\"]').matches(':disabled')"),true);assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').disabled"),true);
      await browser.evaluate("document.querySelector('[data-action=check-manual-report-receipt]').focus()");
      for(const type of ['keyDown','keyUp'])await browser.command('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
      assert.deepEqual(await browser.evaluate(pending),{schema:1,pending:command});assert.equal(posts,1);assert.deepEqual(receipts,[]);assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0);
      const restored=object(await browser.evaluate(copies));assert.deepEqual(restored.drafts,saved.drafts);assert.deepEqual(restored.operations,[{commandId:id,purpose:'manual-report'}]);
      const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);const image=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,'new-detail-900.png');await writeFile(file,image);
      console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',manual_report_unknown:true,screenshots:[{file,width:image.readUInt32BE(16),height:image.readUInt32BE(20),sha256:createHash('sha256').update(image).digest('hex')}]}));
      await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:"(()=>{const now=Date.now;Date.now=()=>now()+86400001;})()"});await reload(browser);
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已过期')&&Boolean(document.querySelector('[data-action=check-manual-report-receipt]'))");
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[aria-label=\"故障描述\"]'))"),false);assert.equal(await browser.evaluate("document.body.innerText.includes('T17 UNKNOWN actual reporter')"),false);
      assert.deepEqual(await browser.evaluate(copies),{drafts:[],operations:[{commandId:id,purpose:'manual-report'}]});assert.equal(posts,1);assert.deepEqual(receipts,[]);
      await browser.evaluate("document.querySelector('[data-action=check-manual-report-receipt]').click()");await browser.waitFor("document.querySelector('[data-manual-report-result]')?.textContent.includes('已核对原操作结果')");
      assert.equal(posts,1);assert.deepEqual(receipts,['/api/workbench/reports/commands/'+id]);assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0);assert.deepEqual(await facts(),{intakes:1,tickets:1,receipts:1,state:'COMMITTED',actor:principal.id});
      await browser.waitFor(`(async()=>{const value=await (${copies});return value.drafts.length===0&&value.operations.length===0;})()`);assert.deepEqual(await browser.evaluate(copies),{drafts:[],operations:[]});
    }catch(failure){error=failure;try{console.log('T17_UNKNOWN_DIAGNOSTIC '+JSON.stringify(browser?{view:await browser.evaluate('({text:document.body.innerText,requests:globalThis.__t17Requests})'),copies:await browser.evaluate(copies),posts,receipts}:{}));}catch(diagnosticFailure){error=new AggregateError([error,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
  },{workbenchManualReportsEnabled:true,workbenchManualReportDraftRecoveryEnabled:true,realWorkbenchAuthentication:true});
});
test('a protected operation survives another intake; peer reconnects and explicit checks share only the original GET', {timeout:120000}, async()=>{
  await withWeb01Fixture(async({origin,runtime,certificateSpki,browserCookies}:Fixture)=>{
    let browser:Browser|undefined,error:unknown,posts=0,hold=true;
    const receipts:string[]=[];
    runtime.server.prependListener('request',(request,response)=>{
      if(request.method==='POST'&&request.url==='/api/workbench/reports'){
        posts++;const end=response.end.bind(response);
        response.end=(chunk?:string|Uint8Array|(()=>void))=>response.statusCode===202?end('{'):typeof chunk==='function'?end(chunk):end(chunk);
      }
      if(request.method==='GET'&&request.url?.startsWith('/api/workbench/reports/commands/')){
        receipts.push(request.url);
        if(hold){
          const id=request.url.split('/').at(-1),end=response.end.bind(response);
          response.end=()=>end(JSON.stringify({state:'UNKNOWN',client_command_id:id}));
        }
      }
    });
    try{
      const url=origin+'/workbench/app/reports/new';
      browser=await launchSystemBrowser({url,width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿仅在当前浏览器')");
      await type(browser,'报修人姓名','未定合成人员');await type(browser,'联系方式','合成分机6789');
      await type(browser,'故障描述','打印机无法打印');await type(browser,'故障位置','合成区域');
      await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
      await browser.waitFor("document.querySelector('[data-action=new-after-pending]')?.disabled===false");
      assert.equal(await browser.evaluate("document.querySelector('[data-action=show-pending]')?.textContent.includes('待核对 1')"),true);
      assert.equal(await browser.evaluate("document.querySelector('[data-action=show-manual-drafts]')?.textContent.includes('草稿 0')"),true);
      const before=object(await browser.evaluate(pending)),id=string(object(before.pending).client_command_id);
      assert.equal(posts,1);
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=discard-manual-report-draft]'))"),false);
      await browser.evaluate("document.querySelector('[data-action=new-after-pending]').click()");
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value===''&&document.querySelector('[data-action=show-pending]')?.disabled===false");
      await type(browser,'报修人姓名','另一通合成来电');
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      const saved=object(await browser.evaluate(copies));
      assert.deepEqual(saved.operations,[{commandId:id,purpose:'manual-report'}]);
      assert.equal(Array.isArray(saved.drafts)&&saved.drafts.length,2);
      await browser.evaluate("document.querySelector('[data-action=show-pending]').click()");
      await browser.waitFor("document.querySelector('[data-action=open-pending]')?.disabled===false");
      assert.equal(await browser.evaluate("!!document.querySelector('.manual-draft-menu [data-action*=discard],.manual-draft-menu [data-action*=copy]')"),false);
      await browser.evaluate("document.querySelector('[data-action=open-pending]').click()");
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value==='未定合成人员'&&document.querySelector('[data-action=check-manual-report-receipt]')?.disabled===false");
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').matches(':disabled')"),true);
      const currentUrl=string(await browser.evaluate('location.href'));
      const peer=object(await browser.command('Target.createTarget',{url:currentUrl,background:true}));
      const targetId=string(peer.targetId);
      try{
        const link=object(await browser.command('Target.attachToTarget',{targetId,flatten:false}));
        const send=async(id:number,method:string,params:Record<string,string>)=>browser?.command('Target.sendMessageToTarget',{sessionId:string(link.sessionId),message:JSON.stringify({id,method,params})});
        await browser.evaluate("globalThis.__ready=false;globalThis.__peer=new BroadcastChannel('receipt-peer');globalThis.__peer.onmessage=e=>{if(e.data==='ready')globalThis.__ready=true;else globalThis.__received=true;}");
        // Install in the loaded second realm. A navigation may replace the initial
        // about:blank target, so only accept the signal from a restored operation.
        for(let i=1;i<=80&&!await browser.evaluate('globalThis.__ready');i++){
          await send(i,'Runtime.evaluate',{expression:"(()=>{if(!globalThis.__other&&document.querySelector('[data-action=new-after-pending]')?.disabled===false){const c=new BroadcastChannel('receipt-peer');c.onmessage=()=>{window.dispatchEvent(new Event('online'));c.postMessage('received');};globalThis.__other=c;c.postMessage('ready');}})()"});
          await new Promise(resolve=>setTimeout(resolve,250));
        }
        assert.equal(await browser.evaluate('globalThis.__ready'),true);
        await browser.evaluate("globalThis.__peer.postMessage('resume');window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('online'));document.querySelector('[data-action=check-manual-report-receipt]').click()");
        await browser.waitFor(`(async()=>{const locks=await navigator.locks.query();return locks.held.some(l=>l.name.endsWith('${id}'));})()`);
        await browser.waitFor('globalThis.__received');
        await browser.waitFor(`(async()=>{const locks=await navigator.locks.query();return !locks.held.some(l=>l.name.endsWith('${id}'));})()`);
      }finally{await browser.command('Target.closeTarget',{targetId});}
      assert.deepEqual(receipts,['/api/workbench/reports/commands/'+id]);
      assert.equal(posts,1);
      assert.deepEqual(await browser.evaluate(copies),saved);
      assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').disabled"),true);
      hold=false;
      await reload(browser);
      await browser.waitFor("document.querySelector('[data-action=new-after-pending]')?.disabled===false");
      await browser.evaluate("window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('online'))");
      await browser.waitFor("document.querySelector('[data-manual-report-result]')?.textContent.includes('报修已登记')");
      assert.deepEqual(receipts,Array(2).fill('/api/workbench/reports/commands/'+id));
      assert.equal(posts,1);
      const after=object(await browser.evaluate(copies));
      assert.deepEqual(after.operations,[]);assert.equal(Array.isArray(after.drafts)&&after.drafts.length,1);
    }catch(failure){error=failure;console.log('PENDING_CHECK_DIAGNOSTIC',posts,receipts.length,await browser?.evaluate('({form:Boolean(document.querySelector("[data-manual-report-form]")),controls:[...document.querySelectorAll("[data-action]")].map(e=>[e.dataset.action,e.disabled]),ready:Boolean(globalThis.__ready)})').catch(()=>null));}
    await closeBrowserTestResources([async()=>{await browser?.close();}],error);
  },{workbenchManualReportsEnabled:true,workbenchManualReportDraftRecoveryEnabled:true,realWorkbenchAuthentication:true});
});

test('unsafe preparation and failed settlement keep the operator on the original intent until a known failure is released', {timeout:120000}, async()=>{
  await withWeb01Fixture(async({origin,certificateSpki,browserCookies}:Fixture)=>{
    let browser:Browser|undefined,error:unknown;
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿仅在当前浏览器')");
      await type(browser,'报修人姓名','受控测试人员');await type(browser,'联系方式','合成分机1234');
      await type(browser,'故障描述','打印机无法打印');await type(browser,'故障位置','合成区域');
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      await browser.evaluate(trace);
      await browser.evaluate(`(()=>{
        const original=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args){
          if(this.name==='operations')throw new DOMException('full','QuotaExceededError');
          return original.apply(this,args);
        };
        document.querySelector('[data-action=submit-manual-report]').click();
      })()`);
      await browser.waitFor("document.querySelector('[data-toast-source=manual-report]')?.textContent.includes('本次没有提交')");
      assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0);
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=new-after-pending]'))"),false);
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'受控测试人员');
      await reload(browser);
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value==='受控测试人员'&&document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      // A controlled transport consumes the first attempt without sending it.
      // Its failed receipt cannot release this copy while the store rejects deletes.
      await browser.evaluate(`(()=>{
        const original=fetch,remove=IDBObjectStore.prototype.delete;
        globalThis.__preventRelease=true;globalThis.__attempts=[];
        IDBObjectStore.prototype.delete=function(...args){
          if(this.name==='operations'&&globalThis.__preventRelease)throw new DOMException('blocked','InvalidStateError');
          return remove.apply(this,args);
        };
        globalThis.fetch=async(path,init)=>{
          if(path==='/api/workbench/reports'&&init?.method==='POST'){
            globalThis.__attempts.push(JSON.parse(init.body).client_command_id);
            if(globalThis.__attempts.length===1)throw new TypeError('lost');
          }
          if(path==='/api/workbench/reports/commands/'+globalThis.__attempts[0])return Response.json({
            state:'FAILED',client_command_id:globalThis.__attempts[0],error:{code:'P2_016_VERSION_CONFLICT',retryable:false}
          });
          return original(path,init);
        };
        document.querySelector('[data-action=submit-manual-report]').click();
      })()`);
      await browser.waitFor("document.querySelector('[data-action=new-after-pending]')?.disabled===false");
      await browser.evaluate("document.querySelector('[data-action=check-manual-report-receipt]').click()");
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('未能清理')");
      assert.equal(await browser.evaluate("document.querySelector('[data-action=new-after-pending]').disabled"),true);
      assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').disabled"),true);
      await browser.waitFor("(async()=>!(await navigator.locks.query()).held.some(l=>l.name.endsWith(globalThis.__attempts[0])))()");
      await browser.evaluate("globalThis.__preventRelease=false;document.querySelector('[data-action=check-manual-report-receipt]').click()");
      await browser.waitFor("!document.querySelector('[data-action=check-manual-report-receipt]')&&document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      assert.equal(await browser.evaluate('globalThis.__attempts.length'),1);
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'受控测试人员');
      await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
      await browser.waitFor("document.querySelector('[data-manual-report-result]')?.textContent.includes('报修已登记')");
      assert.equal(await browser.evaluate('globalThis.__attempts.length===2&&new Set(globalThis.__attempts).size===2'),true);
    }catch(failure){error=failure;}
    await closeBrowserTestResources([async()=>{await browser?.close();}],error);
  },{workbenchManualReportsEnabled:true,workbenchManualReportDraftRecoveryEnabled:true,realWorkbenchAuthentication:true});
});

test('MRD-32 saved intake and queued ticket retain separate receipts, other drafts and an unresolved call',async()=>{
  await withWeb01Fixture(async({origin,pool,runtime,certificateSpki,browserCookies}:Fixture)=>{
    const folder=join(tmpdir(),'mrd32-'+randomUUID());await mkdir(folder);
    const b=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:900,height:650,cookies:browserCookies,certificateSpki});assert.ok(b);
    let posts=0,failure:unknown,step='unconfirmed';
    runtime.server.prependListener('request',(request,response)=>{
      if(request.method==='POST'&&request.url==='/api/workbench/reports'&&++posts===1){
        const end=response.end.bind(response);response.end=()=>end('{');
      }
    });
    const capture=async(name:string)=>writeFile(join(folder,name+'.png'),Buffer.from(await b.screenshot(),'base64'));
    const click=(action:string)=>clickWorkbenchControl(b,'[data-action="'+action+'"]');
    const reset="document.activeElement?.ariaLabel==='报修人姓名'&&document.activeElement.value===''&&!document.querySelector('[data-manual-report-result]')";
    const source="document.querySelector('[data-field-label=报修来源] select').value";
    const submit=async(description:string)=>{
      await type(b,'报修人姓名','合成报修人');await type(b,'联系方式','8050');await type(b,'故障描述',description);
      await b.evaluate("document.querySelector('[aria-label=位置暂不清楚]').click()");
      await click('submit-manual-report');
    };
    const outcome=async(description:string)=>{
      const row=(await pool.query<{id:string;intake_no:string;ticket_id:string|null;ticket_no:string|null;status:string|null;assignee:string|null;review:string|null}>(`
        SELECT i.id::text,i.intake_no,t.id::text AS ticket_id,t.ticket_no,t.status,t.assignee_id::text AS assignee,r.id::text AS review
        FROM intake.service_intake i LEFT JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id
        LEFT JOIN intake.manual_review_item r ON r.service_intake_id=i.id
        WHERE i.source_provider='STAFF_MANUAL_REPORT' AND i.manual_report_snapshot->>'description'=$1`,[description])).rows;
      assert.equal(row.length,1);const item=row[0];assert.ok(item);return item;
    };
    try{
      await b.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      await submit('打印机无法打印');
      await b.waitFor("document.querySelector('[data-action=new-after-pending]')?.disabled===false");
      assert.equal(await b.evaluate("!!document.querySelector('[data-manual-report-result]')"),false);
      await click('new-after-pending');await b.waitFor(reset);
      await type(b,'报修人姓名','先前来电');
      await b.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      const preserved=object(await b.evaluate(copies));
      assert.equal(Array.isArray(preserved.drafts)&&preserved.drafts.length,2);
      assert.equal(Array.isArray(preserved.operations)&&preserved.operations.length,1);
      await click('new-manual-draft');await b.waitFor(reset);
      step='saved';
      await chooseWorkbenchSelect(b,'[data-field-label=报修来源]','ON_SITE');
      await submit('空调坏了');
      await b.waitFor("document.querySelector('[data-outcome=saved]')?.checkVisibility()");
      const saved=await outcome('空调坏了');
      assert.equal(saved.ticket_id,null);assert.equal(saved.review,null);
      const receipt="document.querySelector('[data-manual-report-result]')";
      const open="document.querySelector('[data-action=open-admitted-report]')";
      assert.equal(await b.evaluate(receipt+'.innerText.includes('+JSON.stringify(saved.intake_no)+')'),true);
      assert.match(String(await b.evaluate(receipt+'.innerText')),/本次未生成工单/u);
      assert.equal(await b.evaluate(open+'.getAttribute("href")'),'/workbench/app/items/intake/'+saved.id);
      assert.equal(await b.evaluate("location.pathname.endsWith('/reports/new')&&!document.querySelector('[data-toast-source=manual-report]')"),true);
      await capture('saved');
      await click('next-manual-report');await b.waitFor(reset);
      assert.equal(await b.evaluate(source),'ON_SITE');
      assert.equal(await b.evaluate("document.querySelector('[aria-label=位置暂不清楚]').checked"),false);
      await b.waitFor("document.querySelector('[data-action=show-manual-drafts]')?.textContent.includes('草稿 1')&&document.querySelector('[data-action=show-pending]')?.textContent.includes('待核对 1')");
      await b.evaluate('new Promise(resolve=>setTimeout(resolve,650))');
      assert.deepEqual(await b.evaluate(copies),preserved,'a source-only form must not allocate a slot or clear other calls');
      await capture('continued');
      step='queued';
      await submit('电脑坏了');
      await b.waitFor("document.querySelector('[data-outcome=queued]')?.checkVisibility()");
      const queued=await outcome('电脑坏了');assert.ok(queued.ticket_id&&queued.ticket_no);
      assert.equal(queued.status,'QUEUED');assert.equal(queued.assignee,null);
      assert.equal(await b.evaluate(receipt+'.innerText.includes('+JSON.stringify(queued.ticket_no)+')'),true);
      assert.equal(await b.evaluate(receipt+'.querySelector("[data-tone=primary]").dataset.action'),'next-manual-report');
      assert.equal(await b.evaluate(open+'.getAttribute("href")'),'/workbench/app/items/ticket/'+queued.ticket_id);
      assert.deepEqual(await b.evaluate(copies),preserved);await capture('queued');
      await click('open-admitted-report');
      await b.waitFor("location.pathname.endsWith('/items/ticket/"+queued.ticket_id+"')");
      assert.deepEqual(await outcome('电脑坏了'),queued,'viewing a queued ticket cannot claim it');
      assert.equal(posts,3);console.log('MRD32 screenshots',folder);
    }catch(error){failure=error;await capture('failure');console.log('MRD32 stage',step,folder);}
    await closeBrowserTestResources([()=>b.close()],failure);
  },{workbenchManualReportsEnabled:true,workbenchManualReportDraftRecoveryEnabled:true,workbenchManualReviewEnabled:true,realWorkbenchAuthentication:true});
});
