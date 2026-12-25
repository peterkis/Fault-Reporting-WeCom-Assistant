import {app,BrowserWindow,WebContentsView,Menu,Tray,Notification,dialog,ipcMain,powerMonitor,session,nativeTheme,net} from 'electron';
import {mkdirSync,readFileSync,statSync,lstatSync,existsSync,appendFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {allowedNavigation,allowedAttachmentDownload,businessDocument,embeddedLoginDocument,loginEntryPath,recoveryTarget,connectionFailure,EMBEDDED_LOGIN_PATH,OFFICIAL_LOGIN_PATH,navigationFailure,loginRefreshDelay,readConfig,readContext,readReminder,readChromeAction,motionPreference,TITLEBAR_HEIGHT,HEADER_CONTROLS} from './policy.mjs';
import type {LoginEntryPath} from './policy.mjs';
import type {DesktopContext,DesktopState,ChromeState,RecoveryState} from './policy.mjs';
import {readLoginPrepared,readLoginLease,readStartupSignal,shellIdentity} from './policy.mjs';
import type {LoginLease,StartupState,StartupSignal} from './policy.mjs';
import {createUpdates,interval} from './updates.mjs';
import type {UpdateStatus,VerifiedInstall} from './updates.mjs';
import {updateWindow} from './update-window.mjs';
import {createValley} from './valley-window.mjs';
import type {ProgressWindow} from './update-window.mjs';
import {initialStartup,transitionStartup} from './startup-state.mjs';
import type {StartupEvent} from './startup-state.mjs';

const directory=path.dirname(fileURLToPath(import.meta.url));
const chromeUrl=new URL('./chrome.html',import.meta.url).href;
const loginChromeUrl=new URL('./login-chrome.html',import.meta.url).href;
const startupUrl=new URL('./startup.html',import.meta.url).href;
const unavailableUrl=new URL('./unavailable.html',import.meta.url).href;
const desktopMotion=motionPreference(process.argv),startupId=randomUUID(),startupStarted=performance.now();
// A bounded presentation fallback; this never changes origin, identity or authentication rules.
const defaultLoginEntry:LoginEntryPath=process.argv.includes('--wecom-login=official')?OFFICIAL_LOGIN_PATH:EMBEDDED_LOGIN_PATH;
const configFile=path.join(directory,'desktop.config.json');
if(statSync(configFile).size>2048)throw Error('DESKTOP_CONFIG_TOO_LARGE');
const config=readConfig(JSON.parse(readFileSync(configFile,'utf8').replace(/^\uFEFF/u,'')) as unknown);
const developmentRoot=process.env.WECOM_DESKTOP_DATA_ROOT;
if(!app.isPackaged&&!developmentRoot)throw Error('DESKTOP_DEVELOPMENT_DATA_ROOT_REQUIRED');
if(developmentRoot){
  const resolved=path.resolve(developmentRoot);
  if(!/^D:\\/iu.test(resolved)||resolved!==developmentRoot)throw Error('DESKTOP_DATA_ROOT_MUST_BE_ABSOLUTE_D_PATH');
  for(let parent=resolved;;parent=path.dirname(parent)){
    if(existsSync(parent)&&lstatSync(parent).isSymbolicLink())throw Error('DESKTOP_DATA_ROOT_REPARSE_REJECTED');
    if(parent===path.dirname(parent))break;
  }
  for(const name of ['userData','sessionData','temp','crashDumps'] as const){const value=path.join(resolved,name);mkdirSync(value,{recursive:true});app.setPath(name,value);}
  app.setAppLogsPath(path.join(resolved,'logs'));
}
const shell=shellIdentity(app.isPackaged);
app.setAppUserModelId(shell.appId);
app.commandLine.appendSwitch('disk-cache-size',String(128*1024*1024));
let window:BrowserWindow|null=null,tray:Tray|null=null,quitting=false,locked=false,suspended=false,enabled=false,revision=0;
let content:WebContentsView|null=null,loginChrome:WebContentsView|null=null,menuOpen=false,controlsReady=false;
let startupView:WebContentsView|null=null,startup=initialStartup();
let updateStartup:((event:StartupEvent)=>void)=()=>{},prepareLogin:((event:Electron.IpcMainInvokeEvent,value:unknown)=>{presented:boolean})=()=>{throw Error('DESKTOP_LOGIN_NOT_STARTED');};
let connectLogin:((event:Electron.IpcMainInvokeEvent,value:unknown)=>void)=()=>{throw Error('DESKTOP_LOGIN_NOT_STARTED');};
let recovery:RecoveryState=null,loginExpired=false,reconnect=()=>{};
let context:DesktopContext={epoch:null,blocked:true,live:false,remindersAvailable:false};
const seen=new Map<string,number>();
let activeNotice:{close:()=>void}|undefined;
// Only the current business document can opt into the reserved corner. The
// local view keeps every window command, even when the page stops responding.
let requestedHeader=false,integrated=false,updateHint=false;
let reminderChoiceEpoch:string|null=null;
let layout=()=>{};
let updates:ReturnType<typeof createUpdates>|undefined;
let updateStatus:UpdateStatus={phase:'idle',label:'检查更新'};
let updating=false;
let installer:{progress:ProgressWindow;check:VerifiedInstall}|undefined;
function offeredVersion(){
  if(!integrated||!window||!content||updateStatus.phase!=='ready')return undefined;
  return window.getContentBounds().width/content.webContents.getZoomFactor()>=1000?updateStatus.version:undefined;
}
function controlsWidth(){return HEADER_CONTROLS.width+(offeredVersion()?120:0);}
function headerSize(){
  const zoom=content?.webContents.getZoomFactor()??1;
  return {width:Math.ceil(controlsWidth()/zoom),height:Math.ceil(HEADER_CONTROLS.height/zoom)};
}
const state=():DesktopState=>({version:1,...(integrated?{header:headerSize()}:{}),visible:startup.phase==='released'&&!!window?.isVisible()&&!window.isMinimized()&&!recovery,focused:startup.phase==='released'&&!!window?.isFocused()&&!recovery,locked,suspended,remindersEnabled:enabled,...(reminderChoiceEpoch&&reminderChoiceEpoch===context.epoch?{reminderChoiceEpoch}:{}),revision});
const chromeState=():ChromeState=>({...(offeredVersion()?{updateVersion:offeredVersion()!}:{}),integrated,maximized:!!window?.isMaximized(),focused:!!window?.isFocused(),menuOpen,...(menuOpen&&updates?{menuUpdate:updateStatus}:{}),appVersion:app.getVersion(),booting:startup.phase!=='released',recovery:startup.phase==='released'?recovery:null,loginExpired,loginCompatibility:startup.phase==='released'&&startup.scene==='compatibility',reducedMotion:desktopMotion==='reduce'});
const startupState=():StartupState=>({version:1,generation:startup.generation,active:startup.active,releasing:startup.phase==='releasing',reducedMotion:desktopMotion==='reduce',firstPlaybackComplete:startup.firstPlaybackComplete,scene:startup.scene,failure:startup.failure});
const startupNativeActive=()=>!!window?.isVisible()&&!window.isMinimized()&&!locked&&!suspended&&!quitting;
function focusContent(){const target=menuOpen?loginChrome?.webContents:startupView?.webContents??content?.webContents;if(target&&!target.isDestroyed())target.focus();}
function clearNotices(){const notice=activeNotice;activeNotice=undefined;notice?.close();}
function sendState(){
  if(!window||window.isDestroyed())return;
  if(content&&!content.webContents.isDestroyed()&&!content.webContents.isCrashed()&&businessDocument(content.webContents.getURL(),config.serverOrigin))content.webContents.send('desktop:state',state());
  if(!window.webContents.isDestroyed()&&window.webContents.getURL()===chromeUrl)window.webContents.send('chrome:state',chromeState());
  sendControlsState();
  if(startupView&&!startupView.webContents.isDestroyed()&&startupView.webContents.getURL()===startupUrl)startupView.webContents.send('startup:state',startupState());
}
function sendControlsState(){
  const controls=loginChrome?.webContents;
  if(controls&&!controls.isDestroyed()&&controls.getURL()===loginChromeUrl)controls.send('chrome:state',chromeState());
}
function show(){if(!window)return;if(window.isMinimized())window.restore();window.show();window.focus();focusContent();}
function resetContext(){reminderChoiceEpoch=null;context={epoch:null,blocked:true,live:false,remindersAvailable:false};enabled=false;seen.clear();clearNotices();refreshTray();sendState();}
function refreshTray(){tray?.setContextMenu(Menu.buildFromTemplate([
  {label:'打开工作台',click:show},
  {label:'桌面提醒',type:'checkbox',checked:enabled,enabled:context.epoch!==null,click:item=>{enabled=item.checked;reminderChoiceEpoch=context.epoch;revision++;clearNotices();sendState();}},
  {type:'separator'},{label:'退出应用',click:requestQuit},
]));}
function guardLeave():boolean {
  if(window&&context.epoch&&context.blocked){show();void dialog.showMessageBox(window,{type:'info',message:'请先处理当前输入或核对未确认操作，再离开工作台。',buttons:['返回工作台']});return false;}
  return true;
}
function requestQuit(){
  if(quitting||updating||!guardLeave())return;
  closeAfterGuard();
}
function closeAfterGuard(){
  quitting=true;
  // The business view has its own lifecycle. Give its beforeunload guard the first decision.
  if(content&&!content.webContents.isDestroyed())content.webContents.close({waitForBeforeUnload:true});
  else if(window)window.close();else app.quit();
}
function resumeWorkbench(){
  updating=false;
  if(window&&!window.isDestroyed()){window.setEnabled(true);if(window.isVisible())focusContent();}
}
async function dismissProgress(progress:ProgressWindow,reason:'BLOCKED'|'CANCEL'|'FAILED'){
  try{await progress.finish(reason);}
  catch{if(window&&!window.isDestroyed())dialog.showErrorBox('医小修工作台','更新未启动，请先核对当前内容后重试。');}
  finally{resumeWorkbench();}
}
async function installUpdate(){
  if(!updates||updateStatus.phase!=='ready'||quitting||updating||!window)return;
  const page=content?.webContents,epoch=context.epoch,owner=window;
  if(!page||page.isDestroyed()||page.isCrashed())return;
  const changed=()=>quitting||locked||suspended||owner!==window||owner.isDestroyed()||!owner.isVisible()||
    owner.isMinimized()||page.isDestroyed()||page.isCrashed()||page!==content?.webContents||
    page.isLoadingMainFrame()||epoch!==context.epoch;
  if(changed())return;
  updating=true;
  owner.setEnabled(false);
  let progress:ProgressWindow;
  try{
    progress=await updateWindow.open(path.join(app.getPath('userData'),'desktop-updates'),owner.getNativeWindowHandle());
  }catch{
    resumeWorkbench();
    if(window)void dialog.showMessageBox(window,{type:'error',message:'无法打开更新窗口，工作台已保留。请重试或联系维护人员。'});
    return;
  }
  if(changed())return dismissProgress(progress,'CANCEL');
  if(context.epoch&&context.blocked)return dismissProgress(progress,'BLOCKED');
  const check=await updates.prepare();
  if(!check)return dismissProgress(progress,'FAILED');
  if(changed()||!progress.alive()||context.epoch&&context.blocked){
    updates.cancelInstall();
    return dismissProgress(progress,context.epoch&&context.blocked?'BLOCKED':'CANCEL');
  }
  installer={progress,check};
  closeAfterGuard();
}
function login(entry:LoginEntryPath=defaultLoginEntry){if(!content||content.webContents.isDestroyed()||!guardLeave())return;void content.webContents.loadURL(config.serverOrigin+entry).catch(()=>{});}
function reload(){if(content&&!content.webContents.isDestroyed()&&guardLeave())content.webContents.reload();}
function zoom(delta:number|null){const target=content?.webContents;if(target&&!target.isDestroyed()){target.setZoomLevel(delta===null?0:Math.min(3,Math.max(-1,target.getZoomLevel()+delta)));if(integrated){layout();sendState();}}}
function closeMenu(restoreFocus=true){
  if(!menuOpen)return;
  menuOpen=false;
  layout();sendState();
  if(restoreFocus&&!quitting&&window?.isVisible()&&!window.isMinimized())focusContent();
}
function toggleMenu(){
  if(menuOpen){closeMenu();return;}
  if(!window||quitting||updating||!controlsReady||!loginChrome||startup.phase!=='released')return;
  menuOpen=true;
  layout();sendState();
  loginChrome.webContents.focus();
}
function admit(event:Electron.IpcMainInvokeEvent){
  if(!content||event.sender!==content.webContents||event.senderFrame!==content.webContents.mainFrame||!businessDocument(event.senderFrame.url,config.serverOrigin))throw Error('DESKTOP_SENDER_REJECTED');
}
function admitLogin(event:Electron.IpcMainInvokeEvent){
  if(!content||event.sender!==content.webContents||event.senderFrame!==content.webContents.mainFrame||!embeddedLoginDocument(event.senderFrame.url,config.serverOrigin))throw Error('DESKTOP_LOGIN_SENDER_REJECTED');
}
function admitChrome(event:Electron.IpcMainInvokeEvent):'standard'|'login'{
  if(window&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&event.senderFrame.url===chromeUrl)return 'standard';
  const local=loginChrome?.webContents;
  if(local&&!local.isDestroyed()&&event.sender===local&&event.senderFrame===local.mainFrame&&event.senderFrame.url===loginChromeUrl)return 'login';
  throw Error('DESKTOP_CHROME_SENDER_REJECTED');
}
// Only the trusted local controls can borrow the extra 13 DIP while the tip is visible.
ipcMain.handle('chrome:update-hint',(event,value:unknown)=>{
  if(admitChrome(event)!=='login'||typeof value!=='boolean')throw Error('DESKTOP_INPUT_INVALID');
  updateHint=value&&!!offeredVersion()&&!menuOpen;
  layout();
});
ipcMain.handle('chrome:state',event=>{admitChrome(event);return chromeState();});
ipcMain.handle('chrome:command',(event,value:unknown)=>{
  const sender=admitChrome(event),action=readChromeAction(value);
  if(sender==='login'&&(action==='reconnect'||action==='menu'&&!integrated&&!chromeState().loginCompatibility)){
    throw Error('DESKTOP_CHROME_ACTION_REJECTED');
  }
  switch(action){
    case 'menu':toggleMenu();return;
    case 'installUpdate':
      if(sender!=='login'||!offeredVersion())throw Error('DESKTOP_CHROME_ACTION_REJECTED');
      closeMenu();void installUpdate();return;
    case 'reconnect':reconnect();return;
    case 'minimize':window?.minimize();return;
    case 'maximize':closeMenu();if(window?.isMaximized())window.unmaximize();else window?.maximize();return;
    case 'close':window?.hide();return;
  }
  // Only the open menu in the trusted controls view may issue these commands.
  if(sender!=='login'||!menuOpen)throw Error('DESKTOP_CHROME_ACTION_REJECTED');
  if(action==='menuOfficial'&&(integrated||!chromeState().loginCompatibility))throw Error('DESKTOP_CHROME_ACTION_REJECTED');
  // A delayed check must never turn into an installation.
  if(action==='menuCheck'){
    if(!updates||!['idle','failed','current'].includes(updateStatus.phase))throw Error('DESKTOP_CHROME_ACTION_REJECTED');
    void updates.check();return;
  }
  if(action==='menuInstall'&&updateStatus.phase!=='ready')throw Error('DESKTOP_CHROME_ACTION_REJECTED');
  closeMenu();
  switch(action){
    case 'menuDismiss':break;
    case 'menuLogin':login();break;
    case 'menuOfficial':login(OFFICIAL_LOGIN_PATH);break;
    case 'menuQuit':requestQuit();break;
    case 'menuInstall':void installUpdate();break;
  }
});
ipcMain.handle('desktop:state',(event,header:unknown)=>{
  admit(event);
  if(header!==undefined&&header!=='integrated-v1')throw Error('DESKTOP_INPUT_INVALID');
  if(header==='integrated-v1'&&!requestedHeader){
    requestedHeader=true;layout();sendState();
  }
  return state();
});
ipcMain.handle('desktop-login:version',event=>{admitLogin(event);return app.getVersion();});
ipcMain.handle('desktop-login:quit',event=>{admitLogin(event);requestQuit();});
ipcMain.handle('desktop-login:prepared',(event,value:unknown)=>{admitLogin(event);return prepareLogin(event,value);});
ipcMain.handle('desktop-login:connect',(event,value:unknown)=>{admitLogin(event);connectLogin(event,value);});
function admitStartup(event:Electron.IpcMainInvokeEvent){
  const page=startupView?.webContents;
  if(!page||page.isDestroyed()||event.sender!==page||event.senderFrame!==page.mainFrame||event.senderFrame.url!==startupUrl)throw Error('DESKTOP_STARTUP_SENDER_REJECTED');
}
ipcMain.handle('startup:state',event=>{admitStartup(event);return startupState();});
ipcMain.handle('startup:event',(event,value:unknown)=>{admitStartup(event);updateStartup({type:'video',signal:readStartupSignal(value)});});
ipcMain.handle('desktop:context',(event,value:unknown)=>{
  admit(event);const next=readContext(value);
  if(next.epoch!==context.epoch){reminderChoiceEpoch=null;enabled=false;seen.clear();clearNotices();revision++;}
  if(!next.live||!next.remindersAvailable)clearNotices();context=next;refreshTray();sendState();
});
ipcMain.handle('desktop:reminders',(event,value:unknown)=>{admit(event);if(typeof value!=='boolean')throw Error('DESKTOP_INPUT_INVALID');enabled=value&&context.epoch!==null;reminderChoiceEpoch=context.epoch;revision++;clearNotices();refreshTray();sendState();return enabled;});
ipcMain.handle('desktop:clear',(event,value:unknown)=>{admit(event);if(typeof value!=='string')throw Error('DESKTOP_INPUT_INVALID');if(value===context.epoch)clearNotices();});
ipcMain.handle('desktop:login',event=>{admit(event);login();});
ipcMain.handle('desktop:notify',(event,value:unknown,presentation?:unknown)=>{
  admit(event);const reminder=readReminder(value);
  if(presentation!==undefined&&presentation!=='new-report')throw Error('DESKTOP_INPUT_INVALID');
  const owner=window,page=event.sender;
  const current=()=>!!owner&&owner===window&&!owner.isDestroyed()&&page===content?.webContents&&!page.isDestroyed()&&!page.isCrashed()
    &&businessDocument(page.getURL(),config.serverOrigin)&&!quitting&&!recovery&&enabled&&context.remindersAvailable&&context.live
    &&reminder.epoch===context.epoch&&!locked&&!suspended;
  if(!owner||!current()||!Notification.isSupported())return false;
  const now=Date.now();for(const [id,at] of seen)if(now-at>600_000)seen.delete(id);
  if(seen.has(reminder.id)||seen.size>=256)return false;
  seen.set(reminder.id,now);clearNotices();
  const locate=()=>{
    if(!current())return;
    show();
    if(current())page.send('desktop:locate',reminder);
  };
  const nativeNotice=()=>{
    if(!current()||activeNotice)return;
    const notice=new Notification({title:'医小修工作台',body:'有新的服务事项，请打开工作台核验。',silent:true,icon:path.join(directory,'icon.png')});
    activeNotice=notice;
    const forget=()=>{if(activeNotice===notice)activeNotice=undefined;};
    notice.once('click',()=>{if(activeNotice===notice){forget();locate();}});
    notice.once('close',forget);notice.once('failed',forget);notice.show();
  };
  const background=()=>owner.isMinimized()||!owner.isVisible();
  if(presentation==='new-report'&&background()){
    try{
      let card:ReturnType<typeof createValley>;
      card=createValley(owner,{
        reducedMotion:desktopMotion==='reduce',locate,fallback:nativeNotice,
        canPresent:()=>activeNotice===card&&current()&&background(),
        onClosed:()=>{if(activeNotice===card)activeNotice=undefined;},
      });
      activeNotice=card;
      return true;
    }catch{/* The local window could not be created. Keep the original native path. */}
  }
  nativeNotice();return true;
});
if(!app.requestSingleInstanceLock()){app.quit();}
else{
  app.on('second-instance',show);
  // Finish cancelling Electron's quit cycle before closing a child view; closing synchronously
  // here can re-enter quit while the original before-quit dispatch is still in progress.
  app.on('before-quit',event=>{if(!quitting){event.preventDefault();setImmediate(requestQuit);}});
  app.on('window-all-closed',()=>{tray?.destroy();tray=null;app.quit();});
  // Electron emits ready after the ESM entry finishes evaluating; a top-level await deadlocks startup.
  void app.whenReady().then(async()=>{
  nativeTheme.themeSource='light';Menu.setApplicationMenu(null);
  const ownedSession=session.fromPartition('persist:workbench');
  ownedSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  ownedSession.setPermissionCheckHandler(()=>false);
  ownedSession.on('will-download',(event,item,source,frame)=>{
    const page=content&&!content.webContents.isDestroyed()?content.webContents:null;
    if(!page||source!==page||!frame||frame!==page.mainFrame||context.epoch===null||!businessDocument(frame.url,config.serverOrigin)||item.getInitiatorOrigin()!==config.serverOrigin
      ||!allowedAttachmentDownload({url:item.getURL(),filename:item.getFilename(),mime:item.getMimeType(),bytes:item.getTotalBytes()},config.serverOrigin)){event.preventDefault();return;}
    // Never choose a filesystem destination for the user. Electron opens its
    // native save dialog; the renderer has neither a path nor a native write API.
    item.setSaveDialogOptions({title:'保存报修附件',defaultPath:item.getFilename(),filters:[{name:'报修附件',extensions:[path.extname(item.getFilename()).slice(1)]}]});
  });
  window=new BrowserWindow({width:1440,height:960,minWidth:900,minHeight:650,title:'医小修工作台',icon:path.join(directory,shell.windowIcon),backgroundColor:'#f7f7f5',frame:false,show:false,
    webPreferences:{preload:path.join(directory,'chrome-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}});
  if(process.platform==='win32'&&app.isPackaged){
    // Explorer needs a real icon resource outside ASAR. Use the installed EXE
    // and never propagate session arguments into a pinned shortcut.
    window.setAppDetails({appId:shell.appId,appIconPath:process.execPath,appIconIndex:0,
      relaunchCommand:'"'+process.execPath+'"',relaunchDisplayName:app.getName()});
  }
  window.removeMenu();
  window.once('ready-to-show',()=>{if(!quitting)window?.show();});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-attach-webview',event=>event.preventDefault());
  window.webContents.on('will-navigate',(event,url)=>{if(url!==chromeUrl)event.preventDefault();});
  window.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));window.webContents.session.setPermissionCheckHandler(()=>false);
  content=new WebContentsView({webPreferences:{session:ownedSession,preload:path.join(directory,'preload.cjs'),additionalArguments:['--workbench-origin='+config.serverOrigin],sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,backgroundThrottling:false}});
  window.contentView.addChildView(content);
  loginChrome=new WebContentsView({webPreferences:{preload:path.join(directory,'chrome-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}});
  const loginChromePage=loginChrome.webContents;
  loginChrome.setBackgroundColor('#00000000');loginChrome.setVisible(false);window.contentView.addChildView(loginChrome);
  loginChromePage.setWindowOpenHandler(()=>({action:'deny'}));loginChromePage.on('will-attach-webview',event=>event.preventDefault());
  loginChromePage.on('will-navigate',(event,url)=>{if(url!==loginChromeUrl)event.preventDefault();});
  loginChromePage.on('will-redirect',(event,url)=>{if(url!==loginChromeUrl)event.preventDefault();});
  const controlsUnavailable=()=>{controlsReady=false;menuOpen=false;if(!quitting){layout();sendState();}};
  loginChromePage.on('render-process-gone',controlsUnavailable);
  loginChromePage.once('destroyed',()=>{loginChrome=null;controlsUnavailable();});
  void loginChromePage.loadURL(loginChromeUrl).catch(()=>{});
  content.setBackgroundColor('#ffffff');
  // Prepare at final bounds without hiding the owned remote view. Native
  // occlusion needs the bounded visibility exception documented in layout().
  // Native child views paint above BrowserWindow; a second trusted view covers it.
  content.setVisible(true);
  startupView=new WebContentsView({webPreferences:{preload:path.join(directory,'startup-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,backgroundThrottling:true}});
  const startupPage=startupView.webContents;
  startupView.setBackgroundColor('#e9e9eb');window.contentView.addChildView(startupView);
  startupPage.setWindowOpenHandler(()=>({action:'deny'}));startupPage.on('will-attach-webview',event=>event.preventDefault());
  startupPage.on('will-navigate',(event,url)=>{if(url!==startupUrl)event.preventDefault();});
  startupPage.on('will-redirect',(event,url)=>{if(url!==startupUrl)event.preventDefault();});
  let loginPresentation=false,initializingContent=true;
  // A committed document can still display the previous QR frame. Keep the
  // transparent controls in place while its deferred entry module loads.
  let awaitingHeader=false,legacyHeaderTimer:ReturnType<typeof setTimeout>|undefined;
  const endHandoff=()=>{
    awaitingHeader=false;
    if(legacyHeaderTimer)clearTimeout(legacyHeaderTimer);
    legacyHeaderTimer=undefined;
  };
  layout=()=>{if(window&&content){
    if(awaitingHeader&&(requestedHeader||recovery||!controlsReady))endHandoff();
    const {width,height}=window.getContentBounds();
    const wasIntegrated=integrated;
    integrated=requestedHeader&&controlsReady&&startup.phase==='released'&&!recovery&&!loginPresentation
      &&content.getVisible()&&businessDocument(content.webContents.getURL(),config.serverOrigin);
    // A fully covered parent is throttled before it can commit no-drag.
    // Its stale Windows hit regions would swallow clicks on the page below.
    if(integrated!==wasIntegrated)window.webContents.setBackgroundThrottling(!integrated);
    const top=loginPresentation||awaitingHeader||integrated?0:TITLEBAR_HEIGHT;
    // Electron 45 marks an otherwise-visible native child as document.hidden
    // under this cover (see the retained native visibility probe). Temporarily
    // allow preparation only while active and waiting for this login scene.
    const preparing=initializingContent||!!startupView&&startup.active&&startup.phase==='covering'&&startup.scene==='loading'&&loginPresentation;
    content.webContents.setBackgroundThrottling((loginPresentation||startup.phase!=='released')&&!preparing);
    content.setBounds({x:0,y:top,width,height:Math.max(0,height-top)});
    if(menuOpen||!offeredVersion())updateHint=false;
    loginChrome?.setBounds(menuOpen?{x:0,y:0,width,height}:integrated
      ?{x:Math.max(0,width-controlsWidth()),y:0,width:controlsWidth(),height:HEADER_CONTROLS.height+(updateHint?13:0)}
      :{x:0,y:0,width,height:TITLEBAR_HEIGHT});
    loginChrome?.setVisible(menuOpen||integrated||startup.phase!=='released'||(loginPresentation||awaitingHeader)&&content.getVisible());
    startupView?.setBounds({x:0,y:TITLEBAR_HEIGHT,width,height:Math.max(0,height-TITLEBAR_HEIGHT)});
  }};
  layout();window.on('resize',()=>{layout();if(integrated)sendState();});
  const page=content.webContents;
  let lease:(LoginLease&{processId:number;routingId:number})|null=null;
  let mediaWatchdog:ReturnType<typeof setInterval>|null=null,overlayDocumentVisible=true,mediaTicks=0,mediaTick=performance.now(),observedFrame=false,observedDrawCount=0;
  let sceneTimer:ReturnType<typeof setTimeout>|null=null,compatibilityTimer:ReturnType<typeof setTimeout>|null=null,releaseTimer:ReturnType<typeof setTimeout>|null=null;
  let sceneBudget=20_000,compatibilityBudget=1_000,sceneClock=0,compatibilityClock=0,domReady=false,protocolConnected=false,diagnosticCount=0,sceneDocument='about:blank';
  let presentedGeneration=-1,nativeDiagnosticCount=0,lastNativeState='';
  type DocumentStage='bootstrap'|'embedded-login'|'official-login'|'callback'|'business'|'local-error'|'other';
  type DiagnosticEvent='start'|'navigation'|'dom-ready'|'overlay-dom-ready'|'connect'|'prepared'|'presented'|'first-frame'|'first-cycle-complete'|'metadata'|'playing'|'waiting'|'stalled'|'reduced-motion'|'native-state'|'scene'|'releasing'|'released'|'fault'|'compatibility-dom-ready-only'|'scene-timeout'|'content-bootstrap-failed'|'overlay-release-timeout';
  const documentStage=():DocumentStage=>{
    if(sceneDocument==='about:blank')return 'bootstrap';
    if(sceneDocument===unavailableUrl||sceneDocument.startsWith(unavailableUrl+'#'))return 'local-error';
    if(embeddedLoginDocument(sceneDocument,config.serverOrigin))return 'embedded-login';
    if(businessDocument(sceneDocument,config.serverOrigin))return 'business';
    if(loginEntryPath(sceneDocument,config.serverOrigin)===OFFICIAL_LOGIN_PATH)return 'official-login';
    try{const url=new URL(sceneDocument);if(url.origin===config.serverOrigin&&url.pathname==='/workbench/callback')return 'callback';if(url.origin==='https://login.work.weixin.qq.com'&&allowedNavigation(sceneDocument,config.serverOrigin))return 'official-login';}catch{/* Only a fixed stage enters diagnostics. */}
    return 'other';
  };
  const nativeSnapshot=()=>({visible:!!window?.isVisible(),minimized:!!window?.isMinimized(),focused:!!window?.isFocused(),locked,suspended,active:startup.active,startupVisible:!!startupView?.getVisible()});
  const traceStartup=(event:DiagnosticEvent)=>{
    if(diagnosticCount>=160)return;diagnosticCount++;
    try{
      const logs=app.getPath('logs');mkdirSync(logs,{recursive:true});
      appendFileSync(path.join(logs,'startup.jsonl'),JSON.stringify({at:Date.now(),appVersion:app.getVersion(),startupId,elapsedMs:Math.round(performance.now()-startupStarted),event,documentStage:documentStage(),generation:startup.generation,phase:startup.phase,video:startup.video,firstFrame:startup.firstFrame,firstPlaybackComplete:startup.firstPlaybackComplete,scene:startup.scene,failure:startup.failure,recovery,motion:desktopMotion,...nativeSnapshot()})+'\n');
    }catch{/* Diagnostics must not prevent login recovery. */}
  };
  const traceNativeState=()=>{
    if(startup.phase==='released')return;
    const snapshot=JSON.stringify(nativeSnapshot());if(snapshot===lastNativeState)return;lastNativeState=snapshot;
    // Keep focus changes useful without letting repeated window activity consume the stage log.
    if(nativeDiagnosticCount>=24)return;nativeDiagnosticCount++;traceStartup('native-state');
  };
  const observedMediaSignals=new Set<StartupSignal['type']>();
  const notifyPresented=()=>{
    if(!lease||page.isDestroyed()||!embeddedLoginDocument(page.getURL(),config.serverOrigin))return;
    page.mainFrame.send('desktop-login:presentation',{generation:lease.generation,nonce:lease.nonce,presented:startup.phase==='released'});
    if(startup.phase==='released'&&presentedGeneration!==lease.generation){presentedGeneration=lease.generation;traceStartup('presented');}
  };
  traceStartup('start');traceNativeState();
  const stopSceneTimers=()=>{if(sceneTimer)clearTimeout(sceneTimer);if(compatibilityTimer)clearTimeout(compatibilityTimer);sceneTimer=null;compatibilityTimer=null;};
  const syncSceneTimers=()=>{
    const now=performance.now();
    if(sceneTimer){clearTimeout(sceneTimer);sceneBudget=Math.max(1,sceneBudget-(now-sceneClock));sceneTimer=null;}
    if(compatibilityTimer){clearTimeout(compatibilityTimer);compatibilityBudget=Math.max(1,compatibilityBudget-(now-compatibilityClock));compatibilityTimer=null;}
    if(!startup.active||startup.scene!=='loading'||!startup.generation||quitting)return;
    // OAuth authorization is in flight. The login scene budget must not abort it.
    if(documentStage()==='callback')return;
    if(startup.phase==='released'&&!embeddedLoginDocument(sceneDocument,config.serverOrigin))return;
    const generation=startup.generation;
    sceneClock=now;sceneTimer=setTimeout(()=>{sceneTimer=null;if(generation!==startup.generation||startup.scene!=='loading')return;traceStartup('scene-timeout');page.stop();beginRecovery(recoveryTarget(page.getURL(),config.serverOrigin,'GET',activeLoginEntry)??config.serverOrigin+activeLoginEntry,net.isOnline()?'unavailable':'offline');},sceneBudget);sceneTimer.unref();
    if(domReady&&!protocolConnected){compatibilityClock=now;compatibilityTimer=setTimeout(()=>{compatibilityTimer=null;if(generation!==startup.generation||startup.scene!=='loading')return;traceStartup('compatibility-dom-ready-only');finishRecovery();content?.setVisible(true);updateStartup({type:'scene',generation,scene:'compatibility'});},compatibilityBudget);compatibilityTimer.unref();}
  };
  const releaseOverlay=()=>{
    if(mediaWatchdog)clearInterval(mediaWatchdog);mediaWatchdog=null;
    const view=startupView;startupView=null;
    if(view){window?.contentView.removeChildView(view);if(!view.webContents.isDestroyed())view.webContents.close();}
    traceStartup('released');layout();notifyPresented();sendState();if(window?.isFocused()&&!recovery&&!menuOpen)focusContent();
  };
  updateStartup=event=>{
    const previous=startup;
    if(event.type==='video'&&event.signal.type==='progress'){
      // A slow but advancing source cycle is healthy. This bounded heartbeat
      // only renews the no-progress fault budget; it never opens the handoff gate.
      if(startup.active&&startupNativeActive()&&overlayDocumentVisible&&event.signal.drawCount>observedDrawCount){observedDrawCount=event.signal.drawCount;mediaTicks=0;mediaTick=performance.now();}
      return;
    }
    if(event.type==='active')mediaTick=performance.now();
    else if(startupNativeActive()!==startup.active){mediaTick=performance.now();startup=transitionStartup(startup,{type:'active',active:startupNativeActive()});}
    if(event.type==='video'&&event.signal.type==='visibility')overlayDocumentVisible=event.signal.visible;
    startup=transitionStartup(startup,event);
    if(previous.phase==='releasing'&&startup.phase!=='releasing'&&releaseTimer){clearTimeout(releaseTimer);releaseTimer=null;}
    if(previous.generation!==startup.generation)traceStartup('navigation');
    if(!previous.firstFrame&&startup.firstFrame)traceStartup('first-frame');
    if(!previous.firstPlaybackComplete&&startup.firstPlaybackComplete)traceStartup('first-cycle-complete');
    if(previous.failure!==startup.failure&&startup.failure)traceStartup('fault');
    if(previous.video!==startup.video&&startup.video==='reduced-motion')traceStartup('reduced-motion');
    if(previous.scene!==startup.scene)traceStartup(startup.scene==='prepared'?'prepared':'scene');
    if(event.type==='video'&&(event.signal.type==='metadata'||event.signal.type==='playing'||event.signal.type==='waiting'||event.signal.type==='stalled')&&!observedMediaSignals.has(event.signal.type)){
      observedMediaSignals.add(event.signal.type);traceStartup(event.signal.type);
    }
    if(startup.phase==='releasing'&&previous.phase!=='releasing'){
      traceStartup('releasing');
      layout();
      const generation=startup.generation;
      // A compositor/preload failure may prevent the fade receipt. This only
      // releases an already-open gate; it never supplies video completion.
      releaseTimer=setTimeout(()=>{releaseTimer=null;if(startup.phase==='releasing'&&startup.generation===generation){traceStartup('overlay-release-timeout');updateStartup({type:'video',signal:{version:1,type:'released',generation}});}},1200);releaseTimer.unref();
    }
    if(startup.phase==='released'&&previous.phase!=='released')releaseOverlay();
    layout();traceNativeState();if(event.type==='active'||event.type==='scene'||previous.active!==startup.active)syncSceneTimers();
    sendState();
  };
  const validateLease=(event:Electron.IpcMainInvokeEvent,value:unknown)=>{
    const offered=readLoginLease(value);
    const frame=event.senderFrame;
    if(!lease||!domReady||!frame||offered.generation!==startup.generation||offered.generation!==lease.generation||offered.nonce!==lease.nonce
      ||frame.processId!==lease.processId||frame.routingId!==lease.routingId)throw Error('DESKTOP_LOGIN_DOCUMENT_REJECTED');
    if(!protocolConnected){protocolConnected=true;traceStartup('connect');}syncSceneTimers();
    return offered.generation;
  };
  connectLogin=(event,value)=>{validateLease(event,value);};
  prepareLogin=(event,value)=>{
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||!('lease' in value)||!('prepared' in value))throw Error('DESKTOP_LOGIN_PREPARED_INVALID');
    readLoginPrepared(value.prepared);const generation=validateLease(event,value.lease);
    finishRecovery();content?.setVisible(true);updateStartup({type:'scene',generation,scene:'prepared'});notifyPresented();layout();
    return {presented:startup.phase==='released'};
  };
  const nativeActivity=()=>{updateStartup({type:'active',active:startupNativeActive()});};
  startupPage.on('dom-ready',()=>{startupView?.setBackgroundColor('#00000000');traceStartup('overlay-dom-ready');sendState();focusContent();});
  const overlayFailed=(signal:StartupSignal)=>{updateStartup({type:'video',signal});if(startup.scene==='loading')beginRecovery(config.serverOrigin+activeLoginEntry,'unavailable');if(startup.phase==='releasing')updateStartup({type:'video',signal:{version:1,type:'released',generation:startup.generation}});};
  startupPage.on('did-fail-load',(_event,code,_description,_url,mainFrame)=>{if(mainFrame&&code!==-3)overlayFailed({version:1,type:'failed',reason:'overlay-load-failed'});});
  startupPage.on('render-process-gone',()=>overlayFailed({version:1,type:'failed',reason:'overlay-crashed'}));
  startupPage.on('preload-error',()=>overlayFailed({version:1,type:'failed',reason:'overlay-load-failed'}));
  startupPage.on('unresponsive',()=>overlayFailed({version:1,type:'failed',reason:'overlay-crashed'}));
  // Also diagnose a local script/preload that never started its own watchdog.
  // Only observed visible ticks without drawing progress count; neither clock
  // can satisfy firstPlaybackComplete.
  mediaWatchdog=setInterval(()=>{
    const now=performance.now(),delta=Math.min(1000,Math.max(0,now-mediaTick));mediaTick=now;
    if(startup.firstFrame&&!observedFrame){observedFrame=true;mediaTicks=0;}
    if(!startup.active||!overlayDocumentVisible||startup.phase!=='covering'||startup.firstPlaybackComplete||startup.video==='failed'||startup.video==='reduced-motion')return;
    mediaTicks+=delta;
    if(mediaTicks>=8000)updateStartup({type:'video',signal:{version:1,type:'failed',reason:startup.firstFrame?'playback-stalled':'first-frame-timeout'}});
  },250);mediaWatchdog.unref();
  void startupPage.loadURL(startupUrl).catch(()=>overlayFailed({version:1,type:'failed',reason:'overlay-load-failed'}));
  let loginTimer:ReturnType<typeof setTimeout>|null=null,loginRefreshAt=0,pendingLogin=false;
  let pendingLoginPath:LoginEntryPath=EMBEDDED_LOGIN_PATH;
  let requestedDocument:{url:string;method:string}|null=null;
  let networkRetry:ReturnType<typeof setTimeout>|null=null,loadDeadline:ReturnType<typeof setTimeout>|null=null,networkAttempts=0;
  let target:string|null=null,lastDocument=config.serverOrigin+defaultLoginEntry,activeLoginEntry=defaultLoginEntry;
  let rendererCrashes=0,crashWindow=0;
  const clearRecoveryTimers=()=>{if(networkRetry)clearTimeout(networkRetry);if(loadDeadline)clearTimeout(loadDeadline);networkRetry=null;loadDeadline=null;};
  const finishRecovery=()=>{clearRecoveryTimers();networkAttempts=0;target=null;recovery=null;};
  const displayRecovery=(value:RecoveryState)=>{closeMenu(false);recovery=value;lease=null;domReady=false;clearNotices();content?.setVisible(false);updateStartup({type:'scene',generation:startup.generation,scene:'error'});layout();sendState();};
  const queueRecovery=()=>{if(networkRetry||recovery==='failed')return;networkRetry=setTimeout(()=>{networkRetry=null;retryRecovery();},Math.min(30_000,1000*2**Math.min(networkAttempts++,5)));networkRetry.unref();};
  const retryRecovery=()=>{
    if(!target||page.isDestroyed()||!window||window.isDestroyed()||quitting||suspended)return;
    if(!net.isOnline()){displayRecovery('offline');queueRecovery();return;}
    if(page.isLoadingMainFrame())return;
    // A still-live document may have protected input. Resume it without navigating away.
    if(context.epoch&&context.blocked&&!page.isCrashed()){finishRecovery();content?.setVisible(true);layout();sendState();return;}
    clearRecoveryTimers();displayRecovery('reconnecting');
    if(startupView){content?.setVisible(true);layout();}
    loadDeadline=setTimeout(()=>{loadDeadline=null;if(!recovery)return;page.stop();displayRecovery(net.isOnline()?'unavailable':'offline');queueRecovery();},15_000);loadDeadline.unref();
    void page.loadURL(target).catch(()=>{});
  };
  const beginRecovery=(value:string,kind:RecoveryState='offline')=>{target=value;stopLoginTimer();pendingLogin=false;displayRecovery(kind);queueRecovery();};
  const checkConnection=()=>{
    if(page.isDestroyed()||quitting)return;
    if(!net.isOnline()){if(!recovery)beginRecovery(recoveryTarget(lastDocument,config.serverOrigin,'GET',activeLoginEntry)??config.serverOrigin+activeLoginEntry);return;}
    if(recovery&&recovery!=='failed')retryRecovery();
  };
  reconnect=()=>{if(!recovery)return;rendererCrashes=0;if(recovery==='failed')recovery='reconnecting';retryRecovery();};
  const connectionMonitor=setInterval(()=>{if(!net.isOnline()||recovery&&recovery!=='failed'&&!networkRetry)checkConnection();},2000);connectionMonitor.unref();
  window.on('focus',checkConnection);powerMonitor.on('resume',checkConnection);powerMonitor.on('unlock-screen',checkConnection);
  const stopLoginTimer=()=>{if(loginTimer)clearTimeout(loginTimer);loginTimer=null;loginRefreshAt=0;};
  const callbackDocument=(url:string)=>{try{const value=new URL(url);return value.origin===config.serverOrigin&&value.pathname==='/workbench/callback';}catch{return false;}};
  const renewLogin=()=>{
    if(!pendingLogin||page.isDestroyed()||!allowedNavigation(page.getURL(),config.serverOrigin)||businessDocument(page.getURL(),config.serverOrigin)||callbackDocument(page.getURL()))return;
    if(embeddedLoginDocument(page.getURL(),config.serverOrigin)){
      // The page owns its timer and coalesces native resume with its own pending renewal.
      void page.executeJavaScript("window.dispatchEvent(new Event('workbench-login-expired'))",false).catch(()=>{});return;
    }
    stopLoginTimer();pendingLogin=false;login(pendingLoginPath);
  };
  ownedSession.webRequest.onBeforeRequest((details,callback)=>{
    if(!page.isDestroyed()&&details.webContentsId===page.id&&details.resourceType==='mainFrame'){
      requestedDocument={url:details.url,method:details.method};
      const entry=loginEntryPath(details.url,config.serverOrigin);if(entry)activeLoginEntry=entry;
    }
    callback({});
  });
  ownedSession.webRequest.onHeadersReceived((details,callback)=>{
    if(details.webContentsId===page.id&&details.resourceType==='mainFrame'&&details.method==='GET'){
      const delay=loginRefreshDelay(details.url,config.serverOrigin,details.statusCode,details.responseHeaders??{});
      if(delay!==null){stopLoginTimer();pendingLogin=true;pendingLoginPath=embeddedLoginDocument(details.url,config.serverOrigin)?EMBEDDED_LOGIN_PATH:OFFICIAL_LOGIN_PATH;loginRefreshAt=Date.now()+delay;if(pendingLoginPath===OFFICIAL_LOGIN_PATH){loginTimer=setTimeout(renewLogin,delay);loginTimer.unref();}}
    }
    callback({});
  });
  const renewAfterIdle=()=>{if(loginRefreshAt&&Date.now()>=loginRefreshAt)renewLogin();};
  window.on('focus',renewAfterIdle);powerMonitor.on('resume',renewAfterIdle);powerMonitor.on('unlock-screen',renewAfterIdle);
  page.setWindowOpenHandler(()=>({action:'deny'}));page.on('will-attach-webview',event=>event.preventDefault());
  const navigation=(event:Electron.Event,url:string)=>{if(!allowedNavigation(url,config.serverOrigin))event.preventDefault();};
  page.on('will-navigate',navigation);page.on('will-redirect',navigation);
  page.on('will-frame-navigate',event=>{
    if(event.isMainFrame||!embeddedLoginDocument(page.getURL(),config.serverOrigin))return;
    if(event.url!=='about:blank'&&!allowedNavigation(event.url,config.serverOrigin))event.preventDefault();
    else if(event.url!=='about:blank'&&new URL(event.url).origin===config.serverOrigin)event.preventDefault();
  });
  let rejectedDocument=false;
  page.on('did-navigate',(_event,url,status)=>{
    requestedHeader=false;
    const failure=navigationFailure(url,config.serverOrigin,status);
    rejectedDocument=failure!==null;
    if(failure&&window&&!window.isDestroyed()){
      const expiredLogin=pendingLogin&&status===400&&callbackDocument(url);
      stopLoginTimer();pendingLogin=false;
      resetContext();
      if(expiredLogin){login(pendingLoginPath);return;}
      if(status===401&&businessDocument(url,config.serverOrigin)){finishRecovery();loginExpired=true;login(activeLoginEntry);return;}
      finishRecovery();loginPresentation=false;layout();sendState();
      void page.loadFile(path.join(directory,'unavailable.html'),{hash:failure}).catch(()=>{});
    }
    if(!failure&&allowedNavigation(url,config.serverOrigin))lastDocument=recoveryTarget(url,config.serverOrigin,'GET',activeLoginEntry)??lastDocument;
    if(businessDocument(url,config.serverOrigin)&&!failure){
      stopLoginTimer();pendingLogin=false;loginExpired=false;
      awaitingHeader=loginPresentation&&startup.phase==='released';
      loginPresentation=false;layout();
    }
  });
  page.on('did-navigate-in-page',(_event,url,mainFrame)=>{if(mainFrame&&businessDocument(url,config.serverOrigin))lastDocument=recoveryTarget(url,config.serverOrigin,'GET',activeLoginEntry)??lastDocument;});
  page.on('dom-ready',()=>{
    const url=page.getURL();if(rejectedDocument)return;
    traceStartup('dom-ready');if(url==='about:blank')return;
    domReady=true;
    if(awaitingHeader){
      // An older workbench never negotiates integrated-v1. Give it back
      // the standard draggable titlebar, without delaying modern clients.
      legacyHeaderTimer=setTimeout(()=>{endHandoff();layout();sendState();},1200);
      legacyHeaderTimer.unref();
    }
    if(embeddedLoginDocument(url,config.serverOrigin)){
      // A main document has reconnected even though its scene may still need
      // resources. Stop network retries here so they cannot repeatedly hide and
      // reload that same preparing document; the separate scene deadline remains.
      finishRecovery();content?.setVisible(true);
      lease={generation:startup.generation,nonce:randomUUID(),processId:page.mainFrame.processId,routingId:page.mainFrame.routingId};
      notifyPresented();syncSceneTimers();
      // Later QR renewals and callbacks never recreate the startup view.
    }else{
      finishRecovery();content?.setVisible(true);
      updateStartup({type:'scene',generation:startup.generation,scene:url===unavailableUrl||url.startsWith(unavailableUrl+'#')?'error':'other'});
    }
    layout();sendState();
  });
  page.on('did-start-navigation',(_event,url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace){
    endHandoff();
    closeMenu(false);
    sceneDocument=url;lease=null;domReady=false;protocolConnected=false;stopSceneTimers();sceneBudget=20_000;compatibilityBudget=1_000;
    if(url!=='about:blank'){updateStartup({type:'navigation',generation:startup.generation+1});syncSceneTimers();}
    if(loginEntryPath(url,config.serverOrigin)){loginPresentation=true;layout();}
    if(callbackDocument(url))stopLoginTimer();else if(embeddedLoginDocument(url,config.serverOrigin)||url===config.serverOrigin+OFFICIAL_LOGIN_PATH){stopLoginTimer();pendingLogin=false;}resetContext();
  }});
  page.on('did-finish-load',()=>{if(window?.isFocused()&&!menuOpen&&!recovery)focusContent();sendState();});window.webContents.on('did-finish-load',sendState);loginChromePage.on('did-finish-load',()=>{controlsReady=true;layout();sendState();});
  page.on('did-fail-load',(_event,code,_description,url,mainFrame)=>{if(mainFrame&&code!==-3&&window&&!window.isDestroyed()){
    rejectedDocument=true;
    const safeTarget=recoveryTarget(url,config.serverOrigin,requestedDocument?.url===url?requestedDocument.method:'',activeLoginEntry);
    stopLoginTimer();pendingLogin=false;
    if(safeTarget&&connectionFailure(code)){
      clearRecoveryTimers();beginRecovery(safeTarget,code===-106||!net.isOnline()?'offline':'unavailable');return;
    }
    finishRecovery();loginPresentation=false;layout();void page.loadFile(path.join(directory,'unavailable.html')).catch(()=>{});
  }});
  page.on('will-prevent-unload',()=>{
    quitting=false;
    finishRecovery();content?.setVisible(true);layout();sendState();
    if(installer){
      const {progress}=installer;installer=undefined;updates?.cancelInstall();
      void dismissProgress(progress,'BLOCKED');return;
    }
    show();void dialog.showMessageBox(window!,{type:'info',message:'当前页面有未保存或未确认的内容，请先在工作台完成核对。',buttons:['返回工作台']});
  });
  page.on('render-process-gone',()=>{
    if(installer){
      const {progress}=installer;installer=undefined;quitting=false;updates?.cancelInstall();
      void dismissProgress(progress,'CANCEL');
    }
    if(quitting||page.isDestroyed())return;
    requestedHeader=false;resetContext();clearRecoveryTimers();if(Date.now()-crashWindow>60_000){crashWindow=Date.now();rendererCrashes=0;}
    beginRecovery(recoveryTarget(lastDocument,config.serverOrigin,'GET',activeLoginEntry)??config.serverOrigin+activeLoginEntry,++rendererCrashes<=3?'reconnecting':'failed');
  });
  // A destroyed WebContentsView no longer exposes webContents. Drop the view before parent cleanup.
  page.on('destroyed',async()=>{endHandoff();clearInterval(connectionMonitor);if(mediaWatchdog)clearInterval(mediaWatchdog);clearRecoveryTimers();stopLoginTimer();stopSceneTimers();if(releaseTimer)clearTimeout(releaseTimer);lease=null;pendingLogin=false;content=null;
    // Only after the business view has accepted beforeunload. Ordinary quits never arm a relaunch.
    if(quitting&&installer){
      const {progress,check}=installer;installer=undefined;
      try{
        if(locked||suspended||!window?.isVisible()||window.isMinimized()||context.epoch&&context.blocked)throw Error('UPDATE_INTERRUPTED');
        await progress.finish({file:check(),release:check.release});
      }catch{
        if(progress.alive())await progress.finish('CANCEL').catch(()=>{});
        dialog.showErrorBox('医小修工作台','更新未能启动，请重新打开工作台后重试。');
      }
    }
    reconnect=()=>{};prepareLogin=()=>{throw Error('DESKTOP_LOGIN_DOCUMENT_GONE');};connectLogin=()=>{throw Error('DESKTOP_LOGIN_DOCUMENT_GONE');};if(quitting)setImmediate(()=>window?.close());});
  const shortcut=(event:Electron.Event,input:Electron.Input)=>{
    if(input.type!=='keyDown')return;
    if(input.alt&&input.key.toLowerCase()==='m'){event.preventDefault();toggleMenu();return;}
    if(input.key==='F5'||input.control&&!input.alt&&input.key.toLowerCase()==='r'){event.preventDefault();closeMenu();reload();return;}
    if(input.control&&!input.alt&&['+','=','-','0'].includes(input.key)){event.preventDefault();closeMenu();zoom(input.key==='0'?null:input.key==='-'?-.5:.5);}
  };
  page.on('before-input-event',(event,input)=>{if(startupView){event.preventDefault();focusContent();return;}shortcut(event,input);});
  page.on('before-mouse-event',event=>{if(startupView)event.preventDefault();});
  page.on('focus',()=>{if(startupView)focusContent();});
  window.webContents.on('before-input-event',shortcut);loginChromePage.on('before-input-event',shortcut);startupPage.on('before-input-event',shortcut);
  window.on('close',event=>{if(!quitting){event.preventDefault();window?.hide();sendState();}});
  window.on('closed',()=>{stopSceneTimers();if(releaseTimer)clearTimeout(releaseTimer);if(!page.isDestroyed())page.close();if(!loginChromePage.isDestroyed())loginChromePage.close();if(!startupPage.isDestroyed())startupPage.close();startupView=null;content=null;loginChrome=null;window=null;clearNotices();powerMonitor.removeListener('resume',checkConnection);powerMonitor.removeListener('unlock-screen',checkConnection);powerMonitor.removeListener('resume',renewAfterIdle);powerMonitor.removeListener('unlock-screen',renewAfterIdle);powerMonitor.removeListener('lock-screen',onLock);powerMonitor.removeListener('unlock-screen',onUnlock);powerMonitor.removeListener('suspend',onSuspend);powerMonitor.removeListener('resume',onResume);});
  const dismissMenu=()=>closeMenu(false);
  window.on('blur',dismissMenu);window.on('hide',dismissMenu);window.on('minimize',dismissMenu);
  window.on('show',sendState);window.on('hide',sendState);window.on('minimize',sendState);window.on('restore',sendState);window.on('focus',sendState);window.on('blur',sendState);
  window.on('show',nativeActivity);window.on('hide',nativeActivity);window.on('minimize',nativeActivity);window.on('restore',nativeActivity);
  window.on('focus',nativeActivity);window.on('blur',nativeActivity);
  window.on('maximize',sendState);window.on('unmaximize',sendState);
  const powerChanged=()=>{if(locked||suspended)dismissMenu();revision++;clearNotices();nativeActivity();sendState();};
  const onLock=()=>{locked=true;powerChanged();},onUnlock=()=>{locked=false;powerChanged();},onSuspend=()=>{suspended=true;powerChanged();},onResume=()=>{suspended=false;powerChanged();};
  powerMonitor.on('lock-screen',onLock);powerMonitor.on('unlock-screen',onUnlock);powerMonitor.on('suspend',onSuspend);powerMonitor.on('resume',onResume);
  if(config.testUpdatePublicKey){
    const isolated=session.fromPartition('desktop-updates',{cache:false});
    updates=createUpdates({current:app.getVersion(),origin:config.serverOrigin,key:config.testUpdatePublicKey,
      cache:path.join(app.getPath('userData'),'desktop-updates'),
      request:(url,signal)=>isolated.fetch(url,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',signal}),
      notify:next=>{
        const wasVisible=!!offeredVersion();
        updateStatus=next;
        if(!window||quitting)return;

        if(wasVisible!==!!offeredVersion()){layout();sendState();}
        else if(menuOpen)sendControlsState();
      },
    });
    let last=0,online=net.isOnline();
    const tick=()=>{
      if(quitting||updating||suspended||startup.phase!=='released')return;
      const connected=net.isOnline(),due=!online||Date.now()-last>=interval;
      online=connected;
      if(connected&&due){last=Date.now();void updates?.check();}
    };
    const timer=setInterval(tick,15000);
    const first=setTimeout(tick,5000);
    powerMonitor.on('resume',tick);
    window.once('closed',()=>{clearInterval(timer);clearTimeout(first);powerMonitor.removeListener('resume',tick);updates?.close();});
  }
  tray=new Tray(path.join(directory,shell.trayIcon));tray.setToolTip('医小修工作台');tray.on('double-click',show);refreshTray();
  void window.loadFile(path.join(directory,'chrome.html')).catch(()=>{});
  // Initialize only an empty owned target before applying the private presentation preference.
  // No debugging port or protocol capability is exposed to any renderer.
  // The empty target also needs to finish initializing beneath a native cover.
  // Keep the original unthrottled empty-document bootstrap, bounded separately
  // so a failed target/debugger handshake cannot strand generation zero forever.
  let initializationTimer:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([(async()=>{
      await page.loadURL('about:blank');
      if(!initializingContent||quitting||page.isDestroyed()||startup.generation!==0||page.getURL()!=='about:blank')return;
      page.debugger.attach('1.3');
      await page.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:desktopMotion}]});
    })(),new Promise<never>((_resolve,reject)=>{initializationTimer=setTimeout(()=>reject(Error('DESKTOP_CONTENT_BOOTSTRAP_TIMEOUT')),10_000);initializationTimer.unref();})]);
  }catch{
    if(!quitting&&!page.isDestroyed()){page.stop();traceStartup('content-bootstrap-failed');initializingContent=false;layout();beginRecovery(config.serverOrigin+defaultLoginEntry,'unavailable');}
    return;
  }finally{clearTimeout(initializationTimer);initializingContent=false;layout();}
  login();
  }).catch(()=>{dialog.showErrorBox('医小修工作台','桌面程序初始化失败，请检查配置和数据目录。');app.exit(1);});
}
