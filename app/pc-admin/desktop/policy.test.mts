import {test} from 'node:test';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,rm,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createUpdates,newer,releaseInfo} from './updates.mjs';
import assert from 'node:assert/strict';
import {shellIdentity,allowedNavigation,allowedAttachmentDownload,businessDocument,embeddedLoginDocument,recoveryTarget,connectionFailure,EMBEDDED_LOGIN_PATH,navigationFailure,loginRefreshDelay,readConfig,readContext,readReminder,readChromeAction,motionPreference,readLoginPrepared,readLoginLease,readStartupSignal} from './policy.mjs';
const origin='https://workbench.test',epoch='11111111-1111-4111-8111-111111111111';

test('Windows shell keeps development shortcuts out of the installed workbench group',()=>{
  assert.deepEqual(shellIdentity(true),{
    appId:'cn.mobimedical.yixiaoxiu.workbench',windowIcon:'icon.ico',trayIcon:'tray.ico',
  });
  const dev=shellIdentity(false),installed=shellIdentity(true);
  assert.notEqual(dev.appId,installed.appId);
  assert.equal(dev.windowIcon,installed.windowIcon);
  assert.equal(dev.trayIcon,installed.trayIcon);
});

test('frame-cycle IPC accepts rendered-cycle completion and rejects the retired MP4 contract',()=>{
  const complete={version:1,type:'first-cycle-complete'};
  assert.deepEqual(readStartupSignal(complete),complete,'only the canvas scheduler reports a fully presented cycle');
  for(const reason of ['frame-load-failed','frame-decode-failed','canvas-unavailable','first-frame-timeout','playback-stalled','overlay-load-failed','overlay-crashed']){
    assert.deepEqual(readStartupSignal({version:1,type:'failed',reason}),{version:1,type:'failed',reason});
  }
  for(const retired of [{version:1,type:'first-ended'},{version:1,type:'first-cycle-complete',elapsed:2267},{version:1,type:'failed',reason:'media-error'},{version:1,type:'failed',reason:'play-rejected'}])assert.throws(()=>readStartupSignal(retired));
});

test('frame progress IPC admits only a bounded positive draw count and no extra authority',()=>{
  for(const drawCount of [1,68,1_000_000_000])assert.deepEqual(readStartupSignal({version:1,type:'progress',drawCount}),{version:1,type:'progress',drawCount});
  for(const drawCount of [0,-1,1.5,1_000_000_001,Number.MAX_SAFE_INTEGER,Infinity,NaN,'68',null])assert.throws(()=>readStartupSignal({version:1,type:'progress',drawCount}));
  for(const value of [{version:2,type:'progress',drawCount:68},{version:1,type:'progress'},{version:1,type:'progress',drawCount:68,elapsed:2267},{version:1,type:'progress',drawCount:68,firstPlaybackComplete:true},{version:1,type:'progress',drawCount:68,authenticated:true}])assert.throws(()=>readStartupSignal(value));
});

test('login preparation and its private document lease accept only the bounded presentation contract',()=>{
  const prepared={version:1,panel:'created',backdrop:'shader'};
  assert.deepEqual(readLoginPrepared(prepared),prepared);
  assert.deepEqual(readLoginPrepared({version:1,panel:'failed',backdrop:'fallback'}),{version:1,panel:'failed',backdrop:'fallback'});
  for(const input of [null,[],{}, {...prepared,version:2},{...prepared,panel:'qr-ready'},{...prepared,backdrop:'pending'},{...prepared,authenticated:true},{...prepared,token:'private'}])assert.throws(()=>readLoginPrepared(input));
  const lease={generation:3,nonce:epoch};assert.deepEqual(readLoginLease(lease),lease);
  for(const input of [null,{...lease,generation:0},{...lease,generation:1.5},{...lease,generation:Number.MAX_SAFE_INTEGER+1},{...lease,nonce:'old-document'},{...lease,origin}])assert.throws(()=>readLoginLease(input));
  for(const url of [origin+'/workbench/desktop/embedded?mode=x',origin+'/workbench/desktop/embedded#scene',origin+'/workbench/callback',origin+'/workbench/app/','https://evil.test/workbench/desktop/embedded'])assert.equal(embeddedLoginDocument(url,origin),false);
});

test('startup frame IPC rejects malformed and unbounded messages',()=>{
  const metadata={version:1,type:'metadata',duration:68/30,width:540,height:540};
  assert.deepEqual(readStartupSignal(metadata),metadata);
  for(const type of ['first-frame','playing','waiting','stalled','first-cycle-complete','reduced-motion'])assert.deepEqual(readStartupSignal({version:1,type}),{version:1,type});
  assert.deepEqual(readStartupSignal({version:1,type:'released',generation:4}),{version:1,type:'released',generation:4});
  for(const reason of ['frame-load-failed','frame-decode-failed','canvas-unavailable','first-frame-timeout','playback-stalled','overlay-load-failed','overlay-crashed'])assert.deepEqual(readStartupSignal({version:1,type:'failed',reason}),{version:1,type:'failed',reason});
  for(const input of [null,[],{}, {version:2,type:'playing'},{version:1,type:'complete'},{version:1,type:'first-cycle-complete',elapsed:2267},{version:1,type:'failed',reason:'untrusted-error'},{version:1,type:'released',generation:-1},{version:1,type:'released',generation:1.5},{...metadata,duration:0},{...metadata,duration:Infinity},{...metadata,duration:31},{...metadata,duration:2.266667},{...metadata,width:0},{...metadata,height:4097},{...metadata,width:540.5},{...metadata,width:972,height:972}])assert.throws(()=>readStartupSignal(input));
});
test('full motion is the default and reduced motion requires the explicit emergency option',()=>{
 assert.equal(motionPreference([]),'no-preference');assert.equal(motionPreference(['--wecom-login=official']),'no-preference');
 assert.equal(motionPreference(['--wecom-reduced-motion']),'reduce');assert.equal(motionPreference(['--wecom-reduced-motion=false']),'no-preference');
});

test('connection recovery reconstructs only safe GET documents and excludes certificates and writes',()=>{
  const entry=origin+EMBEDDED_LOGIN_PATH;
  for(const code of [-106,-21,-105,-101,-7,-118])assert.equal(connectionFailure(code),true);
  for(const code of [-3,-200,-202,-30,403,503])assert.equal(connectionFailure(code),false);
  assert.equal(recoveryTarget(entry,origin,'GET',EMBEDDED_LOGIN_PATH),entry);
  assert.equal(recoveryTarget(origin+'/workbench/app/items/ticket/'+epoch+'?secret=x#dialog',origin,'GET',EMBEDDED_LOGIN_PATH),origin+'/workbench/app/items/ticket/'+epoch);
  assert.equal(recoveryTarget(origin+'/workbench/callback?code=synthetic&state=synthetic',origin,'GET',EMBEDDED_LOGIN_PATH),entry,'a failed callback starts a fresh login, never replaying OAuth credentials');
  assert.equal(recoveryTarget(origin+'/workbench/app/assets/private.js',origin,'GET',EMBEDDED_LOGIN_PATH),entry);
  for(const url of [origin+'/api/tickets/x','https://outside.test/workbench/desktop/embedded'])assert.equal(recoveryTarget(url,origin,'GET',EMBEDDED_LOGIN_PATH),null);
  assert.equal(recoveryTarget(entry,origin,'POST',EMBEDDED_LOGIN_PATH),null);
});
test('only a trusted desktop redirect can schedule bounded QR renewal',()=>{
  const headers={'Set-Cookie':['__Host-wecom_workbench_intent=synthetic; Secure; Max-Age=300']};
  assert.equal(loginRefreshDelay(origin+'/workbench/desktop',origin,302,headers),240000);
  assert.equal(loginRefreshDelay(origin+'/workbench/desktop/embedded',origin,200,headers),240000);
  assert.equal(loginRefreshDelay(origin+'/workbench/desktop/embedded',origin,302,headers),null);
  assert.equal(loginRefreshDelay(origin+'/workbench/desktop/embedded?mode=x',origin,200,headers),null);
  assert.equal(loginRefreshDelay('https://outside.test/workbench/desktop/embedded',origin,200,headers),null);
  assert.equal(embeddedLoginDocument(origin+'/workbench/desktop/embedded',origin),true);
  assert.equal(businessDocument(origin+'/workbench/desktop/embedded',origin),false,'anonymous login never receives the business bridge');
  for(const url of ['https://outside.test/workbench/desktop',origin+'/workbench/app/',origin+'/workbench/desktop?return_to=x'])assert.equal(loginRefreshDelay(url,origin,302,headers),null);
  for(const status of [200,303,400,403,503])assert.equal(loginRefreshDelay(origin+'/workbench/desktop',origin,status,headers),null);
  for(const value of ['', '0','301','Infinity','-1','1.5'])assert.equal(loginRefreshDelay(origin+'/workbench/desktop',origin,302,{'set-cookie':['__Host-wecom_workbench_intent=synthetic; Max-Age='+value]}),null);
  assert.equal(loginRefreshDelay(origin+'/workbench/desktop',origin,302,{'set-cookie':['__Host-wecom_workbench_intent=x; Max-Age=300','__Host-wecom_workbench_intent=y; Max-Age=300']}),null);
  assert.equal(loginRefreshDelay(origin+'/workbench/desktop',origin,302,{'set-cookie':['__Host-wecom_workbench_intent=x; Max-Age=300; Max-Age=300']}),null);
});

test('only bounded same-origin attachment Blobs can open a native save dialog',()=>{
 const file={url:'blob:'+origin+'/'+epoch,filename:'report-attachment.png',mime:'image/png',bytes:1024};assert.equal(allowedAttachmentDownload(file,origin),true);
 assert.equal(allowedAttachmentDownload({...file,filename:'report-material.mp4',mime:'video/mp4',bytes:20*1024*1024},origin),true);
 for(const change of [{url:origin+'/api/attachments/'+epoch},{url:'blob:https://other.test/'+epoch},{url:'blob:null/'+epoch},{url:file.url+'?x=1'},{filename:'../report-attachment.png'},{filename:'arbitrary.exe'},{mime:'text/html'},{bytes:0},{bytes:10*1024*1024+1}])assert.equal(allowedAttachmentDownload({...file,...change},origin),false);
});
test('trusted titlebar exposes only fixed window and connection actions',()=>{
  for(const action of ['menu','minimize','maximize','close','reconnect','menuDismiss','menuLogin','menuOfficial','menuCheck','menuInstall','menuQuit'])assert.equal(readChromeAction(action),action);
  for(const input of [['close'],{action:'close'},'quit','openExternal','menuRefresh','menuEdit','menuZoom',null,0])assert.throws(()=>readChromeAction(input));
});
test('main-frame HTTP errors have fixed safe presentation and never include response bodies',()=>{
  assert.equal(navigationFailure(origin+'/workbench/desktop',origin,404),'server');
  assert.equal(navigationFailure(origin+'/workbench/callback?code=private&state=private',origin,403),'access');
  assert.equal(navigationFailure(origin+'/workbench/desktop',origin,503),'service');
  assert.equal(navigationFailure(origin+'/workbench/app/items/missing',origin,404),'page');
  for(const status of [200,302,-1])assert.equal(navigationFailure(origin+'/workbench/desktop',origin,status),null);
  assert.equal(navigationFailure('https://outside.invalid/workbench/desktop',origin,404),null);
});
test('desktop admits one HTTPS origin and only the QR login navigation',()=>{
  assert.equal(allowedNavigation('https://login.work.weixin.qq.com/wwlogin/sso/login/',origin),true,'the vendor canonical trailing slash remains eligible for scheduled QR renewal');
  assert.equal(allowedNavigation('https://login.work.weixin.qq.com/wwlogin/sso/login/other',origin),false);
  assert.equal(readConfig({schemaVersion:1,serverOrigin:origin}).serverOrigin,origin);
  for(const serverOrigin of ['http://workbench.test',origin+'/',origin+'?a=1','https://user@workbench.test','https://workbench.example.invalid'])assert.throws(()=>readConfig({schemaVersion:1,serverOrigin}));
  assert.throws(()=>readConfig({schemaVersion:1,serverOrigin:origin,token:'no'}));
  assert.equal(allowedNavigation(origin+'/workbench/desktop',origin),true);
  assert.equal(allowedNavigation('https://login.work.weixin.qq.com/wwlogin/sso/login?state=one',origin),true);
  for(const url of [origin+'.evil/workbench/app/','javascript:alert(1)','file:///C:/secret','https://login.work.weixin.qq.com/other',origin+'/wecom/yixiaoxiu/'])assert.equal(allowedNavigation(url,origin),false);
  assert.equal(businessDocument(origin+'/workbench/app/items/ticket/x',origin),true);
  assert.equal(businessDocument(origin+'/workbench/callback?code=x',origin),false);
});
test('IPC accepts opaque bounded reminders, never raw message contents or identities',()=>{
  assert.deepEqual(readContext({epoch,blocked:false,live:true,remindersAvailable:true}),{epoch,blocked:false,live:true,remindersAvailable:true});
  assert.throws(()=>readContext({epoch:null,blocked:false,live:true,remindersAvailable:true}));
  assert.throws(()=>readContext({epoch,blocked:false,live:true}));
  assert.throws(()=>readContext({epoch,blocked:false,live:true,remindersAvailable:true,principal:'someone'}));
  const reminder={epoch,id:'a'.repeat(64),kind:'ticket' as const,itemId:epoch};
  assert.deepEqual(readReminder(reminder),reminder);
  for(const invalid of [{...reminder,body:'private'},{...reminder,kind:'url'},{...reminder,kind:['ticket']},{...reminder,itemId:'https://evil.test'},{...reminder,id:'a'.repeat(65)}])assert.throws(()=>readReminder(invalid));
});

test('desktop updates authenticate the release, cache only verified bytes and recheck before exit',async()=>{
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const key=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
  const cache=await mkdtemp(path.join(tmpdir(),'workbench-updates-'));
  const bytes='synthetic-package',sha256=createHash('sha256').update(bytes).digest('hex');
  const manifest=(version:string)=>{
    const data=Buffer.from(JSON.stringify({origin,channel:'yixiaoxiu-windows-x64-test-v1',version,bytes:bytes.length,sha256}));
    return JSON.stringify({payload:data.toString('base64'),signature:sign('sha256',data,{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')});
  };
  let content=bytes,raw=manifest('0.1.22'),count=0;
  const phases:string[]=[];
  const updater=createUpdates({key,cache,origin,current:'0.1.21',notify:s=>phases.push(s.phase),request:async url=>{
    if(url===origin+'/desktop-updates/latest.json')return new Response(raw);
    assert.equal(url,origin+'/desktop-updates/Yixiaoxiu-Workbench-0.1.22-x64-Setup.exe');
    count++;return new Response(content);
  }});
  try{
    assert.equal(newer('0.10.0','0.9.99'),true);
    for(const value of ['0.1.20','0.1.21','../bad','1.0.0-beta','0.1.023'])assert.equal(newer(value,'0.1.21'),false);
    assert.throws(()=>releaseInfo(raw,key,'https://wrong.test'));
    assert.throws(()=>releaseInfo(raw.replace('"signature":"','"signature":"AA'),key,origin));
    assert.throws(()=>releaseInfo(manifest('../1.2.3'),key,origin));
    await Promise.all([updater.check(),updater.check()]);
    assert.equal(count,1);assert.equal(phases.at(-1),'ready');
    const handoff=await updater.prepare();assert.ok(handoff);const file=handoff();assert.equal(await updater.prepare(),undefined);
    assert.deepEqual(handoff.release,{version:'0.1.22',bytes:bytes.length,sha256});
    updater.cancelInstall();assert.equal(phases.at(-1),'ready');
    await updater.check();assert.equal(count,1);
    await writeFile(file,bytes.toUpperCase());assert.throws(handoff);assert.equal(await updater.prepare(),undefined);
    assert.equal(phases.at(-1),'failed');
    content='truncated';await updater.check();assert.equal(phases.at(-1),'failed');
    content=bytes+'X';await updater.check();assert.equal(phases.at(-1),'failed');
    content=bytes;await updater.check();assert.equal(phases.at(-1),'ready');
    raw=manifest('0.1.21');assert.equal(await updater.prepare(),undefined);
    await updater.check();assert.equal(phases.at(-1),'current');assert.deepEqual(await readdir(cache),[]);
    raw='bad';await updater.check();assert.equal(phases.at(-1),'failed');
  }finally{updater.close();await rm(cache,{recursive:true,force:true});}
});
