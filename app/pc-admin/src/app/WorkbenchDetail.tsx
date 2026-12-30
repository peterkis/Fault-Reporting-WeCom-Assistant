import {ReporterGender} from '../features/reporters/ReporterGender';
import {useItemUndoRecovery} from '../features/optimistic/command-recovery';
import {CloseItemButton,RestoreClosedItem} from '../features/ticket-waiting/ClosureActions';
import {ClosureHistory} from '../features/ticket-waiting/ClosureHistory';
import type {StepReadState} from '../design/components/Drawer/NextStep';
import { infiniteQueryOptions,useInfiniteQuery,useQuery,useQueryClient } from '@tanstack/react-query';
import { ArrowLeft,ArrowUpRight,Building2,Check,ChevronDown,ChevronUp,CircleX,Clock3,Copy,Headset,MapPin,Pause,Phone,Radio,Ticket,TriangleAlert,UserRound,X } from 'lucide-react';
import { useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocation,useNavigate,useParams } from 'react-router';
import { scrollIntoViewAndReturnCue } from '../design/motion/return-cue';
import type { ReturnCueHandle } from '../design/motion/return-cue';
import { holdDetailBody,startDetailBodyEnter,startDetailBodyExit,startFullPageDetailEnter } from '../design/motion/detail-switch';
import type { DetailSwitchDirection } from '../design/motion/detail-switch';
import type { Principal,WorkbenchCard,WorkbenchDetail } from '../api/client';
import { api,ApiError,errorMessage,statusLabels } from '../api/client';
import { Button,Button as HButton } from '../design/components/Button/Button';
import { Drawer,DrawerMoreActions } from '../design/components/Drawer/Drawer';
import { DrawerTabs } from '../design/components/Drawer/DrawerTabs';
import { DrawerStageGlyph } from '../design/components/Drawer/DrawerStageGlyph';
import { NextStep,StepEntry } from '../design/components/Drawer/NextStep';
import { nextSummary } from '../design/components/Drawer/next-summary';
import { BeijingTime } from '../design/components/Timeline/BeijingTime';
import { PropertyList } from '../design/components/PropertyList/PropertyList';
import { Tag } from '../design/components/Tag/Tag';
import { TicketCategoryTile } from '../design/components/TicketCard/TicketCard';
import { closureReasonText,externalTicketNumber } from '../design/components/TicketCard/closure-presentation';
import { cardHeat } from '../design/heat';
import { stagePresentation } from '../design/status-map';
import { ActivityPeople } from '../features/activity/ActivityPeople';
import { useAssignmentHistory } from '../features/assignment-history/TicketAssignmentHistory';
import { ReportMaterialsSection } from '../features/attachments/ReportMaterialsSection';
import { BoardActionNotice } from '../features/board-actions/BoardActions';
import { readBoardIntent } from '../features/board-actions/intent';
import { ItemConversations } from '../features/conversations/Conversations';
import { SharedFollowUp } from '../features/follow-up/SharedFollowUp';
import {followUpApi} from '../features/follow-up/client';
import { ItemFollow } from '../features/item-follow/ItemFollow';
import { ReviewWorkspace } from '../features/manual-review/ReviewWorkspace';
import { GroupNameEditor } from '../features/source-groups/GroupNameEditor';
import { SupplementFollowUp } from '../features/supplement-follow-up/SupplementFollowUp';
import { TicketAssignment } from '../features/ticket-assignment/TicketAssignment';
import { TicketCompletion } from '../features/ticket-completion/TicketCompletion';
import { PersonHoverCard } from '../features/hover-cards/PersonHoverCard';
import { clearHoverItemDenied,getHoverItemDeniedStatus,useDeniedItemsRevision } from '../features/hover-cards/denied-items';
import { isWorkerAccount } from '../features/efficiency/shortcuts';
import { loadingTiming } from '../design/hooks/state-timing';
import { TicketConversationHandling } from '../features/ticket-handling/TicketConversationHandling';
import { TicketSelfHandling } from '../features/ticket-handling/TicketSelfHandling';
import { TicketNotes } from '../features/ticket-notes/TicketNotes';
import { TicketReopen } from '../features/ticket-reopen/TicketReopen';
import { TicketReturnToDispatch } from '../features/ticket-return-to-dispatch/TicketReturnToDispatch';
import { TicketRoundNotifications } from '../features/ticket-round-notifications/TicketRoundNotifications';
import { TicketTakeoverCompletion } from '../features/ticket-takeover-completion/TicketTakeoverCompletion';
import { TicketTakeover } from '../features/ticket-takeover/TicketTakeover';
import { TicketUnassign } from '../features/ticket-unassign/TicketUnassign';
import { TicketWaitingActions } from '../features/ticket-waiting/TicketWaitingActions';
import { DetailDialogProvider } from './DetailDialog';
import { ActivityTimeline } from './DetailPresentation';
import { WorkbenchLink as Link } from './WorkbenchLink';
import { ShortcutTooltip } from '../design/components/Kbd/Kbd';
import { ariaKeyshortcuts,shortcutKeys } from '../features/efficiency/shortcuts';
import { clearPendingDetailIntent,clearPendingDetailIntentFor,copyItemNumber,getPendingDetailIntent,setDetailKeyboardBridge } from '../features/efficiency/keyboard-store';


import {DetailSkeleton} from '../design/components/Skeleton/Skeleton';
import {ErrorState,StaleRetry,readDiagnostics} from '../design/components/ErrorState/ErrorState';
import {ReadOnlyBar,ReadOnlyBadge,ReadOnlyButton,ReadOnlyNote,ReadOnlyOperationProvider,readOnlyCopy,readOnlyReason,useReadOnlyOperation} from '../design/components/ReadOnlyBar/ReadOnlyBar';
import {DisabledReasonContext} from '../design/components/ReadOnlyBar/read-only-context';
import {useDelayedLoading} from '../design/hooks/useDelayedLoading';
import { itemLink,Owner,Status,useReporterProfile } from './WorkbenchItemPresentation';
// A denied or missing item reads as such (design-system card 6 copy table); only other read failures ask to check the network.
function readFailure(error:unknown):string{
  return error instanceof ApiError&&[401,403,404].includes(error.status)?errorMessage(error):'加载失败，请检查网络后重试';
}
function DetailProperties({detail,principal}:{detail:WorkbenchDetail;principal:Principal}){
  const item=detail.item,profile=useReporterProfile(item,principal),requested=detail.requested_item;
  const contact=useQuery({queryKey:['reporter-contact',principal.principal_id,requested?.kind??item.kind,requested?.id??item.id,principal.authorization_revision],queryFn:({signal})=>api.reporterContact(item.id,signal),enabled:item.kind==='ticket',retry:false,gcTime:0});
  const contactPending=item.kind==='ticket'&&contact.isPending,contactError=item.kind==='ticket'&&contact.isError;
  const phone=contactError?null:contact.data?.phone,mobile=phone?.replace(/[\s+-]/gu,'').replace(/^86(?=1[3-9]\d{9}$)/u,''),formatted=mobile&&/^1[3-9]\d{9}$/u.test(mobile)?mobile.slice(0,3)+'-'+mobile.slice(3,7)+'-'+mobile.slice(7):phone;
  const name=item.reporter_name??profile.data?.name,department=item.reporter_department??profile.data?.department;
  const profileTitle=[name,department].filter(Boolean).join(' · ')+(item.reporter_profile?.source==='LATER_LOOKUP'?'（资料取得于 '+item.reporter_profile.captured_at+'）':profile.data?.current?'（当前企业微信资料）':'');
  // The optional directory lookup is not proof that the reporter supplied no
  // other contact. Review/intake items do not perform this lookup at all.
  const missing=[!name?'报修人姓名':null,!department?'报修部门':null,!item.location?'位置':null].filter(Boolean);
  return <PropertyList aria-label="事项信息" header={<span className="sr-only"><Status item={item}/></span>}>
    <div className="property-field" hidden={!name}><dt><UserRound size={17}/>报修人</dt><dd data-tip={profileTitle} className="ds-reporter-name"><Owner name={name??null}/>{item.reporter_sex&&name?<ReporterGender item={item} principalId={principal.principal_id} showSource/>:null}</dd></div>
    <div className="property-field" hidden={!department}><dt><Building2 size={17}/>报修部门</dt><dd data-tip={profileTitle}>{department}{profile.data?.current?<small>（当前资料）</small>:null}</dd></div>
    <div className="property-field"><dt><Headset size={17}/>处理人</dt><dd>{detail.responsibility.ticket_assignee_name?<PersonHoverCard name={detail.responsibility.ticket_assignee_name}><Owner name={detail.responsibility.ticket_assignee_name}/></PersonHoverCard>:<Owner name={null}/>}</dd></div>
    <div className="property-field"><dt><Radio size={17}/>来源</dt><dd><span className="detail-source-tag">{item.source_label}</span></dd></div>
    {item.location?<div className="property-field"><dt><MapPin size={17}/>位置</dt><dd>{item.location}</dd></div>:null}
    <div className="property-field reporter-contact" hidden={item.kind!=='ticket'}><dt><Phone size={17}/>联系电话</dt><dd><span className="reporter-phone" data-empty={!formatted&&!contactPending&&!contactError}>{formatted??(contactPending?'正在读取…':contactError?'暂不可用':'暂未获取')}</span></dd></div>
    <div className="property-field reported-at"><dt><Clock3 size={17}/>报修时间</dt><dd>{detail.reported_at?<BeijingTime value={detail.reported_at}/>:<span>未记录</span>}</dd></div>
    {missing.length?<div className="property-field property-wide ds-detail-missing"><dt className="sr-only">缺失资料</dt><dd><TriangleAlert size={15}/><span>当前资料暂缺：{missing.join('、')}</span></dd></div>:null}
  </PropertyList>;
}
type DetailProps={principal:Principal;items:WorkbenchCard[];now:number;fullPage:boolean;open?:boolean;itemKind?:string;itemId?:string;onNavigationBlocked:(blocked:boolean)=>void};
type HeaderMeta={targetKey:string;kind?:string;number?:string;title?:string;denied:boolean};
type SwitchState={seq:number;target:Pick<WorkbenchCard,'kind'|'id'>;direction:DetailSwitchDirection;byButton:boolean;menuShown:boolean};

function escapeAttr(value:string):string{
  return typeof CSS!=='undefined'&&typeof CSS.escape==='function'?CSS.escape(value):value.replace(/["\\]/gu,'\\$&');
}

function detailOptions(principalId:string,kind:string,id:string){
  return infiniteQueryOptions({
    queryKey:['detail',principalId,kind,id] as const,
    initialPageParam:null as string|null,
    queryFn:async({pageParam,signal})=>{
      const page=await api.detail(kind,id,pageParam,signal,true);
      clearHoverItemDenied(principalId,page.item.kind,page.item.id,page.item.number);
      return page;
    },
    getNextPageParam:page=>page.next_cursor??undefined,
  });
}

/** Share the first page with the drawer. No speculative phone, attachment,
 * activity, read-position or command requests. Opening still revalidates. */
export function useDetailIntent(principal:Principal,item:WorkbenchCard|undefined,blocked:boolean){
  const client=useQueryClient(),timer=useRef<number|undefined>(undefined);
  const cancel=useCallback(function cancelPendingIntent(){
    if(timer.current===undefined)return;
    window.clearTimeout(timer.current);
    timer.current=undefined;
    window.removeEventListener('keydown',cancelPendingIntent,true);
  },[]);
  useEffect(()=>cancel,[cancel,client,principal.principal_id,principal.authorization_revision,item?.kind,item?.id,blocked]);
  const warm=()=>{
    cancel();
    if(blocked||!item||item.kind!=='ticket'||document.hidden||!navigator.onLine)return;
    const session=client.getQueryData<Principal>(['session']);
    if(session?.principal_id!==principal.principal_id||session.authorization_revision!==principal.authorization_revision||
      session.csrf_token!==principal.csrf_token||getHoverItemDeniedStatus(principal.principal_id,item))return;
    const options=detailOptions(principal.principal_id,item.kind,item.id);
    // Never replay an existing multi-page history or retry a failed read on hover.
    if(client.getQueryState(options.queryKey)||client.isFetching({queryKey:['detail',principal.principal_id]}))return;
    void client.prefetchInfiniteQuery({...options,gcTime:3000});
  };
  const schedule=()=>{
    cancel();
    if(blocked||item?.kind!=='ticket')return;
    // Shortcuts can leave focus on the card. Cancel the pending read before
    // shortcut dispatch, even when the action is unavailable and never blurs.
    timer.current=window.setTimeout(warm,loadingTiming().delay);
    window.addEventListener('keydown',cancel,true);
  };
  return {onPointerEnter:schedule,onPointerLeave:cancel,onBlur:cancel,
    onFocus:(event:{currentTarget:HTMLElement})=>{if(event.currentTarget.matches(':focus-visible'))schedule();},
    onPointerDown:(event:{button:number})=>{if(event.button===0)warm();}};
}

export function WorkbenchDetailDrawer(props:DetailProps){
  return <ReadOnlyOperationProvider><WorkbenchDetailSurface {...props}/></ReadOnlyOperationProvider>;
}

function WorkbenchDetailSurface(props:DetailProps){
  const params=useParams(),navigate=useNavigate(),location=useLocation();
  const pendingOperation=useReadOnlyOperation();
  const rawKind=props.itemKind!==undefined?props.itemKind:(params.kind??'');
  const rawId=props.itemId!==undefined?props.itemId:(params.id??'');
  const isOpen=props.open!==undefined?props.open:Boolean(rawKind&&rawId);
  const activeTarget=isOpen&&rawKind&&rawId?{kind:rawKind,id:rawId}:null;
  const [retained,setRetained]=useState<{kind:string;id:string;previewOnly?:boolean}|null>(props.fullPage?null:activeTarget);
  if(props.fullPage){if(retained!==null)setRetained(null);}
  else if(activeTarget&&(retained?.kind!==activeTarget.kind||retained?.id!==activeTarget.id||retained?.previewOnly))setRetained(activeTarget);
  const target=props.fullPage?activeTarget:(activeTarget??retained);
  const targetKey=target?target.kind+':'+target.id:'';
  const lastViewedRef=useRef<{kind:string;id:string}|null>(activeTarget);
  const initialTarget=useRef<string|null>(null);
  if(isOpen&&targetKey&&!initialTarget.current)initialTarget.current=targetKey;
  if(activeTarget)lastViewedRef.current=activeTarget;
  const fullPageRef=useRef(props.fullPage);fullPageRef.current=props.fullPage;
  const [dismissBlocked,setDismissBlocked]=useState(false),blocked=useRef(false);
  const onNavigationBlocked=props.onNavigationBlocked;
  const reportBlocked=useCallback((value:boolean)=>{blocked.current=value;setDismissBlocked(value);onNavigationBlocked(value);},[onNavigationBlocked]);
  const [breadcrumbSlot,setBreadcrumbSlot]=useState<HTMLSpanElement|null>(null);
  const [presenceTarget,setPresenceTarget]=useState<HTMLSpanElement|null>(null);
  const [toolbarActionsSlot,setToolbarActionsSlot]=useState<HTMLSpanElement|null>(null);
  const [headerMeta,setHeaderMeta]=useState<HeaderMeta|null>(null);
  const [switchState,setSwitchState]=useState<SwitchState|null>(null);
  const activeSwitch=switchState&&target&&switchState.target.kind===target.kind&&switchState.target.id===target.id?switchState:null;
  const switchPending=Boolean(switchState&&!activeSwitch);
  const switchSeqRef=useRef(0),prevTargetKeyRef=useRef(targetKey);
  const requestedTargetRef=useRef<{kind:string;id:string}|null>(activeTarget);
  const inFlightKeysRef=useRef<Set<string>>(new Set());
  if(!isOpen||props.fullPage){
    requestedTargetRef.current=activeTarget;
    inFlightKeysRef.current.clear();
  }else if(inFlightKeysRef.current.size===0){
    requestedTargetRef.current=activeTarget;
  }
  const navRef=useRef<HTMLDivElement|null>(null),stageRef=useRef<HTMLDivElement|null>(null),liveRef=useRef<HTMLDivElement|null>(null);
  const activeExitRef=useRef<(()=>void)|null>(null),activeEnterRef=useRef<(()=>void)|null>(null);
  const returnCueRef=useRef<ReturnCueHandle|null>(null);
  useEffect(()=>{if(isOpen){returnCueRef.current?.cancel();returnCueRef.current=null;}},[isOpen]);
  useEffect(()=>()=>{
    returnCueRef.current?.cancel();returnCueRef.current=null;
    activeExitRef.current?.();activeExitRef.current=null;
    activeEnterRef.current?.();activeEnterRef.current=null;
  },[]);
  useLayoutEffect(()=>{
    const previousKey=prevTargetKeyRef.current;prevTargetKeyRef.current=targetKey;
    if(!isOpen){
      inFlightKeysRef.current.clear();
      requestedTargetRef.current=null;
      if(switchPending)setRetained(last=>last?{...last,previewOnly:true}:last);
      if(switchState!==null)setSwitchState(null);
      return;
    }
    if(!targetKey)return;
    const requested=requestedTargetRef.current,requestedKey=requested?requested.kind+':'+requested.id:'';
    if(inFlightKeysRef.current.has(targetKey)){
      if(targetKey===requestedKey)inFlightKeysRef.current.clear();
      return;
    }
    if(previousKey&&previousKey!==targetKey){
      inFlightKeysRef.current.clear();
      requestedTargetRef.current=activeTarget;
      activeExitRef.current?.();activeExitRef.current=null;
      activeEnterRef.current?.();activeEnterRef.current=null;
      if(switchState!==null)setSwitchState(null);
    }
  },[targetKey,isOpen,switchState,switchPending]);
  // The live panel outlives the summary and the routed detail. Move it once
  // per navigation, even when the request completes during the same animation.
  const enteredSequence=useRef(-1);
  const showSwitch=useCallback((step:SwitchState,ready:boolean)=>{
    const live=liveRef.current;
    if(!live||enteredSequence.current===step.seq)return;
    if(!ready){holdDetailBody(live);return;}
    enteredSequence.current=step.seq;
    activeEnterRef.current?.();
    activeEnterRef.current=startDetailBodyEnter(live,step.direction);
  },[]);
  const handleDrawerExited=useCallback(()=>{
    activeExitRef.current?.();activeExitRef.current=null;
    activeEnterRef.current?.();activeEnterRef.current=null;
    inFlightKeysRef.current.clear();
    requestedTargetRef.current=null;
    setSwitchState(null);
    setRetained(null);
    const initial=initialTarget.current;
    initialTarget.current=null;
    if(fullPageRef.current)return;
    const viewed=lastViewedRef.current;if(!viewed)return;
    const selector=`.ticket-card[data-kind="${escapeAttr(viewed.kind)}"][data-item-id="${escapeAttr(viewed.id)}"], .ds-work-row[data-kind="${escapeAttr(viewed.kind)}"][data-item-id="${escapeAttr(viewed.id)}"]`;
    const candidate=[...document.querySelectorAll<HTMLElement>(selector)].find(node=>
      node.getClientRects().length>0&&!node.closest('[hidden], .disclosure__content:not([data-expanded=true]), .ds-collapse:not([data-expanded=true])'),
    );
    if(!candidate)return;
    returnCueRef.current?.cancel();
    const sameCard=candidate.matches('.ticket-card')&&initial===viewed.kind+':'+viewed.id;
    const cue=scrollIntoViewAndReturnCue(candidate,!sameCard);
    returnCueRef.current=cue;
    // A completed handle closes over its source row and, through it, the detached board.
    void cue.finished.then(()=>{if(returnCueRef.current===cue)returnCueRef.current=null;});
  },[]);
  const close=()=>{if(blocked.current||!isOpen)return;const search=new URLSearchParams(location.search);search.delete('detail');if(!props.fullPage&&location.state&&typeof location.state==='object'&&'fromBoard' in location.state&&location.state.fromBoard===true)void navigate(-1);else void navigate('/'+(search.size?'?'+search:''),{replace:true});};
  const closeRef=useRef(close);closeRef.current=close;
  const stableClose=useCallback(()=>{closeRef.current();},[]);
  // The router can commit the new detail later than the click. Match the
  // toolbar to move()'s cursor immediately, including the first/last boundary.
  // Keep the body and its commands keyed to the actual routed item.
  const toolbarTarget=isOpen&&!props.fullPage&&switchState?switchState.target:target;
  const index=toolbarTarget?props.items.findIndex(item=>item.kind===toolbarTarget.kind&&item.id===toolbarTarget.id):-1;
  const previous=index>0?props.items[index-1]:undefined,next=index>=0?props.items[index+1]:undefined;
  const prevIntent=useDetailIntent(props.principal,previous,!isOpen||dismissBlocked);
  const nextIntent=useDetailIntent(props.principal,next,!isOpen||dismissBlocked);
  const move=(direction:DetailSwitchDirection)=>{
    if(!isOpen||blocked.current)return;
    const cursor=requestedTargetRef.current??target;
    if(!cursor)return;
    const cursorIndex=props.items.findIndex(entry=>entry.kind===cursor.kind&&entry.id===cursor.id);
    if(cursorIndex<0)return;
    const nextIndex=direction==='next'?cursorIndex+1:cursorIndex-1;
    const item=nextIndex>=0&&nextIndex<props.items.length?props.items[nextIndex]:undefined;
    if(!item)return;
    const nextKey=item.kind+':'+item.id;
    const nextTarget={kind:item.kind,id:item.id};
    requestedTargetRef.current=nextTarget;
    inFlightKeysRef.current.add(nextKey);
    activeExitRef.current?.();activeExitRef.current=null;
    activeEnterRef.current?.();activeEnterRef.current=null;
    if(!props.fullPage&&stageRef.current&&liveRef.current)activeExitRef.current=startDetailBodyExit(stageRef.current,liveRef.current,direction);
    const seq=++switchSeqRef.current;
    // The toolbar keeps the menu's place while the next item mounts its actions, so prev/next stay under the pointer.
    const menuShown=Boolean(navRef.current?.querySelector('.ds-drawer-more')?.checkVisibility());
    setSwitchState({seq,target:nextTarget,direction,byButton:true,menuShown});
    void navigate(itemLink(item,location.search),{replace:true,state:location.state});
  };
  const moveRef=useRef(move);moveRef.current=move;
  const stableMove=useCallback((direction:DetailSwitchDirection)=>{moveRef.current(direction);},[]);
  useEffect(()=>{if(!isOpen)setDetailKeyboardBridge(null);return()=>setDetailKeyboardBridge(null);},[isOpen]);
  const targetKind=target?.kind,targetId=target?.id;
  useEffect(()=>{
    const pending=getPendingDetailIntent();
    if(!pending)return;
    const matchesTarget=pending.requestedKind!==undefined&&pending.requestedId!==undefined
      ?pending.requestedKind===targetKind&&pending.requestedId===targetId
      :pending.kind===targetKind&&pending.id===targetId;
    if(!isOpen||!targetKind||!targetId||pending.principalId!==props.principal.principal_id||!matchesTarget){
      clearPendingDetailIntent(pending.seq);
    }
  },[isOpen,targetKind,targetId,props.principal.principal_id]);
  // A removed or refused destination still owns the transition. Never
  // remount the previous item's actions while waiting for the route or exit.
  const previewOnly=switchPending||Boolean(!isOpen&&retained?.previewOnly);
  const moving=isOpen&&!props.fullPage&&switchPending?switchState:null;
  useLayoutEffect(()=>{if(moving)showSwitch(moving,true);},[moving,showSwitch]);
  useEffect(()=>{
    if(!moving)return;
    setDetailKeyboardBridge({
      open:true,fullPage:false,kind:moving.target.kind,id:moving.target.id,item:null,
      detailReady:false,allowedActions:null,commandReady:false,commandError:false,
      blocked:dismissBlocked,move:stableMove,close:stableClose,
    });
    return()=>setDetailKeyboardBridge(null);
  },[moving,dismissBlocked,stableMove,stableClose]);
  useDeniedItemsRevision();
  if(!target)return null;
  const header=!previewOnly&&headerMeta?.targetKey===targetKey?headerMeta:null;
  const summary=props.items[index];
  const requested=moving?.target??target;
  const unavailable=header?.denied||getHoverItemDeniedStatus(props.principal.principal_id,{...requested,number:summary?.number??header?.number});
  const hideSummary=unavailable||previewOnly&&(!moving||dismissBlocked);
  const openedItem=hideSummary?undefined:summary;
  const displayKind=hideSummary?requested.kind:header?.kind??openedItem?.kind??requested.kind;
  const displayNumber=hideSummary?undefined:header?.number??openedItem?.number;
  const displayTitle=hideSummary?undefined:header?.title??openedItem?.title;
  const pageParams=new URLSearchParams(location.search);pageParams.set('detail','page');
  const pageLink=switchPending&&switchState?itemLink(switchState.target,'?'+pageParams):location.pathname+'?'+pageParams;
  // Keep the overlay & toolbar persistent across prev/next while each requested item owns fresh controllers.
  const surface=<DisabledReasonContext.Provider value={pendingOperation?readOnlyCopy('pending').reason:null}>
    <div className="detail-navigation" data-toast-avoid="top" ref={navRef}>
      <div className="detail-breadcrumb" data-tip={displayTitle}><Ticket size={17}/><span>{displayKind==='ticket'?'工单':'事项'}</span><span className="breadcrumb-slash">/</span><span>{displayNumber??'读取中'}</span><span className="ds-detail-toolbar-slot" ref={setBreadcrumbSlot}/></div>
      <div className="detail-toolbar-actions">
        <span className="ds-presence-capsule-slot" ref={setPresenceTarget}/>
        {!props.fullPage?<><HButton {...prevIntent} className="icon-button detail-previous" aria-label="上一项" title="上一项（已加载范围）" isDisabled={!previous||dismissBlocked} onClick={()=>move('prev')} tone="ghost"><ChevronUp size={17}/></HButton><span className="ds-detail-position" aria-label="已加载范围中的位置">{index>=0?index+1:'—'} / {props.items.length}</span><HButton {...nextIntent} className="icon-button detail-next" aria-label="下一项" title="下一项（已加载范围）" isDisabled={!next||dismissBlocked} onClick={()=>move('next')} tone="ghost"><ChevronDown size={17}/></HButton><span className="ds-detail-toolbar-divider" aria-hidden="true"/><Link className="icon-button" aria-label="展开完整页面" data-tip="展开完整页面" onClick={event=>{if(dismissBlocked)event.preventDefault();}} to={pageLink} state={location.state} replace><ArrowUpRight size={18}/></Link></>:null}
        <span className="ds-detail-toolbar-slot" data-reserve-follow={props.principal.workbench_follow_enabled} ref={setToolbarActionsSlot}/>
        <HButton className="icon-button" aria-label="关闭详情" title="返回工作台" isDisabled={dismissBlocked} onClick={close} tone="ghost">{props.fullPage?<ArrowLeft size={18}/>:<X size={18}/>}</HButton>
      </div>
    </div>
    <div className="ds-detail-body-stage" ref={stageRef}>
      <div className="ds-detail-body-live" ref={liveRef}>
        {previewOnly?<DetailSkeleton preview item={openedItem}/>:<WorkbenchDetailContent key={props.principal.principal_id+':'+target.kind+':'+target.id} principal={props.principal} items={props.items} now={props.now} fullPage={props.fullPage} open={isOpen} kind={target.kind} id={target.id} onNavigationBlocked={reportBlocked} onHeaderMeta={setHeaderMeta} breadcrumbSlot={breadcrumbSlot} presenceTarget={presenceTarget} toolbarActionsSlot={toolbarActionsSlot} activeSwitch={activeSwitch} switchPending={switchPending} holdMenuPlace={Boolean(switchState?.menuShown)} navRef={navRef} showSwitch={showSwitch} onDetailMove={stableMove} onDetailClose={stableClose} detailBlocked={dismissBlocked}/>}
      </div>
    </div>
  </DisabledReasonContext.Provider>;
  return props.fullPage?<article className="detail-page ds-detail" data-toast-host aria-label="事项详情" aria-labelledby="detail-title">{surface}</article>:<Drawer isOpen={isOpen} dismissBlocked={dismissBlocked} onClose={close} onExited={handleDrawerExited}>{surface}</Drawer>;
}

function WorkbenchDetailContent({principal,items,now,fullPage,open,kind,id,onNavigationBlocked,onHeaderMeta,breadcrumbSlot,presenceTarget,toolbarActionsSlot,activeSwitch,switchPending,holdMenuPlace,navRef,showSwitch,onDetailMove,onDetailClose,detailBlocked}:{principal:Principal;items:WorkbenchCard[];now:number;fullPage:boolean;open:boolean;kind:string;id:string;onNavigationBlocked:(blocked:boolean)=>void;onHeaderMeta:(meta:HeaderMeta)=>void;breadcrumbSlot:HTMLElement|null;presenceTarget:HTMLElement|null;toolbarActionsSlot:HTMLElement|null;activeSwitch:SwitchState|null;switchPending:boolean;holdMenuPlace:boolean;navRef:RefObject<HTMLDivElement|null>;showSwitch:(step:SwitchState,ready:boolean)=>void;onDetailMove:(direction:'prev'|'next')=>void;onDetailClose:()=>void;detailBlocked:boolean}){
  const pendingOperation=useReadOnlyOperation();
  const [readOnlyActionTarget,setReadOnlyActionTarget]=useState<HTMLDivElement|null>(null);
  const [tab,setTab]=useState('activity'),[copied,setCopied]=useState(false),[attachmentCount,setAttachmentCount]=useState<number|null>(null),[conversationCount,setConversationCount]=useState<number|null>(null),[reviewReadState,setReviewReadState]=useState<StepReadState>('pending');
  const [internalNoteBlocked,setInternalNoteBlocked]=useState(false),[groupBlocked,setGroupBlocked]=useState(false),[handlingBlocked,setHandlingBlocked]=useState(false),[reviewBlocked,setReviewBlocked]=useState(false),[completionBlocked,setCompletionBlocked]=useState(false),[assignmentBlocked,setAssignmentBlocked]=useState(false),[takeoverBlocked,setTakeoverBlocked]=useState(false),[takeoverCompletionBlocked,setTakeoverCompletionBlocked]=useState(false),[unassignBlocked,setUnassignBlocked]=useState(false),[returnBlocked,setReturnBlocked]=useState(false),[waitingBlocked,setWaitingBlocked]=useState(false);
  const [reopenBlocked,setReopenBlocked]=useState(false),[followUpBlocked,setFollowUpBlocked]=useState(false),[itemFollowBlocked,setItemFollowBlocked]=useState(false),[supplementBlocked,setSupplementBlocked]=useState(false);
  const [urgencyTarget,setUrgencyTarget]=useState<HTMLDivElement|null>(null);
  const [noteActionsTarget,setNoteActionsTarget]=useState<HTMLDivElement|null>(null),[menuActionsTarget,setMenuActionsTarget]=useState<HTMLDivElement|null>(null);
  const [webReportBlocked,setWebReportBlocked]=useState(false),[completionOpen,setCompletionOpen]=useState(false),[mediaOpen,setMediaOpen]=useState(false);
  const blockers={note:internalNoteBlocked,group:groupBlocked,handling:handlingBlocked,review:reviewBlocked,completion:completionBlocked,assignment:assignmentBlocked,takeover:takeoverBlocked,takeoverCompletion:takeoverCompletionBlocked,unassign:unassignBlocked,returnToDispatch:returnBlocked,waiting:waitingBlocked,reopen:reopenBlocked,followUp:followUpBlocked,follow:itemFollowBlocked,supplement:supplementBlocked,webReport:webReportBlocked};
  const blockedByOther=(purpose:keyof typeof blockers)=>Object.entries(blockers).some(([name,value])=>name!==purpose&&value);
  const otherCommandsBlocked=blockedByOther('webReport'),commandsBlocked=Object.values(blockers).some(Boolean);
  useEffect(()=>{onNavigationBlocked(commandsBlocked);return()=>onNavigationBlocked(false);},[commandsBlocked,onNavigationBlocked]);
  const location=useLocation(),pageHeading=useRef<HTMLHeadingElement>(null);
  const routeState:unknown=location.state;
  const route=routeState&&typeof routeState==='object'?routeState as Record<string,unknown>:null;
  const parsedBoardIntent=readBoardIntent(route?.boardActionIntent);
  // This is the existing presentation intent, not current authority to submit.
  // Closing T42 cannot discard an already-open original command's protection.
  const boardIntent=parsedBoardIntent?.kind===kind&&parsedBoardIntent.id===id?parsedBoardIntent:null;
  const selectors=['.ticket-self-handling','.ticket-conversation-handling','.ticket-takeover','.ticket-completion','.ticket-takeover-completion','.ticket-reopen','[data-review-workspace]'];
  const boardSelector=typeof route?.boardActionSelector==='string'&&selectors.includes(route.boardActionSelector)?route.boardActionSelector:'';
  const boardMode=Boolean(boardIntent&&boardSelector),[cancelledBoardIntent,setCancelledBoardIntent]=useState<string|null>(null),boardIntentKey=boardIntent?JSON.stringify(boardIntent):'';
  const result=useInfiniteQuery(detailOptions(principal.principal_id,kind,id));
  const activityRoot=useRef<HTMLDivElement>(null);
  useDeniedItemsRevision();
  const summary=items.find(item=>item.kind===kind&&item.id===id);
  // A hover response may arrive after the board moved this ticket. Only
  // fence the conflicting cache entry present on open. Later board changes
  // must not unmount an active editor, and a failed read cannot grant actions.
  const [conflictingRead]=useState(()=>{
    const cached=result.data?.pages[0]?.item;
    return summary?.kind==='ticket'&&cached?.kind==='ticket'&&cached.id===summary.id&&cached.status!==summary.status
      ?result.dataUpdatedAt:null;
  });
  const awaitingRefresh=conflictingRead===result.dataUpdatedAt&&(!result.isFetchedAfterMount||result.isError);
  const pendingDetail=result.isPending||(awaitingRefresh&&!result.isError);
  const loading=useDelayedLoading(pendingDetail);
  const status=result.error instanceof ApiError?result.error.status:null;
  const fenced=getHoverItemDeniedStatus(principal.principal_id,{kind,id,number:summary?.number});
  const denied=status===403||fenced===403;
  const unavailable=denied||status===404||fenced===404;
  const openedItem=unavailable?undefined:summary;
  const detail=unavailable||awaitingRefresh?undefined:result.data?.pages[0];
  const records=detail?result.data?.pages.flatMap(p=>p.records)??[]:[];
  const firstPageRecordIds=useMemo(()=>detail?new Set(detail.records.map(record=>record.id)):undefined,[detail]);
  // Card 34B: the take-over and hand-over facts enrich the matching timeline events instead of a card of their own.
  // It reads only while the detail itself is readable, as the former card did by being mounted inside it.
  const assignments=useAssignmentHistory(detail?.item.id??id,principal,detail?.item.kind==='ticket'&&Boolean(principal.assignment_history_enabled)&&result.isSuccess&&!result.isError);
  // Observe the original permission queries; these do not infer action eligibility.
  const boardTicket=open&&kind==='ticket'&&pendingDetail&&isWorkerAccount(principal)&&Boolean(openedItem);
  const commandRead=useQuery({queryKey:['ticket-command-context',principal.principal_id,detail?.item.id??id],queryFn:({signal})=>api.ticketCommandContext(detail?.item.id??id,signal),enabled:detail?.item.kind==='ticket'||boardTicket});
  const scheduleRead=useQuery({queryKey:['ticket-follow-up-schedule',principal.principal_id,detail?.item.id??id],queryFn:({signal})=>followUpApi.view(detail?.item.id??id,signal),enabled:false});
  const states:StepReadState[]=[];
  if(detail?.item.kind==='ticket')states.push(commandRead.isPending?'pending':commandRead.isError?'unknown':'ready');
  if(detail?.item.kind==='ticket'&&principal.follow_up_schedules_enabled)states.push(scheduleRead.isPending?'pending':scheduleRead.isError?'unknown':'ready');
  if(principal.manual_review_enabled&&(kind==='review'||Boolean(detail?.review_refs?.length)))states.push(reviewReadState);
  const stepReadState:StepReadState=states.includes('pending')?'pending':states.includes('unknown')?'unknown':'ready';
  const targetKey=kind+':'+id;
  useLayoutEffect(()=>{
    onHeaderMeta({targetKey,denied:unavailable,...(detail?{kind:detail.item.kind,number:detail.item.number,title:detail.item.title}:{})});
  },[onHeaderMeta,targetKey,unavailable,detail?.item.kind,detail?.item.number,detail?.item.title]);
  // Re-reading an open item must not take focus from an editor or move its target.
  // Button-driven prev/next keeps focus on the pressed navigation button only while it stays the active,
  // connected, enabled element inside the drawer; otherwise fall back to focusing the new item's heading.
  // A quick reversal can finish on the original item without remounting it.
  const switchSeq=activeSwitch?.seq??-1;
  const detailPresent=Boolean(detail),activeSwitchRef=useRef(activeSwitch),switchPendingRef=useRef(switchPending);
  activeSwitchRef.current=activeSwitch;switchPendingRef.current=switchPending;
  useLayoutEffect(()=>{
    if(fullPage||!open||!detailPresent||loading.visible||switchPendingRef.current)return;
    const switched=activeSwitchRef.current;
    const navButton=switched?.byButton?navRef.current?.querySelector<HTMLButtonElement>(switched.direction==='prev'?'.detail-previous':'.detail-next')??null:null;
    const keepNavFocus=Boolean(
      navButton&&
      navButton.isConnected&&
      !navButton.disabled&&
      !navButton.matches(':disabled')&&
      navButton.getAttribute('aria-disabled')!=='true'&&
      document.activeElement===navButton&&
      navButton.closest('.detail-dialog')?.contains(document.activeElement),
    );
    if(!keepNavFocus)pageHeading.current?.focus({preventScroll:true});
  },[fullPage,open,detailPresent,loading.visible,navRef,kind,id,switchSeq]);
  useEffect(()=>{if(fullPage&&detailPresent&&!loading.visible)pageHeading.current?.focus();},[fullPage,detailPresent,loading.visible,kind,id]);
  // C1 full-page detail fade via WAAPI so effect.getTiming() carries --dur-fast and --ease-standard.
  useLayoutEffect(()=>{
    if(!fullPage||!open||!detailPresent||loading.visible)return;
    const view=activityRoot.current;if(!view)return;
    return startFullPageDetailEnter(view);
  },[fullPage,open,detailPresent,loading.visible,kind,id]);
  // Reset scroll to top once per item and play the C2 body enter transition once content is ready for a switched item.
  const errorWithoutDetail=Boolean(result.isError&&!detail),scrolledTopRef=useRef(false);
  // A switched-to item keeps the 「更多工单操作」 box (invisible while empty) until its own reads settle and its
  // portalled actions have had a frame to mount; an item whose settled menu is empty then drops it as on a direct open.
  const actionsReady=(detailPresent&&!loading.visible&&stepReadState!=='pending')||errorWithoutDetail;
  const [menuPlaceReleased,setMenuPlaceReleased]=useState(false);
  useEffect(()=>{
    if(!holdMenuPlace||!actionsReady||menuPlaceReleased)return;
    const frame=requestAnimationFrame(()=>setMenuPlaceReleased(true));
    return()=>cancelAnimationFrame(frame);
  },[holdMenuPlace,actionsReady,menuPlaceReleased]);
  useLayoutEffect(()=>{
    if(!open||fullPage||loading.visible)return;
    if(!scrolledTopRef.current){
      const body=activityRoot.current?.querySelector<HTMLElement>('.detail-body');
      if(body){body.scrollTop=0;scrolledTopRef.current=true;}
    }
  },[open,fullPage,loading.visible,detailPresent]);
  const hasPlaceholder=loading.visible||Boolean(pendingDetail&&openedItem);
  const switchReady=hasPlaceholder||detailPresent||errorWithoutDetail;
  useLayoutEffect(()=>{
    if(open&&!fullPage&&activeSwitch)showSwitch(activeSwitch,switchReady);
  },[open,fullPage,switchReady,activeSwitch,showSwitch]);
  const heat=detail?cardHeat(detail.item,now):null;
  // Card 29 D1/D2: a dismissed item is gray 「已关闭」, not the completed stage, and its next step is the neutral restore card.
  const dismissed=detail?.item.closure?.kind==='DISMISSED'?detail.item.closure:null,dismissedOriginal=externalTicketNumber(dismissed?.duplicate_of?.display_no);
  const restoreRecovery=useItemUndoRecovery(principal.principal_id,'restore',detail?.item,detail?.requested_item);
  const actions=commandRead.data?.allowed_actions??[];
  const detailItem=denied?undefined:(detail?.item??openedItem);
  const resolvedDetailReady=Boolean(detail&&result.isSuccess&&!result.isError);
  const resolvedCommandReady=detail?.item.kind==='ticket'
    ?commandRead.status==='success'&&commandRead.fetchStatus==='idle'&&Boolean(commandRead.data)
    :Boolean(detail);
  const resolvedCommandError=detail?.item.kind==='ticket'
    ?(commandRead.status==='error'&&commandRead.fetchStatus!=='fetching')||(result.status==='error'&&result.fetchStatus!=='fetching')
    :result.status==='error'&&result.fetchStatus!=='fetching';
  useEffect(()=>{
    if(!open){setDetailKeyboardBridge(null);return;}
    setDetailKeyboardBridge({
      open:true,
      fullPage,
      kind,
      id,
      item:detailItem??null,
      detailReady:resolvedDetailReady,
      allowedActions:commandRead.data?.allowed_actions??null,
      commandReady:resolvedCommandReady,
      commandError:resolvedCommandError,
      blocked:detailBlocked||commandsBlocked,
      move:onDetailMove,
      close:onDetailClose,
    });
  },[open,fullPage,kind,id,detailItem,resolvedDetailReady,commandRead.data?.allowed_actions,resolvedCommandReady,resolvedCommandError,detailBlocked,commandsBlocked,onDetailMove,onDetailClose]);
  useEffect(()=>()=>{setDetailKeyboardBridge(null);},[]);
  useEffect(()=>{
    if(result.isError||(detail&&detail.item.kind!=='ticket'))clearPendingDetailIntentFor(kind,id);
  },[result.isError,detail,kind,id]);
  useEffect(()=>()=>clearPendingDetailIntentFor(kind,id),[kind,id]);
  // These are the existing caller-only HANDLING fact and original action admission, never a display-name identity comparison.
  const assignedName=detail?.item.column==='active'&&detail.item.attention&&!detail.item.attention.related_reasons.includes('HANDLING')&&commandRead.isSuccess&&!actions.includes('complete')?detail.item.assignee_name??undefined:undefined;
  const readonly=readOnlyReason({denied,assignedName,completed:detail?.item.status==='COMPLETED',dismissed:Boolean(dismissed),pending:pendingOperation});
  const readonlyText=readonly?readOnlyCopy(readonly,assignedName).reason:'';
  const noteUnavailable=Boolean(detail?.item.kind==='ticket'&&commandRead.isSuccess&&!actions.includes('add-note')&&!pendingOperation);
  const [confirmation,setConfirmation]=useState<HTMLButtonElement|null>(null);
  useEffect(()=>{
    if(!pendingOperation)return;
    const root=activityRoot.current;if(!root)return;
    const update=()=>setConfirmation(Array.from(root.querySelectorAll<HTMLButtonElement>('button[data-action]')).find(button=>button.textContent?.trim()==='核对结果'&&button.checkVisibility())??null);
    update();const observer=new MutationObserver(update);observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','disabled','aria-disabled']});return()=>observer.disconnect();
  },[pendingOperation]);
  const confirmOriginal=()=>confirmation?.click();
  const copyKeys=shortcutKeys('copy-number');
  // Reserve presentation slots only. Each real action still owns its existing authorization and recovery checks.
  const noteMenuSlot=detail?.item.kind==='ticket'&&principal.internal_notes_enabled;
  const unassignMenuSlot=detail?.item.kind==='ticket'&&principal.ticket_unassign_enabled&&(principal.ticket_unassign_draft_recovery_enabled||principal.roles.some(role=>role==='ADMIN'||role==='DISPATCHER')&&['QUEUED','ACCEPTED'].includes(detail.item.status));
  const noteMenuPreparing=commandRead.isPending||commandRead.isError||actions.includes('add-note');
  const unassignMenuPreparing=commandRead.isPending||actions.includes('unassign');
  const breadcrumbExtras=<>{readonly?<ReadOnlyBadge/>:null}<ShortcutTooltip label={copied?'已复制编号':'复制编号'} keys={copyKeys} placement="bottom" enabled={Boolean(detail||openedItem)}><HButton className="ds-copy-number" tone="ghost" isIconOnly title="" aria-label={copied?'已复制编号':'复制编号'} aria-keyshortcuts={ariaKeyshortcuts('copy-number')} isDisabled={!detail&&!openedItem} onPress={()=>{const number=detail?.item.number??openedItem?.number;if(number)void copyItemNumber(number).then(ok=>setCopied(ok));}}>{copied?<Check size={16}/>:<Copy size={16}/>}</HButton></ShortcutTooltip></>;
  const toolbarExtras=<>{detail?<ItemFollow key={principal.principal_id+':item-follow:'+kind+':'+id} requested={detail.requested_item??{kind:detail.item.kind,id:detail.item.id}} item={detail.item} principal={principal} readReady={open&&result.isSuccess&&!result.isError} onBlockedChange={setItemFollowBlocked}/>:null}<DrawerMoreActions holdPlace={holdMenuPlace&&!menuPlaceReleased}><div className="ticket-notes detail-note-composer ds-note-actions" ref={setNoteActionsTarget}>{noteMenuSlot?<span className="ds-menu-slot" role="status">{noteMenuPreparing?'正在核对可用操作…':'内部备注当前不可用'}</span>:null}</div><div className="detail-menu-actions" ref={setMenuActionsTarget}>{unassignMenuSlot?<span className="ds-menu-slot" role="status">{unassignMenuPreparing?'正在核对撤销派工…':'撤销派工当前不可用'}</span>:null}</div>{detail?<CloseItemButton item={detail.item} principal={principal}/>:null}{principal.source_group_directory_enabled&&principal.roles.includes('ADMIN')&&detail?.item.source_group?<GroupNameEditor tone="secondary" key={principal.principal_id+':'+detail.item.source_group.ref} group={detail.item.source_group} principal={principal} onBlockedChange={setGroupBlocked}/>:null}</DrawerMoreActions>{result.isError&&detail?<StaleRetry onRetry={()=>result.refetch()}/>:null}</>;
  const content=<DetailDialogProvider>
    {breadcrumbSlot?createPortal(breadcrumbExtras,breadcrumbSlot):null}
    {toolbarActionsSlot?createPortal(toolbarExtras,toolbarActionsSlot):null}
    {readonly?<ReadOnlyBar reason={readonly} name={assignedName} action={readonly==='completed'||readonly==='assigned'?<div ref={setReadOnlyActionTarget}/>:readonly==='pending'&&confirmation?<Button size="sm" onPress={confirmOriginal}>重新确认</Button>:undefined}/>:null}
    {hasPlaceholder?<DetailSkeleton item={openedItem} preview={!loading.visible} slow={loading.slow} onRetry={()=>{void result.refetch();}}/>:result.isPending?null:result.isError&&!detail?<ErrorState size="page" titleId="detail-title" heading={fullPage?'h1':'h2'} title="详情没有打开" description={readFailure(result.error)} onRetry={()=>{void result.refetch();}} diagnostics={readDiagnostics(result.error,result.errorUpdatedAt)}/>:detail?<div className="ds-detail-view" ref={activityRoot}><div className="detail-body ds-state-region" data-refreshing={result.isFetching&&!result.isFetchingNextPage?'true':undefined} data-stale={result.isError?'true':undefined}><div className="ds-state-content">
      <header className="detail-heading ds-detail-hero"><TicketCategoryTile service={detail.item.service}/><div><h2 id="detail-title" ref={pageHeading} tabIndex={-1}>{detail.item.title}</h2><div className="ds-detail-state">{dismissed?<span className="ds-status-badge ds-stage-pill ds-dismissed-pill" data-tone="neutral" data-closure-state="dismissed"><CircleX aria-hidden="true"/><span className="ds-status-text">已关闭</span></span>:<DrawerStageGlyph stage={detail.item.column}/>}<span className="ds-drawer-status" data-waiting={detail.item.status==='WAITING_VENDOR'||detail.item.status==='WAITING_REQUESTER'} hidden={Boolean(dismissed)||statusLabels[detail.item.status]===stagePresentation[detail.item.column].label}>{detail.item.status==='WAITING_VENDOR'||detail.item.status==='WAITING_REQUESTER'?<Pause className="ds-drawer-pause-glyph" aria-hidden="true"/>:null}<Status item={detail.item}/></span>{heat?<Tag className="ds-ticket-heat" tone={heat.tone}><Clock3 size={14}/>{heat.label}</Tag>:null}<div className="ds-drawer-urgency" ref={setUrgencyTarget}/><span>报修于 {detail.reported_at?<BeijingTime value={detail.reported_at} now={now}/>: '时间未记录'} · {detail.item.source_label}</span></div></div></header>
      <ActivityPeople principal={principal} target={{kind:detail.item.kind,id:detail.item.id}} root={activityRoot} readReady={open&&result.isSuccess&&!result.isError} capsuleTarget={presenceTarget}/>
      {boardIntent&&boardSelector&&cancelledBoardIntent!==boardIntentKey?<BoardActionNotice intent={boardIntent} selector={boardSelector} currentColumn={result.isSuccess&&!result.isError?detail.item.column:undefined} onCancel={()=>setCancelledBoardIntent(boardIntentKey)}/>:null}
      <NextStep key={principal.principal_id+':steps:'+kind+':'+id} status={detail.item.status} stage={detail.item.column} dismissed={Boolean(dismissed)} summary={dismissed?<><span className="ds-next-step-kicker">已关闭 · 不计入完成数</span><span className="ds-next-step-message" data-closure-summary>{closureReasonText(dismissed)+(dismissedOriginal?' · '+dismissedOriginal:'')}</span></>:<><span className="ds-next-step-message">{nextSummary(detail.item,heat?.label,detail.item.attention?.related_reasons.includes('HANDLING')===true,commandRead.data?.allowed_actions)}</span>{detail.item.follow_up_schedule?<span className="ds-next-step-follow-up"><span className="ds-next-step-separator"> · </span>下次跟进 <BeijingTime value={detail.item.follow_up_schedule.due_at} now={now}/></span>:null}</>} readState={stepReadState} reopenTarget={readonly==='completed'?readOnlyActionTarget:null} takeoverTarget={readonly==='assigned'?readOnlyActionTarget:null} unavailableAction={readonly==='assigned'&&!actions.includes('complete')?<ReadOnlyButton tone="primary" reason={(assignedName??'处理人')+'已接手，只有处理人可以登记完工'}>登记完工</ReadOnlyButton>:undefined}>
      {dismissed||restoreRecovery?.unknown?<StepEntry action="restore" label="恢复">{()=> <RestoreClosedItem item={detail.item} principal={principal} requested={detail.requested_item} inline/>}</StepEntry>:null}
        {detail.item.kind==='ticket'?<>          {principal.ticket_assignment_enabled?<TicketAssignment replyOwners={result.isSuccess?detail.responsibility.conversation_assignees:[]} key={principal.principal_id+':assignment:'+detail.item.id} ticketId={detail.item.id} principal={principal} itemLabel={detail.item.number+' · '+detail.item.title} otherBlocked={blockedByOther('assignment')} onBlockedChange={setAssignmentBlocked}/>:null}
          {principal.ticket_conversation_self_handling_enabled?<TicketConversationHandling boardMode={boardMode} key={principal.principal_id+':conversation-handling:'+detail.item.id} ticketId={detail.item.id} principal={principal} otherBlocked={blockedByOther('handling')} onBlockedChange={setHandlingBlocked}/>:principal.ticket_self_handling_enabled?<TicketSelfHandling boardMode={boardMode} key={principal.principal_id+':handling:'+detail.item.id} ticketId={detail.item.id} principal={principal} otherBlocked={blockedByOther('handling')} onBlockedChange={setHandlingBlocked}/>:null}
          {detail.item.kind==='ticket'&&principal.ticket_staff_completion_enabled&&!boardMode?<TicketCompletion presentation="dialog" onOpenChange={setCompletionOpen} key={principal.principal_id+':completion:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setCompletionBlocked}/>:null}
</>:null}
        <div className="detail-workflows">{detail.item.kind==='ticket'&&principal.ticket_takeover_completion_enabled?<TicketTakeoverCompletion boardMode={boardMode} key={principal.principal_id+':takeover-completion:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setTakeoverCompletionBlocked}/>:null}{detail.item.kind==='ticket'?<TicketWaitingActions key={principal.principal_id+':waiting:'+detail.item.id} ticketId={detail.item.id} principal={principal} otherBlocked={blockedByOther('waiting')} onBlockedChange={setWaitingBlocked}/>:null}{detail.item.kind==='ticket'&&principal.supplement_follow_up_enabled?<SupplementFollowUp records={records} moreRecords={result.hasNextPage} fetchingRecords={result.isFetchingNextPage}
          onEarlier={()=>{void result.fetchNextPage();}} key={principal.principal_id+':supplement:'+detail.item.id} ticketId={detail.item.id} principal={principal} readReady={result.isSuccess&&!result.isError} onBlockedChange={setSupplementBlocked}/>:null}{detail.item.kind==='ticket'&&principal.ticket_staff_completion_enabled&&boardMode?<TicketCompletion boardMode={boardMode} key={principal.principal_id+':completion:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setCompletionBlocked}/>:null}{detail.item.kind==='ticket'?<SharedFollowUp key={principal.principal_id+':follow-up:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setFollowUpBlocked}/>:null}{detail.item.kind==='ticket'?<TicketReopen boardMode={boardMode} key={principal.principal_id+':reopen:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setReopenBlocked}/>:null}{detail.item.kind==='ticket'&&principal.ticket_takeover_enabled?<TicketTakeover boardMode={boardMode} key={principal.principal_id+':takeover:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setTakeoverBlocked}/>:null}{detail.item.kind==='ticket'?<TicketReturnToDispatch key={principal.principal_id+':return-to-dispatch:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setReturnBlocked}/>:null}{detail.item.kind==='ticket'&&principal.ticket_unassign_enabled?<TicketUnassign key={principal.principal_id+':unassign:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setUnassignBlocked} menuTarget={menuActionsTarget}/>:null}{principal.manual_review_enabled?<ReviewWorkspace onReadStateChange={setReviewReadState} expanded={boardMode&&boardSelector==='[data-review-workspace]'} key={'manual-review:'+principal.principal_id+':'+kind+':'+id} principal={principal} item={detail.item} requested={{kind:kind as WorkbenchCard['kind'],id}} refs={detail.review_refs??[]} onBlockedChange={setReviewBlocked}/>:null}</div>
      </NextStep>
      <DetailProperties detail={detail} principal={principal}/>
      <ClosureHistory item={detail.item} principal={principal} revision={detail.item.updated_at+':'+(records.find(record=>['DISMISSED'].includes(record.old_status??'')||['DISMISSED'].includes(record.new_status??''))?.id??'')}/>
      <DrawerTabs value={tab} onChange={setTab} attachments={attachmentCount} conversations={conversationCount}/>
      <div role="tabpanel" id="detail-tab-activity" aria-labelledby="detail-tab-trigger-activity" hidden={tab!=='activity'}>


      {detail.description||records.length||assignments.failed||result.hasNextPage?<ActivityTimeline description={detail.description} key={principal.principal_id+':activity:'+detail.item.kind+':'+detail.item.id} records={records} firstPageRecordIds={firstPageRecordIds} principal={principal} item={detail.item} active={tab==='activity'&&!completionOpen&&!mediaOpen} now={now} assignments={assignments.byEvent}>
        {assignments.failed?<ErrorState title="接单与转交记录没有读出来" onRetry={assignments.retry}/>:null}
        {result.hasNextPage?<Button tone="secondary" data-action="view-earlier-records" isDisabled={result.isFetchingNextPage} onPress={()=>{void result.fetchNextPage();}}>显示更早的记录</Button>:null}
      </ActivityTimeline>:null}
      {detail.item.kind==='ticket'&&principal.ticket_round_notifications_enabled?<TicketRoundNotifications key={principal.principal_id+':round-notifications:'+detail.item.id} ticketId={detail.item.id} principalId={principal.principal_id} readReady={result.isSuccess&&!result.isError} requested={detail.requested_item??{kind:detail.item.kind,id:detail.item.id}}/>:null}
      </div>
      <div role="tabpanel" id="detail-tab-attachments" aria-labelledby="detail-tab-trigger-attachments" hidden={tab!=='attachments'}>      <ReportMaterialsSection key={principal.principal_id+':materials:'+detail.item.kind+':'+detail.item.id} principal={principal} kind={detail.item.kind} id={detail.item.id} requested={detail.requested_item??{kind:detail.item.kind,id:detail.item.id}} readReady={result.isSuccess&&!result.isError} reporterName={detail.item.reporter_name} otherBlocked={otherCommandsBlocked} onBlockedChange={setWebReportBlocked} onCountChange={setAttachmentCount} onMediaOpenChange={setMediaOpen} urgencyTarget={urgencyTarget}/></div>
      <div className="workflow-support" role="tabpanel" id="detail-tab-conversations" aria-labelledby="detail-tab-trigger-conversations" hidden={tab!=='conversations'}><ItemConversations principal={principal} kind={detail.item.kind} id={detail.item.id} onCountChange={setConversationCount}/></div>
      </div></div><div className="ds-detail-footer" data-toast-avoid="bottom">{detail.item.kind==='ticket'&&principal.internal_notes_enabled?<>{noteUnavailable?<ReadOnlyNote reason={readonlyText||'当前没有内部备注写入权限'}/>:null}<div hidden={noteUnavailable}><TicketNotes actionsTarget={noteActionsTarget} key={principal.principal_id+':internal-note:'+detail.item.id} ticketId={detail.item.id} principal={principal} onBlockedChange={setInternalNoteBlocked}/></div></>:null}</div>
    </div>:null}
  </DetailDialogProvider>;
  return content;
}
