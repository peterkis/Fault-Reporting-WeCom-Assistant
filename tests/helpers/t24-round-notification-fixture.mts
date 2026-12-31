import assert from 'node:assert/strict';
import {withWeb01Fixture} from './web01-workbench-fixture.mjs';
import {seedPersistedIntake} from './p2-015-postgres-harness.mjs';
import {createP2016Runtime} from '../../app/server/src/p2-016-runtime.mjs';
import {listenConversationWorkbenchServer} from '../../app/server/src/p2-006-workbench-http.mjs';
import {createPilotTicketCore} from '../../app/server/src/p1-005-pilot-ticket-core.mjs';
import {migrateMvpNotifications} from '../../app/server/scripts/mvp-notifications-migrate.mjs';
import {migrateTicketStaffCompletion} from '../../app/server/scripts/ticket-staff-completion-migrate.mjs';
import type {T11Fixture} from './t11-completion-fixture.mjs';
import {entryConfig,entryKey} from './p2-g2-yixiaoxiu-fixture.mjs';
import {migrateTicketRoundNotifications} from '../../app/server/scripts/ticket-round-notifications-migrate.mjs';
import {migrateTicketUnassign} from '../../app/server/scripts/ticket-unassign-migrate.mjs';
import {migrateTicketReopenRounds} from '../../app/server/scripts/ticket-reopen-rounds-migrate.mjs';
import {migrateTicketReturnToDispatch} from '../../app/server/scripts/ticket-return-to-dispatch-migrate.mjs';

export async function withT24Fixture(run:(context:T11Fixture & {ticketId:string})=>Promise<void>,{ticketReturnToDispatchEnabled=false,ticketAssignmentEnabled=false,ticketUnassignEnabled=false,ticketConversationSelfHandlingEnabled=false,ticketReopenRoundsEnabled=false,mvpNotificationsEnabled=false,groupNotificationTargets=[],manualRoundConsumption=false,roundNotificationsOff=false,externalSendEnabled=false,closureNotificationUndoWindowMs,claimNotificationUndoWindowMs}:{ticketReturnToDispatchEnabled?:boolean;ticketAssignmentEnabled?:boolean;ticketUnassignEnabled?:boolean;ticketConversationSelfHandlingEnabled?:boolean;ticketReopenRoundsEnabled?:boolean;mvpNotificationsEnabled?:boolean;groupNotificationTargets?:{botId:string;groupId:string}[];manualRoundConsumption?:boolean;roundNotificationsOff?:boolean;externalSendEnabled?:boolean;closureNotificationUndoWindowMs?:number;claimNotificationUndoWindowMs?:number}={}){
  await withWeb01Fixture(async(f:T11Fixture)=>{
    await f.runtime.stop();
    const intake=await seedPersistedIntake({pool:f.pool,text:'合成Bot单聊报修',chatType:'single',requestType:'INCIDENT',status:'RECEIVED'});
    const created=await createPilotTicketCore({pool:f.pool}).createForIntake({intakeId:intake.intakeId,occurredAt:intake.receivedAt,traceId:'t24-fixture'});
    assert.ok(created.ticket);
    const options={pool:f.pool,...(mvpNotificationsEnabled?{workbenchConversationsEnabled:true,workbenchConversationInboxEnabled:true,identityHmacKey:'synthetic-team-topic-key'}:{}),mvpNotificationsEnabled,groupNotificationTargets,publicOrigin:f.origin,listenPort:Number(new URL(f.origin).port),principalIds:[f.principals[0]?.id??'',f.outsider.id,f.principals[1]?.id??''],
      flags:{TICKET_LIFECYCLE_WORKBENCH_ENABLED:true as const,REPORTER_TIMELINE_ENABLED:true,WECOM_TEMPLATE_CARD_ENABLED:true},
      externalSendEnabled,ticketReturnToDispatchEnabled,ticketAssignmentEnabled,ticketUnassignEnabled,ticketConversationSelfHandlingEnabled,ticketReopenRoundsEnabled,ticketSelfHandlingEnabled:true,ticketStaffCompletionEnabled:true,
      ...(closureNotificationUndoWindowMs!==undefined?{closureNotificationUndoWindowMs}:{}),...(claimNotificationUndoWindowMs!==undefined?{claimNotificationUndoWindowMs}:{}),
      reporterOrigin:'https://reporter.example.test',reporterHmacSecret:entryKey,reporterPolicy:'MEMBER_REQUIRED' as const,reporterMemberEntry:entryConfig,
      wecomWebOAuth:{enabled:true,corpId:entryConfig.corpId,agentId:entryConfig.agentId,resolveCode:async()=>{throw Error('NO_REAL_OAUTH');}},
      ticketRoundNotificationsEnabled:!roundNotificationsOff};
    const runtime=createP2016Runtime(options);
    try{
      // Existing T08 host pattern: real HTTP, with automatic worker scheduling omitted only in explicit-consumption tests.
      // Every pre-existing caller keeps normal runtime.start(); no business state or production scheduler is faked.
      if(manualRoundConsumption)await listenConversationWorkbenchServer(runtime.server,{port:Number(new URL(f.origin).port)});
      const started=manualRoundConsumption?{cookies:runtime.authenticate.browserCookies?.()}:await runtime.start();
      assert.ok(started.cookies);await run({...f,runtime,ticketId:created.ticket.id,cookies:started.cookies.map(c=>c.name+'='+c.value),browserCookies:started.cookies});
    }
    finally{await runtime.stop();assert.equal(runtime.server.listening,false);}
  },{ticketSelfHandlingEnabled:true,partialSchemaOnly:true,beforeClosureMigration:async({databaseUrl}:{databaseUrl:string})=>{
    await migrateTicketStaffCompletion({databaseUrl:databaseUrl,mode:'apply'});await migrateTicketRoundNotifications({databaseUrl:databaseUrl,mode:'apply'});
    if(mvpNotificationsEnabled)await migrateMvpNotifications({databaseUrl:databaseUrl,mode:'apply'});
    if(ticketUnassignEnabled||ticketReturnToDispatchEnabled)await migrateTicketUnassign({databaseUrl:databaseUrl,mode:'apply'});
    if(ticketReturnToDispatchEnabled)await migrateTicketReturnToDispatch({databaseUrl:databaseUrl,mode:'apply'});
    // Base withWeb01Fixture(ticketSelfHandlingEnabled:true) formally installs033/039; above installs040. Never fake schema ledger or cycles.
    if(ticketReopenRoundsEnabled)await migrateTicketReopenRounds({databaseUrl:databaseUrl,mode:'apply'});
  }});
}
