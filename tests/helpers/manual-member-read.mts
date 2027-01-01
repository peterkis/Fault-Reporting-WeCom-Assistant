import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {transactionP2016,textHashP2016} from '../../app/server/src/p2-016-domain-contracts.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {withT43Fixture,object,rows,text,type T43Fixture} from './t43-full-service-fixture.mjs';
import {chooseReporter} from './t43-manual-directory.mjs';
import {get,start,complete} from './t43-service-actions.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './p2-006-browser-harness.mjs';

const reports='/api/yixiaoxiu/my-reports',tickets='/api/reporter/tickets/';
function safe(value:unknown){
  const raw=JSON.stringify(value);
  for(const marker of ['PRIVATE_MRD16','INTERNAL_MRD16','manual_reporter_verification','member_id','selection_ref',
    'binding_proof','profile_at_report','scopeHash','t43-open-','synthetic-A','张明','李华','1380000','员工内部']){
    assert.equal(raw.includes(marker),false,'internal material must not be published');
  }
}

async function browserCheck(f:T43Fixture,ref:string,appOnly:boolean){
  const cookies=[...f.member.cookies].filter(([,value])=>value).map(([name,value])=>({name,value,url:f.origin+'/',secure:true}));
  const browser=await launchSystemBrowser({url:f.origin+'/wecom/yixiaoxiu/#/reports',width:390,height:844,
    certificateSpki:f.certificateSpki,cookies,language:'zh-CN'});
  assert.ok(browser);
  const image=async(label:string)=>{
    const root=process.env.MRD16_EVIDENCE;
    if(root)await writeFile(join(root,(appOnly?'openid':'delegated')+'-'+label+'.png'),Buffer.from(await browser.screenshot(),'base64'));
  };
  let failure:unknown;
  try{
    await browser.command('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 Android wxwork/4.1 Language/zh_CN ColorScheme/Light'});
    await browser.command('Page.reload',{ignoreCache:true});
    await browser.waitFor("document.querySelector('#source-filter')&&document.querySelectorAll('.report-card').length>=2");
    await browser.evaluate(`(()=>{const filter=document.querySelector('#source-filter');filter.value='MANUAL';filter.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await browser.waitFor(`location.hash.includes('source=MANUAL')&&document.querySelectorAll('.report-card').length===2&&document.body.innerText.includes('电话代录')&&document.body.innerText.includes('现场代录')`);
    const home=await browser.evaluate(`fetch('/api/yixiaoxiu/h5/entry?view=home',{headers:{accept:'application/vnd.yixiaoxiu.v2+json'}}).then(r=>r.json())`);
    assert.ok(rows(object(object(home).data).recent_reports).some(row=>row.ref===ref));
    assert.equal(await browser.evaluate(`fetch('/api/yixiaoxiu/department-reports',{headers:{accept:'application/vnd.yixiaoxiu.v2+json'}}).then(r=>r.status)`),403);
    const filtered=await browser.evaluate(`fetch('/api/yixiaoxiu/my-reports?source=MANUAL&status=COMPLETED',{headers:{accept:'application/vnd.yixiaoxiu.v2+json'}}).then(r=>r.json())`);
    assert.deepEqual(rows(object(filtered).items).map(row=>row.ref),[ref]);
    assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
    safe(await browser.evaluate('document.querySelector(".report-list").innerText'));
    await image('reports');
    const path='/wecom/yixiaoxiu/tickets/'+ref;
    await browser.evaluate(`document.querySelector('a[href="${path}"]').click()`);
    await browser.waitFor(`location.pathname==='${path}'&&!!document.querySelector('#ticket:not([hidden])')&&document.querySelector('#timeline')?.children.length>0`);
    const detail=await browser.evaluate('document.querySelector("#ticket").innerText');
    safe(detail);assert.match(text(detail),/电话代录/u);assert.match(text(detail),/合成设备已恢复/u);
    assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
    await image('detail');
    const other=f.members[1];assert.ok(other);
    const replacement=[...other.cookies].filter(([,value])=>value).map(([name,value])=>({name,value,url:f.origin+'/',secure:true}));
    await browser.command('Network.setCookies',{cookies:replacement});
    await browser.evaluate("document.querySelector('#refresh').click()");
    await browser.waitFor("document.querySelector('#ticket').hidden&&!document.querySelector('#number').textContent&&!document.querySelector('#timeline').children.length");
    await image('switched');
  }catch(error){failure=error;await image('failure');}
  await closeBrowserTestResources([async()=>{
    await browser.close();assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});
  }],failure);
}

async function revokeDuringRead(f:T43Fixture,ref:string){
  const directory=f.directory,person=directory?.people[0];assert.ok(directory&&person);
  const blocker=await f.pool.connect();
  let pending:ReturnType<typeof f.member.get>|undefined,observed=false;
  try{
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE pilot_ticket.reporter_access_event IN SHARE MODE');
    pending=f.member.get(tickets+ref+'/timeline');
    void pending.catch(()=>undefined);
    const deadline=Date.now()+1600;
    do{
      const held=await blocker.query(`SELECT 1 FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND relation='pilot_ticket.reporter_access_event'::regclass AND mode='RowExclusiveLock' AND NOT granted`);
      if(held.rowCount){observed=true;break;}
      await delay(10);
    }while(Date.now()<deadline);
    if(observed){person.active=false;await directory.replaceBindings();}
  }finally{await blocker.query('ROLLBACK');blocker.release();}
  const result=await pending;
  assert.ok(observed,'the real timeline audit must be waiting');
  assert.ok(result&&[403,404].includes(result.status),'timeline wait must deny after revocation: '+result?.status);
  assert.equal(result.raw.includes('合成设备已恢复'),false);
  const direct=await f.member.get(tickets+ref);assert.ok([403,404].includes(direct.status));
  const page=await f.member.get(reports);
  assert.ok(page.status===403||page.status===200&&rows(page.body.items).every(item=>item.kind!=='MANUAL_TICKET'));
}

export async function exerciseManualMemberReads(appOnly:boolean){
  await withT43Fixture(async f=>{
    const admin=f.staff[0],other=f.members[1];assert.ok(admin&&other&&f.directory);
    const first=await chooseReporter(admin);
    assert.equal(first.member.message_reachability,'UNREACHABLE');
    async function admit(source:'PHONE'|'ON_SITE'){
      const response=await f.staff[0]?.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),
        source,description:'PRIVATE_MRD16 合成打印机无法打印，请协助处理。',location:{text:'PRIVATE_MRD16',unknown:false},reporter:first.reporter});
      assert.ok(response);assert.equal(response.status,202);
      const intake=await f.intake(text(response.body.intake_id));assert.ok(intake.ticketId);
      return intake;
    }
    const phone=await admit('PHONE');
    await f.manualReport('手填报修，合成打印机无法打印');
    const site=await admit('ON_SITE');
    const web=await f.webReport('合成网页报修，工作站无法联网，请协助处理。');
    const ticket=await start(f,phone);
    await complete(admin,ticket,'INTERNAL_MRD16 员工内部处理记录');
    const list=await get(f.member,reports),items=rows(list.items);
    safe(list);assert.equal(items.length,3);
    const original=items.find(item=>item.manual_source==='PHONE');
    assert.ok(original);assert.equal(original.kind,'MANUAL_TICKET');
    assert.equal(object(original.ticket).ticket_no,ticket.ticket_no);assert.equal(original.safe_summary,null);
    assert.equal(items.filter(i=>i.manual_source==='ON_SITE').length,1);
    assert.equal(items.find(i=>i.kind==='WEB_REQUEST')?.ref,web.requestRef);
    assert.equal(rows((await get(f.member,reports+'?source=MANUAL')).items).length,2);
    assert.equal(rows((await get(f.member,reports+'?source=WEB')).items).length,1);
    assert.equal(rows((await get(f.member,reports+'?source=BOT')).items).length,0);
    assert.equal(rows((await get(other,reports)).items).length,0);
    const manualPage=await get(f.member,reports+'?source=MANUAL&limit=1');
    const manualNext=reports+'?source=MANUAL&limit=1&cursor='+encodeURIComponent(text(manualPage.next_cursor));
    const pageRefs:string[]=[];
    let page=await get(f.member,reports+'?limit=1');
    for(let n=0;n<3;n++){
      const list=rows(page.items);assert.equal(list.length,1);pageRefs.push(text(list[0]?.ref));
      if(n===2){assert.equal(page.next_cursor,null);break;}
      const path=reports+'?limit=1&cursor='+encodeURIComponent(text(page.next_cursor));
      assert.equal((await other.get(path)).status,400);
      page=await get(f.member,path);
    }
    assert.deepEqual(pageRefs,items.map(item=>item.ref));
    const ref=text(original.ref),detail=await get(f.member,tickets+ref);
    safe(detail);assert.equal(detail.manual_source,'PHONE');assert.equal(detail.feedback_context,undefined);
    assert.equal(detail.ticket_no,ticket.ticket_no);
    const timeline=await get(f.member,tickets+ref+'/timeline');
    safe(timeline);assert.match(JSON.stringify(timeline),/合成设备已恢复/u);
    const next=await get(f.member,tickets+ref+'/timeline?limit=1');
    assert.ok(next.next_cursor);const continuation=tickets+ref+'/timeline?cursor='+encodeURIComponent(text(next.next_cursor));
    safe(await get(f.member,continuation));
    for(const path of [tickets+ref,tickets+ref+'/timeline',continuation]){
      const denied=await other.get(path);assert.equal(denied.status,404);safe(denied.body);
    }
    assert.equal((await f.member.get('/api/yixiaoxiu/requests/'+ref)).status,404);
    const write=await f.member.post('/api/yixiaoxiu/requests/'+ref+'/supplements',
      {schema_version:1,client_command_id:randomUUID(),expected_input_revision:'1',text:'该写入不能成为网页补充'});
    assert.ok([403,404].includes(write.status),'read permission must not grant a Web supplement');
    assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.reporter_public_ref WHERE ticket_id=ANY($1::uuid[])',[[phone.ticketId,site.ticketId]])).rowCount,0);
    assert.equal(f.senderCalls.length,0);
    await browserCheck(f,ref,appOnly);
    const staff=f.principals[0],ticketId=site.ticketId,person=f.directory.people[0];
    assert.ok(staff&&ticketId&&person);
    const siteRef=text(items.find(item=>item.manual_source==='ON_SITE')?.ref);
    const scope=(await f.pool.query<{owner:string;journey:string}>(`SELECT c.owner_hash AS owner,j.id::text AS journey
      FROM workbench_reporter.manual_report_contact c JOIN intake.contact_journey j ON j.origin_intake_id=c.intake_id
      WHERE j.linked_ticket_id=$1`,[ticketId])).rows[0];
    const settings=f.directory.options.selection;assert.ok(scope&&settings);
    const app=settings.notifications.authority;
    const binding=textHashP2016(JSON.stringify(['WECOM_APP',app.channelAccountId,app.sourceCorpScope,app.sourceAppScope,
      scope.owner,appOnly?person.openUserId:person.memberUserId]));
    // Materialize the original recipient's card locator with the same service
    // used by round notifications. No delivery is attempted by this test.
    const card=await transactionP2016(f.pool,transaction=>f.runtime.reporterAccess.ensurePublicRefInTransaction({
      transaction,ticketId,reporterBindingHash:binding,journeyId:scope.journey}));
    assert.notEqual(card.public_ref,siteRef);
    for(const locator of [card.public_ref,siteRef]){
      assert.equal((await get(f.member,tickets+locator)).manual_source,'ON_SITE');
      assert.equal((await other.get(tickets+locator)).status,404);
      safe(await get(f.member,tickets+locator+'/timeline'));
    }
    const afterCard=rows((await get(f.member,reports+'?source=MANUAL')).items);
    assert.equal(afterCard.length,2);assert.equal(afterCard.filter(row=>row.ref===card.public_ref).length,1);
    await transactionP2016(f.pool,transaction=>f.runtime.reporterAccess.revokeInTransaction({transaction,ticketId,actorPrincipalId:staff}));
    for(const locator of [card.public_ref,siteRef])assert.equal((await f.member.get(tickets+locator)).status,404);
    const employee=person.employee;
    person.employee='other-employee';await f.directory.publish();
    assert.equal((await f.member.get(tickets+ref)).status,404);
    assert.equal(rows((await get(f.member,reports+'?source=MANUAL')).items).length,0);
    assert.equal(rows((await get(f.member,manualNext)).items).length,0);
    person.employee=employee;person.phone='';await f.directory.publish();
    assert.equal((await get(f.member,tickets+ref)).manual_source,'PHONE');
    await revokeDuringRead(f,ref);
  },{reporterDirectory:true,manualMemberH5:true,appOnly});
}
