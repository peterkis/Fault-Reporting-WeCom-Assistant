import type {BoardColumn,BoardCompletionRange,WorkbenchCard,WorkbenchScopeChangeCode,WorkbenchStorageFailureCode} from './web01_workbench_contracts.js';
import type {SharedFollowUpActive} from './workbench_follow_up_schedule_contracts.js';
import type {WorkbenchFollowAttention} from './workbench_item_follow_contracts.js';

/** SOURCE_ONLY contract. No search route or query is mounted by this declaration. */
export type WorkbenchSearchColumn=BoardColumn|'all';
export type WorkbenchSearchResponsibility='any'|'handling'|'communication'|'following'|'unassigned';
export type WorkbenchSearchSource='WECOM_DIRECT'|'WECOM_GROUP'|'WEB_REQUEST'|'MANUAL_PHONE'|'MANUAL_ON_SITE';
export type WorkbenchSearchStatus='NEW'|'QUEUED'|'ACCEPTED'|'REOPENED'|'IN_PROGRESS'|'WAITING_REQUESTER'|'WAITING_VENDOR'|
 'RESOLVED'|'COMPLETED'|'DISMISSED'|'PENDING'|'RECEIVED'|'WAITING_DESCRIPTION'|'WAITING_TRIAGE'|'FAILED';
export interface WorkbenchSearchCriteria {
 readonly q:string;readonly column:WorkbenchSearchColumn;readonly range:BoardCompletionRange;readonly scope:'team'|'related';
 readonly responsibility:WorkbenchSearchResponsibility;readonly resolver_team_id:string|null;readonly assignee_id:string|null;
 readonly sources:ReadonlyArray<WorkbenchSearchSource>;readonly source_group_ref:string|null;
 readonly statuses:ReadonlyArray<WorkbenchSearchStatus>;readonly supplement:'any'|'pending'|'followed'|'none';
 readonly schedule:'any'|'active'|'due'|'none';
 /** Optional restriction of third-column states; it does not filter pending or active states. */
 readonly closure_kind?:'completed'|'dismissed';
 /** Only range=custom: inclusive real Shanghai dates, handled_from<=handled_to<9999-12-31. */
 readonly handled_from?:string;readonly handled_to?:string;
}
export interface WorkbenchSearchRequest {readonly criteria:WorkbenchSearchCriteria;readonly cursor:string|null;readonly limit:number}
/** Card 29 L6: search items carry the same optional service and stage timing projection as board cards. */
export type WorkbenchSearchCard=WorkbenchCard&{
 readonly attention?:WorkbenchFollowAttention;
 readonly supplement_follow_up?:Readonly<{has_pending_supplements:boolean}>;
 readonly follow_up_schedule?:SharedFollowUpActive|null;
};
export interface WorkbenchSearchPage {
 readonly items:ReadonlyArray<WorkbenchSearchCard>;readonly next_cursor:string|null;
 readonly column:WorkbenchSearchColumn;
 readonly range:Readonly<{mode:BoardCompletionRange;from:string;until:string;timezone:'Asia/Shanghai'}>;
 readonly criteria:WorkbenchSearchCriteria;
}
/** Planned HTTP error names; SEARCH_RATE_LIMITED is not registered in a running host yet. */
export type WorkbenchSearchErrorCode=WorkbenchScopeChangeCode|WorkbenchStorageFailureCode|'WORKBENCH_UNAUTHENTICATED'|'WORKBENCH_AUTH_EXPIRED'|'WORKBENCH_FORBIDDEN'|
 'P2_016_FORBIDDEN'|'P2_016_INPUT_INVALID'|'P2_016_LIMIT_INVALID'|'P2_016_CURSOR_INVALID'|'P2_016_NOT_FOUND'|
 'P2_016_DISABLED'|'P2_016_ACTION_FAILED'|'P2_016_SEARCH_RATE_LIMITED';
