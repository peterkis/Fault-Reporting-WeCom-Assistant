import {useCallback,useEffect,useRef,useState} from 'react';
import {useSearchParams} from 'react-router';
import {ChevronDown,ClipboardList,Clock3,FilePlus2,UserCheck,X} from 'lucide-react';
import {Button} from '../../design/components/Button/Button';
import {AnchoredPopover} from '../../design/components/Popover/AnchoredPopover';
import {decodeManualReportDraft} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {decodeManualSelfHandlingDraft,MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {discardIdleManualDraft,listManualDrafts,listManualOperations,openDraft,subscribeDrafts,type DraftHandle,type DraftScope,type OperationRecord} from '../drafts/encrypted-drafts';
import {hasReceiptHint,registerManualCheck,subscribeReceiptHints} from './manual-receipt-checks';
import type {ManualEditorState} from '../drafts/use-manual-editor';
import {readDraftPreviews,type DraftPreview} from './manual-draft-preview';
import './manual-draft-menu.css';
import {GenderIcon} from '../../design/components/GenderIcon/GenderIcon';

interface Props {
  principal:string;
  selfEnabled:boolean;
  self:boolean;
  id:string;
  blocked:boolean;
  hasBody:boolean;
  check:()=>Promise<void>;
  draft:{
    status:string;
    operationId:string|null;
    readOnly:boolean;
    editor:{state:ManualEditorState};
    flushForSwitch:()=>Promise<DraftHandle|null>;
    discardCurrent:()=>Promise<void>;
  };
}
type Menu='drafts'|'pending';

async function verifyStored(operation:OperationRecord,hasBody:boolean){
  const {principal,id,kind,purpose}=operation;
  const {handle,text}=await openDraft({principal,id,kind,purpose},{restore:hasBody,preserveOnCorrupt:true});
  if(handle.operation?.commandId!==operation.commandId)return false;
  if(!hasBody)return !handle.record;
  if(!text)return false;
  const copy=purpose===MANUAL_SELF_HANDLING_PURPOSE?decodeManualSelfHandlingDraft(text):decodeManualReportDraft(text);
  return copy.pending?.client_command_id===operation.commandId;
}

function relativeTime(at:number){
  const minutes=Math.floor((Date.now()-at)/60_000);
  return minutes<1?'刚刚':minutes<60?minutes+' 分钟前':Math.floor(minutes/60)+' 小时前';
}

export function ManualReportOperations(props:Props){
  const {principal,selfEnabled,self,id,blocked,draft,hasBody}=props;
  const current=draft.operationId;
  const [,navigate]=useSearchParams();
  const [pending,setPending]=useState<OperationRecord[]>([]),[count,setCount]=useState<number|null>(null);
  const [menu,setMenu]=useState<Menu|null>(null),[rows,setRows]=useState<DraftPreview[]|null>(null);
  const [confirm,setConfirm]=useState<string|null>(null),[error,setError]=useState(''),[full,setFull]=useState(false);
  const [working,setWorking]=useState(false),[version,setVersion]=useState(0);
  const latest=useRef(props),alive=useRef(true),task=useRef<AbortController|null>(null);
  const toggle=useRef<HTMLButtonElement>(null),pendingToggle=useRef<HTMLButtonElement>(null);
  const anchor=menu==='pending'?pendingToggle:toggle;
  const panel=useRef<HTMLDivElement>(null);
  latest.current=props;
  const refresh=useCallback(()=>{setRows(null);setConfirm(null);setVersion(value=>value+1);},[]);
  const close=useCallback(()=>{
    setMenu(null);setRows(null);setConfirm(null);setFull(false);setError('');
  },[]);
  const open=(target:Menu)=>{
    if(menu===target){close();return;}
    setMenu(target);setRows(null);setConfirm(null);setError('');setFull(false);
  };
  const isCurrent=(scope:DraftScope)=>scope.id===id&&self===(scope.purpose===MANUAL_SELF_HANDLING_PURPOSE);
  useEffect(()=>{
    alive.current=true;
    const cleanup=()=>{alive.current=false;task.current?.abort();};
    let unsubscribe:(()=>void)|undefined;
    try{unsubscribe=subscribeDrafts(event=>{
      if(event.principal!==principal)return;
      if(event.reason==='revoked'||event.reason.startsWith('logout')){task.current?.abort();close();}
      refresh();
    });}catch{setError('本机草稿暂时无法读取');}
    const hints=subscribeReceiptHints(refresh);
    const focus=()=>refresh();
    window.addEventListener('focus',focus);
    return ()=>{cleanup();window.removeEventListener('focus',focus);unsubscribe?.();hints();};
  },[principal,refresh,close]);
  useEffect(()=>{
    if(current)return registerManualCheck(principal,current,()=>latest.current.check());
  },[principal,current]);
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    let expiry:number|undefined;
    void (async()=>{
      const [drafts,operations]=await Promise.all([listManualDrafts(principal),listManualOperations(principal)]);
      if(signal.aborted)return;
      const visible=(scope:DraftScope)=>scope.principal===principal&&(scope.purpose==='manual-report'||selfEnabled&&scope.purpose===MANUAL_SELF_HANDLING_PURPOSE);
      setCount(drafts.filter(visible).length);
      const list=operations.filter(visible);
      setPending(list);
      if(menu==='pending'&&!list.length)close();
      if(menu!=='drafts')return;
      const previews=await readDraftPreviews(principal,id,self,signal);
      if(signal.aborted)return;
      setRows(previews);
      const delay=Math.min(60_000,...previews.map(row=>row.expiresAt-Date.now()));
      expiry=window.setTimeout(refresh,Math.max(1,delay));
    })().catch(()=>{
      if(signal.aborted)return;
      setCount(null);setPending([]);setRows([]);setError('暂时无法读取草稿，请保留当前页面再试。');
    });
    return ()=>{controller.abort();window.clearTimeout(expiry);};
  },[principal,selfEnabled,current,id,self,draft.status,version,menu,close,refresh]);
  useEffect(()=>{
    if(!menu)return;
    const outside=(event:Event)=>{
      const target=event.target;
      if(target instanceof Node&&!panel.current?.contains(target)&&!anchor.current?.contains(target))close();
    };
    const frame=requestAnimationFrame(()=>panel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true}));
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside,true);
    return ()=>{cancelAnimationFrame(frame);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true);};
  },[menu,anchor,close]);

  const active=pending.find(row=>row.commandId===current);
  const unavailable=draft.readOnly&&draft.editor.state!=='occupied';
  const disabled=working||blocked||unavailable||draft.status==='loading'||Boolean(current&&!active);
  const start=async(action:(signal:AbortSignal)=>Promise<void>)=>{
    if(task.current||blocked||unavailable)return;
    const controller=new AbortController();
    task.current=controller;setWorking(true);setError('');
    try{await action(controller.signal);}
    catch{if(alive.current&&!controller.signal.aborted)setError('操作未完成，请保留当前输入并重试。');}
    finally{task.current=null;if(alive.current)setWorking(false);}
  };
  const move=async(target?:DraftPreview|OperationRecord)=>{
    if(disabled)return;
    await start(async signal=>{
      // A sixth caller may already have unsaved input after another window
      // claimed the last slot. Let them manage the other drafts in place.
      if(!target&&(await listManualDrafts(principal)).length>=5){
        signal.throwIfAborted();
        setMenu('drafts');setFull(true);refresh();return;
      }
      if(active){
        if(!await verifyStored(active,hasBody))throw new Error();
      }else if(!draft.readOnly)await draft.flushForSwitch();
      signal.throwIfAborted();
      const scope=target&&('commandId' in target?target:target.scope);
      if(target&&'commandId' in target){
        if(!(await listManualOperations(principal)).some(row=>row.scope===target.scope&&row.commandId===target.commandId))throw new Error();
      }else if(target){
        const {handle}=await openDraft(target.scope,{restore:false});
        if(handle.operation||handle.record?.revision!==target.revision)throw new Error();
      }else if((await listManualDrafts(principal)).length>=5){
        signal.throwIfAborted();
        setMenu('drafts');setFull(true);refresh();return;
      }
      signal.throwIfAborted();
      if(!alive.current||latest.current.blocked||latest.current.draft.operationId!==current||
        latest.current.draft.readOnly!==draft.readOnly)return;
      // Changes while resolving the destination must also be saved.
      if(!active&&!draft.readOnly)await draft.flushForSwitch();
      if(signal.aborted||!alive.current||latest.current.blocked||latest.current.draft.operationId!==current)return;
      close();
      navigate({draft:scope?.id??crypto.randomUUID(),...(scope?.purpose===MANUAL_SELF_HANDLING_PURPOSE?{handling:'self'}:{})},{replace:true});
    });
  };
  const discard=(row:DraftPreview)=>start(async signal=>{
    const own=isCurrent(row.scope);
    if(own&&draft.readOnly||row.occupied||current)throw new Error();
    const fresh=await readDraftPreviews(principal,id,self,signal);
    if(!fresh.some(item=>item.scope.id===row.scope.id&&item.scope.purpose===row.scope.purpose&&item.revision===row.revision&&!item.occupied))throw new Error();
    const {handle}=await openDraft(row.scope,{restore:false});
    signal.throwIfAborted();
    if(handle.operation||handle.record?.revision!==row.revision||latest.current.blocked||
      latest.current.draft.operationId||own&&latest.current.draft.readOnly)throw new Error();
    if(own)await draft.discardCurrent();
    else await discardIdleManualDraft(handle);
    if(!alive.current)return;
    setFull(false);refresh();toggle.current?.focus();
  });
  const cancel=()=>{
    const row=panel.current?.querySelector('.manual-draft-confirm')?.parentElement;
    setConfirm(null);
    requestAnimationFrame(()=>row?.querySelector<HTMLButtonElement>('[data-action=discard-manual-report-draft]')?.focus());
  };

  return <>
    <Button data-action="show-manual-drafts" ref={toggle} type="button" size="sm" tone="ghost" aria-expanded={menu==='drafts'} aria-haspopup="dialog" onPress={()=>open('drafts')}>
      草稿 {count??'—'}<ChevronDown aria-hidden="true"/>
    </Button>
    {pending.length>0?<Button data-action="show-pending" ref={pendingToggle} type="button" size="sm" tone="ghost" aria-expanded={menu==='pending'} aria-haspopup="dialog" onPress={()=>open('pending')}>
      <Clock3 aria-hidden="true"/>待核对 {pending.length}
    </Button>:null}
    <Button type="button" size="sm" data-action={current?'new-after-pending':'new-manual-draft'} tone="secondary" isDisabled={disabled} onPress={()=>{void move();}}>
      <FilePlus2 aria-hidden="true"/>{current?'登记另一单':'另开一条'}
    </Button>
    {!menu&&error?<span role="alert">{error}</span>:null}
    <AnchoredPopover open={menu!==null} anchorRef={anchor} popoverRef={panel} portal align="end" role="dialog" ariaLabel={menu==='pending'?'待核对操作':'管理报修草稿'}
      className="manual-draft-menu" onAnchorHidden={close} onKeyDown={event=>{
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(confirm)cancel();else{close();anchor.current?.focus();}}
      }}>
      {menu?<><div className="manual-draft-heading"><strong>{menu==='pending'?'待核对操作':'报修草稿'}</strong>
        <Button tone="ghost" size="sm" type="button" aria-label="关闭" onPress={()=>{close();anchor.current?.focus();}}><X aria-hidden="true"/></Button></div>
      {error?<div role="alert">{error}</div>:null}
      {menu==='pending'?pending.map((row,index)=><Button key={row.commandId} type="button" data-action="open-pending" className="manual-operation" tone="ghost" isDisabled={row===active?draft.readOnly||working:disabled} onPress={()=>{
        if(row===active){close();void props.check();}else void move(row);
      }}>
        <span>{index+1} · {row.purpose===MANUAL_SELF_HANDLING_PURPOSE?'本人处理':'普通报修'} · {relativeTime(row.createdAt)}</span>
        <span>{row===active?(draft.readOnly?'当前只读':'核对当前操作'):hasReceiptHint(row)?'可查看结果':'等待核对'}</span>
      </Button>):<>
        {full?<div role="status">已满五份，请先继续办理或丢弃一份草稿。</div>:null}
        {rows===null?<div role="status">正在读取草稿…</div>:rows.length===0&&!error?<div>暂无草稿</div>:null}
        {rows?.map(row=>{
          const own=isCurrent(row.scope),locked=row.occupied||own&&draft.readOnly;
          const Icon=row.scope.purpose===MANUAL_SELF_HANDLING_PURPOSE?UserCheck:ClipboardList;
          return <div className="manual-draft-row" data-current={own} key={row.revision}>
            <Button type="button" tone="ghost" data-action="open-manual-draft" isDisabled={disabled} onPress={()=>{if(own){close();anchor.current?.focus();}else void move(row);}}>
              <span className="manual-draft-line"><Icon aria-hidden="true"/><strong title={row.name}>{row.name}</strong><GenderIcon gender={row.sex}/><span title={row.department}>{row.department}</span>
                {own?<em>当前</em>:null}{locked?<em>只读</em>:null}</span>
              <span className="manual-draft-line"><span title={row.summary}>{row.summary}</span><time>{relativeTime(row.modified)}</time></span>
            </Button>
            {!locked&&!current&&confirm!==row.revision?<Button type="button" tone="ghost" size="sm" isDisabled={working||blocked||unavailable} data-action="discard-manual-report-draft" onPress={()=>setConfirm(row.revision)}>丢弃</Button>:null}
            {confirm===row.revision?<div className="manual-draft-confirm">
              <span>丢弃这份草稿？</span><Button type="button" size="sm" tone="ghost" autoFocus onPress={cancel}>取消</Button>
              <Button type="button" size="sm" tone="danger" data-action="confirm-discard" isDisabled={working||blocked||locked||unavailable} onPress={()=>{void discard(row);}}>确认丢弃</Button>
            </div>:null}
          </div>;
        })}
      </>}</>:null}
    </AnchoredPopover>
  </>;
}
