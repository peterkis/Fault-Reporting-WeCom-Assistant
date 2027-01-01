import {allowTeamReply} from '../app/server/src/conversation-rule-admission.mjs';
import {conversationTopicsSchema,TOPIC_MIGRATION_ID} from '../app/server/scripts/conversation-topics-migrate.mjs';
import {createTimelineProjector,normalizeTimelineSourceRecord} from '../app/server/src/p2-002-timeline-projector.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {ContactChatPage} from '../contracts/workbench_conversation_inbox_contracts.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {IncomingMessage} from 'node:http';
import {Socket} from 'node:net';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createInboxFixtureSuite} from './helpers/wbint-t22-fixture.mjs';
import {seedInboxEvidence,addInboxSession,attachInboxJourney,conversationPost,freshCommand,inboxControlAt,INBOX_IDENTITY_KEY} from './helpers/conversation-inbox-fixture.mjs';
import {appendT22LiveItem} from './helpers/wbint-t22-fixture.mjs';
import {assertP2016Schema} from './helpers/p2-016-schema-assert.mjs';
import {createCommunicationDeliveryWorker} from '../app/server/src/p2-004-communication-delivery-worker.mjs';
import {createConversationInbox} from '../app/server/src/workbench-conversation-inbox.mjs';
import {createPilotWorkbenchAuthorizationAdapter} from '../app/server/src/p2-006-workbench-authorization.mjs';
import type {PostgresPool,PostgresPoolClient} from '../app/server/src/platform/postgres-pool.mjs';
import type {ConversationInboxPage,ConversationInboxSummary,ConversationRelatedPage,ConversationChatEntry,ConversationChatDeliveryPage,ConversationChatItemPage} from '../contracts/workbench_conversation_inbox_contracts.js';
import type {ConversationMessageResult} from '../contracts/workbench_conversation_workspace_contracts.js';

const withT22Fixture=createInboxFixtureSuite();

test('card23 fixture keeps partial Intake invisible to its own live coordinator',async()=>{
 await withT22Fixture(async f=>{
  const reporter='v23-atomic-'+randomUUID();let interleaves=0,visible=-1;
  const intercept=async(text:string,run:()=>Promise<unknown>)=>{
   const result=await run();
   if(text.startsWith('UPDATE channel.message_inbox SET bot_id=')&&interleaves===0){
    interleaves++;await f.runtime.coordinator.runOnce();
    visible=(await f.pool.query<{count:number}>('SELECT count(*)::integer AS count FROM intake.service_intake WHERE reporter_wecom_userid=$1',[reporter])).rows[0]?.count??-1;
   }return result;
  };
  const pool=new Proxy(f.pool,{get(target,property,receiver){
   if(property==='query')return (text:string,values?:unknown[])=>intercept(text,()=>target.query(text,values));
   if(property==='connect')return async()=>{
    const client=await target.connect();
    return new Proxy(client,{get(connection,key,context){
     if(key==='query')return (text:string,values?:unknown[])=>intercept(text,()=>connection.query(text,values));
     return Reflect.get(connection,key,context);
    }});
   };
   return Reflect.get(target,property,receiver);
  }});
  const session=await addInboxSession(pool,{reporter,group:'v23-atomic-group',text:'原子会话准备（合成）'});
  assert.equal(interleaves,1);assert.equal(visible,0,'no partially prepared Intake reaches the projector');
  await f.runtime.coordinator.runOnce();
  const sessions=await f.pool.query<{id:string}>('SELECT id::text FROM conversation.session WHERE service_intake_id=$1::uuid',[session.intakeId]);assert.deepEqual(sessions.rows.map(row=>row.id),[session.id]);
 },{inbox:true,recovery:false});
});

test('default-off preserves the original workspace and rejects the new read views',async()=>{
  await withT22Fixture(async({origin,cookie,sessions})=>{
    const get=(path:string)=>fetch(origin+path,{headers:{cookie}}),id=sessions[0]?.id;assert.ok(id);
    assert.equal((await get('/api/workbench/conversation-inbox')).status,503);assert.equal((await get('/api/workbench/conversations/'+id+'?view=chat')).status,503);
    assert.equal((await get('/api/workbench/conversations/summary')).status,503);
    assert.equal((await get('/api/workbench/conversations')).status,200);const old=await (await get('/api/workbench/conversations/'+id)).json() as Record<string,unknown>;assert.equal(Object.hasOwn(old,'contact_ref'),false);
  });
});

test('waiting_since follows team reception across visible channels independently of individual assignment events',async t=>{
 await withT22Fixture(async f=>{
  const actor=f.principals[0];assert.ok(actor);
  const session=await addInboxSession(f.pool,{reporter:'card25a-wait-private',group:'card25a-wait-group',text:'等待起点一（合成）'});
  await f.pool.query("UPDATE conversation.session SET started_at=timestamp '2026-11-04 08:00:00',created_at=timestamp '2026-11-05 08:00:00',last_activity_at=timestamp '2026-11-05 09:00:00' WHERE id=$1::uuid",[session.id]);
  const detail=async(id=session.id)=>{const response=await fetch(f.origin+'/api/workbench/conversations/'+id+'?view=chat&include_waiting_since=true',{headers:{cookie:f.cookie}});assert.equal(response.status,200);const entry=await response.json() as ConversationChatEntry;await assertP2016Schema('workbench_conversation_chat',entry);return entry;};
  await t.test('never claimed uses started_at even without assignment, independent of last message and created_at',async()=>{
   assert.equal((await f.pool.query('SELECT 1 FROM conversation.assignment WHERE session_id=$1::uuid',[session.id])).rowCount,0);
   assert.equal((await detail()).waiting_since,'2026-11-04 08:00:00');
   await appendT22LiveItem(f.pool,session.id,'报修人新消息不重置等待（合成）');
   assert.equal((await detail()).waiting_since,'2026-11-04 08:00:00');
  });
  await t.test('unrelated control events never start or reset team reception',async()=>{
   for(const [type,at] of [['TAKEOVER','08:10:00'],['RELEASE','08:20:00'],['TAKEOVER','08:30:00'],['RELEASE','08:40:00']] as const){
    await inboxControlAt(f.pool,session.id,actor.id,type,'2026-11-05 '+at);
    assert.equal((await detail()).waiting_since,'2026-11-04 08:00:00');
   }
   const releases=await f.pool.query("SELECT 1 FROM conversation.control_event WHERE session_id=$1 AND event_type='ASSIGNMENT_RELEASED'",[session.id]);
   assert.equal(releases.rowCount,2,'control history remains intact');
  });
  await t.test('a contact uses its earliest visible wait across source, search, queue and page filters',async()=>{
   const older=await addInboxSession(f.pool,{reporter:session.reporter,group:null,text:'另一个独立主题（合成）'});
   await f.pool.query("UPDATE conversation.session SET started_at=timestamp '2026-11-04 07:00:00' WHERE id=$1::uuid",[older.id]);
   const groupPage=await (await fetch(f.origin+'/api/workbench/conversation-inbox?include_waiting_since=true&source=group&q='+encodeURIComponent('等待起点一'),{headers:{cookie:f.cookie}})).json() as ConversationInboxPage;
   const contact=groupPage.items.find(row=>row.anchor_session_id===session.id);assert.ok(contact);assert.equal(contact.matching_topic_count,1);assert.equal(contact.waiting_since,'2026-11-04 07:00:00');
   const groupRef=contact.source_badges.find(row=>row.kind==='group')?.ref;assert.ok(groupRef);
   const page=await (await fetch(f.origin+'/api/workbench/conversation-inbox?include_waiting_since=true&source_group_ref='+groupRef+'&limit=1&q='+encodeURIComponent('等待起点一'),{headers:{cookie:f.cookie}})).json() as ConversationInboxPage;
   assert.equal(page.items[0]?.waiting_since,contact.waiting_since);
   const claim={...freshCommand((await detail()).session.row_version),team_topic:'FIRST'};
   assert.equal((await conversationPost(f.origin,f.cookie,session.id,'takeover',claim)).status,200);
   const mine=await (await fetch(f.origin+'/api/workbench/conversation-inbox?include_waiting_since=true&state=mine&q='+encodeURIComponent('等待起点一'),{headers:{cookie:f.cookie}})).json() as ConversationInboxPage;
   assert.equal(mine.items[0]?.waiting_since,null,'a team claim covers every visible session in this topic');assert.equal((await detail()).waiting_since,null);
   const related=await (await fetch(f.origin+'/api/workbench/conversations/'+session.id+'/related-sessions?include_waiting_since=true',{headers:{cookie:f.cookie}})).json() as ConversationRelatedPage;
   await assertP2016Schema('workbench_conversation_related_page',related);assert.equal(related.items.find(row=>row.session.session_id===older.id)?.waiting_since,null);
   const handler=f.principals[1];assert.ok(handler);
   assert.equal((await conversationPost(f.origin,f.cookie,session.id,'transfer',{...freshCommand((await detail()).session.row_version),target_principal_id:handler.id})).status,200);
   const limited=await (await fetch(f.origin+'/api/workbench/conversation-inbox?include_waiting_since=true&q='+encodeURIComponent('等待起点一'),{headers:{cookie:f.handlerCookie}})).json() as ConversationInboxPage;
   assert.equal(limited.items[0]?.waiting_since,null,'the invisible older Session must not leak its wait');
  });
  await t.test('ended Sessions have no wait even when unassigned',async()=>{
   const ended=await addInboxSession(f.pool,{reporter:'card25a-wait-ended',group:null,text:'已经结束的无人接待主题（合成）',status:'ENDED'});
   assert.equal((await detail(ended.id)).waiting_since,null);
  });
 },{inbox:true,recovery:false});
});

test('legacy entry shapes stay closed while waiting projection is an explicit bounded opt-in',async()=>{
 await withT22Fixture(async f=>{
  const session=f.sessions[0];assert.ok(session);await f.runtime.coordinator.runOnce();
  const inbox='/api/workbench/conversation-inbox',chat='/api/workbench/conversations/'+session.id+'?view=chat',related='/api/workbench/conversations/'+session.id+'/related-sessions';
  const get=async(path:string)=>{const response=await fetch(f.origin+path,{headers:{cookie:f.cookie}});assert.equal(response.status,200);return response.json();};
  for(const assigned of [false,true]){
   for(const value of ['', 'false','true']){
    const query=value?'include_waiting_since='+value:'',page=await get(inbox+(query?'?'+query:'')) as ConversationInboxPage;
    const entry=await get(chat+(query?'&'+query:'')) as ConversationChatEntry,list=await get(related+(query?'?'+query:'')) as ConversationRelatedPage;
    assert.ok(page.items.length>0&&list.items.length>0);
    for(const item of [...page.items,entry,...list.items])assert.equal(Object.hasOwn(item,'waiting_since'),value==='true','legacy exact-key clients must never receive even a null extension by default');
    if(value==='true')assert.equal(entry.waiting_since===null,assigned);
    await assertP2016Schema('workbench_conversation_inbox_page',page);await assertP2016Schema('workbench_conversation_chat',entry);await assertP2016Schema('workbench_conversation_related_page',list);
   }
   if(!assigned){const current=await get(chat) as ConversationChatEntry;assert.equal((await conversationPost(f.origin,f.cookie,session.id,'takeover',{...freshCommand(current.session.row_version),team_topic:'FIRST'})).status,200);}
  }
  // Presentation does not invalidate previously issued cursors or alter their scopes.
  const first=await get(inbox+'?limit=1') as ConversationInboxPage;assert.ok(first.next_cursor);
  const next=await get(inbox+'?limit=1&include_waiting_since=true&cursor='+encodeURIComponent(first.next_cursor)) as ConversationInboxPage;assert.ok(next.items.length);assert.ok(next.items.every(item=>Object.hasOwn(item,'waiting_since')));
  const relatedFirst=await get(related+'?limit=1') as ConversationRelatedPage;assert.ok(relatedFirst.next_cursor);
  const relatedNext=await get(related+'?limit=1&include_waiting_since=true&cursor='+encodeURIComponent(relatedFirst.next_cursor)) as ConversationRelatedPage;assert.ok(relatedNext.items.length);assert.ok(relatedNext.items.every(item=>Object.hasOwn(item,'waiting_since')));
  for(const value of ['', '1','TRUE','yes','true&include_waiting_since=false'])for(const base of [inbox,chat,related])assert.equal((await fetch(f.origin+base+(base.includes('?')?'&':'?')+'include_waiting_since='+value,{headers:{cookie:f.cookie}})).status,400);
  for(const path of ['/api/workbench/conversations/'+session.id+'?include_waiting_since=true','/api/workbench/conversations/'+session.id+'/items?view=chat&include_waiting_since=true','/api/workbench/conversations/'+session.id+'/deliveries?view=chat&include_waiting_since=true','/api/workbench/conversations/summary?include_waiting_since=true'])assert.equal((await fetch(f.origin+path,{headers:{cookie:f.cookie}})).status,400);
 },{inbox:true,recovery:false});
});

test('summary equals complete inbox pagination for each visible account and executes one aggregate data query',async()=>{
 await withT22Fixture(async f=>{
  const actor=f.principals[0],handler=f.principals[1];assert.ok(actor&&handler);
  const waiting=await addInboxSession(f.pool,{reporter:'card25a-summary-a',group:'card25a-summary-group',text:'待接待范围外（合成）'});
  const same=await addInboxSession(f.pool,{reporter:waiting.reporter,group:null,text:'同一联系人的另一个待接待会话（合成）'});
  const assigned=await addInboxSession(f.pool,{reporter:'card25a-summary-b',group:null,text:'已领取可见（合成）'});
  await inboxControlAt(f.pool,assigned.id,actor.id,'TAKEOVER','2026-11-05 09:00:00');
  assert.equal((await conversationPost(f.origin,f.cookie,assigned.id,'transfer',{...freshCommand(2),target_principal_id:handler.id})).status,200);
  const noUnread=await addInboxSession(f.pool,{reporter:'card25a-summary-c',group:null,text:'无未读（合成）'});
  const ended=await addInboxSession(f.pool,{reporter:'card25a-summary-d',group:null,text:'结束仍有未读（合成）',status:'ENDED'});
  const teamWaiting=f.sessions[0];assert.ok(teamWaiting);
  await f.pool.query("UPDATE pilot_ticket.ticket SET resolver_team_id='PILOT_IT' WHERE id=$1::uuid",[teamWaiting.ticketId]);
  await f.pool.query("UPDATE conversation.session SET status='WAITING_USER' WHERE id=$1::uuid",[same.id]);
  await f.runtime.coordinator.runOnce();
  const readThrough=(await f.pool.query<{sequence:string}>('SELECT max(sequence_no)::text AS sequence FROM conversation.item WHERE session_id=$1::uuid',[noUnread.id])).rows[0]?.sequence;assert.ok(readThrough);
  await f.pool.query(`INSERT INTO conversation.read_cursor(principal_id,session_id,last_read_sequence) VALUES($1::uuid,$2::uuid,$3::bigint)`,[actor.id,noUnread.id,readThrough]);
  const handlerReadThrough=(await f.pool.query<{sequence:string}>('SELECT max(sequence_no)::text AS sequence FROM conversation.item WHERE session_id=$1::uuid',[assigned.id])).rows[0]?.sequence;assert.ok(handlerReadThrough);
  await f.pool.query(`INSERT INTO conversation.read_cursor(principal_id,session_id,last_read_sequence) VALUES($1::uuid,$2::uuid,$3::bigint)`,[handler.id,assigned.id,handlerReadThrough]);
  // Preserve retained, expired, INTERNAL and RESTRICTED unread semantics of the existing list.
  await appendT22LiveItem(f.pool,waiting.id,'内部未读（合成）');
  await f.pool.query("UPDATE conversation.item SET visibility='INTERNAL' WHERE session_id=$1::uuid AND id=(SELECT id FROM conversation.item WHERE session_id=$1::uuid ORDER BY sequence_no DESC LIMIT 1)",[waiting.id]);
  await appendT22LiveItem(f.pool,waiting.id,'受限材料不计收件箱未读（合成）');
  await f.pool.query("UPDATE conversation.item SET visibility='RESTRICTED' WHERE session_id=$1::uuid AND id=(SELECT id FROM conversation.item WHERE session_id=$1::uuid ORDER BY sequence_no DESC LIMIT 1)",[waiting.id]);
  await appendT22LiveItem(f.pool,waiting.id,'过期材料不计未读（合成）');
  await f.pool.query("UPDATE conversation.item SET retention_until=platform.local_now()-interval '1 day' WHERE session_id=$1::uuid AND id=(SELECT id FROM conversation.item WHERE session_id=$1::uuid ORDER BY sequence_no DESC LIMIT 1)",[waiting.id]);
  const get=async(path:string,cookie:string)=>{const response=await fetch(f.origin+path,{headers:{cookie}});assert.equal(response.status,200);return response.json();};
  const pages=async(state:string,cookie:string)=>{
   const entries:ConversationInboxPage['items']=[];let cursor:string|null=null;
   do{const page=await get('/api/workbench/conversation-inbox?state='+state+'&limit=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''),cookie) as ConversationInboxPage;entries.push(...page.items);cursor=page.next_cursor;}while(cursor);
   assert.equal(entries.length,new Set(entries.map(row=>row.contact_ref)).size);return entries;
  };
  const snapshots:ConversationInboxSummary[]=[];
  for(const cookie of [f.cookie,f.handlerCookie,f.outsiderCookie]){
   const unassigned=await pages('unassigned',cookie),open=await pages('open',cookie),summary=await get('/api/workbench/conversations/summary',cookie) as ConversationInboxSummary;
   await assertP2016Schema('workbench_conversation_inbox_summary',summary);
   assert.equal(summary.unassigned_contact_count,unassigned.length);assert.equal(summary.my_unread_count,open.reduce((sum,row)=>sum+row.unread_count,0));snapshots.push(summary);
   await get('/api/workbench/conversation-inbox?state=mine&source=direct&q='+encodeURIComponent('无匹配（合成）'),cookie);
   const after=await get('/api/workbench/conversations/summary',cookie) as ConversationInboxSummary;
   assert.equal(after.unassigned_contact_count,summary.unassigned_contact_count);assert.equal(after.my_unread_count,summary.my_unread_count);
  }
  assert.ok((snapshots[0]?.unassigned_contact_count??0)>(snapshots[1]?.unassigned_contact_count??0));assert.ok((snapshots[0]?.my_unread_count??0)>(snapshots[1]?.my_unread_count??0));
  assert.equal(snapshots[2]?.unassigned_contact_count,0);assert.equal(snapshots[2]?.my_unread_count,0);
  const handlerOpen=await pages('open',f.handlerCookie);assert.ok(handlerOpen.some(row=>row.anchor_session_id===assigned.id));assert.ok(handlerOpen.some(row=>row.anchor_session_id===teamWaiting.id));
  assert.equal(handlerOpen.find(row=>row.anchor_session_id===assigned.id)?.unread_count,0);assert.ok(((await pages('open',f.cookie)).find(row=>row.anchor_session_id===assigned.id)?.unread_count??0)>0,'read positions remain personal on a shared visible Session');
  assert.equal(handlerOpen.some(row=>[waiting.id,same.id,ended.id,noUnread.id].includes(row.anchor_session_id)),false);
  const history=await pages('ended',f.cookie);assert.ok(history.some(row=>row.anchor_session_id===ended.id&&row.unread_count>0));
  for(const query of ['?q=x','?source=all','?state=open','?source_group_ref='+'a'.repeat(64),'?limit=1','?cursor=','?unknown=','?state=open&state=open'])assert.equal((await fetch(f.origin+'/api/workbench/conversations/summary'+query,{headers:{cookie:f.cookie}})).status,400);
  assert.equal((await fetch(f.origin+'/api/workbench/conversations/summary')).status,401);
  assert.equal((await fetch(f.origin+'/api/workbench/conversations/summary',{method:'POST',headers:{cookie:f.cookie}})).status,404);
  assert.match((await fetch(f.origin+'/api/workbench/conversations/summary',{headers:{cookie:f.cookie}})).headers.get('cache-control')??'',/no-store/u);
  const captured:{sql:string;values:unknown[]}[]=[];
  let beforeMaterial:(()=>Promise<void>)|null=null;
  const observed:PostgresPool=new Proxy(f.pool,{get(target,property){if(property==='connect')return async()=>{const client=await target.connect();return new Proxy(client,{get(connection,field){if(field==='query')return async(sql:string,values:unknown[]=[])=>{if(sql.includes(' AS scope_valid,')){captured.push({sql,values});await beforeMaterial?.();}return connection.query(sql,values);};const value:unknown=Reflect.get(connection,field);return typeof value==='function'?value.bind(connection):value;}});};const value:unknown=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;}});
  const request=new IncomingMessage(new Socket());request.headers.cookie=f.cookie;
  try{
   const auth=await f.runtime.authenticate.authenticate(request);assert.ok(auth);
   const service=createConversationInbox({pool:observed,authorization:createPilotWorkbenchAuthorizationAdapter({pool:observed}),enabled:true,identityHmacKey:INBOX_IDENTITY_KEY});
   await service.summary(auth,new URL(f.origin+'/api/workbench/conversations/summary'));assert.equal(captured.length,1);
   // Grow only through the existing atomic fixture path, then measure the same data-query count.
   for(let index=0;index<32;index++)await addInboxSession(f.pool,{reporter:'card25a-perf-'+index,group:null,text:'聚合性能主题（合成）'});
   captured.length=0;const start=performance.now();await service.summary(auth,new URL(f.origin+'/api/workbench/conversations/summary'));const elapsed=performance.now()-start;assert.equal(captured.length,1,'material query count is independent of contacts');
   const actual=captured[0];assert.ok(actual);
   const plan=(await f.pool.query('EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) '+actual.sql,actual.values)).rows;
   const sizes=(await f.pool.query('SELECT (SELECT count(*)::integer FROM conversation.session) AS sessions,(SELECT count(*)::integer FROM conversation.item) AS items')).rows[0];
   const times=plan[0]?.['QUERY PLAN'] as {'Execution Time':number;'Planning Time':number}[];assert.ok(times[0]);
   const evidence={sizes,material_queries:captured.length,elapsed_ms:elapsed,execution_ms:times[0]['Execution Time'],planning_ms:times[0]['Planning Time'],plan};
   const evidenceDirectory=process.env.CONVERSATION_INBOX_EVIDENCE_DIR;
   if(evidenceDirectory)await writeFile(join(evidenceDirectory,'card25a-summary-explain.json'),JSON.stringify(evidence,null,2));
   console.log('CARD25A_SUMMARY_EXPLAIN '+JSON.stringify(evidence));
   let entered:()=>void=()=>{},release:()=>void=()=>{};const ready=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
   beforeMaterial=async()=>{entered();await gate;};
   const pending=service.summary(auth,new URL(f.origin+'/api/workbench/conversations/summary'));await ready;
   try{await f.pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1::uuid AND role='ADMIN'",[actor.id]);}finally{release();}
   await assert.rejects(pending,{code:'WORKBENCH_CURSOR_INVALID'},'summary must prove current role/team scope after an asynchronous wait');
  }finally{request.socket.destroy();}
 },{inbox:true,recovery:false});
});
test('same-name people remain separate while a reliable group/direct Journey counts once and scopes every related Session',async()=>{
  await withT22Fixture(async({origin,cookie,outsiderCookie,pool})=>{
    const group=await addInboxSession(pool,{reporter:'ci-private-a',group:'ci-private-g',text:'CI printer'}),journey=await attachInboxJourney(pool,group);
    const direct=await addInboxSession(pool,{reporter:group.reporter,group:null,text:'CI private supplement'});await attachInboxJourney(pool,direct,{journeyId:journey});
    const other=await addInboxSession(pool,{reporter:'ci-private-b',group:'ci-private-g',text:'CI another person'});await attachInboxJourney(pool,other);
    const bot=await addInboxSession(pool,{reporter:group.reporter,group:'ci-private-g',bot:'ci-another-bot',text:'CI another bot'});await attachInboxJourney(pool,bot);
    const get=async(path:string,auth=cookie)=>{const r=await fetch(origin+path,{headers:{cookie:auth}});assert.equal(r.status,200);return r.json();};
    const page=await get('/api/workbench/conversation-inbox?q=CI') as ConversationInboxPage;await assertP2016Schema('workbench_conversation_inbox_page',page);assert.equal(page.items.length,3);assert.equal(new Set(page.items.map(r=>r.contact_ref)).size,3);
    assert.equal((await get('/api/workbench/conversation-inbox?q='+encodeURIComponent('服务受理')) as ConversationInboxPage).items.length,0,'virtual item labels are outside the documented name/topic/Ticket-number search');
    const own=page.items.find(r=>r.anchor_session_id===direct.id||r.anchor_session_id===group.id);assert.ok(own);assert.equal(own.matching_topic_count,1);assert.equal(own.participant_label,'同名报修人');assert.equal(own.unread_count,2);
    const related=await get('/api/workbench/conversations/'+group.id+'/related-sessions') as ConversationRelatedPage;await assertP2016Schema('workbench_conversation_related_page',related);assert.deepEqual(new Set(related.items.map(r=>r.session.session_id)),new Set([group.id,direct.id]));assert.equal(new Set(related.items.map(r=>r.topic_ref)).size,1);assert.ok(related.items.every(r=>r.original_source.kind==='group'));
    const one=await get('/api/workbench/conversations/'+group.id+'/related-sessions?limit=1') as ConversationRelatedPage;assert.ok(one.next_cursor);const two=await get('/api/workbench/conversations/'+group.id+'/related-sessions?limit=1&cursor='+encodeURIComponent(one.next_cursor)) as ConversationRelatedPage;assert.equal(new Set([...one.items,...two.items].map(row=>row.session.session_id)).size,2);
    // Synthetic retained media metadata exercises the new projection's closed
    // output; it is deliberately not a saved asset or a live Provider fetch.
    await pool.query(`UPDATE conversation.item SET safe_content='{"msg_type":"image","has_media":true,"provider_url":"synthetic-provider-canary"}'::jsonb WHERE session_id=$1::uuid AND sequence_no=1`,[direct.id]);
    const media=await get('/api/workbench/conversations/'+direct.id+'/items?view=chat') as ConversationChatItemPage;assert.equal(media.items[0]?.media_availability,'UNAVAILABLE');assert.equal(JSON.stringify(media).includes('synthetic-provider-canary'),false);
    assert.equal((await fetch(origin+'/api/workbench/conversations/'+group.id+'/related-sessions',{headers:{cookie:outsiderCookie}})).status,404);
    for(const canary of ['ci-private-a','ci-private-b','ci-private-g','ci-another-bot','participant_key','channel_account_id','reporter_identity_hash'])assert.equal(JSON.stringify([page,related]).includes(canary),false);
    await pool.query("UPDATE intake.service_intake SET retention_until=platform.local_now()-interval '1 day',retention_until_epoch_ms=platform.physical_epoch_ms()-86400000 WHERE id=$1::uuid",[direct.intakeId]);
    const trimmed=await get('/api/workbench/conversations/'+group.id+'/related-sessions') as ConversationRelatedPage;assert.deepEqual(trimmed.items.map(r=>r.session.session_id),[group.id]);
  },{inbox:true});
});
test('server grouping precedes pagination even when one reporter has over 200 Sessions; cursors are signed and filter bound',async()=>{
  const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null;
  const flag=(v:unknown)=>typeof v==='boolean'?v:null;
  let armed=false,finalReadRan=false,cursorScope:string|null=null;
  const proofFlags=(row:Record<string,unknown>={})=>({
    authenticated:flag(row.authenticated),scope_valid:flag(row.scope_valid),anchor_valid:flag(row.anchor_valid),cursor_valid:flag(row.cursor_valid),
    scope_matches_cursor:cursorScope!==null&&typeof row.readable_scope==='string'?row.readable_scope===cursorScope:null
  });
  let proof=proofFlags();
  const markers=['grouped AS(',' AS scope_valid,',' AS anchor_valid,',' AS cursor_valid,',' AS readable_scope,'];
  const observeRuntimePool=(pool:PostgresPool)=>{
    const queryFor=(owner:PostgresPool|PostgresPoolClient)=>new Proxy(owner.query,{apply(fn,_self,args:unknown[]){
      const [sql,values]=args;
      if(!armed||typeof sql!=='string'||!markers.every(marker=>sql.includes(marker))||args.length>2||!(values===undefined||Array.isArray(values)))return Reflect.apply(fn,owner,args);
      finalReadRan=true;
      return owner.query(sql,values).then(result=>{
        const row=result.rows[0];if(armed&&row)proof=proofFlags(row);
        return result;
      });
    }});
    const query=queryFor(pool),connect=new Proxy(pool.connect,{apply(fn,_self,args){
      if(args.length)return Reflect.apply(fn,pool,args);
      return pool.connect().then(client=>{
        const observed=queryFor(client);
        return new Proxy(client,{get:(c,key)=>key==='query'?observed:Reflect.get(c,key,c)});
      });
    }});
    return new Proxy(pool,{get:(p,key)=>key==='query'?query:key==='connect'?connect:Reflect.get(p,key,p)});
  };
  await withT22Fixture(async({origin,cookie,outsiderCookie,pool,runtime})=>{
    for(let i=0;i<205;i++)await addInboxSession(pool,{reporter:'ci-many-sessions',group:'ci-many-'+i,text:'PAGING many topics'});
    for(let i=0;i<34;i++)await addInboxSession(pool,{reporter:'ci-page-person-'+i,group:'ci-page-group',text:'PAGING separate person'});
    const get=(q:string,auth=cookie)=>fetch(origin+'/api/workbench/conversation-inbox?'+q,{headers:{cookie:auth}});
    const first=await get('q=PAGING');assert.equal(first.status,200);const a=await first.json() as ConversationInboxPage;assert.equal(a.items.length,30);assert.ok(a.next_cursor);assert.equal(Buffer.from(a.next_cursor.split('.')[0]??'','base64url').toString().includes('ci-'),false);
    try{
      const payload:unknown=JSON.parse(Buffer.from(a.next_cursor.split('.')[0]??'','base64url').toString());
      if(record(payload)&&typeof payload.scope==='string')cursorScope=payload.scope;
    }catch{/* The request still exercises the server's cursor validation. */}
    let second:Response;
    armed=true;
    try{second=await get('q=PAGING&cursor='+encodeURIComponent(a.next_cursor));}finally{armed=false;}
    if(second.status!==200){
      const body:unknown=await second.json().catch(()=>null);
      const error_code=record(body)&&record(body.error)&&typeof body.error.code==='string'?body.error.code:null;
      console.log('CONVERSATION_INBOX_PAGE2_DIAG '+JSON.stringify({status:second.status,error_code,final_read_ran:finalReadRan,...proof}));
    }
    assert.equal(second.status,200);const b=await second.json() as ConversationInboxPage;
    const all=[...a.items,...b.items];assert.equal(all.length,35);assert.equal(new Set(all.map(r=>r.contact_ref)).size,35);assert.ok(all.some(r=>r.matching_topic_count===205));assert.equal(b.next_cursor,null);
    assert.equal((await get('q=changed&cursor='+encodeURIComponent(a.next_cursor))).status,400);assert.equal((await get('q=PAGING&cursor='+encodeURIComponent(a.next_cursor),outsiderCookie)).status,400);
    assert.equal((await get('q=PAGING&cursor='+encodeURIComponent(a.next_cursor.slice(0,-1)+'!'))).status,400);
    const cursorAnchor=JSON.parse(Buffer.from(a.next_cursor.split('.')[0]??'','base64url').toString()) as {anchor:string};
    await pool.query("UPDATE conversation.session SET last_activity_at=last_activity_at+interval '1 second' WHERE id=$1::uuid",[cursorAnchor.anchor]);
    assert.equal((await get('q=PAGING&cursor='+encodeURIComponent(a.next_cursor))).status,400,'a changed ordering anchor must reset the cursor');
    console.log('CONVERSATION_INBOX_PAGING '+JSON.stringify({sessions:239,contacts:35,page_sizes:[a.items.length,b.items.length]}));
    const captured:{sql:string;values:unknown[]}[]=[];
    let beforeMaterial:(()=>Promise<void>)|null=null,releaseMaterial:()=>void=()=>{};
    const observed:PostgresPool=new Proxy(pool,{get(target,prop){if(prop==='connect')return async()=>{const client=await target.connect();return new Proxy(client,{get(c,field){if(field==='query')return (sql:string,values:unknown[]=[])=>{if(sql.includes(' AS scope_valid,')){captured.push({sql,values});if(beforeMaterial)return beforeMaterial().then(()=>c.query(sql,values));}return c.query(sql,values);};const value:unknown=Reflect.get(c,field);return typeof value==='function'?value.bind(c):value;}});};const value:unknown=Reflect.get(target,prop);return typeof value==='function'?value.bind(target):value;}});
    const request=new IncomingMessage(new Socket());request.headers.cookie=cookie;
    try{const auth=await runtime.authenticate.authenticate(request);assert.ok(auth);const service=createConversationInbox({pool:observed,authorization:createPilotWorkbenchAuthorizationAdapter({pool:observed}),enabled:true,identityHmacKey:INBOX_IDENTITY_KEY});
      await service.inbox(auth,new URL(origin+'/api/workbench/conversation-inbox?q=PAGING'));assert.equal(captured.length,1,'one bounded batch reads all page material');
      const actual=captured[0];assert.ok(actual);const plan=await pool.query('EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) '+actual.sql,actual.values);
      const value=plan.rows[0]?.['QUERY PLAN'] as { 'Execution Time':number;'Planning Time':number }[];assert.ok(value[0]);
      const directory=process.env.CONVERSATION_INBOX_EVIDENCE_DIR;if(directory)await writeFile(join(directory,'inbox-explain.json'),JSON.stringify(plan.rows,null,2));
      console.log('CONVERSATION_INBOX_EXPLAIN '+JSON.stringify({sessions:239,execution_ms:value[0]['Execution Time'],planning_ms:value[0]['Planning Time'],material_batches:captured.length}));
      let materialEntered:()=>void=()=>{};const entered=new Promise<void>(resolve=>{materialEntered=resolve;}),gate=new Promise<void>(resolve=>{releaseMaterial=resolve;});beforeMaterial=()=>{materialEntered();return gate;};
      const waiting=service.inbox(auth,new URL(origin+'/api/workbench/conversation-inbox?q=PAGING'));await entered;
      await pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1::uuid AND role='ADMIN'",[auth.principal_id]);
      releaseMaterial();await assert.rejects(waiting,{code:'WORKBENCH_CURSOR_INVALID'},'current scope must be proved again after the material wait');
    }finally{releaseMaterial();request.socket.destroy();}
  },{inbox:true,observeRuntimePool});
});
test('related history cursors survive another contact gaining a session and reject changes to their own scope or boundary',async()=>{
  await withT22Fixture(async({origin,cookie,pool,principals})=>{
    const admin=principals[0];assert.ok(admin);
    const reporter='history-cursor-person-a';
    const route=await addInboxSession(pool,{reporter,group:'history-cursor-group-one'});
    const latest=await addInboxSession(pool,{reporter,group:'history-cursor-group-two'});
    await pool.query("UPDATE conversation.session SET last_activity_at=last_activity_at+interval '1 minute' WHERE id=$1::uuid",[latest.id]);
    const get=(cursor?:string)=>fetch(origin+'/api/workbench/conversations/'+route.id+'/related-sessions?limit=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''),{headers:{cookie}});
    const firstCursor=async()=>{
      const response=await get();assert.equal(response.status,200);
      const page=await response.json() as ConversationRelatedPage;
      assert.deepEqual(page.items.map(row=>row.session.session_id),[latest.id]);
      assert.ok(page.next_cursor);return page.next_cursor;
    };
    const expectInvalid=async(cursor:string,reason:string)=>{
      const response=await get(cursor);
      assert.equal(response.status,400,reason);
      assert.equal((await response.json() as {error:{code:string}}).error.code,'WORKBENCH_CURSOR_INVALID',reason);
    };

    const cursor=await firstCursor();
    const other=await addInboxSession(pool,{reporter:'history-cursor-person-b',group:route.group});
    assert.equal((await fetch(origin+'/api/workbench/conversations/'+other.id+'?view=chat',{headers:{cookie}})).status,200);
    const response=await get(cursor);assert.equal(response.status,200);
    const next=await response.json() as ConversationRelatedPage;
    assert.deepEqual(next.items.map(row=>row.session.session_id),[route.id]);assert.equal(next.next_cursor,null);

    const tampered=cursor.replace(/\.(.)/u,(_match,first:string)=>first==='A'?'.B':'.A');
    await expectInvalid(tampered,'modified signature');
    await pool.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id='PILOT_IT'",[admin.id]);
    await expectInvalid(cursor,'changed team binding while the admin can still read both sessions');
    const rebound=await firstCursor();
    await pool.query("UPDATE conversation.session SET last_activity_at=last_activity_at+interval '1 second' WHERE id=$1::uuid",[latest.id]);
    await expectInvalid(rebound,'changed activity time at the page boundary');
    const updated=await firstCursor();
    await addInboxSession(pool,{reporter,group:'history-cursor-group-three'});
    await expectInvalid(updated,'new session for the anchor contact');
  },{inbox:true});
});
test('assignment-derived scope changes invalidate inbox and related cursors while their anchors remain readable',async()=>{
  await withT22Fixture(async({origin,handlerCookie,pool,principals})=>{
    const handler=principals[1];assert.ok(handler);
    const anchor=await addInboxSession(pool,{reporter:'scope-person-a',group:'scope-group',text:'AUTH_SCOPE anchor'});
    const older=await addInboxSession(pool,{reporter:anchor.reporter,group:'scope-older',text:'AUTH_SCOPE older'});
    const other=await addInboxSession(pool,{reporter:'scope-person-b',group:'scope-group',text:'AUTH_SCOPE other'});
    const newlyReadable=await addInboxSession(pool,{reporter:'scope-new-person',group:'scope-group',text:'AUTH_SCOPE newly readable'});
    const newRelated=await addInboxSession(pool,{reporter:anchor.reporter,group:'scope-new-related',text:'AUTH_SCOPE new related'});
    for(const [index,session] of [other,older,anchor,newRelated,newlyReadable].entries())await pool.query("UPDATE conversation.session SET last_activity_at=timestamp '2026-10-16 10:00:00'+($2::integer*interval '1 second') WHERE id=$1::uuid",[session.id,index]);
    const grant=async(id:string)=>{await pool.query("INSERT INTO conversation.assignment(session_id,assignment_status,assigned_principal_id,assigned_by_principal_id,assigned_at) VALUES($1::uuid,'ASSIGNED',$2::uuid,$2::uuid,platform.local_now())",[id,handler.id]);};
    for(const session of [anchor,older,other])await grant(session.id);
    const inbox='/api/workbench/conversation-inbox?q=AUTH_SCOPE&limit=1',related='/api/workbench/conversations/'+anchor.id+'/related-sessions?limit=1';
    const get=(path:string,cursor?:string)=>fetch(origin+path+(cursor?'&cursor='+encodeURIComponent(cursor):''),{headers:{cookie:handlerCookie}});
    const first=await (await get(inbox)).json() as ConversationInboxPage;assert.equal(first.items[0]?.anchor_session_id,anchor.id);assert.ok(first.next_cursor);
    await grant(newlyReadable.id);
    const gained=await get(inbox,first.next_cursor);assert.equal(gained.status,400,'a newly authorized contact before an unchanged boundary must reset pagination');assert.equal((await gained.json() as {error:{code:string}}).error.code,'WORKBENCH_CURSOR_INVALID');
    const reset=await (await get(inbox)).json() as ConversationInboxPage;assert.equal(reset.items[0]?.anchor_session_id,newlyReadable.id);assert.ok(reset.next_cursor);
    await pool.query('DELETE FROM conversation.assignment WHERE session_id=$1::uuid',[other.id]);
    assert.equal((await get(inbox,reset.next_cursor)).status,400,'revoking a non-anchor Session must reset pagination');
    const beforeRelated=await (await get(related)).json() as ConversationRelatedPage;assert.equal(beforeRelated.items[0]?.session.session_id,anchor.id);assert.ok(beforeRelated.next_cursor);
    await grant(newRelated.id);assert.equal((await get(related,beforeRelated.next_cursor)).status,400,'a newly readable related window must reset pagination');
    const afterRelated=await (await get(related)).json() as ConversationRelatedPage;assert.equal(afterRelated.items[0]?.session.session_id,newRelated.id);assert.ok(afterRelated.next_cursor);
    await pool.query('DELETE FROM conversation.assignment WHERE session_id=$1::uuid',[older.id]);assert.equal((await get(related,afterRelated.next_cursor)).status,400);
    assert.equal((await fetch(origin+'/api/workbench/conversations/'+anchor.id+'?view=chat',{headers:{cookie:handlerCookie}})).status,200,'the route anchor remains readable throughout');
  },{inbox:true});
});
test('explicit control conflict, exact historical delivery, same-UUID replay and internal notes keep separate facts',async()=>{
  await withT22Fixture(async({origin,cookie,handlerCookie,pool,sessions})=>{
    const session=sessions[0];assert.ok(session);const path='/api/workbench/conversations/'+session.id;
    await pool.query("UPDATE pilot_ticket.ticket SET resolver_team_id='PILOT_IT' WHERE id=$1::uuid",[session.ticketId]);
    const pair=await Promise.all([conversationPost(origin,cookie,session.id,'takeover',{...freshCommand(),team_topic:'FIRST'}),conversationPost(origin,handlerCookie,session.id,'takeover',{...freshCommand(),team_topic:'FIRST'})]);assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
    const owner=pair[0]?.status===200?cookie:handlerCookie;
    const current=await (await fetch(origin+path+'?view=chat',{headers:{cookie:owner}})).json() as ConversationChatEntry;
    const command={...freshCommand(current.session.row_version),text:'CI exact original reply'},accepted=await conversationPost(origin,owner,session.id,'messages',command);assert.equal(accepted.status,202);const message=await accepted.json() as ConversationMessageResult;
    assert.equal((await conversationPost(origin,owner,session.id,'messages',command)).status,202);
    const replay=await (await fetch(origin+path+'/messages/commands/'+command.client_command_id,{headers:{cookie:owner}})).json() as {state:string;result:ConversationMessageResult};assert.equal(replay.state,'COMMITTED');assert.equal(replay.result.message_id,message.message_id);
    const note=await conversationPost(origin,owner,session.id,'internal-notes',{...freshCommand(current.session.row_version),text:'CI internal only'});assert.equal(note.status,201);const noted=await note.json() as ConversationMessageResult;assert.equal(noted.outbox_id,null);assert.deepEqual(noted.delivery_ids,[]);
    const worker=createCommunicationDeliveryWorker({pool,enabled:true,sender:{send:async()=>({outcome:'ACKNOWLEDGED',provider_message_id:null,error_code:null,retryable:false})}});await worker.runOnce();
    const deliveries=await (await fetch(origin+path+'/deliveries?view=chat&message_ids='+message.message_id,{headers:{cookie:owner}})).json() as ConversationChatDeliveryPage;await assertP2016Schema('workbench_conversation_chat_delivery_page',deliveries);assert.equal(deliveries.items.length,1);assert.equal(deliveries.items[0]?.message_id,message.message_id);assert.equal(deliveries.items[0]?.status,'SENT');
    const items=await (await fetch(origin+path+'/items?view=chat',{headers:{cookie:owner}})).json() as ConversationChatItemPage;await assertP2016Schema('workbench_conversation_chat_item_page',items);
    assert.equal((await pool.query<{count:number}>('SELECT count(*)::integer AS count FROM communication.message WHERE client_command_id=$1::uuid',[command.client_command_id])).rows[0]?.count,1);
    const version=(await pool.query<{version:number}>('SELECT row_version::integer AS version FROM conversation.session WHERE id=$1::uuid',[session.id])).rows[0]?.version;assert.ok(version);
    const release=await conversationPost(origin,owner,session.id,'release',freshCommand(version));assert.equal(release.status,200);assert.equal((await pool.query<{control_mode:string}>('SELECT control_mode FROM conversation.session WHERE id=$1::uuid',[session.id])).rows[0]?.control_mode,'HUMAN');
  },{inbox:true});
});

test('chat reads a historical Message beyond the old 100-Delivery window and keeps its sender after transfer',async()=>{
  await withT22Fixture(async({origin,cookie,handlerCookie,pool,sessions,principals,runtime})=>{
    const session=sessions[0],handler=principals[1];assert.ok(session&&handler);const path='/api/workbench/conversations/'+session.id;
    assert.equal((await conversationPost(origin,cookie,session.id,'takeover',{...freshCommand(),team_topic:'FIRST'})).status,200);
    const version=async()=>{const value=(await pool.query<{value:number}>('SELECT row_version::integer AS value FROM conversation.session WHERE id=$1::uuid',[session.id])).rows[0]?.value;assert.ok(value);return value;};
    const first=await conversationPost(origin,cookie,session.id,'messages',{...freshCommand(await version()),text:'HISTORY precise original'});assert.equal(first.status,202);const receipt=await first.json() as ConversationMessageResult;const deliveryId=receipt.delivery_ids[0];assert.ok(deliveryId);
    await createCommunicationDeliveryWorker({pool,enabled:true,sender:{send:async()=>({outcome:'ACKNOWLEDGED',provider_message_id:'history-synthetic',error_code:null,retryable:false})}}).deliver({deliveryId});
    for(let index=0;index<101;index++)assert.equal((await conversationPost(origin,cookie,session.id,'messages',{...freshCommand(await version()),text:'HISTORY later '+index})).status,202);
    const old=await (await fetch(origin+path+'/deliveries',{headers:{cookie}})).json() as {items:{message_id:string}[]};assert.equal(old.items.length,100);assert.equal(old.items.some(row=>row.message_id===receipt.message_id),false);
    const exact=await (await fetch(origin+path+'/deliveries?view=chat&message_ids='+receipt.message_id,{headers:{cookie}})).json() as ConversationChatDeliveryPage;assert.equal(exact.items.length,1);assert.equal(exact.items[0]?.status,'SENT');
    assert.equal((await conversationPost(origin,cookie,session.id,'transfer',{...freshCommand(await version()),target_principal_id:handler.id})).status,200);
    for(let i=0;i<12;i++){await runtime.coordinator.runOnce();if((await pool.query('SELECT 1 FROM conversation.item WHERE source_type=\'COMMUNICATION_MESSAGE\' AND source_id=$1',[receipt.message_id])).rowCount)break;}
    const items=await (await fetch(origin+path+'/items?view=chat&after_sequence=0&limit=200',{headers:{cookie:handlerCookie}})).json() as ConversationChatItemPage;
    const projected=items.items.filter(item=>item.communication_message_id===receipt.message_id);assert.equal(projected.length,1);assert.equal(projected[0]?.sender_label,'林舟');assert.equal(projected[0]?.sender_category,'HUMAN');
    const ended=sessions[2];assert.ok(ended);const historic=await (await fetch(origin+'/api/workbench/conversations/'+ended.id+'?view=chat',{headers:{cookie}})).json() as ConversationChatEntry;assert.deepEqual(historic.capabilities,[]);
  },{inbox:true});
});

test('timeline rebuild retains topic identity and command replay across reordering and rollback',async()=>{
 await withT22Fixture(async f=>{
  const {id}=await addInboxSession(f.pool,{reporter:'rebuild',group:null,projectInbound:true});
  const options={pool:f.pool,enabled:true},projector=createTimelineProjector(options);
  const rebuild={sessionId:id,projectorName:'CONVERSATION_TIMELINE',projectorVersion:'1',authorized:true};
  const record=(n:number)=>normalizeTimelineSourceRecord({
    schema_version:1,projector_name:rebuild.projectorName,projector_version:rebuild.projectorVersion,
    source_stream:'CHANNEL_MESSAGE_INBOX',source_type:'CHANNEL_MESSAGE',source_id:randomUUID(),projection_variant:'MESSAGE',
    session_id:id,item_type:'USER_MESSAGE',sender_kind:'USER',visibility:'EXTERNAL',text:'合成消息'+n,safe_content:{},
    occurred_at:'2026-08-30 09:00:0'+n,source_ordinal:String(n),privacy_class:'INTERNAL',retention_until:'2099-08-30 09:00:00',
  });
  const first=record(1),second=record(2),third=record(3);
  await projector.rebuildSession({...rebuild,records:[second,third]});
  await conversationTopicsSchema(f.pool,true);
  const timeline=async()=>{
    const r=await fetch(f.origin+'/api/workbench/conversations/'+id+'/contact-items',{headers:{cookie:f.cookie}});
    assert.equal(r.status,200);return r.json() as Promise<ContactChatPage>;
  };
  const target=(await timeline()).items[0];assert.ok(target?.can_split);
  const command={...freshCommand(target.session_version),item_id:target.item_id};
  const split=()=>conversationPost(f.origin,f.cookie,id,'topic-starts',command);
  assert.equal((await split()).status,200);
  const markers=async()=>(await f.pool.query('SELECT * FROM workbench_chat.topic_start WHERE session_id=$1',[id])).rows;
  const before=await markers();assert.equal(before.length,1);
  const input={...rebuild,records:[third,second,first]};
  const failing=createTimelineProjector({...options,faultInjection:{beforeCommit:async()=>{throw Error('ROLLBACK');}}});
  await assert.rejects(failing.rebuildSession(input));
  assert.deepEqual(await markers(),before);
  assert.equal((await timeline()).items.length,2);
  await projector.rebuildSession(input);
  assert.deepEqual(await markers(),before);
  const after=await timeline();
  assert.equal(after.items[1]?.item_id,target.item_id);
  assert.deepEqual(after.items.map(item=>item.starts_topic),[false,true,false]);
  assert.deepEqual(await (await split()).json(),{ok:true,replayed:true});
  const last=after.items[2];assert.ok(last);
  assert.equal((await conversationPost(f.origin,f.cookie,id,'topic-starts',{...freshCommand(last.session_version),item_id:last.item_id})).status,200);
  assert.equal((await markers()).length,2);
  await projector.rebuildSession({...rebuild,records:[first,second,{...third,retention_until:'2026-08-31 09:00:00'}]});
  assert.deepEqual(await markers(),before,'only the expired boundary is removed');
  await f.pool.query('DELETE FROM conversation.item WHERE session_id=$1 AND id=$2',[id,target.item_id]);
  assert.deepEqual(await markers(),[]);
 },{inbox:true,personalRead:false,recovery:false});
});

test('topic migration checks the target, preserves v4 receipts and refuses schema drift',async()=>{
 await withT22Fixture(async f=>{
  const db=(await f.pool.query<{name:string}>('SELECT current_database() AS name')).rows[0]?.name;assert.ok(db);
  const script=fileURLToPath(new URL('../app/server/scripts/conversation-topics-migrate.mjs',import.meta.url));
  const run=(option:string,status:string,expected=db)=>{
    const result=spawnSync(process.execPath,[script,option],{encoding:'utf8',timeout:20000,
      env:{...process.env,PILOT_DATABASE_URL:f.databaseUrl,WORKBENCH_EXPECTED_DATABASE:expected}});
    const error=status.startsWith('TOPIC_');
    assert.equal(result.status,error?1:0,result.stderr);
    assert.deepEqual(JSON.parse(error?result.stderr:result.stdout),{migration_id:TOPIC_MIGRATION_ID,[error?'error_code':'status']:status});
  };
  const receipts=async()=>(await f.pool.query('SELECT * FROM platform.schema_migration ORDER BY migration_id')).rows;
  const before=await receipts();
  run('--apply','TOPIC_DATABASE_MISMATCH',db+'_different');
  run('--check','PENDING');
  assert.equal((await f.pool.query("SELECT to_regnamespace('workbench_chat') AS schema")).rows[0]?.schema,null);
  run('--apply','APPLIED');
  run('--check','NOOP_ALREADY_APPLIED');
  run('--apply','NOOP_ALREADY_APPLIED');
  assert.deepEqual(await receipts(),before);
  await f.pool.query('ALTER TABLE workbench_chat.topic_start ADD COLUMN unexpected text');
  run('--check','TOPIC_SCHEMA_DRIFT');
  run('--apply','TOPIC_SCHEMA_DRIFT');
  await f.pool.query('ALTER TABLE workbench_chat.topic_start DROP COLUMN unexpected, ALTER COLUMN created_at DROP DEFAULT');
  run('--check','TOPIC_SCHEMA_DRIFT');
  assert.deepEqual(await receipts(),before);
 },{inbox:true,personalRead:false,recovery:false});
});

test('contact history spans channels and days, while manual topics follow the visible source and current assignee',async()=>{
 await withT22Fixture(async f=>{
  const group=await addInboxSession(f.pool,{reporter:'contact-one',group:'group-one',text:'原始报修'});
  const direct=await addInboxSession(f.pool,{reporter:group.reporter,group:null,text:'本人回复'});
  await addInboxSession(f.pool,{reporter:group.reporter,group:null,bot:'another-bot',text:'其他应用'});
  await addInboxSession(f.pool,{reporter:'contact-two',group:group.group,text:'其他用户'});
  const history=await addInboxSession(f.pool,{reporter:group.reporter,group:'old-group',status:'ENDED',text:'历史报修'});
  await f.pool.query("UPDATE conversation.item SET occurred_at=occurred_at-interval '1 day' WHERE session_id=$1",[history.id]);
  const path=f.origin+'/api/workbench/conversations/'+group.id+'/contact-items';
  const get=async(query='',cookie=f.cookie)=>{
    const response=await fetch(path+query,{headers:{cookie}});
    assert.equal(response.status,200);return response.json() as Promise<ContactChatPage>;
  };
  const initial=await get();
  assert.equal(initial.topics_enabled,false);
  assert.deepEqual(new Set(initial.items.map(row=>row.session_id)),new Set([group.id,direct.id,history.id]));
  assert.equal(initial.items[0]?.session_id,history.id);
  assert.equal(await conversationTopicsSchema(f.pool,true),'APPLIED');
  assert.equal(await conversationTopicsSchema(f.pool),'NOOP_ALREADY_APPLIED');
  const latest=await get('?limit=2');assert.ok(latest.next_cursor);
  const older=await get('?limit=2&cursor='+encodeURIComponent(latest.next_cursor));
  assert.deepEqual([...older.items,...latest.items].map(x=>x.item_id),initial.items.map(x=>x.item_id));
  assert.equal((await fetch(path,{headers:{cookie:f.outsiderCookie}})).status,404);
  assert.equal((await conversationPost(f.origin,f.cookie,group.id,'takeover',{...freshCommand(group.rowVersion),team_topic:'FIRST'})).status,200);
  const before=await get(),target=before.items.find(row=>row.session_id===group.id&&row.sender_category==='USER');
  assert.ok(target?.can_split);
  const split={...freshCommand(target.session_version),item_id:target.item_id};
  const post=(cookie=f.cookie,session=group.id)=>conversationPost(f.origin,cookie,session,'topic-starts',split);
  assert.equal((await post(f.outsiderCookie)).status,404);
  assert.equal((await post(f.cookie,direct.id)).status,404);
  assert.equal((await post()).status,200);
  assert.deepEqual(await (await post()).json(),{ok:true,replayed:true});
  const all=await get();
  assert.equal(all.topics.length,1);assert.equal(all.topics[0]?.item_id,target.item_id);
  assert.equal(all.items.filter(row=>row.starts_topic).length,1);
  assert.deepEqual(all.items.map(row=>row.item_id),before.items.map(row=>row.item_id));
  const prior=await get('?topic=first'),segment=await get('?topic='+target.item_id);
  assert.equal(segment.items[0]?.item_id,target.item_id);
  assert.deepEqual([...prior.items,...segment.items].map(row=>row.item_id),all.items.map(row=>row.item_id));
  assert.equal((await fetch(path+'?topic='+randomUUID(),{headers:{cookie:f.cookie}})).status,400);
  const handler=f.principals[1];assert.ok(handler);
  assert.equal((await conversationPost(f.origin,f.cookie,group.id,'transfer',{...freshCommand(target.session_version),target_principal_id:handler.id})).status,200);
  const colleague=await get('',f.handlerCookie);
  assert.equal(colleague.topics[0]?.item_id,target.item_id,'handoff preserves shared divisions');
  assert.ok(colleague.items.every(row=>row.session_id===group.id),'the recipient cannot see unrelated private or historical windows');
  const next=await (await fetch(f.origin+'/api/workbench/conversations/'+group.id+'?view=chat&team=true',{headers:{cookie:f.handlerCookie}})).json() as ConversationChatEntry;
  assert.equal(next.team_taken,false,'a session transfer cannot start reception for the new topic');
  const take=()=>conversationPost(f.origin,f.handlerCookie,group.id,'takeover',{...freshCommand(next.session.row_version),team_topic:next.team_topic});
  assert.equal((await take()).status,403,'the assigned session cannot replace current ticket team eligibility');
  await f.pool.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES($1,'DISPATCHER')",[handler.id]);
  assert.equal((await take()).status,200);
  await f.pool.query("DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1 AND role='DISPATCHER'",[handler.id]);
  const added=await appendT22LiveItem(f.pool,group.id,'新接待人的分段');
  const addedRow=(await get('',f.handlerCookie)).items.find(row=>row.item_id===added);
  assert.ok(addedRow?.can_split);
  const second={...freshCommand(addedRow.session_version),item_id:added};
  assert.equal((await conversationPost(f.origin,f.handlerCookie,group.id,'topic-starts',second)).status,200);
  assert.equal((await get()).topics.length,2,'current assignee can mark a second segment visible to the admin');
  assert.equal((await get('?topic='+target.item_id)).items.some(row=>row.item_id===added),false);
  const recipient=f.principals[2];assert.ok(recipient);
  assert.equal((await conversationPost(f.origin,f.cookie,group.id,'transfer',{...freshCommand(addedRow.session_version),target_principal_id:recipient.id,force:true,reason_code:'SYNTHETIC_READ_REVOCATION'})).status,200);
  assert.equal((await conversationPost(f.origin,f.handlerCookie,group.id,'topic-starts',second)).status,404,'lost access prevents replay');

 },{inbox:true,personalRead:false,recovery:false});
});

test('dispatcher can split a related private message and reread only the exact receipt after team reception ends',()=>withT22Fixture(async f=>{
  await conversationTopicsSchema(f.pool,true);
  const group=f.sessions[0],actor=f.principals[1];assert.ok(group&&actor);
  const direct=await addInboxSession(f.pool,{reporter:group.reporter,group:null,projectInbound:true});
  await f.runtime.coordinator.runOnce();
  const roles=await f.pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='DISPATCHER' WHERE principal_id=$1 AND role='HANDLER'",[actor.id]);
  assert.equal(roles.rowCount,1);
  const get=async(id:string,suffix:string)=>{
    const response=await fetch(f.origin+'/api/workbench/conversations/'+id+suffix,{headers:{cookie:f.handlerCookie}});
    assert.equal(response.status,200);
    return response;
  };
  const detail=async(id:string)=>await (await get(id,'?view=chat&team=true')).json() as ConversationChatEntry;
  const first=await detail(group.id);
  assert.equal((await conversationPost(f.origin,f.handlerCookie,group.id,'takeover',{
    ...freshCommand(first.session.row_version),team_topic:first.team_topic,
  })).status,200);
  const timeline=await (await get(group.id,'/contact-items')).json() as ContactChatPage;
  const target=timeline.items.find(item=>item.session_id===direct.id&&item.sender_category==='USER');
  assert.ok(target?.can_split);
  assert.equal((await detail(direct.id)).assignment.assigned_to_me,false);
  const command={...freshCommand(target.session_version),item_id:target.item_id};
  const split=(body=command)=>conversationPost(f.origin,f.handlerCookie,direct.id,'topic-starts',body);
  const created=await split();assert.equal(created.status,200);
  assert.deepEqual(await created.json(),{ok:true,replayed:false});
  const next=await detail(direct.id);
  assert.equal(next.team_taken,false);assert.ok(!next.capabilities.includes('REPLY'));
  assert.deepEqual(await (await split()).json(),{ok:true,replayed:true});
  assert.equal((await split({...command,expected_row_version:command.expected_row_version+1})).status,409);
  assert.equal((await split({...command,client_command_id:randomUUID()})).status,404);
  assert.equal((await f.pool.query('SELECT 1 FROM workbench_chat.topic_start WHERE session_id=$1',[direct.id])).rowCount,1);
  await f.pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1 AND role='DISPATCHER'",[actor.id]);
  assert.equal((await split()).status,404,'the receipt cannot replace current access to the private session');
},{inbox:true,personalRead:false,recovery:false}));

test('team reception permits two accountable authors, never crosses a manual split or the ticket team',()=>withT22Fixture(async f=>{
  const session=f.sessions[0],owner=f.principals[0],peer=f.principals[1];assert.ok(session&&owner&&peer);
  await conversationTopicsSchema(f.pool,true);
  // Freeze just the two persisted timestamps at the same second in this isolated fixture.
  await f.pool.query(`ALTER TABLE communication.message ALTER COLUMN created_at SET DEFAULT date_trunc('second',timestamp 'now');
    ALTER TABLE workbench_chat.topic_start ALTER COLUMN created_at SET DEFAULT date_trunc('second',timestamp 'now')`);
  await f.pool.query("UPDATE pilot_ticket.ticket SET resolver_team_id='PILOT_IT' WHERE id=$1::uuid",[session.ticketId]);
  const path=f.origin+'/api/workbench/conversations/'+session.id;
  const detail=async(cookie=f.cookie)=>{
    const response=await fetch(path+'?view=chat&team=true',{headers:{cookie}});
    assert.equal(response.status,200);
    const entry=await response.json() as ConversationChatEntry;
    await assertP2016Schema('workbench_conversation_chat',entry);
    return entry;
  };
  const post=(cookie:string,action:string,body:Record<string,unknown>)=>conversationPost(f.origin,cookie,session.id,action,body);
  const first=await detail();
  assert.equal(first.team_taken,false);assert.deepEqual(first.capabilities,['TAKEOVER']);
  const claim={...freshCommand(first.session.row_version),team_topic:first.team_topic};
  assert.equal((await post(f.cookie,'takeover',claim)).status,200);
  assert.equal((await post(f.cookie,'takeover',claim)).status,200);
  const b=await detail(f.handlerCookie);
  assert.equal(b.team_taken,true);assert.ok(b.capabilities.includes('REPLY'));assert.equal(b.assignment.assigned_to_me,false);
  const second={...freshCommand(b.session.row_version),team_topic:b.team_topic,text:'第二位同事跟进'};
  assert.equal((await post(f.handlerCookie,'messages',second)).status,202);
  assert.equal((await post(f.handlerCookie,'messages',second)).status,202);
  const a=await detail();
  assert.equal((await post(f.cookie,'messages',{...freshCommand(a.session.row_version),team_topic:a.team_topic,text:'第一位同事回复'})).status,202);
  const sent=await f.pool.query<{delivery:string;actor:string;target:string;recipient:string}>(`SELECT d.id::text AS delivery,m.sender_principal_id::text AS actor,d.target_type AS target,d.target_id AS recipient
    FROM communication.message m JOIN communication.outbox o ON o.message_id=m.id JOIN communication.delivery d ON d.outbox_id=o.id WHERE m.session_id=$1`,[session.id]);
  assert.equal(sent.rows.length,2);assert.deepEqual(new Set(sent.rows.map(r=>r.actor)),new Set([owner.id,peer.id]));
  assert.ok(sent.rows.every(r=>r.target==='PERSON'&&r.recipient===session.reporter));
  let calls=0;
  const sender=createCommunicationDeliveryWorker({pool:f.pool,enabled:true,attemptAdmission:allowTeamReply,
    sender:{send:async()=>{calls++;return {outcome:'ACKNOWLEDGED',provider_message_id:null,error_code:null,retryable:false};}}});
  const [firstReply,waitingReply]=sent.rows;assert.ok(firstReply&&waitingReply);
  await sender.deliver({deliveryId:firstReply.delivery});assert.equal(calls,1);
  const note=await post(f.handlerCookie,'internal-notes',{...freshCommand((await detail()).session.row_version),team_topic:b.team_topic,text:'本条仅限内部'});
  assert.equal(note.status,201);assert.equal((await note.json() as ConversationMessageResult).outbox_id,null);
  await f.runtime.coordinator.runOnce();
  const items=await (await fetch(path+'/contact-items',{headers:{cookie:f.cookie}})).json() as ContactChatPage;
  const start=items.items.find(row=>row.sender_category==='USER');assert.ok(start);
  assert.equal((await post(f.cookie,'topic-starts',{...freshCommand(start.session_version),item_id:start.item_id})).status,200);
  const next=await detail();assert.equal(next.team_taken,false);assert.notEqual(next.team_topic,first.team_topic);
  assert.equal((await post(f.handlerCookie,'messages',{...second,...freshCommand(next.session.row_version)})).status,403);
  const pair=await Promise.all([f.cookie,f.handlerCookie].map(cookie=>
    post(cookie,'takeover',{...freshCommand(next.session.row_version),team_topic:next.team_topic})));
  assert.deepEqual(pair.map(response=>response.status).sort(),[200,409]);
  assert.equal((await detail(f.handlerCookie)).team_taken,true);
  await sender.deliver({deliveryId:waitingReply.delivery});assert.equal(calls,1);
  assert.deepEqual((await f.pool.query('SELECT status,side_effect_state FROM communication.delivery WHERE id=$1',[waitingReply.delivery])).rows,
    [{status:'CANCELLED',side_effect_state:'NOT_ATTEMPTED'}]);
  const now=await detail(f.handlerCookie);
  const fresh={...freshCommand(now.session.row_version),team_topic:now.team_topic,text:'新主题同秒回复'};
  const accepted=await post(f.handlerCookie,'messages',fresh);
  assert.equal(accepted.status,202);
  const result=await accepted.json() as ConversationMessageResult;
  const [deliveryId]=result.delivery_ids;assert.ok(deliveryId);
  const sameSecond=await f.pool.query(`SELECT 1 FROM communication.message m
    JOIN workbench_chat.topic_start mark ON mark.session_id=m.session_id AND mark.created_at=m.created_at
    WHERE m.session_id=$1 AND m.purpose='HUMAN_REPLY'`,[session.id]);
  assert.equal(sameSecond.rowCount,3,'old and new replies share the boundary timestamp');
  await sender.deliver({deliveryId});assert.equal(calls,2,'current topic must deliver in the same second');
  const replay=await post(f.handlerCookie,'messages',fresh);
  assert.equal(replay.status,202);
  assert.deepEqual((await replay.json() as ConversationMessageResult).delivery_ids,[deliveryId]);
  await sender.deliver({deliveryId});assert.equal(calls,2,'replay cannot send twice');
  if(pair[1]?.status===200){
    const transfer=await post(f.cookie,'transfer',{...freshCommand((await detail()).session.row_version),target_principal_id:owner.id});
    assert.equal(transfer.status,200);
  }
  await f.pool.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1",[peer.id]);
  assert.equal((await post(f.handlerCookie,'messages',{...second,...freshCommand((await detail()).session.row_version),team_topic:next.team_topic})).status,404);
  assert.equal((await f.pool.query("SELECT 1 FROM communication.message WHERE session_id=$1 AND purpose='HUMAN_REPLY'",[session.id])).rowCount,3);
},{inbox:true}));

test('contact sex follows the exact retained reporter and current read access, never names, teams or the last message',async()=>{
  await withT22Fixture(async f=>{
    const {first,second,attach}=await seedInboxEvidence(f);
    const auth={headers:{cookie:f.cookie}},list='/api/workbench/conversation-inbox',base='/api/workbench/conversations/';
    const detail=async(id:string,sex=true)=>{
      const response=await fetch(f.origin+base+id+'?view=chat&team=true'+(sex?'&include_participant_sex=true':''),auth);
      assert.equal(response.status,200);return await response.json() as ConversationChatEntry;
    };
    const page=async()=>{
      const r=await fetch(f.origin+list+'?include_participant_sex=true',auth);assert.equal(r.status,200);
      return await r.json() as ConversationInboxPage;
    };
    const cursors=async()=> (await f.pool.query('SELECT session_id,last_read_sequence FROM conversation.read_cursor ORDER BY session_id')).rows;
    const business=async()=> (await f.pool.query(`SELECT id,status,assignee_id,resolver_team_id FROM pilot_ticket.ticket
      WHERE id IN ($1,$2) ORDER BY id`,[first.ticketId,second.ticketId])).rows;
    const initialTickets=await business();
    const before=await cursors(),legacy=await detail(first.id,false);
    assert.equal(Object.hasOwn(legacy,'participant_sex'),false);
    // An explicit query parameter must not bypass the server-side profile switch.
    const request=new IncomingMessage(new Socket());request.headers.cookie=f.cookie;
    try{
      const session=await f.runtime.authenticate.authenticate(request);assert.ok(session);
      const disabled=createConversationInbox({pool:f.pool,authorization:createPilotWorkbenchAuthorizationAdapter({pool:f.pool}),
        enabled:true,reporterProfilesEnabled:false,identityHmacKey:INBOX_IDENTITY_KEY});
      const hidden=await disabled.detail(session,first.id,new URL(f.origin+base+first.id+'?view=chat&include_participant_sex=true'));
      assert.equal(hidden.participant_sex,undefined);
    }finally{request.destroy();}
    const a=await detail(first.id),b=await detail(second.id);
    assert.equal(a.participant_label,b.participant_label);assert.notEqual(a.contact_ref,b.contact_ref);
    assert.deepEqual(a,{...legacy,participant_sex:'FEMALE'});assert.equal(b.participant_sex,'MALE');
    await assertP2016Schema('workbench_conversation_chat',a);
    const inbox=await page();
    await assertP2016Schema('workbench_conversation_inbox_page',inbox);
    assert.equal(inbox.items.find(c=>c.contact_ref===a.contact_ref)?.participant_sex,'FEMALE');
    assert.equal(inbox.items.find(c=>c.contact_ref===b.contact_ref)?.participant_sex,'MALE');
    assert.doesNotMatch(JSON.stringify([a,b,inbox]),/sex_source|sex_proof|reporter_identity_hash|participant_key|source_bot_id/);
    for(const suffix of ['/items?view=chat','/contact-items','/related-sessions']){
      const response=await fetch(f.origin+base+first.id+suffix,auth);assert.equal(response.status,200,suffix);
      assert.doesNotMatch(await response.text(),/participant_sex|sex_source|reporter_sex|sex_proof/);
    }
    assert.deepEqual(await cursors(),before);assert.deepEqual(await business(),initialTickets);
    const copy=await addInboxSession(f.pool,{reporter:first.reporter,group:'cross-group',bot:'other-bot'});
    await attachInboxJourney(f.pool,copy,{name:a.participant_label});
    assert.equal((await detail(copy.id)).participant_sex,undefined);
    const direct=await addInboxSession(f.pool,{reporter:first.reporter,group:null});
    const original=(await f.pool.query<{id:string}>('SELECT id FROM intake.contact_journey WHERE origin_intake_id=$1',[first.intakeId])).rows[0];assert.ok(original);
    await attachInboxJourney(f.pool,direct,{journeyId:original.id});
    assert.equal((await detail(direct.id)).participant_sex,'FEMALE');
    assert.equal((await fetch(f.origin+base+first.id+'?view=chat&include_participant_sex=true',{headers:{cookie:f.outsiderCookie}})).status,404);
    const third=await addInboxSession(f.pool,{reporter:first.reporter,group:'other-group'});
    assert.equal((await detail(third.id)).participant_sex,undefined,'no borrowed profile from a different Session');
    const handler=f.principals[1];assert.ok(handler);
    await f.pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[handler.id]);
    await f.pool.query(`INSERT INTO conversation.assignment(session_id,assignment_status,assigned_principal_id,assigned_by_principal_id,assigned_at)
      VALUES($1,'ASSIGNED',$2,$2,platform.local_now())`,[first.id,handler.id]);
    const sessionOnly=await fetch(f.origin+base+first.id+'?view=chat&include_participant_sex=true',{headers:{cookie:f.handlerCookie}});
    assert.equal(sessionOnly.status,200);
    const restricted=await sessionOnly.json() as ConversationChatEntry;
    assert.equal(restricted.canonical_item,null);
    assert.equal(restricted.participant_sex,undefined,'assignment alone must not expose ticket profile data');
    await attach(third,'MALE');
    assert.equal((await detail(first.id)).participant_sex,undefined,'conflicting sex evidence must disappear');
    assert.equal((await page()).items.find(c=>c.contact_ref===a.contact_ref)?.participant_sex,undefined);
    await f.pool.query("UPDATE intake.ticket_reporter_profile SET reporter_name='他人' WHERE ticket_id=$1",[second.ticketId]);
    assert.equal((await detail(second.id)).participant_sex,undefined);
  },{inbox:true,reporterProfiles:true});
});
