import {createHmac,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {ReporterFeedbackReceipt,ReporterFeedbackResult} from '../../../contracts/bot_reporter_feedback_contracts.js';
import type {YxxFeedbackContext} from '../../../contracts/yxx_self_service_feedback_contracts.js';
import type {ManualMemberAccess} from './yxx-manual-member-access.mjs';
import type {createYxxSelfServiceAuthorization,YxxMemberScope} from './yxx-self-service-authorization.mjs';
import type {YxxQuota,YxxSelfServiceCommand} from './yxx-self-service-command.mjs';
import {readWeComCookie,sessionName} from './p2-g2-wecom-oauth-http.mjs';
import {hashP2016,transactionP2016,uuidP2016} from './p2-016-domain-contracts.mjs';
import {lockP2016Realtime} from './p2-016-realtime-appender.mjs';
import {lockCommandTicket} from './workbench-command-parents.mjs';
import {completedTicketRound,reopenCompletedRound,type CompletedTicketRound} from './ticket-reopen-rounds.mjs';
import {manualFeedbackLedger} from './p2-016-ticket-command-ledger.mjs';
import {manualFeedbackSchema} from './manual-reporter-feedback-schema.mjs';
import {parseYxxFeedbackInput} from './yxx-self-service-feedback.mjs';

interface Options {
  pool:PostgresPool;
  access:ManualMemberAccess;
  authorization:ReturnType<typeof createYxxSelfServiceAuthorization<IncomingMessage>>;
  command:Pick<YxxSelfServiceCommand,'authorize'|'revalidateWrite'>;
  quota:YxxQuota;
  secret:string;
  canWrite:boolean;
  recoveryEnabled:boolean;
}
function fail(code:string,status=409):never{throw Object.assign(Error(code),{code,status});}
async function clock(tx:PostgresTransaction){
  const stamp=(await tx.query<{epoch:string}>('SELECT platform.physical_epoch_ms()::text AS epoch')).rows[0];
  if(!stamp)fail('YXX_UNAVAILABLE',503);
  return BigInt(stamp.epoch);
}

export function createManualReporterFeedback({pool,access,authorization,command,quota,secret,canWrite,recoveryEnabled}:Options){
  const mac=(...input:string[])=>createHmac('sha256',secret).update(JSON.stringify(input)).digest();
  const actor=(s:YxxMemberScope)=>mac('MANUAL_REPORTER_FEEDBACK',s.sourceCorpScope,s.sourceAppScope,s.scopeHash,s.proofRef).toString('hex');
  function credential(owner:string,ref:string,round:CompletedTicketRound,issued:bigint){
    const time=Buffer.alloc(8);time.writeBigUInt64BE(issued);
    const signature=mac('MANUAL_FEEDBACK_ROUND',owner,ref,round.id,round.source_intake_id,round.staff_completion_event_id,issued.toString());
    return Buffer.concat([time,signature.subarray(0,16)]);
  }
  async function validate(tx:PostgresTransaction,owner:string,ref:string,round:CompletedTicketRound,value:string){
    const bytes=Buffer.from(value,'base64url'),issued=bytes.readBigUInt64BE(),now=await clock(tx);
    if(issued>now||now-issued>300000n||!timingSafeEqual(bytes,credential(owner,ref,round,issued)))fail('YXX_ROUND_CONFLICT');
  }
  async function prepare(request:IncomingMessage){
    const member=await authorization.authorize({request,source:'MANUAL'});
    if(!member.scope)fail('YXX_AUTH_REQUIRED',401);
    // Direct App identity was checked by the request authenticator. Delegated
    // directory membership, if applicable, is qualified here before BEGIN.
    const reader=await access.prepare(readWeComCookie(request,sessionName),member.identity_mode==='VERIFIED_APP_OPENID');
    if(!reader||reader.owner!==member.scope.scopeHash)fail('YXX_NOT_FOUND',404);
    const owner=actor(member.scope);
    return {member,reader,owner,commandScope:'MANUAL_REPORTER_FEEDBACK:'+owner};
  }

  async function read(request:IncomingMessage,ref:string,commandId?:string){
    const {member,owner,reader,commandScope}=await prepare(request);
    const result=await transactionP2016(pool,async tx=>{
      await tx.query("SET LOCAL statement_timeout='2s'");
      const original=await reader.authorize(tx,ref);
      if(await manualFeedbackSchema(tx)==='PENDING')fail('YXX_NOT_FOUND',404);
      const finish=async()=>{
        const current=await reader.authorize(tx,ref);
        if(current.ticket_id!==original.ticket_id||current.source_intake_id!==original.source_intake_id||
          current.journey_id!==original.journey_id)fail('YXX_NOT_FOUND',404);
        const latest=await authorization.revalidate(request,member);
        reader.check();
        return latest;
      };
      // Stopping new writes never turns a committed operation into a failure.
      if(commandId){
        const previous=await manualFeedbackLedger.read({transaction:tx,commandScope,commandId});
        await finish();
        const base={client_command_id:uuidP2016(commandId),public_ref:ref};
        return (previous&&previous.ticket_id===original.ticket_id&&previous.result.public_ref===ref
          ?{...base,state:'COMMITTED',result:{...previous.result,replayed:true}}:{...base,state:'UNKNOWN'}) satisfies ReporterFeedbackReceipt;
      }
      const round=canWrite?await completedTicketRound(tx,original.ticket_id):null;
      const issued=round?await clock(tx):0n;
      const current=await finish();
      const active=canWrite&&current.write_flag&&current.flags.YIXIAOXIU_SELF_SERVICE_ENABLED&&
        current.flags.YIXIAOXIU_MY_REPORTS_ENABLED&&!!current.csrf_token;
      const feedback_context:YxxFeedbackContext=active&&round&&round.source_intake_id===original.source_intake_id
        ?{schema_version:1,can_feedback:true,completed_round_ref:credential(owner,ref,round,issued).toString('base64url'),
          completed_round_no:round.cycle_no,ticket_version:round.version,rejection:null}
        :{schema_version:1,can_feedback:false,completed_round_ref:null,completed_round_no:null,ticket_version:null,
          rejection:active?'ROUND_NOT_COMPLETED':'WRITE_DISABLED'};
      return {schema_version:1,public_ref:ref,feedback_context,csrf_token:feedback_context.can_feedback?current.csrf_token:null,
        recovery_scope:mac('MANUAL_FEEDBACK_RECOVERY',owner).toString('hex'),raw_enabled:active&&recoveryEnabled};
    });
    reader.check();
    return result;
  }

  async function accept(request:IncomingMessage,ref:string,input:unknown):Promise<ReporterFeedbackResult>{
    if(!canWrite)fail('YXX_MEMBER_WRITE_DISABLED',403);
    const value=parseYxxFeedbackInput(input);
    const write=await command.authorize({request,input:value,kind:'FEEDBACK'});
    const {reader,owner,commandScope}=await prepare(request);
    if(write.scope.scopeHash!==reader.owner||!write.flags.YIXIAOXIU_MY_REPORTS_ENABLED)fail('YXX_MEMBER_WRITE_DISABLED',403);
    const commandId=value.client_command_id,commandHash=hashP2016({purpose:'MANUAL_REPORTER_FEEDBACK',public_ref:ref,...value});
    const result=await transactionP2016(pool,async tx=>{
      await tx.query("SET LOCAL statement_timeout='2s'; SET LOCAL lock_timeout='2s'");
      // Acquire the shared staff/Reporter stream mutex before any parent
      // lock. Reload owner and current round after all competing writes.
      await lockP2016Realtime(tx);
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[commandScope+':'+commandId]);
      const original=await reader.authorize(tx,ref);
      await lockCommandTicket(tx,original.ticket_id);
      if(await manualFeedbackSchema(tx)!=='NOOP_ALREADY_APPLIED')fail('YXX_UNAVAILABLE',503);
      const recheck=async()=>{
        const current=await reader.authorize(tx,ref);
        if(current.ticket_id!==original.ticket_id||current.source_intake_id!==original.source_intake_id||
          current.journey_id!==original.journey_id)fail('YXX_NOT_FOUND',404);
        await command.revalidateWrite({request,context:write,transaction:tx});
        reader.check();
      };
      const previous=await manualFeedbackLedger.read({transaction:tx,commandScope,commandId});
      if(previous){
        if(previous.command_hash!==commandHash||previous.ticket_id!==original.ticket_id||
          previous.result.public_ref!==ref)fail('YXX_COMMAND_CONFLICT');
        await recheck();
        return {...previous.result,replayed:true};
      }
      const round=await completedTicketRound(tx,original.ticket_id);
      if(!round||round.source_intake_id!==original.source_intake_id)fail('YXX_ROUND_CONFLICT');
      if(round.version!==value.expected_ticket_version)fail('YXX_VERSION_CONFLICT');
      await validate(tx,owner,ref,round,value.completed_round_ref);
      if(await quota({profile:write.profile,scope:write.scope,kind:'FEEDBACK',client_command_id:commandId,transaction:tx})!==true)
        fail('YXX_MEMBER_QUOTA_EXCEEDED',429);
      await recheck();
      const reopened=await reopenCompletedRound({transaction:tx,round,actor:{type:'REPORTER',id:owner},commandId,
        origin:'MANUAL_REPORTER',reasonCode:'REPORTER_STILL_UNRESOLVED'});
      const committed:ReporterFeedbackResult={ok:true,replayed:false,public_ref:ref,completed_round_ref:value.completed_round_ref,
        reopened_round_no:reopened.handling_cycle.cycle_no,ticket:{ticket_no:reopened.ticket.ticket_no,status:'REOPENED',version:reopened.ticket.version}};
      await manualFeedbackLedger.commit({transaction:tx,commandScope,commandId,commandHash,ticketId:original.ticket_id,
        expectedVersion:round.version,eventId:reopened.event.event_id,result:committed});
      await validate(tx,owner,ref,round,value.completed_round_ref);
      await recheck();
      return committed;
    });
    reader.check();
    return result;
  }
  return Object.freeze({read,accept});
}
