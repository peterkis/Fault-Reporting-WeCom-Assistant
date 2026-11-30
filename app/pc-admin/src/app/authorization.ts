import {MutationCache,QueryCache,QueryClient,replaceEqualDeep,type Query} from '@tanstack/react-query';
import {api,ApiError,advanceWorkbenchAuthorizationEpoch,captureWorkbenchRead,ConfirmedClaimRejection,installScopeReadRecovery,scopeSnapshotChanged,type Principal} from '../api/client';
import {captureScopeCommands} from './scope-command';
import {useUiStore} from './ui-store';
import {bindDraftLogin,purgeDrafts,subscribeDrafts} from '../features/drafts/encrypted-drafts';
import {closeDesktopSession,desktopHost} from '../desktop/host';
import {clearWorkbenchToasts} from './ToastFeedback';
import {clearSelfWrites} from '../design/motion/self-write';
import {markHoverItemDenied,resetHoverCardSessionState} from '../features/hover-cards/denied-items';
import {clearItemOptimisticState,clearOptimisticState,setDisplayedBoardSnapshot} from '../features/optimistic/store';
import {clearCommandRecovery,clearItemCommandRecovery} from '../features/optimistic/command-recovery';

import {attachmentParentDenied} from '../features/attachments/client';
import {clearSourceGroupAuthorization} from '../features/source-groups/authority';

let expiredDesktopCleanup:Promise<void>|undefined;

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

export async function clearItemView(client:QueryClient,principal:unknown,kind:unknown,id:unknown,error:ApiError){
  if(typeof principal==='string'&&typeof kind==='string'&&typeof id==='string'){
    const cachedNumber=findCachedItemNumber(client,principal,kind,id);
    markHoverItemDenied(principal,kind,id,error.status===404?404:403,cachedNumber);
  }
  clearItemCommandRecovery(principal,kind,id);
  clearItemOptimisticState(principal,kind,id);
  const matches=(key:readonly unknown[])=>key[1]===principal&&(((key[0]==='actor-avatar'||key[0]==='reporter-profile'||key[0]==='reporter-contact'||key[0]==='web-report'||key[0]==='reminder-locate'||key[0]==='detail'||key[0]==='attachments'||key[0]==='item-conversations'||key[0]==='personal-read-position'||key[0]==='personal-read-command'||key[0]==='scope-command')&&key[2]===kind&&key[3]===id)||(kind==='ticket'&&['ticket-assignment-history','ticket-round-notifications','ticket-command-context','ticket-related-conversations','ticket-unassign-targets','ticket-takeover-targets','ticket-takeover-completion-targets','ticket-takeover-completion-selection','ticket-return-to-dispatch-targets','ticket-follow-up-schedule','ticket-follow-up-ack','ticket-supplement-follow-up'].includes(String(key[0]))&&key[2]===id)||(key[0]==='manual-review'&&(key[2]===kind&&key[3]===id||kind==='review'&&key[4]===id))||(kind==='conversation'&&['conversation-view','conversation-eligible','conversation-chat','conversation-related'].includes(String(key[0]))&&key[2]===id));
  await client.cancelQueries({predicate:query=>matches(query.queryKey)||(query.queryKey[0]==='ticket-hover-search'&&query.queryKey[1]===principal)},{revert:false});
  client.removeQueries({queryKey:['ticket-hover-search',principal]});
  for(const query of client.getQueryCache().findAll({predicate:query=>matches(query.queryKey)})){
    if(query.queryKey[0]==='personal-read-command'||query.queryKey[0]==='scope-command'){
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
  if(kind==='conversation'){
    const aggregate=(key:readonly unknown[])=>key[1]===principal&&['conversations','item-conversations','conversation-inbox','conversation-related'].includes(String(key[0]));
    await client.cancelQueries({predicate:q=>aggregate(q.queryKey)},{revert:false});
    for(const query of client.getQueryCache().findAll({predicate:q=>aggregate(q.queryKey)}))query.setState({data:undefined,dataUpdatedAt:0,error:null,status:'pending',fetchStatus:'idle'});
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
  const reviews=new Set(client.getQueryCache().findAll({predicate:query=>(query.queryKey[0]==='manual-review'||query.queryKey[0]==='scope-review-association')&&query.queryKey[1]===principal&&query.queryKey[2]===kind&&query.queryKey[3]===id}).map(query=>query.queryKey[4]));
  await clearItemView(client,principal,kind,id,error);
  if(typeof principal==='string'&&typeof id==='string'&&(kind==='ticket'||kind==='review'||kind==='intake'||kind==='conversation'))await purgeDrafts({principal,kind,id,reason:'revoked'}).catch(()=>{});
  client.removeQueries({queryKey:['scope-review-association',principal,kind,id]});
  if(typeof principal==='string')for(const reviewId of reviews)if(typeof reviewId==='string'){
    client.removeQueries({queryKey:['scope-command',principal,'review',reviewId,'manual-review']});
    await purgeDrafts({principal,kind:'review',id:reviewId,purpose:'manual-review',reason:'revoked'}).catch(()=>{});
  }
}
export async function clearReviewAuthorization(client:QueryClient,principal:string,reviewId:string,item:{kind:'ticket'|'review'|'intake';id:string},error:ApiError){
  await clearItemView(client,principal,'review',reviewId,error);
  await clearItemView(client,principal,item.kind,item.id,error);
  await purgeDrafts({principal,kind:'review',id:reviewId,purpose:'manual-review',reason:'revoked'}).catch(()=>{});
}
export function clearTicketAuthorization(client:QueryClient,principal:unknown,ticketId:unknown,error:ApiError){return clearItemAuthorization(client,principal,'ticket',ticketId,error);}
export function clearSessionView(client:QueryClient,status:401|403|undefined,notice?:string){
  routeBudgets.get(client)?.clear();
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
export function clearSessionAuthorization(client:QueryClient,principal:unknown,status:401|403|undefined,reason:'revoked'|'logout'|'logout-unknown',notice?:string):Promise<void>{
  const expired=Boolean(desktopHost&&status===401&&reason==='revoked');
  if(expired&&expiredDesktopCleanup)return expiredDesktopCleanup;
  const cleanup=(async()=>{
    clearSessionView(client,status,notice?'正在退出…':undefined);
    // Codex review: a sign-out notice states the server's result; the local draft state is added here, only once it is known.
    const signOut=reason==='logout'||reason==='logout-unknown';
    try{if(typeof principal==='string')await purgeDrafts({principal,reason});if(notice){const text=signOut?notice+' 本机草稿已清除。':notice;if(reason==='logout')useUiStore.getState().finishLogout(text);else useUiStore.getState().closeSession(text);}}
    // Codex review: one consistent instruction for both results. Signing out again purges every local draft, so uncleared drafts
    // always lead to 「重新登录后再退出一次」, never to both 「重新登录」 and 「保持退出状态」.
    catch{useUiStore.getState().closeSession(reason==='logout'?'已退出登录，但本机草稿还没清除完。请重新登录后再退出一次。':reason==='logout-unknown'?'退出结果未确认，本机草稿也还没清除完。请重新登录后再退出一次。':(notice??'登录已过期，请重新登录。')+' 本机草稿还没清除完，重新登录后再退出一次即可清除。');}
  })();
  if(expired){expiredDesktopCleanup=cleanup;void cleanup.finally(()=>{if(expiredDesktopCleanup===cleanup)expiredDesktopCleanup=undefined;});}
  return cleanup;
}

// Compare the actual cookie session. The synthetic cookie adapter has a session-specific CSRF token.
type SessionIdentity=Pick<Principal,'principal_id'|'session_ref'|'csrf_token'>;
function sessionIdentity(data:unknown):SessionIdentity|undefined{
  if(!data||typeof data!=='object'||!('principal_id' in data)||typeof data.principal_id!=='string')return;
  return {principal_id:data.principal_id,csrf_token:'csrf_token' in data&&typeof data.csrf_token==='string'?data.csrf_token:null,
    ...('session_ref' in data&&typeof data.session_ref==='string'?{session_ref:data.session_ref}:{})};
}
function verifySessionContinuity(original:SessionIdentity,fresh:SessionIdentity){
  if(original.principal_id!==fresh.principal_id)throw new ApiError(403,'WORKBENCH_FORBIDDEN');
  const [before,after]=original.session_ref&&fresh.session_ref
    ?[original.session_ref,fresh.session_ref]:[original.csrf_token,fresh.csrf_token];
  if(!before||!after)throw new Error('WORKBENCH_SESSION_BINDING_UNAVAILABLE');
  if(before!==after)throw new ApiError(403,'WORKBENCH_FORBIDDEN');
}

// A second tab can replace the login after bootstrap was dispatched. A change
// in its browser-visible CSRF cookie requires a new server proof before revealing data.
function visibleSessionCsrf(){
  if(typeof document==='undefined')return undefined;
  const name='__Host-wecom_workbench_csrf=';
  return document.cookie.split(';').map(part=>part.trim()).find(part=>part.startsWith(name))?.slice(name.length);
}

export function subscribeWorkbenchInvalidation(client:QueryClient){
    try{return subscribeDrafts(value=>{
      if(value.principal!==client.getQueryData<Principal>(['session'])?.principal_id)return;
      if(value.reason==='logout'||value.reason==='logout-unknown')clearSessionView(client,undefined,value.reason==='logout'?'已在另一页面退出，请重新登录。':'退出结果未确认，请重新登录。');
      else if(value.reason==='revoked'){
        if(value.kind==='ticket'&&value.id&&['waiting-requester','waiting-vendor','waiting-resume','waiting-cancel'].includes(value.purpose??''))void client.invalidateQueries({queryKey:['ticket-command-context',value.principal,value.id]});
        else if(value.kind==='ticket'&&value.id&&value.purpose==='ticket-unassign')void clearTicketUnassignView(client,value.principal,value.id,new ApiError(404,'AUTHORIZATION_REJECTED'));
        else if(value.kind==='ticket'&&value.id&&value.purpose==='ticket-takeover')void clearTicketTakeoverView(client,value.principal,value.id,new ApiError(404,'AUTHORIZATION_REJECTED'));
        else if(value.kind==='ticket'&&value.id&&value.purpose==='ticket-return-to-dispatch')void clearTicketReturnView(client,value.principal,value.id,new ApiError(404,'AUTHORIZATION_REJECTED'));
        else if(value.kind==='ticket'&&value.id&&value.purpose==='supplement-disposition')void client.cancelQueries({queryKey:['ticket-supplement-follow-up',value.principal,value.id]},{revert:false});
        else if(value.kind==='review'&&value.id&&value.purpose==='review-resolve-start'){const queryKey=['review-start-context',value.principal,value.id];void client.cancelQueries({queryKey,exact:true},{revert:false});client.getQueryCache().find({queryKey,exact:true})?.setState({data:undefined,dataUpdatedAt:0,error:new ApiError(404,'AUTHORIZATION_REJECTED'),status:'error',fetchStatus:'idle'});}
        else if(value.kind==='ticket'&&value.id&&(value.purpose==='supplement-reply'||/^sr-[a-z]{55}$/u.test(value.purpose??'')))void client.invalidateQueries({queryKey:['supplement-reply-sessions',value.principal,value.id]});
        else if(value.kind&&value.id)void clearItemView(client,value.principal,value.kind,value.id,new ApiError(404,'AUTHORIZATION_REJECTED'));
        else clearSessionView(client,undefined,'登录已过期，请重新登录。');
      }
    });}catch{return ()=>{};}
}

// The route owner outlives the disposable presentation and its dependent observers.
const routeBudgets=new WeakMap<QueryClient,Map<string,symbol>>();
export function enterScopeReadRoute(client:QueryClient){
  const reads=new Map<string,symbol>();
  routeBudgets.set(client,reads);
  return ()=>{reads.clear();if(routeBudgets.get(client)===reads)routeBudgets.delete(client);};
}

function configureScopeReadRecovery(client:QueryClient){
  const sessionKey=['session'];
  const sessionEntry=()=>client.getQueryCache().find({queryKey:sessionKey,exact:true});
  const cachedSession=()=>client.getQueryData<Principal>(sessionKey);
  const owners=new WeakMap<Query,SessionIdentity>();
  // All bootstrap publications pass this boundary, including setQueryData from draft refreshes.
  client.setQueryDefaults(sessionKey,{structuralSharing:(previous:unknown,next:unknown)=>{
    const entry=sessionEntry(),identity=sessionIdentity(next);
    if(entry&&identity){
      const owner=owners.get(entry);
      if(owner&&owner.principal_id!==identity.principal_id){
        // A publisher racing the recovery bootstrap must retire the original owner's state.
        if(useUiStore.getState().scopeRecovery){
          void clearSessionAuthorization(client,owner.principal_id,403,'revoked');
          throw new ApiError(403,'WORKBENCH_FORBIDDEN');
        }
        routeBudgets.get(client)?.clear();
        client.removeQueries({predicate:q=>q.queryKey[1]===owner.principal_id&&
          ['scope-command','scope-review-association','personal-read-command'].includes(String(q.queryKey[0]))});
      }
      if(owner?.principal_id===identity.principal_id&&(owner.session_ref||owner.csrf_token)){
        try{verifySessionContinuity(owner,identity);}
        catch(error){
          if(error instanceof ApiError)void clearSessionAuthorization(client,owner.principal_id,403,'revoked');
          throw error;
        }
      }
      if(!owner||owner.principal_id!==identity.principal_id||!owner.session_ref)owners.set(entry,identity);
      if(identity.session_ref)bindDraftLogin(identity.principal_id,identity.session_ref,()=>sessionEntry()===entry&&cachedSession()?.session_ref===identity.session_ref,async()=>{
        if(sessionEntry()!==entry)return false;
        const fresh=await api.bootstrap(new AbortController().signal);
        return sessionEntry()===entry&&identity.principal_id===fresh.principal_id&&identity.session_ref===fresh.session_ref;
      });
    }
    return replaceEqualDeep(previous,next);
  }});
  let flight:{entry:Query;promise:Promise<void>}|undefined;

  function recheck(original:SessionIdentity,entry:Query){
    if(flight?.entry===entry)return flight.promise;
    const generation=useUiStore.getState().projectionGeneration+1;
    const current=()=>sessionEntry()===entry&&useUiStore.getState().projectionGeneration===generation;
    const ownedRead=(q:Query)=>q.queryKey[1]===original.principal_id&&q.queryKey[0]!=='personal-read-command'&&q.queryKey[0]!=='scope-command'&&q.queryKey[0]!=='scope-review-association';
    captureScopeCommands(client);
    for(const review of client.getQueryCache().findAll({queryKey:['manual-review',original.principal_id]})){
      client.setQueryData(['scope-review-association',...review.queryKey.slice(1)],true);
    }
    useUiStore.setState({scopeRecovery:{phase:'checking'},projectionGeneration:generation});
    advanceWorkbenchAuthorizationEpoch();
    clearWorkbenchToasts();
    setDisplayedBoardSnapshot(original.principal_id,[]);
    for(const q of client.getQueryCache().findAll({predicate:ownedRead})){
      if(q.getObserversCount())q.reset();
      else client.removeQueries({queryKey:q.queryKey,exact:true});
    }

    const promise=(async()=>{
      // An older bootstrap cannot prove the session after the failed SQL proof.
      await client.cancelQueries({queryKey:sessionKey,exact:true},{revert:false});
      if(!current())throw new DOMException('SESSION_CHANGED','AbortError');
      await client.fetchQuery({queryKey:sessionKey,staleTime:0,retry:false,queryFn:async({signal})=>{
        const browserBinding=visibleSessionCsrf();
        const fresh=await api.bootstrap(signal);
        signal.throwIfAborted();
        if(!current())throw new DOMException('SESSION_CHANGED','AbortError');
        verifySessionContinuity(original,fresh);
        if(fresh.session_ref&&browserBinding!==visibleSessionCsrf())throw new Error('WORKBENCH_SESSION_BINDING_CHANGED');
        return fresh;
      }});
      if(!current())throw new DOMException('SESSION_CHANGED','AbortError');
      // Eager reads restart at commit. A dependent read can mount later on the same route.
      if(!entry.getObserversCount()){useUiStore.setState({scopeRecovery:null});return;}
      useUiStore.setState({scopeRecovery:{phase:'verified',presented:()=>{
        if(current())useUiStore.setState({scopeRecovery:null});
      }}});
    })().catch((error:unknown)=>{
      // Confirmed 401/403 (including replacement) already went through the session
      // QueryCache handler. A temporary failure leaves the presentation gate closed.
      if(current())useUiStore.setState({scopeRecovery:{phase:'unavailable',retry:()=>{
        if(current())void recheck(original,entry).catch(()=>{});
      }}});
      throw error;
    }).finally(()=>{if(flight?.promise===promise)flight=undefined;});
    flight={entry,promise};
    return promise;
  }

  installScopeReadRecovery(async(signal,read,repeat=true,resource)=>{
    const route=routeBudgets.get(client);
    const restart=async()=>{
      const token=resource&&route?.get(resource);
      try{return await read();}
      finally{if(resource&&token&&!signal.aborted&&route?.get(resource)===token)route.delete(resource);}
    };
    const entry=sessionEntry(),original=entry&&owners.get(entry)||cachedSession(),initial=captureWorkbenchRead(signal);
    if(!original||!entry)return read();
    const pending=flight,phase=useUiStore.getState().scopeRecovery?.phase;
    if(phase==='unavailable')throw new Error('WORKBENCH_SCOPE_RECHECK_REQUIRED');
    if(phase==='verified'||resource&&route?.has(resource)&&phase!=='checking'){
      if(!repeat)throw new DOMException('SCOPE_CHANGED','AbortError');
      return restart();
    }
    if(pending?.entry===entry){
      await pending.promise;
    }else{
      try{return await read();}
      catch(error){
        initial();
        if(sessionEntry()!==entry)throw new DOMException('SESSION_CHANGED','AbortError');
        if(!scopeSnapshotChanged(error))throw error;
        if(resource&&route)route.set(resource,Symbol());
        await recheck(original,entry);
      }
    }
    signal.throwIfAborted();
    if(!repeat||sessionEntry()!==entry||route!==routeBudgets.get(client))throw new DOMException('SCOPE_CHANGED','AbortError');
    const fresh=cachedSession();
    if(!fresh)throw new DOMException('SESSION_CHANGED','AbortError');
    verifySessionContinuity(original,fresh);
    return restart();
  });
}

export function createWorkbenchQueryClient(){
  const sessionPrincipal=()=>client.getQueryData<Principal>(['session'])?.principal_id;
  // Scoped reads consume their one bootstrap/restart before a terminal error reaches these denial handlers.
  const client:QueryClient=new QueryClient({queryCache:new QueryCache({onSuccess(_data,query){
    if(query.queryKey[0]==='manual-review')client.removeQueries({queryKey:['scope-review-association',...query.queryKey.slice(1)],exact:true});
  },onError(error,query){
    if(query.queryKey[0]!=='session'&&typeof query.queryKey[1]==='string'&&query.queryKey[1]!==sessionPrincipal())return;
    if(error instanceof ApiError&&error.status===401)void clearSessionAuthorization(client,sessionPrincipal(),401,'revoked');
    else if(error instanceof ApiError&&error.status===403&&['session','board','conversations'].includes(String(query.queryKey[0])))void clearSessionAuthorization(client,sessionPrincipal(),403,'revoked');
    else if(error instanceof ApiError&&[403,404].includes(error.status)){
      if(query.queryKey[0]==='source-groups')void clearSourceGroupAuthorization(client,query.queryKey[1],error);
      else if(query.queryKey[0]==='ticket-unassign-targets')void clearTicketUnassignView(client,query.queryKey[1],query.queryKey[2],error);
      else if(['conversation-view','conversation-eligible'].includes(String(query.queryKey[0])))void clearItemAuthorization(client,query.queryKey[1],'conversation',query.queryKey[2],error);
      else if(query.queryKey[0]==='item-conversations')void clearItemAuthorization(client,query.queryKey[1],query.queryKey[2],query.queryKey[3],error);
      else if(['ticket-assignment-history','ticket-command-context','ticket-related-conversations'].includes(String(query.queryKey[0])))void clearItemAuthorization(client,query.queryKey[1],'ticket',query.queryKey[2],error);
      else if(query.queryKey[0]==='manual-review'&&typeof query.queryKey[1]==='string'&&typeof query.queryKey[3]==='string'&&typeof query.queryKey[4]==='string'&&(query.queryKey[2]==='ticket'||query.queryKey[2]==='review'||query.queryKey[2]==='intake'))void clearReviewAuthorization(client,query.queryKey[1],query.queryKey[4],{kind:query.queryKey[2],id:query.queryKey[3]},error);
      else if(query.queryKey[0]==='actor-avatar'||query.queryKey[0]==='reporter-profile'||query.queryKey[0]==='reporter-contact'||query.queryKey[0]==='web-report'||query.queryKey[0]==='detail'||(query.queryKey[0]==='attachments'&&attachmentParentDenied(error)))void clearItemAuthorization(client,query.queryKey[1],query.queryKey[2],query.queryKey[3],error);
      else {void client.cancelQueries({queryKey:query.queryKey,exact:true});query.setState({data:undefined,dataUpdatedAt:0});if(query.queryKey[0]==='detail')void client.invalidateQueries({queryKey:['board',query.queryKey[1]],refetchType:'active'});}
    }
  }}),mutationCache:new MutationCache({onError(error,_variables,_context,mutation){
    const principal=mutation.options.mutationKey?.[1];if(typeof principal==='string'&&principal!==sessionPrincipal())return;
    if(error instanceof ApiError&&error.status===401)return clearSessionAuthorization(client,sessionPrincipal(),401,'revoked');
    else if(error instanceof ApiError&&!(error instanceof ConfirmedClaimRejection)&&[403,404].includes(error.status)&&mutation.options.mutationKey&&['ticket-internal-note','ticket-self-handling','ticket-completion'].includes(String(mutation.options.mutationKey[0])))return clearItemAuthorization(client,mutation.options.mutationKey[1],'ticket',mutation.options.mutationKey[2],error);
    else if(error instanceof ApiError&&[403,404].includes(error.status)&&mutation.options.mutationKey?.[0]==='manual-review-command'){
      const key=mutation.options.mutationKey;if(typeof key[1]==='string'&&typeof key[3]==='string'&&typeof key[4]==='string'&&(key[2]==='ticket'||key[2]==='review'||key[2]==='intake'))return clearReviewAuthorization(client,key[1],key[4],{kind:key[2],id:key[3]},error);
    }
    else if(attachmentParentDenied(error)&&mutation.options.mutationKey?.[0]==='attachment-download')return clearItemAuthorization(client,mutation.options.mutationKey[1],mutation.options.mutationKey[2],mutation.options.mutationKey[3],error);
    else if(error instanceof ApiError&&[403,404].includes(error.status)&&mutation.options.mutationKey?.[0]==='source-group-name')return clearSourceGroupAuthorization(client,mutation.options.mutationKey[1],error);
  }}),defaultOptions:{queries:{networkMode:'always',retry:false,staleTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false},mutations:{networkMode:'always',retry:false}}});
  client.setQueryDefaults(['scope-review-association'],{gcTime:Infinity});
  client.setQueryDefaults(['scope-command'],{gcTime:Infinity});
  configureScopeReadRecovery(client);
  return client;
}
