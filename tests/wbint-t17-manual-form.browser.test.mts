import {randomUUID} from 'node:crypto';
import {yxxTab} from './helpers/p2-g2-yixiaoxiu-browser.mjs';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {withWeb01Fixture as isolatedWeb01,createWeb01SchemaTemplate} from './helpers/web01-workbench-fixture.mjs';
import {assertNoP2015Residual} from './helpers/p2-015-postgres-harness.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {withScene} from './helpers/card37a-optimistic-fixture.mjs';
let template:Awaited<ReturnType<typeof createWeb01SchemaTemplate>>|undefined;
before(async()=>{template=await createWeb01SchemaTemplate();});
after(async()=>{
  await template?.close();
  await assertNoP2015Residual({databaseUrl:process.env.PILOT_DATABASE_URL});
});
function withWeb01Fixture(run:(fixture:Fixture)=>Promise<void>,options:Parameters<typeof isolatedWeb01>[1]){
  return isolatedWeb01(run,options,template);
}
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;pool:PostgresPool;principals:{id:string}[];certificateSpki:string;browserCookies:{name:string;value:string;url:string}[]}
function object(value:unknown):Record<string,unknown>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function string(value:unknown):string{if(typeof value!=='string'||!value)assert.fail('nonempty string required');return value;}
const trace="(()=>{globalThis.__t17Requests=[];const original=globalThis.fetch;globalThis.fetch=(path,options)=>{globalThis.__t17Requests.push({path:String(path),method:options?.method??'GET',body:options?.body?JSON.parse(options.body):null});return original(path,options);};})()";
const copies="new Promise((resolve,reject)=>{const open=indexedDB.open('wecom-workbench-drafts-v1');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction(['drafts','operations']),drafts=tx.objectStore('drafts').getAll(),operations=tx.objectStore('operations').getAll();tx.oncomplete=()=>{db.close();resolve({drafts:drafts.result.map(row=>({principal:row.principal,kind:row.kind,id:row.id,purpose:row.purpose,firstSavedAt:row.firstSavedAt,expiresAt:row.expiresAt,extractable:row.key.extractable,algorithm:row.key.algorithm.name,plaintext:JSON.stringify(row).includes('T17 browser phone draft')})),operations:operations.result.map(row=>({commandId:row.commandId,purpose:row.purpose}))});};};})";
async function fill(browser:Browser){
  await browser.evaluate("(()=>{for(const [label,value] of [['报修人姓名','合成电话报修人'],['联系方式','人工联系内线7788'],['故障描述','T17 browser phone draft：打印机无法打印']]){const input=document.querySelector('[aria-label=\"'+label+'\"]'),type=input instanceof HTMLTextAreaElement?HTMLTextAreaElement:HTMLInputElement;Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}document.querySelector('[aria-label=\"位置暂不清楚\"]').click();})()");
}

test('N and Ctrl+Enter respect IME, ordinary Enter, repeat and a simultaneous click',async()=>{
  await withWeb01Fixture(async({origin,certificateSpki,browserCookies}:Fixture)=>{
    const b=await launchSystemBrowser({url:origin+'/workbench/app/',width:900,height:650,cookies:browserCookies,certificateSpki});assert.ok(b);
    const submit='document.querySelector("[data-action=submit-manual-report]")';
    const posts='globalThis.__t17Requests.filter(row=>row.method==="POST"&&row.path==="/api/workbench/reports")';
    const key=async(letter:'n'|'Enter',ctrl=false,repeat=false)=>{
      const input={key:letter,code:letter==='n'?'KeyN':'Enter',windowsVirtualKeyCode:letter==='n'?78:13,modifiers:ctrl?2:0};
      await b.command('Input.dispatchKeyEvent',{...input,type:'keyDown',autoRepeat:repeat,text:letter==='n'?'n':'\r'});
      await b.command('Input.dispatchKeyEvent',{...input,type:'keyUp'});
    };
    try{
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await b.evaluate(trace);
      await b.evaluate('document.activeElement.blur()');
      await key('n');
      await b.waitFor("document.activeElement?.ariaLabel==='报修人姓名'");
      assert.equal(await b.evaluate(submit+'.getAttribute("aria-keyshortcuts")'),'Control+Enter');
      assert.deepEqual(await b.evaluate('[...document.querySelectorAll(".ds-form-actions [data-tone=primary] kbd")].map(k=>k.innerText)'),['Ctrl','Enter']);
      await key('n');
      assert.equal(await b.evaluate('document.activeElement.value'),'n');
      await key('Enter',true);
      await b.waitFor("document.activeElement.ariaLabel==='联系方式'&&document.activeElement.ariaInvalid==='true'");
      await fill(b);
      await b.evaluate("document.querySelector('[aria-label=故障描述]').focus()");
      await key('Enter');
      assert.equal(await b.evaluate('document.activeElement.value.includes("\\n")'),true);
      await b.evaluate("document.querySelector('[aria-label=联系方式]').focus()");
      await key('Enter');await key('Enter',false,true);
      await key('Enter',true,true);
      await b.command('Input.imeSetComposition',{text:'ni',selectionStart:2,selectionEnd:2});
      await key('Enter',true);
      await b.command('Input.insertText',{text:'你'});
      assert.equal(await b.evaluate(posts+'.length'),0);
      await b.evaluate(`(()=>{
        const original=fetch;
        window.fetch=async(path,init)=>{
          const reply=await original(path,init);
          if(init?.method==='POST'&&path==='/api/workbench/reports')await new Promise(resolve=>{window.releaseAdmission=resolve});
          return reply;
        };
      })()`);
      await b.waitFor("document.activeElement.value.includes('你')");
      await b.evaluate('new Promise(resolve=>setTimeout(resolve,60))');
      await key('Enter',true);
      await b.evaluate(submit+'.click()');
      await b.waitFor('typeof window.releaseAdmission==="function"');
      assert.equal(await b.evaluate(submit+'.disabled'),true);
      await b.evaluate(submit+'.form.requestSubmit()');
      assert.equal(await b.evaluate(posts+'.length'),1);
      await b.evaluate('window.releaseAdmission()');
      await b.waitFor("document.querySelector('[data-manual-report-result]')?.checkVisibility()");
      await clickWorkbenchControl(b,'[data-action=next-manual-report]');
      await b.waitFor("document.activeElement?.ariaLabel==='报修人姓名'&&document.activeElement.value===''");
      assert.equal(await b.evaluate("!!document.querySelector('[data-action=show-manual-drafts]')"),false);
      assert.equal(await b.evaluate(posts+'.length'),1);
    }finally{await b.close();}
  },{workbenchManualReportsEnabled:true,workbenchSearchEnabled:true,realWorkbenchAuthentication:true});
});

test('manual entry follows the form width, preserves the counter and rejects overlong input',async()=>{
  await withScene(async({b})=>{
    await b.command('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
    await clickWorkbenchControl(b,'[data-action=new-report]');
    await b.waitFor("document.activeElement?.ariaLabel==='报修人姓名'");
    const form="document.querySelector('[data-manual-report-form]')";
    assert.equal(await b.evaluate(`(()=>{const el=${form},r=el.getBoundingClientRect(),parent=el.parentElement.parentElement.getBoundingClientRect();
      return r.width===640&&Math.abs((r.left+r.right)-(parent.left+parent.right))<18;})()`),true);
    for(const width of [640,520,519,320]){
      const layout=await b.evaluate(`(()=>{
        const el=${form};el.style.width='${width}px';
        const rect=s=>el.querySelector(s).getBoundingClientRect();
        const [source,name,contact,department,location,description]=['[data-field-label=报修来源] [data-slot=select-trigger]','[aria-label=报修人姓名]','[aria-label=联系方式]','[aria-label=报修人科室]','[aria-label=故障位置]','[aria-label=故障描述]'].map(rect);
        return {width:el.clientWidth,overflow:el.scrollWidth>el.clientWidth,full:description.width===el.clientWidth,
          first:Math.abs(source.top-name.top)<2&&Math.abs(name.top-contact.top)<2&&source.right<name.left&&name.right<contact.left,
          second:Math.abs(department.top-location.top)<2&&department.right<location.left&&department.top>contact.bottom,
          stacked:source.bottom<name.top&&name.bottom<contact.top&&contact.bottom<department.top&&department.bottom<location.top&&location.bottom<description.top};
      })()`);
      assert.deepEqual(layout,{width,overflow:false,full:true,first:width>=520,second:width>=520,stacked:width<520});
    }
    assert.equal(await b.evaluate("document.querySelector('[aria-label=报修人科室]').required"),false);
    await b.evaluate("document.querySelector('[aria-label=故障描述]').focus()");
    await b.command('Input.insertText',{text:'测'.repeat(3999)+'🧰'});
    await b.waitFor("document.querySelector('#manual-description-hint').innerText.includes('4000 / 4000')");
    assert.match(String(await b.evaluate("document.querySelector('#manual-description-hint').innerText")),/患者资料.*口令/);
    await b.command('Input.insertText',{text:'长'});
    await b.waitFor("document.querySelector('[data-toast-source=manual-report]')?.textContent.includes('超过字段上限')");
    assert.equal(await b.evaluate("Array.from(document.querySelector('[aria-label=故障描述]').value).length"),4000);
  },{keyboard:true,followEnabled:false});
});

test('new report without draft recovery allows immediate navigation and exit without submitting',async()=>{
  await withScene(async({b})=>{
    await b.evaluate(trace);
    for(const [exit,path] of [
      ['[data-action=return-workbench]','/workbench/app/'],
      ['[data-action=open-conversations]','/workbench/app/conversations'],
      ['[data-action=open-notification-exceptions]','/workbench/app/notification-exceptions'],
    ] as const){
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor("document.activeElement?.getAttribute('aria-label')==='报修人姓名'");
      assert.equal(await b.evaluate("document.activeElement.value"),'');
      await b.command('Input.insertText',{text:'df'});
      await b.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value==='df'");
      assert.equal(await b.evaluate("document.querySelector('.efficiency-entry')?.matches(':disabled')"),false);
      if(path==='/workbench/app/'){
        await clickWorkbenchControl(b,'.efficiency-entry');
        await b.waitFor("Boolean(document.querySelector('.efficiency-panel'))");
        for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        await b.waitFor("!document.querySelector('.efficiency-panel')");
        assert.equal(await b.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'df');
      }
      assert.equal(await b.evaluate("window.dispatchEvent(new Event('beforeunload',{cancelable:true}))"),true);
      assert.equal(await b.evaluate(`document.querySelector('${exit}').ariaDisabled`),'false');
      await clickWorkbenchControl(b,exit);
      await b.waitFor(`location.pathname.replace(/\\/$/,'')==='${path.replace(/\/$/u,'')}'&&!document.querySelector('[data-manual-report-form]')`);
      if(path!=='/workbench/app/')await clickWorkbenchControl(b,'.nav-item[aria-label=工作台]');
    }
    await clickWorkbenchControl(b,'[data-action=new-report]');
    await b.waitFor("document.activeElement?.getAttribute('aria-label')==='报修人姓名'");
    assert.equal(await b.evaluate("document.activeElement.value"),'');
    assert.equal(await b.evaluate("globalThis.__t17Requests.filter(row=>row.path.startsWith('/api/workbench/reports')&&row.method==='POST').length"),0);
  },{keyboard:true,followEnabled:false});
});

test('the actual production staff form restores an encrypted manual draft and explicitly admits one telephone fault with truthful reporter and operator facts',async()=>{
  await withWeb01Fixture(async({origin,pool,principals,certificateSpki,browserCookies}:Fixture)=>{
    const principal=principals[0];assert.ok(principal);let browser:Browser|undefined,error:unknown;
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/',width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("Boolean(document.querySelector('.ticket-card'))&&document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus==='live'");
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=new-report]'))"),true,'the actual production workbench must expose the authorized manual report entry');
      await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:trace});await browser.evaluate(trace);
      await browser.evaluate("document.querySelector('[data-action=new-report]').click()");
      await browser.waitFor("Boolean(document.querySelector('[data-manual-report-form]'))");
      assert.equal(await browser.evaluate("['报修人姓名','联系方式','故障描述','故障位置'].every(label=>document.querySelector('[aria-label=\"'+label+'\"]')?.closest('label')?.innerText.includes('*'))"),true,'required fields are identified before submission');
      await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      await browser.waitFor("document.activeElement?.getAttribute('aria-label')==='报修人姓名'");
      // At the desktop minimum height a focused field must clear the sticky actions.
      await browser.command('Emulation.setDeviceMetricsOverride',{width:900,height:650,deviceScaleFactor:1,mobile:false});
      for(const label of ['联系方式','报修人科室']){
        for(const type of ['keyDown','keyUp'])await browser.command('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        await browser.waitFor(`(()=>{const el=document.activeElement,r=el.getBoundingClientRect();return el.ariaLabel===${JSON.stringify(label)}&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el;})()`);
      }
      await browser.command('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false});
      await clickWorkbenchControl(browser,'[data-action=submit-manual-report]');
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.getAttribute('aria-invalid')==='true'");
      assert.equal(await browser.evaluate("document.activeElement?.getAttribute('aria-label')"),'报修人姓名');
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').closest('label').innerText.includes('请填写报修人姓名')"),true);
      assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0,'invalid input never sends a command');
      for(const label of ['身份未核实','需人工联系','不会自动通知','代录人：林舟'])assert.equal(await browser.evaluate(`document.querySelector('[data-manual-report-form]').textContent.includes(${JSON.stringify(label)})`),true);
      // Leave before the 500 ms autosave fires, then reopen while the last write is still in progress.
      await browser.evaluate(`(()=>{
        const encrypt=crypto.subtle.encrypt.bind(crypto.subtle);
        crypto.subtle.encrypt=async(...args)=>{
          await new Promise(resolve=>{window.releaseDraftSave=resolve;});
          crypto.subtle.encrypt=encrypt;
          return encrypt(...args);
        };
      })()`);
      await fill(browser);
      await browser.evaluate("document.querySelector('[data-action=return-workbench]').click()");
      await browser.waitFor("Boolean(document.querySelector('[data-action=new-report]'))&&typeof window.releaseDraftSave==='function'");
      await clickWorkbenchControl(browser,'[data-action=new-report]');
      await browser.waitFor("Boolean(document.querySelector('[data-manual-report-form]'))");
      await browser.evaluate('window.releaseDraftSave()');
      await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      assert.deepEqual(await browser.evaluate("['报修人姓名','联系方式','故障描述'].map(label=>document.querySelector('[aria-label='+label+']').value)"),['合成电话报修人','人工联系内线7788','T17 browser phone draft：打印机无法打印']);
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=位置暂不清楚]').checked"),true);
      assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0);
      const stored=object(await browser.evaluate(copies)),drafts=stored.drafts;assert.ok(Array.isArray(drafts));assert.equal(drafts.length,1);const draft=object(drafts[0]);
      assert.equal(draft.principal,principal.id);assert.equal(draft.kind,'intake');assert.equal(draft.purpose,'manual-report');assert.match(string(draft.id),/^[0-9a-f-]{36}$/u);assert.notEqual(draft.id,'00000000-0000-4000-8000-000000000072');
      assert.equal(Number(draft.expiresAt)-Number(draft.firstSavedAt),86_400_000);assert.equal(draft.extractable,false);assert.equal(draft.algorithm,'AES-GCM');assert.equal(draft.plaintext,false);
      const before=await browser.evaluate('performance.timeOrigin');assert.equal(typeof before,'number');await browser.command('Page.reload');await browser.waitFor(`performance.timeOrigin!==${before}&&document.querySelector('[aria-label="故障描述"]')?.value==='T17 browser phone draft：打印机无法打印'`);
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=\"报修人姓名\"]').value"),'合成电话报修人');assert.equal(await browser.evaluate("document.querySelector('[aria-label=\"位置暂不清楚\"]').checked"),true);
      assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0);
      assert.equal(await browser.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"),true);
      // Hold the primary action across a real draft refresh. A release must
      // still hit that same button after the save status changes.
      await browser.evaluate(`(()=>{
        const encrypt=crypto.subtle.encrypt.bind(crypto.subtle);
        crypto.subtle.encrypt=async(...args)=>{
          crypto.subtle.encrypt=encrypt;
          await new Promise(resolve=>{window.finishDraftRefresh=resolve;});
          return encrypt(...args);
        };
        const field=document.querySelector('[aria-label=故障描述]');field.focus();field.setSelectionRange(field.value.length,field.value.length);
      })()`);
      await browser.command('Input.insertText',{text:'。'});
      await browser.waitFor("typeof window.finishDraftRefresh==='function'");
      const point=object(await browser.evaluate(`(()=>{
        const btn=document.querySelector('[data-action=submit-manual-report]'),r=btn.getBoundingClientRect();
        return {x:r.x+r.width/2,y:r.y+r.height/2};
      })()`));
      const mouse={x:Number(point.x),y:Number(point.y),button:'left',clickCount:1};
      await browser.command('Input.dispatchMouseEvent',{...mouse,type:'mousePressed',buttons:1});
      await browser.evaluate('window.finishDraftRefresh()');
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      assert.equal(await browser.evaluate(`document.elementFromPoint(${mouse.x},${mouse.y}).closest('button')?.dataset.action`),'submit-manual-report');
      await browser.command('Input.dispatchMouseEvent',{...mouse,type:'mouseReleased',buttons:0});
      await browser.waitFor("document.querySelector('[data-manual-report-result][data-outcome=queued]')?.textContent.includes('待接单')");
      const posts=await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST')");assert.ok(Array.isArray(posts));assert.equal(posts.length,1);
      const post=object(posts[0]),body=object(post.body),commandId=string(body.client_command_id);assert.equal(post.path,'/api/workbench/reports');assert.equal(body.source,'PHONE');assert.equal(object(body.reporter).verification,'UNVERIFIED');assert.ok(!Object.hasOwn(body,'actor_principal_id'));
      assert.equal(await browser.evaluate("globalThis.__t17Requests.some(row=>/yixiaoxiu|wecom/.test(row.path))"),false);
      const row=(await pool.query<{id:string;actor:string;reporter:unknown;status:string;assignee:string|null}>(`SELECT t.id::text,i.manual_actor_principal_id::text AS actor,i.manual_report_snapshot->'reporter' AS reporter,t.status,t.assignee_id::text AS assignee
        FROM intake.service_intake i JOIN pilot_ticket.ticket_command_receipt r ON r.id=i.manual_command_receipt_id JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id
        WHERE r.command_scope=$1 AND r.client_command_id=$2::uuid AND r.command_type='WORKBENCH_MANUAL_REPORT'`,['P2_016:'+principal.id,commandId])).rows[0];assert.ok(row);
      assert.equal(row.actor,principal.id);assert.equal(object(row.reporter).name,'合成电话报修人');assert.equal(object(row.reporter).verification,'UNVERIFIED');assert.equal(row.status,'QUEUED');assert.equal(row.assignee,null);
      await browser.waitFor(`(async()=>{const value=await (${copies});return value.drafts.length===0&&value.operations.length===0;})()`);
      await browser.evaluate("document.querySelector('[data-action=return-workbench]').click()");
      await clickWorkbenchControl(browser,'.board-column.pending [data-action=expand-column]');
      await browser.waitFor(`Boolean(document.querySelector('[data-item-id="${row.id}"]'))`);
      const cardText=string(await browser.evaluate(`document.querySelector('[data-item-id="${row.id}"]').textContent`));assert.ok(cardText.includes('电话代录'));assert.ok(cardText.includes('合成电话报修人'));assert.ok(cardText.includes('未核实'));
    }catch(failure){error=failure;try{console.log('T17_FORM_DIAGNOSTIC '+JSON.stringify(browser?await browser.evaluate('({text:document.body.innerText,requests:globalThis.__t17Requests})'):{}));}catch(diagnosticFailure){error=new AggregateError([error,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
  },{workbenchManualReportsEnabled:true,workbenchDraftRecoveryEnabled:true,workbenchManualReviewEnabled:true,workbenchRealtimeEnabled:true,realWorkbenchAuthentication:true});
});

// Seed the exact v1 envelope, including its authenticated scope and non-extractable key.
// No recovery API or storage implementation is replaced by a stub.
const seedCopies=`async (items)=>{
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('wecom-workbench-drafts-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
  const records=await Promise.all(items.map(async({principal,id,purpose,name,kind='intake',firstSavedAt=Date.now()-120000})=>{
    const value={source:'PHONE',name,contact:'',department:'',description:'',location:'',unknown:false};
    const text=JSON.stringify({schema:1,value,...(purpose==='manual-report-self-handling'?{team:''}:{selection_intent:true})});
    const scope=JSON.stringify([principal,kind,id,purpose]),expiresAt=firstSavedAt+86400000,revision=crypto.randomUUID(),iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']),encode=x=>new TextEncoder().encode(x);
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode(JSON.stringify([1,scope,firstSavedAt,expiresAt,revision]))},key,encode(text));
    return {schema:1,principal,id,purpose,kind,scope,firstSavedAt,expiresAt,revision,iv,key,ciphertext};
  }));
  await new Promise((resolve,reject)=>{const tx=db.transaction('drafts','readwrite');for(const row of records)tx.objectStore('drafts').put(row);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  db.close();return records.map(r=>r.firstSavedAt);
}`;
const draftReady="document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿仅在当前浏览器')";
const draftSaved="document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')";
const editName=`value=>{const el=document.querySelector('[aria-label=报修人姓名]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));}`;
const countDrafts=(n:number)=>`(async()=> (await (${copies})).drafts.length===${n})()`;
const enabledManualOnly={workbenchManualReportsEnabled:true,workbenchManualReportDraftRecoveryEnabled:true,ticketSelfHandlingEnabled:true,realWorkbenchAuthentication:true};

test('explicit draft IDs keep each encrypted purpose and deadline without copying into a new slot',async()=>{
  await withWeb01Fixture(async({origin,principals,certificateSpki,browserCookies}:Fixture)=>{
    const principal=principals[0]?.id;assert.ok(principal);
    const browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:1000,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
    try{
      await browser.waitFor(draftReady);
      const firstId=randomUUID(),secondId=randomUUID();
      const times=await browser.evaluate(`(${seedCopies})(${JSON.stringify([{id:firstId,principal,name:'普通稿',purpose:'manual-report'},{id:secondId,principal,name:'本人稿',purpose:'manual-report-self-handling'}])})`);
      assert.ok(Array.isArray(times));
      for(const self of [true,false]){
        const id=self?secondId:firstId;
        const purpose=self?'manual-report-self-handling':'manual-report';
        await browser.command('Page.navigate',{url:origin+'/workbench/app/reports/new?draft='+id+(self?'&handling=self':'')});
        await browser.waitFor(`document.querySelector('[aria-label=报修人姓名]')?.value==='${self?'本人稿':'普通稿'}'`);
        const rows:unknown=object(await browser.evaluate(copies)).drafts;assert.ok(Array.isArray(rows));assert.equal(rows.length,2);
        const row=object(rows.find(d=>object(d).purpose===purpose));assert.equal(row.id,id);
        assert.equal(row.firstSavedAt,times[self?1:0]);assert.equal(row.extractable,false);
        assert.equal(await browser.evaluate("!!document.querySelector('[data-reporter-state=verified]')"),false);
      }
    }finally{await browser.close();}
  },enabledManualOnly);
});

test('empty forms and uncommitted IME do not allocate; a mode change keeps one slot; only one of two concurrent fifth drafts wins',async()=>{
  await withWeb01Fixture(async({origin,principals,certificateSpki,browserCookies}:Fixture)=>{
    const principal=principals[0]?.id;assert.ok(principal);
    const url=origin+'/workbench/app/reports/new';
    const browser=await launchSystemBrowser({url,width:1100,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
    let peer:Awaited<ReturnType<typeof yxxTab>>|undefined;
    try{
      await browser.waitFor(draftReady);
      await browser.evaluate(`(()=>{const el=document.querySelector('[aria-label=报修人姓名]');el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));(${editName})('zh');})()`);
      await browser.evaluate("new Promise(r=>setTimeout(r,700))");
      assert.equal(await browser.evaluate(countDrafts(0)),true);
      await browser.evaluate(`(()=>{document.querySelector('[aria-label=报修人姓名]').dispatchEvent(new CompositionEvent('compositionend',{data:'张',bubbles:true}));(${editName})('张');})()`);
      await browser.waitFor(draftSaved);
      const rows=object(await browser.evaluate(copies)).drafts;assert.ok(Array.isArray(rows));assert.equal(rows.length,1);const first=object(rows[0]);
      await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').form.querySelector('input[type=checkbox]').click()");
      await browser.waitFor("location.search.includes('handling=self')&&!!document.querySelector('[data-action=submit-manual-self-handling]')");
      const changed=object(await browser.evaluate(copies)).drafts;assert.ok(Array.isArray(changed));assert.equal(changed.length,1);
      assert.deepEqual(changed,[{...first,purpose:'manual-report-self-handling'}]);
      await browser.waitFor("!document.querySelector('[data-action=new-manual-draft]')?.disabled&&!!document.querySelector('[data-action=new-manual-draft]')");
      await browser.evaluate("document.querySelector('[data-action=new-manual-draft]').click()");
      await browser.waitFor("!location.search.includes('handling=self')&&"+draftReady);
      await browser.evaluate(`(${seedCopies})(Array.from({length:3},(_,i)=>({principal:${JSON.stringify(principal)},id:crypto.randomUUID(),name:'空闲稿'+i,purpose:'manual-report'})))`);
      assert.equal(await browser.evaluate(countDrafts(4)),true);
      peer=await yxxTab(browser,url+'?draft='+randomUUID());await peer.waitFor(draftReady);
      await Promise.all([browser.evaluate(`(${editName})('第五份甲')`),peer.evaluate(`(${editName})('第五份乙')`)]);
      const settled=draftSaved+"||document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('五份')";
      await Promise.all([browser.waitFor(settled),peer.waitFor(settled)]);
      assert.equal(await browser.evaluate(countDrafts(5)),true);
      const saved=await Promise.all([browser.evaluate(draftSaved),peer.evaluate(draftSaved)]);assert.equal(saved.filter(Boolean).length,1);
      const loser=saved[0]?peer:browser;
      assert.equal(await loser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),saved[0]?'第五份乙':'第五份甲');
      const winner=saved[0]?browser:peer;
      await winner.evaluate("document.querySelector('[data-action=new-manual-draft]').click()");
      await winner.waitFor("document.querySelector('.manual-draft-menu')?.textContent.includes('已满五份')&&document.querySelectorAll('.manual-draft-row').length===5");
      await winner.evaluate("document.querySelector('.manual-draft-row[data-current=true] [data-action=discard-manual-report-draft]').click()");
      await winner.waitFor("!!document.querySelector('[data-action=confirm-discard]')");
      await winner.evaluate("document.querySelector('.manual-draft-confirm button').click()");
      assert.equal(await winner.evaluate(countDrafts(5)),true);
      await winner.evaluate("document.querySelector('.manual-draft-row[data-current=true] [data-action=discard-manual-report-draft]').click()");
      await winner.waitFor("!!document.querySelector('[data-action=confirm-discard]')");
      await winner.evaluate("document.querySelector('[data-action=confirm-discard]').click()");
      await winner.waitFor(countDrafts(4));
    }finally{await peer?.close();await browser.close();}
  },enabledManualOnly);
});

test('manual encrypted save enforces the UTF-8 byte limit and never evicts other purposes at shared capacity',async()=>{
  await withWeb01Fixture(async({origin,principals,certificateSpki,browserCookies}:Fixture)=>{
    const principal=principals[0]?.id;assert.ok(principal);
    const browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:1100,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
    try{
      await browser.waitFor(draftReady);
      const draft={schema:1,value:{source:'PHONE',name:'报',contact:'',department:'',description:'🧰'.repeat(4000),location:'',unknown:false}};
      const remaining=16384-Buffer.byteLength(JSON.stringify(draft),'utf8');
      draft.value.location='位'.repeat(Math.floor(remaining/3))+'x'.repeat(remaining%3);
      assert.equal(Buffer.byteLength(JSON.stringify(draft),'utf8'),16384);
      await browser.evaluate(`(()=>{
        for(const [label,value] of ${JSON.stringify([['报修人姓名',draft.value.name],['故障位置',draft.value.location],['故障描述',draft.value.description]])}){
          const field=document.querySelector('[aria-label="'+label+'"]');
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
          field.dispatchEvent(new Event('input',{bubbles:true}));
        }
      })()`);
      await browser.waitFor(draftSaved);
      assert.equal(await browser.evaluate(countDrafts(1)),true);
      await browser.evaluate(`(${editName})('报x')`);
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('内容过长')");
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'报x');
      await browser.command('Page.reload');
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value==='报'");
      await browser.evaluate(`(${seedCopies})(Array.from({length:19},(_,i)=>({principal:${JSON.stringify(principal)},id:crypto.randomUUID(),name:'备注'+i,purpose:'internal-note',kind:'ticket'})))`);
      await browser.evaluate("document.querySelector('[data-action=new-manual-draft]').click()");
      await browser.waitFor(draftReady);
      await browser.evaluate(`(${editName})('保留输入')`);
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('20份草稿上限')");
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'保留输入');
      const all=object(await browser.evaluate(copies)).drafts;assert.ok(Array.isArray(all));
      assert.equal(all.filter(d=>object(d).purpose==='internal-note').length,19);
      assert.equal(all.length,20);
    }finally{await browser.close();}
  },enabledManualOnly);
});

// These checks use the production form and the same encrypted IndexedDB in two
// independent renderers. Only the clock/IO boundaries are controlled by the test.
const editableManual="document.querySelector('[aria-label=报修人姓名]')?.matches(':enabled')&&document.querySelector('[data-action=submit-manual-report]')?.disabled===false";
const sameDraftReader="document.querySelector('[data-manual-editor=occupied]')&&document.querySelector('[aria-label=报修人姓名]')?.matches(':disabled')";
const reopenEditor="document.querySelector('[data-action=retry-manual-editor]').click()";
const staleLease=`new Promise((resolve,reject)=>{
  const q=indexedDB.open('wecom-workbench-drafts-v1');q.onerror=()=>reject(q.error);
  q.onsuccess=()=>{const db=q.result,tx=db.transaction('control','readwrite'),store=tx.objectStore('control'),key='manual-report-editors-v1',rows=store.get(key);
    rows.onsuccess=()=>{if(rows.result.length!==1){tx.abort();return;}store.put([{...rows.result[0],until:Date.now()-1}],key);};
    tx.oncomplete=()=>{db.close();resolve(true);};tx.onabort=()=>reject(tx.error);
  };
})`;

test('MRD22 one editor per report, independent slots, release and recovery when an editor disappears',async()=>{
  await withWeb01Fixture(async({origin,certificateSpki,browserCookies}:Fixture)=>{
    const base=origin+'/workbench/app/reports/new?draft=',url=base+randomUUID();
    const browser=await launchSystemBrowser({url,width:1100,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
    let peer:Awaited<ReturnType<typeof yxxTab>>|undefined;
    try{
      await browser.waitFor(draftReady);await fill(browser);await browser.waitFor(draftSaved);
      await browser.evaluate(`(()=>{globalThis.editorMessages=[];globalThis.watch=new BroadcastChannel('workbench-manual-editor-v1');watch.onmessage=e=>editorMessages.push(e.data)})()`);
      peer=await yxxTab(browser,url);
      await peer.waitFor(sameDraftReader+"&&document.querySelector('[aria-label=报修人姓名]').value==='合成电话报修人'");
      await peer.evaluate("document.querySelector('[data-action=show-manual-drafts]').click()");
      await peer.waitFor("document.querySelector('.manual-draft-row[data-current=true]')?.textContent.includes('只读')");
      assert.equal(await peer.evaluate("!!document.querySelector('.manual-draft-row[data-current=true] [data-action=discard-manual-report-draft]')"),false);
      await peer.evaluate("document.querySelector('[data-action=show-manual-drafts]').click()");
      assert.equal(await peer.evaluate("document.querySelector('[data-action=submit-manual-report]').disabled"),true);
      assert.equal(await peer.evaluate("document.querySelector('[data-action=choose-manual-self-handling]').matches('[data-disabled],:disabled')||document.querySelector('[data-action=choose-manual-self-handling] input')?.disabled"),true);
      await peer.evaluate("document.querySelector('[data-action=focus-manual-editor]').click()");
      await browser.waitFor('editorMessages.length===1');
      assert.deepEqual(await browser.evaluate('Object.keys(editorMessages[0]).sort()'),['action','id','principal']);
      assert.doesNotMatch(String(await browser.evaluate('JSON.stringify(editorMessages)')),/合成|7788|打印机/u);
      await browser.command('Page.navigate',{url:base+randomUUID()});
      await browser.waitFor(draftReady);await browser.evaluate(`(${editName})('另一份')`);await browser.waitFor(draftSaved);
      await peer.evaluate(reopenEditor);await peer.waitFor(editableManual);
      await peer.evaluate(`(${editName})('接续后')`);await peer.waitFor(draftSaved);
      await browser.waitFor(countDrafts(2));
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'另一份');
      await browser.command('Page.navigate',{url});await browser.waitFor(sameDraftReader);
      await peer.evaluate("window.addEventListener('pagehide',e=>e.stopImmediatePropagation(),true)");
      await peer.close();peer=undefined;
      await browser.evaluate(reopenEditor);
      await browser.waitFor(editableManual+"&&document.querySelector('[aria-label=报修人姓名]').value==='接续后'");
      assert.equal(await browser.evaluate(countDrafts(2)),true);
    }finally{await peer?.close();await browser.close();}
  },enabledManualOnly);
});

test('MRD22 a throttled writer cannot finish a delayed submit, overwrite its successor, or clear it with a late hint',async()=>{
  await withWeb01Fixture(async({origin,principals,certificateSpki,browserCookies}:Fixture)=>{
    const id=randomUUID(),url=origin+'/workbench/app/reports/new?draft='+id;
    const browser=await launchSystemBrowser({url,width:1100,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
    let peer:Awaited<ReturnType<typeof yxxTab>>|undefined;
    try{
      await browser.waitFor(draftReady);await fill(browser);await browser.waitFor(draftSaved);
      peer=await yxxTab(browser,url);
      await peer.waitFor(sameDraftReader);
      await browser.evaluate(trace);
      await browser.evaluate(`(()=>{
        const encrypt=crypto.subtle.encrypt.bind(crypto.subtle);
        crypto.subtle.encrypt=async(...args)=>{await new Promise(resolve=>{window.releaseEditor=resolve;});return encrypt(...args);};
        document.querySelector('[data-action=submit-manual-report]').click();
      })()`);
      await browser.waitFor("typeof window.releaseEditor==='function'");
      await peer.evaluate(staleLease);await peer.evaluate(reopenEditor);
      await peer.waitFor(editableManual);
      await peer.evaluate(`(${editName})('新窗口版本')`);await peer.waitFor(draftSaved);
      await browser.evaluate("window.releaseEditor()");
      await browser.waitFor("Boolean(document.querySelector('[data-manual-editor=lost]'))");
      assert.equal(await browser.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST').length"),0);
      const stale={reason:'discard',principal:principals[0]?.id,kind:'intake',id,purpose:'manual-report'};
      await browser.evaluate(`(()=>{const c=new BroadcastChannel('wecom-workbench-drafts-v1');c.postMessage(${JSON.stringify(stale)});c.close();})()`);
      await peer.evaluate('new Promise(r=>setTimeout(r,680))');
      assert.equal(await peer.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'新窗口版本');
      await peer.evaluate(trace);
      await peer.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
      await peer.waitFor("Boolean(document.querySelector('[data-manual-report-result]'))");
      assert.equal(await peer.evaluate("globalThis.__t17Requests.filter(row=>row.method==='POST'&&row.path==='/api/workbench/reports').length"),1);
      await browser.waitFor(countDrafts(0));
    }finally{await peer?.close();await browser.close();}
  },enabledManualOnly);
});

test('MRD22 storage failure stays read-only; two claimants from the same old snapshot cannot both become writers',async()=>{
  await withWeb01Fixture(async({origin,certificateSpki,browserCookies}:Fixture)=>{
    const url=origin+'/workbench/app/reports/new?draft='+randomUUID();
    const browser=await launchSystemBrowser({url,width:1100,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
    let peer:Awaited<ReturnType<typeof yxxTab>>|undefined;
    try{
      await browser.waitFor(draftReady);await fill(browser);await browser.waitFor(draftSaved);
      await browser.command('Page.enable');
      await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,key){
          if(key==='manual-report-editors-v1'&&!window.allowEditor)throw new DOMException('Synthetic storage failure','QuotaExceededError');
          return put.apply(this,arguments);
        };
      })()`});
      await browser.command('Page.reload');
      await browser.waitFor("Boolean(document.querySelector('[data-manual-editor=unavailable]'))");
      assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').disabled"),true);
      assert.equal(await browser.evaluate(countDrafts(1)),true);
      await browser.evaluate("globalThis.allowEditor=true;"+reopenEditor);
      await browser.waitFor(editableManual);
      peer=await yxxTab(browser,url);await peer.waitFor(sameDraftReader);
      await peer.evaluate(staleLease);
      await browser.evaluate("window.dispatchEvent(new Event('focus'))");
      await browser.waitFor("Boolean(document.querySelector('[data-manual-editor=lost]'))");
      await Promise.all([browser.evaluate(reopenEditor),peer.evaluate(reopenEditor)]);
      const fresh="document.querySelector('[aria-label=报修人姓名]')?.value==='合成电话报修人'&&("+editableManual+"||"+sameDraftReader+")";
      await Promise.all([browser.waitFor(fresh),peer.waitFor(fresh)]);
      const canWrite=await Promise.all([browser.evaluate(editableManual),peer.evaluate(editableManual)]);
      assert.equal(canWrite.filter(Boolean).length,1);
      assert.equal(await browser.evaluate(countDrafts(1)),true);
    }finally{await peer?.close();await browser.close();}
  },enabledManualOnly);
});

test('draft menu reads only authorized previews, opens one slot at a time and confirms only the selected deletion',async()=>{
  await withWeb01Fixture(async({origin,certificateSpki,browserCookies}:Fixture)=>{
    const browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:1100,height:780,cookies:browserCookies,certificateSpki});assert.ok(browser);
    const click=async(selector:string)=>{await browser.waitFor(`document.querySelector('${selector}')?.disabled===false`);await browser.evaluate(`document.querySelector('${selector}').click()`);};
    const show='[data-action=show-manual-drafts]';
    const openMenu=async()=>{await click(show);await browser.waitFor("!!document.querySelector('.manual-draft-row')");};
    try{
      await browser.waitFor(draftReady);
      await browser.evaluate(`(()=>{
        for(const [label,value] of [['报修人姓名','合成长姓名'.repeat(10)],['联系方式','13800008888'],['报修人科室','合成影像中心'],['故障描述','打印机卡纸，电话 13800008888，内线 312，工号 QW00056，用户编号 employeeid。'+'很长的说明'.repeat(100)]]){
          const field=document.querySelector('[aria-label='+label+']');
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
          field.dispatchEvent(new Event('input',{bubbles:true}));
        }
      })()`);
      await browser.waitFor(draftSaved);
      await click('[data-action=new-manual-draft]');
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value===''&&"+draftReady);
      assert.equal(await browser.evaluate(countDrafts(1)),true);
      await browser.evaluate(`(${editName})('第二通来电')`);
      await browser.waitFor(draftSaved);
      await openMenu();
      await browser.waitFor("document.querySelectorAll('.manual-draft-row').length===2");
      const safe=await browser.evaluate(`(()=>{
        const panel=document.querySelector('.manual-draft-menu'),[a,b]=panel.querySelectorAll('.manual-draft-row');
        const sensitive=/13800008888|(?:^|[^0-9])312(?:[^0-9]|$)|QW00056|employeeid/i;
        const attributes=[...panel.querySelectorAll('*')].flatMap(node=>[...node.attributes])
          .filter(a=>!['d','viewBox','transform','style'].includes(a.name)).map(a=>a.value);
        return {current:a.dataset.current==='true',recent:a.textContent.includes('第二通来电')&&a.textContent.includes('刚刚'),
          name:b.textContent.includes('合成长姓名'),department:b.textContent.includes('合成影像中心'),summary:b.textContent.includes('打印机卡纸'),
          markupSafe:!/13800008888|312|QW00056|employeeid/.test(panel.innerHTML),textSafe:!sensitive.test(panel.textContent),attrsSafe:attributes.every(v=>!sensitive.test(v)),
          icon:!!b.querySelector('svg'),fits:panel.scrollWidth<=panel.clientWidth};
      })()`);
      assert.deepEqual(safe,{current:true,recent:true,name:true,department:true,summary:true,markupSafe:true,textSafe:true,attrsSafe:true,icon:true,fits:true});
      await browser.command('Emulation.setDeviceMetricsOverride',{width:390,height:650,deviceScaleFactor:1,mobile:false});
      await browser.waitFor("innerWidth===390&&document.querySelector('.manual-draft-menu')?.getBoundingClientRect().right<=390");
      assert.equal(await browser.evaluate("document.querySelector('.manual-draft-menu').scrollWidth<=document.querySelector('.manual-draft-menu').clientWidth"),true);
      await browser.command('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await browser.command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await browser.waitFor("document.activeElement?.dataset.action==='show-manual-drafts'&&!document.querySelector('.manual-draft-row')");
      await openMenu();
      await click('.manual-draft-row[data-current=false] [data-action=open-manual-draft]');
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value==='合成长姓名'.repeat(10)&&!!document.querySelector('[data-action=show-manual-drafts]')");
      await openMenu();
      await click('.manual-draft-row[data-current=false] [data-action=discard-manual-report-draft]');
      await click('[data-action=confirm-discard]');
      await browser.waitFor(countDrafts(1));
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value==='合成长姓名'.repeat(10)"),true);
      await browser.waitFor("document.querySelectorAll('.manual-draft-row').length===1");
      await click(show);
      await browser.waitFor("document.querySelector('[data-action=show-manual-drafts]')?.getAttribute('aria-expanded')==='false'&&!document.querySelector('.manual-draft-row')");
      await browser.evaluate(`(()=>{
        const raw=fetch;
        globalThis.fetch=async(path,init)=>String(path).includes('/api/lifecycle/bootstrap')?Response.json({}, {status:503}):raw(path,init);
      })()`);
      await click(show);
      await browser.waitFor("document.querySelector('.manual-draft-menu [role=alert]')!=null");
      assert.equal(await browser.evaluate("!document.querySelector('.manual-draft-menu').textContent.includes('合成长姓名')"),true);
    }finally{await browser.close();}
  },enabledManualOnly);
});
