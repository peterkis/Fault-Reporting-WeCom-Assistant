// SOURCE_READY_NOT_RUN. Two consumers of the existing authorized encrypted draft
// protocol: unsubmitted selection intent and one genuinely committed unknown POST.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {chooseWorkbenchSelect,clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {createP2016Runtime,type P2016EnabledRuntime} from '../app/server/src/p2-016-runtime.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;pool:PostgresPool;principals:{id:string}[];outsider:{id:string};runtime:P2016EnabledRuntime;
  certificateSpki?:string;browserCookies:{name:string;value:string;url:string}[]}
function isObject(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function object(value:unknown):Record<string,unknown>{if(!isObject(value))assert.fail('object required');return value;}
function string(value:unknown):string{if(typeof value!=='string'||!value)assert.fail('nonempty string required');return value;}
async function image(browser:Browser,evidence:string,name:string){await writeFile(join(evidence,name),Buffer.from(await browser.screenshot(),'base64'));}
async function archiveFailureImage(browser:Browser,stage:string){
  const bytes=Buffer.from(await browser.screenshot(),'base64'),width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);const file=join(directory,'new-detail-900.png');await writeFile(file,bytes);
  console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',scenario:'T18_SELECTION_FLAG_OFF_RESTART_FAILURE',stage,
    screenshots:[{file,width,height,sha256:createHash('sha256').update(bytes).digest('hex')}]}));
}
async function fill(browser:Browser,label:string,value:string){
  if(label==='报修来源'){await chooseWorkbenchSelect(browser,'[data-field-label="报修来源"]',value);return;}
  await browser.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify('[aria-label="'+label+'"]')});if(!input)throw Error('T18_RECOVERY_FIELD_MISSING');
    const kind=input instanceof HTMLTextAreaElement?HTMLTextAreaElement:input instanceof HTMLSelectElement?HTMLSelectElement:HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event(kind===HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
test('MRD-23 restores a verified relationship and the exact team without a second source read', {timeout:180000},()=>withT43Fixture(async f=>{
  const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new',cookies:f.browserCookies,
    certificateSpki:f.certificateSpki,width:980,height:820});
  assert.ok(browser&&f.directory);
  const roster=f.directory;
  const root=await mkdtemp(join(tmpdir(),'mrd23-'));
  let stage='selection';
  const click=(action:string)=>clickWorkbenchControl(browser,'[data-action="'+action+'"]');
  const field=(label:string)=>browser.evaluate(`document.querySelector('[aria-label="${label}"]')?.value`);
  const group='.workbench-select[data-field-label="本人处理组"]';
  const verified="document.querySelector('[data-reporter-state=verified] [data-gender=FEMALE]')";
  const ready="document.querySelector('[data-manual-report-draft-status]')?.textContent";
  const reloadForm=async()=>{
    const before=await browser.evaluate('performance.timeOrigin');
    await browser.command('Page.reload');
    await browser.waitFor(`performance.timeOrigin!==${before}&&document.readyState==='complete'`);
  };
  const assertRestoredReads=async()=>{
    // Only the two local permission-scoped lookups. No search, member
    // detail, duplicate recent list or admission when a team query resolves.
    await browser.waitFor("globalThis.__mrdReads.includes('recent-tickets')");
    assert.deepEqual(await browser.evaluate('globalThis.__mrdReads'),['draft-access','recent-tickets']);
  };
  const script=`(()=>{
    const raw=fetch;globalThis.__mrdReads=[];
    globalThis.fetch=(path,options)=>{
      if(String(path).includes('/reporter-directory/')||String(path).endsWith('/reports')||String(path).endsWith('/take-and-start'))
        globalThis.__mrdReads.push(String(path).split('/').at(-1));
      return raw(path,options);
    };
  })()`;
  try{
    await browser.waitFor("document.querySelector('[data-manual-reporter-name]')?.getAttribute('role')==='combobox'&&!document.querySelector('[data-manual-reporter-name]').matches(':disabled')");
    await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:script});
    await clickWorkbenchControl(browser,'[data-manual-reporter-name]');
    await browser.command('Input.insertText',{text:'zm'});
    await browser.waitFor("document.querySelectorAll('.reporter-suggestions [role=option]').length===2");
    await clickWorkbenchControl(browser,'.reporter-suggestions [role=option]');
    await browser.waitFor("!!"+verified);
    assert.equal(await field('联系方式'),'13800000011');
    const relationship=await field('报修人科室');
    const proofTime=await browser.evaluate("document.querySelector('[data-reporter-verification-time]').title");
    const details=roster.state.detailCalls;
    await fill(browser,'报修来源','ON_SITE');await fill(browser,'联系方式','7788');
    await fill(browser,'报修人科室','临时值班点');await fill(browser,'故障位置','合成一楼');
    await fill(browser,'故障描述','第一次输入');
    await browser.waitFor(ready+".includes('草稿已保存')");
    stage='fast return';
    await fill(browser,'故障描述','最后一次尚未防抖的输入');
    await browser.evaluate("document.querySelector('[data-action=return-workbench]').click()");
    await click('new-report');await browser.waitFor("!!"+verified);
    assert.equal(await field('故障描述'),'最后一次尚未防抖的输入');
    assert.equal(await field('联系方式'),'7788');
    stage='interrupted transfer';
    await browser.evaluate(`(()=>{
      const raw=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(value,...args){
        if(this.name==='drafts'&&value.purpose==='manual-report-self-handling'){
          IDBObjectStore.prototype.put=raw;globalThis.__stoppedTransfer=true;
          throw new DOMException('full','QuotaExceededError');
        }
        return raw.call(this,value,...args);
      };
    })()`);
    await click('choose-manual-self-handling');
    await browser.waitFor("globalThis.__stoppedTransfer&&document.querySelector('[data-action=submit-manual-report]')?.disabled===false");
    await reloadForm();await browser.waitFor("!!"+verified);
    assert.equal(await field('报修人科室'),'临时值班点');
    stage='mode switch';
    await click('choose-manual-self-handling');
    await browser.waitFor(`document.querySelector('${group} select option[value=PILOT_IT]')&&!document.querySelector('${group} select').matches(':disabled')&&!!${verified}`);
    await chooseWorkbenchSelect(browser,group,'PILOT_IT');
    await browser.waitFor(ready+".includes('草稿已保存')");
    await click('choose-manual-self-handling');
    await browser.waitFor("!!document.querySelector('[data-action=submit-manual-report]')&&!!"+verified);
    assert.equal(await browser.evaluate("document.querySelector('[data-action=show-manual-drafts]').innerText.includes('1')"),true);
    await click('choose-manual-self-handling');
    await browser.waitFor(`document.querySelector('${group} select')?.value==='PILOT_IT'&&!!${verified}`);
    stage='expired proof';
    await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:"(()=>{const now=Date.now;Date.now=()=>now()+301000;})()"});
    await reloadForm();
    await browser.waitFor(`document.querySelector('${group} select')?.value==='PILOT_IT'&&!!${verified}`);
    assert.equal(await field('报修人姓名'),'张明');assert.equal(await field('联系方式'),'7788');
    assert.equal(await field('故障位置'),'合成一楼');assert.equal(await field('报修人科室'),'临时值班点');
    assert.equal(await field('故障描述'),'最后一次尚未防抖的输入');
    assert.equal(await browser.evaluate("document.querySelector('[data-reporter-verification-time]').title"),proofTime);
    assert.equal(await browser.evaluate("document.querySelector('[data-reporter-state=verified]').textContent.includes("+JSON.stringify(relationship)+")"),true);
    assert.equal(await browser.evaluate("document.querySelector('[data-field-label=报修来源] select').value"),'ON_SITE');
    await assertRestoredReads();
    await image(browser,root,'restored.png');
    await click('show-manual-drafts');
    await browser.waitFor("!!document.querySelector('.manual-draft-row [data-gender=FEMALE]')");
    await image(browser,root,'preview.png');
    assert.equal(roster.state.detailCalls,details);
    stage='lost team';
    await f.pool.query("INSERT INTO pilot_ticket.resolver_team(team_id,display_name,is_active) VALUES ('OTHER_T341','合成替代组',true)");
    await f.pool.query("INSERT INTO pilot_ticket.pilot_team_member(principal_id,team_id) VALUES($1,'OTHER_T341')",[f.principals[0]]);
    await f.pool.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id='PILOT_IT'",[f.principals[0]]);
    await reloadForm();
    await browser.waitFor(`document.querySelector('[data-original-team-unavailable]')&&document.querySelector('${group} select')?.value===''&&!!${verified}`);
    assert.equal(await field('联系方式'),'7788');
    await click('submit-manual-self-handling');
    await browser.waitFor("!!document.querySelector('#manual-error-team')&&document.activeElement?.getAttribute('aria-label')==='本人处理组'");
    await assertRestoredReads();
    await image(browser,root,'lost-team.png');
    await browser.waitFor(ready+".includes('草稿已保存')");
    stage='revoke selection';
    await roster.grant(false);
    await reloadForm();
    await browser.waitFor("document.querySelector('[data-reporter-state=failed]')&&document.querySelector('[aria-label=故障描述]')?.value==='最后一次尚未防抖的输入'");
    assert.equal(await field('报修人姓名'),'');
    assert.equal(await field('联系方式'),'7788');
    assert.equal(await browser.evaluate("!!document.querySelector('[data-reporter-verification-time]')"),false);
    assert.equal(await browser.evaluate("document.querySelector('[data-action=submit-manual-self-handling]').disabled"),true);
    assert.equal(roster.state.detailCalls,details);
    assert.deepEqual(await browser.evaluate('globalThis.__mrdReads'),['draft-access']);
    await image(browser,root,'no-access.png');
    stage='manual fallback from directory';
    await roster.grant();
    await click('new-manual-draft');
    await browser.waitFor("!!document.querySelector('[data-action=submit-manual-report]')&&!document.querySelector('[data-manual-reporter-name]').matches(':disabled')");
    await clickWorkbenchControl(browser,'[data-manual-reporter-name]');
    await browser.command('Input.insertText',{text:'zm'});
    await browser.waitFor("document.querySelectorAll('.reporter-suggestions [role=option]').length===2");
    await clickWorkbenchControl(browser,'.reporter-suggestions [role=option]');
    await browser.waitFor("!!"+verified);
    await click('manual-reporter-fallback');
    await fill(browser,'故障描述','本单保留的说明');
    await browser.waitFor(ready+".includes('草稿已保存')");
    assert.equal(await field('联系方式'),'13800000011');
    const previous=roster.state.detailCalls;
    await roster.grant(false);
    await reloadForm();
    await browser.waitFor("document.querySelector('[aria-label=故障描述]')?.value==='本单保留的说明'");
    assert.deepEqual([await field('报修人姓名'),await field('报修人科室'),await field('联系方式')],['','','']);
    assert.equal(roster.state.detailCalls,previous);
    assert.deepEqual(await browser.evaluate('globalThis.__mrdReads'),['draft-access']);
    assert.equal((await f.pool.query("SELECT 1 FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT'")).rowCount,0);
    console.log('MRD23_BROWSER',root);
  }catch(error){
    console.log('MRD23_STAGE',stage,root);
    await image(browser,root,'failure.png').catch(()=>{});
    throw error;
  }finally{await browser.close();}
},{reporterDirectory:true}));

test('verified drafts retain a separately filled local callback and recheck both grants on restore',{timeout:150000},()=>withT43Fixture(async f=>{
  const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new',cookies:f.browserCookies,
    certificateSpki:f.certificateSpki,width:980,height:820});
  assert.ok(browser&&f.directory);
  const roster=f.directory;
  const ready="document.querySelector('[data-manual-report-draft-status]')?.textContent";
  const verified="document.querySelector('[data-reporter-state=verified]')";
  const field=(label:string)=>browser.evaluate(`document.querySelector('[aria-label="${label}"]')?.value`);
  const reopen=async()=>{
    await browser.waitFor(ready+"?.includes('草稿已保存')");
    const previous=await browser.evaluate('performance.timeOrigin');
    await browser.command('Page.reload');
    await browser.waitFor(`performance.timeOrigin!==${previous}&&document.readyState==='complete'`);
    await browser.waitFor("document.querySelector('[aria-label=故障描述]')?.value==='保留这条故障描述'");
  };
  try{
    await browser.waitFor("document.querySelector('[data-manual-reporter-name]')?.matches('[role=combobox]:enabled')");
    await browser.command('Page.enable');
    await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const send=window.fetch;window.checks=[];
      window.fetch=async(path,init)=>{
        if(String(path).endsWith('/reporter-directory/contact'))window.checks.push(JSON.parse(init.body).mode);
        if(String(path).endsWith('/reporter-directory/draft-access'))window.checks.push('proof');
        return send(path,init);
      }
    })()`});
    await clickWorkbenchControl(browser,'[data-manual-reporter-name]');
    await browser.command('Input.insertText',{text:'zm'});
    await browser.waitFor("document.querySelectorAll('.reporter-suggestions [role=option]').length===2");
    await clickWorkbenchControl(browser,'.reporter-suggestions [role=option]');
    await browser.waitFor(verified+"&&document.querySelector('[aria-label=联系方式]').value==='13800000011'");
    await fill(browser,'故障描述','保留这条故障描述');
    const department=await field('报修人科室');
    const calls=roster.state.memberCalls;
    await reopen();
    assert.equal(await browser.evaluate('!!'+verified),true);
    assert.equal(await field('联系方式'),'13800000011');
    assert.equal(await field('报修人科室'),department);
    assert.deepEqual(await browser.evaluate('window.checks.sort()'),['draft','proof']);
    assert.equal(roster.state.memberCalls,calls);
    await clickWorkbenchControl(browser,'[data-action=manual-reporter-fallback]');
    await browser.waitFor("!!document.querySelector('[data-reporter-state=manual]')");
    await fill(browser,'故障位置','合成位置');
    await reopen();
    assert.equal(await field('联系方式'),'13800000011');
    assert.deepEqual(await browser.evaluate('window.checks.sort()'),['draft','proof']);
    await roster.grant(false);
    await browser.command('Page.reload');
    await browser.waitFor("document.querySelector('[aria-label=故障描述]')?.value==='保留这条故障描述'&&document.querySelector('[aria-label=联系方式]')?.value===''");
    assert.equal(await field('报修人姓名'),'');
    assert.equal((await f.pool.query("SELECT 1 FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT'")).rowCount,0);
  }finally{await browser.close();}
},{reporterDirectory:true,localContacts:'verified'}));

test('automatic identity notice distinguishes verified only and approved messaging without losing the callback',{timeout:150000},()=>withT43Fixture(async f=>{
  const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new',cookies:f.browserCookies,
    certificateSpki:f.certificateSpki,width:980,height:820});
  assert.ok(browser&&f.directory);
  try{
    const choose=async(label:string)=>{
      await browser.waitFor("document.querySelector('[data-manual-reporter-name]')?.matches('[role=combobox]:enabled')");
      await clickWorkbenchControl(browser,'[data-manual-reporter-name]');
      await browser.evaluate("document.querySelector('[data-manual-reporter-name]').select()");
      await browser.command('Input.insertText',{text:'zm'});
      await browser.waitFor("document.querySelectorAll('.reporter-suggestions [role=option]').length===2");
      await clickWorkbenchControl(browser,'.reporter-suggestions [role=option]');
      await browser.waitFor("document.querySelector('[data-reporter-state=verified]')?.textContent.includes("+JSON.stringify(label)+")&&document.querySelector('[aria-label=联系方式]').value==='13800000011'");
    };
    await choose('需人工联系');
    await f.directory.authorize();
    await clickWorkbenchControl(browser,'[data-action=manual-reporter-fallback]');
    await browser.waitFor("!!document.querySelector('[data-reporter-state=manual]')");
    await clickWorkbenchControl(browser,'[data-action=manual-reporter-directory]');
    await choose('可自动通知');
  }finally{await browser.close();}
},{reporterDirectory:true,localContacts:'automatic',appOnly:true,manualMemberH5:true}));
