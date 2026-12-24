import {Tooltip as HeroTooltip} from '@heroui/react';
import {useEffect,useId,useState,useSyncExternalStore} from 'react';
import type {ComponentProps,FocusEvent,HTMLAttributes,KeyboardEvent} from 'react';
import {motionToken} from '../../motion/tokens';
import {installTextTips} from './text-tips';

let warm=false,cooldown:ReturnType<typeof setTimeout>|undefined;
const listeners=new Set<()=>void>();
const owners=new Set<string>();
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
function setWarm(value:boolean){if(warm===value)return;warm=value;for(const listener of listeners)listener();}
function opened(owner:string){owners.add(owner);clearTimeout(cooldown);setWarm(true);}
function closed(owner:string){if(!owners.delete(owner)||owners.size)return;clearTimeout(cooldown);cooldown=setTimeout(()=>setWarm(false),motionToken('--delay-tooltip'));}
function useWarm(){return useSyncExternalStore(subscribe,()=>warm,()=>false);}

export function useWorkbenchTextTips(){
  useEffect(()=>installTextTips({
    delay:()=>warm?0:motionToken('--delay-tooltip'),
    opened:()=>opened('workbench-text-tip'),
    closed:()=>closed('workbench-text-tip'),
  }),[]);
}

/** Shared warmup includes custom CSS tooltips and HeroUI portal tooltips. */
export function useTooltipTrigger(){
  const [open,setOpen]=useState(false),[waiting,setWaiting]=useState(false),isWarm=useWarm(),owner=useId();
  useEffect(()=>{
    if(!waiting)return;
    const timer=setTimeout(()=>{opened(owner);setOpen(true);setWaiting(false);},isWarm?0:motionToken('--delay-tooltip'));
    return()=>clearTimeout(timer);
  },[waiting,isWarm]);
  useEffect(()=>()=>closed(owner),[owner]);
  const leave=()=>{setWaiting(false);setOpen(false);closed(owner);};
  return {
    'data-tooltip-open':open?'true':undefined,
    onPointerEnter:()=>setWaiting(true),
    onPointerLeave:leave,
    onPointerDownCapture:leave,
    onClickCapture:leave,
    onFocus:(event:FocusEvent<HTMLElement>)=>{
      // A focusable unavailable action must explain why even after a pointer
      // interaction, when Chromium may not match :focus-visible.
      if(event.target.matches(':focus-visible,[aria-disabled="true"]'))setWaiting(true);
    },
    onBlur:(event:FocusEvent<HTMLElement>)=>{if(!event.currentTarget.contains(event.relatedTarget))leave();},
    onKeyDown:(event:KeyboardEvent)=>{if(event.key==='Escape')leave();},
  };
}
export function TooltipAnchor({as='span',...props}:HTMLAttributes<HTMLElement>&{as?:'span'|'div'}){
  const attributes=useTooltipTrigger();
  // Read-only controls own capture to prevent activation and bubbling to the card.
  return as==='div'?<div {...attributes} {...props}/>:<span {...attributes} {...props}/>;
}
function Root({onOpenChange,...props}:ComponentProps<typeof HeroTooltip>){
  const isWarm=useWarm(),owner=useId();
  useEffect(()=>{if(props.isOpen)opened(owner);return()=>closed(owner);},[owner,props.isOpen]);
  return <HeroTooltip {...props} delay={isWarm?0:motionToken('--delay-tooltip')} closeDelay={0} onOpenChange={next=>{if(next)opened(owner);else closed(owner);onOpenChange?.(next);}}/>;
}
export const Tooltip=Object.assign(Root,{Trigger:HeroTooltip.Trigger,Content:HeroTooltip.Content});
