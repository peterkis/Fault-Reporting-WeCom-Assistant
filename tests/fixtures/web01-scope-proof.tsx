import assert from 'node:assert/strict';
import {DOMParser} from '@xmldom/xmldom';
import type {purgeDrafts} from '../../app/pc-admin/src/features/drafts/encrypted-drafts';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router';
import {InfiniteQueryObserver,notifyManager,QueryClientProvider,type InfiniteData,type QueryClient} from '@tanstack/react-query';
import {api,ApiError,type BoardColumn,type BoardCompletionRange,type Principal} from '../../app/pc-admin/src/api/client';
import {WorkbenchPage} from '../../app/pc-admin/src/app/Workbench';
import {readServiceCatalog} from '../../app/pc-admin/src/features/board-filters/client';
import {getHoverItemDeniedStatus} from '../../app/pc-admin/src/features/hover-cards/denied-items';
import {useUiStore} from '../../app/pc-admin/src/app/ui-store';

const actor='cccccccc-cccc-4ccc-8ccc-cccccccccccc', id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const column:BoardColumn='active', range:BoardCompletionRange='recent';
const board=['board',actor,column,range], detail=['detail',actor,'ticket',id];
const command=['personal-read-command',actor,'ticket',id,'source','1'];
const unrelated=['detail',actor,'ticket','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
const catalog=['workbench-service-catalog',actor,null];
const principal:Principal={
  principal_id:actor,display_name:'Synthetic staff',roles:['HANDLER'],csrf_token:null,
  expires_epoch_ms:String(Date.now()+3_600_000),authorization_revision:null,login_ref:null,polling_interval_ms:300000,
  realtime_sse_enabled:false,realtime_sse_available:false,sse_endpoint:null,
  ticket_return_to_dispatch_enabled:false,ticket_return_to_dispatch_draft_recovery_enabled:false,
  ticket_waiting_actions_enabled:false,ticket_waiting_action_draft_recovery_enabled:false,
  ticket_round_notifications_enabled:false,follow_up_schedules_enabled:false,follow_up_schedule_receipt_enabled:false,
  ticket_reopen_rounds_enabled:false,ticket_unassign_enabled:false,ticket_unassign_draft_recovery_enabled:false,
  ticket_assignment_enabled:false,ticket_assignment_draft_recovery_enabled:false,manual_reports_enabled:false,
  manual_report_draft_recovery_enabled:false,source_group_directory_enabled:false,internal_notes_enabled:false,
  ticket_self_handling_enabled:false,ticket_conversation_self_handling_enabled:false,ticket_conversation_draft_recovery_enabled:false,
  ticket_staff_completion_enabled:false,draft_recovery_enabled:false,closure_draft_recovery_enabled:false,
  staff_completion_draft_recovery_enabled:false,manual_review_enabled:false,manual_review_draft_recovery_enabled:false,
  conversation_workspace_enabled:false,conversation_draft_recovery_enabled:false,incident_candidate_workspace_enabled:false,
  incident_candidate_draft_recovery_enabled:false,logout_enabled:false,
};

// Vite instruments the real purge entry in the fixture bundle, before its first storage operation.
const purgeObserved=gate();
const purges:Parameters<typeof purgeDrafts>[0][]=[];
export function recordDraftPurge(scope:Parameters<typeof purgeDrafts>[0]){
  purges.push(scope);
  purgeObserved.open();
}

function gate(){
  let open=()=>{};
  const promise=new Promise<void>(resolve=>{open=resolve;});
  return {promise,open};
}

function Session(){
  const denied=useUiStore(state=>state.sessionError);
  return denied?null:<WorkbenchPage principal={principal} realtime={{status:'disabled',lastReadAt:null}}
    navigationBlocked={false} setNavigationBlocked={()=>{}}/>;
}

function expectedReread(scenario:string){
  switch(scenario){
    case 'board scope drift then success':
    case 'catalog scope drift then success':
    case 'detail scope drift then success':
      return {error:null,sessionError:null,purge:'none'} as const;
    case 'board scope drift then drift':
    case 'catalog scope drift then drift':
    case 'detail scope drift then drift':
      return {error:{status:403,code:'P2_016_SCOPE_SNAPSHOT_CHANGED'},sessionError:null,purge:'none'} as const;
    case 'board scope drift then unauthenticated':
    case 'catalog scope drift then unauthenticated':
    case 'detail scope drift then unauthenticated':
      return {error:{status:401,code:'WORKBENCH_UNAUTHENTICATED'},sessionError:401,purge:'session'} as const;
    case 'board scope drift then forbidden':
    case 'catalog scope drift then forbidden':
      return {error:{status:403,code:'P2_016_FORBIDDEN'},sessionError:403,purge:'session'} as const;
    case 'detail scope drift then forbidden':
      return {error:{status:403,code:'P2_016_FORBIDDEN'},sessionError:null,purge:'item'} as const;
    case 'detail scope drift then missing':
      return {error:{status:404,code:'P2_016_NOT_FOUND'},sessionError:null,purge:'item'} as const;
    default:
      throw new Error('Unknown reread scenario: '+scenario);
  }
}

export async function verifyScopeProof(client:QueryClient,moduleUrl:string){
  const params=new URLSearchParams(new URL(moduleUrl).hash.slice(1)),route=params.get('route'),code=params.get('code');
  assert.ok(route==='board'||route==='detail'||route==='catalog');
  assert.ok(code==='P2_016_FORBIDDEN'||code==='P2_016_SCOPE_SNAPSHOT_CHANGED'||code==='WORKBENCH_UNAUTHENTICATED');
  const drift=code==='P2_016_SCOPE_SNAPSHOT_CHANGED',next=params.get('next');
  const expected=drift?expectedReread(route+' scope drift then '+next):null;
  if(!drift){
    assert.equal(next,'','unexpected reread on initial denial');
    assert.ok(route!=='detail'||code==='P2_016_FORBIDDEN','unknown initial denial scenario');
  }

  const doc=new DOMParser().parseFromString('<html><body/></html>','text/html'),container=doc.createDocumentFragment();
  for(const target of [doc,container]){
    const events=new EventTarget();
    Object.assign(target,{addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});
  }
  const view=Object.assign(new EventTarget(),{document:doc,HTMLIFrameElement:class{},setTimeout,clearTimeout,setInterval,clearInterval,matchMedia:()=>Object.assign(new EventTarget(),{matches:true})});
  Object.defineProperty(doc,'defaultView',{value:view});
  Object.assign(doc.documentElement,{toggleAttribute:(name:string,on:boolean)=>on?doc.documentElement.setAttribute(name,''):doc.documentElement.removeAttribute(name)});
  Object.assign(doc,{querySelector:()=>null,querySelectorAll:()=>[]});
  const headlessCatalog=route==='catalog'&&drift&&next==='forbidden';
  const status=code==='WORKBENCH_UNAUTHENTICATED'?401:403;
  const rejectedKey=route==='board'?board:route==='detail'?detail:catalog;
  const rereadStarted=gate(),finishReread=gate();
  const cachedCatalog={schema_version:1,catalog_version:'before',categories:[]};
  const checkCatalogPurge=route!=='catalog'&&expected?.purge==='session';
  const freshCatalog={schema_version:1,catalog_version:'after',categories:[]};
  const at='2026-11-01 00:00:00';
  const freshPage={column,items:[],next_cursor:null,range:{mode:range,from:at,until:at,timezone:'Asia/Shanghai'}};
  const freshDetail={item:{kind:'ticket',id,intake_id:id,column,number:'T-1',title:'重新读取',status:'IN_PROGRESS',
    priority:null,closure:null,source:'WECOM_DIRECT',source_label:'合成来源',source_group:null,location:null,reporter_name:null,
    assignee_name:null,review_reason:null,created_at:at,updated_at:at,completed_at:null},records:[],description:null,next_cursor:null,
    responsibility:{ticket_assignee_name:null,conversation_assignees:[]}};
  let release=()=>{},calls=0;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const target=route==='catalog'?'/api/workbench/service-catalog':route==='board'?'/api/workbench/board':'/api/workbench/items/ticket/'+id;
  const fetchResponse:typeof fetch=async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input),'http://fixture.invalid');
    if(route==='catalog'&&url.pathname==='/api/workbench/board'){
      const col=url.searchParams.get('column');
      return Response.json({items:[],column:col,next_cursor:null,range:{mode:range,from:'2026-11-01 00:00:00',
        until:'2026-11-03 00:00:00',timezone:'Asia/Shanghai'},...(col==='handled'?{group_counts:{completed:0,dismissed:0}}:{})});
    }
    assert.equal(url.pathname,target);
    if(route==='detail')assert.equal(new Headers(init?.headers).get('x-workbench-materials'),'inline');
    calls++;
    assert.ok(calls<=2,'scope reread budget');
    if(drift&&route!=='catalog')assert.equal(url.searchParams.get('cursor'),calls===1?'old-cursor':null);
    if(calls===2){
      rereadStarted.open();
      await finishReread.promise;
      switch(next){
        case 'success':return Response.json(route==='board'?freshPage:route==='catalog'?freshCatalog:freshDetail);
        case 'drift':return Response.json({error:{code:'P2_016_SCOPE_SNAPSHOT_CHANGED',retryable:true}},{status:403});
        case 'forbidden':return Response.json({error:{code:'P2_016_FORBIDDEN'}},{status:403});
        case 'unauthenticated':return Response.json({error:{code:'WORKBENCH_UNAUTHENTICATED'}},{status:401});
        case 'missing':return Response.json({error:{code:'P2_016_NOT_FOUND'}},{status:404});
        default:throw new Error('Unknown reread response: '+next);
      }
    }
    if(route==='catalog'&&!headlessCatalog)await pending;
    return Response.json({error:{code,retryable:code==='P2_016_SCOPE_SNAPSHOT_CHANGED'}},{status});
  };
  const restore=new Map<string,PropertyDescriptor|undefined>();
  for(const [key,value] of Object.entries({window:view,document:doc,getComputedStyle:()=>({getPropertyValue:()=>''}),
    requestAnimationFrame:(fn:FrameRequestCallback)=>setTimeout(()=>fn(performance.now()),0),cancelAnimationFrame:clearTimeout,fetch:fetchResponse,indexedDB:{databases:async()=>[]}})){
    restore.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
    Object.defineProperty(globalThis,key,{configurable:true,value});
  }
  const errors:ApiError[]=[];
  const unsubscribe=client.getQueryCache().subscribe(event=>{
    if(event.type==='updated'&&event.action.type==='error'&&event.action.error instanceof ApiError)errors.push(event.action.error);
  });
  let root:ReturnType<typeof createRoot>|undefined;
  try{
    notifyManager.setScheduler(callback=>queueMicrotask(()=>flushSync(callback)));
    client.setQueryDefaults([],{gcTime:Infinity});
    for(const key of [detail,command,unrelated])client.setQueryData(key,'cached');
    client.setQueryData(['session'],principal);
    client.setQueryData(board,route==='catalog'?{pages:[],pageParams:[]}:'cached');
    if(route==='catalog'||checkCatalogPurge)client.setQueryData(catalog,cachedCatalog,{updatedAt:1});
    if(headlessCatalog){
      // Navigation can leave no Workbench observer to run an error effect.
      await assert.rejects(client.fetchQuery({queryKey:catalog,queryFn:({signal})=>readServiceCatalog(signal)}),{code,status:403});
    }else if(route==='catalog'){
      const mounted=createRoot(container);
      root=mounted;
      flushSync(()=>mounted.render(<QueryClientProvider client={client}><MemoryRouter><Session/></MemoryRouter></QueryClientProvider>));
      assert.equal(calls,1,'mounted Workbench requested the catalog');
      assert.equal(useUiStore.getState().sessionError,null);
      assert.deepEqual(errors,[]);
      release();
    }else if(drift&&route==='board'){
      // Start with an actual append. Its old pages and cursor must disappear before the fresh first page.
      client.setQueryData(board,{pages:[{...freshPage,items:[{title:'旧卡片'}],next_cursor:'old-cursor'}],pageParams:[null]});
      const observer=new InfiniteQueryObserver(client,{queryKey:board,initialPageParam:null as string|null,
        queryFn:({signal,pageParam})=>api.board(column,range,pageParam,signal),getNextPageParam:page=>page.next_cursor??undefined});
      await observer.fetchNextPage();
    }else if(route==='detail'){
      client.setQueryData(detail,{pages:[{...freshDetail,item:{...freshDetail.item,title:'旧标题'},next_cursor:'old-cursor'}],pageParams:[null]});
      const observer=new InfiniteQueryObserver(client,{queryKey:detail,initialPageParam:null as string|null,
        // Match the paged WorkbenchDetail read. Direct command preflights
        // have a different scope and never supply the QueryCache cursor.
        queryFn:({signal,pageParam})=>api.detail('ticket',id,pageParam,signal,true),getNextPageParam:page=>page.next_cursor??undefined});
      const read=drift?observer.fetchNextPage({throwOnError:true}):observer.refetch({throwOnError:true});
      await assert.rejects(read,
        {code,status:403});
    }else if(status===401){
      assert.equal(route,'board');
      await assert.rejects(client.fetchQuery({queryKey:board,queryFn:({signal})=>api.board(column,range,null,signal)}),
        {code,status:401});
    }else{
      await assert.rejects(client.fetchQuery({queryKey:board,queryFn:({signal})=>api.board(column,range,null,signal)}),
        {code,status:403});
    }
    if(expected){
      await rereadStarted.promise;
      assert.equal(calls,2);
      assert.equal(client.getQueryState(rejectedKey)?.status,'pending');
      assert.equal(getHoverItemDeniedStatus(actor,{kind:'ticket',id}),null);
      assert.equal(client.getQueryData(rejectedKey),undefined,'no stale result while rereading');
      assert.equal(useUiStore.getState().sessionError,null);
      assert.deepEqual(client.getQueryData(['session']),principal);
      assert.equal(client.getQueryData(unrelated),'cached');
      assert.equal(client.getQueryData(command),'cached','object authority survives drift');
      assert.deepEqual(purges,[]);
      const query=client.getQueryCache().find({queryKey:rejectedKey,exact:true});
      assert.ok(query?.state.fetchMeta,'reread carries the QueryCache marker');
      if(headlessCatalog)assert.equal(query.getObserversCount(),0);
      const reread=query.promise;
      assert.ok(reread);
      if(checkCatalogPurge)assert.deepEqual(client.getQueryData(catalog),cachedCatalog);
      finishReread.open();
      if(expected.error)await assert.rejects(reread,expected.error);
      else await reread;
      if(expected.purge!=='none')await purgeObserved.promise;
      flushSync(()=>{});
      assert.equal(calls,2);
      assert.deepEqual(errors.map(err=>[err.status,err.code]),expected.error?
        [[403,code],[expected.error.status,expected.error.code]]:[[403,code]]);
      assert.equal(useUiStore.getState().sessionError,expected.sessionError);
      if(expected.purge==='session'){
        for(const key of [['session'],board,catalog,detail,command,unrelated])assert.equal(client.getQueryData(key),undefined);
        assert.deepEqual(purges,[{principal:actor,reason:'revoked'}]);
        return;
      }
      assert.deepEqual(client.getQueryData(['session']),principal);
      assert.equal(client.getQueryData(unrelated),'cached');
      if(expected.purge==='item'){
        assert.equal(route,'detail');
        assert.equal(getHoverItemDeniedStatus(actor,{kind:'ticket',id}),expected.error.status);
        assert.equal(client.getQueryData(board),'cached');
        assert.equal(client.getQueryState(board)?.isInvalidated,true);
        assert.equal(client.getQueryData(command),undefined);
        assert.deepEqual(purges,[{principal:actor,kind:'ticket',id,reason:'revoked'}]);
      }else{
        assert.equal(getHoverItemDeniedStatus(actor,{kind:'ticket',id}),null);
        assert.deepEqual(purges,[]);
        assert.equal(client.getQueryData(command),'cached');
        if(route!=='detail')assert.equal(client.getQueryData(detail),'cached');
        if(route==='detail')assert.equal(client.getQueryData(board),'cached');
      }
      if(!expected.error){
        assert.equal(client.getQueryState(rejectedKey)?.status,'success');
        if(route==='board')assert.deepEqual(client.getQueryData(board),{pages:[freshPage],pageParams:[null]});
        else if(route==='catalog')assert.deepEqual(client.getQueryData(catalog),freshCatalog);
        else{
          const data=client.getQueryData<InfiniteData<typeof freshDetail>>(detail);
          assert.ok(data);
          assert.deepEqual(data.pageParams,[null]);
          assert.deepEqual(data.pages.map(page=>page.item.title),['重新读取']);
        }
      }else{
        assert.equal(client.getQueryState(rejectedKey)?.status,'error');
        assert.equal(client.getQueryData(rejectedKey),undefined);
      }
      return;
    }
    await purgeObserved.promise;
    if(status===401){
      assert.equal(calls,1);
      assert.deepEqual(errors.map(err=>[err.status,err.code]),[[401,code]]);
      assert.equal(useUiStore.getState().sessionError,401);
      for(const key of [['session'],board,catalog,detail,command,unrelated])assert.equal(client.getQueryData(key),undefined);
      assert.deepEqual(purges,[{principal:actor,reason:'revoked'}]);
      return;
    }
    assert.deepEqual(errors.map(err=>[err.status,err.code]),[[403,code]]);
    const lost=route!=='detail';
    assert.equal(useUiStore.getState().sessionError,lost?403:null,route+' '+code+' session cleanup');
    assert.deepEqual(client.getQueryData(['session']),lost?undefined:principal);
    assert.equal(client.getQueryData(unrelated),lost?undefined:'cached');
    assert.equal(client.getQueryData(board),lost?undefined:'cached');
    assert.equal(client.getQueryData(detail),undefined);
    assert.equal(client.getQueryData(command),undefined);
    if(route==='catalog')assert.equal(client.getQueryData(catalog),undefined);
    if(!lost)assert.equal(client.getQueryState(board)?.isInvalidated,true);
    assert.equal(calls,1);
    assert.deepEqual(purges,[lost?{principal:actor,reason:'revoked'}:{principal:actor,kind:'ticket',id,reason:'revoked'}]);
  }finally{
    try{root?.unmount();}finally{
      unsubscribe();client.clear();
      for(const [key,prior] of restore){if(prior)Object.defineProperty(globalThis,key,prior);else Reflect.deleteProperty(globalThis,key);}
    }
  }
}
