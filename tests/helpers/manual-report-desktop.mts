import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {object,text,withT43Fixture,type T43Fixture} from './t43-full-service-fixture.mjs';

// Supplemental local acceptance for the shipped workbench and the existing
// native process driver. This test is never copied to the desktop package.
const hash=(file:string)=>createHash('sha256').update(readFileSync(file)).digest('hex');
function prepareStage(root:string,origin:string,id:string){
  const local=path.join(root,'.local/electron'),stage=path.join(local,'temp','report-'+id);
  const driver=path.join(local,'compiled/process-driver.mjs');
  assert.ok(existsSync(driver)&&/^https:\/\/127\.0\.0\.1:\d+$/u.test(origin));
  const files=['main.mjs','updates.mjs','update-window.mjs','policy.mjs','startup-state.mjs','valley-window.mjs',
    'valley-preload.cjs','frame-playback.mjs','preload.cjs','unavailable.html','package.json','icon.ico','tray.ico','icon.png',
    'chrome.html','login-chrome.html','chrome.css','recovery-valley.jpg','valley.html','valley.css','chrome.mjs','chrome-preload.cjs',
    'startup.html','startup.css','startup.mjs','startup-preload.cjs','startup-video.mp4','startup-frames/manifest.json',
    ...Array.from({length:68},(_,index)=>'startup-frames/'+String(index).padStart(3,'0')+'.webp')];
  for(const file of files){
    const target=path.join(stage,file);mkdirSync(path.dirname(target),{recursive:true});
    copyFileSync(path.join(local,'stage',file),target);
  }
  copyFileSync(driver,path.join(stage,'process-driver.mjs'));
  const manifest=path.join(stage,'package.json'),info=object(JSON.parse(readFileSync(manifest,'utf8')));
  writeFileSync(manifest,JSON.stringify({...info,main:'process-driver.mjs'}));
  writeFileSync(path.join(stage,'desktop.config.json'),JSON.stringify({schemaVersion:1,serverOrigin:origin}));
  return stage;
}

async function until(check:()=>Promise<boolean>,reason:string,ms=35_000){
  const limit=performance.now()+ms;
  do{if(await check())return;await delay(80);}while(performance.now()<limit);
  throw Error('REPORT_WINDOW_TIMEOUT_'+reason);
}

async function startDesktop(root:string,stage:string,data:string,spki:string){
  const env:NodeJS.ProcessEnv={...process.env,WECOM_DESKTOP_DATA_ROOT:data,WECOM_DESKTOP_TEST_STAGE:stage,WECOM_DESKTOP_TEST_SPKI:spki};
  delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(path.join(root,'node_modules/electron/dist/electron.exe'),
    [stage,'--disable-features=CalculateNativeWinOcclusion','--wecom-login=official'],
    {cwd:root,env,windowsHide:false,stdio:['ignore','ignore','ignore','ipc']});
  let ready=false,next=0,stopped=false,code:number|null=null;
  const pending=new Map<number,{resolve:(result:unknown)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}>();
  child.once('error',()=>{stopped=true;});
  child.once('exit',exit=>{
    stopped=true;code=exit;
    for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('REPORT_WINDOW_CLOSED'));}
    pending.clear();
  });
  child.on('message',message=>{
    if(!message||typeof message!=='object')return;
    const row=object(message);
    if(row.ready===true){ready=true;return;}
    if(typeof row.id!=='number')return;
    const item=pending.get(row.id);
    if(!item)return;
    pending.delete(row.id);clearTimeout(item.timer);
    if(row.ok===true)item.resolve(row.result);
    else item.reject(Error('REPORT_DRIVER_REJECTED'));
  });
  const command=(action:string,expression?:string)=>new Promise<unknown>((resolve,reject)=>{
    if(!child.connected||stopped){reject(Error('REPORT_WINDOW_CLOSED'));return;}
    const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('REPORT_COMMAND_TIMEOUT_'+action));},15_000);
    pending.set(id,{resolve,reject,timer});child.send({id,action,expression});
  });
  const state=async()=>object(await command('state'));
  const evaluate=(expression:string)=>command('evaluate',expression);
  const wait=(expression:string,reason:string)=>until(async()=>!!(await evaluate(expression)),reason);
  const close=async()=>{
    if(stopped)return;
    if(child.connected)child.disconnect();
    try{await until(async()=>stopped,'SHUTDOWN',10_000);}
    catch(error){child.kill();await until(async()=>stopped,'STOPPED',8000);throw error;}
  };
  try{
    await until(async()=>{if(stopped)throw Error('REPORT_DESKTOP_EXITED');return ready;},'STARTUP');
    await until(async()=>{const s=await state();return s.visible===true&&s.viewVisible===true&&s.startupVisible===false
      &&String(s.url).includes('/workbench/app/')&&s.loginControlsVisible===true;},'BUSINESS_VIEW',50_000);
    await wait('document.querySelector("[data-realtime-status]")?.dataset.realtimeStatus==="live"','BOOTSTRAP');
  }catch(error){await close();throw error;}
  return {command,state,evaluate,wait,close,stopped:()=>stopped,exit:()=>code,pid:child.pid};
}
type Desktop=Awaited<ReturnType<typeof startDesktop>>;

async function click(d:Desktop,selector:string,frame=false){
  const view=frame?'login-chrome-evaluate':'evaluate';
  const target=JSON.stringify(selector);
  const point=object(await d.command(view,`(async()=>{
    const el=document.querySelector(${target});
    if(!el||el.matches(':disabled,[aria-disabled=true]'))return {};
    el.scrollIntoView({block:'nearest',behavior:'instant'});
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const b=el.getBoundingClientRect(),x=Math.floor(b.left+b.width/2),y=Math.floor(b.top+b.height/2);
    const hit=document.elementFromPoint(x,y);
    return {x,y,hit:!!hit&&(hit===el||el.contains(hit)),width:innerWidth};
  })()`));
  assert.equal(point.hit,true,'visible pointer target '+selector);
  const state=await d.state(),bounds=object(frame?state.loginControlsBounds:state.viewBounds);
  const scale=Number(bounds.width)/Number(point.width);
  const x=Math.round(Number(bounds.x)+Number(point.x)*scale),y=Math.round(Number(bounds.y)+Number(point.y)*scale);
  assert.ok(Number.isFinite(x)&&Number.isFinite(y));
  await d.command('click',JSON.stringify({x,y}));
}

function localLogin(f:T43Fixture){
  let actor=0,signIns=0,logouts=0,invalid=false;
  const writes:{self:boolean;status:number}[]=[];
  const activity={queries:0,details:0,recent:0};
  // The production login intent, cookies, callback and membership lookup
  // remain in place. Only the external login provider is synthetic.
  f.runtime.server.prependListener('request',(req,res)=>{
    const route=req.url?.split('?')[0],writeHead=res.writeHead.bind(res);
    res.writeHead=((status:number,...args:unknown[])=>{
      const value=args[0];
      if(value&&typeof value==='object'&&!Array.isArray(value)){
        const headers=object(value);
        if(typeof headers.location==='string'&&headers.location.startsWith('https://login.work.weixin.qq.com/')){
          const nonce=new URL(headers.location).searchParams.get('state');
          if(!nonce)invalid=true;
          headers.location=f.origin+'/workbench/callback?'+new URLSearchParams({state:nonce??'',code:'t43-staff-'+actor});
          signIns++;
        }
      }
      if(req.method==='POST'){
        if(route==='/workbench/logout'&&status===200)logouts++;
        if(route==='/api/workbench/reports'||route==='/api/workbench/reports/take-and-start')
          writes.push({self:route.endsWith('take-and-start'),status});
        else if(route==='/api/workbench/reporter-directory/suggestions')activity.queries++;
        else if(route==='/api/workbench/reporter-directory/selection')activity.details++;
        else if(route==='/api/workbench/reporter-directory/recent-tickets')activity.recent++;
      }
      return Reflect.apply(writeHead,res,[status,...args]);
    }) as typeof res.writeHead;
  });
  return {change:()=>{actor=2;},stats:()=>({invalid,signIns,logouts,writes,activity})};
}

async function acceptance(folder:string){
  const root=process.env.TS_MIGRATION_TEST_SOURCE_ROOT,runtime=process.env.TS_MIGRATION_TEST_RUNTIME_ROOT;
  assert.ok(root&&runtime&&process.platform==='win32'&&path.resolve(root)===process.cwd());
  assert.equal(path.join(root,'.build/runtime'),path.resolve(runtime));
  assert.equal(process.env.TS_MIGRATION_TEST_DB_ISOLATED,'1');
  const url=new URL(process.env.PILOT_DATABASE_URL??'invalid');
  assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/migration_ci');
  assert.ok(path.isAbsolute(folder)&&!existsSync(folder));
  const outside=path.relative(root,folder);assert.ok(path.isAbsolute(outside)||outside.startsWith('..'+path.sep));
  mkdirSync(folder,{recursive:true});
  const id=randomUUID(),data=path.join(root,'.local/electron/profiles','report-'+id);
  mkdirSync(data,{recursive:true});
  const manifest=path.join(runtime,'build-manifest.json');
  const identity={head:object(object(JSON.parse(readFileSync(manifest,'utf8'))).source).head,manifest:hash(manifest),
    electron:hash(path.join(root,'node_modules/electron/dist/electron.exe')),driver:hash(path.join(root,'.local/electron/compiled/process-driver.mjs'))};
  const output=(name:string,value:unknown)=>writeFileSync(path.join(folder,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  output('identity',{...identity,id});console.log('MRD38_OWNED',id);
  await withT43Fixture(async f=>{
    const login=localLogin(f),stage=prepareStage(root,f.origin,id);
    const processes:Desktop[]=[],steps:Record<string,unknown>[]=[];
    const checkpoint=(event:string,details:Record<string,unknown>={})=>{
      steps.push({event,ms:Math.round(performance.now()),...details});
      console.log('MRD38',event);writeFileSync(path.join(folder,'steps.json'),JSON.stringify(steps,null,2)+'\n');
    };
    const launch=async()=>{
      const instance=await startDesktop(root,stage,data,f.certificateSpki);
      processes.push(instance);checkpoint('ready',{process:instance.pid,signIns:login.stats().signIns});return instance;
    };
    const capture=async(d:Desktop,name:string)=>{
      const file=text(await d.command('workbench-screenshot'));
      assert.equal(file,path.join(data,'restored-workbench.png'));
      const target=path.join(folder,name+'.png');
      copyFileSync(file,target);checkpoint(name,{sha256:hash(target)});
    };
    const resize=async(d:Desktop,width:number,height:number)=>{
      await d.command('resize',JSON.stringify([width,height]));
      await until(async()=>{
        const state=await d.state(),box=object(state.windowBounds);
        return box.width===width&&box.height===height&&state.viewVisible===true;
      },'RESIZE');
      const metrics=object(await d.evaluate('({width:innerWidth,height:innerHeight,scale:devicePixelRatio})'));
      checkpoint('native-size',{width,height,metrics});
    };
    const quit=async(d:Desktop)=>{
      await click(d,'#menu',true);
      await until(async()=>!!await d.command('login-chrome-evaluate','document.querySelector("#moreMenu")?.hidden===false'),'OPEN_MENU');
      assert.equal(await d.command('login-chrome-evaluate','document.querySelector("#menuQuit").innerText'),'退出应用');
      assert.equal((await d.state()).dialogs,0);
      await click(d,'#menuQuit',true).catch(error=>{if(!d.stopped())throw error;});
      await until(async()=>d.stopped(),'QUIT',10_000);
      assert.equal(d.exit(),0);
      checkpoint('quit',{code:d.exit()});
    };
    const action=(name:string)=>'[data-action="'+name+'"]';
    const input='[data-manual-reporter-name]',ready='document.querySelector("[data-manual-reporter-name]")?.matches(":enabled")===true';
    const proof='!!document.querySelector("[data-reporter-state=verified]")';
    const saved='document.querySelector("[data-manual-report-draft-status]")?.innerText.includes("草稿已保存")';
    const field=(label:string)=>'document.querySelector("[aria-label='+label+']")';
    const put=async(d:Desktop,label:string,value:string)=>{
      await d.evaluate(`(()=>{
        const el=${field(label)},type=el instanceof HTMLTextAreaElement?HTMLTextAreaElement:HTMLInputElement;
        el.focus();Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(el,${JSON.stringify(value)});
        el.dispatchEvent(new InputEvent('input',{data:${JSON.stringify(value)},inputType:'insertText',bubbles:true}));return true;
      })()`);
      await d.wait(field(label)+'.value==='+JSON.stringify(value),'FIELD');
    };
    const choose=async(d:Desktop,term:'zm'|'lh')=>{
      await put(d,'报修人姓名',term);
      await d.wait('!!document.querySelector(".reporter-suggestions [role=option]")','SUGGESTIONS');
      await click(d,'.reporter-suggestions [role=option]');
      await d.wait(proof+'&&'+field('报修人姓名')+'.value==="'+(term==='zm'?'张明':'李华')+'"','CHOSEN');
    };
    try{
      const d=await launch();
      await resize(d,900,650);
      await d.wait('!!document.querySelector("[data-action=new-report]:enabled")','NEW_REPORT');
      await click(d,action('new-report'));
      await d.wait(ready+'&&document.activeElement.ariaLabel==="报修人姓名"','NAME_FOCUS');
      await d.command('tab');
      await d.wait('document.activeElement?.ariaLabel==="联系方式"','TAB_CONTACT');
      await click(d,input);
      await d.evaluate(`(()=>{
        const el=document.activeElement;
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        el.dispatchEvent(new CompositionEvent('compositionupdate',{data:'z',bubbles:true}));return true;
      })()`);
      await delay(200);
      assert.equal(login.stats().activity.queries,0);
      await d.evaluate("document.activeElement.dispatchEvent(new CompositionEvent('compositionupdate',{data:'zm',bubbles:true}))");
      await d.wait('!!document.querySelector(".reporter-suggestions [role=option]")','PREEDIT');
      assert.equal(login.stats().activity.queries,1);
      await capture(d,'preedit');
      await d.evaluate("document.activeElement.dispatchEvent(new CompositionEvent('compositionend',{data:'',bubbles:true}))");
      await click(d,'[aria-label=故障位置]');
      await d.wait('!document.querySelector(".reporter-suggestions")&&!document.querySelector("[data-picked-reporter]")','BLUR');
      await choose(d,'zm');
      await d.wait('document.activeElement?.ariaLabel==="故障位置"','AFTER_SELECTION');
      assert.equal(await d.evaluate(field('联系方式')+'.value'),'13800000011');
      await put(d,'故障位置','一楼');await put(d,'故障描述','合成第一通，打印机无法打印。');
      await click(d,action('return-workbench'));
      await d.wait('!!document.querySelector("[data-action=new-report]:enabled")','HOME');
      await click(d,action('new-report'));
      await d.wait(ready+'&&'+proof+'&&'+field('故障描述')+'.value.includes("第一通")','RESTORE');
      assert.equal(login.stats().activity.details,1);
      await capture(d,'restored-minimum');
      await click(d,action('new-manual-draft'));
      await d.wait(ready+'&&'+field('报修人姓名')+'.value===""','NEXT_DRAFT');
      await choose(d,'lh');
      await d.wait('document.activeElement?.ariaLabel==="联系方式"','MISSING_CONTACT');
      await put(d,'联系方式','8122');await put(d,'故障位置','二楼');
      await put(d,'故障描述','合成第二通，打印机无法打印。');
      await click(d,action('choose-manual-self-handling'));
      await d.wait('document.querySelector("[data-manual-team] [data-slot=select-trigger]")?.matches(":enabled")&&'+proof,'TEAM');
      await click(d,'[data-manual-team] [data-slot=select-trigger]');
      await d.wait('!!document.querySelector("[role=option][data-key=PILOT_IT]")','TEAMS');
      await click(d,'[role=option][data-key=PILOT_IT]');
      await d.wait('document.querySelector("[data-manual-team] select").value==="PILOT_IT"&&'+saved,'SECOND_SAVED');
      await d.wait('document.querySelector("[data-action=show-manual-drafts]")?.innerText.includes("2")','TWO_DRAFTS');
      await click(d,action('show-manual-drafts'));
      await d.wait('document.querySelectorAll(".manual-draft-row").length===2','TWO_PREVIEWS');
      assert.equal(await d.evaluate('!document.querySelector(".manual-draft-row").parentElement.innerText.includes("13800000011")'),true);
      await capture(d,'two-drafts');
      await click(d,action('show-manual-drafts'));
      await click(d,'#close',true);
      await until(async()=>(await d.state()).visible===false,'TRAY');
      assert.equal(await d.command('second-instance'),0);
      await until(async()=>(await d.state()).visible===true,'REOPEN');
      await d.wait(field('故障描述')+'.value.includes("第二通")&&document.querySelector("[data-manual-team] select").value==="PILOT_IT"','TRAY_CONTENT');
      checkpoint('tray-reentry',{dialogs:(await d.state()).dialogs});
      await resize(d,1440,960);
      await d.wait('document.querySelector("[data-action=submit-manual-self-handling]")?.disabled===false','SUBMIT_ENABLED');
      await capture(d,'wide-self');
      const narrow=object(await d.evaluate(`(async()=>{
        const f=document.querySelector('[data-manual-report-form]');f.style.width='488px';
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const a=f.querySelector('[aria-label=报修人姓名]').getBoundingClientRect();
        const b=f.querySelector('[aria-label=联系方式]').getBoundingClientRect();
        return {width:f.clientWidth,stack:b.top>a.bottom,fits:f.scrollWidth===f.clientWidth};
      })()`));
      assert.deepEqual(narrow,{width:488,stack:true,fits:true});
      await click(d,'[aria-label=故障位置]');assert.equal(await d.evaluate('document.activeElement.ariaLabel'),'故障位置');
      await capture(d,'narrow');
      assert.deepEqual(login.stats().writes,[]);
      await click(d,action('submit-manual-self-handling'));
      await d.wait('!!document.querySelector("[data-outcome=started]")','STARTED');
      await capture(d,'started');
      await click(d,action('next-manual-report'));
      await d.wait(ready+'&&document.activeElement.ariaLabel==="报修人姓名"&&'+field('报修人姓名')+'.value===""','CONTINUE');
      assert.equal(await d.evaluate('!document.querySelector("[data-picked-reporter],[data-manual-team]")&&'+field('联系方式')+'.value===""'),true);
      await click(d,action('show-manual-drafts'));
      await d.wait('document.querySelectorAll(".manual-draft-row").length===1&&document.querySelector(".manual-draft-row").innerText.includes("张明")','OTHER_CALL');
      await click(d,action('open-manual-draft'));
      await d.wait(ready+'&&'+proof+'&&'+field('故障描述')+'.value.includes("第一通")','BACK_TO_FIRST');
      assert.equal(login.stats().activity.details,2);
      await click(d,action('submit-manual-report'));
      await d.wait('document.querySelector("[data-manual-report-result] [data-action=next-manual-report]")?.dataset.tone==="primary"','ACCEPTED');
      await capture(d,'accepted');
      await click(d,action('next-manual-report'));
      await d.wait(ready+'&&document.activeElement.ariaLabel==="报修人姓名"','CONTINUE_AGAIN');
      await choose(d,'zm');
      await d.wait('document.querySelector("[data-recent-reporter-tickets] button")?.innerText.includes("1 张未结工单")','RECENT');
      await click(d,'[data-recent-reporter-tickets] button');
      await d.wait('!!document.querySelector(".manual-recent a")','RECENT_EXPANDED');
      await put(d,'故障描述','合成未提交的第三通');
      await d.wait(saved,'SAVED_BEFORE_QUIT');
      await capture(d,'before-quit');
      await quit(d);
      const again=await launch();
      await again.wait('!!document.querySelector("[data-action=new-report]:enabled")','RESTART');
      await click(again,action('new-report'));
      await again.wait(ready+'&&'+proof+'&&'+field('故障描述')+'.value==="合成未提交的第三通"','RESTART_DRAFT');
      await capture(again,'restart-draft');
      login.change();const before=login.stats().signIns;
      // Reconnect intentionally reuses a valid session. The account menu
      // first clears that session and the original operator's local drafts.
      await resize(again,1440,960);
      await click(again,'.sidebar [data-action=open-user-menu]');
      await again.wait('!!document.querySelector("[data-action=logout-workbench]")','LOGOUT_MENU');
      await click(again,action('logout-workbench'));
      checkpoint('logout');
      await until(async()=>login.stats().signIns>before,'NEW_LOGIN');
      await again.wait('!!document.querySelector("[data-action=new-report]:enabled")','SECOND_USER');
      assert.equal(await again.evaluate('(async()=>(await (await fetch("/api/lifecycle/bootstrap")).json()).principal_id)()'),f.principals[2]);
      await click(again,action('new-report'));
      await again.wait(ready+'&&document.querySelector("[data-action=show-manual-drafts]")?.innerText.includes("0")','SECOND_BLANK');
      for(const label of ['报修人姓名','联系方式','报修人科室','故障位置','故障描述'])assert.equal(await again.evaluate(field(label)+'.value'),'');
      assert.equal(await again.evaluate('!document.body.innerText.includes("第三通")&&!document.querySelector("[data-picked-reporter],.manual-recent")'),true);
      await capture(again,'switched');
      await put(again,'报修人姓名','合成临时输入');
      await quit(again);
      const actual=await f.pool.query(`SELECT t.status,t.assignee_id,c.contact_source
        FROM workbench_reporter.manual_report_contact c JOIN pilot_ticket.ticket t ON t.source_intake_id=c.intake_id
        ORDER BY c.captured_epoch_ms`);
      assert.equal(actual.rows.length,2);
      assert.deepEqual(actual.rows[0],{status:'IN_PROGRESS',assignee_id:f.principals[0],contact_source:'MANUAL'});
      assert.equal(actual.rows[1]?.assignee_id,null);assert.equal(actual.rows[1]?.contact_source,'DIRECTORY');
      assert.equal(f.senderCalls.length,0);
      const stats=login.stats();
      assert.equal(stats.invalid,false);assert.equal(stats.logouts,1);assert.equal(stats.activity.details,3);
      assert.deepEqual(stats.writes,[{self:true,status:202},{self:false,status:202}]);
      output('assertions',{...stats,dialogs:0,records:2,started:1,provider:'LOCAL_SYNTHETIC',profile:id,
        composition:'renderer-events',tray:'REAL_CLOSE_AND_SECOND_INSTANCE',dialogsObservedBy:'process-driver'});
    }catch(error){
      const d=processes.at(-1);
      if(d&&!d.stopped()){
        await capture(d,'failure').catch(()=>{});
        const details=await d.state().catch(()=>null);
        if(details)output('failure-state',{visible:details.visible,view:details.viewVisible,login:details.loginControlsVisible,
          bounds:details.windowBounds,dialogs:details.dialogs,activity:login.stats()});
      }
      throw error;
    }finally{
      for(const p of processes)await p.close();
    }
  },{reporterDirectory:true});
  output('released',{closed:true});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,folder]=process.argv.slice(2);
  assert.ok(process.argv.length===4&&mode==='--verify'&&folder&&process.env.WECOM_DESKTOP_INTEGRATION==='true');
  await acceptance(folder);
}
