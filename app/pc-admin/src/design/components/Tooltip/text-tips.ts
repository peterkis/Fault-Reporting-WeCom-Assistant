import {motionToken} from '../../motion/tokens';
import './tooltip.css';

// One surface per document. Cards and virtual rows need no additional wrappers,
// subscriptions or tab stops, and the top layer escapes scroll containers.
export function installTextTips(options:{warm?:()=>boolean;opened?:()=>void;closed?:()=>void}={}){
  const lifecycle=new AbortController();
  const events={capture:true,signal:lifecycle.signal};
  const tip=document.createElement('div');
  tip.id='workbench-text-tip';
  tip.className='ds-text-tip';
  tip.setAttribute('role','tooltip');
  tip.setAttribute('popover','manual');
  let anchor:HTMLElement|null=null,described:Element|null=null,timer:number|undefined;
  let focusTarget:Element|null=null;
  let frame=0;
  const observer=new MutationObserver(()=>{
    if(anchor&&(!anchor.isConnected||anchor.dataset.tip!==tip.textContent||!anchor.getClientRects().length))dismiss();
  });

  function dismiss(){
    if(frame){cancelAnimationFrame(frame);frame=0;}
    if(!anchor)return;
    window.clearTimeout(timer);
    observer.disconnect();
    anchor=null;
    focusTarget=null;
    if(described){
      const ids=described.getAttribute('aria-describedby')?.split(/\s+/).filter(id=>id&&id!==tip.id);
      if(ids?.length)described.setAttribute('aria-describedby',ids.join(' '));
      else described.removeAttribute('aria-describedby');
      described=null;
    }
    if(tip.isConnected){tip.remove();options.closed?.();}
    tip.textContent='';
  }

  function show(node:HTMLElement){
    if(!node.isConnected||!node.getClientRects().length||!node.dataset.tip||node.closest('[hidden],[inert],[aria-expanded="true"][aria-haspopup]')){
      dismiss();return;
    }
    const box=node.getBoundingClientRect();
    tip.textContent=node.dataset.tip;
    (node.closest('dialog[open]')??document.body).append(tip);
    tip.showPopover?.();
    const gap=6,edge=8,width=tip.offsetWidth,height=tip.offsetHeight;
    const above=box.top-gap-height,below=box.bottom+gap;
    const fitsAbove=above>=edge;
    const moreRoomAbove=box.top>innerHeight-box.bottom;
    const top=fitsAbove||(moreRoomAbove&&below+height>innerHeight-edge)?above:below;
    const left=box.left+(box.width-width)/2;
    tip.style.left=Math.round(Math.max(edge,Math.min(left,document.documentElement.clientWidth-width-edge)))+'px';
    tip.style.top=Math.round(Math.max(edge,Math.min(top,innerHeight-height-edge)))+'px';
    if(focusTarget&&focusTarget.getAttribute('aria-label')!==tip.textContent){
      described=focusTarget;
      described.setAttribute('aria-describedby',[described.getAttribute('aria-describedby'),tip.id].filter(Boolean).join(' '));
    }
    // Observe only the current path. Never leave a removed row's text in the portal.
    for(let parent:HTMLElement|null=node;parent;parent=parent.parentElement){
      observer.observe(parent,{childList:true,attributes:true,attributeFilter:['data-tip','hidden','inert','class','open']});
    }
    options.opened?.();
  }

  function enter(target:EventTarget|null,keyboard=false){
    if(!(target instanceof Element))return;
    const node=target.closest<HTMLElement>('[data-tip]');
    if(!node?.dataset.tip||target.closest('[data-hover-card-trigger],.ds-read-only-control,.ds-presence-tags,.compact-follow,.attachment-unavailable-hint,[role="tooltip"]')
      ||target.closest('.ds-shortcut-tooltip-anchor')?.querySelector('[data-shortcut-tooltip]')){
      if(!keyboard)dismiss();
      return;
    }
    if(anchor===node)return;
    dismiss();
    anchor=node;
    focusTarget=keyboard?target:null;
    timer=window.setTimeout(()=>show(node),options.warm?.()?0:motionToken('--delay-tooltip'));
  }
  // A stretched link covers the row with ::after. Read the field underneath
  // without changing the link's hit area or intercepting its click.
  function pointerTarget(event:PointerEvent){
    if(event.pointerType==='touch'||event.buttons)return;
    const target=event.target;
    if(target instanceof HTMLElement&&target.hasAttribute('data-tip-cover')){
      const row=target.closest('tr');
      for(const el of document.elementsFromPoint(event.clientX,event.clientY)){
        if(el===target)continue;
        const field=el.closest<HTMLElement>('[data-tip]');
        if(field&&row?.contains(field)){enter(field);return;}
      }
    }
    enter(target);
  }
  document.addEventListener('pointerover',pointerTarget,events);
  document.addEventListener('pointermove',event=>{
    if(!anchor||!(event.target instanceof HTMLElement)||!event.target.hasAttribute('data-tip-cover'))return;
    if(frame)cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{frame=0;pointerTarget(event);});
  },events);
  document.addEventListener('pointerout',event=>{
    if(anchor&&(!(event.relatedTarget instanceof Node)||!anchor.contains(event.relatedTarget)))dismiss();
  },events);
  document.addEventListener('focusin',event=>{
    if(event.target instanceof Element&&event.target.matches(':focus-visible'))enter(event.target,true);
  },events);
  // A drawer may move focus from its container to its heading while the
  // pointer is already resting over a toolbar action.
  document.addEventListener('focusout',event=>{if(event.target===focusTarget)dismiss();},events);
  for(const name of ['pointerdown','click','pointercancel','scroll','visibilitychange','keydown']){
    document.addEventListener(name,dismiss,events);
  }
  for(const name of ['blur','resize','pagehide'])window.addEventListener(name,dismiss,{signal:lifecycle.signal});
  return ()=>{lifecycle.abort();dismiss();};
}
