import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {clickWorkbenchControl,chooseWorkbenchSelect} from './heroui-workbench-controls.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './p2-006-browser-harness.mjs';
import {object,text,withT43Fixture} from './t43-full-service-fixture.mjs';

const writes=`(()=>{
  const raw=window.fetch;
  window.attempts=[];window.checks=[];window.details=0;
  window.fetch=async(path,init)=>{
    if(path==='/api/workbench/reporter-directory/selection')window.details++;
    if(String(path).startsWith('/api/workbench/reports/commands/'))window.checks.push(path.split('/').pop());
    const response=await raw(path,init);
    if(init?.method==='POST'&&(path==='/api/workbench/reports'||path==='/api/workbench/reports/take-and-start')){
      const command=JSON.parse(init.body);
      if(init.headers['idempotency-key']!==command.client_command_id)throw Error('wrong id');
      window.attempts.push({id:command.client_command_id,status:response.status,self:path.endsWith('take-and-start')});
      if(window.loseAck&&response.status===202){window.loseAck=false;throw new TypeError('synthetic lost response');}
    }
    return response;
  };
})()`;

export async function contactReviewBrowser(conflicts:boolean){
  await withT43Fixture(async f=>{
    const roster=f.directory;assert.ok(roster);
    const [first,other]=roster.people;assert.ok(first&&other);
    const evidence=await mkdtemp(join(tmpdir(),'mrd29-'));
    const b=await launchSystemBrowser({url:f.origin+'/workbench/app/reports/new',width:900,height:650,
      cookies:f.browserCookies,certificateSpki:f.certificateSpki});assert.ok(b);
    let failure:unknown,step='load';
    const capture=async(name:string)=>writeFile(join(evidence,name+'.png'),Buffer.from(await b.screenshot(),'base64'));
    const click=(action:string)=>clickWorkbenchControl(b,'[data-action="'+action+'"]');
    const field=(label:string)=>'document.querySelector("[aria-label='+label+']")';
    const value=(label:string)=>b.evaluate(field(label)+'.value');
    const fill=async(label:string,text:string)=>{
      const selector=field(label);
      await b.evaluate(selector+'.focus();'+selector+'.select()');
      await b.command('Input.insertText',{text});
    };
    const group='.workbench-select[data-field-label="本人处理组"]';
    const panel="document.querySelector('[data-reporter-contact-review]')";
    const confirmed="document.querySelector('[data-manual-report-result]')";
    const verified="document.querySelector('[data-reporter-state=verified]')";
    const ordinary='submit-manual-report',self='submit-manual-self-handling';
    const select=async()=>{
      await b.waitFor("!document.querySelector('[data-manual-report-result]')&&document.querySelector('form:not([hidden]) [data-manual-reporter-name]')?.matches('[role=combobox]:enabled')===true&&"+field('报修人姓名')+".value===''");
      await fill('报修人姓名','zm');
      const selected='[...document.querySelectorAll(".reporter-suggestions [role=group]")].find(g=>g.innerText.includes('+JSON.stringify(roster.state.ward)+'))?.querySelector("[role=option]")';
      await b.waitFor('!!'+selected);
      const point=object(await b.evaluate('(()=>{const r=('+selected+').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()'));
      for(const type of ['mousePressed','mouseReleased'])await b.command('Input.dispatchMouseEvent',
        {type,button:'left',clickCount:1,x:Number(point.x),y:Number(point.y)});
      await b.waitFor('!!'+verified);
      assert.equal(await value('联系方式'),first.phone);assert.equal(await value('报修人科室'),roster.state.ward);
      await fill('故障位置','合成一楼');await fill('故障描述','合成护士站打印机无法打印。');
    };
    const count=async()=>Number((await f.pool.query("SELECT count(*) FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT'")).rows[0]?.count);
    const assertRolledBack=async(expected:number)=>{
      assert.equal(await count(),expected);
      const id=text(await b.evaluate('window.attempts.at(-1).id'));
      assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[id])).rowCount,0);
      assert.equal((await f.pool.query('SELECT 1 FROM workbench_reporter.manual_report_contact')).rowCount,expected);
      assert.equal(await b.evaluate('!!'+confirmed),false);
    };
    const statuses=()=>b.evaluate('window.attempts.map(a=>a.status)');
    const waitReview=async(phone:string)=>{
      await b.waitFor(panel+'?.innerText.includes('+JSON.stringify(phone)+')');
      assert.equal(await b.evaluate(panel+'.scrollWidth<='+panel+'.clientWidth+1'),true);
      await b.waitFor(`(()=>{const bounds=${panel}?.getBoundingClientRect(),bar=document.querySelector('.manual-report-controls');
        return !!bounds&&bounds.top>=0&&bounds.bottom<=bar.getBoundingClientRect().top+1;})()`);
    };
    const checkChoice=async(key:string,expected:string)=>{
      const current=await b.evaluate('document.querySelector("[name=manual-review-'+key+']:checked")?.value??null');
      assert.equal(current,expected);
    };
    const switchMode=async()=>{
      await click('choose-manual-self-handling');
      await b.waitFor("document.querySelector('"+group+" select option[value=PILOT_IT]')&&!document.querySelector('"+group+" select').matches(':disabled')&&!!"+verified);
      await chooseWorkbenchSelect(b,group,'PILOT_IT');
      assert.equal(await b.evaluate("document.querySelector('"+group+" select').value"),'PILOT_IT');
    };
    try{
      await b.command('Page.enable');
      await b.command('Page.addScriptToEvaluateOnNewDocument',{source:writes});
      await b.evaluate(writes);
      await select();
      if(conflicts){
        step='same name conflict before confirmation';
        first.phone='13800000054';
        await click(ordinary);await waitReview(first.phone);
        assert.match(text(await b.evaluate(panel+'.innerText')),/联系方式/u);
        assert.equal(await b.evaluate(panel+'.innerText.includes("报修人科室")'),false);
        await checkChoice('phone','latest');
        other.name=first.name;other.sex=first.sex;await roster.publish();
        await click(ordinary);
        await b.waitFor("!!document.querySelector('[data-reporter-state=failed]')&&"+field('报修人姓名')+".value===''");
        assert.deepEqual(await statuses(),[409,409]);
        assert.equal(await b.evaluate('new Set(window.attempts.map(a=>a.id)).size'),1);
        await assertRolledBack(0);
        assert.equal(await value('联系方式'),'');assert.equal(await value('报修人科室'),'');
        assert.equal(await value('故障描述'),'合成护士站打印机无法打印。');
        assert.equal(await b.evaluate('!!'+panel+'||!!document.querySelector("[data-picked-reporter],[data-reporter-verification-time]")'),false);
        await capture('conflict');
        await click('manual-reporter-fallback');
        await b.waitFor("!!document.querySelector('[data-reporter-state=manual]')");
        await click('manual-reporter-directory');
        step='grant revoked while confirming a changed phone';
        other.name='李华';await roster.publish();await select();
        await switchMode();
        first.phone='13800000055';
        await click(self);await waitReview(first.phone);await assertRolledBack(0);
        await roster.grant(false);
        await click(self);
        await b.waitFor("window.attempts.length===4&&!"+panel+"&&!"+verified+"&&!document.body.innerText.includes('13800000055')");
        const phone=await b.evaluate(field('联系方式')+'?.value??""');
        assert.equal(phone,'');
        assert.deepEqual(await statuses(),[409,409,409,403]);
        assert.equal(await b.evaluate('window.attempts[2].id===window.attempts[3].id&&window.attempts[0].id!==window.attempts[2].id'),true);
        await assertRolledBack(0);
        await capture('revoked');
      }else{
        step='unrelated change after reopen';
        await b.waitFor("document.querySelector('[data-manual-report-draft-status]')?.textContent.includes('草稿已保存')");
        const before=roster.state.detailCalls;
        other.name='合成新名';await roster.publish();
        await click('return-workbench');await click('new-report');
        await b.waitFor('!!'+verified+'&&'+field('故障位置')+'.value==="合成一楼"');
        assert.equal(roster.state.detailCalls,before);
        await click(ordinary);await b.waitFor('!!'+confirmed);
        assert.deepEqual(await statuses(),[202]);assert.equal(await count(),1);
        await click('next-manual-report');await select();
        step='current department and manually edited extension';
        await fill('联系方式','8102');
        first.phone='13800000044';roster.state.ward='心血管内科';await roster.publish();
        await click(ordinary);await waitReview(first.phone);
        await checkChoice('phone','entered');await checkChoice('department','latest');
        assert.equal(await value('联系方式'),'8102');assert.equal(await value('报修人科室'),'心内科');
        await assertRolledBack(1);await capture('two-changes');
        step='changed again before confirmation';
        first.phone='13800000045';
        await click(ordinary);await waitReview(first.phone);await checkChoice('phone','entered');
        assert.equal(await b.evaluate(panel+'.innerText.includes("报修人科室")'),false);
        assert.equal(await value('联系方式'),'8102');assert.equal(await value('报修人科室'),'心血管内科');
        await assertRolledBack(1);await capture('newer-number');
        step='lost confirmation response';
        await b.evaluate('window.loseAck=true');
        await click(ordinary);
        await b.waitFor("document.querySelector('[data-action=check-manual-report-receipt]')?.disabled===false");
        assert.equal(await b.evaluate('!!'+panel+'||!!'+confirmed),false);
        assert.equal(await count(),2);assert.deepEqual(await statuses(),[202,409,409,202]);
        assert.equal(await b.evaluate('new Set(window.attempts.slice(1).map(a=>a.id)).size'),1);
        for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
        await click('check-manual-report-receipt');await b.waitFor('!!'+confirmed);
        assert.equal(await b.evaluate('window.checks.length===1&&window.checks[0]===window.attempts[1].id'),true);
        assert.deepEqual(await statuses(),[202,409,409,202]);
        const saved=await f.pool.query("SELECT contact,contact_edited,report_department,directory_department FROM workbench_reporter.manual_report_contact WHERE contact='8102'");
        assert.deepEqual(saved.rows,[{contact:'8102',contact_edited:true,report_department:'心血管内科',directory_department:'心血管内科'}]);
        await click('next-manual-report');await select();await switchMode();
        step='explicitly take the new callback and start';
        await fill('联系方式','8103');
        first.phone='13800000046';await click(self);await waitReview(first.phone);
        await assertRolledBack(2);await checkChoice('phone','entered');
        await clickWorkbenchControl(b,'[data-review-choice=phone-latest]');
        await checkChoice('phone','latest');
        assert.deepEqual(await statuses(),[202,409,409,202,409]);
        await capture('use-latest');
        await click(self);
        await b.waitFor("!!document.querySelector('[data-outcome=started]')");
        assert.deepEqual(await statuses(),[202,409,409,202,409,202]);assert.equal(await count(),3);
        assert.equal(await b.evaluate('window.attempts[4].id===window.attempts[5].id&&window.attempts.slice(4).every(a=>a.self)&&new Set(window.attempts.map(a=>a.id)).size===3'),true);
        assert.equal(await b.evaluate('window.details'),3);
        const started=await f.pool.query(`SELECT t.status,t.assignee_id,c.contact_source,c.contact_edited
          FROM workbench_reporter.manual_report_contact c JOIN pilot_ticket.ticket t ON t.source_intake_id=c.intake_id
          WHERE c.contact=$1`,[first.phone]);
        assert.deepEqual(started.rows,[{status:'IN_PROGRESS',assignee_id:f.principals[0],contact_source:'DIRECTORY',contact_edited:false}]);
      }
      assert.equal(f.senderCalls.length,0);
      console.log('MRD29_BROWSER',JSON.stringify({evidence,conflicts,statuses:await statuses(),intakes:await count(),lookups:roster.state.detailCalls}));
    }catch(error){
      failure=error;await capture('failure').catch(()=>{});
      console.log('MRD29_FAILURE',step,evidence,await statuses().catch(()=>[]));
    }
    await closeBrowserTestResources([()=>b.close(),()=>{assert.deepEqual(b.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
  },{reporterDirectory:true});
}
