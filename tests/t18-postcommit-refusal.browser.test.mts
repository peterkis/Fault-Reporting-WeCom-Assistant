import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {launchSystemBrowser} from './helpers/p2-006-browser-harness.mjs';
import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';

test('V2 report reconciles a lost committed response after reload with the original UUID and no second POST',{timeout:150000},()=>withT43Fixture(async f=>{
 const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new',cookies:f.browserCookies,
   certificateSpki:f.certificateSpki,width:980,height:820});
 assert.ok(browser&&f.directory);
 const capture=`(()=>{
   const raw=fetch;globalThis.reconciled=[];globalThis.commands=[];
   globalThis.fetch=async(path,init)=>{
     const request=String(path),response=await raw(path,init);
     if(request.endsWith('/api/workbench/reports')&&init?.method==='POST'){
       const body=JSON.parse(init.body);
       globalThis.commands.push([body.client_command_id,body.schema_version,response.status]);
       await response.arrayBuffer();throw new TypeError('isolated lost acknowledgement');
     }
     if(request.includes('/reports/commands/'))globalThis.reconciled.push([request,response.status]);
     return response;
   };
 })()`;
 const action=(name:string)=>'[data-action="'+name+'"]';
 const check=action('check-manual-report-receipt');
 try{
  await browser.command('Page.enable');
  await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:capture});
  await browser.evaluate(capture);
  await browser.waitFor("document.querySelector('[data-manual-reporter-name]')?.matches(':enabled')");
  await clickWorkbenchControl(browser,'[data-manual-reporter-name]');
  await browser.command('Input.insertText',{text:'zm'});
  await browser.waitFor("document.querySelectorAll('.reporter-suggestions [role=option]').length===2");
  await clickWorkbenchControl(browser,'.reporter-suggestions [role=option]');
  await browser.waitFor("!!document.querySelector('[data-reporter-state=verified]')");
  for(const [label,text] of [['故障位置','合成一楼'],['故障描述','合成门诊打印机无法打印，请协助处理。']] as const){
   await clickWorkbenchControl(browser,'[aria-label="'+label+'"]');
   await browser.command('Input.insertText',{text});
  }
  await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.matches(':enabled')");
  await clickWorkbenchControl(browser,action('submit-manual-report'));
  await browser.waitFor("document.querySelector('[data-action=check-manual-report-receipt]')?.matches(':enabled')");
  const sent=await browser.evaluate('globalThis.commands');
  assert.ok(Array.isArray(sent)&&sent.length===1&&Array.isArray(sent[0]));
  const [uuid,version,status]=sent[0];assert.equal(version,2);assert.equal(status,202);
  const before=await browser.evaluate('performance.timeOrigin');await browser.command('Page.reload');
  await browser.waitFor("performance.timeOrigin!=="+before+"&&document.querySelector('[data-action=check-manual-report-receipt]')?.matches(':enabled')");
  await clickWorkbenchControl(browser,check);
  await browser.waitFor("globalThis.reconciled?.some(([p,s])=>p.endsWith('/reports/commands/"+uuid+"')&&s===200)");
  assert.deepEqual(await browser.evaluate('globalThis.commands'),[]);
  const result=await f.pool.query(`SELECT r.state FROM pilot_ticket.ticket_command_receipt r
    JOIN intake.service_intake i ON i.manual_command_receipt_id=r.id WHERE r.client_command_id=$1`,[uuid]);
  assert.deepEqual(result.rows,[{state:'COMMITTED'}]);
 }finally{await browser.close();}
},{reporterDirectory:true}));
