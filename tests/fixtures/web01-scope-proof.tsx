import assert from 'node:assert/strict';
import {DOMParser} from '@xmldom/xmldom';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router';
import {QueryClientProvider,type QueryClient} from '@tanstack/react-query';
import {api,ApiError,type BoardColumn,type BoardCompletionRange,type Principal} from '../../app/pc-admin/src/api/client';
import {WorkbenchPage} from '../../app/pc-admin/src/app/Workbench';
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

function Session(){
  const denied=useUiStore(state=>state.sessionError);
  return denied?null:<WorkbenchPage principal={principal} realtime={{status:'disabled',lastReadAt:null}}
    navigationBlocked={false} setNavigationBlocked={()=>{}}/>;
}

export async function verifyScopeProof(client:QueryClient,moduleUrl:string){
  const params=new URLSearchParams(new URL(moduleUrl).hash.slice(1)),route=params.get('route'),code=params.get('code');
  assert.ok(route==='board'||route==='detail'||route==='catalog');
  assert.ok(code==='P2_016_FORBIDDEN'||code==='P2_016_SCOPE_SNAPSHOT_CHANGED');

  const doc=new DOMParser().parseFromString('<html><body/></html>','text/html'),container=doc.createDocumentFragment();
  for(const target of [doc,container]){
    const events=new EventTarget();
    Object.assign(target,{addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});
  }
  const view=Object.assign(new EventTarget(),{document:doc,HTMLIFrameElement:class{},setTimeout,clearTimeout,setInterval,clearInterval,matchMedia:()=>Object.assign(new EventTarget(),{matches:true})});
  Object.defineProperty(doc,'defaultView',{value:view});
  Object.assign(doc.documentElement,{toggleAttribute:(name:string,on:boolean)=>on?doc.documentElement.setAttribute(name,''):doc.documentElement.removeAttribute(name)});
  Object.assign(doc,{querySelector:()=>null,querySelectorAll:()=>[]});
  let release=()=>{},calls=0;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const target=route==='catalog'?'/api/workbench/service-catalog':route==='board'?'/api/workbench/board':'/api/workbench/items/ticket/'+id;
  const fetchResponse:typeof fetch=async(input)=>{
    const url=new URL(input instanceof Request?input.url:String(input),'http://fixture.invalid');
    if(route==='catalog'&&url.pathname==='/api/workbench/board'){
      const col=url.searchParams.get('column');
      return Response.json({items:[],column:col,next_cursor:null,range:{mode:range,from:'2026-11-01 00:00:00',
        until:'2026-11-03 00:00:00',timezone:'Asia/Shanghai'},...(col==='handled'?{group_counts:{completed:0,dismissed:0}}:{})});
    }
    assert.equal(url.pathname,target);
    calls++;
    if(route==='catalog')await pending;
    return Response.json({error:{code,retryable:code==='P2_016_SCOPE_SNAPSHOT_CHANGED'}},{status:403});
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
    client.setQueryDefaults([],{gcTime:Infinity});
    for(const key of [detail,command,unrelated])client.setQueryData(key,'cached');
    client.setQueryData(['session'],principal);
    client.setQueryData(board,route==='catalog'?{pages:[],pageParams:[]}:'cached');
    if(route==='catalog'){
      client.setQueryData(catalog,{schema_version:1,catalog_version:'before',categories:[]},{updatedAt:1});
      const mounted=createRoot(container);
      root=mounted;
      flushSync(()=>mounted.render(<QueryClientProvider client={client}><MemoryRouter><Session/></MemoryRouter></QueryClientProvider>));
      assert.equal(calls,1,'mounted Workbench requested the catalog');
      assert.equal(useUiStore.getState().sessionError,null);
      assert.deepEqual(errors,[]);
      release();
      const start=performance.now();
      while(useUiStore.getState().sessionError===null && performance.now()-start<2000){
        await new Promise(resolve=>setTimeout(resolve,10));
      }
    }else{
      const read:(signal:AbortSignal)=>Promise<unknown>=route==='board'?(signal)=>api.board(column,range,null,signal)
        :(signal)=>api.detail('ticket',id,null,signal);
      await assert.rejects(client.fetchQuery({queryKey:route==='board'?board:detail,queryFn:({signal})=>read(signal)}),
        {code,status:403});
    }
    await new Promise(resolve=>setTimeout(resolve,0));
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
  }finally{
    try{root?.unmount();}finally{
      unsubscribe();client.clear();
      for(const [key,prior] of restore){if(prior)Object.defineProperty(globalThis,key,prior);else Reflect.deleteProperty(globalThis,key);}
    }
  }
}
