import {test} from 'node:test';
import {sharedReporterFields} from '../app/server/src/manual-reporter-contacts.mjs';
import {createReporterPhoneDirectory} from '../app/server/src/workbench-reporter-phones.mjs';
import {createTicketReporterProfileWorker} from '../app/server/src/ticket-reporter-profiles.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;pool:PostgresPool;principals:{id:string}[];certificateSpki:string;browserCookies:{name:string;value:string;url:string}[]}
function isObject(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function object(value:unknown):Record<string,unknown>{if(!isObject(value))assert.fail('object required');return value;}
function string(value:unknown):string{if(typeof value!=='string'||!value)assert.fail('nonempty string required');return value;}
async function image(browser:Browser,evidence:string,name:string){await writeFile(join(evidence,name),Buffer.from(await browser.screenshot(),'base64'));}

// Simulate only the read-only directory boundary; the workbench, actor, form,
// IME and focus behavior run in the real browser against the authorized App.
test('MRD-27 grouped reporter lookup previews IME input and commits only explicit choices',async()=>{
  await withWeb01Fixture(async({origin,browserCookies,certificateSpki}:Fixture)=>{
    const b=await launchSystemBrowser({url:origin+'/api/lifecycle/bootstrap',width:900,height:650,cookies:browserCookies,certificateSpki});assert.ok(b);
    const evidence=await mkdtemp(join(tmpdir(),'mrd27-'));
    let failure:unknown,step='start';
    const name='document.querySelector("[data-manual-reporter-name]")';
    const options='[...document.querySelectorAll(".reporter-suggestions [role=option]")]';
    const insert=async(text:string)=>{
      await b.evaluate(name+'.focus();'+name+'.select()');
      await b.command('Input.insertText',{text});
    };
    const key=async(key:string,code:number,repeat=false)=>{
      for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code,autoRepeat:repeat&&type==='keyDown'});
    };
    const ime=async(text:string)=>b.command('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
    const settle=async()=>b.evaluate('new Promise(resolve=>setTimeout(resolve,180))');
    try{
      await b.command('Page.enable');
      await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
        const original=window.fetch,ref=n=>String(n).padStart(43,'a');
        window.terms=[];window.admissions=0;
        window.fetch=async(path,init)=>{
          if(path==='/api/workbench/reports/capabilities'){
            const response=await original(path,init);
            if(!response.ok)return response;
            return Response.json({...await response.json(),reporter_directory_suggestions_enabled:true});
          }
          if(String(path).startsWith('/api/workbench/reports')&&init?.method==='POST')window.admissions++;
          if(path!=='/api/workbench/reporter-directory/suggestions')return original(path,init);
          const body=JSON.parse(init.body);
          if(init.method!=='POST'||!init.headers['x-csrf-token']||init.cache!=='no-store'||body.limit!==10)throw Error('invalid lookup');
          const {q,cursor}=body;window.terms.push(q);
          const person=(i,name,sex,ambiguous=false)=>({person_ref:ref(20+i),relationship_ref:ref(30+i),display_name:name,ambiguous,...(sex?{sex}:{})});
          const group=(i,department_name,...people)=>({department_ref:ref(i),department_name,people});
          const groups=cursor==='second'?[group(3,'内科',person(1,'张明'))]:
            q==='王'?[group(4,'儿科',person(1,'王平',null,true),person(2,'王平',null,true))]:
            q==='长'?Array.from({length:10},(_,i)=>group(i,'科室'+i,person(i,'长姓名'+i))):
            [group(1,'门诊',person(1,'张明','MALE')),group(2,'心内科',person(2,'赵敏','FEMALE'))];
          if(q==='迟')await new Promise(resolve=>window.releaseLate=resolve);
          const reply={schema_version:1,state:'READY',directory_version:ref(99),last_success_at:'2026-12-29 12:00:00',
            groups,next_cursor:!cursor&&q==='zm'?'second':null,...(q==='zm'?{stale:true}:{})};
          return Response.json(reply);
        };
      })()`});
      await b.command('Page.navigate',{url:origin+'/workbench/app/'});
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&document.activeElement==='+name);
      const top=()=>b.evaluate(name+'.getBoundingClientRect().top');
      const fieldTop=await top();
      assert.equal(await b.evaluate('document.querySelector("[aria-label=联系方式]").getBoundingClientRect().top'),fieldTop);
      step='preedit';
      await ime('z');await settle();assert.deepEqual(await b.evaluate('terms'),[]);
      await ime('zm');await b.waitFor(options+'.length===2');
      assert.equal(await b.evaluate("document.querySelector('.reporter-suggestions').innerText.includes('2026-12-29 12:00:00')"),true);
      await settle();await image(b,evidence,'preedit.png');
      await key('ArrowDown',40);await key('Enter',13);
      assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      await ime('z');await b.waitFor(options+'.length===0');
      await b.command('Input.insertText',{text:'张'});
      await b.waitFor('terms.includes("张")&&'+options+'.length===2');
      await settle();
      assert.deepEqual(await b.evaluate("terms.filter(t=>t==='张')"),['张']);
      assert.equal(await b.evaluate("document.querySelector('.reporter-suggestions').innerText.includes('2026-12-29')"),false);
      step='late';
      await insert('迟');await b.waitFor('!!window.releaseLate&&'+options+'.length===0');
      await insert('王');await b.waitFor(options+'.length===2&&'+options+'.every(el=>el.ariaDisabled==="true")');
      await b.evaluate('window.releaseLate()');await settle();
      assert.equal(await b.evaluate(options+'.every(el=>el.innerText.includes("王平"))'),true);
      await key('Enter',13);assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      await image(b,evidence,'ambiguous.png');
      step='next';
      await insert('zm');await b.waitFor(options+'.some(el=>el.innerText.includes("张明"))');
      await b.waitFor("document.querySelectorAll('.reporter-suggestions [role=group]').length===2");
      assert.equal(await b.evaluate("document.querySelectorAll('.reporter-suggestions .ds-gender-icon').length"),2);
      await settle();await image(b,evidence,'grouped.png');
      await key('PageDown',34);await b.waitFor(options+'.length===1&&document.querySelector(".reporter-suggestions").innerText.includes("内科")');
      step='restart page sequence';
      const count=await b.evaluate("terms.length");
      await insert('zm');await settle();
      assert.equal(await b.evaluate('terms.length'),count,'the same term must not restart a deep page');
      await b.evaluate(name+'.focus();'+name+'.select()');
      await key('Backspace',8);await b.waitFor(name+'.value===""&&'+options+'.length===0');
      assert.equal(await b.evaluate('terms.length'),count,'clearing does not search');
      await insert('zm');await b.waitFor(options+'.length===2');
      assert.equal(await b.evaluate("terms.length"),Number(count)+1,'re-entry starts the first page once');
      await key('PageDown',34);await b.waitFor(options+'.length===1');
      await key('Escape',27);await b.waitFor(options+'.length===0');
      step='keyboard';
      await insert('长');await b.waitFor(options+'.length===10');
      for(let n=0;n<10;n++)await key('ArrowDown',40);
      await b.waitFor(`(()=>{const option=document.getElementById(${name}.getAttribute('aria-activedescendant'));
        if(!option?.innerText.includes('长姓名9'))return false;
        const r=option.getBoundingClientRect();return option.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()`);
      await key('Tab',9);await b.waitFor('document.activeElement.ariaLabel==="联系方式"&&'+options+'.length===0');
      assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      step='select';
      await insert('心内／病区 z敏');await b.waitFor('terms.includes("心内/病区 z敏")&&'+options+'.length===2');
      await insert('心内 z敏');await b.waitFor('terms.includes("心内 z敏")&&'+options+'.length===2');
      await key('ArrowDown',40);await key('Enter',13,true);
      assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      await key('Enter',13);await b.waitFor('document.querySelector("[data-picked-reporter]")?.innerText.includes("张明")');
      await b.evaluate('document.querySelector("[aria-label=联系方式]").focus()');
      assert.equal(await b.evaluate(name+'.value'),'张明');
      await clickWorkbenchControl(b,'[data-action=manual-reporter-fallback]');
      await b.waitFor(name+'?.getAttribute("role")!=="combobox"&&document.activeElement==='+name);
      assert.equal(await top(),fieldTop);
      step='pointer';
      await clickWorkbenchControl(b,'[data-action=manual-reporter-directory]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&document.activeElement==='+name);
      await insert('赵');await b.waitFor(options+'.length===2');
      await clickWorkbenchControl(b,'.reporter-suggestions [role=option][data-relationship$="32"]');
      await b.waitFor('document.querySelector("[data-picked-reporter]")?.innerText.includes("赵敏")');
      assert.equal(await b.evaluate('admissions'),0);
      console.log('MRD27 screenshots',evidence);
    }catch(error){
      failure=error;await image(b,evidence,'failed.png');
      console.log('MRD27',step,evidence,await b.evaluate('({terms:window.terms,active:document.activeElement.ariaLabel,options:'+options+'.length,expanded:'+name+'?.ariaExpanded})'));
    }
    await closeBrowserTestResources([()=>b.close()],failure);
  },{workbenchManualReportsEnabled:true,realWorkbenchAuthentication:true});
});

test('MRD-28 selected relationship fills editable contact fields and fences delayed details',async()=>{
  await withT43Fixture(async f=>{
    const spec=f.directory;assert.ok(spec);
    const person=spec.people[0];assert.ok(person);
    const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1080,height:760,cookies:f.browserCookies,certificateSpki:f.certificateSpki});
    assert.ok(b);
    const evidence=await mkdtemp(join(tmpdir(),'mrd28-'));
    const field=(label:string)=>'document.querySelector("[aria-label='+label+']")';
    const name='document.querySelector("[data-manual-reporter-name]")';
    const status=(state:string)=>'!!document.querySelector("[data-reporter-state='+state+']")';
    const focus=(label:string)=>'document.activeElement.ariaLabel==='+JSON.stringify(label);
    const fill=async(label:string,text:string)=>{
      const node=label==='报修人姓名'?name:field(label);
      await b.evaluate(node+'.focus();'+node+'.select()');
      await b.command('Input.insertText',{text});
    };
    const choose=async(q:string,department='心内科')=>{
      await fill('报修人姓名',q);
      const index='[...document.querySelectorAll(".reporter-suggestions [role=group]")].findIndex(g=>g.innerText.includes('+JSON.stringify(department)+'))';
      await b.waitFor(index+'>=0');
      const point=object(await b.evaluate(`(()=>{
        const group=document.querySelectorAll('.reporter-suggestions [role=group]')[${index}];
        const row=group.querySelector('[role=option]');const r=row.getBoundingClientRect();
        return {x:r.left+r.width/2,y:r.top+r.height/2}
      })()`));
      await b.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:Number(point.x),y:Number(point.y)});
      for(const type of ['mousePressed','mouseReleased'])await b.command('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:Number(point.x),y:Number(point.y)});
    };
    const hold=async()=>{
      await b.evaluate("window.holdNext=true;window.releaseDetails=null;window.lateArrived=false");
      await choose('zm');
      await b.waitFor("!!window.releaseDetails&&"+status('reading'));
      assert.equal(await b.evaluate(field('报修人科室')+'.value'),'心内科');
    };
    const release=async()=>{
      await b.evaluate('window.releaseDetails()');
      await b.waitFor('window.lateArrived');
      await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    };
    const contact=field('联系方式')+'.value';
    let step='open',failure:unknown;
    try{
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await b.evaluate(`(()=>{
        window.sentReports=0;const original=fetch;
        window.fetch=async(path,init)=>{
          if(String(path).startsWith('/api/workbench/reports')&&init?.method==='POST')window.sentReports++;
          const response=await original(path,init);
          if(window.holdNext&&path==='/api/workbench/reporter-directory/selection'){
            window.holdNext=false;
            const held=new Response(await response.arrayBuffer(),{status:response.status,headers:response.headers});
            await new Promise(resolve=>{window.releaseDetails=resolve});
            window.lateArrived=true;return held;
          }
          return response;
        };
      })()`);
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&document.activeElement==='+name);
      step='first';
      await choose('zm','门诊部');
      await b.waitFor(status('verified')+'&&'+focus('故障位置'));
      assert.equal(await b.evaluate(field('报修人科室')+'.value'),'门诊部');
      assert.equal(await b.evaluate(contact+'==='+JSON.stringify(person.phone)),true);
      assert.equal(await b.evaluate('document.querySelector("[data-picked-reporter] svg").dataset.gender'),'FEMALE');
      await fill('故障位置','合成楼层');await fill('故障描述','打印机卡纸');
      step='rename';
      await fill('报修人姓名','l');
      assert.equal(await b.evaluate('!document.querySelector("[data-picked-reporter]")&&!'+contact+'&&!'+field('报修人科室')+'.value'),true);
      step='missing';
      await choose('lh');
      await b.waitFor(status('verified')+'&&'+focus('联系方式'));
      assert.equal(await b.evaluate(contact),'');
      assert.equal(await b.evaluate('document.querySelector("[data-picked-reporter] svg").dataset.gender'),'MALE');
      assert.equal(await b.evaluate(`(()=>{
        const icon=document.querySelector('.manual-picked-name svg'),label=icon.parentElement;
        return label.getBoundingClientRect().height<24&&icon.getBoundingClientRect().width>0;
      })()`),true);
      await image(b,evidence,'contact-needed.png');
      step='description-unreachable';
      const resolver=spec.options.selection?.notifications.targetResolver;assert.ok(resolver);
      const original=resolver.resolveCurrentTarget.bind(resolver);
      Reflect.set(resolver,'resolveCurrentTarget',async(input:Parameters<typeof original>[0])=>{
        const {schema_version,source_kind,scope,checked_at,checked_at_epoch_ms}=object(await original(input));
        return {schema_version,source_kind,scope,checked_at,checked_at_epoch_ms,state:'NOT_ELIGIBLE',reason:'UNREACHABLE'};
      });
      await choose('zm');
      await b.waitFor(status('verified')+'&&'+focus('故障描述'));
      assert.equal(await b.evaluate('document.querySelector("[data-picked-reporter]").innerText.includes("消息暂不可达")'),true);
      Reflect.set(resolver,'resolveCurrentTarget',original);
      step='late-typing';
      await hold();
      await fill('联系方式','8222');await fill('报修人科室','本单科室');
      await release();await b.waitFor(status('verified'));
      assert.equal(await b.evaluate(contact),'8222');
      assert.equal(await b.evaluate(field('报修人科室')+'.value'),'本单科室');
      assert.equal(await b.evaluate(focus('报修人科室')),true);
      step='late-other-member';
      await hold();await choose('lh');
      await b.waitFor(status('verified')+'&&'+name+'.value==="李华"');
      await release();assert.equal(await b.evaluate(contact),'');
      step='late-hand-entry';
      await hold();await clickWorkbenchControl(b,'[data-action=manual-reporter-fallback]');
      await b.waitFor(status('manual')+'&&'+focus('报修人姓名'));
      await release();assert.equal(await b.evaluate(contact),'');
      assert.deepEqual(await b.evaluate('['+field('故障位置')+'.value,'+field('故障描述')+'.value]'),['合成楼层','打印机卡纸']);
      step='unbound';
      person.active=false;await spec.publish();
      await clickWorkbenchControl(b,'[data-action=manual-reporter-directory]');
      await b.waitFor(focus('报修人姓名'));
      await choose('zm');await b.waitFor(status('unbound'));
      assert.equal(await b.evaluate('!!document.querySelector("[data-action=reselect-manual-reporter]")&&!document.querySelector("[data-picked-reporter] svg")'),true);
      await image(b,evidence,'unbound.png');
      person.active=true;await spec.publish();
      step='provider-failure';
      spec.hooks.beforeDetail=async()=>{throw Error('SYNTHETIC_UNAVAILABLE');};
      await clickWorkbenchControl(b,'[data-action=reselect-manual-reporter]');
      await b.waitFor(focus('报修人姓名'));
      await choose('zm');await b.waitFor(status('failed'));
      assert.equal(await b.evaluate(field('故障描述')+'.value'),'打印机卡纸');
      delete spec.hooks.beforeDetail;
      step='late-new-draft';
      await hold();await clickWorkbenchControl(b,'[data-action=new-manual-draft]');
      await b.waitFor(name+'?.value===""&&'+field('故障描述')+'.value===""');
      await release();
      assert.equal(await b.evaluate('!'+contact+'&&!document.querySelector("[data-picked-reporter]")'),true);
      assert.equal(await b.evaluate('window.sentReports'),0);
      console.log('MRD28 screenshots',evidence);
    }catch(error){
      failure=error;await image(b,evidence,'failure.png');
      console.log('MRD28 failure',step,evidence,await b.evaluate('({active:document.activeElement?.ariaLabel,state:document.querySelector("[data-reporter-state]")?.dataset.reporterState,options:document.querySelectorAll(".reporter-suggestions [role=option]").length})'));
    }
    await closeBrowserTestResources([()=>b.close()],failure);
  },{reporterDirectory:true});
});

test('MRD-30 both forms keep recent tickets optional, suppress stale results and preserve the pressed submit target',async()=>{
  await withT43Fixture(async f=>{
    const staff=f.staff[0];assert.ok(staff);
    const {reporter}=await chooseReporter(staff);
    const previous=await staff.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),
      source:'PHONE',reporter,description:'合成护士站一号打印机打印不了。',location:{text:'一号室',unknown:false}});
    assert.equal(previous.status,202,previous.raw);await f.project();
    const old=object(previous.body.ticket),oldId=string(old.id),number=string(old.number);
    const facts=async()=> (await f.pool.query(`SELECT t.id,t.status,t.version,t.assignee_id,
      (SELECT count(*) FROM pilot_ticket.ticket_event WHERE ticket_id=t.id) AS events
      FROM pilot_ticket.ticket t WHERE t.id=$1`,[oldId])).rows;
    const before=await facts();
    const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1200,height:900,cookies:f.browserCookies,certificateSpki:f.certificateSpki});
    assert.ok(b);
    const evidence=await mkdtemp(join(tmpdir(),'mrd30-'));
    const name='document.querySelector("[data-manual-reporter-name]")';
    const toggle='[data-recent-reporter-tickets] button',button='document.querySelector("'+toggle+'")';
    const submit='document.querySelector("[data-action=submit-manual-report]")';
    const key=async(key:string,code:number)=>{
      for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code});
    };
    const fill=async(label:string,text:string)=>{
      const field=label==='报修人姓名'?name:'document.querySelector("[aria-label='+label+']")';
      await b.evaluate(field+'.focus();'+field+'.select()');
      await b.command('Input.insertText',{text});
    };
    const choose=async(q:string)=>{
      await fill('报修人姓名',q);
      await b.waitFor('!!document.querySelector(".reporter-suggestions [role=option]")');
      await key('ArrowDown',40);await key('Enter',13);
      await b.waitFor('!!document.querySelector("[data-reporter-state=verified]")&&'+name+'.value==="'+(q==='zm'?'张明':'李华')+'"');
    };
    const hold=async()=>{
      await b.evaluate('window.holdRecent=true;window.releaseRecent=null;window.arrived=false');
      await choose('zm');await b.waitFor('!!window.releaseRecent');
    };
    const release=async()=>{
      await b.evaluate('window.releaseRecent()');await b.waitFor('window.arrived');
      await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    };
    let step='open',failure:unknown;
    try{
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await b.evaluate(`(()=>{
        const original=fetch;window.recentReads=[];window.admissions=[];window.unexpectedWrites=[];
        window.fetch=async(path,init)=>{
          // Arm only a read started after the explicit choice. An older in-flight
          // restoration can finish after the form switches modes.
          const armed=window.holdRecent===true;
          const response=await original(path,init);
          if(path==='/api/workbench/reporter-directory/recent-tickets'){
            window.recentReads.push(response.status);
            if(window.failRecent){window.failRecent=false;return Response.json({error:{code:'P2_016_ACTION_FAILED'}},{status:503});}
            if(armed&&window.holdRecent&&!init?.signal?.aborted){
              const held=new Response(await response.arrayBuffer(),{status:response.status,headers:response.headers});
              if(init?.signal?.aborted)return held;
              window.holdRecent=false;
              await new Promise(resolve=>{window.releaseRecent=resolve});
              window.arrived=true;return held;
            }
          }else if(init?.method==='POST'&&path==='/api/workbench/reports'){
            const result=await response.clone().json();window.admissions.push({status:response.status,id:result.ticket?.id});
          }else if(init?.method==='POST'&&/take-and-start|accept|merge|cancel|dismiss|urge|send/.test(path))window.unexpectedWrites.push(path);
          return response;
        };
      })()`);
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&'+name+'.matches(":enabled")&&document.activeElement==='+name);
      step='late person switch';
      await hold();await choose('lh');await b.waitFor('window.recentReads.length===2');
      await release();
      assert.equal(await b.evaluate('!document.querySelector(".manual-recent")&&!document.body.innerText.includes('+JSON.stringify(number)+')'),true);
      step='manual fallback';
      await hold();await clickWorkbenchControl(b,'[data-action=manual-reporter-fallback]');await release();
      assert.equal(await b.evaluate('!!document.querySelector("[data-reporter-state=manual]")&&!document.querySelector(".manual-recent")'),true);
      assert.deepEqual(await b.evaluate('window.recentReads'),[200,200,200]);
      await clickWorkbenchControl(b,'[data-action=manual-reporter-directory]');
      await fill('故障位置','二号室');await fill('故障描述','合成护士站二号打印机打印不了。');
      step='failure and retry';
      await b.evaluate('window.failRecent=true');await choose('zm');
      await b.waitFor('!!document.querySelector("[data-recent-failure]")&&'+submit+'?.disabled===false');
      assert.match(string(await b.evaluate("document.querySelector('[data-recent-failure]').innerText")),/暂时无法查看.*继续登记/u);
      await image(b,evidence,'unavailable.png');
      await clickWorkbenchControl(b,'[data-recent-failure] button');
      await b.waitFor(button+'?.ariaExpanded==="false"');
      assert.equal(await b.evaluate(button+'.innerText.includes("1 张未结工单")'),true);
      assert.equal(await b.evaluate(button+'.getBoundingClientRect().top>document.querySelector("textarea[aria-label=故障描述]").getBoundingClientRect().bottom'),true);
      assert.equal(await b.evaluate('!!document.querySelector(".manual-recent a")'),false);
      await image(b,evidence,'collapsed.png');
      step='keyboard disclosure';
      await b.evaluate(button+'.focus()');await key('Enter',13);
      await b.waitFor('!!document.querySelector(".manual-recent a")');
      const summary=string(await b.evaluate("document.querySelector('.manual-recent').innerText"));
      assert.ok(summary.includes(number)&&summary.includes('一号打印机')&&summary.includes('北京时间')&&summary.includes('查看原单'));
      assert.equal(await b.evaluate("document.querySelector('.manual-recent a').getAttribute('href')"),'/workbench/app/items/ticket/'+oldId);
      assert.equal(await b.evaluate(button+'===document.activeElement'),true);
      await image(b,evidence,'expanded.png');
      const readCount=await b.evaluate('window.recentReads.length');
      await key('Enter',13);
      await b.waitFor(button+'?.ariaExpanded==="false"&&!document.querySelector(".manual-recent a")');
      assert.equal(await b.evaluate('window.recentReads.length'),readCount,'collapsing needs no new lookup');
      step='self handling';
      await clickWorkbenchControl(b,'[data-action=choose-manual-self-handling]');
      await b.waitFor('!!document.querySelector("[data-manual-team]")&&'+button+'?.ariaExpanded==="false"');
      await clickWorkbenchControl(b,toggle);await b.waitFor('!!document.querySelector(".manual-recent a")');
      await image(b,evidence,'self.png');
      assert.deepEqual(await b.evaluate('window.admissions'),[]);
      step='read original';
      await clickWorkbenchControl(b,'.manual-recent a');
      await b.waitFor('location.pathname.endsWith("/items/ticket/'+oldId+'")&&document.querySelector(".detail-body #detail-title")?.innerText.includes("一号打印机")');
      assert.deepEqual(await facts(),before);
      await b.evaluate("history.back()");
      await b.waitFor('!!document.querySelector("[data-manual-team]")&&'+name+'?.matches(":enabled")');
      await clickWorkbenchControl(b,'[data-action=choose-manual-self-handling]');
      await b.waitFor(submit+'!==null&&'+name+'?.matches(":enabled")');
      step='late press';
      // Finish the restored read, then choose again to exercise an independent late response.
      await b.waitFor('!!document.querySelector("[data-reporter-state=verified]")&&'+button+'?.ariaExpanded==="false"');
      await fill('故障位置','二号室');await fill('故障描述','合成护士站二号打印机打印不了。');await hold();
      await b.waitFor(submit+'?.disabled===false');
      await b.evaluate(submit+'.scrollIntoView({block:"nearest"})');
      const rect='(()=>{const r='+submit+'.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()';
      const target=object(await b.evaluate(rect));
      const point={x:Number(target.x),y:Number(target.y)};
      await b.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await b.command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
      // Compare two pressed frames. The design-system press transform changes
      // the unpressed bounding box fractionally, independently of data arrival.
      await b.waitFor(submit+'.matches(":active")&&'+submit+'.getAnimations().every(a=>a.playState!=="running")');
      const pressed='JSON.stringify('+submit+'.getBoundingClientRect())';
      const beforeResponse=await b.evaluate(pressed);
      await release();
      assert.equal(await b.evaluate(pressed),beforeResponse,'the response must not move the pressed button');
      assert.equal(await b.evaluate('!!document.querySelector(".manual-recent")'),false);
      assert.equal(await b.evaluate(submit+'.contains(document.elementFromPoint('+point.x+','+point.y+'))'),true);
      assert.deepEqual(await b.evaluate('window.admissions'),[]);
      await b.command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
      await b.waitFor('window.admissions.length===1&&!!document.querySelector("[data-manual-report-result]")');
      const admitted=object(await b.evaluate('window.admissions[0]'));
      assert.equal(admitted.status,202);assert.notEqual(string(admitted.id),oldId);
      assert.deepEqual(await b.evaluate('window.unexpectedWrites'),[]);
      assert.deepEqual(await facts(),before);
      const tickets=await f.pool.query<{title:string;assignee_id:string|null}>('SELECT title,assignee_id FROM pilot_ticket.ticket WHERE id=$1',[admitted.id]);
      assert.match(string(tickets.rows[0]?.title),/二号打印机/u);
      assert.equal(tickets.rows[0]?.assignee_id,null);
      assert.deepEqual(f.senderCalls,[]);
      console.log('MRD30 screenshots',evidence);
    }catch(error){
      failure=error;await image(b,evidence,'failure.png');
      console.log('MRD30 failure',step,evidence,await b.evaluate('({reads:window.recentReads,active:document.activeElement?.ariaLabel,state:document.querySelector("[data-reporter-state]")?.dataset.reporterState,team:!!document.querySelector("[data-manual-team]")})'));
    }
    await closeBrowserTestResources([()=>b.close()],failure);
    assert.deepEqual(b.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});
  },{reporterDirectory:true});
});

test('local directory contact survives stale sync, fences revoked people and encrypts phone and on-demand sex',{timeout:120000},async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory,staff=f.staff[0];assert.ok(d&&staff);
    const p=d.people[0];assert.ok(p);
    const scope=d.options.scope;
    const path='/api/workbench/reporter-directory/';
    const current=async()=>staff.get('/api/workbench/reports/capabilities');
    const choice=async()=>{
      const page=(await staff.post(path+'suggestions',{q:'zm'})).body;
      assert.ok(!JSON.stringify(page).includes(p.phone));
      const g=object((page.groups as unknown[])[0]),person=object((g.people as unknown[])[0]);
      return {directory_version:page.directory_version,person_ref:person.person_ref,relationship_ref:person.relationship_ref,department_ref:g.department_ref};
    };
    const pick=await choice();
    const read=(mode='fill')=>staff.post(path+'contact',{choice:pick,mode});
    assert.equal(d.state.detailCalls,0);
    const cache=async()=>object((await f.pool.query('SELECT * FROM reporter_private.contact WHERE source_scope=$1 AND person=$2',[scope,p.person])).rows[0]);
    assert.ok((await cache()).phone_box);assert.ok(!JSON.stringify(await cache()).includes(p.phone));
    assert.equal((await f.pool.query('SELECT * FROM directory.member_current WHERE source_scope=$1 AND phone IS NOT NULL',[scope])).rowCount,0);
    // Fix only the test database's physical clock for exact threshold equality.
    const now=Math.floor(Date.now()/1000)*1000;
    await f.pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS 'SELECT ${now}::bigint'`);
    for(const ms of [0,86400000,86400001,604800000,604800001]){
      await f.pool.query('UPDATE directory.current_snapshot SET fetched_at=platform.local_from_epoch_ms($2) WHERE source_scope=$1',[scope,now-ms]);
      const caps=await current();
      assert.equal(caps.body.reporter_directory_contact_enabled,true);
      assert.equal(caps.body.reporter_directory_phone_aged,ms>604800000?true:undefined);
      const details=await read();
      assert.equal(details.status,200,details.raw);assert.equal(details.body.phone,p.phone);
      assert.equal(details.body.sex,null);assert.equal(details.body.pending,true);
    }
    assert.equal(d.state.memberCalls,0);
    assert.equal((await read('draft')).body.phone,null);
    await d.refreshSex();
    assert.equal(d.state.detailCalls,1);
    assert.equal((await read('poll')).body.sex,'FEMALE');assert.equal((await read('poll')).body.phone,null);
    const gender=async()=>object((await f.pool.query('SELECT * FROM reporter_private.gender WHERE source_scope=$1 AND person=$2',[scope,p.person])).rows[0]);
    assert.ok((await gender()).box);assert.equal((await gender()).retry_ms,null);
    assert.equal((await read()).body.phone,p.phone);
    await d.refreshSex();assert.equal(d.state.detailCalls,1);
    await f.pool.query("UPDATE reporter_private.gender SET observed_ms=observed_ms-30*86400000::bigint WHERE person=$1",[p.person]);
    const oldSex=(await gender()).box;
    const sexOfFirst=async()=>{
      const groups=(await staff.post(path+'suggestions',{q:'zm'})).body.groups as Array<{people:Array<{sex?:string}>}>;
      return groups[0]?.people[0]?.sex;
    };
    assert.equal(await sexOfFirst(),'FEMALE');
    assert.equal(d.state.detailCalls,1);
    const oldBox=(await cache()).phone_box;
    // Authentication tags reject ciphertext substituted from a different person.
    await f.pool.query("UPDATE reporter_private.contact SET phone_box=$1 WHERE person='pb'",[oldBox]);
    await assert.rejects(async()=>{
      const other=d.people[1];assert.ok(other);
      const {localContact}=await import('../app/server/src/manual-reporter-contacts.mjs');
      const key=d.options.contactCacheKeyFile;assert.ok(key);
      await localContact(f.pool,scope,{person:other.person,employee:other.employee,version:String((await cache()).snapshot_version)},
        key,{male:'m',female:'f'},['PHONE'],'fill');
    },/authenticate|Unsupported state/iu);
    p.phone='13800000029';await d.publish();
    assert.notEqual((await cache()).phone_box,oldBox);
    assert.equal((await current()).body.reporter_directory_phone_aged,undefined);
    assert.equal((await read()).body.phone,p.phone);
    d.state.ward='合成新科室';
    await d.publish();
    assert.equal((await gender()).box,oldSex);
    assert.equal((await read('poll')).status,409);
    assert.equal(await sexOfFirst(),'FEMALE');
    await d.grant(true,[]);assert.equal(await sexOfFirst(),undefined);
    await d.grant();assert.equal(await sexOfFirst(),'FEMALE');
    assert.equal(d.state.detailCalls,1);
    const valid=await choice();
    await f.pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id=$2",[scope,p.person]);
    assert.equal((await staff.post(path+'contact',{choice:valid,mode:'fill'})).status,409);
    await d.publish();
    assert.equal((await f.pool.query('SELECT * FROM reporter_private.gender WHERE person=$1',[p.person])).rowCount,0);
    assert.equal((await f.pool.query('SELECT 1 FROM reporter_private.contact WHERE source_scope=$1 AND person=$2',[scope,p.person])).rowCount,0);
    await d.grant(false);
    assert.equal((await read()).status,403);
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:true});
});

test('local contact on both forms does not wait for WeCom, preserves edits and posts an unverified intake',{timeout:160000},async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory;assert.ok(d&&d.people[0]);
    await f.pool.query("UPDATE directory.current_snapshot SET fetched_at=fetched_at-interval '8 days' WHERE source_scope=$1",[d.options.scope]);
    for(const self of [true,false]){
      const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1200,height:900,cookies:f.browserCookies,certificateSpki:f.certificateSpki});
      assert.ok(b);
      const name='document.querySelector("[data-manual-reporter-name]")';
      const input=(label:string)=>'document.querySelector("[aria-label='+label+']")';
      const fill=async(node:string,text:string)=>{
        await b.evaluate(node+'.focus();'+node+'.select()');
        await b.command('Input.insertText',{text});
      };
      const key=async(key:string,v:number)=>{for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:v});};
      try{
        await b.waitFor('!!document.querySelector("[data-action=new-report]")');
        await b.evaluate(`(()=>{
          const send=window.fetch;window.posts=0;
          window.fetch=async(path,init)=>{
            if(path==='/api/workbench/reporter-directory/selection'){
              const r=await send(path,init);
              await new Promise(resolve=>{window.finishWeCom=resolve});
              return r;
            }
            if(path==='/api/workbench/reports'&&init?.method==='POST'){
              window.posts++;window.body=JSON.parse(init.body);
              const r=await send(path,init);window.result=r.status;return r;
            }
            return send(path,init);
          }
        })()`);
        await clickWorkbenchControl(b,'[data-action=new-report]');
        await b.waitFor(name+'?.getAttribute("role")==="combobox"');
        if(self){
          await clickWorkbenchControl(b,'[data-action=choose-manual-self-handling]');
          await b.waitFor('!!document.querySelector("[data-manual-team]")');
        }
        await b.waitFor('document.querySelector("[data-contact-aged]")?.innerText.includes("通讯录数据较旧，请核对联系电话")');
        await b.waitFor(name+'?.matches(":enabled")');
        await fill(name,'zm');
        await b.waitFor('!!document.querySelector(".reporter-suggestions [role=option]")');
        await key('ArrowDown',40);await key('Enter',13);
        await b.waitFor('!!window.finishWeCom&&'+input('联系方式')+'.value==="13800000011"');
        assert.equal(await b.evaluate(name+'.value'),'张明');
        assert.ok(await b.evaluate(input('报修人科室')+'.value'));
        await fill(input('联系方式'),'8012');
        await fill(input('故障位置'),'合成办公室');
        await fill(input('故障描述'),'合成打印机无法打印，请协助处理。');
        if(self){
          await b.evaluate('window.finishWeCom()');
          await b.waitFor('document.querySelector("[data-reporter-state=unbound]")!==null');
          assert.equal(await b.evaluate(input('联系方式')+'.value'),'8012');
          await fill(name,'lh');
          await b.waitFor(input('联系方式')+'.value===""');
        }else{
          await b.waitFor('document.querySelector("[data-action=submit-manual-report]")?.disabled===false');
          await clickWorkbenchControl(b,'[data-action=submit-manual-report]');
          await b.waitFor('window.result===202');
          await b.evaluate('window.finishWeCom()');
          assert.equal(await b.evaluate('window.posts'),1);
          assert.equal(await b.evaluate('window.body.reporter.verification'),'UNVERIFIED');
          assert.equal(await b.evaluate('window.body.reporter.contact'),'8012');
          assert.equal((await f.pool.query('SELECT * FROM reporter_private.intake_hint')).rowCount,1);
          const profiles=createTicketReporterProfileWorker({pool:f.pool,botId:'synthetic',identityHmacKey:'controlled-test-key-only',enabled:true,
            directoryPort:{async resolve(){return {status:'DEFERRED',snapshot:{}};}}});
          await profiles.runOnce();
          await d.refreshSex();
          const profile=await f.pool.query("SELECT reporter_sex FROM intake.ticket_reporter_profile WHERE source_provider='STAFF_MANUAL_REPORT'");
          assert.deepEqual(profile.rows,[{reporter_sex:'FEMALE'}]);
          assert.equal((await f.pool.query('SELECT * FROM reporter_private.intake_hint')).rowCount,0);
        }
      }finally{await b.close();}
    }
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:true,reporterProfiles:true});
});

test('shared contact cache binds source and employee, preserves corrections and classifies negative observations',{timeout:100000},async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory;assert.ok(d?.options.selection&&d.options.contactCacheKeyFile);
    const {scope,contactCacheKeyFile:file,selection}=d.options;
    const dict={male:'m',female:'f'};
    const shared=sharedReporterFields(f.pool,scope,file,dict);
    const p=d.people[0];assert.ok(p);
    const row={provider_user_id:p.person,employee_id:p.employee,nickname:p.name};
    const entry=selection.entry;
    const make=()=>createReporterPhoneDirectory({scope:entry,phones:{rootRef:'t43-approved'},sex:{rootRef:'t43-approved',dictionary:dict},
      keyProvider:()=> 'synthetic',accessTokenProvider:async()=> 'synthetic',fetchImpl:d.fetchImpl,sharedFields:()=>shared});
    const subject={memberId:p.openUserId,corpId:entry.corpId,appId:entry.agentId,namespace:'APP_OPEN_USERID' as const};
    const h5=make(),bot=make();
    try{
      assert.equal((await h5.readFields(subject))?.sex,'FEMALE');
      assert.equal(d.state.detailCalls,1);
      assert.equal((await bot.readFields(subject))?.sex,'FEMALE');
      assert.equal(d.state.detailCalls,1);
      await f.pool.query("UPDATE reporter_private.gender SET observed_ms=observed_ms-90*86400000::bigint WHERE person=$1",[p.person]);
      assert.equal((await bot.readFields(subject))?.sex,'FEMALE');
      assert.equal(d.state.detailCalls,1);
      const original=p.phone;
      p.phone='13800000088';
      const differentPhone=make();
      try{
        const result=await differentPhone.readFields(subject);
        assert.equal(result?.sex,'FEMALE');assert.equal(result?.mobile,null);
        assert.equal(d.state.detailCalls,1);
      }finally{differentPhone.close();p.phone=original;}
      const calls=d.state.memberCalls;
      p.active=false;
      assert.equal(await bot.readFields(subject),null);
      assert.ok(d.state.memberCalls>calls);
      p.active=true;
      assert.equal(await shared.read({...row,employee_id:'another'}),null);
      assert.equal(await sharedReporterFields(f.pool,scope,file,{male:'f',female:'m'}).read(row),null);
      await shared.record(row,{kind:'failure'});
      assert.equal((await shared.read(row))?.sex,'FEMALE');
      await shared.record(row,{kind:'detail',raw:'m'});
      assert.equal((await shared.read(row))?.sex,'MALE');
      const inspect=async()=>object((await f.pool.query(
        "SELECT state,retry_ms-observed_ms AS delay,box FROM reporter_private.gender WHERE person=$1",[p.person])).rows[0]);
      await shared.record(row,{kind:'conflict'});
      assert.equal(await shared.read(row),null);
      await shared.record(row,{kind:'detail',raw:null});
      const absent=await inspect();assert.equal(absent.state,'EMPTY');
      assert.ok(Math.abs(Number(absent.delay)-604800000)<1000);
      assert.equal((await bot.readFields(subject))?.sex,null);
      assert.equal(d.state.detailCalls,1);
      await f.pool.query('UPDATE reporter_private.gender SET retry_ms=0 WHERE person=$1',[p.person]);
      assert.equal(await shared.read(row),null);
      await shared.record(row,{kind:'detail',raw:'not-approved'});
      assert.deepEqual(await inspect(),{state:'UNKNOWN_CODE',delay:null,box:null});
      await shared.record(row,{kind:'conflict'});
      await shared.record(row,{kind:'failure'});
      assert.ok(Math.abs(Number((await inspect()).delay)-300000)<1000);
      await shared.record(row,{kind:'failure'});
      assert.ok(Math.abs(Number((await inspect()).delay)-600000)<1000);
      await shared.record(row,{kind:'detail',raw:'f'});
      p.employee='updated-employee';await d.publish();
      assert.equal(await shared.read(row),null);
      assert.equal((await f.pool.query('SELECT 1 FROM reporter_private.gender WHERE person=$1',[p.person])).rowCount,0);
    }finally{h5.close();bot.close();}
  },{reporterDirectory:true,localContacts:true});
});
