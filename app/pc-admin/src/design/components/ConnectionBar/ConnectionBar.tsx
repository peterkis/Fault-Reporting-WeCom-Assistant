import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Check,RefreshCw,WifiOff} from 'lucide-react';
import type {RealtimeView} from '../../../realtime/useRealtime';
import {connectionTiming} from '../../hooks/state-timing';
import {Button} from '../Button/Button';
import './connection-bar.css';

type ConnectionMode='offline'|'stale'|'recovered'|null;

/** Presentation subscribes to the existing transport; only deadline timers, never polling. */
export function ConnectionBar({realtime}:{realtime:RealtimeView}){
  const [online,setOnline]=useState(navigator.onLine),[stale,setStale]=useState(false),[recovered,setRecovered]=useState(false);
  const since=useRef<number|null>(null),hadBreak=useRef(false);
  const slot=useRef<HTMLDivElement|null>(null),pressedPointers=useRef(new Set<number>());
  const down=!online||realtime.status==='offline'||realtime.disconnectedAt!==null&&realtime.disconnectedAt!==undefined;
  const timing=connectionTiming();
  useEffect(()=>{const update=()=>setOnline(navigator.onLine);window.addEventListener('online',update);window.addEventListener('offline',update);return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};},[]);
  useEffect(()=>{
    if(!down)return;
    hadBreak.current=true;since.current??=realtime.disconnectedAt??Date.now();setRecovered(false);
    if((realtime.retryCount??0)<3)return;
    const timeout=window.setTimeout(()=>setStale(true),Math.max(0,since.current+timing.stale-Date.now()));
    return()=>window.clearTimeout(timeout);
  },[down,realtime.disconnectedAt,realtime.retryCount,timing.stale]);
  useEffect(()=>{
    if(down||!hadBreak.current||realtime.lastReadAt===null||realtime.lastReadAt<(since.current??0))return;
    hadBreak.current=false;since.current=null;setStale(false);setRecovered(true);

  },[down,realtime.lastReadAt,timing.recovered]);
  const mode:ConnectionMode=down?(stale?'stale':'offline'):recovered?'recovered':null;
  const [displayedMode,setDisplayedMode]=useState<ConnectionMode>(mode),latestMode=useRef<ConnectionMode>(mode);
  useLayoutEffect(()=>{latestMode.current=mode;if(pressedPointers.current.size===0)setDisplayedMode(mode);},[mode]);
  useEffect(()=>{if(!recovered||displayedMode!=='recovered')return;const timeout=window.setTimeout(()=>setRecovered(false),timing.recovered);return()=>window.clearTimeout(timeout);},[recovered,displayedMode,timing.recovered]);
  useEffect(()=>{
    let resumeTimer:number|undefined;
    const paused=new Set<Animation>(),element=slot.current;
    const pause=()=>{
      for(const animation of element?.getAnimations()??[]){
        if(animation.playState!=='running')continue;
        try{animation.pause();paused.add(animation);}catch{/* A finished transition needs no pause. */}
      }
    };
    const finish=(pointerId?:number)=>{
      if(pointerId===undefined){if(!pressedPointers.current.size)return;pressedPointers.current.clear();}
      else if(!pressedPointers.current.delete(pointerId)||pressedPointers.current.size)return;
      if(resumeTimer!==undefined)window.clearTimeout(resumeTimer);
      // The native click follows pointerup; resume only after that click has been delivered.
      resumeTimer=window.setTimeout(()=>{
        resumeTimer=undefined;if(pressedPointers.current.size)return;
        for(const animation of paused){if(animation.playState==='paused')try{animation.play();}catch{/* A cancelled transition needs no resume. */}}
        paused.clear();setDisplayedMode(latestMode.current);
      },0);
    };
    const down=(event:PointerEvent)=>{
      if(event.button!==0||pressedPointers.current.has(event.pointerId))return;
      if(resumeTimer!==undefined){window.clearTimeout(resumeTimer);resumeTimer=undefined;}
      pressedPointers.current.add(event.pointerId);pause();
    };
    const up=(event:PointerEvent)=>finish(event.pointerId);
    const move=(event:PointerEvent)=>{if(event.pointerType==='mouse'&&event.buttons===0)finish(event.pointerId);};
    const blur=()=>finish(),visibility=()=>{if(document.visibilityState==='hidden')finish();};
    const transition=()=>{if(pressedPointers.current.size)pause();};
    window.addEventListener('pointerdown',down,true);window.addEventListener('pointerup',up,true);window.addEventListener('pointercancel',up,true);window.addEventListener('pointermove',move,true);
    window.addEventListener('blur',blur);document.addEventListener('visibilitychange',visibility);element?.addEventListener('transitionrun',transition);
    return()=>{
      if(resumeTimer!==undefined)window.clearTimeout(resumeTimer);
      window.removeEventListener('pointerdown',down,true);window.removeEventListener('pointerup',up,true);window.removeEventListener('pointercancel',up,true);window.removeEventListener('pointermove',move,true);
      window.removeEventListener('blur',blur);document.removeEventListener('visibilitychange',visibility);element?.removeEventListener('transitionrun',transition);
    };
  },[]);
  const minutes=Math.max(1,Math.floor((Date.now()-(realtime.lastReadAt??since.current??Date.now()))/60_000));
  return <div ref={slot} className="ds-connection-slot" data-open={displayedMode?'true':undefined} aria-hidden={!displayedMode}><div className="ds-connection-bar" data-connection={displayedMode??'hidden'} role={displayedMode?'status':undefined}>{displayedMode==='recovered'?<Check aria-hidden="true"/>:<WifiOff aria-hidden="true"/>}<span>{displayedMode==='recovered'?'已重新连接，内容已更新':displayedMode==='stale'?'显示的是 '+minutes+' 分钟前的内容':'连接已断开，正在重新连接…'}</span>{displayedMode==='stale'?<Button tone="ghost" size="sm" onPress={()=>{setStale(false);realtime.reconnect?.();}}><RefreshCw aria-hidden="true"/>刷新</Button>:null}</div></div>;
}
