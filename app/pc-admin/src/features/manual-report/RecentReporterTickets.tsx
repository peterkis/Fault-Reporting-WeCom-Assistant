import {useEffect,useEffectEvent,useId,useState} from 'react';
import type {RecentReporterTicket,SavedReporterChoice} from '../../../../../contracts/workbench_reporter_candidates_contracts';
import {ApiError,captureWorkbenchRead,decodeWorkbenchDateTime,decodeWorkbenchId,decodeWorkbenchObject,readWorkbench,statusLabels} from '../../api/client';
import {WorkbenchLink} from '../../app/WorkbenchLink';
import {Button} from '../../design/components/Button/Button';
import './recent-reporter-tickets.css';

function invalid():never{throw new ApiError(502,'INVALID_RESPONSE');}
function decode(raw:unknown,selection:string):RecentReporterTicket[]{
  const reply=decodeWorkbenchObject(raw);
  if(Object.keys(reply).length!==3||reply.schema_version!==1||reply.selection_ref!==selection||!Array.isArray(reply.items))invalid();
  const ids=new Set<string>();
  return reply.items.map((value:unknown)=>{
    const row=decodeWorkbenchObject(value);
    const id=decodeWorkbenchId(row.id),{number,title,status}=row;
    if(Object.keys(row).length!==5||ids.has(id)||typeof number!=='string'||!/^IT-\d{8}-\d{4,}$/u.test(number)
      ||typeof title!=='string'||!title.trim()||[...title].length>200
      ||!(status==='NEW'||status==='QUEUED'||status==='ACCEPTED'||status==='IN_PROGRESS'
        ||status==='WAITING_REQUESTER'||status==='WAITING_VENDOR'||status==='REOPENED'))invalid();
    ids.add(id);
    return {id,number,title,status,created_at:decodeWorkbenchDateTime(row.created_at)};
  });
}

interface Props {
  selected:SavedReporterChoice;
  csrf:string|null;
  disabled:boolean;
  onUnauthorized:(error:ApiError)=>void;
}
type Result={csrf:string|null;count:number;items:RecentReporterTicket[]}|{csrf:string|null;failed:true};

/** A fresh read on expansion protects a form left open while the ticket changes hands.
 * The collapsed state retains only its visible count. No query cache or draft holds the list. */
export function RecentReporterTickets({selected,csrf,onUnauthorized,disabled}:Props){
  const id=useId();
  const [result,setResult]=useState<Result|null>(null);
  const [mode,setMode]=useState<'count'|'open'|'closed'>('count');
  const expanded=mode==='open';
  const [attempt,setAttempt]=useState(0);
  const unauthorized=useEffectEvent(onUnauthorized);
  const {directory_version,department_ref,person_ref,relationship_ref,selection_ref}=selected;
  useEffect(()=>{
    if(mode==='closed')return;
    const controller=new AbortController(),{signal}=controller;
    const current=captureWorkbenchRead(signal);
    // Delay only new content. Changing person or leaving the form unmounts this
    // selection immediately, even during a press. A native click follows pointerup.
    const pointers=new Set<number>();
    let alreadyPressed=Boolean(document.querySelector('form[data-manual-report-form]:active'));
    let pending:Result|undefined,timer:number|undefined;
    const flush=()=>{
      if(signal.aborted||!pending||alreadyPressed||pointers.size||timer!==undefined)return;
      try{current();}catch{controller.abort();return;}
      setResult(pending);pending=undefined;controller.abort();
    };
    const release=(event?:PointerEvent)=>{
      alreadyPressed=false;
      if(event)pointers.delete(event.pointerId);else pointers.clear();
      window.clearTimeout(timer);
      timer=window.setTimeout(()=>{timer=undefined;flush();},0);
    };
    window.addEventListener('pointerdown',event=>{if(event.button===0)pointers.add(event.pointerId);},{signal,capture:true});
    window.addEventListener('pointerup',release,{signal,capture:true});
    window.addEventListener('pointercancel',release,{signal,capture:true});
    if(alreadyPressed)window.addEventListener('keyup',()=>{if(!document.querySelector('form[data-manual-report-form]:active'))release();},{signal});
    window.addEventListener('blur',()=>release(),{signal});
    const body:SavedReporterChoice={directory_version,department_ref,person_ref,relationship_ref,selection_ref};
    void readWorkbench('/api/workbench/reporter-directory/recent-tickets',signal,raw=>decode(raw,selection_ref),{
      method:'POST',headers:{'content-type':'application/json',...(csrf?{'x-csrf-token':csrf}:{})},body:JSON.stringify(body),
    }).then(items=>{
      pending={csrf,count:items.length,items:mode==='open'?items:[]};flush();
    },error=>{
      if(signal.aborted)return;
      if(error instanceof ApiError&&error.status===401){unauthorized(error);return;}
      pending={csrf,failed:true};flush();
    });
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[csrf,directory_version,department_ref,person_ref,relationship_ref,selection_ref,mode,attempt]);

  if(!result||result.csrf!==csrf)return null;
  if('failed' in result)return <div className="manual-recent" role="status" data-recent-failure>
    近期工单暂时无法查看，可继续登记。
    <Button type="button" size="sm" tone="ghost" isDisabled={disabled} onPress={()=>{setMode('count');setAttempt(value=>value+1);}}>重试</Button>
  </div>;
  if(!result.count)return null;
  return <div className="manual-recent" data-recent-reporter-tickets>
    <Button type="button" size="sm" tone="ghost" aria-expanded={expanded} aria-controls={id} isDisabled={disabled}
      onPress={()=>{setResult({...result,items:[]});setMode(expanded?'closed':'open');}}>
      近 24 小时有 {result.count} 张未结工单　{expanded?'收起':'展开'}
    </Button>
    <div id={id} hidden={!expanded}>
      {expanded&&result.items.length?<ul>{result.items.map(item=><li key={item.id}>
        <span>{item.title}</span>
        <small><span>{item.number}</span> · {statusLabels[item.status]} · <time dateTime={item.created_at.replace(' ','T')+'+08:00'}>{item.created_at.slice(5,16)}</time>（北京时间）</small>
        <WorkbenchLink to={'/items/ticket/'+item.id} aria-label={'查看原单 '+item.number}
          aria-disabled={disabled} onClick={event=>{if(disabled)event.preventDefault();}}>查看原单</WorkbenchLink>
      </li>)}</ul>:expanded?<span role="status">正在核对近期工单…</span>:null}
    </div>
  </div>;
}
