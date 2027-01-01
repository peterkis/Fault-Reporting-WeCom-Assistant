import {createP2G1TestAuthentication} from '../src/p2-g1-test-authentication.mjs';
import type { P2016ClosureFactory, ClosureNotificationInput } from '../src/p2-016-runtime.mjs';
import type { PostgresPool } from '../src/platform/postgres-pool.mjs';
import { createThirdPartyStaffDirectoryProcessOptions, requireStaffDirectorySchema } from '../src/p2-007-third-party-staff-directory.mjs';
import { pathToFileURL } from 'node:url';
import { runApp,runGateway,runWorker } from './p2-g1-process-role.mjs';
import { createP2016Runtime } from '../src/p2-016-runtime.mjs';
import { createP2016ReporterAccess } from '../src/p2-016-reporter-access.mjs';
import { createP2016TicketNotificationProjector } from '../src/p2-016-ticket-notification-projector.mjs';
import { createP2016RealtimeProjector } from '../src/p2-016-realtime-projector.mjs';
import { createP2016OrchestrationWorker } from '../src/p2-016-orchestration-adapters.mjs';
import { createP2016WeComSender } from '../src/p2-016-wecom-sender.mjs';
import { createP2016InboundScope } from '../src/p2-016-inbound-scope.mjs';
import { createChannelMessageInbox } from '../src/p1-003-channel-message-inbox.mjs';
import { createP2016DirectIntakeProcessor, P2016_DIRECT_IDLE_TIMEOUT_MS } from '../src/p2-016-direct-intake.mjs';
import { createTicketClosureService } from '../src/p1-010-ticket-auto-completion.mjs';
import { createTicketActionService } from '../src/p1-006-ticket-state-actions.mjs';
import { P2016_LIVE_FUSES,P2016_TEST_FLAGS } from '../src/p2-016-live-configuration.mjs';
import { createWeComWorkbenchAuthentication } from '../src/p2-016-workbench-wecom-auth.mjs';
import {requireServiceClosureSchema} from './service-closure-migrate.mjs';
import {requireCompletionDismissalSchema} from './completion-dismissal-migrate.mjs';
import {requireNotificationVocabularySchema} from './notification-vocabulary-migrate.mjs';
import {requireSystemClosureRestoreSchema} from './system-closure-restore-migrate.mjs';
import {requireTicketTerminalAtSchema} from './ticket-terminal-at-migrate.mjs';
import {requireWorkbenchSchemas,workbenchReleaseSchemaChecks} from '../src/workbench-schema-readiness.mjs';

const access=(pool: PostgresPool)=>createP2016ReporterAccess({pool,enabled:true,hmacSecret:process.env.P2_016_REPORTER_HMAC_SECRET as string});
export async function main(argv=process.argv.slice(2)){
  if(typeof process.send!=='function'||argv.length!==1||!['--role=app','--role=worker','--role=gateway'].includes((argv[0] as string)))throw new Error('P2_016_ROLE_INVALID');
  if((process.env.P2_G1_GATEWAY_ENABLED==='true'||process.env.P2_G1_SENDER_ENABLED==='true')&&P2016_LIVE_FUSES.some(k=>process.env[k]!=='true')&&argv[0]==='--role=gateway')throw new Error('P2_016_LIVE_APPROVAL_REQUIRED');
  if(argv[0]==='--role=app'){
    const workbenchLoginEnabled=process.env.WORKBENCH_WECOM_LOGIN_ENABLED==='true';
    const publicOrigin=process.env.WORKBENCH_PUBLIC_ORIGIN;
    return runApp({
      publicOrigin:workbenchLoginEnabled?publicOrigin:null,
      externalSendEnabled:process.env.WORKBENCH_EXTERNAL_SEND_ENABLED==='true',
      ...(workbenchLoginEnabled?{}:{fixtureAuthentication:createP2G1TestAuthentication}),
      authenticationFactory:workbenchLoginEnabled?async({pool,publicOrigin:resolvedOrigin})=>{
        const auth=createWeComWorkbenchAuthentication({pool,publicOrigin:resolvedOrigin,corpId:process.env.CORP_ID as string,
          agentId:process.env.APP_ID as string,appSecret:process.env.APP_SECRET as string,identityHashKey:process.env.PILOT_LOG_IDENTITY_HASH_KEY as string});
        await auth.initialize();
        return auth;
      }:null,
      runtimeFactory:options=>createP2016Runtime({...options,...createThirdPartyStaffDirectoryProcessOptions({pool:options.pool,role:'APP'}),workbenchAuthentication:workbenchLoginEnabled?options.authentication:null,flags:P2016_TEST_FLAGS,
        reporterOrigin:process.env.P2_016_REPORTER_ORIGIN,reporterHmacSecret:process.env.P2_016_REPORTER_HMAC_SECRET,
        allowedHosts:(process.env.P2_016_REPORTER_ALLOWED_HOSTS as string).split(',')}),
    });
  }
  if(argv[0]==='--role=gateway')return runGateway({
    beforeReady:async input=>{
      await requireServiceClosureSchema(input);await requireCompletionDismissalSchema(input);await requireNotificationVocabularySchema(input);await requireSystemClosureRestoreSchema(input);await requireTicketTerminalAtSchema(input);
      requireWorkbenchSchemas(await workbenchReleaseSchemaChecks(input.pool),'P2_016');
    },
    intakeFactory:({pool,identityHashKey})=>{
      const scope=createP2016InboundScope({bot_id:process.env.WECOM_BOT_ID,person_hashes:(process.env.P2_016_TEST_USER_TARGET_HASHES as string).split(','),group_hashes:(process.env.P2_016_TEST_GROUP_TARGET_HASHES as string).split(',')});
      const inbox=createChannelMessageInbox({pool}),processor=createP2016DirectIntakeProcessor({idleTimeoutMs:P2016_DIRECT_IDLE_TIMEOUT_MS,identityHmacKey:identityHashKey});
      return {accept:input=>scope.accepts((input as { message?: unknown }).message)?inbox.accept(input,processor):Promise.resolve({ok:false,error:{code:'P2_016_INBOUND_SCOPE_REJECTED',retryable:false}})};
    },
    senderFactory:({pool,...options})=>createP2016WeComSender({...options,closureNotifications:{pool},cardEnabled:true,reporterAccess:access(pool),
      origin:process.env.P2_016_REPORTER_ORIGIN as string,allowedHosts:(process.env.P2_016_REPORTER_ALLOWED_HOSTS as string).split(',')}),
  });
  return runWorker({beforeReady:async input=>{
    await requireServiceClosureSchema(input);await requireStaffDirectorySchema(input);await requireCompletionDismissalSchema(input);await requireNotificationVocabularySchema(input);await requireSystemClosureRestoreSchema(input);await requireTicketTerminalAtSchema(input);
    requireWorkbenchSchemas(await workbenchReleaseSchemaChecks(input.pool),'P2_016');
  },extensionFactory:({pool})=>{
    const notifications=createP2016TicketNotificationProjector({enabled:true,cardEnabled:true,reporterAccess:access(pool)});
    const realtime=createP2016RealtimeProjector({pool,enabled:true});
    const orchestrator=createP2016OrchestrationWorker({...createThirdPartyStaffDirectoryProcessOptions({pool,role:'WORKER'}),pool,notifications,realtime,identityHmacKey:process.env.PILOT_LOG_IDENTITY_HASH_KEY as string});
    const closure=(createTicketClosureService as typeof createTicketClosureService & P2016ClosureFactory)({pool,beforeTransaction:realtime.lock,resolveReporterActor:async()=>null,outbox:{enqueueTicketEvent:async (input: ClosureNotificationInput)=>{
      const n=await notifications.project(input);await realtime.ticket(input);return {...n,delivery_ids:n.delivery_id?[n.delivery_id]:[]};
    }}});
    const actions=createTicketActionService({pool,authorize:async({actor,action})=>actor.type==='SYSTEM'&&action==='auto-complete',afterAction:closure.afterTicketAction});
    return {runOnce:async()=>{
      await orchestrator.processDueBatch({feature_flags:{RULE_FIRST_ORCHESTRATION_ENABLED:true,MANUAL_REVIEW_QUEUE_ENABLED:true},batch_size:20});
      await notifications.projectPendingClosures({pool});await closure.runAutoCompleteReminders({limit:20});await closure.runAutoComplete({actionService:actions,limit:20});await realtime.runOnce();
    }};
  }});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main().catch(error=>{
  const code=error instanceof Error&&/^P2_016_SCHEMA_REQUIRED:[a-z0-9_,]+$/u.test(error.message)?error.message:'P2_016_PROCESS_FAILED';
  process.send?.({type:'role-failed',role:process.argv[2]?.slice(7).toUpperCase(),error_code:code});process.exitCode=1;
});
