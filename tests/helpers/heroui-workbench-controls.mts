import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';
import {captureWeb01Screenshot} from './web01-browser-screenshot.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;

/** Open the current presentation of a purpose, retaining its original form and guards. */
export async function openWorkbenchStep(browser:Pick<Browser,'evaluate'|'waitFor'>,selector:string){
  // Latch the real disclosure; attention can legitimately end while a query settles.
  await browser.waitFor(`(()=>{
    const node=document.querySelector(${JSON.stringify(selector)});
    if(!node)return false;
    const workflow=node.closest('.ds-step-workflow');if(!workflow)return node.checkVisibility();
    const trigger=[...document.querySelectorAll('[aria-controls]')].find(control=>control.getAttribute('aria-controls')===workflow.id);
    if(trigger){
      if(trigger.getAttribute('data-step-open')!=='true'){
        const more=trigger.closest('details.ds-drawer-more');if(more&&!more.open)more.querySelector('summary').click();
        trigger.click();return false;
      }
      return node.checkVisibility();
    }
    const state=workflow.getAttribute('data-step-read-state');
    return node.checkVisibility()&&(state==='ready'||state==='unknown');
  })()`);
}

export async function openWorkbenchUserMenu(browser:Browser){
  // A real account-menu interaction first activates its tab; background rAF is suspended.
  await browser.command('Page.bringToFront');
  if(await browser.evaluate('document.querySelector("[role=menu][aria-label=用户操作]")?.checkVisibility()===true'))return;
  await browser.waitFor('[...document.querySelectorAll("[data-action=open-user-menu]")].some(node=>node.checkVisibility())');
  const location=await browser.evaluate('[...document.querySelectorAll("[data-action=open-user-menu]")].find(node=>node.checkVisibility())?.dataset.menuLocation');
  assert.ok(location==='sidebar'||location==='compact');
  await clickWorkbenchControl(browser,'[data-action="open-user-menu"][data-menu-location="'+location+'"]');
  await browser.waitFor('document.querySelector("[role=menu][aria-label=用户操作]")?.checkVisibility()===true');
}
export async function openWorkbenchSettings(browser:Browser){
  await openWorkbenchUserMenu(browser);await clickWorkbenchControl(browser,'[data-action="open-settings"]');
  await browser.waitFor('document.querySelector(".workbench-settings")?.checkVisibility()===true');
}

/** Authentication/privacy boundary tests may revoke their current session while
 * a protected business modal is open. This preserves their original virtual
 * logout activation; pointer/keyboard menu reachability is tested separately.
 */
export async function openWorkbenchLogoutBoundary(browser:Pick<Browser,'evaluate'|'waitFor'>){
  await browser.waitFor('[...document.querySelectorAll("[data-action=open-user-menu]")].some(node=>node.checkVisibility())');
  await browser.evaluate('[...document.querySelectorAll("[data-action=open-user-menu]")].find(node=>node.checkVisibility()).click()');
  await browser.waitFor('Boolean(document.querySelector("[data-action=logout-workbench]"))');
}

function loggedValue(value:string):string{
  return /^[A-Za-z0-9_-]{1,32}$/u.test(value)&&!/^[a-f\d]{8,}$/iu.test(value)?value:'<value:'+value.length+'>';
}

function loggedSelector(selector:string):string{
  // Preserve selector punctuation and quotes while checking each CSS string or identifier.
  return selector.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?:\\(?:[a-fA-F\d]{1,6}[\t\n\f\r ]?|[\s\S])|[\w\-\u0080-\u{10ffff}])+/gu,
    (token:string)=>{
      const quote=token.startsWith('"')||token.startsWith("'")?token[0]:'';
      return quote?quote+loggedValue(token.slice(1,-1))+quote:loggedValue(token);
    });
}

async function reportClickTimeout(browser:Browser,selector:string){
  const optionSelector=/\[role\s*=\s*(?:option|"option"|'option')\s*\]/u.test(selector);
  const state:unknown=await browser.evaluate(`(()=>{
    const matches=[...document.querySelectorAll(${JSON.stringify(selector)})],active=document.activeElement;
    const page={visibilityState:document.visibilityState,hasFocus:document.hasFocus(),activeElement:{tag:active?.localName??null,role:active?.getAttribute('role')??null}};
    const flags=node=>({visible:node.checkVisibility(),disabled:node.matches(':disabled,[disabled]')||Boolean(node.closest('[aria-disabled=true],[data-disabled]:not([data-disabled=false])'))});
    if(!${optionSelector}){
      const node=matches[0];return {...page,count:matches.length,first:node?{connected:node.isConnected,...flags(node),detailsOpen:node.closest('details')?.open??null}:null};
    }
    const counts=nodes=>{
      const keys=nodes.map(node=>node.getAttribute('data-key')).filter(key=>key!==null);
      return {total:nodes.length,hidden:nodes.filter(node=>!node.checkVisibility()).length,duplicateDataKeys:keys.length-new Set(keys).size};
    };
    const triggers=[...document.querySelectorAll('button[aria-haspopup=listbox],button[data-slot=select-trigger][aria-expanded],input[role=combobox][aria-controls]')].map(trigger=>{
      const controls=trigger.getAttribute('aria-controls'),controlled=controls?document.getElementById(controls):null;
      const isListbox=controlled?.getAttribute('role')==='listbox',inside=matches.filter(node=>isListbox&&controlled.contains(node));
      return {slot:trigger.getAttribute('data-slot'),field:trigger.closest('.workbench-select')?.querySelector('select')?.name??null,
        expanded:trigger.getAttribute('aria-expanded'),controls,focused:trigger===active,...flags(trigger),
        controlled:{exists:Boolean(controlled),isListbox,visible:controlled?.checkVisibility()??false},
        options:{count:inside.length,matches:inside.map(node=>({dataKey:node.getAttribute('data-key'),...flags(node)}))},outside:counts(matches.filter(node=>!inside.includes(node)))};
    });
    return {...page,documentMatches:counts(matches),triggers};
  })()`).catch(()=>null);
  const payload=JSON.stringify({selector,state},(key,value:unknown)=>{
    if(typeof value!=='string')return value;
    return key==='selector'?loggedSelector(value):loggedValue(value);
  });
  console.log('HEROUI_CLICK_TIMEOUT_B64 '+Buffer.from(payload,'utf8').toString('base64url'));

  const capture=new AbortController();
  const deadline=setTimeout(()=>capture.abort(),2_000);
  try{
    const screenshot=await Promise.race([
      once(capture.signal,'abort').then(()=>({status:'deadline'})),
      captureWeb01Screenshot(browser,'failure',undefined,capture.signal),
    ]).catch(()=>({status:'failed'}));
    if(screenshot.status!=='announced')console.log('HEROUI_CLICK_SCREENSHOT '+JSON.stringify(screenshot));
  }finally{clearTimeout(deadline);}
}

/** Click the actual visible control, including HeroUI's checkbox/radio label. */
export async function clickWorkbenchControl(browser:Browser,selector:string){
  const tab=await browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.closest('[role=tabpanel][hidden]')?.getAttribute('aria-labelledby')??null`);
  if(typeof tab==='string')await clickWorkbenchControl(browser,'#'+tab);
  // v2 filters retain their controls in a native disclosure; use its real trigger first.
  if(await browser.evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)}),panel=node?.closest('details.ds-toolbar-filters');return Boolean(panel&&!panel.open&&!node?.matches('summary'));})()`))await clickWorkbenchControl(browser,'.ds-toolbar-filters>summary');
  const moreLabel=await browser.evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)}),panel=node?.closest('details.ds-drawer-more');return panel&&!panel.open&&!node?.matches('summary')?panel.querySelector('summary')?.getAttribute('aria-label'):null;})()`);
  if(typeof moreLabel==='string')await clickWorkbenchControl(browser,'details.ds-drawer-more>summary[aria-label='+JSON.stringify(moreLabel)+']');
  const workflow=await browser.evaluate(`(()=>{const panel=document.querySelector(${JSON.stringify(selector)})?.closest('.ds-step-workflow');return Boolean(panel&&panel.getAttribute('data-step-read-state')!=='unknown');})()`);
  if(workflow)await openWorkbenchStep(browser,selector);
  const target=`(()=>{const root=document.querySelector(${JSON.stringify(selector)});return root?.matches('[data-slot=checkbox],[data-slot=radio]')?root.querySelector('label'):root?.matches('input[type=checkbox],input[type=radio]')?root.closest('label'):root;})()`;
  const reportTimeout=async(error:unknown):Promise<never>=>{
    if(error instanceof Error&&error.message==='P2_006_BROWSER_WAIT_TIMEOUT')await reportClickTimeout(browser,selector).catch(()=>{});
    throw error;
  };
  await browser.waitFor(`(()=>{
    const node=${target};
    if(!node?.isConnected||!node.checkVisibility()||node.disabled===true||node.closest('[data-disabled=true]'))return false;
    node.scrollIntoView({block:'nearest',inline:'nearest'});
    return true;
  })()`).catch(reportTimeout);
  // Some tab adapters resolve waitFor without a value. Keep the verified coordinates
  // in the evaluated document until this click consumes them.
  const pointKey=JSON.stringify('__workbenchClick_'+randomUUID());
  await browser.waitFor(`(async()=>{
    const node=${target};
    if(!node?.isConnected||!node.checkVisibility()||node.disabled===true||node.closest('[data-disabled=true]'))return false;
    const center=rect=>({x:rect.x+rect.width/2,y:rect.y+rect.height/2});
    const hits=point=>node.contains(document.elementFromPoint(point.x,point.y));
    let before=node.getBoundingClientRect();
    // New rows can move an already-scrolled control outside its scroll container.
    if(!hits(center(before))){
      node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      before=node.getBoundingClientRect();
    }
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(!node.isConnected||!node.checkVisibility()||node.disabled===true||node.closest('[data-disabled=true]'))return false;
    const after=node.getBoundingClientRect();
    if(['x','y','width','height'].some(key=>before[key]!==after[key]))return false;
    const point=center(after);
    if(!hits(point))return false;
    globalThis[${pointKey}]=point;
    return true;
  })()`).catch(reportTimeout);
  const point:unknown=await browser.evaluate(`(()=>{const point=globalThis[${pointKey}];delete globalThis[${pointKey}];return point;})()`);
  assert.ok(point&&typeof point==='object'&&'x' in point&&'y' in point&&typeof point.x==='number'&&typeof point.y==='number');
  await browser.command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:point.x,y:point.y});
  await browser.command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:point.x,y:point.y});
}

export async function openWorkbenchAttachmentTab(browser:Browser){
  const tab='#detail-tab-trigger-attachments';
  await clickWorkbenchControl(browser,tab);
  // An inactive panel is already mounted. A moving tab can miss the pointer,
  // so finish opening this read-only view through its keyboard control if needed.
  if(!await browser.evaluate(`document.querySelector(${JSON.stringify(tab)})?.getAttribute('aria-selected')==='true'`)){
    await browser.waitFor(`(()=>{const button=document.querySelector(${JSON.stringify(tab)});if(!button?.checkVisibility()||button.disabled)return false;button.focus();return document.activeElement===button;})()`);
    for(const type of ['rawKeyDown','keyUp'])await browser.command('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  }
  await browser.waitFor("document.querySelector('#detail-tab-trigger-attachments')?.getAttribute('aria-selected')==='true'&&document.querySelector('#detail-tab-attachments:not([hidden])')?.checkVisibility()===true");
}

/** Install before the transition (before hydration for a reload). Keep the first render, including a missing or enabled button. */
export function observeReadOnlyWorkbenchState(selector:string,businessState:string,stateChangeEvent?:string){
  return `(()=>{
    const stateChangeEvent=${JSON.stringify(stateChangeEvent??null)};
    let captured=false;
    const capture=()=>{
      if(captured||!(${businessState}))return;
      captured=true;
      const button=document.querySelector(${JSON.stringify(selector)});
      globalThis.__readOnlyAtTransition={selector:${JSON.stringify(selector)},button:button instanceof HTMLButtonElement,
        ariaDisabled:button?.getAttribute('aria-disabled')??null,disabled:button?.disabled??null};
      observer.disconnect();
      if(stateChangeEvent)document.removeEventListener(stateChangeEvent,capture);
    };
    const observer=new MutationObserver(capture);
    observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true});
    if(stateChangeEvent)document.addEventListener(stateChangeEvent,capture);
    capture();
  })()`;
}

/** Probe the real button and the edge of its read-only wrapper, before the feature's own command guard. */
export async function assertReadOnlyWorkbenchControl(browser:Browser,selector:string,scopeSelector:string,action:'button'|'submit',assertUnchanged:()=>Promise<void>){
  assert.deepEqual(await browser.evaluate('globalThis.__readOnlyAtTransition'),
    {selector,button:true,ariaDisabled:'true',disabled:false},'the first render of the business state must already be read-only');
  const control=`document.querySelector(${JSON.stringify(selector)})`;
  const wrap=`document.querySelector(${JSON.stringify('[data-readonly-disabled]:has(> :is('+selector+'))')})`;
  await browser.evaluate(`(()=>{
    const button=${control},wrapper=${wrap},form=button.form;
    if(!wrapper||button.parentElement!==wrapper||button.type!==${JSON.stringify(action)}||
       (button.type==='submit'&&!(form instanceof HTMLFormElement)))throw Error('READ_ONLY_ACTION_BOUNDARY_MISSING');
    const seen=[],options=new AbortController(),listen={signal:options.signal};
    let escaped=0,submits=0;
    function input(event){
      if(!event.isTrusted||!wrapper.contains(event.target))return null;
      if(event.type==='click')return 'click';
      if(event.target===button&&(event.key==='Enter'||event.key===' '))return event.code;
      return null;
    }
    for(const name of ['click','keydown']){
      window.addEventListener(name,event=>{const kind=input(event);if(kind)seen.push(kind);},{...listen,capture:true});
      wrapper.parentElement.addEventListener(name,event=>{if(input(event))escaped++;},listen);
    }
    // These two buttons have onClick handlers. A click reaching the actual target is already past the capture guard.
    button.addEventListener('click',()=>{escaped++;},listen);
    form?.addEventListener('submit',()=>{submits++;},{...listen,capture:true});
    globalThis.__readOnlyInput={read:()=>({seen,escaped,submits,sameButton:button===${control}}),close:()=>options.abort()};
  })()`);
  const seen:string[]=[];
  const check=async(input:string)=>{
    seen.push(input);
    assert.deepEqual(await browser.evaluate('globalThis.__readOnlyInput.read()'),{seen,escaped:0,submits:0,sameButton:true},input+' must stop at the read-only control');
    await assertUnchanged();
  };
  try{
    const point:unknown=await browser.waitFor(`(async()=>{
      const button=${control},wrapper=${wrap};
      if(!button?.checkVisibility()||!wrapper)return false;
      button.scrollIntoView({block:'nearest',inline:'nearest'});
      const before=button.getBoundingClientRect();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const rect=button.getBoundingClientRect();
      if(!button.isConnected||!rect.width||!rect.height||['x','y','width','height'].some(k=>before[k]!==rect[k]))return false;
      const x=rect.x+rect.width/2,y=rect.y+rect.height/2,hit=document.elementFromPoint(x,y);
      return hit&&(button.contains(hit)||hit===wrapper)?{x,y}:false;
    })()`);
    assert.ok(point&&typeof point==='object'&&'x' in point&&'y' in point&&typeof point.x==='number'&&typeof point.y==='number');
    for(const type of ['mousePressed','mouseReleased'])await browser.command('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:point.x,y:point.y});
    await check('click');

    const direction:unknown=await browser.evaluate(`(()=>{
      const button=${control},scope=button.closest(${JSON.stringify(scopeSelector)});
      const stops=[...scope.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex]')].filter(node=>
        node instanceof HTMLElement&&node.tabIndex>=0&&node.checkVisibility({visibilityProperty:true})&&!node.matches(':disabled')&&!node.closest('[inert]'));
      const index=stops.indexOf(button),next=stops[index+1],neighbor=next??stops[index-1];
      if(index<0||!neighbor||neighbor===button)throw Error('READ_ONLY_TAB_NEIGHBOR_MISSING');
      neighbor.focus();
      if(document.activeElement!==neighbor)throw Error('READ_ONLY_TAB_START_NOT_FOCUSED');
      return next?'backward':'forward';
    })()`);
    assert.ok(direction==='backward'||direction==='forward');
    for(const type of ['rawKeyDown','keyUp'])await browser.command('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:direction==='backward'?8:0});
    for(const [key,code,keyCode] of [['Enter','Enter',13],[' ','Space',32]] as const){
      assert.equal(await browser.evaluate(`document.activeElement===${control}&&${control}.tabIndex>=0`),true,'real Tab navigation must reach the action');
      for(const type of ['keyDown','keyUp'])await browser.command('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:keyCode});
      await check(code);
    }
  }finally{await browser.evaluate('globalThis.__readOnlyInput.close()');}
}

export async function chooseWorkbenchSelect(browser:Browser,selector:string,value:string){
  await clickWorkbenchControl(browser,selector+' [data-slot=select-trigger]');
  await clickWorkbenchControl(browser,'[role=option][data-key='+JSON.stringify(value)+']');
  await browser.waitFor(`document.querySelector(${JSON.stringify(selector+' select')})?.value===${JSON.stringify(value)}`);
}

export async function openWorkbenchDialog(browser:Pick<Browser,'evaluate'|'waitFor'>,selector:string,trigger:string){
  if(!await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)){
    await browser.waitFor(`document.querySelector(${JSON.stringify(trigger)})?.disabled===false`);
    await browser.evaluate(`document.querySelector(${JSON.stringify(trigger)}).click()`);
  }
  await browser.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()===true`);
}

export async function openWorkbenchDates(browser:Browser){
  const trigger='[data-action=open-handled-date-filter]';
  await browser.waitFor(`document.querySelector('${trigger}:not([aria-disabled=true])')?.checkVisibility()===true`);
  if(!await browser.evaluate(`document.querySelector('${trigger}').closest('details').open`))await clickWorkbenchControl(browser,trigger);
  // The native disclosure opens before React mounts both ends of the date range.
  await browser.waitFor(`(()=>{
    const inputs=document.querySelectorAll('.processed-date-picker [data-slot=date-input-group-input]');
    return inputs.length===2&&[...inputs].every(input=>['year','month','day'].every(part=>
      input.querySelector('[data-type='+part+']')?.checkVisibility()===true));
  })()`);
}

export async function typeWorkbenchDates(browser:Browser,start:string,end:string){
  await openWorkbenchDates(browser);
  for(const [index,date] of [start,end].entries()){
    const pieces=date.split('-');assert.equal(pieces.length,3);
    for(const [part,value] of [['year',pieces[0]],['month',pieces[1]],['day',pieces[2]]]){
      assert.ok(value);
      await browser.evaluate(`document.querySelectorAll('.processed-date-picker [data-slot=date-input-group-input]')[${index}].querySelector('[data-type=${part}]').focus()`);
      await browser.command('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2});
      await browser.command('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2});
      for(const character of String(Number(value))){await browser.command('Input.dispatchKeyEvent',{type:'keyDown',key:character,text:character});await browser.command('Input.dispatchKeyEvent',{type:'keyUp',key:character});}
    }
    await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const actual=await browser.evaluate(`(()=>{const input=document.querySelectorAll('.processed-date-picker [data-slot=date-input-group-input]')[${index}];return ['year','month','day'].map(part=>Number(input.querySelector('[data-type='+part+']').getAttribute('aria-valuenow')));})()`);
    assert.deepEqual(actual,pieces.map(Number),'keyboard entry must reach the requested calendar date');
  }
}

/** Page, drawer and modal each own at most one primary action; nested regions count separately. */
export async function assertWorkbenchPrimaryActions(browser:Browser){
  const regions:unknown=await browser.evaluate(`(()=>{const roots=[...document.querySelectorAll('.ds-page,.ds-detail,[role=dialog]')].filter(node=>node.checkVisibility());return roots.map(root=>({region:root.getAttribute('aria-label')??root.className,count:[...root.querySelectorAll('[data-tone=primary]')].filter(button=>button.checkVisibility()&&button.closest('.ds-page,.ds-detail,[role=dialog]')===root).length}));})()`);
  assert.ok(Array.isArray(regions));
  for(const region of regions){assert.ok(region&&typeof region==='object'&&'count' in region&&typeof region.count==='number');assert.ok(region.count<=1,'one primary action per visible region: '+JSON.stringify(region));}
}

/** Media cards retain their preview frame instead of ordinary button dimensions. */
export async function assertWorkbenchMediaPreviewGeometry(browser:Browser,width:number){
  // Tab activation and resizing can place a card under the pointer; measure its resting frame.
  await browser.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await browser.waitFor("[...document.querySelectorAll('.detail-media-card img')].every(img=>getComputedStyle(img).transform==='none')");
  const cards:unknown=await browser.evaluate(`(()=>{const close=(a,b)=>Math.abs(a-b)<=1;return [...document.querySelectorAll('.detail-media-card')].filter(n=>n.checkVisibility()).map(n=>{const r=n.getBoundingClientRect(),c=getComputedStyle(n),label=n.querySelector('.ds-button-label'),l=label?.getBoundingClientRect(),image=n.querySelector('img'),i=image?.getBoundingClientRect();return {height:r.height,unpadded:c.padding==='0px',labelFills:Boolean(l&&close(l.width,n.clientWidth)&&close(l.height,n.clientHeight)),imageFills:!image||Boolean(i&&l&&close(i.width,l.width)&&close(i.height,l.height)&&getComputedStyle(image).objectFit==='cover')};});})()`);
  assert.ok(Array.isArray(cards));assert.ok(cards.length>0,'media geometry must observe actual preview cards');
  for(const card of cards){assert.ok(card&&typeof card==='object'&&'height' in card&&'unpadded' in card&&'labelFills' in card&&'imageFills' in card);assert.equal(card.height,width<=640?145:170);assert.equal(card.unpadded,true);assert.equal(card.labelFills,true);assert.equal(card.imageFills,true);}
}

/** Observe an enabled primary action after its normal CSS transition, never a disabled placeholder. */
export async function assertWorkbenchPrimaryLabelContrast(browser:Browser,selector:string){
  await browser.waitFor(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});return n?.checkVisibility()&&!n.disabled&&n.getAttribute('aria-disabled')!=='true'&&n.dataset.disabled!=='true'&&n.dataset.tone==='primary'&&['rgb(37, 99, 201)','rgb(29, 79, 163)'].includes(getComputedStyle(n).backgroundColor);})()`);
  const colors:unknown=await browser.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)}),label=n.querySelector('.ds-button-label'),foreground=getComputedStyle(n).color,text=getComputedStyle(label).color,background=getComputedStyle(n).backgroundColor,lum=color=>color.match(/[\\d.]+/g).slice(0,3).map(x=>{const v=Number(x)/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0),a=lum(text),b=lum(background);return {foreground,text,background,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};})()`);
  assert.ok(colors&&typeof colors==='object'&&'foreground' in colors&&'text' in colors&&'ratio' in colors&&typeof colors.ratio==='number');
  assert.equal(colors.foreground,'rgb(255, 255, 255)');assert.equal(colors.text,colors.foreground,'primary label inherits the button foreground');assert.ok(colors.ratio>=4.5,'enabled primary text contrast is at least 4.5:1');
}
