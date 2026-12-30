import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rename,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import type {ReporterSelectionRuntime} from '../../app/server/src/manual-reporter-members.mjs';
import {createApplicationMemberVerifier} from '../../app/server/src/wecom-application-member.mjs';
import {createWorkbenchNotificationOptions} from '../../app/server/src/human-workbench-configuration.mjs';
import {createP2016ReporterAccess} from '../../app/server/src/p2-016-reporter-access.mjs';
import {createP2016WeComSender} from '../../app/server/src/p2-016-wecom-sender.mjs';
import {createTicketRoundNotifications} from '../../app/server/src/workbench-ticket-round-notifications.mjs';
import {createCommunicationDeliveryWorker} from '../../app/server/src/p2-004-communication-delivery-worker.mjs';
import {directoryCommand,withDirectoryAdmissionFixture} from './manual-directory-admission.mjs';
import {chooseReporter} from './t43-manual-directory.mjs';
import {withT43Fixture,object,text,type HttpClient} from './t43-full-service-fixture.mjs';
import {get,post,complete} from './t43-service-actions.mjs';

interface Notice {
 id:string;cycle:number;node:string;status:string;side:string;error:string|null;attempts:number;outcome:string|null;
}
async function notices(pool:PostgresPool,ticketId:string){
 return (await pool.query<Notice>(`SELECT d.id::text,c.cycle_no AS cycle,r.node,d.status,d.side_effect_state AS side,
   d.last_error_code AS error,d.attempt_count AS attempts,a.outcome
   FROM communication.ticket_round_notification_binding r
   JOIN pilot_ticket.ticket_handling_cycle c ON c.id=r.cycle_id
   JOIN communication.ticket_notification_binding b ON b.id=r.notification_binding_id
   JOIN communication.delivery d ON d.id=b.delivery_id
   LEFT JOIN communication.delivery_attempt a ON a.delivery_id=d.id AND a.attempt_no=d.attempt_count
   WHERE r.ticket_id=$1 ORDER BY c.cycle_no,r.node`,[ticketId])).rows;
}

// Delay only the return of the Sender's real COMMIT, after its locks release.
function observeCommit(pool:PostgresPool,after:()=>Promise<void>){
 return new Proxy(pool,{get(target,key){
   if(key==='connect')return async()=>new Proxy(await target.connect(),{get(client,property){
     if(property==='query')return async(sql:string,values?:unknown[])=>{
       const result=await client.query(sql,values);
       if(sql==='COMMIT')await after();
       return result;
     };
     const value:unknown=Reflect.get(client,property,client);
     return typeof value==='function'?value.bind(client):value;
   }});
   const value:unknown=Reflect.get(target,key,target);
   return typeof value==='function'?value.bind(target):value;
 }});
}

// Exercise the same bounded, reloaded authorization file and App Sender as
// human-v1. Only the token, conversion, member and outbound HTTP are synthetic.
function fixture(pool:PostgresPool,selection:ReporterSelectionRuntime,openId:string,delegatedId:string|null){
 const {entry,reporterSecret,notifications}=selection;
 const notificationBindingsFile=join(dirname(selection.settings.bindingsFile),selection.identityFile?'targets.json':'round-grants.json');
 const app=createWorkbenchNotificationOptions({memberEntry:entry,notificationBindingsFile,
   appChannelAccountId:notifications.authority.channelAccountId},reporterSecret);
 const reporterAccess=createP2016ReporterAccess({pool,enabled:true,hmacSecret:reporterSecret});
 const project=()=>createTicketRoundNotifications({pool,enabled:true,botId:entry.botId,reporterAccess,
   appNotifications:app,mvpPolicy:true,claimNotificationUndoWindowMs:0}).runOnce();
 const grant=async(state:'REACHABLE'|'UNREACHABLE'|'REVOKED'|'OTHER_NAMESPACE'|'WRONG_APP'='REACHABLE')=>{
   const address=delegatedId||state==='OTHER_NAMESPACE'?{memberUserId:delegatedId??openId}:{openUserId:openId};
   await writeFile(notificationBindingsFile+'.new',JSON.stringify({schemaVersion:1,mentions:[],
     mappingConfigHash:state==='WRONG_APP'?'0'.repeat(64):app.authority.mappingConfigHash,
     mappingProofRef:entry.proofRef,proofKind:'SYNTHETIC',validUntilEpochMs:String(Date.now()+3600000),
     members:[{...address,bindingProofRef:entry.proofRef,accountStatus:'ACTIVE',
       bindingState:state==='REVOKED'?'REVOKED':'VERIFIED',
       messageReachability:state==='UNREACHABLE'?'UNREACHABLE':'REACHABLE'}]}));
   await rename(notificationBindingsFile+'.new',notificationBindingsFile);
 };
 const calls={conversions:0,checks:0,bodies:[] as Record<string,unknown>[],invalid:0};
 const state:{converted:string;active:boolean;unknown:boolean;duringCheck?:()=>Promise<void>;afterCommit?:()=>Promise<void>}={
   converted:openId,active:true,unknown:false};
 const accessTokenProvider=async()=>'synthetic-no-transport';
 const fetchImpl:typeof fetch=async(input,init)=>{
   const url=new URL(input instanceof Request?input.url:String(input));
   if(url.origin!=='https://qyapi.weixin.qq.com'){calls.invalid++;throw Error('Unexpected host');}
   if(url.pathname==='/cgi-bin/batch/userid_to_openuserid'){
     calls.conversions++;
     if(!delegatedId||init?.body!==JSON.stringify({userid_list:[delegatedId]})){calls.invalid++;throw Error('Unexpected conversion');}
     return Response.json({errcode:0,open_userid_list:[{userid:delegatedId,open_userid:state.converted}]});
   }
   if(url.pathname==='/cgi-bin/user/get'){
     calls.checks++;
     if(url.searchParams.get('userid')!==openId){calls.invalid++;throw Error('Unexpected member');}
     await state.duringCheck?.();
     return Response.json({errcode:0,userid:openId,status:state.active?1:2,name:'合成成员'});
   }
   if(url.pathname!=='/cgi-bin/message/send'){calls.invalid++;throw Error('Unexpected path');}
   calls.bodies.push(object(JSON.parse(String(init?.body))));
   if(state.unknown)throw Error('Synthetic response lost after send');
   return Response.json({errcode:0,msgid:'synthetic-ack-'+calls.bodies.length});
 };
 const sender=createP2016WeComSender({gateway:{getAuthenticatedClient:()=>{calls.invalid++;throw Error('No Bot sender');}},
   enabled:true,cardEnabled:true,mvpPolicy:true,linkMode:'MEMBER_REQUIRED',origin:'https://entry.test',
   allowedHosts:['entry.test'],reporterAccess,appRoundNotifications:{pool:observeCommit(pool,async()=>{await state.afterCommit?.();}),notifications:app,
     agentId:Number(entry.agentId),accessTokenProvider,fetchImpl,
     applicationMemberVerifier:createApplicationMemberVerifier({accessTokenProvider,fetchImpl})}});
 const worker=createCommunicationDeliveryWorker({pool,enabled:true,sender});
 const deliver=async(id:string)=>{await worker.deliver({deliveryId:id});assert.equal(calls.invalid,0);};
 function card(index:number){
   const body=calls.bodies[index];assert.ok(body);
   assert.ok(body.touser===openId&&body.agentid===Number(entry.agentId));
   assert.equal(body.msgtype,'template_card');
   const card=object(body.template_card),url=new URL(text(object(card.card_action).url));
   assert.equal(url.origin,'https://entry.test');
   assert.match(url.pathname,/^\/wecom\/yixiaoxiu\/tickets\/[\w-]{32}$/u);
   assert.equal(url.search+url.hash,'');
   assert.deepEqual(card.jump_list,[{type:1,title:'查看处理进度',url:url.href}]);
   assert.equal(card.sub_title_text,'处理进度请通过下方本人入口查看。');
   assert.ok(!/MRD_PRIVATE|MRD_EDITED|合成设备已恢复|张明|李宁|1380000|FEMALE|MALE|性别|电话|内部|手填|人工代录|manual_binding/u.test(JSON.stringify(card)));
   return text(url.pathname.split('/').at(-1));
 }
 return {calls,state,grant,project,deliver,card};
}

async function action(client:HttpClient,id:string,verb:string,fields:Record<string,unknown>={}){
 const path='/api/tickets/'+id,current=await get(client,path);
 const body={client_command_id:randomUUID(),expected_version:current.version,reason_code:'MRD_HANDLING',...fields};
 await post(client,path+'/'+verb,body);
 if(verb==='take-and-start')await post(client,path+'/'+verb,body);
 return get(client,path);
}
export async function checkDelegatedRounds(){
 await withT43Fixture(async f=>{
   const [admin,handler]=f.staff,[owner,other]=f.members,selection=f.directory?.options.selection;
   assert.ok(admin&&handler&&owner&&other&&selection);
   const {calls,state,grant,project,deliver,card}=fixture(f.pool,selection,'t43-open-A','synthetic-A');
   const {reporter}=await chooseReporter(admin);
   const body={schema_version:2,client_command_id:randomUUID(),source:'PHONE',description:'打印机无法打印，MRD_PRIVATE',
     location:{unknown:true,text:null},reporter:{...reporter,contact:'MRD_EDITED',contact_edited:true}};
   const result=await admin.post('/api/workbench/reports',body);assert.equal(result.status,202);
   const id=text(object(result.body.ticket).id),path='/api/tickets/'+id;
   assert.equal((await admin.post('/api/workbench/reports',body)).status,200);
   const list=()=>notices(f.pool,id);
   const team={resolver_team_id:'PILOT_IT'};
   const assignment={...team,communication_choice:'RETAIN_CURRENT',sessions:[]};
   await grant();
   await action(admin,id,'assign',{...assignment,target_principal_id:f.principals[0]});
   await project();assert.deepEqual(await list(),[]);
   await action(admin,id,'accept-for-later',team);
   await Promise.all([project(),project()]);assert.equal((await list()).length,1);
   await action(admin,id,'take-and-start',team);
   await action(admin,id,'transfer-assignment',{...assignment,target_principal_id:f.principals[1]});
   await project();assert.equal((await list()).length,1);
   const first=(await list())[0];assert.ok(first);await deliver(first.id);
   assert.equal((await list())[0]?.status,'SENT');
   const ref=card(0),link='/api/reporter/tickets/'+ref;
   assert.equal((await owner.get(link)).status,200);assert.equal((await other.get(link)).status,404);
   await complete(handler,await get(handler,path),'MRD_PRIVATE');
   await project();const completion=(await list())[1];assert.ok(completion);await deliver(completion.id);
   assert.equal(card(1),ref);
   const reopen=()=>action(admin,id,'reopen',{note:'MRD_PRIVATE',external_visible:false});
   await reopen();await project();assert.equal((await list()).length,2);
   const started=await action(handler,id,'take-and-start',team);
   await project();await project();const second=(await list())[2];assert.ok(second);
   await deliver(second.id);assert.equal(card(2),ref);
   await complete(handler,started,'MRD_PRIVATE');await project();
   const last=(await list())[3];assert.ok(last);
   state.unknown=true;await deliver(last.id);await project();await deliver(last.id);
   assert.equal(calls.bodies.length,4);assert.equal(card(3),ref);
   assert.deepEqual((await list()).map(n=>[n.cycle,n.node,n.status,n.attempts,n.side,n.outcome]),[
     [1,'FIRST_HANDLING','SENT',1,'ACKNOWLEDGED','SENT'],[1,'STAFF_COMPLETED','SENT',1,'ACKNOWLEDGED','SENT'],
     [2,'FIRST_HANDLING','SENT',1,'ACKNOWLEDGED','SENT'],
     [2,'STAFF_COMPLETED','RECONCILIATION_REQUIRED',1,'UNKNOWN','RECONCILIATION_REQUIRED']]);
   assert.equal((await list())[3]?.error,'APP_NOTIFICATION_RECONCILIATION_REQUIRED');
   const visible=await get(admin,path+'/deliveries');assert.ok(Array.isArray(visible.items));
   const trace=visible.items.map(object).find(item=>item.delivery_id===last.id);
   assert.equal(trace?.status,'RECONCILIATION_REQUIRED');assert.equal(trace?.side_effect_state,'UNKNOWN');
   assert.ok(!/manual_binding|target_id|MRD_PRIVATE|MRD_EDITED|application_member_id/u.test(JSON.stringify(visible)));
   assert.equal((await get(admin,path)).status,'COMPLETED');
   state.unknown=false;await reopen();
   await action(admin,id,'take-and-start',team);await project();
   const remap=(await list())[4];assert.ok(remap);
   state.converted='t43-open-B';await deliver(remap.id);
   assert.equal((await list())[4]?.error,'APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
   state.converted='t43-open-A';
   await complete(admin,await get(admin,path),'MRD_PRIVATE');await project();
   const old=(await list())[5];assert.ok(old);
   state.duringCheck=async()=>{await reopen();};
   await deliver(old.id);
   assert.equal((await list())[5]?.error,'APP_NOTIFICATION_BINDING_INVALID');
   assert.equal((await get(admin,path)).status,'REOPENED');
   assert.equal(calls.bodies.length,4);
   assert.equal(calls.conversions,6);assert.equal(calls.checks,5);
   const hand=await f.manualReport('打印机无法打印，请协助处理');assert.ok(hand.ticketId);
   await action(admin,hand.ticketId,'take-and-start',team);
   await project();assert.deepEqual(await notices(f.pool,hand.ticketId),[]);
   assert.equal(f.senderCalls.length,0);
 },{reporterDirectory:true,syntheticDelivery:true});
}

// The original callback remains available even when no delivery is authorized.
export async function checkDirectRounds(){
 await withDirectoryAdmissionFixture(async f=>{
   const {pool,options,request,pick,origin,backendOrigin}=f,cookie=f.cookies[0],selection=options.selection;
   assert.ok(cookie&&selection);
   const {calls,state,grant,project,deliver,card}=fixture(pool,selection,'app-direct',null);
   const bootstrap=await fetch(backendOrigin+'/api/lifecycle/bootstrap',{headers:{cookie}});
   const csrf=text(object(await bootstrap.json()).csrf_token);
   const create=async()=>{
     const command=directoryCommand(await pick('李宁'));
     const result=await request('reports',command);
     assert.equal(result.status,202);assert.equal(result.body.manual_contact_required,true);
     const id=text(object(result.body.ticket).id),path=backendOrigin+'/api/tickets/'+id;
     const detail=object(await (await fetch(path,{headers:{cookie}})).json());
     const start={client_command_id:randomUUID(),expected_version:detail.version,reason_code:'MRD_START',resolver_team_id:'PILOT_IT'};
     const response=await fetch(path+'/take-and-start',{method:'POST',headers:{cookie,origin,
       'idempotency-key':start.client_command_id,'x-csrf-token':csrf,'content-type':'application/json',
       'if-match':'"'+String(start.expected_version)+'"'},body:JSON.stringify(start)});
     assert.equal(response.status,200);
     return {id,intake:text(result.body.intake_id)};
   };
   const first=await create();
   for(const disabled of ['OTHER_NAMESPACE','UNREACHABLE','WRONG_APP'] as const){
     await grant(disabled);await project();assert.deepEqual(await notices(pool,first.id),[]);
   }
   assert.equal((await pool.query(`SELECT 1 FROM workbench_reporter.manual_report_contact c
     JOIN pilot_ticket.ticket t ON t.source_intake_id=c.intake_id WHERE t.id=$1 AND t.status='IN_PROGRESS'
     AND c.contact='2233' AND c.contact_source='MANUAL'`,[first.id])).rowCount,1);
   await grant();await project();
   const delivery=(await notices(pool,first.id))[0];assert.ok(delivery);
   await deliver(delivery.id);await project();await deliver(delivery.id);
   assert.equal((await notices(pool,first.id))[0]?.status,'SENT');card(0);
   for(const mode of ['REVOKE','REBOUND','COMMIT','INACTIVE']){
     await grant();const next=await create();await project();
     const pending=(await notices(pool,next.id))[0];assert.ok(pending);
     if(mode==='COMMIT')state.afterCommit=()=>grant('REVOKED');
     else delete state.afterCommit;
     state.duringCheck=async()=>{
       if(mode==='REVOKE')await grant('REVOKED');
       if(mode==='REBOUND')await pool.query("UPDATE workbench_reporter.manual_report_contact SET application_member_id='another' WHERE intake_id=$1",[next.intake]);
       if(mode==='INACTIVE')state.active=false;
     };
     await deliver(pending.id);await project();
     const [denied]=await notices(pool,next.id);assert.ok(denied);
     assert.deepEqual([denied.id,denied.status,denied.side,denied.attempts,denied.outcome],
       [pending.id,'DEAD_LETTER','NOT_ATTEMPTED',1,'DEAD_LETTER']);
     assert.equal(denied.error,mode==='INACTIVE'?'APP_NOTIFICATION_RECIPIENT_UNQUALIFIED':'APP_NOTIFICATION_NOT_AUTHORIZED');
   }
   assert.equal(calls.bodies.length,1);assert.equal(calls.checks,5);assert.equal(calls.conversions,0);
 },{ticketSelfHandlingEnabled:true});
}

export async function checkAutomaticRounds(){
 await withT43Fixture(async f=>{
   const admin=f.staff[0],directory=f.directory,selection=directory?.options.selection;
   assert.ok(admin&&directory&&selection);
   const {calls,state,project,deliver,card}=fixture(f.pool,selection,'t43-open-A',null);
   await directory.authorize();
   const create=async()=>{
     const {reporter}=await chooseReporter(admin);
     const result=await admin.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),source:'PHONE',
       description:'打印机无法打印，MRD_PRIVATE',location:{unknown:true,text:null},reporter});
     assert.equal(result.status,202);
     const id=text(object(result.body.ticket).id);
     await action(admin,id,'take-and-start',{resolver_team_id:'PILOT_IT'});
     await project();
     const [first]=await notices(f.pool,id);assert.ok(first);
     return {id,first};
   };
   const {id,first}=await create();
   await deliver(first.id);assert.equal((await notices(f.pool,id))[0]?.status,'SENT');
   await complete(admin,await get(admin,'/api/tickets/'+id),'MRD_PRIVATE');
   await project();const done=(await notices(f.pool,id))[1];assert.ok(done);
   await deliver(done.id);assert.equal((await notices(f.pool,id))[1]?.status,'SENT');
   assert.equal(card(0),card(1));
   const blocked=await create();
   state.duringCheck=async()=>{await directory.authorize([],String(Date.now()-10));};
   await deliver(blocked.first.id);
   assert.notEqual((await notices(f.pool,blocked.id))[0]?.status,'SENT');
   assert.equal(calls.bodies.length,2);assert.equal(calls.conversions,0);assert.equal(calls.invalid,0);
   assert.equal(calls.checks,3);
 },{reporterDirectory:true,syntheticDelivery:true,appOnly:true,manualMemberH5:true,localContacts:'automatic'});
}
