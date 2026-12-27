import {Button as HButton,CardActionButton} from '../../design/components/Button/Button';
import {ToastFeedback,useFeedbackState} from '../../app/ToastFeedback';
import {createContext,useCallback,useContext,useEffect,useId,useMemo,useRef,useState} from 'react';
import type {ReactNode,RefObject} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {createPortal} from 'react-dom';
import {TicketSelfHandling} from '../ticket-handling/TicketSelfHandling';
import {CircleHelp,CircleX,ClipboardCheck,Copy,Ellipsis,Play,RotateCcw,Star,UserRound,X} from 'lucide-react';
import {Kbd,ShortcutTooltip} from '../../design/components/Kbd/Kbd';
import {AnchoredPopover} from '../../design/components/Popover/AnchoredPopover';
import {usePopoverPresence} from '../../design/components/Popover/usePopoverPresence';
import {ariaKeyshortcuts,isWorkerAccount,shortcutKeys} from '../efficiency/shortcuts';
import {copyItemNumber,evaluateTicketCommandQueryAdmission,getBoardKeyboardBridge,readTicketCommandAdmission,useBoardFollowHostState,useDemandFollowHost,useIsKeyboardCurrent,useKeyboardBridgeRevision} from '../efficiency/keyboard-store';
import {useCommandRecoveryRevision} from '../optimistic/command-recovery';
import {DragDropProvider,useDroppable} from '@dnd-kit/react';
import {AutoScroller,Cursor,Draggable,Feedback,KeyboardSensor,PointerSensor,PointerActivationConstraints,PreventSelection} from '@dnd-kit/dom';
import type {DragDropManager} from '@dnd-kit/dom';
import {api,ApiError,captureWorkbenchRead,errorMessage} from '../../api/client';
import type {Principal,WorkbenchCard,BoardColumn} from '../../api/client';
import {reviewApi} from '../manual-review/client';
import {clearItemAuthorization,clearSessionAuthorization} from '../../app/authorization';
import type {WorkbenchBoardActionIntent} from '../../../../../contracts/workbench_board_action_intent_contracts';
import {boardColumnNames,boardColumns,planBoardAction,readBoardIntent} from './intent';
import {isItemActionPending,useItemOptimisticState} from '../optimistic/store';
import './board-actions.css';

interface CardDragMeta {
  id:string;
  element:HTMLElement;
  handle:HTMLElement;
  data:{kind:WorkbenchCard['kind'];id:string;source_column:BoardColumn;target_column:BoardColumn};
  disabled:boolean;
  setDragging:(value:boolean)=>void;
}
const cardDragRegistry=new WeakMap<HTMLElement,CardDragMeta>();
const touchNoop=()=>{};
function resolveCardMeta(handle:HTMLElement):CardDragMeta|undefined{
  const cardEl=handle.closest<HTMLElement>('.board-action-card');
  const meta=cardEl?cardDragRegistry.get(cardEl):undefined;
  return meta&&!meta.disabled&&meta.handle===handle?meta:undefined;
}
/** Single delegated pointer listener instantiates a Draggable lazily on pointerdown, avoiding per-card signal/AbortController churn on board refresh. */
class DelegatedPointerSensor extends PointerSensor {
  private activeCleanup:(()=>void)|null=null;
  private releaseActive(){
    const release=this.activeCleanup;
    this.activeCleanup=null;
    release?.();
  }
  private readonly onPointerDown=(event:PointerEvent)=>{
    if(this.disabled||!event.isPrimary||event.button!==0||!this.manager.dragOperation.status.idle)return;
    const handle=event.target instanceof Element?event.target.closest<HTMLElement>('[data-action="board-drag-handle"]'):null;
    if(!handle)return;
    const meta=resolveCardMeta(handle);
    if(!meta)return;
    this.releaseActive();
    const source=new Draggable({id:meta.id,element:meta.element,handle:meta.handle,disabled:false,data:meta.data,register:false},this.manager);
    this.activeCleanup=source.register()??null;
    this.handlePointerDown(event,source,this.options);
  };
  constructor(manager:DragDropManager){
    super(manager,{activationConstraints:event=>event.pointerType==='touch'?[new PointerActivationConstraints.Delay({value:250,tolerance:5})]:[new PointerActivationConstraints.Distance({value:5})]});
    if(typeof document!=='undefined')document.addEventListener('pointerdown',this.onPointerDown);
    if(typeof window!=='undefined')window.addEventListener('touchmove',touchNoop,{capture:false,passive:false});
  }
  override bind(){return touchNoop;}
  override cleanup(){
    super.cleanup();
    if(this.manager.dragOperation.status.idle)this.releaseActive();
  }
  override destroy(){
    if(typeof document!=='undefined')document.removeEventListener('pointerdown',this.onPointerDown);
    if(typeof window!=='undefined')window.removeEventListener('touchmove',touchNoop);
    this.releaseActive();
    super.destroy();
  }
}
/** Single delegated Space listener instantiates a Draggable lazily on Space activation. */
class DelegatedKeyboardSensor extends KeyboardSensor {
  private activeCleanup:(()=>void)|null=null;
  private releaseActive(){
    const release=this.activeCleanup;
    this.activeCleanup=null;
    release?.();
  }
  private readonly onKeyDown=(event:KeyboardEvent)=>{
    if(event.code!=='Space'||this.disabled||event.defaultPrevented||!this.manager.dragOperation.status.idle)return;
    const handle=event.target instanceof HTMLElement&&event.target.dataset.action==='board-drag-handle'?event.target:null;
    if(!handle)return;
    const meta=resolveCardMeta(handle);
    if(!meta)return;
    this.releaseActive();
    const source=new Draggable({id:meta.id,element:meta.element,handle:meta.handle,disabled:false,data:meta.data,register:false},this.manager);
    this.activeCleanup=source.register()??null;
    this.handleSourceKeyDown(event,source,this.options);
    if(this.manager.dragOperation.status.idle)this.releaseActive();
  };
  constructor(manager:DragDropManager){
    super(manager,{preventActivation:(event,source)=>event.code!=='Space'||event.target!==source.handle});
    if(typeof document!=='undefined')document.addEventListener('keydown',this.onKeyDown);
  }
  override bind(){return touchNoop;}
  override cleanup(){
    super.cleanup();
    if(this.manager.dragOperation.status.idle)this.releaseActive();
  }
  override destroy(){
    if(typeof document!=='undefined')document.removeEventListener('keydown',this.onKeyDown);
    this.releaseActive();
    super.destroy();
  }
}
const BOARD_SENSORS=[DelegatedPointerSensor,DelegatedKeyboardSensor];
const BOARD_PLUGINS=[AutoScroller,Cursor,Feedback.configure({feedback:'clone',dropAnimation:null}),PreventSelection];
const ENABLED_DRAG_PROPS={sensors:BOARD_SENSORS,plugins:BOARD_PLUGINS,modifiers:[]};
const DISABLED_DRAG_PROPS={sensors:[],plugins:[],modifiers:[]};
// Identical wording to @dnd-kit/dom's default Accessibility screenReaderInstructions.draggable.
const DRAG_INSTRUCTIONS_TEXT='To pick up a draggable item, press the space bar. While dragging, use the arrow keys to move the item in a given direction. Press space again to drop the item in its new position, or press escape to cancel.';

type Entry={intent:WorkbenchBoardActionIntent;selector:string};
type Claim={principalId:string;mode:'self'|'form';item:WorkbenchCard;target:HTMLElement|null};
type ClaimTriggerResult='triggered'|'pending'|'unavailable'|'error';
const BoardActionsContext=createContext<{principal:Principal|null;enabled:boolean;blocked:boolean;navigationBlocked:boolean;instructionsId:string;open:(intent:WorkbenchBoardActionIntent)=>void;prepareClaim:(item:WorkbenchCard,target:HTMLElement)=>void;releaseClaim:(target:HTMLElement)=>void;triggerBoardClaim:(item:WorkbenchCard)=>ClaimTriggerResult}>({principal:null,enabled:false,blocked:true,navigationBlocked:false,instructionsId:'',open:()=>{},prepareClaim:()=>{},releaseClaim:()=>{},triggerBoardClaim:()=>'unavailable'});
export function useBoardClaimBridge(){return useContext(BoardActionsContext).triggerBoardClaim;}
export function BoardActions({principal,blocked,selectionKey,onOpen,onClaimBlocked,children}:{principal:Principal;blocked:boolean;selectionKey:string;onOpen:(entry:Entry)=>void;onClaimBlocked:(blocked:boolean)=>void;children:ReactNode}){
  const client=useQueryClient(),enabled=principal.board_actions_enabled===true,instructionsId=useId(),request=useRef<AbortController|null>(null),generation=useRef(0),captured=useRef<{kind:WorkbenchCard['kind'];id:string;column:BoardColumn}|null>(null),focus=useRef<HTMLElement|null>(null);
  const [checking,setChecking]=useState(false),[message,setMessage,messageRevision]=useFeedbackState('');
  const [claim,setClaim]=useState<Claim|null>(null);
  const [pendingClaims,setPendingClaims]=useState<Record<string,Claim>>({});
  const [blockedByClaim,setBlockedByClaim]=useState<Record<string,boolean>>({});
  const recoveringClaimIdsRef=useRef<Set<string>>(new Set());
  const claimScope=principal.principal_id+':'+principal.authorization_revision;
  const [preparedScope,setPreparedScope]=useState(claimScope);
  // Entry capabilities may close or refresh. They never own an unresolved command.
  const activeClaim=claim?.principalId===principal.principal_id?claim:null;
  const claimBlocked=Object.values(blockedByClaim).some(Boolean);
  useEffect(()=>{onClaimBlocked(claimBlocked);return()=>onClaimBlocked(false);},[claimBlocked,onClaimBlocked]);
  const claimEntryEnabled=enabled&&preparedScope===claimScope&&(activeClaim?.mode!=='self'||principal.ticket_self_handling_enabled&&!principal.ticket_conversation_self_handling_enabled&&!principal.ticket_takeover_enabled);
  const changeClaimBlocked=useCallback((ticketId:string,value:boolean)=>{
    if(value)recoveringClaimIdsRef.current.add(ticketId);
    setBlockedByClaim(prev=>{
      if(Boolean(prev[ticketId])===value)return prev;
      if(!value){
        const next={...prev};
        delete next[ticketId];
        return next;
      }
      return {...prev,[ticketId]:true};
    });
  },[]);
  const changePendingClaim=useCallback((busy:boolean,item:WorkbenchCard,reason:'change'|'unmount'='change')=>{
    if(!busy){
      const wasRecovering=recoveringClaimIdsRef.current.has(item.id);
      recoveringClaimIdsRef.current.delete(item.id);
      if(reason==='change'&&wasRecovering){
        setClaim(current=>current?.principalId===principal.principal_id&&current.item.id===item.id?current:{principalId:principal.principal_id,mode:'self',item,target:null});
      }
    }
    setPendingClaims(prev=>{
      if(!busy){
        if(!prev[item.id])return prev;
        const next={...prev};
        delete next[item.id];
        return next;
      }
      if(prev[item.id]?.principalId===principal.principal_id&&prev[item.id]?.item===item)return prev;
      return {...prev,[item.id]:{principalId:principal.principal_id,mode:'self',item,target:null}};
    });
  },[principal.principal_id]);
  const releaseClaim=useCallback((target:HTMLElement)=>{setClaim(current=>current?.target===target?{...current,target:null}:current);},[]);
  const trackedClaimIds=[activeClaim?.item.id,...Object.keys(pendingClaims)].filter((v):v is string=>Boolean(v)).sort().join(',');
  useEffect(()=>{
    const owner=principal.principal_id;
    const ids=new Set(trackedClaimIds?trackedClaimIds.split(','):[]);
    if(!owner||ids.size===0)return;
    return client.getQueryCache().subscribe(event=>{
      if(event.type!=='updated')return;
      const key=event.query.queryKey,error=event.action.type==='error'?event.action.error:event.action.type==='setState'?event.action.state.error:undefined;
      // Accept fresh READ failures and the existing unified object-clear notice.
      // Resets, entry flags, revision refreshes and transient failures do not qualify.
      if(key[0]==='ticket-command-context'&&key[1]===owner&&typeof key[2]==='string'&&ids.has(key[2])&&error instanceof ApiError&&[401,403,404].includes(error.status)){
        const ticketId=key[2];
        recoveringClaimIdsRef.current.delete(ticketId);
        setClaim(current=>current?.principalId===owner&&current.item.id===ticketId?null:current);
        setPendingClaims(prev=>{if(!prev[ticketId])return prev;const next={...prev};delete next[ticketId];return next;});
        setBlockedByClaim(prev=>{if(!prev[ticketId])return prev;const next={...prev};delete next[ticketId];return next;});
      }
    });
  },[client,principal.principal_id,trackedClaimIds]);
  useEffect(()=>()=>{generation.current++;request.current?.abort();request.current=null;captured.current=null;recoveringClaimIdsRef.current.clear();setChecking(false);setMessage('');},[principal.principal_id,principal.authorization_revision,enabled,selectionKey]);
  const open=async(intent:WorkbenchBoardActionIntent)=>{
    if(!enabled||blocked||claimBlocked||request.current)return;
    const plan=planBoardAction(intent);
    if(plan.state==='NO_CHANGE'){setMessage('同一列按当前排序显示，不能手动调整顺序。');return;}
    if(plan.state==='UNAVAILABLE'){setMessage(unavailableMove(intent));return;}
    const controller=new AbortController(),token=++generation.current,currentRead=captureWorkbenchRead(controller.signal);request.current=controller;setChecking(true);setMessage('正在加载…');
    const current=()=>{if(controller.signal.aborted||generation.current!==token)return false;try{currentRead();return true;}catch{return false;}};
    let sessionRead=true;
    try{
      const fresh=await api.bootstrap(controller.signal);if(!current())return;
      sessionRead=false;
      client.setQueryData(['session'],fresh);
      if(fresh.principal_id!==principal.principal_id)throw new ApiError(401,'AUTHORIZATION_REJECTED');
      if(!fresh.board_actions_enabled){setMessage('看板移动已停用，表单、输入和待核对的操作均已保留。');return;}
      const detail=await api.detail(intent.kind,intent.id,null,controller.signal);if(!current())return;
      if(detail.item.column!==intent.source_column){setMessage('事项状态已变化，请刷新后重新选择。');return;}
      let selector='';
      const needsReview=plan.action==='REVIEW_RESOLVE_AND_START'||plan.action==='SELF_HANDLE'&&detail.review_refs?.some(ref=>ref.status==='PENDING');
      if(needsReview){
        if(!fresh.manual_review_enabled||!fresh.manual_review_resolve_and_start_enabled)throw new ApiError(409,'NO_CURRENT_ACTION');
        if(intent.kind==='review'){
          const review=await reviewApi.detail(intent.id,controller.signal);if(!current())return;
          if(!review.allowed_resolutions.includes('CONFIRM_TICKET_ELIGIBLE'))throw new ApiError(409,'NO_CURRENT_ACTION');
        }else if(!detail.review_refs?.some(ref=>ref.status==='PENDING'))throw new ApiError(409,'NO_CURRENT_ACTION');
        selector='[data-review-workspace]';
      }else{
        if(detail.item.kind!=='ticket')throw new ApiError(409,'NO_CURRENT_ACTION');
        const ticket=await api.ticketCommandContext(detail.item.id,controller.signal);if(!current())return;
        if(plan.action==='SELF_HANDLE'){
          if(fresh.ticket_conversation_self_handling_enabled&&ticket.allowed_actions.includes('take-and-start-with-conversations'))selector='.ticket-conversation-handling';
          else if(fresh.ticket_self_handling_enabled&&ticket.allowed_actions.includes('take-and-start'))selector='.ticket-self-handling';
          else if(fresh.ticket_takeover_enabled&&ticket.allowed_actions.includes('takeover-and-start'))selector='.ticket-takeover';
        }else if(plan.action==='STAFF_COMPLETE'){
          if(fresh.ticket_staff_completion_enabled&&ticket.allowed_actions.includes('complete'))selector='.ticket-completion';
          else if(fresh.ticket_takeover_completion_enabled){const targets=await api.takeoverCompletionTargets(detail.item.id,null,controller.signal);if(!current())return;if(targets.allowed_actions.includes('takeover-and-complete'))selector='.ticket-takeover-completion';}
        }else if(fresh.ticket_reopen_rounds_enabled&&ticket.allowed_actions.includes('reopen'))selector='.ticket-reopen';
        if(!selector)throw new ApiError(409,'NO_CURRENT_ACTION');
      }
      if(current()){setMessage('请在详情中确认并提交。');onOpen({intent,selector});}
    }catch(error){
      if(!current())return;
      if(error instanceof ApiError){
        if(error.status===401||sessionRead&&[403,404].includes(error.status))await clearSessionAuthorization(client,principal.principal_id,error.status===401?401:error.status===403?403:undefined,'revoked');
        else if(!sessionRead&&[403,404].includes(error.status))await clearItemAuthorization(client,principal.principal_id,intent.kind,intent.id,error);
      }
      if(current())setMessage(error instanceof ApiError&&error.status===409?'当前无法这样处理，请打开详情查看可用操作。':errorMessage(error));
    }
    finally{if(request.current===controller){request.current=null;setChecking(false);}}
  };
  const disabled=blocked||claimBlocked||checking||!enabled;
  const navigationBlocked=blocked||claimBlocked||checking;
  const openRef=useRef(open);openRef.current=open;
  const stableOpen=useCallback((intent:WorkbenchBoardActionIntent)=>{void openRef.current(intent);},[]);
  const prepareClaimRef=useRef((item:WorkbenchCard,target:HTMLElement)=>{
    if(disabled||item.kind!=='ticket'||item.column!=='pending'||item.assignee_name||isItemActionPending(principal.principal_id,'ticket',item.id,'movement')||!principal.ticket_self_handling_enabled&&!principal.ticket_conversation_self_handling_enabled&&!principal.ticket_takeover_enabled)return;
    const mode=principal.ticket_conversation_self_handling_enabled||principal.ticket_takeover_enabled?'form':'self';
    setPreparedScope(claimScope);setClaim(current=>current?.principalId===principal.principal_id&&current.item.id===item.id&&current.mode===mode&&current.target===target?current:{principalId:principal.principal_id,mode,item,target});
  });
  prepareClaimRef.current=(item:WorkbenchCard,target:HTMLElement)=>{
    if(disabled||item.kind!=='ticket'||item.column!=='pending'||item.assignee_name||isItemActionPending(principal.principal_id,'ticket',item.id,'movement')||!principal.ticket_self_handling_enabled&&!principal.ticket_conversation_self_handling_enabled&&!principal.ticket_takeover_enabled)return;
    const mode=principal.ticket_conversation_self_handling_enabled||principal.ticket_takeover_enabled?'form':'self';
    setPreparedScope(claimScope);setClaim(current=>current?.principalId===principal.principal_id&&current.item.id===item.id&&current.mode===mode&&current.target===target?current:{principalId:principal.principal_id,mode,item,target});
  };
  const stablePrepareClaim=useCallback((item:WorkbenchCard,target:HTMLElement)=>{prepareClaimRef.current(item,target);},[]);
  const triggerBoardClaimRef=useRef<(item:WorkbenchCard)=>ClaimTriggerResult>(()=>'unavailable');
  triggerBoardClaimRef.current=(item:WorkbenchCard)=>{
    if(disabled||item.kind!=='ticket'||item.column!=='pending'||item.assignee_name||isItemActionPending(principal.principal_id,'ticket',item.id,'movement'))return 'unavailable';
    if(!principal.ticket_self_handling_enabled&&!principal.ticket_conversation_self_handling_enabled&&!principal.ticket_takeover_enabled)return 'unavailable';
    const cardSelector=`[data-kind="ticket"][data-item-id="${CSS.escape(item.id)}"] .ds-board-claim-slot`;
    const slot=document.querySelector<HTMLElement>(cardSelector);
    if(!slot)return 'unavailable';
    const button=slot.querySelector<HTMLButtonElement>('button');
    if(button&&!button.disabled&&button.getAttribute('aria-disabled')!=='true'){
      button.click();
      return 'triggered';
    }
    const admission=readTicketCommandAdmission(client,principal,item.id,'claim');
    if(admission==='error')return 'error';
    if(admission==='denied')return 'unavailable';
    if(activeClaim?.item.id!==item.id||activeClaim.target!==slot){
      prepareClaimRef.current(item,slot);
    }
    return 'pending';
  };
  const triggerBoardClaim=useCallback((item:WorkbenchCard)=>triggerBoardClaimRef.current(item),[]);
  const claims=Object.values(pendingClaims).filter(entry=>entry.principalId===principal.principal_id&&entry.item.id!==activeClaim?.item.id);
  if(activeClaim)claims.push({...activeClaim,target:claimEntryEnabled?activeClaim.target:null});
  const contextValue=useMemo(()=>({principal,enabled,blocked:disabled,navigationBlocked,instructionsId,open:stableOpen,releaseClaim,prepareClaim:stablePrepareClaim,triggerBoardClaim}),[principal,enabled,disabled,navigationBlocked,instructionsId,stableOpen,releaseClaim,stablePrepareClaim,triggerBoardClaim]);
  const liveRegion=useRef<HTMLDivElement|null>(null);
  const announce=(text:string)=>{if(liveRegion.current&&liveRegion.current.textContent!==text)liveRegion.current.textContent=text;};
  // Keep original business controllers at the same React tree position. Only
  // drag capabilities may close; UNKNOWN commands and unsaved inputs may not.
  return <BoardActionsContext.Provider value={contextValue}>
    <DragDropProvider {...(enabled?ENABLED_DRAG_PROPS:DISABLED_DRAG_PROPS)}
      onDragStart={({operation})=>{
        const data:unknown=operation.source?.data;
        const value=readBoardIntent(data);captured.current=value?{kind:value.kind,id:value.id,column:value.source_column}:null;
        focus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
        const el=operation.source?.element;
        if(el instanceof HTMLElement){
          el.classList.add('is-dragging');
          const meta=cardDragRegistry.get(el);
          if(meta){meta.setDragging(true);meta.handle.setAttribute('aria-pressed','true');meta.handle.setAttribute('aria-grabbed','true');}
        }
        if(operation.source)announce(`Picked up draggable item ${String(operation.source.id)}.`);
      }}
      onDragOver={({operation})=>{
        const source=operation.source,target=operation.target;
        if(!source||source.id===target?.id)return;
        if(target)announce(`Draggable item ${String(source.id)} was moved over droppable target ${String(target.id)}.`);
        else announce(`Draggable item ${String(source.id)} is no longer over a droppable target.`);
      }}
      onDragEnd={event=>{
        const el=event.operation.source?.element;
        if(el instanceof HTMLElement){
          el.classList.remove('is-dragging');
          const meta=cardDragRegistry.get(el);
          if(meta){meta.setDragging(false);meta.handle.setAttribute('aria-pressed','false');meta.handle.setAttribute('aria-grabbed','false');}
        }
        const original=captured.current;captured.current=null;
        const source=event.operation.source,targetObj=event.operation.target;
        if(event.canceled){
          if(source)announce(`Dragging was cancelled. Draggable item ${String(source.id)} was dropped.`);
          setMessage('已取消拖动，未提交。');
          if(focus.current?.isConnected)focus.current.focus();
          return;
        }
        if(source){
          announce(targetObj?`Draggable item ${String(source.id)} was dropped over droppable target ${String(targetObj.id)}`:`Draggable item ${String(source.id)} was dropped.`);
        }
        const target=targetObj?.id;
        if(!original||!boardColumns.some(column=>column===target)){setMessage('请拖到看板中的目标列，本次没有移动。');return;}
        const intent=readBoardIntent({kind:original.kind,id:original.id,source_column:original.column,target_column:target});if(intent)void open(intent);
      }}>{children}</DragDropProvider>
    {enabled?<><div id={instructionsId} hidden>{DRAG_INSTRUCTIONS_TEXT}</div><div ref={liveRegion} className="sr-only" role="status" aria-live="polite" aria-atomic="true"/></>:null}
    {claims.map(entry=><div className="board-claim-controller" key={entry.principalId+':'+entry.item.id}>
      {entry.mode==='form'?<BoardClaimForm principal={principal} claim={entry} blocked={disabled} open={stableOpen}/>:
        <BoardSelfClaim principal={principal} claim={entry} checking={checking} changeBlocked={changeClaimBlocked} changePending={changePendingClaim}/>}
    </div>)}
    {enabled&&message?<ToastFeedback revision={messageRevision} source="board-actions" state={checking?'checking':undefined} className="board-action-status" role="status" aria-live="polite" data-board-action-status>{message}</ToastFeedback>:null}
  </BoardActionsContext.Provider>;
}
function BoardSelfClaim({principal,claim,checking,changeBlocked,changePending}:{principal:Principal;claim:Claim;checking:boolean;
  changeBlocked:(id:string,value:boolean)=>void;changePending:(busy:boolean,item:WorkbenchCard,reason?:'change'|'unmount')=>void}){
  const id=claim.item.id;
  const reportBlocked=useCallback((value:boolean)=>changeBlocked(id,value),[id,changeBlocked]);
  return <TicketSelfHandling ticketId={id} item={claim.item} principal={principal} boardMode otherBlocked={checking}
    onBlockedChange={reportBlocked} onPendingChange={changePending} cardActionTarget={claim.target}/>;
}

function BoardClaimForm({principal,claim,blocked,open}:{principal:Principal;claim:Claim;blocked:boolean;open:(intent:WorkbenchBoardActionIntent)=>void}){
  const context=useQuery({queryKey:['ticket-command-context',principal.principal_id,claim.item.id],queryFn:({signal})=>api.ticketCommandContext(claim.item.id,signal)});
  const allowed=context.data?.allowed_actions??[],available=context.isSuccess&&!context.isFetching&&!context.isError&&(principal.ticket_conversation_self_handling_enabled&&allowed.includes('take-and-start-with-conversations')||principal.ticket_self_handling_enabled&&allowed.includes('take-and-start')||principal.ticket_takeover_enabled&&allowed.includes('takeover-and-start'));
  return available&&claim.target?createPortal(<ShortcutTooltip label="领取" keys={shortcutKeys('claim')} placement="top-end"><HButton type="button" data-board-claim-action data-action="board-claim-options" aria-keyshortcuts={ariaKeyshortcuts('claim')} size="sm" tone="secondary" isDisabled={blocked||context.isPending} onClick={()=>open({kind:claim.item.kind,id:claim.item.id,source_column:claim.item.column,target_column:'active'})}>领取</HButton></ShortcutTooltip>,claim.target):null;
}
export function BoardActionCard({item,children}:{item:WorkbenchCard;children:ReactNode}){
  const context=useContext(BoardActionsContext);
  return context.enabled?<EnabledBoardActionCard item={item}>{children}</EnabledBoardActionCard>:context.navigationBlocked?<div className="board-action-passive" onClickCapture={event=>{if(event.target instanceof Element&&event.target.closest('.card-open')){event.preventDefault();event.stopPropagation();}}}>{children}</div>:<>{children}</>;
}
function EnabledBoardActionCard({item,children}:{item:WorkbenchCard;children:ReactNode}){
  const context=useContext(BoardActionsContext),[menu,setMenu]=useState(false),[menuFocusFirst,setMenuFocusFirst]=useState(false),[isDragging,setIsDragging]=useState(false),menuButton=useRef<HTMLButtonElement|null>(null),menuOpenIntentRef=useRef<'pointer'|'keyboard'>('pointer'),claimTarget=useRef<HTMLSpanElement|null>(null),cardNode=useRef<HTMLDivElement|null>(null);
  const releaseClaim=context.releaseClaim;
  useEffect(()=>{const target=claimTarget.current;return()=>{if(target)releaseClaim(target);};},[releaseClaim]);
  const instructionsId=context.instructionsId;
  const metaRef=useRef<{id:string;data:{kind:WorkbenchCard['kind'];id:string;source_column:BoardColumn;target_column:BoardColumn};disabled:boolean}>({id:'item:'+item.kind+':'+item.id,data:{kind:item.kind,id:item.id,source_column:item.column,target_column:item.column},disabled:context.blocked});
  metaRef.current={id:'item:'+item.kind+':'+item.id,data:{kind:item.kind,id:item.id,source_column:item.column,target_column:item.column},disabled:context.blocked};
  if(cardNode.current){
    const existing=cardDragRegistry.get(cardNode.current);
    if(existing){existing.id=metaRef.current.id;existing.data=metaRef.current.data;existing.disabled=metaRef.current.disabled;}
  }
  useEffect(()=>{
    const existing=cardNode.current?cardDragRegistry.get(cardNode.current):undefined;
    const disabledText=String(context.blocked);
    if(existing&&existing.handle.getAttribute('aria-disabled')!==disabledText){
      existing.handle.setAttribute('aria-disabled',disabledText);
    }
  },[context.blocked]);
  const bindCardRef=useCallback((node:HTMLDivElement|null)=>{
    const previous=cardNode.current;
    if(previous&&previous!==node)cardDragRegistry.delete(previous);
    cardNode.current=node;
    if(!node)return;
    const link=node.querySelector<HTMLElement>('.card-open');
    if(link){
      link.dataset.action='board-drag-handle';
      link.setAttribute('aria-roledescription','draggable');
      if(instructionsId){
        const describedBy=link.getAttribute('aria-describedby');
        if(!describedBy?.split(/\s+/u).includes(instructionsId)){
          link.setAttribute('aria-describedby',describedBy?describedBy+' '+instructionsId:instructionsId);
        }
      }
      link.setAttribute('aria-pressed','false');
      link.setAttribute('aria-grabbed','false');
      link.setAttribute('aria-disabled',String(metaRef.current.disabled));
      cardDragRegistry.set(node,{id:metaRef.current.id,element:node,handle:link,data:metaRef.current.data,disabled:metaRef.current.disabled,setDragging:setIsDragging});
    }
  },[instructionsId]);
  const {prepareClaim:prepareBoardClaim}=context;
  const prepareClaim=()=>{if(claimTarget.current)prepareBoardClaim(item,claimTarget.current);};
  const isKeyboardCurrent=useIsKeyboardCurrent(item.kind,item.id);
  useEffect(()=>{if(isKeyboardCurrent&&claimTarget.current)prepareBoardClaim(item,claimTarget.current);},[isKeyboardCurrent,item,prepareBoardClaim]);
  const menuPresence=usePopoverPresence(menu&&Boolean(context.principal),{immediateEnter:true});
  return <div ref={bindCardRef} data-menu-open={menu?'true':undefined} className={'board-action-card'+(isDragging?' is-dragging':'')} onPointerEnter={prepareClaim} onFocusCapture={prepareClaim} onClickCapture={event=>{
    const link=event.target instanceof Element?event.target.closest('.card-open'):null,selection=window.getSelection();
    if(link&&context.blocked){event.preventDefault();event.stopPropagation();return;}
    if(event.detail>0&&link&&selection&&!selection.isCollapsed&&link.contains(selection.anchorNode)&&link.contains(selection.focusNode))event.preventDefault();
  }}>
    {children}
    <span ref={claimTarget} className="ds-board-claim-slot"/>
    {context.enabled?<div className="board-action-tools">
      <CardActionButton type="button" ref={menuButton} data-action="board-action-menu" data-drag-excluded isIconOnly size="sm" aria-label="业务动作" isDisabled={context.blocked} aria-expanded={menu} aria-haspopup="menu" onPointerDown={()=>{menuOpenIntentRef.current='pointer';}} onKeyDown={event=>{if(['Enter',' ','ArrowDown','ArrowUp'].includes(event.key))menuOpenIntentRef.current='keyboard';}} onClick={event=>{setMenuFocusFirst(menuOpenIntentRef.current==='keyboard'||event.detail===0);menuOpenIntentRef.current='pointer';setMenu(value=>!value);}} tone="ghost"><Ellipsis aria-hidden="true"/><span className="sr-only">业务动作</span></CardActionButton>
      {menuPresence.present&&context.principal?<BoardCardOptionsMenu open={menu} presenceAttributes={menuPresence.attributes} anchorRef={menuButton} principal={context.principal} item={item} blocked={context.blocked} focusFirstOnOpen={menuFocusFirst} openColumn={context.open} onClose={(restoreFocus)=>{setMenu(false);setMenuFocusFirst(false);if(restoreFocus)menuButton.current?.focus();}}/>:null}
    </div>:null}
  </div>;
}

function focusMenuItem(menuEl:HTMLElement|null,itemEl:HTMLButtonElement|undefined){
  if(!itemEl)return;
  itemEl.focus({preventScroll:true});
  if(!menuEl||menuEl.scrollHeight<=menuEl.clientHeight)return;
  const menuRect=menuEl.getBoundingClientRect();
  const itemRect=itemEl.getBoundingClientRect();
  if(itemRect.top<menuRect.top){
    menuEl.scrollTop-=menuRect.top-itemRect.top;
  }else if(itemRect.bottom>menuRect.bottom){
    menuEl.scrollTop+=itemRect.bottom-menuRect.bottom;
  }
}

// A menu item describes the next form, never permission to execute it. The
// existing read after activation still determines which form is available.
function moveOption(item:WorkbenchCard,target:BoardColumn){
  const intent={kind:item.kind,id:item.id,source_column:item.column,target_column:target};
  const plan=planBoardAction(intent);
  if(plan.state==='OPEN_EXISTING_FORM'&&item.closure?.kind!=='DISMISSED'){
    switch(plan.action){
      case 'STAFF_COMPLETE':return {label:'登记完工…',Icon:ClipboardCheck};
      case 'STAFF_REOPEN':return {label:'重开工单…',Icon:RotateCcw};
      case 'SELF_HANDLE':return {label:'开始处理…',Icon:Play};
      case 'REVIEW_RESOLVE_AND_START':return {label:'复核并开始处理…',Icon:Play};
    }
  }
  const label=target==='handled'?'如何完成处理？':target==='active'?'如何继续处理？':'如何退回待受理？';
  return {label,Icon:CircleHelp};
}

function unavailableMove(intent:WorkbenchBoardActionIntent){
  if(intent.source_column==='pending')return '待受理的事项不能直接完工。请先复核或开始处理。';
  if(intent.source_column==='active')return '看板不能直接退回待受理，请在详情中查看退回或转交选项。';
  return '请在详情中查看可用操作。已完成工单先重开，已关闭事项先恢复。';
}

function BoardCardOptionsMenu({open,presenceAttributes,anchorRef,principal,item,blocked,focusFirstOnOpen,openColumn,onClose}:{open:boolean;presenceAttributes:Record<string,unknown>;anchorRef:RefObject<HTMLButtonElement|null>;principal:Principal;item:WorkbenchCard;blocked:boolean;focusFirstOnOpen:boolean;openColumn:(intent:WorkbenchBoardActionIntent)=>void;onClose:(restoreFocus:boolean)=>void}){
  const container=useRef<HTMLDivElement|null>(null);
  const opt=useItemOptimisticState(principal.principal_id,item.kind,item.id,item.intake_id);
  useKeyboardBridgeRevision();
  useCommandRecoveryRevision();
  const bridge=getBoardKeyboardBridge();
  const probeCloseDraft=bridge?.probeCloseDraft;
  useEffect(()=>{
    if(open&&probeCloseDraft)void probeCloseDraft(item,true);
  },[open,item.kind,item.id,probeCloseDraft]);
  const ticketContext=useQuery({
    queryKey:['ticket-command-context',principal.principal_id,item.id],
    queryFn:({signal})=>api.ticketCommandContext(item.id,signal),
    enabled:open&&isWorkerAccount(principal)&&item.kind==='ticket'&&!blocked,
  });
  const followShown=principal.workbench_follow_enabled===true&&item.attention!==undefined;
  useDemandFollowHost('board-menu:'+item.kind+':'+item.id,item,open&&followShown&&!blocked);
  const followState=useBoardFollowHostState(principal.principal_id,followShown?item.kind+':'+item.id:null);
  useEffect(()=>{
    if(!open||!focusFirstOnOpen||!container.current)return;
    const firstEnabled=[...container.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(btn=>!btn.disabled&&btn.getAttribute('aria-disabled')!=='true');
    focusMenuItem(container.current,firstEnabled);
  },[open,focusFirstOnOpen]);
  useEffect(()=>{
    if(!open)return;
    const onPointerDown=(event:PointerEvent)=>{
      if(
        container.current&&
        event.target instanceof Node&&
        !container.current.contains(event.target)&&
        !anchorRef.current?.contains(event.target)
      ){
        onClose(false);
      }
    };
    const onDocumentKeyDown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }
    };
    document.addEventListener('pointerdown',onPointerDown);
    document.addEventListener('keydown',onDocumentKeyDown,true);
    return()=>{
      document.removeEventListener('pointerdown',onPointerDown);
      document.removeEventListener('keydown',onDocumentKeyDown,true);
    };
  },[open,onClose,anchorRef]);
  const following=opt.followTarget??item.attention?.following??false;
  const followDisabled=blocked||!bridge||!followState?.canStart;
  const transferShown=isWorkerAccount(principal)&&principal.ticket_assignment_enabled===true&&item.kind==='ticket';
  const transferAdmission=item.kind==='ticket'?evaluateTicketCommandQueryAdmission(principal,ticketContext,'transfer'):'denied';
  const transferDisabled=blocked||!bridge||item.column==='handled'||item.closure?.kind==='DISMISSED'||transferAdmission!=='allowed';
  const closeAdmission=item.kind==='ticket'?evaluateTicketCommandQueryAdmission(principal,ticketContext,'close'):undefined;
  const closeDecision=bridge?bridge.canCloseItem(item,{inDetail:false,detailReady:false,ticketAdmission:closeAdmission}):'denied';
  const closeRecovering=bridge?.hasCloseRecovery(item)??false;
  const closeShown=isWorkerAccount(principal)||closeRecovering||closeDecision==='allowed';
  const closeDisabled=blocked||!bridge||closeDecision!=='allowed';
  const handleMenuKeyDown=(event:React.KeyboardEvent<HTMLDivElement>)=>{
    if(event.key==='Escape'){
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if(event.key==='Tab'){
      onClose(false);
      return;
    }
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    const items=container.current?[...container.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].filter(btn=>!btn.disabled&&btn.getAttribute('aria-disabled')!=='true'):[];
    if(!items.length)return;
    event.preventDefault();
    event.stopPropagation();
    const currentIndex=document.activeElement instanceof HTMLButtonElement?items.indexOf(document.activeElement):-1;
    let nextIndex=0;
    if(event.key==='ArrowDown')nextIndex=currentIndex<0?0:(currentIndex+1)%items.length;
    else if(event.key==='ArrowUp')nextIndex=currentIndex<0?items.length-1:(currentIndex-1+items.length)%items.length;
    else if(event.key==='End')nextIndex=items.length-1;
    focusMenuItem(container.current,items[nextIndex]);
  };
  return <AnchoredPopover open={open} present={true} presenceAttributes={presenceAttributes} anchorRef={anchorRef} popoverRef={container} align="end" portal={false} onAnchorHidden={()=>onClose(false)} className="board-action-options" role="menu" ariaLabel={item.number+' 的快捷操作'} onKeyDown={handleMenuKeyDown}>
    <HButton type="button" role="menuitem" tone="ghost" data-action="board-copy-number" aria-keyshortcuts={ariaKeyshortcuts('copy-number')} onPress={()=>{onClose(true);void copyItemNumber(item.number);}}><Copy aria-hidden="true"/><span>复制编号</span><Kbd keys={shortcutKeys('copy-number')} className="board-menu-kbd"/></HButton>
    {followShown?<HButton type="button" role="menuitem" tone="ghost" data-action="board-toggle-follow" aria-keyshortcuts={ariaKeyshortcuts('follow')} isDisabled={followDisabled} onPress={()=>{onClose(true);bridge?.triggerBoardFollow(item,{requireKeyboardTarget:false});}}><Star aria-hidden="true"/><span>{following?'取消关注':'关注'}</span><Kbd keys={shortcutKeys('follow')} disabled={followDisabled} className="board-menu-kbd"/></HButton>:null}
    {transferShown?<HButton type="button" role="menuitem" tone="ghost" data-action="board-transfer" aria-keyshortcuts={ariaKeyshortcuts('transfer')} isDisabled={transferDisabled} onPress={()=>{onClose(true);bridge?.triggerBoardTransfer(item);}}><UserRound aria-hidden="true"/><span>转交…</span><Kbd keys={shortcutKeys('transfer')} disabled={transferDisabled} className="board-menu-kbd"/></HButton>:null}
    {closeShown?<><div className="board-menu-divider" role="separator"/><HButton type="button" role="menuitem" tone="ghost" className="board-menu-danger" data-action="board-close-item" aria-keyshortcuts={ariaKeyshortcuts('close')} isDisabled={closeDisabled} onPress={()=>{onClose(true);bridge?.openCloseDialog(item);}}><CircleX aria-hidden="true"/><span>关闭事项…</span><Kbd keys={shortcutKeys('close')} disabled={closeDisabled} className="board-menu-kbd"/></HButton></>:null}
    <div className="board-menu-divider" role="separator"/>
    {boardColumns.filter(target=>target!==item.column).map(target=>{
      const {label,Icon}=moveOption(item,target);
      return <HButton key={target} type="button" role="menuitem" tone="ghost" className={Icon===CircleHelp?'board-menu-secondary':undefined}
        isDisabled={!open||blocked} data-board-action-target={open?target:undefined}
        onClick={()=>{onClose(true);openColumn({kind:item.kind,id:item.id,source_column:item.column,target_column:target});}}>
        <Icon aria-hidden="true"/><span>{label}</span>
      </HButton>;
    })}
    <HButton type="button" role="menuitem" tone="ghost" className="board-menu-secondary" onClick={()=>{onClose(true);}}><X aria-hidden="true"/>取消</HButton>
  </AnchoredPopover>;
}
export function BoardDropColumn({column,children}:{column:BoardColumn;children:ReactNode}){
  const context=useContext(BoardActionsContext);
  return context.enabled?<EnabledBoardDropColumn column={column}>{children}</EnabledBoardDropColumn>:<>{children}</>;
}
function EnabledBoardDropColumn({column,children}:{column:BoardColumn;children:ReactNode}){
  const context=useContext(BoardActionsContext),{ref,isDropTarget}=useDroppable({id:column,disabled:context.blocked});
  return <div ref={ref} data-board-drop-column={column} className={'board-drop-column'+(isDropTarget?' is-drop-target':'')}>{children}</div>;
}
const formTitles:Record<string,string>={
  '.ticket-self-handling':'领取并开始处理',
  '.ticket-conversation-handling':'领取并确认沟通责任',
  '.ticket-takeover':'接管并开始处理',
  '.ticket-completion':'登记完工',
  '.ticket-takeover-completion':'接管并完工',
  '.ticket-reopen':'重开工单',
  '[data-review-workspace]':'复核并开始处理',
};

/** Cancel closes only this presentation intent; the existing form/controller stays mounted. */
export function BoardActionNotice({intent,selector,currentColumn,onCancel}:{intent:WorkbenchBoardActionIntent;selector:string;currentColumn:BoardColumn|undefined;onCancel:()=>void}){
  const container=useRef<HTMLElement|null>(null);
  const currentTarget=currentColumn===intent.target_column;
  const focusForm=()=>{
    const root=container.current?.closest('.detail-dialog,.detail-page');
    const form=root?.querySelector<HTMLElement>(selector);
    const field=form&&!currentTarget?[...form.querySelectorAll<HTMLElement>('textarea:enabled,input:not([type=hidden]):enabled,[data-slot=select-trigger]:enabled')]
      .find(node=>node.checkVisibility()&&node.getAttribute('aria-disabled')!=='true'):null;
    const target=field??(form?.checkVisibility()?form:root?.querySelector<HTMLElement>('#detail-title'));
    if(!target)return;
    if(target===form)target.tabIndex=-1;
    target.scrollIntoView({block:field?'center':'nearest',inline:'nearest'});
    target.focus({preventScroll:true});
  };
  return <section ref={container} className="board-action-notice" data-board-intent-panel>
    <div className="board-action-copy">
      <h3>{currentTarget?'当前在「'+boardColumnNames[intent.target_column]+'」':formTitles[selector]??'填写表单'}</h3>
      <p>{currentTarget?'事项也可能由同事移动，请在下方核对提交结果。':'打开表单不会提交。取消移动会保留本页输入。'}</p>
    </div>
    <div className="board-action-links">
      <HButton type="button" data-action="focus-board-action-form" onClick={focusForm} tone="secondary" size="sm">{currentTarget?'查看结果':'定位表单'}</HButton>
      <HButton type="button" data-action="cancel-board-move" onClick={onCancel} tone="ghost" size="sm">{currentTarget?'收起提示':'取消移动'}</HButton>
    </div>
  </section>;
}
