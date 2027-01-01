import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {copyFileSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {withT43Fixture,object,text,version} from './helpers/t43-full-service-fixture.mjs';
import {start,complete,get,post} from './helpers/t43-service-actions.mjs';
import {createYxxBrowserFixture} from './helpers/p2-g2-yixiaoxiu-browser.mjs';
import {createP2016Runtime} from './helpers/isolated-workbench-runtime.mjs';
import type {P2016EnabledRuntime} from '../app/server/src/p2-016-runtime.mjs';
import {createWeComWorkbenchAuthentication} from '../app/server/src/p2-016-workbench-wecom-auth.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {migrateWorkbenchAuth} from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import {migrateServiceClosure} from '../app/server/scripts/service-closure-migrate.mjs';
import {migrateCompletionDismissal} from '../app/server/scripts/completion-dismissal-migrate.mjs';
import {migrateNotificationVocabulary} from '../app/server/scripts/notification-vocabulary-migrate.mjs';
import {migrateSystemClosureRestore} from '../app/server/scripts/system-closure-restore-migrate.mjs';
import {migrateTicketTerminalAt} from '../app/server/scripts/ticket-terminal-at-migrate.mjs';
import {applyCard42cMigrations} from './helpers/full-schema-migrations.mjs';
import {migrateRealtimeStreamTail} from '../app/server/scripts/realtime-stream-tail-migrate.mjs';

interface DesktopProcess {child:ChildProcess;command:(action:string,expression?:string)=>Promise<unknown>;evaluate:(expression:string)=>Promise<unknown>;wait:(expression:string)=>Promise<void>;close:()=>Promise<void>}
interface DesktopFixtures {
 create:(dir:string)=>void;seal:(dir:string)=>void;track:(child:ChildProcess)=>void;finish:()=>boolean;
}
async function launchDesktop(resources:DesktopFixtures,root:string,stage:string,spki:string,name:string,entry:'official'|'embedded'='official'):Promise<DesktopProcess>{
 const data=path.join(root,'.local/electron/profiles',name);resources.create(data);
 const env:NodeJS.ProcessEnv={...process.env,WECOM_DESKTOP_DATA_ROOT:data,WECOM_DESKTOP_TEST_STAGE:stage,WECOM_DESKTOP_TEST_SPKI:spki};delete env.ELECTRON_RUN_AS_NODE;
 // Observe real GUI startup; the driver must not override a hidden-launch flag by showing it itself.
 // The provider stays blocked by the test driver; official is the default for the business scenario.
 // Match the native navigation fixture. Unrelated windows can occlude the startup player
 // even when the test window is focused. Explicit hide/show is still exercised below.
 const child=spawn(path.join(root,'node_modules/electron/dist/electron.exe'),[stage,'--disable-features=CalculateNativeWinOcclusion',...(entry==='official'?['--wecom-login=official']:[])],{cwd:root,env,windowsHide:false,stdio:['ignore','pipe','pipe','ipc']});
 resources.track(child);
 let nextId=1,ready=false;const pending=new Map<number,{resolve:(v:unknown)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
 const log:string[]=[];child.stderr?.on('data',(chunk:Buffer)=>{if(log.length<50)log.push(chunk.toString());});
 child.on('message',value=>{if(!value||typeof value!=='object')return;const r=object(value);if(r.ready===true){ready=true;return;}if(typeof r.id!=='number')return;const slot=pending.get(r.id);if(!slot)return;pending.delete(r.id);clearTimeout(slot.timer);if(r.ok===true)slot.resolve(r.result);else slot.reject(Error(String(r.error)));});
 child.on('exit',()=>{for(const slot of pending.values()){clearTimeout(slot.timer);slot.reject(Error('DESKTOP_PROCESS_EXITED'));}pending.clear();});
 const command=(action:string,expression?:string):Promise<unknown>=>new Promise((resolve,reject)=>{const id=nextId++,timer=setTimeout(()=>{pending.delete(id);reject(Error('DESKTOP_COMMAND_TIMEOUT:'+action));},20_000);pending.set(id,{resolve,reject,timer});child.send({id,action,...(expression===undefined?{}:{expression})});});
 const evaluate=(expression:string)=>command('evaluate',expression);
 const wait=async(expression:string)=>{const deadline=Date.now()+40_000;while(Date.now()<deadline){if(await evaluate(expression))return;await delay(100);}throw Error('DESKTOP_CONDITION_TIMEOUT:'+expression);};
 const close=async()=>{if(child.exitCode!==null)return;const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));if(child.connected)child.disconnect();await Promise.race([exited,delay(10_000).then(()=>{if(child.exitCode===null){child.kill();throw Error('DESKTOP_CLEANUP_TIMEOUT');}})]);};
 try{const deadline=Date.now()+20_000;while(!ready&&Date.now()<deadline){if(child.exitCode!==null)throw Error('DESKTOP_START_FAILED:'+log.join('').slice(-1200));await delay(100);}assert.ok(ready,'actual Electron process must start');return {child,command,evaluate,wait,close};}catch(error){writeFileSync(path.join(data,'startup-diagnostic.log'),log.join(''));try{await close();}catch(cleanup){throw new AggregateError([error,cleanup],'DESKTOP_START_AND_CLEANUP_FAILED');}throw error;}
}
const jsonPost=(route:string,body:Record<string,unknown>)=>`(async()=>{const bootstrap=await (await fetch('/api/lifecycle/bootstrap')).json();const body=${JSON.stringify(body)};const response=await fetch(${JSON.stringify(route)},{method:'POST',headers:{'content-type':'application/json','x-csrf-token':bootstrap.csrf_token,'idempotency-key':body.client_command_id,'if-match':'"'+body.expected_version+'"'},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};})()`;

test('Windows Electron official fallback uses real staff sessions and formal bundle for three-person closure, hidden reminders and authority loss',{
 timeout:240_000,skip:process.platform!=='win32'||process.env.WECOM_DESKTOP_INTEGRATION!=='true'?'Explicit Windows Electron integration entry required':false,
},()=>withT43Fixture(async f=>{
 const root=path.resolve(process.env.TS_MIGRATION_TEST_SOURCE_ROOT??process.cwd());
 assert.ok(existsSync(path.join(root,'.local/electron/stage/main.mjs')),'desktop Build must prepare an allowlisted stage');
 const authMigration={databaseUrl:f.databaseUrl,mode:'apply'};
 await migrateWorkbenchAuth(authMigration);
 await migrateServiceClosure({databaseUrl:f.databaseUrl,mode:'apply'});await migrateCompletionDismissal({databaseUrl:f.databaseUrl,mode:'apply'});await migrateNotificationVocabulary({databaseUrl:f.databaseUrl,mode:'apply'});await migrateSystemClosureRestore({databaseUrl:f.databaseUrl,mode:'apply'});await migrateTicketTerminalAt({databaseUrl:f.databaseUrl,mode:'apply'});await applyCard42cMigrations(f.databaseUrl);
 await migrateRealtimeStreamTail({databaseUrl:f.databaseUrl,mode:'apply'});
 const access=createPilotAccessService({pool:f.pool}),principals:string[]=[];
 for(let i=0;i<3;i++)principals.push((await access.upsertPrincipal({wecomUserId:'desktop-staff-'+i,displayName:'桌面合成人员'+i,roles:['DISPATCHER','HANDLER'],resolverTeamIds:['PILOT_IT']})).id);
 let actor=0,auth:ReturnType<typeof createWeComWorkbenchAuthentication>|undefined,runtime:P2016EnabledRuntime|undefined;
 let ready:Promise<unknown>=Promise.resolve();const codes=new Map<string,string>();let readWrites=0,activityWrites=0,holdQr=true,heldQrRequests=0,authOffset=-6*60_000,shortFirstIntent=true,confirmations=0;
 const realtimeResponses: Array<{path: string; status: number}> = [];
 let heldPage:string|undefined,restoreRequests=0,releasePage=()=>{};
 const resumePage=new Promise<void>(resolve=>{releasePage=resolve;});
 const tls=await createYxxBrowserFixture({pool:f.pool,createApp:({origin}:{origin:string})=>{
  auth=createWeComWorkbenchAuthentication({pool:f.pool,publicOrigin:origin,corpId:'desktop-test',agentId:'1000001',identityHashKey:'desktop-synthetic-identity-secret',now:()=>Date.now()+authOffset,accessTokenProvider:async()=> 'synthetic-only',fetchImpl:async(input,init)=>{
   const url=new URL(String(input));assert.equal(url.origin,'https://qyapi.weixin.qq.com');
   if(url.pathname.endsWith('/batch/userid_to_openuserid')){const body=object(JSON.parse(String(init?.body)));assert.ok(Array.isArray(body.userid_list));return new Response(JSON.stringify({errcode:0,open_userid_list:body.userid_list.map(userid=>({userid,open_userid:'open-'+String(userid)}))}));}
   confirmations++;const code=url.searchParams.get('code')??'',userid=codes.get(code);codes.delete(code);return new Response(JSON.stringify(userid?{errcode:0,userid}:{errcode:40029}));
  },profileReader:async id=>({openUserId:id,displayName:'企业微信合成姓名'+id.slice(-1),departmentName:'合成信息科',checkedEpochMs:String(Date.now())})});ready=auth.initialize();
  const created=createP2016Runtime({pool:f.pool,publicOrigin:origin,listenPort:0,workbenchAuthentication:auth,
   flags:{TICKET_LIFECYCLE_WORKBENCH_ENABLED:true},gatewayEnabled:false,senderEnabled:false,externalSendEnabled:false,
   workbenchRealtimeEnabled:true,workbenchRemindersEnabled:true,workbenchPersonalReadEnabled:true,workbenchActivityEnabled:true,
   workbenchInternalNotesEnabled:true,ticketSelfHandlingEnabled:true,ticketAssignmentEnabled:true,ticketStaffCompletionEnabled:true,ticketReopenRoundsEnabled:true});
  runtime=created;
  return createServer((request,response)=>{void ready.then(async()=>{
   const url=new URL(request.url??'/',origin);
   if(request.method==='GET'&&url.pathname===heldPage){restoreRequests++;await resumePage;}
   if(url.pathname==='/workbench/synthetic-provider'){
    if(holdQr){heldQrRequests++;response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});response.end(`<!doctype html><h1 data-synthetic-qr-generation="${heldQrRequests}">合成企业微信二维码登录</h1>`);return;}
    const code=randomUUID();codes.set(code,'open-desktop-staff-'+actor);response.writeHead(303,{location:origin+'/workbench/callback?state='+url.searchParams.get('state')+'&code='+code});response.end();return;
   }
   if(request.method==='POST'&&/read-position|read-cursor/u.test(url.pathname))readWrites++;
   if(request.method==='POST'&&url.pathname==='/api/workbench/activity')activityWrites++;
   const original=response.writeHead.bind(response);
   response.writeHead=((status:number,...args:unknown[])=>{
    if (realtimeResponses.length < 30 && (url.pathname === '/api/realtime/events' || url.pathname === '/api/lifecycle/bootstrap' || (url.pathname.startsWith('/api/') && status >= 400))) {
     realtimeResponses.push({path: url.pathname.replace(/\b[\da-f]{8}-[\da-f-]{27}\b/giu, ':id'), status});
    }
    const headers=args[0];if(headers&&typeof headers==='object'&&!Array.isArray(headers)){
     const value=headers as Record<string,unknown>;
     if(url.pathname==='/workbench/desktop'&&status===302){const cookies=value['set-cookie'];assert.ok(Array.isArray(cookies));assert.ok(cookies.some(cookie=>String(cookie).includes('Max-Age=300')));if(shortFirstIntent){value['set-cookie']=cookies.map(cookie=>String(cookie).replace('Max-Age=300','Max-Age=2'));shortFirstIntent=false;}}
     if(typeof value.location==='string'&&value.location.startsWith('https://login.work.weixin.qq.com/'))value.location=origin+'/workbench/synthetic-provider?state='+new URL(value.location).searchParams.get('state');
    }
    return Reflect.apply(original,response,[status,...args]);
   }) as typeof response.writeHead;
   created.server.emit('request',request,response);
  }).catch(()=>{response.writeHead(503);response.end();});});
 }});
 assert.ok(tls,'owned TLS fixture must start');
 const processes:DesktopProcess[]=[],runId=randomUUID();
 const helpers=await import(pathToFileURL(path.join(root,'.local/electron/compiled/fixture-resources.mjs')).href) as {desktopFixtures:(dir:string)=>DesktopFixtures};
 const resources=helpers.desktopFixtures(root);
 try{
  const stage=path.join(root,'.local/electron/temp','process-stage-'+runId);resources.create(stage);
  const startupFiles=['main.mjs','updates.mjs','update-window.mjs','policy.mjs','startup-state.mjs','valley-window.mjs','valley-preload.cjs','frame-playback.mjs','preload.cjs','unavailable.html','package.json','icon.ico','tray.ico','icon.png','chrome.html','login-chrome.html','chrome.css','recovery-valley.jpg','valley.html','valley.css','chrome.mjs','chrome-preload.cjs','startup.html','startup.css','startup.mjs','startup-preload.cjs','startup-video.mp4','startup-frames/manifest.json',...Array.from({length:68},(_,index)=>'startup-frames/'+String(index).padStart(3,'0')+'.webp')];
  for(const file of startupFiles){const target=path.join(stage,file);mkdirSync(path.dirname(target),{recursive:true});copyFileSync(path.join(root,'.local/electron/stage',file),target);}
  copyFileSync(path.join(root,'.local/electron/compiled/process-driver.mjs'),path.join(stage,'process-driver.mjs'));
  // Load the staged app as a package so the local title bar uses the client version.
  const manifest=path.join(stage,'package.json'),info=object(JSON.parse(readFileSync(manifest,'utf8')));
  writeFileSync(manifest,JSON.stringify({...info,main:'process-driver.mjs'}));
  writeFileSync(path.join(stage,'desktop.config.json'),JSON.stringify({schemaVersion:1,serverOrigin:tls.origin}));
  resources.seal(stage);
  // The real Electron window uses the embedded entry with its external provider blocked.
  // Check the failure/recovery surface at the native minimum without treating the synthetic failure as a provider outage.
  let embedded:DesktopProcess|undefined;
  try{
   authOffset=0;embedded=await launchDesktop(resources,root,stage,tls.certificateSpki,'integration-'+runId+'-minimum','embedded');
   await embedded.command('resize','[900,650]');
   await embedded.wait('document.getElementById("desktop-login")?.dataset.loginPanel==="failed"&&document.body?.dataset.loginScene==="ready"');
   const geometry=object(await embedded.evaluate(`(()=>{const status=document.getElementById('login-status'),button=document.getElementById('retry-login'),link=document.querySelector('.login-panel-recovery a');const s=status.getBoundingClientRect(),b=button.getBoundingClientRect(),l=link.getBoundingClientRect(),hit=(node,r)=>{const found=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return found===node||node.contains(found);};return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,statusTop:s.top,statusBottom:s.bottom,buttonBottom:b.bottom,linkBottom:l.bottom,buttonHit:hit(button,b),linkHit:hit(link,l)};})()`));
   assert.equal(geometry.width,900);assert.ok(typeof geometry.height==='number'&&geometry.height>0);
   for(const key of ['statusTop','statusBottom','buttonBottom','linkBottom'] as const)assert.equal(typeof geometry[key],'number');
   assert.ok(Number(geometry.statusTop)>=0&&Number(geometry.statusBottom)<=Number(geometry.height)&&Number(geometry.buttonBottom)<=Number(geometry.height)&&Number(geometry.linkBottom)<=Number(geometry.height));
   assert.equal(geometry.buttonHit,true);assert.equal(geometry.linkHit,true);console.log('ELECTRON_MINIMUM_EMBEDDED_RECOVERY',JSON.stringify({...geometry,provider:'BLOCKED_SYNTHETIC'}));
  }finally{await embedded?.close();authOffset=-6*60_000;}
  for(actor=0;actor<3;actor++){
   const desktop=await launchDesktop(resources,root,stage,tls.certificateSpki,'integration-'+runId+'-'+actor);processes.push(desktop);
   if(actor===0){
    await desktop.wait('document.body?.innerText.includes("合成企业微信二维码登录")');
    assert.equal(heldQrRequests,1);authOffset=0;
    const renewed=Date.now()+8000;while(heldQrRequests<2&&Date.now()<renewed)await delay(50);
    assert.equal(heldQrRequests,2,'an expired waiting intent must be replaced before the first phone confirmation');
    await desktop.wait('document.querySelector("[data-synthetic-qr-generation]")?.dataset.syntheticQrGeneration === "2"');
    assert.equal(confirmations,0);holdQr=false;
    await desktop.evaluate('location.reload();true');
   }
   try {
    await desktop.wait('document.querySelector("[data-realtime-status]")?.dataset.realtimeStatus==="live"');
   } catch (error) {
    const phase = await desktop.evaluate('(async()=>({path: location.pathname, realtime: document.querySelector("[data-realtime-status]")?.dataset.realtimeStatus, native: await window.workbenchDesktop?.getState(), online: navigator.onLine, visibility: document.visibilityState}))()').catch(() => null);
    const native = await desktop.command('state').then(value => ({startupVisible: object(value).startupVisible, visible: object(value).visible})).catch(() => null);
    console.error('DESKTOP_REALTIME_WAIT_CONTEXT', JSON.stringify({actor, confirmations, heldQrRequests, phase, native, realtimeResponses}));
    throw error;
   }
   if(actor===0){assert.equal(confirmations,1,'the real PG/OAuth path accepts the first confirmation after renewal');heldQrRequests=0;}
   assert.equal(await desktop.evaluate('(async()=> (await (await fetch("/api/lifecycle/bootstrap")).json()).principal_id)()'),principals[actor]);
   await desktop.wait('document.querySelector(".account")?.textContent.includes("企业微信合成姓名'+actor+'")&&document.querySelector(".account")?.textContent.includes("合成信息科")');
   assert.equal(await desktop.evaluate('Boolean(document.querySelector("aside .brand"))||document.querySelector(".topbar").innerText.includes("旧管理端")'),false);
   // The fused header keeps the live status and a single team label in the sidebar.
   assert.equal(await desktop.evaluate('document.querySelector(".connection-status[data-realtime-status=live]")?.textContent'),'实时更新中');
   assert.equal(await desktop.evaluate('document.querySelector("[data-sidebar-team]")?.textContent'),'信息服务团队');
   await desktop.wait('document.querySelector(".desktop-header .ds-board-page-header h1")?.textContent==="团队工作台"');
   assert.equal(await desktop.evaluate('document.querySelectorAll("h1").length===1&&!document.querySelector("[data-breadcrumb-team]")&&typeof window.desktopChrome==="undefined"'),true);
   if(actor===0){
    const native=object(await desktop.command('state')),corner=object(native.loginControlsBounds);
    assert.equal(object(native.viewBounds).y,0);assert.equal(native.loginControlsVisible,true);
    assert.equal(await desktop.command('login-chrome-evaluate','document.querySelectorAll(".window-actions button:not([hidden])").length'),4);
    assert.equal(await desktop.evaluate(`(()=>{
      const drag=document.querySelector('.desktop-drag'),end=document.querySelector('.topbar-actions').getBoundingClientRect().right;
      return getComputedStyle(drag).getPropertyValue('app-region')==='drag'&&drag.offsetWidth>0&&end<=${Number(corner.x)}
        &&document.querySelector('.desktop-header').offsetHeight===${Number(corner.height)};
    })()`),true,'the drag target and web actions leave the native controls clear');
    // Hold only the document GET. The real retry timer must drive both transitions without a click.
    const previousPath=text(await desktop.evaluate('location.pathname'));
    const chrome=(expression:string)=>desktop.command('chrome-evaluate',expression);
    const waitChrome=async(expression:string)=>{
     const deadline=Date.now()+10000;
     while(Date.now()<deadline){
      if(await chrome(expression))return;
      await delay(50);
     }
     assert.fail('Desktop recovery timed out waiting for '+expression);
    };
    const capture=async(phase:'offline'|'reconnecting')=>{
     await waitChrome(`document.querySelector('[data-recovery="${phase}"]:not([hidden]) .connection-landscape')?.naturalWidth>0`);
     assert.equal(await chrome('document.querySelector("[data-connection-title]").textContent'),phase==='offline'?'工作台已离线':'正在重新连接');
     assert.equal(await chrome('document.getElementById("reconnect").disabled'),phase==='reconnecting');
     assert.equal(await chrome('document.querySelector(".connection-spinner").checkVisibility()'),phase==='reconnecting');
     const state=object(await desktop.command('state'));
     assert.equal(state.viewVisible,false);assert.equal(state.loginControlsVisible,false);
     const shot=text(await desktop.command('screenshot'));
     copyFileSync(shot,path.join(path.dirname(shot),phase+'.png'));
    };
    await desktop.command('adapter-offline');
    try{
     await capture('offline');
     heldPage=previousPath;
     await desktop.command('adapter-online');
     await capture('reconnecting');
    }finally{releasePage();}
    await waitChrome('document.querySelector("[data-recovery]").hidden');
    await desktop.wait('document.querySelector("[data-realtime-status]")?.dataset.realtimeStatus==="live"&&document.querySelector(".desktop-header h1")?.textContent==="团队工作台"');
    heldPage=undefined;
    assert.equal(restoreRequests,1);assert.equal(await desktop.evaluate('location.pathname'),previousPath);
    const restored=object(await desktop.command('state'));
    assert.equal(restored.viewVisible,true);assert.equal(restored.loginControlsVisible,true);
    assert.equal(object(restored.viewBounds).y,0);
    await desktop.wait('document.querySelectorAll(".board .column-cards").length===3&&!document.querySelector(".board [data-skeleton]")');
    await desktop.command('workbench-screenshot');
   }
   assert.equal(await desktop.evaluate('typeof require+":"+typeof process'), 'undefined:undefined');
   assert.equal(await desktop.evaluate('window.workbenchDesktop.version'),1);
   const paths=object(object(await desktop.command('state')).paths);for(const value of Object.values(paths))assert.ok(String(value).startsWith(root+'\\.local\\electron\\profiles\\'));
  }
  const first=processes[0],b=processes[1],c=processes[2];assert.ok(first&&b&&c);
  let a:DesktopProcess=first;
  await a.command('hide');assert.equal(await a.command('second-instance'),0);assert.equal(object(await a.command('state')).visible,true);
  await a.command('screenshot');
  const admin=f.staff[0];assert.ok(admin);
  const report=await f.manualReport('桌面合成打印故障，需要信息科检查。'),active=await start(f,report),closed=await complete(admin,active,'桌面合成内部过程');
  const route='/api/tickets/'+text(active.id);
  await post(admin,route+'/reopen',{client_command_id:randomUUID(),expected_version:version(closed.version),reason_code:'STAFF_REOPEN',note:'合成明确仍未解决'});
  const reopened=await get(admin,route),command={expected_version:version(reopened.version),reason_code:'DESKTOP_EXPLICIT_START',resolver_team_id:'PILOT_IT'};
  const competing=await Promise.all([a,b].map(desktop=>desktop.evaluate(jsonPost(route+'/take-and-start',{...command,client_command_id:randomUUID()}))));
  assert.deepEqual(competing.map(value=>object(value).status).sort(),[200,409]);
  const current=await get(admin,route),winner=current.assignee_id===principals[0]?a:b;
  const transfer=object(await winner.evaluate(jsonPost(route+'/transfer-assignment',{client_command_id:randomUUID(),expected_version:version(current.version),reason_code:'WORKBENCH_ASSIGN',target_principal_id:principals[2],resolver_team_id:'PILOT_IT',communication_choice:'RETAIN_CURRENT',sessions:[]})));
  assert.equal(transfer.status,200);const assigned=await get(admin,route);assert.equal(assigned.assignee_id,principals[2]);
  const finished=object(await c.evaluate(jsonPost(route+'/complete',{client_command_id:randomUUID(),expected_version:version(assigned.version),reason_code:'STAFF_COMPLETED',handling_cycle_id:text(object(assigned.handling_cycle).id),internal_process:'合成检查打印连接并修复',external_summary:'合成设备已恢复',external_summary_confirmed:true})));
  assert.equal(finished.status,200);assert.equal((await get(admin,route)).status,'COMPLETED');
  const openReminders=async()=>{
    await a.evaluate('document.querySelector("[data-action=open-user-menu][data-menu-location=sidebar]").click()');
    await a.wait('document.querySelector("[data-action=open-settings]")?.checkVisibility()===true');
    await a.evaluate('document.querySelector("[data-action=open-settings]").click()');
    await a.wait('document.querySelector(".workbench-settings input[aria-label=开启桌面通知]")?.disabled===false');
  };
  await openReminders();
  const selectedTone='document.querySelector(".settings-tone select")?.value';
  assert.equal(await a.evaluate(selectedTone),'02');
  const clickToneControl=async(selector:string)=>{
    const target='document.querySelector('+JSON.stringify(selector)+')';
    await a.wait(target+'?.checkVisibility()===true');
    const point=await a.evaluate('(async()=>{const el='+target+';await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})));const r=el.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()');
    await a.command('click',JSON.stringify(point));
  };
  await clickToneControl('.settings-tone [data-slot=select-trigger]');
  await clickToneControl('[role=option][data-key="03"]');
  await a.wait(selectedTone+'==="03"');
  const switches='[...document.querySelectorAll(".workbench-settings input[role=switch]")].map(el=>el.checked)';
  await a.wait('JSON.stringify('+switches+')==="[true,true]"');
  assert.equal(await a.evaluate('document.querySelector(".settings-footer").innerText.trim()'),'完成');
  await a.evaluate('document.querySelector(".workbench-settings input[aria-label=开启声音提醒]").click()');
  await a.evaluate('document.querySelector(".workbench-settings input[aria-label=开启桌面通知]").click()');
  await a.wait('JSON.stringify('+switches+')==="[false,false]"');
  assert.deepEqual(await a.evaluate('JSON.parse(localStorage.getItem("wbint-reminder-preferences-v1"))'),{schema_version:1,sound_enabled:false,desktop_enabled:false});
  const done='document.querySelector(".settings-footer button")';
  const savedHint='document.querySelector("[data-toast-source=reminders][data-toast-state=succeeded]")?.innerText.includes("提醒设置已保存")';
  const finish=async()=>{
    await a.wait(done+'?.disabled===false');
    await a.evaluate(done+'.click()');
    await a.wait('!document.querySelector(".workbench-settings")&&'+savedHint);
  };
  // Explicit confirmation must not report success when storage rejects the write.
  await a.wait(done+'?.disabled===false');
  await a.evaluate('window.__write=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==="wbint-reminder-preferences-v1")throw new DOMException("test","QuotaExceededError");return window.__write.call(this,k,v)};true');
  await a.evaluate(done+'.click()');
  await a.wait('document.querySelector(".workbench-settings")?.innerText.includes("偏好未保存")');
  assert.equal(await a.evaluate('Boolean('+savedHint+')'),false);
  await a.evaluate('Storage.prototype.setItem=window.__write;true');
  await finish();
  await a.evaluate('window.__oldDoc=true;location.reload();true');
  await a.wait('!window.__oldDoc && document.querySelector("[data-realtime-status]")?.dataset.realtimeStatus==="live"');
  await openReminders();
  await a.wait('JSON.stringify('+switches+')==="[false,false]"');
  assert.equal(await a.evaluate('window.workbenchDesktop.getState().then(s=>s.remindersEnabled)'),false);
  const restart=async(expected:boolean)=>{
    const pid=a.child.pid;
    await a.close();
    actor=0;
    a=await launchDesktop(resources,root,stage,tls.certificateSpki,'integration-'+runId+'-0');
    processes[0]=a;
    assert.notEqual(a.child.pid,pid);
    await a.wait('document.querySelector("[data-realtime-status]")?.dataset.realtimeStatus==="live"');
    await openReminders();
    await a.wait('JSON.stringify('+switches+')==="['+expected+','+expected+']"');
    assert.equal(await a.evaluate(selectedTone),'03');
    assert.deepEqual(await a.evaluate('JSON.parse(localStorage.getItem("wbint-reminder-preferences-v1"))'),{schema_version:1,sound_enabled:expected,desktop_enabled:expected});
    assert.equal(await a.evaluate('window.workbenchDesktop.getState().then(s=>s.remindersEnabled)'),expected);
  };
  await restart(false);
  await a.evaluate('document.querySelector(".workbench-settings input[aria-label=开启声音提醒]").click()');
  await a.evaluate(`(()=>{const original=window.fetch;window.__desktopReminderReads=[];window.fetch=async function(input,init){const url=new URL(input instanceof Request?input.url:String(input),location.href);const response=await original.call(this,input,init);if(url.pathname==='/api/workbench/reminders'){await response.clone().json();window.__desktopReminderReads.push({after:url.searchParams.has('after_event_id'),status:response.status});}return response;};})()`);
  await a.evaluate('document.querySelector(".workbench-settings input[aria-label=开启桌面通知]").click()');
  await a.wait('document.querySelector(".workbench-settings input[aria-label=开启桌面通知]")?.checked===true');
  await a.wait('window.__desktopReminderReads.some(read=>read.after===false&&read.status===200)');
  await finish();
  await restart(true);
  console.log('DESKTOP_REMINDERS_CONFIRMED '+JSON.stringify({restartOff:true,restartOn:true,storageFailure:true,successToast:true}));
  await a.evaluate('document.querySelector("[aria-label=关闭设置]").click()');
  await a.wait('document.querySelector("[data-reminders-ready]")?.dataset.remindersReady==="true"');
  await a.command('hide');await delay(300);const reads=readWrites,activity=activityWrites;
  await f.manualReport('桌面后台提醒合成新报修：打印机无法连接。');
  const until=Date.now()+35_000;while(Date.now()<until&&!await a.command('valley-visible'))await delay(100);
  assert.equal(await a.command('valley-visible'),true,'a new report displays the valley card while the workbench is hidden');
  assert.deepEqual(await a.command('valley-card'),{
   info:{width:340,height:156,title:'新报修到了',local:true,images:true},focusable:false,focused:false,native:0,
  });
  assert.equal(object(await a.command('state')).visible,false);assert.equal(readWrites,reads);assert.equal(activityWrites,activity);
  await a.command('valley-open');await a.wait('document.querySelector("[data-reminder-located=true]")!==null||location.search.includes("locate=1")');
  assert.equal(await a.command('valley-visible'),false);
  assert.equal(object(await a.command('state')).visible,true);
  await a.command('lock');await a.wait('(async()=> (await window.workbenchDesktop.getState()).locked)()');await a.command('unlock');
  assert.equal(await b.evaluate('(async()=>{await window.workbenchDesktop.updateContext({epoch:crypto.randomUUID(),blocked:false,live:true,remindersAvailable:false});return window.workbenchDesktop.setReminders(true);})()'),true,'a current user may choose native notifications while the server feed is unavailable');
  await a.evaluate("(async()=>{const save=state=>sessionStorage.setItem('synthetic-expiry-native-state',JSON.stringify({remindersEnabled:state.remindersEnabled}));window.workbenchDesktop.onState(save);save(await window.workbenchDesktop.getState());})()");
  // A staff permission rejection may legitimately be 403. Exercise actual session
  // invalidation here; the separate desktop-session browser cases retain the 403 boundary.
  holdQr=true;await f.pool.query("WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) UPDATE pilot_ticket.workbench_auth_session SET state='REVOKED',revoked_epoch_ms=stamp.epoch,revoked_at=platform.local_from_epoch_ms(stamp.epoch) FROM stamp WHERE principal_id=$1::uuid AND state='ACTIVE'",[principals[0]]);
  await a.wait("location.pathname==='/workbench/synthetic-provider'&&document.body.innerText.includes('合成企业微信二维码登录')");
  assert.equal(await a.evaluate("JSON.parse(sessionStorage.getItem('synthetic-expiry-native-state')).remindersEnabled"),false,'native reminders stop before the login page loses the business bridge');assert.equal(heldQrRequests,1);
  const dialogsBefore=object(await b.command('state')).dialogs;
  await f.pool.query("WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) UPDATE pilot_ticket.workbench_auth_session SET state='REVOKED',revoked_epoch_ms=stamp.epoch,revoked_at=platform.local_from_epoch_ms(stamp.epoch) FROM stamp WHERE principal_id=$1::uuid AND state='ACTIVE'",[principals[1]]);
  await b.wait("location.pathname==='/workbench/synthetic-provider'&&document.body.innerText.includes('合成企业微信二维码登录')");
  assert.equal(heldQrRequests,2,'each affected native window opens one QR login after real staff session revocation');assert.equal(await b.evaluate('typeof window.workbenchDesktop'),'undefined','the QR page has no business IPC bridge');assert.equal(object(await b.command('state')).dialogs,dialogsBefore,'expired identity must not require an extra leave confirmation');
  await c.evaluate('document.querySelector("[data-action=open-user-menu][data-menu-location=sidebar]").click()');
  await c.wait('document.querySelector("[data-action=logout-workbench]")?.checkVisibility()===true');
  await c.evaluate('document.querySelector("[data-action=logout-workbench]").click()');
  await c.wait('document.body.innerText.includes("合成企业微信二维码登录")');
  assert.equal(heldQrRequests,3,'confirmed native logout immediately opens one QR page');
  assert.equal(await c.evaluate('typeof window.workbenchDesktop'),'undefined','the logged-out QR page has no business bridge');
  console.log('ELECTRON_MVP '+JSON.stringify({actors:3,real_staff_sessions:true,compiled_frontend:true,competing_statuses:[200,409],closed:true,hidden_notification:true,hidden_read_activity_writes:0,notification_click_automated:true,revoked_sessions_blocked:true,physical_toast_confirmation:'NOT_RUN',live_wecom:'NOT_RUN'}));
 }finally{
  for(const desktop of processes)await desktop.close();await tls.close();await runtime?.stop();await auth?.close();
 }
 resources.finish();
}));
