import {useEffect,useRef,useState} from 'react';
import {claimManualDraft,releaseManualDraft,renewManualDraft} from './encrypted-drafts';
import type {DraftScope,ManualDraftLease} from './encrypted-drafts';

export type ManualEditorState='opening'|'owned'|'occupied'|'lost'|'unavailable';
const topic='workbench-manual-editor-v1';

export function useManualEditor(scope:DraftScope,enabled:boolean){
  const [state,setState]=useState<ManualEditorState>(enabled?'opening':'owned');
  const lease=useRef<ManualDraftLease|null>(null);
  const lose=(target:ManualDraftLease,status:ManualEditorState)=>{
    if(lease.current!==target)return;
    lease.current=null;
    setState(status);
    void releaseManualDraft(target).catch(()=>{});
  };
  const acquire=async(signal:AbortSignal)=>{
    if(!enabled)return;
    setState('opening');
    try{
      const current=await claimManualDraft(scope,signal);
      if(signal.aborted){if(current)void releaseManualDraft(current).catch(()=>{});return;}
      lease.current=current;
      setState(current?'owned':'occupied');
    }catch(error){if(!signal.aborted)setState('unavailable');throw error;}
  };

  useEffect(()=>{
    if(!enabled)return;
    let busy=false;
    const beat=async(focus=false)=>{
      const current=lease.current;
      if(!current||busy)return;
      busy=true;
      try{
        if(!await renewManualDraft(current))lose(current,'lost');
        else if(focus&&lease.current===current)window.focus();
      }catch{lose(current,'unavailable');}
      finally{busy=false;}
    };
    const resume=()=>{void beat();};
    const hide=()=>{if(lease.current)lose(lease.current,'lost');};
    const timer=window.setInterval(resume,8000);
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',resume);
    window.addEventListener('focus',resume);
    document.addEventListener('visibilitychange',resume);
    let channel:BroadcastChannel|undefined;
    try{
      channel=new BroadcastChannel(topic);
      channel.onmessage=event=>{
        if(event.data?.action==='focus'&&event.data.id===scope.id&&event.data.principal===scope.principal)void beat(true);
      };
    }catch{/* A missing focus channel never grants ownership. */}
    return()=>{
      channel?.close();clearInterval(timer);
      window.removeEventListener('pagehide',hide);
      window.removeEventListener('pageshow',resume);
      window.removeEventListener('focus',resume);
      document.removeEventListener('visibilitychange',resume);
    };
  },[enabled,scope.principal,scope.id]);
  const focus=()=>{
    try{
      const channel=new BroadcastChannel(topic);
      channel.postMessage({action:'focus',principal:scope.principal,id:scope.id});
      channel.close();
    }catch{/* Browsers may require a manual switch. */}
  };
  return {lease,state,readOnly:enabled&&state!=='owned',acquire,focus,lose};
}
