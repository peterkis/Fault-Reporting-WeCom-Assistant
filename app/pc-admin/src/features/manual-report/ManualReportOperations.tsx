import {useEffect,useRef,useState} from 'react';
import {useSearchParams} from 'react-router';
import {Button} from '../../design/components/Button/Button';
import {decodeManualReportDraft} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {decodeManualSelfHandlingDraft,MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {listManualOperations,openDraft,subscribeDrafts,type OperationRecord} from '../drafts/encrypted-drafts';
import {hasReceiptHint,registerManualCheck,subscribeReceiptHints} from './manual-receipt-checks';

interface Props {
  principal:string;
  selfEnabled:boolean;
  current:string|null;
  canSwitch:boolean;
  hasBody:boolean;
  check:()=>Promise<void>;
}

async function verifyStored(operation:OperationRecord,hasBody:boolean){
  const {principal,id,kind,purpose}=operation;
  const {handle,text}=await openDraft({principal,id,kind,purpose},{restore:hasBody});
  if(handle.operation?.commandId!==operation.commandId)return false;
  if(!hasBody)return !handle.record;
  if(!text)return false;
  const copy=purpose===MANUAL_SELF_HANDLING_PURPOSE?decodeManualSelfHandlingDraft(text):decodeManualReportDraft(text);
  return copy.pending?.client_command_id===operation.commandId;
}

export function ManualReportOperations({principal,selfEnabled,current,canSwitch,hasBody,check}:Props){
  const [,navigate]=useSearchParams();
  const [rows,setRows]=useState<OperationRecord[]>([]),[switching,setSwitching]=useState(false);
  const [failed,setFailed]=useState(false),[expanded,setExpanded]=useState(false);
  const latest=useRef({current,canSwitch,principal,hasBody,check});
  latest.current={current,canSwitch,principal,hasBody,check};
  const alive=useRef(false);
  useEffect(()=>{
    alive.current=true;
    let generation=0;
    const load=()=>{
      const token=++generation;
      void listManualOperations(principal).then(items=>{
        if(token!==generation)return;
        setRows(items.filter(item=>item.principal===principal&&(item.purpose==='manual-report'||selfEnabled&&item.purpose===MANUAL_SELF_HANDLING_PURPOSE)));
      }).catch(()=>{if(token===generation){setRows([]);setFailed(true);}});
    };
    load();
    let unsubscribe:(()=>void)|undefined;
    try{unsubscribe=subscribeDrafts(event=>{if(event.principal===principal)load();});}catch{setFailed(true);}
    const hints=subscribeReceiptHints(load);
    return ()=>{generation++;alive.current=false;unsubscribe?.();hints();};
  },[principal,selfEnabled,current]);
  useEffect(()=>{
    if(current)return registerManualCheck(principal,current,()=>latest.current.check());
  },[principal,current]);
  if(!rows.length&&!failed)return null;
  const active=rows.find(row=>row.commandId===current);
  const others=rows.filter(row=>row!==active);
  const disabled=switching||!canSwitch||Boolean(current&&!active);
  const switchTo=async(target?:OperationRecord)=>{
    if(disabled)return;
    setSwitching(true);
    try{
      if(active&&!await verifyStored(active,hasBody))throw new Error();
      if(target&&!(await listManualOperations(principal)).some(row=>row.scope===target.scope&&row.commandId===target.commandId))throw new Error();
      if(!alive.current||latest.current.principal!==principal||latest.current.current!==current||!latest.current.canSwitch)return;
      setFailed(false);
      navigate({draft:target?.id??crypto.randomUUID(),...(target?.purpose===MANUAL_SELF_HANDLING_PURPOSE?{handling:'self'}:{})},{replace:true});
    }catch{if(alive.current)setFailed(true);}
    finally{if(alive.current)setSwitching(false);}
  };
  return <div className="manual-report-controls" data-manual-operations>
    <span>待核对 {rows.length}</span>
    {active?<Button data-action="new-after-pending" type="button" size="sm" tone="secondary" isDisabled={disabled} onPress={()=>{void switchTo();}}>登记另一单</Button>:null}
    {others.length?<Button data-action="show-pending" type="button" size="sm" tone="ghost" aria-expanded={expanded} onPress={()=>setExpanded(!expanded)}>{expanded?'收起':'查看待核对'}</Button>:null}
    {failed?<span role="alert">未能确认本机记录，请保留当前页面再试。</span>:null}
    {expanded?others.map((row,index)=><Button key={row.commandId} data-action="open-pending" type="button" size="sm" tone="secondary" isDisabled={disabled} onPress={()=>{void switchTo(row);}}>
      {index+1} · {row.purpose===MANUAL_SELF_HANDLING_PURPOSE?'本人处理':'普通报修'} · {new Date(row.createdAt).toLocaleTimeString('zh-CN')}{hasReceiptHint(row)?' · 可查看结果':''}
    </Button>):null}
  </div>;
}
