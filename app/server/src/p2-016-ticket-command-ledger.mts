import {withCommandDeadlocks} from './platform/postgres-pool.mjs';
import {readBeforeTransient,isNonProxyInstance,isTransientStorageFailure,withCommandTransientStorage} from './platform/transient-storage-failure.mjs';
import {withRealtimeTail} from './workbench-realtime-tail.mjs';
import {RealtimeAppendDeadlock} from './p2-003-realtime-event-log.mjs';
import type { PostgresPool, PostgresTransaction, PostgresQueryRow } from './platform/postgres-pool.mjs';
export interface LedgerCommand { client_command_id: string; action: string; ticket_id?: string | null; review_id?: string | null; source_intake_id?: string | null; session_id?: string | null; expected_version?: number | null; expected_session_row_version?: number | string | null }
export interface LedgerContext { principal: { principal_id: string } }
export interface LedgerSuccess { ok: true; ticket_version?: number; ticket_event_id?: string; control_event_id?: string | null }
export interface LedgerFailure { ok: false; error: { code: string; retryable: boolean }; replayed: boolean }
// A committed DB snapshot follows the ledger write contract, but its consumer-specific payload is unknown.
export type StoredLedgerSuccess = LedgerSuccess & Record<string, unknown>;
export type LedgerResult<R extends LedgerSuccess> = (R & { replayed: false }) | (StoredLedgerSuccess & { replayed: true }) | LedgerFailure;
export interface LedgerExecution<C extends LedgerContext, R extends LedgerSuccess, D extends LedgerCommand = LedgerCommand> { command: D; receiptType?:'WORKBENCH_INTAKE_CLOSE'|'WORKBENCH_INTAKE_RESTORE'|'WORKBENCH_SUPPLEMENT_FOLLOW_UP'|'CONVERSATION_DELIVERY_RETRY'|'CONVERSATION_DELIVERY_RECONCILE'|'WORKBENCH_ITEM_FOLLOW'|'WORKBENCH_TICKET_TAKEOVER_COMPLETION'|'WORKBENCH_TICKET_TAKEOVER'|'WORKBENCH_FOLLOW_UP_SCHEDULE'|'WORKBENCH_INTERNAL_NOTE'|'WORKBENCH_STAFF_COMPLETION'|'WORKBENCH_TICKET_ASSIGNMENT'|'WORKBENCH_TICKET_UNASSIGN'|'WORKBENCH_TICKET_RETURN_TO_DISPATCH'|'WORKBENCH_MANUAL_REPORT'; authorize: (transaction: PostgresTransaction, parentLocks: PostgresTransaction) => Promise<C>; afterReceiptLock?: (transaction:PostgresTransaction)=>Promise<unknown>; checkSession?: (transaction:PostgresTransaction,principalId:string)=>Promise<void>;
  confirmFreshAdmission?: (transaction:PostgresTransaction)=>Promise<WorkbenchError|undefined>;
  beforeCommit?: (transaction:PostgresTransaction,context:NoInfer<C>,outcome:LedgerFailure|{ok:true;replayed:boolean})=>Promise<unknown>; run: (transaction: PostgresTransaction, context: C) => Promise<R> }
export function isCommandStorageFailure(error:unknown):boolean{
  if(isNonProxyInstance(error,WorkbenchError)){
    return error.code===WORKBENCH_ERROR_CODES.storageFailed&&error.status===503;
  }
  if(isNonProxyInstance(error,RealtimeAppendDeadlock))return true;
  return isTransientStorageFailure(error);
}
export function commandStorage<Result>(operation:()=>Promise<Result>):Promise<Result>{
  return withCommandTransientStorage(()=>withCommandDeadlocks(operation)).catch(rethrowCommandStorageFailure);
}
function rethrowCommandStorageFailure(error:unknown):never{
  if(isCommandStorageFailure(error))throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed,503);
  throw error;
}
function preReceiptParentLocks(tx:PostgresTransaction):PostgresTransaction{
  return {async query<Row extends PostgresQueryRow>(sql:string,values?:unknown[]){
    try{return await tx.query<Row>(sql,values);}
    catch(error){
      if(isTransientStorageFailure(error))
        throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed,503);
      throw error;
    }
  }};
}
interface ReceiptRow { id: string; command_hash: string; state: string; result_snapshot: StoredLedgerSuccess; error_code: string; retryable: boolean }

import { failP2016,hashP2016,publicP2016,transactionP2016,P2016_ERROR_CODES,uuidP2016,versionP2016,codeP2016 } from './p2-016-domain-contracts.mjs';
import type {P2016InternalNoteReceipt} from '../../../contracts/p2_016_contracts.js';
import type {P2016ReopenReceipt} from '../../../contracts/p2_016_contracts.js';
import {reopenRoundsSchemaReady} from './ticket-reopen-rounds.mjs';
import type {P2016ConversationHandlingAcknowledgement} from '../../../contracts/p2_016_contracts.js';
import { WORKBENCH_ERROR_CODES,WorkbenchError } from './p2-006-workbench-query.mjs';
import type {ReporterFeedbackResult} from '../../../contracts/bot_reporter_feedback_contracts.js';
import {exactP2016} from './p2-016-domain-contracts.mjs';
import type {WaitingAction,WaitingAcknowledgement} from '../../../contracts/workbench_waiting_contracts.js';

function reporterFeedbackResult(input:unknown):ReporterFeedbackResult{
  const value=exactP2016(input,['ok','replayed','public_ref','completed_round_ref','reopened_round_no','ticket']);
  const ticket=exactP2016(value.ticket,['ticket_no','status','version']);
  if(value.ok!==true||typeof value.replayed!=='boolean'||typeof value.public_ref!=='string'||!/^[A-Za-z0-9_-]{32}$/u.test(value.public_ref)
    ||typeof value.completed_round_ref!=='string'||!/^[A-Za-z0-9_-]{32}$/u.test(value.completed_round_ref)
    ||versionP2016(value.reopened_round_no)<2||typeof ticket.ticket_no!=='string'||ticket.ticket_no.length<1||ticket.ticket_no.length>64||ticket.status!=='REOPENED')failP2016();
  return {ok:true,replayed:value.replayed,public_ref:value.public_ref,completed_round_ref:value.completed_round_ref,reopened_round_no:versionP2016(value.reopened_round_no),
    ticket:{ticket_no:ticket.ticket_no,status:'REOPENED',version:versionP2016(ticket.version)}};
}
// Keep purpose-specific entry points. Neither caller can select another source
// by passing a command scope, even if the same member owns both tickets.
function reporterFeedbackLedger(origin:'BOT_REPORTER'|'MANUAL_REPORTER'){
 const type=origin+'_FEEDBACK';
 function scope(value:string){
   if(!value.startsWith(type+':')||!/^[a-f0-9]{64}$/u.test(value.slice(type.length+1)))failP2016();
   return value;
 }
 async function read({transaction:tx,commandScope,commandId}:{transaction:PostgresTransaction;commandScope:string;commandId:string}){
  const selected=await tx.query<{command_hash:string;ticket_id:string;result_snapshot:unknown;ticket_no:string;cycle_no:number;version:number}>(`SELECT l.command_hash,l.ticket_id::text,l.result_snapshot,t.ticket_no,c.cycle_no,e.aggregate_version AS version
    FROM pilot_ticket.ticket_command_receipt l JOIN pilot_ticket.ticket t ON t.id=l.ticket_id
    JOIN pilot_ticket.ticket_cycle_reopen r ON r.ticket_id=l.ticket_id AND r.client_command_id=l.client_command_id AND r.reopen_event_id=l.result_ticket_event_id AND r.origin=$4
    JOIN pilot_ticket.ticket_handling_cycle c ON c.id=r.new_cycle_id AND c.ticket_id=r.ticket_id AND c.source_intake_id=r.source_intake_id
    JOIN pilot_ticket.ticket_event e ON e.event_id=r.reopen_event_id AND e.ticket_id=r.ticket_id
    WHERE l.command_scope=$1 AND l.client_command_id=$2::uuid AND l.command_type=$5 AND l.actor_principal_id IS NULL AND l.state='COMMITTED'
      AND c.cycle_start_event_id=e.event_id AND e.event_type='ticket.reopened' AND e.operator_type='REPORTER' AND e.operator_id=$3
      AND e.old_status='COMPLETED' AND e.new_status='REOPENED' AND e.aggregate_version=l.result_ticket_version`,[scope(commandScope),uuidP2016(commandId),commandScope.slice(type.length+1),origin,type]);
  const row=selected.rows[0];if(!row)return null;
  const result=reporterFeedbackResult(row.result_snapshot);
  if(result.ticket.ticket_no!==row.ticket_no||result.ticket.version!==row.version||result.reopened_round_no!==row.cycle_no)failP2016('ACTION_FAILED',503);
  return {command_hash:row.command_hash,ticket_id:row.ticket_id,result};
}
 async function commit({transaction:tx,commandScope,commandId,commandHash,ticketId,expectedVersion,eventId,result}:{transaction:PostgresTransaction;commandScope:string;commandId:string;commandHash:string;ticketId:string;expectedVersion:number;eventId:string;result:ReporterFeedbackResult}){
  const safe=reporterFeedbackResult(result);if(!/^[a-f0-9]{64}$/u.test(commandHash)||safe.replayed||safe.ticket.version!==expectedVersion+1)failP2016();
  await tx.query(`INSERT INTO pilot_ticket.ticket_command_receipt(command_scope,client_command_id,command_hash,command_type,ticket_id,actor_principal_id,expected_ticket_version,state,result_ticket_version,result_ticket_event_id,result_snapshot,completed_at)
    VALUES($1,$2::uuid,$3,$9,$4::uuid,NULL,$5,'COMMITTED',$6,$7::uuid,$8::jsonb,platform.local_now())`,
  [scope(commandScope),uuidP2016(commandId),commandHash,uuidP2016(ticketId),versionP2016(expectedVersion),safe.ticket.version,uuidP2016(eventId),JSON.stringify(safe),type]);
 }
 return Object.freeze({read,commit});
}
export const {read:readBotFeedbackCommandInTransaction,commit:commitBotFeedbackCommandInTransaction}=reporterFeedbackLedger('BOT_REPORTER');
export const manualFeedbackLedger=reporterFeedbackLedger('MANUAL_REPORTER');

export function createP2016CommandLedger({pool,orderedParents=false}: { pool: Pick<PostgresPool, 'connect'>;orderedParents?:boolean }) {
  function readOnly<T>(operation:(tx:PostgresTransaction)=>Promise<T>){
    return transactionP2016(pool,async tx=>{
      await tx.query('SET TRANSACTION READ ONLY');
      return operation(tx);
    });
  }
  return Object.freeze({
    async waitingAcknowledgement({ticketId,commandId,action,authorize}:{ticketId:string;commandId:string;action:WaitingAction|'restore';authorize:(transaction:PostgresTransaction)=>Promise<LedgerContext>}):Promise<WaitingAcknowledgement>{
      return readBeforeTransient(()=>readOnly(authorize),()=>readOnly(async transaction=>{
        const {principal}=await authorize(transaction);
        const selected=await transaction.query<{state:string;version:unknown;event:unknown;error:unknown;retryable:unknown}>(`SELECT state,result_ticket_version AS version,result_ticket_event_id::text AS event,error_code AS error,retryable
          FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid AND ticket_id=$3::uuid
          AND actor_principal_id=$4::uuid AND command_type=$5 LIMIT 1`,['P2_016:'+principal.principal_id,commandId,ticketId,principal.principal_id,action]);
        await authorize(transaction);
        const row=selected.rows[0];if(!row||row.state==='STARTED')return {state:'UNKNOWN'};
        if(row.state==='COMMITTED')return {state:'COMMITTED',ticket_id:ticketId,ticket_version:versionP2016(row.version),ticket_event_id:uuidP2016(row.event)};
        if(row.state==='FAILED'&&row.retryable===false){
          const code=row.error==='FORBIDDEN'?'P2_016_FORBIDDEN':row.error==='INVALID_STATE_TRANSITION'?'P2_016_ACTION_FAILED':row.error;
          if(typeof code==='string'&&(P2016_ERROR_CODES.includes(code)||code==='TICKET_VERSION_CONFLICT'))return {state:'FAILED',error:{code,retryable:false}};
        }
        failP2016('ACTION_FAILED',503);
      }));
    },
    async reopenReceipt({ticketId,commandId,authorize}:{ticketId:string;commandId:string;authorize:(transaction:PostgresTransaction)=>Promise<LedgerContext>}):Promise<P2016ReopenReceipt>{
      return readBeforeTransient(()=>readOnly(authorize),()=>readOnly(async transaction=>{
        const {principal}=await authorize(transaction);
        const base={client_command_id:commandId,ticket_id:ticketId};
        // Original actor + Ticket + dedicated action. Never read the command hash,
        // reason, raw body or private result snapshot, and never require write/raw flags.
        const selected=await transaction.query<{state:string;version:number|null;event:string|null;error:string|null;retryable:boolean|null}>(`SELECT state,result_ticket_version AS version,result_ticket_event_id::text AS event,error_code AS error,retryable
          FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid AND ticket_id=$3::uuid
          AND actor_principal_id=$4::uuid AND command_type='reopen' LIMIT 1`,['P2_016:'+principal.principal_id,commandId,ticketId,principal.principal_id]);
        const row=selected.rows[0];if(!row||row.state==='STARTED')return {...base,state:'UNKNOWN'};
        if(row.state==='FAILED'&&row.retryable===false&&row.error&&P2016_ERROR_CODES.includes(row.error))return {...base,state:'FAILED',error:{code:row.error,retryable:false}};
        if(row.state==='COMMITTED'&&await reopenRoundsSchemaReady(transaction)){
          const basis=await transaction.query<{id:string;cycle_no:number}>(`SELECT c.id::text,c.cycle_no FROM pilot_ticket.ticket_cycle_reopen r
            JOIN pilot_ticket.ticket_handling_cycle c ON c.id=r.new_cycle_id AND c.ticket_id=r.ticket_id AND c.source_intake_id=r.source_intake_id
            JOIN pilot_ticket.ticket_event e ON e.event_id=r.reopen_event_id AND e.ticket_id=r.ticket_id
            WHERE r.ticket_id=$1::uuid AND r.client_command_id=$2::uuid AND r.origin='STAFF' AND r.reopen_event_id=$3::uuid
             AND c.cycle_start_event_id=e.event_id AND e.event_type='ticket.reopened' AND e.operator_type='PILOT_USER'
             AND e.operator_id=$4 AND e.aggregate_version=$5 AND e.old_status='COMPLETED' AND e.new_status='REOPENED'`,[ticketId,commandId,row.event,principal.principal_id,row.version]);
          const cycle=basis.rows[0];if(cycle)return {...base,state:'COMMITTED',result:{ok:true,ticket_id:ticketId,ticket_version:versionP2016(row.version),ticket_event_id:uuidP2016(row.event),control_event_id:null,replayed:true,
            handling_cycle:{id:uuidP2016(cycle.id),cycle_no:versionP2016(cycle.cycle_no),first_responsibility_event_id:null,staff_completion_event_id:null}}};
        }
        // A historical legacy reopen without the shared basis is not a T20 result.
        return {...base,state:'UNKNOWN'};
      }));
    },
    async conversationHandlingAcknowledgement({ticketId,commandId,authorize}:{ticketId:string;commandId:string;authorize:(transaction:PostgresTransaction)=>Promise<LedgerContext>}):Promise<P2016ConversationHandlingAcknowledgement>{
      return readBeforeTransient(()=>readOnly(authorize),()=>readOnly(async transaction=>{
        const {principal}=await authorize(transaction);
        const selected=await transaction.query<{state:unknown;version:unknown;event:unknown;error:unknown;retryable:unknown}>(`SELECT state,result_ticket_version AS version,result_ticket_event_id::text AS event,error_code AS error,retryable
          FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid AND ticket_id=$3::uuid
          AND command_type IN ('take-and-start-with-conversations','accept-for-later-with-conversations') LIMIT 1`,['P2_016:'+principal.principal_id,commandId,ticketId]);
        const row=selected.rows[0];
        if(!row||row.state==='STARTED')return publicP2016({state:'UNKNOWN' as const});
        if(row.state==='FAILED'&&row.retryable===false&&typeof row.error==='string'&&P2016_ERROR_CODES.includes(row.error))return publicP2016({state:'FAILED' as const,error:{code:row.error,retryable:false as const}});
        if(row.state==='COMMITTED')return publicP2016({state:'COMMITTED' as const,ticket_id:ticketId,ticket_version:versionP2016(row.version),ticket_event_id:uuidP2016(row.event)});
        failP2016('ACTION_FAILED',503);
      }));
    },
    async internalNoteReceipt({ticketId,commandId,authorize}:{ticketId:string;commandId:string;authorize:(transaction:PostgresTransaction)=>Promise<LedgerContext>}):Promise<P2016InternalNoteReceipt>{
      return readBeforeTransient(()=>readOnly(authorize),()=>readOnly(async transaction=>{
        const {principal}=await authorize(transaction);
        const selected=await transaction.query<{state:unknown;version:unknown;event:unknown;control:unknown;error:unknown;retryable:unknown}>(`SELECT state,result_ticket_version AS version,result_ticket_event_id::text AS event,
          result_control_event_id::text AS control,error_code AS error,retryable FROM pilot_ticket.ticket_command_receipt
          WHERE command_scope=$1 AND client_command_id=$2::uuid AND ticket_id=$3::uuid AND command_type='WORKBENCH_INTERNAL_NOTE' LIMIT 1`,
        ['P2_016:'+principal.principal_id,commandId,ticketId]);
        const row=selected.rows[0],base={client_command_id:commandId,ticket_id:ticketId};
        if(!row||row.state==='STARTED')return {...base,state:'UNKNOWN'};
        if(row.state==='FAILED'&&row.retryable===false)return {...base,state:'FAILED',error:{code:codeP2016(row.error),retryable:false}};
        if(row.state==='COMMITTED'&&row.control===null)return {...base,state:'COMMITTED',result:{ok:true,ticket_id:ticketId,ticket_version:versionP2016(row.version),ticket_event_id:uuidP2016(row.event),control_event_id:null,replayed:true}};
        failP2016('ACTION_FAILED',503);
      }));
    },
    async execute<C extends LedgerContext, R extends LedgerSuccess, D extends LedgerCommand>({command,receiptType,authorize,afterReceiptLock,confirmFreshAdmission,beforeCommit,checkSession,run}: LedgerExecution<C, R, D>): Promise<LedgerResult<R>> {
      const operation=()=>transactionP2016(pool,async tx=>{
        // Authorization precedes every receipt lookup, including a replay.
        let context=await authorize(tx,orderedParents?preReceiptParentLocks(tx):tx);
        const actor=context.principal.principal_id;
        await checkSession?.(tx,actor);
        const permissions:(()=>Promise<boolean>)[]=[];
        const finish=async(outcome:LedgerResult<R>)=>{
          if(!outcome.replayed){
            for(const permission of permissions)if(!await permission())failP2016('FORBIDDEN',403);
          }
          await beforeCommit?.(tx,context,outcome);
          await checkSession?.(tx,actor);
          return outcome;
        };
        const conversation=receiptType==='CONVERSATION_DELIVERY_RETRY'||receiptType==='CONVERSATION_DELIVERY_RECONCILE';
        const scope=(conversation?'P2_006_DELIVERY:':'P2_016:')+context.principal.principal_id;
        const hash=hashP2016(command);
        if(receiptType==='WORKBENCH_ITEM_FOLLOW'||receiptType==='WORKBENCH_INTAKE_CLOSE'||receiptType==='WORKBENCH_INTAKE_RESTORE'){
          const source=uuidP2016(command.source_intake_id);
          await tx.query(`INSERT INTO pilot_ticket.ticket_command_receipt(command_scope,client_command_id,command_hash,command_type,${receiptType==='WORKBENCH_ITEM_FOLLOW'?'source_intake_id':'closure_intake_id'},actor_principal_id,ticket_id,review_id)
            VALUES($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid) ON CONFLICT(command_scope,client_command_id) DO NOTHING`,
            [scope,command.client_command_id,hash,receiptType,source,context.principal.principal_id,command.ticket_id??null,command.review_id??null]);
        }else{
        await tx.query(`INSERT INTO pilot_ticket.ticket_command_receipt(command_scope,client_command_id,command_hash,
          command_type,ticket_id,review_id,conversation_session_id,actor_principal_id,expected_ticket_version,expected_session_version)
          VALUES($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid,$9,$10::bigint)
          ON CONFLICT(command_scope,client_command_id) DO NOTHING`,
        [scope,command.client_command_id,hash,receiptType??command.action,command.ticket_id??null,command.review_id??null,
          command.session_id??null,context.principal.principal_id,command.expected_version??null,command.expected_session_row_version??null]);
        }
        const selected=await tx.query<ReceiptRow>(`SELECT id::text,command_hash,state,result_snapshot,error_code,retryable
          FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid FOR UPDATE`,[scope,command.client_command_id]);
        const receipt=(selected.rows[0] as (typeof selected.rows)[number]);
        if(afterReceiptLock)await afterReceiptLock(tx);
        else if(orderedParents)context=await authorize(tx,tx);
        if(receipt.command_hash!==hash)failP2016('COMMAND_CONFLICT',409);
        if(receipt.state==='COMMITTED')return finish(publicP2016({...receipt.result_snapshot,replayed:true}));
        if(receipt.state==='FAILED')return finish(publicP2016({ok:false,error:{code:receipt.error_code,retryable:receipt.retryable},replayed:true}));
        await tx.query('SAVEPOINT p2016_business');
        const recordFailure=async(error:unknown):Promise<LedgerFailure>=>{
          if(isCommandStorageFailure(error))throw error;
          await tx.query('ROLLBACK TO SAVEPOINT p2016_business');
          const known=(error instanceof WorkbenchError&&P2016_ERROR_CODES.includes(error.code)) || ['TICKET_VERSION_CONFLICT','INVALID_STATE_TRANSITION','FORBIDDEN'].includes((error as { code?: string } | null | undefined)?.code as string);
          const code=['P2_015_COMMAND_CONFLICT','P2_015_VERSION_CONFLICT'].includes((error as { code?: string } | null | undefined)?.code as string)
            ? 'P2_016_VERSION_CONFLICT' : known?(error as { code: string }).code:'P2_016_ACTION_FAILED';
          await tx.query(`UPDATE pilot_ticket.ticket_command_receipt SET state='FAILED',error_code=$2,retryable=false,
            updated_at=platform.local_now(),completed_at=platform.local_now() WHERE id=$1::uuid`,[receipt.id,code]);
          return publicP2016({ok:false,error:{code,retryable:false},replayed:false});
        };
        let outcome:LedgerResult<R>;
        try {
          const result=publicP2016(orderedParents?await withRealtimeTail(tx,()=>run(tx,context),permissions):await run(tx,context));
          if(result.ok!==true)failP2016('ACTION_FAILED',409);
          await tx.query(`UPDATE pilot_ticket.ticket_command_receipt SET state='COMMITTED',result_snapshot=$2::jsonb,
            result_ticket_version=$3,result_ticket_event_id=$4::uuid,result_control_event_id=$5::uuid,
            updated_at=platform.local_now(),completed_at=platform.local_now() WHERE id=$1::uuid`,
          [receipt.id,JSON.stringify(result),result.ticket_version??null,result.ticket_event_id??null,result.control_event_id??null]);
          if(!confirmFreshAdmission)await tx.query('RELEASE SAVEPOINT p2016_business');
          outcome=publicP2016({...result,replayed:false});
        } catch(error) {
          outcome=await recordFailure(error);
        }
        if(outcome.ok&&confirmFreshAdmission){
          const denial=await confirmFreshAdmission(tx);
          if(denial)outcome=await recordFailure(denial);
          else await tx.query('RELEASE SAVEPOINT p2016_business');
        }
        return finish(outcome);
      });
      return commandStorage(operation);
    },
  });
}
