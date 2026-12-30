import {isCancelledError,type QueryClient} from '@tanstack/react-query';
import type {Principal,WorkbenchCard} from '../api/client';
import type {ContactChatItem,ConversationChatEntry,ConversationInboxPage} from '../../../../contracts/workbench_conversation_inbox_contracts';
import {ApiError,advanceWorkbenchAuthorizationEpoch} from '../api/client';
import {useUiStore} from './ui-store';
import {purgeDrafts} from '../features/drafts/encrypted-drafts';
import {closeDesktopSession} from '../desktop/host';
import {clearWorkbenchToasts} from './ToastFeedback';
import {clearSelfWrites} from '../design/motion/self-write';
import {markHoverItemDenied,resetHoverCardSessionState} from '../features/hover-cards/denied-items';
import {clearItemOptimisticState,clearOptimisticState} from '../features/optimistic/store';
import {clearCommandRecovery,clearItemCommandRecovery} from '../features/optimistic/command-recovery';

let expiredSessionCleanup:Promise<void>|undefined;
export function waitForExpiredSessionCleanup(){return expiredSessionCleanup??Promise.resolve();}

function findCachedItemNumber(client:QueryClient,principal:string,kind:string,id:string):string|null{
  const lowerId=id.toLowerCase();
  for(const query of client.getQueryCache().findAll({predicate:entry=>entry.queryKey[1]===principal})){
    const data=query.state.data as Record<string,unknown>|undefined;
    if(!data||typeof data!=='object')continue;
    if(query.queryKey[0]==='detail'&&query.queryKey[2]===kind&&query.queryKey[3]===id){
      const item=data.item as {number?:unknown}|undefined;
      if(typeof item?.number==='string'&&item.number.trim())return item.number.trim();
    }
    if(query.queryKey[0]==='board'&&Array.isArray(data.pages)){
      for(const page of data.pages as Array<{items?:Array<{kind?:unknown;id?:unknown;number?:unknown}>}>){
        for(const item of page.items??[]){
          if(item.kind===kind&&typeof item.id==='string'&&item.id.toLowerCase()===lowerId&&typeof item.number==='string'&&item.number.trim())return item.number.trim();
        }
      }
    }
    if(query.queryKey[0]==='ticket-hover-search'&&Array.isArray(data.items)){
      for(const item of data.items as Array<{kind?:unknown;id?:unknown;number?:unknown}>){
        if(item.kind===kind&&typeof item.id==='string'&&item.id.toLowerCase()===lowerId&&typeof item.number==='string'&&item.number.trim())return item.number.trim();
      }
    }
  }
  return null;
}

export function conversationAnchorOnly(entry:ConversationChatEntry,topic:string|null){
  const items:ContactChatItem[]=[];
  const anchor={...entry};delete anchor.participant_sex;
  return {entry:anchor,topic,items,topics:[],deliveries:[],hasMore:false,deliveryLimited:false,topicsEnabled:false};
}

export async function clearItemView(client:QueryClient,principal:unknown,kind:unknown,id:unknown,error:ApiError){
  if(typeof principal==='string'&&typeof kind==='string'&&typeof id==='string'){
    const cachedNumber=findCachedItemNumber(client,principal,kind,id);
    markHoverItemDenied(principal,kind,id,error.status===404?404:403,cachedNumber);
  }
  clearItemCommandRecovery(principal,kind,id);
  clearItemOptimisticState(principal,kind,id);
  const matches=(key:readonly unknown[])=>key[1]===principal&&(((key[0]==='actor-avatar'||key[0]==='reporter-profile'||key[0]==='reporter-contact'||key[0]==='web-report'||key[0]==='reminder-locate'||key[0]==='detail'||key[0]==='attachments'||key[0]==='item-conversations'||key[0]==='personal-read-position'||key[0]==='personal-read-command')&&key[2]===kind&&key[3]===id)||(kind==='ticket'&&['ticket-assignment-history','ticket-round-notifications','ticket-command-context','ticket-related-conversations','ticket-unassign-targets','ticket-takeover-targets','ticket-takeover-completion-targets','ticket-takeover-completion-selection','ticket-return-to-dispatch-targets','ticket-follow-up-schedule','ticket-follow-up-ack','ticket-supplement-follow-up'].includes(String(key[0]))&&key[2]===id)||(key[0]==='manual-review'&&(key[2]===kind&&key[3]===id||kind==='review'&&key[4]===id))||(kind==='conversation'&&['conversation-view','conversation-eligible','conversation-chat','conversation-related'].includes(String(key[0]))&&key[2]===id));
  const board=(key:readonly unknown[])=>key[0]==='board'&&key[1]===principal&&(kind==='ticket'||kind==='review');
  // The board and its search results can outlive the detail that lost access.
  // Cancel a pre-denial page before it can clear the item's denial on arrival.
  await client.cancelQueries({predicate:query=>matches(query.queryKey)||board(query.queryKey)||(query.queryKey[0]==='ticket-hover-search'&&query.queryKey[1]===principal)},{revert:false});
  for(const query of client.getQueryCache().findAll({predicate:query=>board(query.queryKey)})){
    const data=query.state.data as {pages:{items:WorkbenchCard[]}[]}|undefined;
    const affected=(item:WorkbenchCard)=>item.kind===kind&&item.id===id&&item.reporter_sex;
    if(!data?.pages?.some(page=>page.items.some(affected)))continue;
    query.setState({data:{...data,pages:data.pages.map(page=>({...page,items:page.items.map(item=>{
      if(!affected(item))return item;
      const copy={...item};delete copy.reporter_sex;return copy;
    })}))}});
  }
  client.removeQueries({queryKey:['ticket-hover-search',principal]});
  for(const query of client.getQueryCache().findAll({predicate:query=>matches(query.queryKey)})){
    if(query.queryKey[0]==='personal-read-command'){
      client.removeQueries({queryKey:query.queryKey,exact:true});
      continue;
    }
    const {status,data,error:currentError}=query.state;
    // Keep an equal denial's identity so effects watching query.error don't repeat
    // clearItemAuthorization -> purgeDrafts -> subscriber -> clearItemView.
    // A changed status must reach WorkbenchDetail, whose board-card fallback distinguishes 403 from 404.
    if(status==='error'&&data===undefined&&currentError instanceof ApiError&&(currentError.status===403||currentError.status===404)&&currentError.status===error.status)continue;
    query.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});
  }
  for(const mutation of client.getMutationCache().findAll({predicate:mutation=>{
    const key=mutation.options.mutationKey;
    if(!key)return false;
    return key[1]===principal&&((kind==='ticket'&&key[2]===id&&['ticket-internal-note','ticket-self-handling','ticket-completion','ticket-unassign','ticket-unassign-ack','ticket-takeover','ticket-takeover-ack','ticket-takeover-completion','ticket-takeover-completion-ack','ticket-return-to-dispatch','ticket-return-to-dispatch-ack'].includes(String(key[0])))||(key[0]==='attachment-download'&&key[2]===kind&&key[3]===id)||(key[0]==='manual-review-command'&&(key[2]===kind&&key[3]===id||kind==='review'&&key[4]===id)));
  }}))client.getMutationCache().remove(mutation);
  void client.invalidateQueries({queryKey:['board',principal],refetchType:'active'});
  if(kind==='ticket'){
    // A contact page intentionally omits its originating ticket ID. Drop any
    // cached icon evidence and fence late reads without dropping live editors.
    const conversations=(key:readonly unknown[])=>key[1]===principal&&(key[0]==='conversation-chat'||key[0]==='conversation-inbox');
    const scope={predicate:(query:{queryKey:readonly unknown[]})=>conversations(query.queryKey)};
    await client.cancelQueries(scope,{revert:false});
    for(const query of client.getQueryCache().findAll(scope)){
      if(!query.state.data)continue;
      if(query.queryKey[0]==='conversation-inbox'){
        const page=query.state.data as ConversationInboxPage;
        query.setState({data:{...page,items:page.items.map(item=>{const copy={...item};delete copy.participant_sex;return copy;})}});
      }else{
        const chat=query.state.data as {entry:ConversationChatEntry};
        const entry={...chat.entry};delete entry.participant_sex;
        query.setState({data:{...chat,entry}});
      }
    }
    void client.invalidateQueries({...scope,refetchType:'active'});
  }
  if(kind==='conversation'){
    const aggregate=(key:readonly unknown[])=>key[1]===principal&&(['conversations','item-conversations','conversation-inbox','conversation-related'].includes(String(key[0]))||key[0]==='conversation-chat'&&key[2]!==id);
    await client.cancelQueries({predicate:q=>aggregate(q.queryKey)},{revert:false});
    for(const query of client.getQueryCache().findAll({predicate:q=>aggregate(q.queryKey)})){
      // A revocation can also arrive via the draft subscription after a reread.
      // Discard every cross-window field, retaining only the other window's
      // own entry so an in-flight draft save is not interrupted by unmounting.
      if(query.queryKey[0]==='conversation-chat'&&query.state.data&&
        (query.state.status==='success'||isCancelledError(query.state.error))){
        const chat=query.state.data as {entry:ConversationChatEntry;topic:string|null;deniedSession:string|null};
        if(chat.deniedSession===id)continue; // Already stripped on the delivery denial.
        if(chat.entry.session.session_id===query.queryKey[2]){
          query.setState({data:{...conversationAnchorOnly(chat.entry,chat.topic),deniedSession:null,denial:null},dataUpdatedAt:0});
          continue;
        }
      }
      query.setState({data:undefined,dataUpdatedAt:0,error:null,status:'pending',fetchStatus:'idle'});
    }
    void client.invalidateQueries({predicate:q=>aggregate(q.queryKey)&&q.isActive(),refetchType:'active'});
  }
}
export async function clearSupplementView(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){
  const matches=(key:readonly unknown[])=>(key[0]==='ticket-supplement-follow-up'||key[0]==='supplement-reply-sessions')&&key[1]===principal&&key[2]===ticketId;
  await client.cancelQueries({predicate:query=>matches(query.queryKey)},{revert:false});
  for(const query of client.getQueryCache().findAll({predicate:query=>matches(query.queryKey)}))query.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});
}
export async function clearSupplementAuthorization(client:QueryClient,principal:string,ticketId:string,error:ApiError){
  await clearSupplementView(client,principal,ticketId,error);
  await Promise.all(['supplement-disposition','supplement-reply'].map(purpose=>purgeDrafts({principal,kind:'ticket',id:ticketId,purpose,reason:'revoked'},{preserveOperations:true}).catch(()=>{})));
}
export function clearTicketView(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){return clearItemView(client,principal,'ticket',ticketId,error);}
export async function clearTicketTakeoverView(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){
  const matches=(key:readonly unknown[])=>key[0]==='ticket-takeover-targets'&&key[1]===principal&&key[2]===ticketId;
  await client.cancelQueries({predicate:query=>matches(query.queryKey)},{revert:false});
  for(const query of client.getQueryCache().findAll({predicate:query=>matches(query.queryKey)}))query.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});
  for(const mutation of client.getMutationCache().findAll({predicate:mutation=>{const key=mutation.options.mutationKey;return Boolean(key&&key[1]===principal&&key[2]===ticketId&&['ticket-takeover','ticket-takeover-ack'].includes(String(key[0])));}}))client.getMutationCache().remove(mutation);
}
export async function clearTicketUnassignView(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){
  const queries=(key:readonly unknown[])=>key[0]==='ticket-unassign-targets'&&key[1]===principal&&key[2]===ticketId;
  await client.cancelQueries({predicate:query=>queries(query.queryKey)},{revert:false});
  for(const query of client.getQueryCache().findAll({predicate:query=>queries(query.queryKey)}))query.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});
  for(const mutation of client.getMutationCache().findAll({predicate:mutation=>{const key=mutation.options.mutationKey;return Boolean(key&&key[1]===principal&&key[2]===ticketId&&['ticket-unassign','ticket-unassign-ack'].includes(String(key[0])));}}))client.getMutationCache().remove(mutation);
}
export async function clearTicketReturnView(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){
  const queries=(key:readonly unknown[])=>key[0]==='ticket-return-to-dispatch-targets'&&key[1]===principal&&key[2]===ticketId;
  await client.cancelQueries({predicate:query=>queries(query.queryKey)},{revert:false});
  for(const query of client.getQueryCache().findAll({predicate:query=>queries(query.queryKey)}))query.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});
  for(const mutation of client.getMutationCache().findAll({predicate:mutation=>{const key=mutation.options.mutationKey;return Boolean(key&&key[1]===principal&&key[2]===ticketId&&['ticket-return-to-dispatch','ticket-return-to-dispatch-ack'].includes(String(key[0])));}}))client.getMutationCache().remove(mutation);
}
export async function clearItemAuthorization(client:QueryClient,principal:unknown,kind:unknown,id:unknown,error:ApiError){
  const reviews=client.getQueryCache().findAll({predicate:query=>query.queryKey[0]==='manual-review'&&query.queryKey[1]===principal&&query.queryKey[2]===kind&&query.queryKey[3]===id}).map(query=>query.queryKey[4]);
  await clearItemView(client,principal,kind,id,error);
  if(typeof principal==='string'&&typeof id==='string'&&(kind==='ticket'||kind==='review'||kind==='intake'||kind==='conversation'))await purgeDrafts({principal,kind,id,reason:'revoked'}).catch(()=>{});
  if(typeof principal==='string')for(const reviewId of reviews)if(typeof reviewId==='string')await purgeDrafts({principal,kind:'review',id:reviewId,purpose:'manual-review',reason:'revoked'}).catch(()=>{});
}
export async function clearReviewAuthorization(client:QueryClient,principal:string,reviewId:string,item:{kind:'ticket'|'review'|'intake';id:string},error:ApiError){
  await clearItemView(client,principal,'review',reviewId,error);
  await clearItemView(client,principal,item.kind,item.id,error);
  await purgeDrafts({principal,kind:'review',id:reviewId,purpose:'manual-review',reason:'revoked'}).catch(()=>{});
}
export function clearTicketAuthorization(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){return clearItemAuthorization(client,principal,'ticket',ticketId,error);}
export function clearSessionView(client:QueryClient,status:401|403|undefined,notice?:string){
  clearCommandRecovery();
  clearOptimisticState();
  clearSelfWrites();
  clearWorkbenchToasts();
  resetHoverCardSessionState();
  closeDesktopSession();
  advanceWorkbenchAuthorizationEpoch();
  if(status)useUiStore.getState().failSession(status);else useUiStore.getState().closeSession(notice??'登录已过期，请重新登录。');
  void client.cancelQueries();client.clear();
}
type SessionEnd='revoked'|'logout'|'logout-unknown';

// The opaque login reference isolates successive logins by the same employee.
// The channel is independent of draft recovery and IndexedDB availability.
function sessionChannel(ref:string):BroadcastChannel|undefined{
  try{return new BroadcastChannel('workbench-session-end-v1:'+ref);}catch{return undefined;}
}

export function listenForSessionEnd(client:QueryClient,ref:string|null|undefined){
  if(!ref)return;
  const channel=sessionChannel(ref);if(!channel)return;
  channel.onmessage=({data}:MessageEvent<unknown>)=>{
    if(client.getQueryData<Principal>(['session'])?.login_ref!==ref)return;
    if(data==='logout')clearSessionView(client,undefined,'已退出登录。');
    else if(data==='logout-unknown')clearSessionView(client,undefined,'退出结果未确认，请重新登录。');
    else if(data==='expired')clearSessionView(client,401);
    else if(data==='revoked')clearSessionView(client,undefined,'登录已过期，请重新登录。');
  };
  return ()=>channel.close();
}

function publishSessionEnd(ref:string,reason:SessionEnd|'expired'){
  const channel=sessionChannel(ref);if(!channel)return;
  try{channel.postMessage(reason);}catch{/* A failed broadcast cannot prevent local cleanup. */}finally{channel.close();}
}

export function clearSessionAuthorization(client:QueryClient,principal:unknown,status:401|403|undefined,reason:SessionEnd,notice?:string,originLogin?:string|null):Promise<void>{
  const expired=status===401&&reason==='revoked';
  if(expired&&expiredSessionCleanup)return expiredSessionCleanup;
  const active=client.getQueryData<Principal>(['session']);
  const ref=active&&active.principal_id===principal?active.login_ref:null;
  if(originLogin&&originLogin!==ref){
    // A late logout result belongs to the initiating login, even after a same-employee sign-in.
    publishSessionEnd(originLogin,reason);
    return Promise.resolve();
  }
  const cleanup=(async()=>{
    clearSessionView(client,status,notice?'正在退出…':undefined);
    if(ref)publishSessionEnd(ref,expired?'expired':reason);
    // Codex review: a sign-out notice states the server's result; the local draft state is added here, only once it is known.
    const signOut=reason==='logout'||reason==='logout-unknown';
    try{if(typeof principal==='string')await purgeDrafts({principal,reason},{notifyOtherTabs:!ref});if(notice){const text=signOut?notice+' 本机草稿已清除。':notice;if(reason==='logout')useUiStore.getState().finishLogout(text);else useUiStore.getState().closeSession(text);}}
    // Codex review: one consistent instruction for both results. Signing out again purges every local draft, so uncleared drafts
    // always lead to 「重新登录后再退出一次」, never to both 「重新登录」 and 「保持退出状态」.
    catch{useUiStore.getState().closeSession(reason==='logout'?'已退出登录，但本机草稿还没清除完。请重新登录后再退出一次。':reason==='logout-unknown'?'退出结果未确认，本机草稿也还没清除完。请重新登录后再退出一次。':(notice??'登录已过期，请重新登录。')+' 本机草稿还没清除完，重新登录后再退出一次即可清除。');}
  })();
  if(expired){expiredSessionCleanup=cleanup;void cleanup.finally(()=>{if(expiredSessionCleanup===cleanup)expiredSessionCleanup=undefined;});}
  return cleanup;
}
