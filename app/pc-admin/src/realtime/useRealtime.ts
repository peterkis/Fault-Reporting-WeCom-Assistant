import {connectionTiming} from '../design/hooks/state-timing';
import {activityTransport,flushActivity} from '../features/activity/client';
import {presenceHint} from '../features/activity/presence-store';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {api,ApiError,advanceWorkbenchAuthorizationEpoch,setWorkbenchTransportWritable} from '../api/client';
import type {Principal} from '../api/client';
import type {WorkbenchRealtimeStatus} from '../../../../contracts/workbench_realtime_contracts';
import {createWorkbenchRealtimeClient} from './workbench-realtime-client.mjs';
import {clearSessionAuthorization} from '../app/authorization';
import {purgeDrafts} from '../features/drafts/encrypted-drafts';
import {canRunWorkbenchTransport,isWorkbenchVisible,desktopHost} from '../desktop/host';
const families=new Set(['current-profile','people-profile','ticket-hover-search','reporter-profile','reporter-contact','web-report','reminder-locate','reminders','board','detail','personal-read-position','ticket-assignment-history','ticket-command-context','ticket-related-conversations','ticket-unassign-targets','ticket-follow-up-schedule','ticket-follow-up-ack','ticket-round-notifications','manual-review','source-groups','attachments','conversation-inbox','conversation-chat','conversation-related','conversations','conversation-view','conversation-eligible','item-conversations','manual-report-capabilities','incident-candidates','incident-candidate-detail','incident-result','incident-children','incident-report-assignee','incident-delivery-control']);
export const isWorkbenchRealtimeQuery=(key:readonly unknown[],principal:string)=>key[1]===principal&&typeof key[0]==='string'&&families.has(key[0]);
const isSearchQuery=(key:readonly unknown[],principal:string)=>key[0]==='board'&&key[1]===principal&&key[2]==='search';
const isPeriodicQuery=(key:readonly unknown[],principal:string)=>isWorkbenchRealtimeQuery(key,principal)&&!['current-profile','people-profile','ticket-hover-search','reporter-profile','reporter-contact'].includes(String(key[0]))&&!isSearchQuery(key,principal);
const auxiliaryFamilies=new Set(['reminders','ticket-round-notifications','attachments','web-report']);
// Counts share inbox wakeups without becoming a prerequisite for core commands.
const isAuxiliaryQuery=(key:readonly unknown[])=>auxiliaryFamilies.has(String(key[0]))||key[0]==='conversation-inbox'&&key[2]==='summary';
const isBusinessQuery=(key:readonly unknown[],principal:string)=>!isAuxiliaryQuery(key)&&isPeriodicQuery(key,principal);
const identity=(principal:Principal)=>JSON.stringify([principal.principal_id,principal.csrf_token,principal.authorization_revision]);
class IdentityChanged extends Error{}
/** disconnectedAt/retryCount describe offline or failed authorized reads, not live-stream capacity. */
export interface RealtimeView {status:WorkbenchRealtimeStatus;lastReadAt:number|null;retryCount?:number;disconnectedAt?:number|null;reconnect?:()=>void}
export function useWorkbenchRealtime(principal:Principal|undefined):RealtimeView{
  const client=useQueryClient(),[view,setView]=useState<RealtimeView>({status:'disabled',lastReadAt:null});
  const reconnect=useRef<()=>void>(()=>{});
  const key=principal?identity(principal):'',enabled=principal?.realtime_sse_enabled??false,activityEnabled=principal?.activity_enabled??false,interval=principal?.polling_interval_ms??5000;
  useEffect(()=>{
    if(!principal)return;
    if(!enabled){
      // Manual mode has no periodic transport. Offline recovery is an event-triggered, finite budget.
      setWorkbenchTransportWritable(true);
      let active=true,timer:number|undefined,retryCount=0,disconnectedAt:number|null=null;
      const retry=connectionTiming().retry,cancel=()=>{window.clearTimeout(timer);timer=undefined;};
      const report=()=>{if(active)setView(current=>({...current,status:'offline',retryCount,disconnectedAt}));};
      const schedule=()=>{
        cancel();const delay=retry[retryCount];if(!active||delay===undefined||!canRunWorkbenchTransport())return;
        timer=window.setTimeout(()=>{timer=undefined;retryCount++;if(navigator.onLine)refresh();else {report();schedule();}},delay);
      };
      const refresh=()=>{
        cancel();if(!active||!canRunWorkbenchTransport())return;
        void client.invalidateQueries({predicate:query=>isBusinessQuery(query.queryKey,principal.principal_id)&&query.isActive(),refetchType:'active'},{throwOnError:true}).then(()=>{
          if(!active)return;retryCount=0;disconnectedAt=null;setView({status:'disabled',lastReadAt:Date.now(),retryCount,disconnectedAt});
        }).catch(()=>{if(!active)return;disconnectedAt??=Date.now();report();schedule();});
      };
      const offline=()=>{cancel();disconnectedAt??=Date.now();retryCount=0;report();schedule();};
      const online=()=>{retryCount=0;refresh();};
      const visibility=()=>{if(!canRunWorkbenchTransport())cancel();else if(disconnectedAt!==null&&retryCount<retry.length){if(navigator.onLine)refresh();else schedule();}};
      reconnect.current=online;setView({status:'disabled',lastReadAt:null,retryCount,disconnectedAt});
      if(!navigator.onLine)offline();
      window.addEventListener('online',online);window.addEventListener('offline',offline);document.addEventListener('visibilitychange',visibility);
      return()=>{active=false;cancel();reconnect.current=()=>{};window.removeEventListener('online',online);window.removeEventListener('offline',offline);document.removeEventListener('visibilitychange',visibility);};
    }
    let mounted=true;
    const owned=createWorkbenchRealtimeClient({capability:principal,retryDelays:connectionTiming().retry,now:Date.now,schedule:(callback,delay)=>window.setTimeout(callback,delay),cancel:handle=>window.clearTimeout(handle as number),
      onHint:()=>{
        const matches=(key:readonly unknown[])=>isSearchQuery(key,principal.principal_id);
        // The hint owns the next state. An in-flight read must not overwrite
        // SEARCH_REFRESH_REQUIRED with a CancelledError when its promise settles.
        void client.cancelQueries({predicate:query=>matches(query.queryKey)},{revert:false,silent:true});
        for(const query of client.getQueryCache().findAll({predicate:query=>matches(query.queryKey)})){
          query.setState({data:undefined,dataUpdatedAt:0,error:new ApiError(409,'SEARCH_REFRESH_REQUIRED'),status:'error',fetchStatus:'idle'});
        }
      },
      connect:endpoint=>{
        const source=new EventSource(endpoint);
        return {state:()=>source.readyState,close:()=>source.close(),listen:(name,listener)=>{const fn=(event:Event)=>listener(event instanceof MessageEvent?{data:event.data,lastEventId:event.lastEventId}:{});source.addEventListener(name,fn);return()=>source.removeEventListener(name,fn);}};
      },
      ...(principal.activity_enabled?{activityTick:(signal:AbortSignal,isLive:boolean)=>flushActivity(principal,signal,isLive),onActivityHint:presenceHint}:{}),
      report:state=>{if(mounted){activityTransport(principal,state.status==='live');if(['offline','auth-blocked'].includes(state.status))setWorkbenchTransportWritable(false);setView(state);}},authorizationDenied:error=>error instanceof IdentityChanged||error instanceof ApiError&&[401,403].includes(error.status),
      refresh:async signal=>{
        try{
          const fresh=await api.bootstrap(signal);signal.throwIfAborted();
          if(identity(fresh)!==key){
            advanceWorkbenchAuthorizationEpoch();
            await client.cancelQueries({predicate:query=>isWorkbenchRealtimeQuery(query.queryKey,principal.principal_id)},{revert:false});
            for(const query of client.getQueryCache().findAll({predicate:query=>isWorkbenchRealtimeQuery(query.queryKey,principal.principal_id)})){
              if(!query.isActive())client.removeQueries({queryKey:query.queryKey,exact:true});
              else query.setState({data:undefined,dataUpdatedAt:0,error:null,status:'pending',fetchStatus:'idle'});
            }
            client.setQueryData(['session'],fresh);
            if(fresh.principal_id!==principal.principal_id){
              client.removeQueries({predicate:query=>query.queryKey[0]==='personal-read-command'&&query.queryKey[1]===principal.principal_id});
              await purgeDrafts({principal:principal.principal_id,reason:'revoked'});
            }
            signal.throwIfAborted();throw new IdentityChanged();
          }
          client.setQueryData(['session'],fresh);
          const abort=()=>{void client.cancelQueries({predicate:query=>isBusinessQuery(query.queryKey,principal.principal_id)&&query.isActive()},{revert:false});};
          signal.addEventListener('abort',abort,{once:true});
          // Auxiliary views share the wakeup without holding core command availability.
          void client.invalidateQueries({predicate:query=>isAuxiliaryQuery(query.queryKey)&&isWorkbenchRealtimeQuery(query.queryKey,principal.principal_id)&&query.isActive(),refetchType:'active'},{cancelRefetch:false,throwOnError:false});
          if(!isWorkbenchVisible()){
            signal.removeEventListener('abort',abort);signal.throwIfAborted();
            setWorkbenchTransportWritable(false);return {available:fresh.realtime_sse_available};
          }
          try{await client.invalidateQueries({predicate:query=>isBusinessQuery(query.queryKey,principal.principal_id)&&query.isActive(),refetchType:'active'},{cancelRefetch:false,throwOnError:false});}
          finally{signal.removeEventListener('abort',abort);}
          signal.throwIfAborted();
          const failed=client.getQueryCache().findAll({predicate:query=>isBusinessQuery(query.queryKey,principal.principal_id)&&query.isActive()}).find(query=>query.state.status==='error'&&!(query.state.error instanceof ApiError&&[403,404].includes(query.state.error.status)));
          if(failed)throw failed.state.error;
          setWorkbenchTransportWritable(true);return {available:fresh.realtime_sse_available};
        }catch(error){if(!signal.aborted&&error instanceof ApiError&&[401,403].includes(error.status))await clearSessionAuthorization(client,principal.principal_id,error.status as 401|403,'revoked');throw error;}
      },
    });
    reconnect.current=()=>owned.refresh();
    let wasVisible=isWorkbenchVisible();
    const environment=()=>{const visible=isWorkbenchVisible();owned.setEnvironment(navigator.onLine,canRunWorkbenchTransport());if(desktopHost&&visible&&!wasVisible)owned.refresh();wasVisible=visible;};
    environment();window.addEventListener('online',environment);window.addEventListener('offline',environment);document.addEventListener('visibilitychange',environment);
    const unsubscribe=client.getQueryCache().subscribe(event=>{
      if(event.type==='updated'&&event.action.type==='success'&&isBusinessQuery(event.query.queryKey,principal.principal_id)&&event.query.isActive()&&mounted)setView(current=>current.lastReadAt===event.query.state.dataUpdatedAt?current:{...current,lastReadAt:event.query.state.dataUpdatedAt});
    });
    return()=>{mounted=false;reconnect.current=()=>{};activityTransport(null,false);owned.dispose();unsubscribe();window.removeEventListener('online',environment);window.removeEventListener('offline',environment);document.removeEventListener('visibilitychange',environment);};
  },[client,key,enabled,activityEnabled,interval]);
  const stableReconnect=useCallback(()=>{reconnect.current();},[]);
  return useMemo(()=>({...view,reconnect:stableReconnect}),[view,stableReconnect]);
}
export const realtimeLabels:Record<WorkbenchRealtimeStatus,string>={disabled:'手动刷新',connecting:'正在连接',live:'实时更新中',reconnecting:'连接已断开，正在重试',polling:'实时暂不可用，定时重读',offline:'连接失败，显示最近已确认资料','auth-blocked':'会话需要重新核验'};
