import {lockCommandTicket} from './workbench-command-parents.mjs';
import type {createWeComWorkbenchAuthentication} from './p2-016-workbench-wecom-auth.mjs';
import {WorkbenchError,WORKBENCH_ERROR_CODES} from './p2-006-workbench-query.mjs';
import type { PostgresPool, PostgresTransaction } from './platform/postgres-pool.mjs';
import type { TicketAction, TicketActionAfterHook, PublicTicketEvent } from './p1-006-ticket-state-actions.mjs';
import type { PublicPilotTicket } from './p1-005-pilot-ticket-core.mjs';
import type { P2016TicketQuery, P2016TicketRow } from './p2-016-ticket-query.mjs';
import type { createConversationControlService, ControlResult } from './p2-005-conversation-control.mjs';
type CommandBase = { ticket_id: string; client_command_id: string; expected_version: number; reason_code: string; note?: string|null; external_visible?: boolean;secondary_reason_code?:string|null;duplicate_of_ref?:string|null;notify_reporter?:boolean };
export type TicketCommand = CommandBase & (
  { action: Exclude<TicketAction, 'auto-complete'>; target_principal_id?: never; resolver_team_id?: never; session_id?: never; expected_session_row_version?: never }
  | { action: 'transfer-assignment'; target_principal_id: string; resolver_team_id?: string; session_id?: never; expected_session_row_version?: never }
  | { action: 'takeover-and-accept-ticket'; session_id: string; expected_session_row_version: number; target_principal_id?: never; resolver_team_id?: never });
export interface TicketProjectionInput { transaction: PostgresTransaction; ticket: P2016TicketRow | PublicPilotTicket; event: PublicTicketEvent; command?: TicketCommand | null }
export type TicketRealtimeProjector = ((input: TicketProjectionInput) => Promise<unknown>) & { lock?: (transaction: PostgresTransaction) => Promise<unknown> };
interface FacadeOptions { currentSessionPredicate?:ReturnType<typeof createWeComWorkbenchAuthentication>['currentSessionPredicate']|undefined; pool: PostgresPool; enabled?: boolean; ticketStaffCompletionEnabled?: boolean; ticketTakeoverCompletionEnabled?: boolean; ticketWaitingActionsEnabled?: boolean; query?: P2016TicketQuery; controlService?: Pick<ReturnType<typeof createConversationControlService>, 'takeoverSessionInTransaction'>; notificationProjector?: { project: (input: TicketProjectionInput) => Promise<unknown> } | null; realtimeProjector?: TicketRealtimeProjector | null; closure?: { afterTicketAction: TicketActionAfterHook } | null }

import { createTicketActionService } from './p1-006-ticket-state-actions.mjs';
import { createP2016TicketQuery,ticketActionAllowedP2016,ticketActionAuthorizedP2016,ticketPredicateP2016 } from './p2-016-ticket-query.mjs';
import {normalizeClosingInput} from './service-closure-records.mjs';
import {assertCommandSession} from './workbench-command-session.mjs';
import {assertEpochMsString} from './platform/time-contract.mjs';
import { commandStorage,createP2016CommandLedger } from './p2-016-ticket-command-ledger.mjs';
import { lockP2016Realtime } from './p2-016-realtime-appender.mjs';
import {completedTicketRound,reopenCompletedRound,reopenRoundsSchemaReady,unassignedReopenedRound} from './ticket-reopen-rounds.mjs';
import { transferTicketAssignmentP2016 } from './p2-016-ticket-assignment.mjs';
import { selfHandlingSchemaReady } from './workbench-ticket-self-handling.mjs';
import { exactP2016,uuidP2016,versionP2016,codeP2016,failP2016,guardP2016 } from './p2-016-domain-contracts.mjs';
import type {WaitingAction} from '../../../contracts/workbench_waiting_contracts.js';

const ACTIONS=['queue','accept','start','request-information','wait-vendor','resume','resolve','confirm','reopen','dismiss','restore','add-note','transfer-assignment','takeover-and-accept-ticket'];
export function normalizeP2016TicketCommand(input: unknown): TicketCommand {
  const v=exactP2016(input,['action','ticket_id','client_command_id','expected_version','reason_code','note','external_visible','target_principal_id','resolver_team_id','session_id','expected_session_row_version','secondary_reason_code','duplicate_of_ref','notify_reporter'],
    ['action','ticket_id','client_command_id','expected_version','reason_code']);
  if(!ACTIONS.includes(v.action as string))failP2016();
  const result: Record<string, unknown> & CommandBase={...v,ticket_id:uuidP2016(v.ticket_id),client_command_id:uuidP2016(v.client_command_id),
    expected_version:versionP2016(v.expected_version),reason_code:codeP2016(v.reason_code)};
  if(v.action==='dismiss'){
    if(v.external_visible!==undefined)failP2016();
    Object.assign(result,normalizeClosingInput(Object.fromEntries(['reason_code','secondary_reason_code','note','duplicate_of_ref','notify_reporter'].filter(key=>Object.hasOwn(v,key)).map(key=>[key,v[key]]))));
  }else{
    if(v.note!==undefined&&(typeof v.note!=='string'||!v.note.length||v.note.length>2000))failP2016();
    if(['secondary_reason_code','duplicate_of_ref','notify_reporter'].some(key=>Object.hasOwn(v,key)))failP2016();
    if(v.action==='restore'&&(v.reason_code!=='RESTORE_CLOSED'||v.note!==undefined||v.external_visible!==undefined))failP2016();
  }
  if(v.external_visible!==undefined&&typeof v.external_visible!=='boolean')failP2016();
  if(v.action==='transfer-assignment'){
    result.target_principal_id=uuidP2016(v.target_principal_id);
    if(v.resolver_team_id!==undefined)result.resolver_team_id=codeP2016(v.resolver_team_id);
  }else if(v.target_principal_id!==undefined||v.resolver_team_id!==undefined)failP2016();
  if(v.action==='takeover-and-accept-ticket'){
    result.session_id=uuidP2016(v.session_id);result.expected_session_row_version=versionP2016(v.expected_session_row_version);
  }else if(v.session_id!==undefined||v.expected_session_row_version!==undefined)failP2016();
  // The existing exact-key, action-specific and scalar guards above establish this union.
  return result as TicketCommand;
}
export function createP2016TicketCommandFacade({pool,enabled=false,ticketStaffCompletionEnabled=false,ticketTakeoverCompletionEnabled=false,ticketWaitingActionsEnabled=false,ticketReopenRoundsEnabled=false,query=createP2016TicketQuery({pool,enabled,ticketWaitingActionsEnabled}),controlService,
  notificationProjector=null,realtimeProjector=null,closure=null,currentSessionPredicate}: FacadeOptions & {ticketReopenRoundsEnabled?:boolean}) {
  if(typeof ticketReopenRoundsEnabled!=='boolean')failP2016('FLAG_INVALID',503);
  if(typeof ticketStaffCompletionEnabled!=='boolean')failP2016('FLAG_INVALID',503);
  if(typeof ticketTakeoverCompletionEnabled!=='boolean')failP2016('FLAG_INVALID',503);
  if(typeof ticketWaitingActionsEnabled!=='boolean')failP2016('FLAG_INVALID',503);
  const ledger=createP2016CommandLedger({pool,orderedParents:true});
  return Object.freeze({
    async restoreAcknowledgement({authContext,ticketId,commandId}:{authContext:unknown;ticketId:unknown;commandId:unknown}){
      guardP2016(enabled);return ledger.waitingAcknowledgement({ticketId:uuidP2016(ticketId),commandId:uuidP2016(commandId),action:'restore',authorize:async transaction=>{
        const current=await query.authorizedTicket({authContext,ticketId,transaction});
        if(currentSessionPredicate&&authContext&&typeof authContext==='object'&&'auth_method' in authContext&&authContext.auth_method==='COOKIE'){
          const proof=currentSessionPredicate(authContext,current.principal.principal_id);
          const session=(await transaction.query<{current:boolean}>('SELECT '+proof.sql+' AS current',proof.values)).rows[0];
          if(session?.current!==true)throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated,401);
        }
        // HTTP authentication carries an absolute TTL; internal principal-only callers retain their existing contract.
        if(authContext&&typeof authContext==='object'&&'expires_epoch_ms' in authContext){
          let expires:string;try{expires=assertEpochMsString(authContext.expires_epoch_ms);}catch{failP2016('FORBIDDEN',403);}
          if(BigInt(expires)<=BigInt(Date.now()))failP2016('FORBIDDEN',403);
        }
        return current;
      }});
    },
    async waitingAcknowledgement({authContext,ticketId:inputTicket,commandId:inputCommand,action}:{authContext:unknown;ticketId:unknown;commandId:unknown;action:WaitingAction}){
      guardP2016(enabled);if(!['request-information','wait-vendor','resume','dismiss'].includes(action))failP2016();
      const ticketId=uuidP2016(inputTicket),commandId=uuidP2016(inputCommand);
      return ledger.waitingAcknowledgement({ticketId,commandId,action,authorize:transaction=>query.authorizedTicket({authContext,ticketId,transaction})});
    },
    async reopenReceipt({authContext,ticketId:inputTicket,commandId:inputCommand}:{authContext:unknown;ticketId:unknown;commandId:unknown}){
      guardP2016(enabled);const ticketId=uuidP2016(inputTicket),commandId=uuidP2016(inputCommand);
      return ledger.reopenReceipt({ticketId,commandId,authorize:transaction=>query.authorizedTicket({authContext,ticketId,transaction})});
    },
    async internalNoteReceipt({authContext,ticketId:inputTicket,commandId:inputCommand}:{authContext:unknown;ticketId:unknown;commandId:unknown}){
      guardP2016(enabled);const ticketId=uuidP2016(inputTicket),commandId=uuidP2016(inputCommand);
      return ledger.internalNoteReceipt({ticketId,commandId,authorize:transaction=>query.authorizedTicket({authContext,ticketId,transaction})});
    },
    async perform({authContext,command:input,internalNote=false}: { authContext: unknown; command: unknown;internalNote?:boolean }) {
      guardP2016(enabled);const command=normalizeP2016TicketCommand(input);
      if(internalNote&&command.action!=='add-note')failP2016();
      const cycleAware=ticketWaitingActionsEnabled&&['request-information','wait-vendor','resume','dismiss'].includes(command.action);
      const currentAuthority=cycleAware||['reopen','dismiss','restore'].includes(command.action);
      if(cycleAware){
        if(command.action!=='dismiss'&&(typeof command.note!=='string'||!command.note.trim()||command.external_visible!==false))failP2016();
        if(!await commandStorage(()=>selfHandlingSchemaReady(pool)))failP2016('SELF_HANDLING_UNAVAILABLE',503);
      }
      return ledger.execute({command,checkSession:(tx,actor)=>assertCommandSession(authContext,actor,tx,currentSessionPredicate),
        ...(internalNote?{receiptType:'WORKBENCH_INTERNAL_NOTE' as const}:{}),
        ...(currentAuthority?{afterReceiptLock:(transaction:PostgresTransaction)=>query.authorizedTicket({authContext,ticketId:command.ticket_id,transaction})}:{}),
        authorize:async(transaction:PostgresTransaction,parentLocks:PostgresTransaction)=>{
          let context=await query.authorizedTicket({authContext,ticketId:command.ticket_id,transaction});
          if(ticketReopenRoundsEnabled&&!await reopenRoundsSchemaReady(transaction))failP2016('ACTION_FAILED',503);
          // All facade commands share stream-before-receipt ordering, including legacy default-off actions.
          if(realtimeProjector?.lock)await realtimeProjector.lock(transaction);else await lockP2016Realtime(transaction);
          await lockCommandTicket(parentLocks,command.ticket_id);
          context=await query.authorizedTicket({authContext,ticketId:command.ticket_id,transaction});
          if(command.session_id){
            const q=await transaction.query('SELECT service_intake_id::text FROM conversation.session WHERE id=$1::uuid',[command.session_id]);
            if(q.rowCount!==1||(q.rows[0] as (typeof q.rows)[number]).service_intake_id!==context.ticket.intake_id)failP2016('NOT_FOUND',404);
          }return context;
        },
        beforeCommit:query.confirmTicketWrite(authContext,(principal,ticket)=>{
          const action=command.action==='takeover-and-accept-ticket'?'accept':command.action;
          if(command.action==='transfer-assignment'&&command.resolver_team_id&&command.resolver_team_id!==ticket.resolver_team_id
              &&!principal.roles.some(role=>role==='ADMIN'||role==='DISPATCHER'))return false;
          return ticketActionAuthorizedP2016(principal,ticket,action);
        }),
        run:async(transaction,initial)=>{
          let {principal,ticket:authorizedTicket}=initial;
          await realtimeProjector?.lock?.(transaction);
          const action=command.action==='takeover-and-accept-ticket'?'accept':command.action;
          if(action==='transfer-assignment'&&['RESOLVED','COMPLETED','DISMISSED'].includes(authorizedTicket.status))failP2016('ASSIGNMENT_STATE_CONFLICT',409);
          if(!ticketActionAllowedP2016(principal,authorizedTicket,action))failP2016('FORBIDDEN',403);
          let control: ControlResult | null=null;
          if(command.action==='takeover-and-accept-ticket'){
            if(!controlService?.takeoverSessionInTransaction)failP2016('CONTROL_UNAVAILABLE',503);
            control=await controlService.takeoverSessionInTransaction({transaction,command:{
              command_type:'TAKEOVER',session_id:command.session_id,client_command_id:command.client_command_id,
              idempotency_scope:'P2_016_TAKEOVER',expected_row_version:command.expected_session_row_version,
              actor_principal_id:principal.principal_id,target_principal_id:principal.principal_id,reason_code:command.reason_code,
            }});
            if(!control?.ok||control.no_op)failP2016('CONTROL_CONFLICT',409);
          }
          const {ticket}=await query.authorizedTicket({authContext,ticketId:command.ticket_id,transaction,lock:true});
          if(currentAuthority){
            // The Ticket wait can outlive the initial authorization. Stabilize the
            // current active role/group rows, then resolve authority again before Core writes.
            // FOR SHARE OF p: Keep the actor active through the Ticket action's final authority check.
            const roles=await transaction.query(`SELECT r.role FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id
              WHERE p.id=$1::uuid AND p.is_active AND r.role IN ('ADMIN','DISPATCHER','HANDLER') ORDER BY r.role FOR SHARE OF p FOR KEY SHARE OF r`,[principal.principal_id]);
            if(!roles.rowCount)failP2016('FORBIDDEN',403);
            // FOR SHARE OF rt (non-reopen): Keep the team active where the action requires it; reopen checks membership/team keys only.
            const membership=await transaction.query(`SELECT m.principal_id FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.resolver_team rt ON rt.team_id=m.team_id
              WHERE m.principal_id=$1::uuid AND m.team_id=$2${command.action==='reopen'?' FOR KEY SHARE OF m,rt':' AND rt.is_active FOR KEY SHARE OF m FOR SHARE OF rt'}`,[principal.principal_id,ticket.resolver_team_id]);
            principal=(await query.authorizedTicket({authContext,ticketId:ticket.id,transaction})).principal;
            if(!ticketActionAllowedP2016(principal,ticket,action)||!principal.roles.some(role=>role==='ADMIN'||role==='DISPATCHER')&&!membership.rowCount)failP2016('FORBIDDEN',403);
          }
          if(action==='dismiss'&&command.duplicate_of_ref){
            const predicate=ticketPredicateP2016(principal,2);
            const original=(await transaction.query<{id:string}>(`SELECT t.id::text FROM pilot_ticket.ticket t WHERE t.ticket_no=$1 AND ${predicate.sql}`,[command.duplicate_of_ref,...predicate.values])).rows[0];
            if(!original)failP2016('NOT_FOUND',404);if(original.id===ticket.id)failP2016();
          }
          if(command.action==='start'&&ticket.status==='REOPENED'&&ticket.assignee_id===null&&await unassignedReopenedRound(transaction,ticket.id))failP2016('SELF_HANDLING_STATE_CONFLICT',409);
          let result: { ticket: P2016TicketRow | PublicPilotTicket; event: PublicTicketEvent };
          let newCycle:{id:string;cycle_no:number;first_responsibility_event_id:null;staff_completion_event_id:null}|null=null;
          const completed=command.action==='reopen'&&ticketReopenRoundsEnabled?await completedTicketRound(transaction,ticket.id):null;
          if(command.action==='transfer-assignment')result=await transferTicketAssignmentP2016({transaction,principal,ticket,command});
          else if(completed){
            if(ticket.version!==command.expected_version)failP2016('VERSION_CONFLICT',409);
            const reopened=await reopenCompletedRound({transaction,round:completed,actor:{type:'PILOT_USER',id:principal.principal_id},commandId:command.client_command_id,
              origin:'STAFF',reasonCode:command.reason_code,note:command.note??null,afterAction:closure?.afterTicketAction??null});
            result=reopened;newCycle=reopened.handling_cycle;
          }
          else {
            const actions=createTicketActionService({authorize:async({ticket:current,action})=>ticketActionAllowedP2016(principal,current,action),
              afterAction:closure?.afterTicketAction??null});
            result=await actions.performInTransaction({ticketId:ticket.id,action:command.action==='takeover-and-accept-ticket'?'accept':command.action,
              actor:{type:'PILOT_USER',id:principal.principal_id},expectedVersion:command.expected_version,
              note:command.note??null,externalVisible:command.external_visible??false,reasonCode:command.reason_code,
              ...(action==='dismiss'?{secondaryReasonCode:command.secondary_reason_code??null,duplicateOfRef:command.duplicate_of_ref??null,notifyReporter:command.notify_reporter}:{}),
              traceId:'p2-016:'+command.client_command_id},transaction);
          }
          let handlingCycleId:string|null=null;
          if(cycleAware){
            // The Core Action still holds the Ticket lock. Read its authoritative current cycle;
            // the existing same-Ticket foreign keys bind this real event without creating a round.
            const selected=await transaction.query<{cycle_id:string|null}>('SELECT current_handling_cycle_id::text AS cycle_id FROM pilot_ticket.ticket WHERE id=$1::uuid',[ticket.id]);
            const current=selected.rows[0];if(!current)failP2016('ACTION_FAILED',503);
            handlingCycleId=current.cycle_id===null?null:uuidP2016(current.cycle_id);
            if(handlingCycleId!==null)await transaction.query('INSERT INTO pilot_ticket.ticket_handling_cycle_event(ticket_id,cycle_id,ticket_event_id) VALUES($1::uuid,$2::uuid,$3::uuid)',[ticket.id,handlingCycleId,result.event.event_id]);
          }
          if(action==='accept'){
            // The legacy HTTP command shares an already established round; it never creates one.
            // Read through JSON so the baseline without the cycle migration stays compatible.
            const current=await transaction.query<{cycle_id:string|null}>(`SELECT to_jsonb(t)->>'current_handling_cycle_id' AS cycle_id
              FROM pilot_ticket.ticket t WHERE t.id=$1::uuid`,[ticket.id]);
            const cycleId=current.rows[0]?.cycle_id;
            if(cycleId)await transaction.query('INSERT INTO pilot_ticket.ticket_handling_cycle_event(ticket_id,cycle_id,ticket_event_id) VALUES($1::uuid,$2::uuid,$3::uuid)',[ticket.id,cycleId,result.event.event_id]);
          }
          if(notificationProjector&&!closure)await notificationProjector.project({transaction,ticket:result.ticket,event:result.event});
          if(realtimeProjector)await realtimeProjector({transaction,ticket:result.ticket,event:result.event,command});
          return {ok:true,ticket_id:ticket.id,ticket_version:result.ticket.version,ticket_event_id:result.event.event_id,control_event_id:control?.event?.id??null,...(newCycle?{handling_cycle:newCycle}:{}),...(cycleAware?{handling_cycle_id:handlingCycleId}:{})};
        },
      });
    },
  });
}
