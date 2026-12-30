import type { LocalDateTime, PhysicalEpochMs } from './time_contracts.js';
import type {ManualReportProjection} from './workbench_manual_report_contracts.js';
import type {VerifiedManualReportProjection} from './workbench_reporter_candidates_contracts.js';

/** P2-016 Internal Beta contracts. Plain JSON only. All business timestamps are Asia/Shanghai local strings. */

export type P2016WebReport = { readonly source_kind: "WEB_REQUEST"; readonly description: string; readonly location: { readonly text: string | null; readonly unknown: boolean } | null; readonly service_code: string | null; readonly impact_scope: "UNKNOWN" | "SELF" | "SINGLE_WORKSTATION" | "MULTIPLE_USERS" | "DEPARTMENT"; readonly reported_department_text: string | null; readonly extension: string | null; readonly supplements: ReadonlyArray<{ readonly input_revision: string; readonly text: string | null }>; };

export type P2016TicketDetail = { readonly id: string; readonly ticket_no: string; readonly request_type: "INCIDENT" | "SERVICE_REQUEST"; readonly status: "NEW" | "QUEUED" | "ACCEPTED" | "IN_PROGRESS" | "WAITING_REQUESTER" | "WAITING_VENDOR" | "RESOLVED" | "COMPLETED" | "REOPENED" | "DISMISSED"; readonly priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; readonly resolver_team_id: string; readonly assignee_id: string | null; readonly version: number; readonly created_at: LocalDateTime; readonly updated_at: LocalDateTime; readonly intake_id: string; readonly external_status: string; readonly allowed_actions: ReadonlyArray<"queue" | "accept" | "start" | "request-information" | "wait-vendor" | "resume" | "resolve" | "confirm" | "reopen" | "dismiss" | "restore" | "add-note" | "unassign" | "assign" | "transfer-assignment" | "takeover" | "takeover-and-start" | "take-and-start" | "accept-for-later" | "take-and-start-with-conversations" | "accept-for-later-with-conversations" | "complete" | "return-to-dispatch">; readonly handling_cycle?: P2016HandlingCycle | null; readonly web_report?: P2016WebReport; readonly reopen_follow_up?: Readonly<{origin:'WEB_REPORTER'|'BOT_REPORTER'|'MANUAL_REPORTER'|'STAFF';is_previous_handler:boolean;awaiting_acceptance:true}>; };

export type P2016TicketList = { readonly items: ReadonlyArray<P2016TicketDetail>; readonly next_cursor: string | null; };

export type P2016TicketActionCommand = { readonly client_command_id: string; readonly expected_version: number; readonly reason_code: string; readonly note?: string; readonly external_visible?: boolean; };
/** Dedicated internal-notes HTTP contract. Legacy notes keeps its separate compatibility contract. */
export type P2016InternalNoteCommand = { readonly client_command_id: string; readonly expected_version: number; readonly reason_code: string; readonly note: string; readonly external_visible: false; };
export type P2016InternalNoteResult = { readonly ok: true; readonly ticket_id: string; readonly ticket_version: number; readonly ticket_event_id: string; readonly control_event_id: null; readonly replayed: boolean; };
export type P2016ReopenResult=P2016InternalNoteResult&Readonly<{handling_cycle:Readonly<{id:string;cycle_no:number;first_responsibility_event_id:null;staff_completion_event_id:null}>}>;
export type P2016ReopenReceipt=Readonly<{client_command_id:string;ticket_id:string}>&(Readonly<{state:'UNKNOWN'}>|Readonly<{state:'FAILED';error:Readonly<{code:string;retryable:false}>}>|Readonly<{state:'COMMITTED';result:P2016ReopenResult}>);
export type P2016InternalNoteReceipt = Readonly<{client_command_id:string;ticket_id:string}> & (
  Readonly<{state:'UNKNOWN'}> | Readonly<{state:'COMMITTED';result:P2016InternalNoteResult}> | Readonly<{state:'FAILED';error:Readonly<{code:string;retryable:false}>}>);

/** T10's closed human-action payload. The first source slice enables request-information only. */
export type P2016WaitingActionCommand = { readonly client_command_id:string; readonly expected_version:number; readonly reason_code:string; readonly note:string; readonly external_visible:false; };
/** The reference is the actual persisted current cycle, or null for a lawful legacy Ticket without one. */
export type P2016RequestInformationResult = P2016InternalNoteResult & { readonly handling_cycle_id:string|null; };
export type P2016TicketEventProjection = { readonly event_id:string; readonly event_type:string; readonly old_status:P2016TicketDetail['status']|null; readonly new_status:P2016TicketDetail['status']|null; readonly aggregate_version:number; readonly event_ordinal:number; readonly created_at:string; readonly has_internal_note:boolean; readonly has_external_note:boolean; readonly handling_cycle_id?:string|null; };
export type P2016TicketEventPage = { readonly items:ReadonlyArray<P2016TicketEventProjection>; readonly next_cursor:string|null; };

export type P2016TicketTransferCommand = { readonly client_command_id: string; readonly expected_version: number; readonly reason_code: string; readonly target_principal_id: string; readonly resolver_team_id?: string; };

export type P2016CombinedTakeoverAccept = { readonly client_command_id: string; readonly ticket_id: string; readonly expected_ticket_version: number; readonly expected_session_row_version: number; readonly reason_code: string; };

export type P2016ResponsibilityView = { readonly ticket_id: string; readonly ticket_assignee_id: string | null; readonly ticket_assignee_name: string | null; readonly resolver_team_id: string; readonly resolver_team_name: string | null; readonly conversations: ReadonlyArray<{ readonly session_id: string; readonly session_row_version: string; readonly combined_accept_allowed: boolean; readonly conversation_principal_id: string | null; readonly conversation_principal_name: string | null; readonly assignment_status: string | null; readonly assignment_version: string | null; }>; };

export type P2016ManualReviewList = { readonly items: ReadonlyArray<{ readonly id: string; readonly review_key: string; readonly journey_id: string; readonly decision_id: string; readonly service_intake_id: string; readonly linked_ticket_id: string | null; readonly review_reason_code: string; readonly priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; readonly status: "PENDING" | "RESOLVED" | "CANCELLED"; readonly row_version: string; readonly created_at: LocalDateTime; }>; readonly next_cursor: string | null; };

/** Original callback instructions. Only present on an authorized, retained manual review. */
export type ManualReviewContact = {
  readonly actor_display_name: string;
  readonly report_department: string | null;
  readonly contact: string;
  readonly contact_source: 'DIRECTORY' | 'MANUAL';
  readonly contact_edited: boolean;
};
export type P2016ManualReviewDetail = { readonly id: string; readonly review_key: string; readonly journey_id: string; readonly decision_id: string; readonly service_intake_id: string; readonly linked_ticket_id: string | null; readonly review_reason_code: string; readonly priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; readonly status: "PENDING" | "RESOLVED" | "CANCELLED"; readonly row_version: string; readonly created_at: LocalDateTime; readonly safe_result: { readonly result_code: string; readonly reason_code: string; readonly catalog_version: string; readonly rule_set_version: string; readonly engine_version: string; readonly decision_policy_version: string; readonly source_refs: ReadonlyArray<string>; readonly message_sequence_window: { readonly start: number; readonly end: number; readonly count: number; }; readonly fact_provenance: ReadonlyArray<{ readonly fact_id: string; readonly field_path: string; readonly normalized_value: string | number | boolean | null | ReadonlyArray<string | number | boolean | null>; readonly assertion: string; readonly source_kind: string; readonly source_ref: string; readonly source_hash: string; readonly observed_at: LocalDateTime; readonly confidence_level: string; readonly reliability_tier: number; readonly status: string; readonly sensitivity: string; readonly catalog_version: string; readonly rule_set_version: string; readonly rule_id: string | null; }>; readonly known_fields: { readonly selected_service_code?: string | null; readonly symptom_codes?: ReadonlyArray<string>; readonly domain_intent?: string; readonly transaction_stage?: string; readonly scope?: string; }; readonly unknown_fields: ReadonlyArray<string>; readonly conflicts: ReadonlyArray<{ readonly code: string; readonly source_refs?: ReadonlyArray<string>; }>; readonly clinical_safety_risk: string; readonly manual_review_required: boolean; readonly ticket_creation_recommended: boolean; readonly incident_review_candidate: boolean; readonly safe_action_suggestions: ReadonlyArray<{ readonly action_ordinal: number; readonly action_type: string; readonly execution_policy: string; readonly safe_payload: { readonly service_intake_id: string; readonly journey_ref: string; readonly clarification_code?: string | null; readonly template_code?: string | null; }; readonly payload_hash: string; }>; readonly input_hash: string; readonly result_hash: string; readonly human_override?: { readonly resolution_code: "CONFIRM_TICKET_ELIGIBLE" | "CLASSIFY_SERVICE_REQUEST" | "REQUEST_DESCRIPTION" | "CLASSIFY_BUSINESS_CONSULTATION" | "ACKNOWLEDGE" | "MARK_OUT_OF_SCOPE" | "KEEP_INCIDENT_REVIEW_CANDIDATE" | "CANCEL_REVIEW"; readonly principal_id: string; }; }; readonly allowed_resolutions: ReadonlyArray<"CONFIRM_TICKET_ELIGIBLE" | "CLASSIFY_SERVICE_REQUEST" | "REQUEST_DESCRIPTION" | "CLASSIFY_BUSINESS_CONSULTATION" | "ACKNOWLEDGE" | "MARK_OUT_OF_SCOPE" | "KEEP_INCIDENT_REVIEW_CANDIDATE" | "CANCEL_REVIEW">; readonly unsupported_resolutions: ReadonlyArray<"LINK_EXISTING_JOURNEY">; readonly web_report?: P2016WebReport; readonly manual_report?: ManualReportProjection|VerifiedManualReportProjection; readonly manual_contact?: ManualReviewContact; };

export type P2016ManualReviewResolution = { readonly client_command_id: string; readonly expected_row_version: string; readonly resolution_code: "CONFIRM_TICKET_ELIGIBLE" | "CLASSIFY_SERVICE_REQUEST" | "REQUEST_DESCRIPTION" | "CLASSIFY_BUSINESS_CONSULTATION" | "ACKNOWLEDGE" | "MARK_OUT_OF_SCOPE" | "KEEP_INCIDENT_REVIEW_CANDIDATE" | "CANCEL_REVIEW"; readonly resolution_reason_code: string; } & Readonly<Partial<import('./unified_closure_contracts.js').ClosureInput>>;

export type P2016TicketNotification = { readonly route_kind?: "YIXIAOXIU_APP"; readonly node?: "FIRST_RESPONSIBILITY" | "FIRST_HANDLING" | "STAFF_COMPLETED" | null; readonly cycle_no?: number | null; readonly notification_type: "TICKET_CREATED" | "TICKET_ACCEPTED" | "TICKET_IN_PROGRESS" | "WAITING_REQUESTER" | "WAITING_VENDOR" | "TICKET_RESOLVED" | "TICKET_COMPLETED" | "TICKET_REOPENED" | "TICKET_RESTORED" | "TICKET_DISMISSED"; readonly destination_type: "PERSON" | "GROUP"; readonly delivery_id: string; readonly status: "PENDING" | "LEASED" | "SENDING" | "SENT" | "DEAD_LETTER" | "RECONCILIATION_REQUIRED" | "CANCELLED"; readonly side_effect_state: "NOT_ATTEMPTED" | "ACKNOWLEDGED" | "UNKNOWN"; readonly attempt_count: number; readonly sent_at: LocalDateTime | null; readonly created_at: LocalDateTime; };

export type P2016TemplateCardViewModel = { readonly public_ref: string; readonly suffix: string; readonly status: "NEW" | "QUEUED" | "ACCEPTED" | "IN_PROGRESS" | "WAITING_REQUESTER" | "WAITING_VENDOR" | "RESOLVED" | "COMPLETED" | "REOPENED" | "DISMISSED"; readonly occurred_at: LocalDateTime; readonly version: number; readonly notification_type: "TICKET_CREATED" | "TICKET_ACCEPTED" | "TICKET_IN_PROGRESS" | "WAITING_REQUESTER" | "WAITING_VENDOR" | "TICKET_RESOLVED" | "TICKET_COMPLETED" | "TICKET_REOPENED" | "TICKET_RESTORED" | "TICKET_DISMISSED"; readonly source: "GROUP" | "DIRECT"; };

export type P2016ReporterAccessGrant = { readonly grant_id: string; readonly ticket_id: string; readonly public_ref_id: string; readonly delivery_id: string; readonly message_id: string; readonly reporter_binding_hash: string; readonly nonce: string; readonly token_hash: string; readonly purpose: "REPORTER_TIMELINE"; readonly state: "ISSUED" | "CONSUMED" | "REVOKED" | "EXPIRED"; readonly issued_at: LocalDateTime; readonly issued_epoch_ms: PhysicalEpochMs; readonly expires_at: LocalDateTime; readonly expires_epoch_ms: PhysicalEpochMs; readonly row_version: string; readonly consumed_at: LocalDateTime | null; readonly revoked_at: LocalDateTime | null; readonly consumed_epoch_ms: PhysicalEpochMs | null; readonly revoked_epoch_ms: PhysicalEpochMs | null; };

export type P2016ReporterSession = { readonly public_ref: string; readonly identity_mode: "BOUND_ACCESS_SESSION"; readonly read_only: true; };

export type P2016ReporterTicketView = { readonly status:P2016TicketDetail['status']; readonly closure_text:string|null; readonly public_ref: string; readonly ticket_no: string; readonly suffix: string; readonly title: "信息服务申请" | "信息系统故障报修"; readonly external_status: string; readonly created_at: LocalDateTime; readonly updated_at: LocalDateTime; readonly version: number; readonly guidance: "如未解决，请在企业微信机器人单聊中回复。"|"如未解决，请联系工作人员补充情况。"; };

export type P2016ReporterTimeline = { readonly items: ReadonlyArray<{ readonly ref: string; readonly text: string; readonly occurred_at: LocalDateTime; readonly source_rank: 0; readonly source_ordinal: number; }>; readonly next_cursor: string | null; };

export interface UnifiedTicketQueryPort {
  list(input: Readonly<{ authContext: unknown; state?: string; cursor?: string | null; limit?: number }>): Promise<P2016TicketList>;
  detail(input: Readonly<{ authContext: unknown; ticketId: string }>): Promise<P2016TicketDetail>;
  responsibility(input: Readonly<{ authContext: unknown; ticketId: string }>): Promise<P2016ResponsibilityView>;
}

export type P2016CommandResult = Readonly<{ ok: true; ticket_id?: string; ticket_version?: number; ticket_event_id?: string; replayed: boolean }> | Readonly<{ ok: false; error: Readonly<{ code: string; retryable: boolean }>; replayed: boolean }>;
export interface UnifiedTicketCommandPort { perform(input: Readonly<{ authContext: unknown; command: P2016TicketActionCommand & Readonly<{ ticket_id: string; action: string }> }>): Promise<P2016CommandResult>; }
/** Reporter access grants are private persistence metadata; they are NEVER returned by public HTTP reads. */

export type P2016HandlingCycle = {readonly id:string;readonly cycle_no:number;readonly first_responsibility_event_id:string|null;readonly staff_completion_event_id?:string|null};
export type P2016SelfHandlingCommand = {readonly client_command_id:string;readonly expected_version:number;readonly reason_code:string;readonly resolver_team_id:string};
export type P2016SelfHandlingResult = P2016InternalNoteResult & {readonly handling_cycle:P2016HandlingCycle & {readonly first_responsibility_event_id:string}};
export type P2016ConversationHandlingAction='take-and-start-with-conversations'|'accept-for-later-with-conversations';
export type P2016ConversationHandlingCommand=P2016SelfHandlingCommand&{readonly communication_choice:'TAKE_SELECTED'|'RETAIN_CURRENT';readonly sessions:ReadonlyArray<{readonly session_id:string;readonly expected_row_version:number}>};
export type P2016RelatedConversation={readonly session_id:string;readonly session_row_version:string;readonly conversation_principal_id:string|null;readonly conversation_principal_name:string|null;readonly assignment_status:'ASSIGNED'|'UNASSIGNED'|null;readonly take_allowed:boolean};
export type P2016RelatedConversationPage={readonly items:ReadonlyArray<P2016RelatedConversation>;readonly next_cursor:string|null};
export type P2016ConversationHandlingResult=P2016SelfHandlingResult&{readonly communication_choice:'TAKE_SELECTED'|'RETAIN_CURRENT';readonly conversations:ReadonlyArray<{readonly session_id:string;readonly session_row_version:number;readonly control_event_id:string|null;readonly changed:boolean}>};
export type P2016ConversationHandlingAcknowledgement={readonly state:'UNKNOWN'}|{readonly state:'FAILED';readonly error:{readonly code:string;readonly retryable:false}}|{readonly state:'COMMITTED';readonly ticket_id:string;readonly ticket_version:number;readonly ticket_event_id:string};

export type P2016CompletionCommand = Readonly<{client_command_id:string;expected_version:number;reason_code:'STAFF_COMPLETED';handling_cycle_id:string;internal_process:string;external_summary:string;external_summary_confirmed:true}>;
export type P2016CompletionResult = P2016InternalNoteResult & Readonly<{completion:Readonly<{cycle_id:string;cycle_no:number;event_id:string;basis:'STAFF_COMPLETED'}>}>;
export type P2016CompletionReceipt = Readonly<{client_command_id:string;ticket_id:string}> & (Readonly<{state:'UNKNOWN'}>|Readonly<{state:'COMMITTED';result:P2016CompletionResult}>|Readonly<{state:'FAILED';error:Readonly<{code:string;retryable:false}>}>);

export type P2016AssignmentAction='assign'|'transfer-assignment';
/** Receipt acknowledges only the current authorized Ticket; no selected Session identity is returned. */
export type P2016AssignmentAcknowledgement=P2016ConversationHandlingAcknowledgement;
export type P2016AssignmentCommand=Readonly<{client_command_id:string;expected_version:number;reason_code:string;target_principal_id:string;resolver_team_id:string;communication_choice:'TRANSFER_SELECTED'|'RETAIN_CURRENT';sessions:ReadonlyArray<{readonly session_id:string;readonly expected_row_version:number}>}>;
export type P2016AssignmentResult=P2016InternalNoteResult&Readonly<{handling_cycle:P2016HandlingCycle|null;communication_choice:'TRANSFER_SELECTED'|'RETAIN_CURRENT';conversations:ReadonlyArray<{readonly session_id:string;readonly session_row_version:number;readonly control_event_id:string|null;readonly changed:boolean}>}>;
export type P2016AssignmentTargets=Readonly<{resolver_teams:ReadonlyArray<{readonly team_id:string;readonly display_name:string}>;resolver_team_id:string|null;items:ReadonlyArray<{readonly principal_id:string;readonly display_name:string}>}>;
