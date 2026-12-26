import type {ChromeBridge,ChromeState,ChromeAction} from './policy.mjs';
declare global {interface Window {desktopChrome:ChromeBridge}}
const maximize=document.getElementById('maximize');
// The trusted title bar owns its tooltip. Only the update button needs
// additional space below the reserved corner, and only while shown.
const hint=document.createElement('div');
hint.className='chrome-tip';
hint.setAttribute('role','tooltip');
hint.hidden=true;
document.body.append(hint);
let pendingHint:number|undefined,warmUntil=0,updateHint=false;
function hideHint(){
  clearTimeout(pendingHint);
  if(updateHint){updateHint=false;hint.style.removeProperty('top');void window.desktopChrome.updateHint(false);}
  if(!hint.hidden)warmUntil=performance.now()+400;
  hint.hidden=true;
}
function queueHint(button:HTMLElement){
  hideHint();
  pendingHint=window.setTimeout(()=>{
    const label=button.dataset.tip;
    if(!label||button.hidden||button.getAttribute('aria-expanded')==='true'||!button.matches(':hover,:focus-visible'))return;
    hint.textContent=label;
    if(label==='更多操作 (Alt+M)'){
      hint.textContent='更多操作';
      const key=document.createElement('kbd');key.textContent='Alt+M';hint.append(key);
    }
    hint.hidden=false;
    const box=button.getBoundingClientRect();
    if(button.id==='installUpdate'){
      updateHint=true;
      hint.style.top=Math.round(box.bottom+6)+'px';
      void window.desktopChrome.updateHint(true);
    }
    const left=document.body.hasAttribute('data-integrated')
      ?box.left+(box.width-hint.offsetWidth)/2
      :(button.closest('.window-actions')??button).getBoundingClientRect().left-hint.offsetWidth-8;
    hint.style.left=Math.round(Math.max(2,Math.min(left,innerWidth-hint.offsetWidth-2)))+'px';
  },performance.now()<warmUntil?0:400);
}
window.addEventListener('blur',hideHint);
// Closing the menu can dispatch resize after pointerenter. A pending
// hover measures the current bounds when its timer fires.
window.addEventListener('resize',()=>{if(!hint.hidden&&!updateHint)hideHint();});
document.addEventListener('keydown',hideHint,true);
document.addEventListener('visibilitychange',hideHint);
const menu=document.getElementById('moreMenu');
const items=()=>Array.from(menu?.querySelectorAll<HTMLButtonElement>('button:not([hidden])')??[]);
function renderMenu(state:ChromeState){
  document.body.toggleAttribute('data-menu-open',state.menuOpen);
  if(!menu)return;
  const opening=menu.hidden&&state.menuOpen;
  menu.hidden=!state.menuOpen;
  if(!state.menuOpen)return;
  const update=state.menuUpdate;
  document.getElementById('menuOfficial')!.hidden=!state.loginCompatibility||state.integrated;
  const check=document.getElementById('menuCheck')!;
  const install=document.getElementById('menuInstall')!;
  const status=document.getElementById('menuStatus')!;
  const focused=document.activeElement;
  if(opening)document.getElementById('menuVersion')!.textContent='医小修 '+state.appVersion;
  check.hidden=!update||!['idle','current','failed'].includes(update.phase);
  install.hidden=update?.phase!=='ready';
  status.hidden=!update||!['checking','downloading','verifying'].includes(update.phase);
  document.getElementById('menuUpdate')!.dataset.phase=update?.phase??'';
  if(update){
    if(!status.hidden&&status.textContent!==update.label)status.textContent=update.label;
    if(!check.hidden){
      check.textContent=update.phase==='current'?'最新':update.phase==='failed'?'重试':'检查';
      check.title=update.phase==='current'?'最新版本，点击重新检查':update.label;
      check.setAttribute('aria-label',check.title);
    }
    if(!install.hidden){
      install.title=update.label;
      install.setAttribute('aria-label',update.label);
    }
  }
  if(opening||focused instanceof HTMLButtonElement&&menu.contains(focused)&&focused.hidden)menu.focus();
}
if(menu){
  for(const action of ['menuLogin','menuOfficial','menuCheck','menuInstall','menuQuit'] satisfies ChromeAction[]){
    document.getElementById(action)!.addEventListener('click',()=>void window.desktopChrome.command(action));
  }
  document.addEventListener('click',event=>{
    if(!menu.hidden&&event.target instanceof Element&&!event.target.closest('#moreMenu,.window-actions button')){
      void window.desktopChrome.command('menuDismiss');
    }
  });
  document.addEventListener('keydown',event=>{
    if(menu.hidden)return;
    if(event.key==='Escape'||event.key==='Tab'){
      event.preventDefault();void window.desktopChrome.command('menuDismiss');return;
    }
    const list=items(),index=list.findIndex(item=>item===document.activeElement);
    const next=event.key==='Home'?0:event.key==='End'?list.length-1:
      event.key==='ArrowDown'?(index+1)%list.length:event.key==='ArrowUp'?(index<=0?list.length-1:index-1):null;
    if(next!==null){event.preventDefault();list[next]?.focus();}
  });
}
const recoveryMessages={
  offline:['工作台已离线','网络恢复后，将自动返回刚才的页面。','重新连接'],
  reconnecting:['正在重新连接','正在尝试打开刚才的页面，请稍候。','正在连接'],
  unavailable:['暂时连不上工作台','正在自动重试，你也可以手动重新连接。','立即重试'],
  failed:['页面暂时无法恢复','页面多次中断，请尝试重新连接。','再次尝试'],
} as const satisfies Record<NonNullable<ChromeState['recovery']>,readonly [string,string,string]>;
const recovery=document.querySelector<HTMLElement>('[data-recovery]');
function renderRecovery(value:ChromeState['recovery']){
  // Other window events also deliver ChromeState. Announce each transition just once.
  if(!recovery||recovery.dataset.recovery===(value??''))return;
  recovery.dataset.recovery=value??'';
  recovery.hidden=!value;
  if(!value)return;
  const [title,description,label]=recoveryMessages[value];
  recovery.querySelector('[data-connection-title]')!.textContent=title;
  recovery.querySelector('[data-connection-description]')!.textContent=description;
  const retry=recovery.querySelector<HTMLButtonElement>('#reconnect')!;
  retry.disabled=value==='reconnecting';
  retry.setAttribute('aria-busy',String(retry.disabled));
  retry.textContent=label;
}
function render(state:ChromeState){
  if(!state.focused||state.menuOpen||state.maximized!==(document.body.dataset.maximized==='true'))hideHint();
  const version=document.querySelector('.surface-name');if(version)version.textContent='v'+state.appVersion;
  document.body.dataset.maximized=String(state.maximized);document.body.dataset.focused=String(state.focused);
  document.body.dataset.reducedMotion=String(state.reducedMotion);
  document.body.dataset.booting=String(state.booting);
  document.querySelector('[data-startup]')?.toggleAttribute('hidden',!state.booting||!!state.recovery);
  renderRecovery(state.recovery);
  document.querySelector('[data-session-notice]')?.toggleAttribute('hidden',!state.loginExpired);
  document.querySelector('[data-compatibility-notice]')?.toggleAttribute('hidden',!state.loginCompatibility);
  document.body.toggleAttribute('data-integrated',state.integrated);
  if(document.body.classList.contains('login-chrome')){
    const install=document.getElementById('installUpdate');
    if(install){
      if(updateHint&&(!state.integrated||!state.updateVersion))hideHint();
      install.hidden=!state.integrated||!state.updateVersion;
      install.dataset.tip=state.updateVersion?'重启以更新至 '+state.updateVersion:'重启以更新';
      install.setAttribute('aria-label',install.dataset.tip);
    }
    const menu=document.getElementById('menu');
    menu?.toggleAttribute('hidden',!state.integrated&&!state.loginCompatibility);
    menu?.setAttribute('data-tip',state.integrated?'更多操作 (Alt+M)':'登录恢复选项');
  }
  maximize?.setAttribute('aria-label',state.maximized?'还原窗口':'最大化');maximize?.setAttribute('data-tip',state.maximized?'还原窗口':'最大化');
  document.getElementById('menu')?.setAttribute('aria-expanded',String(state.menuOpen));
  renderMenu(state);
}
let received=false;window.desktopChrome.onState(state=>{received=true;render(state);});void window.desktopChrome.state().then(state=>{if(!received)render(state);});
for(const action of ['installUpdate','menu','minimize','maximize','close','reconnect'] satisfies ChromeAction[]){
  const button=document.getElementById(action);
  if(!button)continue;
  button.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch')queueHint(button);});
  button.addEventListener('focus',()=>{if(button.matches(':focus-visible'))queueHint(button);});
  for(const event of ['blur','pointerleave','pointercancel','pointerdown','click'])button.addEventListener(event,hideHint);
  // Window state changes can interrupt pointerleave in the native titlebar.
  button.addEventListener('pointermove',()=>button.removeAttribute('data-activated'));
  button.addEventListener('click',event=>{
    if(event.detail>0&&['minimize','maximize','close'].includes(action)){
      button.toggleAttribute('data-activated',true);
      button.blur();
    }
    void window.desktopChrome.command(action);
  });
}
// The local parent remains alive when the remote login renderer fails or crashes.
if(document.body.classList.contains('app-chrome'))window.addEventListener('online',()=>{void window.desktopChrome.command('reconnect');});
