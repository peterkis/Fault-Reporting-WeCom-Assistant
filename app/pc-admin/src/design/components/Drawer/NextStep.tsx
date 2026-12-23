import {createContext,useCallback,useContext,useId,useLayoutEffect,useMemo,useState} from 'react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button} from '../Button/Button';
import {Kbd,ShortcutTooltip} from '../Kbd/Kbd';
import {ariaKeyshortcuts,shortcutKeys} from '../../../features/efficiency/shortcuts';
import {DrawerMoreActions} from './Drawer';
import {CircleX,Clock3} from 'lucide-react';
import type {WorkbenchCard} from '../../../api/client';
import {StageGlyph} from '../StageGlyph/StageGlyph';

type Entry={id:string;action:string};
export type StepReadState='pending'|'unknown'|'ready';
type Scope={reopenTarget:HTMLElement|null;takeoverTarget:HTMLElement|null;entries:Entry[];register:(entry:Entry)=>()=>void;reportRead:(id:string,state:StepReadState)=>()=>void;targets:(HTMLDivElement|null)[];primary:string|undefined;label:(action:string,fallback:string)=>string};
const Context=createContext<Scope|null>(null);
const orders:Record<string,string[]>={
  NEW:['take','assign'],QUEUED:['take','assign'],REOPENED:['take','assign'],ACCEPTED:['take','assign','return'],
  IN_PROGRESS:['complete','request-information','assign','wait-vendor'],
  WAITING_REQUESTER:['resume','follow-up'],WAITING_VENDOR:['resume','follow-up'],
  RESOLVED:['reopen'],COMPLETED:['reopen'],PENDING:['review'],
};

/** Only arranges entries already admitted by their original command owners. */
export function NextStep({status,stage,summary,readState,dismissed=false,children,reopenTarget=null,takeoverTarget=null,unavailableAction}:{status:string;stage:WorkbenchCard['column'];summary:ReactNode;readState:StepReadState;dismissed?:boolean;children:ReactNode;reopenTarget?:HTMLElement|null;takeoverTarget?:HTMLElement|null;unavailableAction?:ReactNode}){
  const waiting=status==='WAITING_VENDOR'||status==='WAITING_REQUESTER';
  const [entries,setEntries]=useState<Entry[]>([]),[main,setMain]=useState<HTMLDivElement|null>(null),[secondary,setSecondary]=useState<HTMLDivElement|null>(null),[more,setMore]=useState<HTMLDivElement|null>(null);
  const [reads,setReads]=useState<Record<string,StepReadState>>({});
  const register=useCallback((entry:Entry)=>{setEntries(previous=>[...previous.filter(row=>row.id!==entry.id),entry]);return()=>setEntries(previous=>previous.filter(row=>row.id!==entry.id));},[]);
  const reportRead=useCallback((id:string,state:StepReadState)=>{setReads(previous=>({...previous,[id]:state}));return()=>setReads(previous=>{const next={...previous};delete next[id];return next;});},[]);
  const states=[readState,...Object.values(reads)],currentRead:StepReadState=states.includes('unknown')?'unknown':states.includes('pending')?'pending':'ready';
  const order=orders[status]??[],rank=(entry:Entry)=>{const index=order.indexOf(entry.action);return index<0?order.length:index;};
  const sorted=[...entries].sort((a,b)=>rank(a)-rank(b)),primary=sorted[0]?.id;
  const label=useCallback((action:string,fallback:string)=>action==='take'?(status==='ACCEPTED'?'开始处理':'领取并开始'):action==='reopen'?'重开':fallback,[status]);
  const scope=useMemo(()=>({reopenTarget,takeoverTarget,entries:sorted,register,reportRead,targets:[main,secondary,more],primary,label}),[entries,register,reportRead,main,secondary,more,primary,label,status,reopenTarget,takeoverTarget]);
  return <Context.Provider value={scope}>
    <section className="ds-next-step" data-stage={stage} data-status={status} data-read-state={currentRead} data-dismissed={dismissed?'true':undefined} aria-label="下一步">
      {dismissed?<span className="ds-next-step-icon is-dismissed" aria-hidden="true"><CircleX/></span>:waiting?<span className="ds-next-step-wait-icon" aria-hidden="true"><Clock3/></span>:<span className="ds-next-step-icon" data-stage={stage} aria-hidden="true"><StageGlyph stage={stage}/></span>}
      <div className="ds-next-step-copy"><h3 className={waiting?'sr-only':undefined}>下一步</h3><p>{summary}</p>{!entries.length&&!dismissed&&currentRead!=='pending'?<small>{currentRead==='unknown'?'可用操作暂未确认，请刷新或选择复核项':'你当前为只读'}</small>:null}</div>
      <div className="ds-next-step-actions ds-drawer-command-buttons">{!entries.length&&!dismissed&&currentRead==='pending'?<small role="status">正在核对可用操作…</small>:null}{unavailableAction}<div ref={setMain}/><div className="ds-next-step-secondary" ref={setSecondary}/><DrawerMoreActions label="更多处理操作"><div ref={setMore}/></DrawerMoreActions></div>
    </section>
    <div className="ds-step-controllers">{children}</div>
  </Context.Provider>;
}

/** Moves the original button, never its command state, draft, or recovery owner. */
export function StepEntry({action,label,children,fallbackTone='secondary'}:{action:string;label:string;fallbackTone?:'primary'|'secondary';children:(tone:'primary'|'secondary',label:string)=>ReactNode}){
  const scope=useContext(Context),id=useId(),register=scope?.register;
  useLayoutEffect(()=>register?.({id,action}),[register,id,action]);
  if(!scope)return children(fallbackTone,label);
  const index=scope.entries.findIndex(entry=>entry.id===id),target=action==='reopen'&&scope.reopenTarget?scope.reopenTarget:action==='takeover'&&scope.takeoverTarget?scope.takeoverTarget:scope.targets[index===0?0:index<=2?1:2];
  return target?createPortal(children(scope.primary===id?'primary':'secondary',scope.label(action,label)),target):null;
}

/** Discloses an existing inline form without unmounting its protected state. */
export function StepWorkflow({action,label,available,attention=false,readState='ready',open:controlledOpen,onOpenChange,children}:{action:string;label:string;available:boolean;attention?:boolean;readState?:StepReadState;open?:boolean;onOpenChange?:(open:boolean)=>void;children:ReactNode}){
  const scope=useContext(Context),[uncontrolledOpen,setUncontrolledOpen]=useState(false),id=useId();
  const open=controlledOpen??uncontrolledOpen;
  const setOpen=(next:boolean)=>{if(controlledOpen===undefined)setUncontrolledOpen(next);onOpenChange?.(next);};
  const reportRead=scope?.reportRead,visible=open||attention||readState==='unknown';
  useLayoutEffect(()=>reportRead?.(id,readState),[reportRead,id,readState]);
  if(!scope)return children;
  return <>
    {available?<StepEntry action={action} label={label}>{(tone,text)=>{const button=<Button tone={tone} data-step-action={action} data-step-open={open?'true':'false'} aria-expanded={visible} aria-controls={id} aria-keyshortcuts={action==='complete'?ariaKeyshortcuts('complete'):undefined} onPress={()=>setOpen(!open)}>{text}{action==='complete'?<Kbd keys={shortcutKeys('complete')} className="ds-menu-item-kbd"/>:null}</Button>;return action==='complete'?<ShortcutTooltip label={text} keys={shortcutKeys('complete')} placement="top">{button}</ShortcutTooltip>:button;}}</StepEntry>:null}
    <div id={id} className="ds-step-workflow" data-step-read-state={readState} hidden={!visible}>{children}</div>
  </>;
}

export function useNextStep(){return useContext(Context)!==null;}
/** Card 34B: a purpose shown in its own dialog still reports whether its available actions are known. */
export function useStepRead(readState:StepReadState){
  const scope=useContext(Context),id=useId(),reportRead=scope?.reportRead;
  useLayoutEffect(()=>reportRead?.(id,readState),[reportRead,id,readState]);
}
