import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {clickWorkbenchControl,chooseWorkbenchSelect} from './helpers/heroui-workbench-controls.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;backendOrigin:string;certificateSpki:string;browserCookies:{name:string;value:string;url:string}[];cookies:string[];principals:{id:string}[]}
function object(v:unknown):Record<string,unknown>{assert.ok(v&&typeof v==='object'&&!Array.isArray(v));return v as Record<string,unknown>;}
function text(v:unknown):string{assert.equal(typeof v,'string');return v as string;}
const trace="(()=>{globalThis.__t19Posts=[];const original=fetch;globalThis.fetch=(path,init)=>{if(init?.method==='POST')globalThis.__t19Posts.push({path:String(path),body:JSON.parse(init.body)});return original(path,init);};})()";
async function fill(browser:Browser,label:string,value:string){await browser.waitFor(`Boolean(document.querySelector('[aria-label="${label}"]'))&&!document.querySelector('[aria-label="${label}"]').matches(':disabled')`);await browser.evaluate(`(()=>{const e=document.querySelector('[aria-label="${label}"]'),p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement:HTMLInputElement;Object.getOwnPropertyDescriptor(p.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);assert.equal(await browser.evaluate(`document.querySelector('[aria-label="${label}"]').value`),value);}

test('MRD-12/13/28 verified callback survives mode changes, rollback and explicit ordinary review, then one direct start',
 {timeout:240000},()=>withT43Fixture(async f=>{
  const folder=join(tmpdir(),'mrd12-'+randomUUID());await mkdir(folder);
  assert.ok(f.directory);const directory=f.directory;
  const path='/api/workbench/reports',startPath=path+'/take-and-start';
  const reportCount=async()=>Number((await f.pool.query("SELECT count(*) FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT'")).rows[0]?.count);
  const launched=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new',cookies:f.browserCookies,
    certificateSpki:f.certificateSpki,width:900,height:650});
  assert.ok(launched);
  const browser=launched;
  let failure:unknown;
  const capture=async(name:string)=>writeFile(join(folder,name+'.png'),Buffer.from(await browser.screenshot(),'base64'));
  const value=(label:string)=>browser.evaluate(`document.querySelector('[aria-label="${label}"]')?.value`);
  const click=(action:string)=>clickWorkbenchControl(browser,'[data-action="'+action+'"]');
  const writes=()=>browser.evaluate(`globalThis.__t19Posts.filter(e=>['${path}','${startPath}'].includes(e.path)).map(e=>[e.path,
    e.body.schema_version,e.body.reporter.verification,e.body.resolver_team_id??null,e.body.reporter.contact_edited])`);
  const waitVerified=()=>browser.waitFor("document.querySelector('[data-reporter-state=verified]')?.checkVisibility()===true");
  const group='.workbench-select[data-field-label="本人处理组"]';
  async function chooseAndSwitch(description:string){
    await browser.waitFor("document.querySelector('[data-manual-reporter-name]')?.getAttribute('role')==='combobox'");
    await clickWorkbenchControl(browser,'[data-manual-reporter-name]');
    await browser.command('Input.insertText',{text:'zm'});
    await browser.waitFor("document.querySelectorAll('.reporter-suggestions [role=option]').length===2");
    await clickWorkbenchControl(browser,'.reporter-suggestions [role=option]');
    await waitVerified();
    assert.equal(await value('联系方式'),'13800000011');
    await fill(browser,'联系方式','8002');await fill(browser,'报修人科室','临时值班点');
    await fill(browser,'故障位置','合成诊室');await fill(browser,'故障描述',description);
    const before=directory.state.detailCalls;
    await click('choose-manual-self-handling');
    await browser.waitFor(`document.querySelector('${group} select option[value=PILOT_IT]')&&!document.querySelector('${group} select').matches(':disabled')`);
    await waitVerified();
    await browser.waitFor("document.activeElement?.getAttribute('aria-label')==='本人处理组'");
    assert.equal(await browser.evaluate(`document.querySelector('${group} select').value`),'');
    assert.equal(await value('报修人姓名'),'张明');assert.equal(await value('联系方式'),'8002');
    assert.equal(await value('报修人科室'),'临时值班点');assert.equal(await value('故障描述'),description);
    assert.equal(directory.state.detailCalls,before,'a mode transfer alone may not re-fetch the directory phone');
    await chooseWorkbenchSelect(browser,group,'PILOT_IT');
  }
  try{
    await browser.evaluate(trace);
    const description='合成现场代录：打印机情况不明';
    await chooseAndSwitch(description);
    await capture('verified-team');
    await click('submit-manual-self-handling');
    await browser.waitFor("document.querySelector('[data-action=manual-report-review-fallback]')?.checkVisibility()===true");
    assert.equal(await reportCount(),0);
    const first=[startPath,2,'DIRECTORY_SELECTION','PILOT_IT',true];
    assert.deepEqual(await writes(),[first]);
    assert.equal(await browser.evaluate('!!document.querySelector("[data-manual-report-result]")'),false);
    await capture('requires-review');
    await click('manual-report-review-fallback');
    await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
    await waitVerified();
    assert.equal(await value('联系方式'),'8002');assert.equal(await value('故障描述'),description);
    assert.deepEqual(await writes(),[first],'only staff can authorize the ordinary attempt');
    await click('submit-manual-report');
    await browser.waitFor("document.querySelector('[data-manual-report-result]')?.innerText.includes('请继续人工复核')");
    const receipt=await browser.evaluate("document.querySelector('[data-manual-report-result]').innerText");
    assert.doesNotMatch(String(receipt),/接单|通知结果请在工单|已开始|t43-open|8002/u);
    assert.equal(await reportCount(),1);assert.deepEqual(await writes(),[first,[path,2,'DIRECTORY_SELECTION',null,true]]);
    assert.equal(await browser.evaluate('document.querySelector("[data-outcome=review] [data-tone=primary]").dataset.action'),'open-admitted-report');
    assert.equal(await browser.evaluate('!!document.querySelector("[data-toast-source=manual-report]")'),false);
    await capture('ordinary-review');
    await click('next-manual-report');
    await chooseAndSwitch('合成门诊电话打印机打印不了。');
    await click('submit-manual-self-handling');
    await browser.waitFor("document.querySelector('[data-action=open-admitted-report]')?.href.includes('/items/ticket/')");
    assert.equal(await browser.evaluate('document.querySelector("[data-outcome=started] [data-tone=primary]").dataset.action'),'open-admitted-report');
    assert.equal(await browser.evaluate('!!document.querySelector("[data-toast-source=manual-report]")'),false);
    await capture('started');
    await click('next-manual-report');
    await browser.waitFor("document.activeElement?.ariaLabel==='报修人姓名'&&!document.querySelector('[data-manual-report-result]')");
    for(const label of ['报修人姓名','联系方式','报修人科室','故障位置','故障描述'])assert.equal(await value(label),'');
    assert.equal(await browser.evaluate(`!document.querySelector('[data-picked-reporter],[data-manual-team],[data-action=submit-manual-self-handling]')&&
      !document.querySelector('[data-action=choose-manual-self-handling] input').checked&&!document.querySelector('[aria-label=位置暂不清楚]').checked&&
      document.querySelector('[data-field-label=报修来源] select').value==='PHONE'`),true);
    await browser.waitFor("document.querySelector('[data-action=show-manual-drafts]')?.textContent.includes('草稿 0')");
    await capture('continued');
    assert.equal(await reportCount(),2);
    assert.deepEqual(await writes(),[first,[path,2,'DIRECTORY_SELECTION',null,true],first]);
    const saved=await f.pool.query(`SELECT t.status,t.assignee_id::text,c.report_department,c.contact,c.contact_source
      FROM pilot_ticket.ticket t JOIN workbench_reporter.manual_report_contact c ON t.source_intake_id=c.intake_id`);
    assert.deepEqual(saved.rows,[{status:'IN_PROGRESS',assignee_id:f.principals[0],report_department:'临时值班点',contact:'8002',contact_source:'MANUAL'}]);
    assert.equal(f.senderCalls.length,0);
    console.log('MRD_12_BROWSER',JSON.stringify({screens:folder,requests:3,intakes:2,started:1,review:1}));
  }catch(error){failure=error;await capture('failed').catch(()=>{});console.log('MRD_12_SCREENS',folder);}
  await closeBrowserTestResources([()=>browser.close(),()=>{assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
 },{reporterDirectory:true}));

test('T19 production form explicitly chooses self handling, restores the encrypted original intent and starts one native Ticket in one POST',async()=>{
  await withWeb01Fixture(async({origin,backendOrigin,certificateSpki,browserCookies,cookies,principals}:Fixture)=>{
    let browser:Browser|undefined,error:unknown;
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/reports/new',width:900,height:900,cookies:browserCookies,certificateSpki});
      assert.ok(browser);
      await browser.waitFor("Boolean(document.querySelector('[data-manual-report-form]'))");
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=choose-manual-self-handling] input[type=checkbox]'))"),true,'the production manual report form must offer the explicit self handling choice');
      await browser.command('Emulation.setDeviceMetricsOverride',{width:900,height:650,deviceScaleFactor:1,mobile:false});
      await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
      await fill(browser,'报修人姓名','切换时保留');
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      const positions="Array.from(document.querySelectorAll('.manual-report-fields,.manual-report-place')).map(row=>Array.from(row.children).map(el=>{const {left,top}=el.getBoundingClientRect();return [left,top+window.scrollY]}))";
      const beforeSwitch=await browser.evaluate(positions);
      await browser.evaluate("document.querySelector('[data-action=choose-manual-self-handling] input[type=checkbox]').click()");
      await browser.waitFor("Boolean(document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select option[value=PILOT_IT]'))&&!document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select').matches(':disabled')");
      assert.equal(await browser.evaluate("document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select').value"),'','one actual group still requires an explicit choice');
      await browser.waitFor("document.activeElement?.getAttribute('aria-label')==='本人处理组'");
      assert.deepEqual(await browser.evaluate(positions),beforeSwitch,'self handling adds a separate group field without moving the first two rows');
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').value"),'切换时保留');
      await fill(browser,'联系方式','人工内线8822');await fill(browser,'故障位置','门诊');
      const send=async()=>{
        for(const type of ['keyDown','keyUp'])await browser?.command('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
      };
      await browser.evaluate("document.querySelector('[aria-label=故障描述]').focus()");
      await send();
      await browser.waitFor("document.activeElement?.ariaLabel==='本人处理组'&&document.querySelector('#manual-error-team')?.checkVisibility()");
      assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-self-handling]').getAttribute('aria-keyshortcuts')"),'Control+Enter');
      await fill(browser,'故障位置','');
      await fill(browser,'报修人姓名','');
      await browser.command('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false});
      await browser.evaluate("(()=>{const e=document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,'PILOT_IT');e.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await browser.waitFor("document.querySelector('[data-action=submit-manual-self-handling]')?.disabled===false");
      await browser.evaluate("document.querySelector('[data-action=submit-manual-self-handling]').click()");
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.getAttribute('aria-invalid')==='true'");
      assert.equal(await browser.evaluate("document.activeElement?.getAttribute('aria-label')"),'报修人姓名');
      assert.equal(await browser.evaluate("document.querySelector('[aria-label=报修人姓名]').closest('label').innerText.includes('请填写报修人姓名')"),true);
      await fill(browser,'报修人姓名','T19 合成电话报修人');await fill(browser,'联系方式','合成人工联系内线9919');await fill(browser,'故障描述','T19 browser original intent：打印机无法打印');
      await browser.evaluate("document.querySelector('[aria-label=\"位置暂不清楚\"]').click()");
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      assert.equal(await browser.evaluate(`(()=>{
        const bar=document.querySelector('.manual-report-controls'),status=bar.querySelector('[data-manual-report-draft-status]').getBoundingClientRect(),primary=bar.querySelector('[type=submit]').getBoundingClientRect();
        return status.width>0&&status.right<primary.left&&bar.querySelectorAll('[data-tone=primary]').length===1;
      })()`),true);
      await fill(browser,'报修人姓名','T19 返回后继续录入');
      assert.equal(await browser.evaluate("window.dispatchEvent(new Event('beforeunload',{cancelable:true}))"),true);
      await browser.evaluate("document.querySelector('[data-action=return-workbench]').click()");
      await browser.waitFor("Boolean(document.querySelector('[data-action=new-report]'))");
      await browser.evaluate("history.back()");
      await browser.waitFor("document.querySelector('[aria-label=报修人姓名]')?.value==='T19 返回后继续录入'&&document.querySelector('[data-action=submit-manual-self-handling]')?.disabled===false");
      assert.equal(await browser.evaluate("document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select').value"),'PILOT_IT');
      await fill(browser,'报修人姓名','T19 合成电话报修人');
      await browser.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
      await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:trace});
      const before=await browser.evaluate('performance.timeOrigin');await browser.command('Page.reload');
      await browser.waitFor(`performance.timeOrigin!==${before}&&document.querySelector('[aria-label="故障描述"]')?.value==='T19 browser original intent：打印机无法打印'`);
      await browser.waitFor("document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select')?.value==='PILOT_IT'&&!document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select').matches(':disabled')");
      assert.equal(await browser.evaluate("document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select').value"),'PILOT_IT');
      assert.equal(await browser.evaluate('globalThis.__t19Posts.length'),0);
      const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);const screenshots:{file:string;width:number;height:number;sha256:string}[]=[];
      for(const width of [900,1920]){
        await browser.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
        assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth'),true);
        const image=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,'new-detail-'+width+'.png');await writeFile(file,image);screenshots.push({file,width:image.readUInt32BE(16),height:image.readUInt32BE(20),sha256:createHash('sha256').update(image).digest('hex')});
      }
      await browser.evaluate("document.querySelector('[aria-label=故障描述]').focus()");
      await send();
      await browser.waitFor("document.querySelector('[data-manual-report-result][data-outcome=started]')?.textContent.includes('已受理并开始处理')");
      const posts=await browser.evaluate('globalThis.__t19Posts');assert.ok(Array.isArray(posts));assert.equal(posts.length,1);const post=object(posts[0]),command=object(post.body);assert.equal(post.path,'/api/workbench/reports/take-and-start');assert.equal(command.resolver_team_id,'PILOT_IT');assert.equal(object(command.reporter).verification,'UNVERIFIED');
      const cookie=cookies[0];assert.ok(cookie);const receiptResponse=await fetch(backendOrigin+'/api/workbench/reports/commands/'+text(command.client_command_id),{headers:{cookie}});assert.equal(receiptResponse.status,200);
      const result=object(object(await receiptResponse.json()).result),ticket=object(result.ticket);assert.equal(ticket.status,'IN_PROGRESS');assert.equal(result.review,null);
      const detail=await fetch(backendOrigin+'/api/tickets/'+text(ticket.id),{headers:{cookie}});assert.equal(detail.status,200);const actual=object(await detail.json());assert.equal(actual.assignee_id,principals[0]?.id);assert.equal(actual.version,3);
      console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',manual_report_self_handling:true,screenshots}));
    }catch(failure){error=failure;try{console.log('T19_FORM_DIAGNOSTIC '+JSON.stringify(browser?await browser.evaluate('({text:document.body.innerText,posts:globalThis.__t19Posts,fields:[...document.querySelectorAll("input,textarea,select")].map(e=>({label:e.getAttribute("aria-label"),value:e.value,disabled:e.matches(":disabled")}))})'):{}));}catch(diagnosticFailure){error=new AggregateError([error,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
  },{workbenchManualReportsEnabled:true,ticketSelfHandlingEnabled:true,workbenchDraftRecoveryEnabled:true,realWorkbenchAuthentication:true});
});

test('MVP preserves an onsite report when immediate handling requires review and offers one explicit fallback without another POST',async()=>{
 await withWeb01Fixture(async(f:Fixture&{pool:PostgresPool})=>{
  let browser:Browser|undefined,primary:unknown;
  const counts=async()=>(await f.pool.query('SELECT (SELECT count(*)::int FROM intake.service_intake) AS intakes,(SELECT count(*)::int FROM pilot_ticket.ticket) AS tickets')).rows;
  try{
   browser=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new?handling=self',width:1280,height:900,cookies:f.browserCookies,certificateSpki:f.certificateSpki});assert.ok(browser);
   await browser.waitFor("document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select option[value=PILOT_IT]')&&!document.querySelector('.workbench-select[data-field-label=\"本人处理组\"] select').matches(':disabled')");
   await browser.evaluate("(()=>{for(const [label,value]of [['本人处理组','PILOT_IT'],['报修来源','ON_SITE']]){const s=document.querySelector('.workbench-select[data-field-label=\"'+label+'\"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,value);s.dispatchEvent(new Event('change',{bubbles:true}));}})()");
   const description='【自动化闭环D-现场】诊室电脑无法开机，电源灯不亮。信息科已到场核实，合成验收数据。';
   await fill(browser,'报修人姓名','合成现场报修人');await fill(browser,'联系方式','合成内线9004');await fill(browser,'故障描述',description);await fill(browser,'故障位置','合成诊室103');
   const before=await counts();await browser.evaluate(trace);await browser.evaluate("document.querySelector('[data-action=submit-manual-self-handling]').click()");
   await browser.waitFor("document.querySelector('[data-toast-source=manual-report]')?.textContent.includes('此报修需要先复核')");assert.deepEqual(await counts(),before);
   await browser.evaluate("document.querySelector('[data-action=manual-report-review-fallback]').click()");
   await browser.waitFor("Boolean(document.querySelector('[data-action=submit-manual-report]'))");
   assert.equal(await browser.evaluate("document.querySelector('[aria-label=\"故障描述\"]').value"),description);assert.equal(await browser.evaluate("document.querySelector('.workbench-select[data-field-label=\"报修来源\"] select').value"),'ON_SITE');assert.equal(await browser.evaluate('globalThis.__t19Posts.length'),1,'fallback preserves input without admitting another report');
   await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
   await browser.waitFor("Boolean(document.querySelector('[data-action=open-admitted-report]'))");assert.equal(await browser.evaluate('globalThis.__t19Posts.length'),2);assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-manual-report-draft-status]'))"),false);
  }catch(error){primary=error;}
  await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],primary);
 },{workbenchManualReportsEnabled:true,ticketSelfHandlingEnabled:true,workbenchDraftRecoveryEnabled:false,realWorkbenchAuthentication:true});
});
