import type {P2016RuntimeOptions} from './p2-016-runtime.mjs';
import {failP2016} from './p2-016-domain-contracts.mjs';

// Only this host has the full human service contract. A different host must
// still explicitly request each optional port it implements.
const standard=[
 'ticketSelfHandlingEnabled','ticketConversationSelfHandlingEnabled','ticketAssignmentEnabled',
 'ticketWaitingActionsEnabled','ticketStaffCompletionEnabled','ticketReopenRoundsEnabled',
 'workbenchManualReviewEnabled','workbenchReviewResolveAndStartEnabled','workbenchManualReportsEnabled',
 'workbenchConversationsEnabled','workbenchConversationInboxEnabled','workbenchInternalNotesEnabled',
 'workbenchSearchEnabled','workbenchRemindersEnabled','workbenchFollowEnabled','workbenchPersonalReadEnabled',
 'workbenchRealtimeEnabled','workbenchSupplementFollowUpEnabled','sourceGroupDirectoryEnabled',
 'mvpNotificationsEnabled','ticketRoundNotificationsEnabled','notificationExceptionsEnabled',
] as const satisfies readonly (keyof P2016RuntimeOptions)[];

// These ports remain available to their historical, independent hosts.
const independent=[
 'workbenchBoardActionsEnabled','workbenchActivityEnabled','workbenchAssignmentHistoryEnabled',
 'workbenchFollowUpSchedulesEnabled','ticketReturnToDispatchEnabled','ticketUnassignEnabled',
 'ticketTakeoverEnabled','ticketTakeoverCompletionEnabled','workbenchDraftRecoveryEnabled',
 'botReporterFeedbackDraftRecoveryEnabled','workbenchReporterCandidatesEnabled',
] as const satisfies readonly (keyof P2016RuntimeOptions)[];
const dependent=['botReporterFeedbackEnabled','workbenchAttachmentsEnabled','workbenchManualReportDraftRecoveryEnabled'] as const;
type Key=typeof standard[number]|typeof independent[number]|typeof dependent[number];
type Features=Readonly<Record<Key,boolean>>;
export const humanMemberService=Object.freeze({
 featureFlags:Object.freeze({YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true}),
 reporterFeedbackEnabled:true,reporterFeedbackDraftRecoveryEnabled:false,
});

function checked(value:boolean|undefined){
 if(value!==undefined&&typeof value!=='boolean')failP2016('FLAG_INVALID',503);
 return value===true;
}

export function workbenchFeatures(input:Partial<P2016RuntimeOptions>,host:'human-v1'|'custom'):Features{
 const human=host==='human-v1';
 const result={} as Record<Key,boolean>;
 for(const key of standard)result[key]=human||checked(input[key]);
 for(const key of independent)result[key]=!human&&checked(input[key]);
 result.workbenchManualReportDraftRecoveryEnabled=input.workbenchManualReportDraftRecoveryEnabled===undefined
   ?result.workbenchDraftRecoveryEnabled:checked(input.workbenchManualReportDraftRecoveryEnabled);
 result.botReporterFeedbackEnabled=human?!!input.identityMapping:checked(input.botReporterFeedbackEnabled);
 result.workbenchAttachmentsEnabled=human?!!input.attachmentStore:checked(input.workbenchAttachmentsEnabled);
 return Object.freeze(result);
}
