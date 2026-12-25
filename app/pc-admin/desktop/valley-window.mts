import {BrowserWindow,screen} from 'electron';
import {fileURLToPath} from 'node:url';

const url=new URL('./valley.html',import.meta.url).href;
const preload=fileURLToPath(new URL('./valley-preload.cjs',import.meta.url));
const width=340+32,height=156+40;

interface Options {
  reducedMotion:boolean;
  canPresent:()=>boolean;
  locate:()=>void;
  fallback:()=>void;
  onClosed:()=>void;
}

/** A disposable local presentation, never the owner of reminder identity or permission. */
export function createValley(owner:BrowserWindow,options:Options){
  const area=screen.getDisplayMatching(owner.getNormalBounds()).workArea;
  // Offset the card itself by 18/34 DIP from the usable edge, excluding the shadow.
  const popup=new BrowserWindow({
    x:area.x+Math.max(0,area.width-width-2),y:area.y+Math.max(0,area.height-height-8),
    width,height,frame:false,transparent:true,hasShadow:false,backgroundColor:'#00000000',
    show:false,focusable:false,skipTaskbar:true,alwaysOnTop:true,resizable:false,movable:false,
    minimizable:false,maximizable:false,fullscreenable:false,
    webPreferences:{preload,partition:'valley',sandbox:true,contextIsolation:true,nodeIntegration:false,
      webSecurity:true,webviewTag:false,devTools:false,backgroundThrottling:false},
  });
  const page=popup.webContents;
  let phase:'loading'|'visible'|'leaving'|'closed'='loading';
  let timer:NodeJS.Timeout|undefined;
  function close(){
    if(phase==='closed')return;
    phase='closed';
    clearTimeout(timer);
    owner.removeListener('show',close);
    owner.removeListener('restore',close);
    if(!popup.isDestroyed())popup.destroy();
    options.onClosed();
  }
  function fail(){
    const fallback=phase==='loading'&&options.canPresent();
    close();
    if(fallback)options.fallback();
  }
  function dismiss(){
    if(phase!=='visible')return;
    phase='leaving';
    clearTimeout(timer);
    timer=setTimeout(close,300);
    page.send('valley:exit');
  }
  function resume(){
    clearTimeout(timer);
    timer=setTimeout(dismiss,6000);
  }
  try{
    popup.removeMenu();
    owner.once('show',close);
    owner.once('restore',close);
    popup.once('closed',close);
    page.setWindowOpenHandler(()=>({action:'deny'}));
    page.on('will-navigate',event=>event.preventDefault());
    page.on('will-attach-webview',event=>event.preventDefault());
    page.once('render-process-gone',fail);
    page.ipc.on('valley:action',(event,action:unknown)=>{
      if(phase==='closed'||event.sender!==page||event.senderFrame!==page.mainFrame||page.getURL()!==url)return;
      if(phase==='loading'){
        if(action==='failed')return fail();
        if(action!=='ready')return;
        if(!options.canPresent())return close();
        try{
          page.send('valley:enter',options.reducedMotion);
          popup.showInactive();
        }catch{return fail();}
        phase='visible';
        resume();
        return;
      }
      if(phase==='leaving'){if(action==='closed')close();return;}
      if(action==='pause')clearTimeout(timer);
      if(action==='resume')resume();
      if(action==='dismiss')dismiss();
      if(action==='open'){
        const current=options.canPresent();
        close();
        if(current)options.locate();
      }
    });
    timer=setTimeout(fail,5000);
    void page.loadURL(url).catch(fail);
    return {close};
  }catch(error){
    close();
    throw error;
  }
}
