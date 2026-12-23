import {motionToken,prefersReducedMotion,subscribeMotion} from './tokens';
import {trackAnimation} from './lifecycle';

export type DetailSwitchDirection='next'|'prev';

const STRIP_ATTRS=[
  'id','role','aria-busy','data-skeleton','data-toast-host','data-activity-field',
  'data-presence-banner-anchor','data-presence-editing','data-presence-field-banner',
  'data-presence-banner-host','data-readonly-reason','data-action','data-step-action',
  'data-assignment-history-row','data-loading-status','data-refreshing','data-stale',
  'data-detail-body-enter','data-detail-body-exit','data-new-items-chip-region','data-new-items-chip',
];

function sanitizeClone(root:HTMLElement){
  for(const attr of STRIP_ATTRS)root.removeAttribute(attr);
  for(const node of root.querySelectorAll('*')){
    for(const attr of STRIP_ATTRS)node.removeAttribute(attr);
  }
}

// Pair the two panels on the same animation frame. Only the clipped body
// moves, so the toolbar, board and native window controls stay in place.
const exits=new WeakMap<HTMLElement,{mount:()=>void;play:()=>void}>();

export function holdDetailBody(live:HTMLElement){
  exits.get(live)?.mount();
}

export function startDetailBodyExit(stage:HTMLElement,live:HTMLElement,direction:DetailSwitchDirection):()=>void{
  if(document.hidden||prefersReducedMotion())return()=>{};
  if(!live.firstElementChild||live.getBoundingClientRect().height<=0)return()=>{};
  const liveScroll=live.querySelector<HTMLElement>('.detail-body');
  const scrollTop=liveScroll?.scrollTop??0;
  const clone=live.cloneNode(true) as HTMLElement;
  sanitizeClone(clone);
  clone.className='ds-detail-body-exit';
  clone.setAttribute('aria-hidden','true');
  clone.inert=true;
  clone.setAttribute('data-detail-body-exit',direction);
  // Mount only once the new route commits. A blocked navigation cannot cover
  // its still-interactive form, and a slow commit cannot outrun a fixed timer.
  const mount=()=>{
    if(clone.parentNode)return;
    stage.appendChild(clone);
    const cloneScroll=clone.querySelector<HTMLElement>('.detail-body');
    if(cloneScroll&&scrollTop>0)cloneScroll.scrollTop=scrollTop;
  };
  let animation:Animation|undefined;
  const remove=()=>{clone.remove();};
  const cancel=()=>{
    if(exits.get(live)?.mount===mount)exits.delete(live);
    unsubscribe();
    animation?.cancel();
    remove();
  };
  const unsubscribe=subscribeMotion(()=>{if(document.hidden||prefersReducedMotion())cancel();});
  const play=()=>{
    exits.delete(live);
    unsubscribe();
    if(document.hidden||prefersReducedMotion()){remove();return;}
    mount();
    const offset=live.clientHeight*(direction==='next'?-1:1);
    animation=trackAnimation(clone.animate(
      [{transform:'translateY(0)',opacity:1},{transform:`translateY(${offset}px)`,opacity:0.65}],
      {duration:motionToken('--dur-slow'),easing:motionToken('--ease-standard'),fill:'forwards'},
    ),remove);
  };
  exits.set(live,{mount,play});
  return cancel;
}

export function startDetailBodyEnter(el:HTMLElement,mode:DetailSwitchDirection,onComplete?:()=>void):()=>void{
  exits.get(el)?.play();
  if(document.hidden||prefersReducedMotion()){onComplete?.();return()=>{};}
  el.setAttribute('data-detail-body-enter',mode);
  let settled=false,cancelled=false;
  const cleanup=()=>{if(settled)return;settled=true;el.removeAttribute('data-detail-body-enter');if(!cancelled)onComplete?.();};
  const shift=el.clientHeight*(mode==='next'?1:-1);
  const animation=trackAnimation(el.animate(
    [{transform:`translateY(${shift}px)`,opacity:0.85},{transform:'translateY(0)',opacity:1}],
    {duration:motionToken('--dur-slow'),easing:motionToken('--ease-standard')},
  ),cleanup);
  return()=>{cancelled=true;animation.cancel();cleanup();};
}

export const FULL_PAGE_DETAIL_ENTER_SETTLED='workbench:full-page-detail-enter-settled';

/** C1 full-page detail fade: opacity only over --dur-fast / --ease-standard (also allowed under reduced motion). */
export function startFullPageDetailEnter(el:HTMLElement):()=>void{
  if(document.hidden)return()=>{};
  const animation=trackAnimation(
    el.animate([{opacity:0},{opacity:1}],{duration:motionToken('--dur-fast'),easing:motionToken('--ease-standard')}),
    ()=>el.dispatchEvent(new Event(FULL_PAGE_DETAIL_ENTER_SETTLED)),
  );
  return()=>{animation.cancel();};
}
