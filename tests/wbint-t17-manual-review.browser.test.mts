import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import {chooseWorkbenchSelect,clickWorkbenchControl,openWorkbenchUserMenu} from './helpers/heroui-workbench-controls.mjs';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;backendOrigin:string;pool:PostgresPool;principals:{id:string;display_name:string}[];certificateSpki:string;browserCookies:{name:string;value:string;url:string}[];cookies:string[]}
function object(value:unknown):Record<string,unknown>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function string(value:unknown):string{assert.equal(typeof value,'string');assert.ok(value);return value as string;}
async function counts(pool:PostgresPool){return (await pool.query(`SELECT
  (SELECT count(*)::integer FROM pilot_ticket.ticket) AS tickets,(SELECT count(*)::integer FROM channel.message_inbox) AS messages,
  (SELECT count(*)::integer FROM conversation.session) AS conversations,(SELECT count(*)::integer FROM communication.message) AS communications,
  (SELECT count(*)::integer FROM communication.outbox) AS outbox,(SELECT count(*)::integer FROM communication.delivery) AS deliveries,
  (SELECT count(*)::integer FROM notification.outbox) AS notifications,(SELECT count(*)::integer FROM notification.delivery) AS notification_deliveries`)).rows[0];}
test('a collapsed manual review does not leave an empty frame and still opens its authorized material',{timeout:120000},()=>withT43Fixture(async f=>{
  const report=await f.manualReport('合成复核：设备状态不明确。'),cookie=f.browserCookies[0];assert.ok(report.reviewId&&cookie);let browser:Browser|undefined,error:unknown;
  try{
    browser=await launchSystemBrowser({url:f.origin+'/workbench/app/items/review/'+report.reviewId,width:1280,height:900,cookies:[cookie],certificateSpki:f.certificateSpki});assert.ok(browser);
    await browser.waitFor("Boolean(document.querySelector('[data-review-workspace] .ds-step-workflow[hidden]'))&&Boolean(document.querySelector('[data-step-action=review]'))");
    assert.equal(await browser.evaluate("document.querySelector('[data-review-workspace]').getBoundingClientRect().height"),0,'the closed review has no empty frame');
    await clickWorkbenchControl(browser,'[data-step-action=review]');
    await browser.waitFor("document.querySelector('[data-review-manual-report]')?.checkVisibility()===true");
    assert.equal(await browser.evaluate("document.querySelector('[data-review-manual-report]').innerText.includes('合成内线9943')"),true,'authorized material remains available');
  }catch(failure){error=failure;}
  await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
},{syntheticDelivery:false}));

test('the actual production Review workspace reads an on-site unverified reporter separately from its authenticated operator and lawfully acknowledges without messaging or forced Ticket',async()=>{
  await withWeb01Fixture(async({origin,backendOrigin,pool,principals,certificateSpki,browserCookies,cookies}:Fixture)=>{
    const principal=principals[0];assert.ok(principal);let browser:Browser|undefined,error:unknown;const get=(path:string)=>fetch(backendOrigin+path,{headers:{cookie:cookies[0]}});
    const bootstrap=await get('/api/lifecycle/bootstrap');assert.equal(bootstrap.status,200);const csrf=string(object(await bootstrap.json()).csrf_token),before=await counts(pool);
    const command={schema_version:1,client_command_id:randomUUID(),source:'ON_SITE',description:'T17 real on-site Review：打印机情况不明',location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'T17 actual on-site reporter',contact:'现场人工联系1122',department:'合成现场科室'}};
    const admitted=await fetch(backendOrigin+'/api/workbench/reports',{method:'POST',headers:{cookie:cookies[0],origin,'content-type':'application/json','idempotency-key':command.client_command_id,'x-csrf-token':csrf},body:JSON.stringify(command)});
    assert.equal(admitted.status,202);const admission=object(await admitted.json());assert.equal(admission.ticket,null);assert.equal(admission.result_code,'NEEDS_DESCRIPTION');const reviewId=string(object(admission.review).id),intakeId=string(admission.intake_id);
    const original=await get('/api/manual-reviews/'+reviewId);assert.equal(original.status,200);const detail=object(await original.json());assert.equal(object(detail.material_basis).source_kind,'MANUAL');
    assert.equal(object(detail.manual_report).actor_principal_id,principal.id);assert.deepEqual(object(detail.manual_report).reporter,command.reporter);
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/items/review/'+reviewId+'?detail=page',width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("Boolean(document.querySelector('[data-review-original]'))&&Boolean(document.querySelector('[data-review-materials]'))");
      const material=string(await browser.evaluate("document.querySelector('[data-review-materials]').textContent"));assert.ok(material.includes('原始报修'));assert.equal(material.includes('manual:'+intakeId),false);assert.ok(material.includes(command.description));
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-review-manual-report]'))"),true);
      const source=string(await browser.evaluate("document.querySelector('[data-review-manual-report]').textContent"));for(const text of ['现场代录','资料由人工填写','按联系方式核实','不会自动通知',command.reporter.name,command.reporter.contact,command.reporter.department,'代录人：'+principal.display_name])assert.ok(source.includes(text),text);
      await browser.waitFor("document.querySelector('[data-review-draft-status]')?.textContent.includes('草稿仅在当前浏览器')");
      const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);const image=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,'new-detail-900.png');await writeFile(file,image);
      console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',manual_report_review:true,screenshots:[{file,width:image.readUInt32BE(16),height:image.readUInt32BE(20),sha256:createHash('sha256').update(image).digest('hex')}]}));
      await browser.evaluate("(()=>{globalThis.__t17ReviewPosts=[];const original=fetch;globalThis.fetch=(path,init)=>{if(init?.method==='POST')globalThis.__t17ReviewPosts.push({path:String(path),body:JSON.parse(init.body)});return original(path,init);};for(const [label,value] of [['复核结论','ACKNOWLEDGE'],['复核原因','ACKNOWLEDGED']]){const input=document.querySelector('.workbench-select[data-field-label=\"'+label+'\"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('change',{bubbles:true}));}})()");
      await browser.evaluate("document.querySelector('[data-action=submit-review]').click()");await browser.waitFor("document.querySelector('[data-review-result]')?.textContent.includes('已记录人工结论')");
      const posts=await browser.evaluate('globalThis.__t17ReviewPosts');assert.ok(Array.isArray(posts));assert.equal(posts.length,1);assert.equal(object(posts[0]).path,'/api/manual-reviews/'+reviewId+'/resolve');assert.equal(object(object(posts[0]).body).resolution_code,'ACKNOWLEDGE');
      const current=await get('/api/manual-reviews/'+reviewId);assert.equal(current.status,200);const resolved=object(await current.json());assert.equal(resolved.status,'RESOLVED');assert.deepEqual(resolved.safe_result,detail.safe_result);
      assert.deepEqual(await counts(pool),before);const intake=(await pool.query<{status:string;type:string;ticket:string|null}>('SELECT status,request_type AS type,pilot_ticket_id::text AS ticket FROM intake.service_intake WHERE id=$1::uuid',[intakeId])).rows[0];assert.deepEqual(intake,{status:'COMPLETED',type:'CHATTER',ticket:null});
    }catch(failure){error=failure;try{console.log('T17_MANUAL_REVIEW_BROWSER_DIAGNOSTIC '+JSON.stringify(browser?await browser.evaluate('({text:document.body.innerText,requests:globalThis.__t17ReviewPosts})'):{}));}catch(diagnosticFailure){error=new AggregateError([error,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
  },{workbenchManualReportsEnabled:true,workbenchManualReviewEnabled:true,workbenchDraftRecoveryEnabled:true,realWorkbenchAuthentication:true});
});

test('MRD-13 authorized Review shows callback and original department separately and confirms a single ticket',{timeout:120000},()=>withT43Fixture(async f=>{
  const operator=f.staff[2],reviewer=f.staff[0],roster=f.directory;
  assert.ok(operator&&reviewer&&roster);
  const {reporter,member}=await chooseReporter(operator);
  const admission=await operator.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),
    source:'PHONE',description:'合成复核：设备状态不明确。',location:{text:'门诊楼一层',unknown:false},
    reporter:{...reporter,contact:'合成内线7331',department:'门诊服务台',contact_edited:true}});
  assert.equal(admission.status,202);assert.equal(admission.body.ticket,null);
  const id=string(object(admission.body.review).id);
  const owner=roster.people[0];assert.ok(owner);
  owner.name='合成新姓名';roster.state.ward='合成新科室';await roster.publish();
  await f.project();
  const writes:number[]=[],rejected:number[]=[];
  f.runtime.server.on('request',(request,response)=>{
    const path=new URL(request.url??'/',f.origin).pathname;
    response.on('finish',()=>{
      if(request.method==='POST'&&path==='/api/manual-reviews/'+id+'/resolve')writes.push(response.statusCode);
      if(request.method==='POST'&&[401,403].includes(response.statusCode))rejected.push(response.statusCode);
    });
  });
  let browser:Browser|undefined,error:unknown;
  try{
    browser=await launchSystemBrowser({url:f.origin+'/workbench/app/items/review/'+id,width:1280,height:900,
      // The persisted login issues both session and CSRF cookies for the same reviewer.
      cookies:f.browserCookies,certificateSpki:f.certificateSpki});assert.ok(browser);
    await browser.waitFor("document.querySelector('[data-step-action=review]')?.checkVisibility()===true");
    await clickWorkbenchControl(browser,'[data-step-action=review]');
    await browser.waitFor("document.querySelector('[data-review-manual-report]')?.checkVisibility()===true&&Boolean(document.querySelector('[data-captured-material-basis]')?.dataset.capturedMaterialBasis)");
    const shown=string(await browser.evaluate("(()=>{const panel=document.querySelector('[data-review-manual-report]');panel.scrollIntoView({block:'center',behavior:'instant'});return panel.innerText;})()"));
    for(const detail of ['电话代录','报修人',member.display_name,'原登记科室',member.department_name,'本次科室','门诊服务台',
      '本次回拨','合成内线7331','已手改','门诊楼一层','代录人：T43合成人员2'])assert.ok(shown.includes(detail));
    assert.equal(/合成新姓名|合成新科室|t43-open-|proof|selection_ref|scopeHash|[0-9a-f]{8}-[0-9a-f]{4}-/iu.test(shown),false);
    assert.equal(member.phone!==null&&shown.includes(member.phone),false);
    assert.equal(await browser.evaluate("(()=>{const rows=[...document.querySelectorAll('[data-review-manual-report] dd')];return rows.length===5&&rows.every(node=>node.scrollWidth<=node.clientWidth);})()"),true);
    const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);
    const image=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,'new-detail-1280.png');
    await writeFile(file,image);
    console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',verified_manual_review:true,
      screenshots:[{file,width:image.readUInt32BE(16),height:image.readUInt32BE(20),sha256:createHash('sha256').update(image).digest('hex')}]}));
    await chooseWorkbenchSelect(browser,'.workbench-select[data-field-label="复核结论"]','CONFIRM_TICKET_ELIGIBLE');
    await clickWorkbenchControl(browser,'[data-action=submit-review]');
    await browser.waitFor("document.querySelector('[data-review-result]')?.textContent.includes('已记录人工结论')||document.querySelector('[data-review-workspace] a[href*=\\'/items/ticket/\\']')?.checkVisibility()===true");
    assert.deepEqual(rejected,[]);assert.deepEqual(writes,[200]);
    const result=await reviewer.get('/api/manual-reviews/'+id);
    assert.equal(result.status,200);assert.equal(result.body.status,'RESOLVED');
    const item=object(result.body.canonical_item);assert.equal(item.kind,'ticket');
    const profiles=await f.pool.query(`SELECT t.status,t.assignee_id,p.reporter_name,p.reporter_department
      FROM pilot_ticket.ticket t JOIN intake.ticket_reporter_profile p ON p.ticket_id=t.id
      WHERE t.id=$1 AND t.source_intake_id=$2`,[item.id,admission.body.intake_id]);
    assert.deepEqual(profiles.rows,[{status:'QUEUED',assignee_id:null,reporter_name:member.display_name,reporter_department:member.department_name}]);
    assert.equal(f.senderCalls.length,0);
  }catch(failure){error=failure;}
  await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),
    {processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
},{reporterDirectory:true}));

test('MRD-33 PC reporter badges stay with the authorized item across directory changes, views and late reads',{timeout:120000},()=>withT43Fixture(async f=>{
  const operator=f.staff[0],unrelated=f.staff[1],roster=f.directory;
  assert.ok(operator&&unrelated&&roster);
  const [first,second]=roster.people;assert.ok(first&&second);
  const name='张明合成同名人员长姓名'.repeat(3);
  const register=async(description:string)=>{
    const {reporter}=await chooseReporter(operator,'张明');
    const result=await operator.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),source:'PHONE',
      location:{text:'门诊楼',unknown:false},description,reporter:{...reporter,contact:'内线',contact_edited:true}});
    assert.equal(result.status,202);assert.equal(/reporter_sex|sex_source|MALE/u.test(result.raw),false);
    return result.body;
  };
  first.name=name;await roster.publish();
  const female=string(object((await register('门诊合成甲打印机无法打印')).ticket).id);
  const review=string(object((await register('合成复核：设备状态不明确。')).review).id);
  first.name='合成更名';second.name=name;await roster.publish();
  const male=string(object((await register('门诊合成乙打印机无法打印')).ticket).id);
  const later=await f.pool.query("UPDATE intake.ticket_reporter_profile SET sex_source='LATER_LOOKUP' WHERE ticket_id=$1 AND reporter_sex='MALE'",[male]);
  assert.equal(later.rowCount,1);
  const hand=await f.manualReport('合成手填打印机无法打印');assert.ok(hand.ticketId);
  first.name=second.name='同名示例';roster.state.ward='调科后';await roster.publish();
  const calls={...roster.state};
  const board='/api/workbench/board?column=pending';
  const legacy=await operator.get(board);assert.equal(legacy.status,200);assert.equal(legacy.raw.includes('reporter_sex'),false);
  const reminders=await operator.get('/api/workbench/reminders?limit=50');
  assert.equal(reminders.status,200);assert.equal(/reporter_sex|sex_source|MALE/u.test(reminders.raw),false);
  const denied=await unrelated.get('/api/manual-reviews/'+review);assert.equal(denied.status,404);
  assert.equal(denied.raw.includes('reporter_sex'),false);
  const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1440,height:980,
    cookies:f.browserCookies,certificateSpki:f.certificateSpki});assert.ok(b);
  const directory=join(tmpdir(),'mrd33-'+randomUUID());await mkdir(directory);
  let step='board',failure:unknown;
  const capture=async(file:string)=>{
    await b.evaluate('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
    const image=Buffer.from(await b.screenshot(),'base64');
    await writeFile(join(directory,file+'.png'),image);
    console.log('MRD33 image',file,createHash('sha256').update(image).digest('hex'));
  };
  const selector=(id:string)=>'[data-item-id="'+id+'"]';
  const badge=(id:string)=>selector(id)+' .ds-gender-icon';
  const gender=(selector:string,value:string)=>'document.querySelector('+JSON.stringify(selector)+')?.dataset.gender==='+JSON.stringify(value);
  const visible=(selector:string)=>'document.querySelector('+JSON.stringify(selector)+')?.checkVisibility()===true';
  const inDetail='.ds-property-list .ds-reporter-name .ds-gender-icon';
  const close=async()=>{
    await clickWorkbenchControl(b,'button[aria-label="关闭详情"]');
    await b.waitFor("!location.pathname.includes('/items/')&&!document.querySelector('.detail-navigation')");
  };
  try{
    console.log('MRD33 evidence',directory);
    const pageCheck=async()=>{
      await b.waitFor([gender(badge(female),'FEMALE'),gender(badge(male),'MALE'),gender(badge(review),'FEMALE'),
        visible(selector(hand.ticketId!))].join('&&'));
      assert.equal(await b.evaluate('document.querySelector('+JSON.stringify(badge(hand.ticketId!))+')===null'),true);
      const evidence=await b.evaluate(`[...document.querySelectorAll('[data-item-id] .ds-gender-icon')].map(icon=>{
        const container=icon.closest('.card-meta,.ds-list-reporter'),box=icon.getBoundingClientRect(),bounds=container.getBoundingClientRect();
        return {label:icon.getAttribute('aria-label'),role:icon.getAttribute('role'),shape:icon.innerHTML,color:getComputedStyle(icon).color,
          fits:box.width>0&&box.height>0&&box.x>=bounds.x-1&&box.right<=bounds.right+1&&box.y>=bounds.y-1&&box.bottom<=bounds.bottom+1,
          privateText:/男性|女性|性别/.test(container.innerText),original:container.innerText.includes(${JSON.stringify(name)})}
      })`);
      assert.ok(Array.isArray(evidence));assert.equal(evidence.length,3);
      const icons=evidence.map(object);
      assert.equal(new Set(icons.map(icon=>icon.color)).size,2);assert.equal(new Set(icons.map(icon=>icon.shape)).size,2);
      assert.deepEqual(icons.map(icon=>icon.label).sort(),['女性','女性','男性'].sort());
      assert.ok(icons.every(icon=>icon.role==='img'&&icon.fits===true&&icon.privateText===false&&icon.original===true));
    };
    await b.waitFor(visible('[data-action=expand-column]'));
    await clickWorkbenchControl(b,'[data-action=expand-column][aria-expanded=false]');
    await pageCheck();await capture('board');
    step='list';
    await clickWorkbenchControl(b,'.view-tabs button[aria-pressed=false]');
    await b.waitFor(visible('.ds-work-row'+selector(male)));await pageCheck();await capture('list');
    step='search';
    const search=await b.evaluate(`(async()=>{
      const page=await fetch('/api/workbench/search?column=pending&limit=50',{headers:{'x-workbench-reporter-sex':'true'}});
      return {status:page.status,sex:(await page.json()).items?.flatMap(item=>item.reporter_sex?[item.reporter_sex.value]:[]).sort()};
    })()`);
    assert.deepEqual(search,{status:200,sex:['FEMALE','FEMALE','MALE']});
    step='late-read';
    await b.evaluate(`(()=>{
      const original=window.fetch;
      window.fetch=async(path,init)=>{
        const result=await original(path,init);
        if(!window.releaseBadge&&String(path).startsWith('/api/workbench/items/ticket/${female}?')){
          const held=new Response(await result.arrayBuffer(),{status:result.status,headers:result.headers});
          await new Promise(resolve=>window.releaseBadge=resolve);window.badgeArrived=true;return held;
        }
        return result;
      };
    })()`);
    await clickWorkbenchControl(b,selector(female)+' .row-link');
    await b.waitFor("!!window.releaseBadge&&location.pathname.includes('/items/ticket/')");
    await close();
    await clickWorkbenchControl(b,selector(male)+' .row-link');
    await b.waitFor(gender(inDetail,'MALE'));
    step='late-release';
    await b.evaluate('window.releaseBadge()');await b.waitFor('window.badgeArrived===true');
    await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    assert.equal(await b.evaluate(gender(inDetail,'MALE')),true);
    assert.equal(await b.evaluate("document.querySelector('.ds-property-list .ds-reporter-name').innerText.includes('事后核实')"),true);
    assert.equal(await b.evaluate(`(()=>{
      const field=document.querySelector('.ds-reporter-name'),label=field.querySelector('.owner-name').getBoundingClientRect();
      const icon=field.querySelector('.ds-gender-icon').getBoundingClientRect();
      return icon.top>=label.top-1&&icon.bottom<=label.bottom+1&&field.scrollWidth<=field.clientWidth;
    })()`),true,'a long name must not force the badge to another line');
    await capture('detail');await close();
    step='review';
    await clickWorkbenchControl(b,selector(review)+' .row-link');
    await b.waitFor(visible('[data-step-action=review]'));
    await clickWorkbenchControl(b,'[data-step-action=review]');
    await b.waitFor(gender('[data-review-manual-report] .ds-gender-icon','FEMALE'));
    await capture('review');
    assert.deepEqual(roster.state,calls,'the display surfaces never fetch the current directory');
    await close();
    step='selection';
    await clickWorkbenchControl(b,'[data-action=new-report]');
    await b.waitFor("document.querySelector('[data-manual-reporter-name]')?.getAttribute('role')==='combobox'&&document.activeElement===document.querySelector('[data-manual-reporter-name]')");
    await b.command('Input.insertText',{text:'同名'});
    const candidate='.reporter-suggestions [role=option]';
    await b.waitFor(visible(candidate+' [data-gender=FEMALE]')+'&&'+visible(candidate+' [data-gender=MALE]'));
    await capture('names');step='choose';
    await clickWorkbenchControl(b,candidate+':has([data-gender=MALE])');
    await b.waitFor(gender('.manual-picked-name .ds-gender-icon','MALE')+"&&document.querySelector('[data-reporter-state]')?.dataset.reporterState!=='reading'");
    assert.equal(await b.evaluate("/男性|女性|性别/.test(document.querySelector('.manual-picked-name').innerText)"),false);
    await b.waitFor("!!document.querySelector('[data-reporter-state=verified]')");
    await capture('selection');
    step='revoked';
    await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[f.principals[0]]);
    // Trigger a fresh authenticated lookup on the active page, without an
    // unload prompt or a synthetic sign-out.
    await b.evaluate("document.querySelector('[data-manual-reporter-name]').focus();document.querySelector('[data-manual-reporter-name]').select()");
    await b.command('Input.insertText',{text:'同名示例更改'});
    await b.waitFor("!document.querySelector('[data-picked-reporter]')&&!document.querySelector('.ds-gender-icon')&&!document.querySelector('[data-action=new-report]')&&document.body.innerText.includes('登录')");
    assert.equal(f.senderCalls.length,0);
  }catch(error){
    failure=error;console.log('MRD33 failure',step,await b.evaluate("({board:document.querySelectorAll('.card-meta').length,rows:document.querySelectorAll('.ds-work-row').length,icons:document.querySelectorAll('.ds-gender-icon').length,delayed:!!window.releaseBadge,arrived:!!window.badgeArrived,options:document.querySelectorAll('.reporter-suggestions [role=option]').length})").catch(()=>null));
    await capture('failure-'+step).catch(()=>{});
  }
  await closeBrowserTestResources([async()=>{await b.close();assert.deepEqual(b.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
},{reporterDirectory:true,reporterProfiles:true}));

test('MRD-33 isolation keeps unknown codes, member surfaces and signed-out views free of PC-only material',{timeout:120000},()=>withT43Fixture(async f=>{
  const operator=f.staff[0];assert.ok(operator);
  const {reporter}=await chooseReporter(operator);
  const result=await operator.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),source:'PHONE',
    location:{unknown:true,text:null},description:'合成打印机无法打印',reporter});
  assert.equal(result.status,202);
  const id=string(object(result.body.ticket).id);
  const member=await f.member.get('/api/yixiaoxiu/my-reports?source=MANUAL');
  assert.equal(member.status,200);assert.ok(Array.isArray(member.body.items)&&member.body.items.length===1);
  const ref=string(object(member.body.items[0]).ref);
  for(const read of [member,await f.member.get('/api/reporter/tickets/'+ref),await f.member.get('/api/reporter/tickets/'+ref+'/timeline'),
    await operator.get('/api/tickets/'+id+'/deliveries'),await operator.get('/api/workbench/reminders?limit=50')]){
    assert.equal(read.status,200);assert.equal(/reporter_sex|sex_source|MALE|性别/u.test(read.raw),false);
  }
  // Keep the return-to-login step local. Authentication, board, detail and logout use the real server.
  const original=f.runtime.server.listeners('request');
  let signedOut=0;
  f.runtime.server.removeAllListeners('request');
  f.runtime.server.on('request',(request,response)=>{
    if(request.url==='/workbench/desktop'){
      response.writeHead(200,{'content-type':'text/html; charset=utf-8'});response.end('<!doctype html><h1>合成登录页</h1>');return;
    }
    if(request.url==='/workbench/logout'&&request.method==='POST')signedOut++;
    for(const listener of original)Reflect.apply(listener,f.runtime.server,[request,response]);
  });
  const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:900,
    cookies:f.browserCookies,certificateSpki:f.certificateSpki});assert.ok(b);
  let failure:unknown;
  try{
    await b.waitFor("document.querySelector('.card-meta [data-gender=FEMALE]')?.checkVisibility()===true");
    await b.evaluate(`(()=>{
      const original=window.fetch;
      window.fetch=async(path,init)=>{
        const response=await original(path,init);
        if(String(path).startsWith('/api/workbench/items/ticket/${id}?')&&response.ok){
          const body=await response.json();
          if(body.reporter_sex){body.reporter_sex.value='UNKNOWN_CODE';window.changedSex=true;}
          return Response.json(body);
        }
        return response;
      };
    })()`);
    await clickWorkbenchControl(b,'.card-open');
    await b.waitFor("window.changedSex&&document.querySelector('.ds-property-list .ds-reporter-name')?.checkVisibility()===true");
    assert.equal(await b.evaluate("document.querySelectorAll('.ds-property-list .ds-reporter-gender').length"),0);
    await clickWorkbenchControl(b,'button[aria-label="关闭详情"]');
    await b.waitFor("!document.querySelector('.detail-navigation')&&document.querySelector('.card-meta .ds-gender-icon')?.checkVisibility()===true");
    await openWorkbenchUserMenu(b);await clickWorkbenchControl(b,'[data-action=logout-workbench]');
    await b.waitFor("location.pathname==='/workbench/desktop'&&document.body.innerText.includes('合成登录页')");
    assert.equal(signedOut,1);assert.equal(await b.evaluate("document.querySelectorAll('.ds-gender-icon').length"),0);
    assert.equal((await operator.get('/api/lifecycle/bootstrap')).status,401);
  }catch(error){failure=error;}
  await closeBrowserTestResources([async()=>{await b.close();assert.deepEqual(b.ownedResourceState(),
    {processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
},{reporterDirectory:true,reporterProfiles:true,manualMemberH5:true}));
