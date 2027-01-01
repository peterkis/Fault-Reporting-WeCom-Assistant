// The old catalogs belong to isolated validations only. Formal role startup
// always certifies the pool against the pinned database release instead.
export const verificationCatalog=()=>import('../scripts/verification-catalog.mjs');
type Catalog=Awaited<ReturnType<typeof verificationCatalog>>;
function deferred<A extends unknown[],R>(select:(catalog:Catalog)=>(...args:A)=>Promise<R>){
  return async(...args:A)=>select(await verificationCatalog())(...args);
}

export const completionDismissalSchemaReady=deferred(c=>c.completionDismissalSchemaReady);
export const requireCompletionDismissalSchema=deferred(c=>c.requireCompletionDismissalSchema);
export const fkIndexesSchemaReady=deferred(c=>c.fkIndexesSchemaReady);
export const predecessorIndexRows=deferred(c=>c.predecessorIndexRows);
export const notificationVocabularySchemaReady=deferred(c=>c.notificationVocabularySchemaReady);
export const requireNotificationVocabularySchema=deferred(c=>c.requireNotificationVocabularySchema);
export const realtimeStreamTailSchemaReady=deferred(c=>c.realtimeStreamTailSchemaReady);
export const retentionTimeContractSchemaReady=deferred(c=>c.retentionTimeContractSchemaReady);
export const requireServiceClosureSchema=deferred(c=>c.requireServiceClosureSchema);
export const serviceClosureSchemaReady=deferred(c=>c.serviceClosureSchemaReady);
export const claimIndexesSchemaReady=deferred(c=>c.claimIndexesSchemaReady);
export const requireSystemClosureRestoreSchema=deferred(c=>c.requireSystemClosureRestoreSchema);
export const systemClosureRestoreSchemaReady=deferred(c=>c.systemClosureRestoreSchemaReady);
export const returnToDispatchMigrationReady=deferred(c=>c.returnToDispatchMigrationReady);
export const requireTicketTerminalAtSchema=deferred(c=>c.requireTicketTerminalAtSchema);
export const ticketTerminalAtSchemaReady=deferred(c=>c.ticketTerminalAtSchemaReady);
export const followReceiptSchemaReady=deferred(c=>c.followReceiptSchemaReady);
export const followSchemaReady=deferred(c=>c.followSchemaReady);
export const prepareFollowChecksums=deferred(c=>c.prepareFollowChecksums);
export const followUpDueSchemaReady=deferred(c=>c.followUpDueSchemaReady);
export const followUpChecksum=deferred(c=>c.followUpChecksum);
export const followUpSchemaReady=deferred(c=>c.followUpSchemaReady);
export const personalReadSchemaReady=deferred(c=>c.personalReadSchemaReady);
export const workbenchReadIndexesCompatible=deferred(c=>c.workbenchReadIndexesCompatible);
export const workbenchReadinessCatalog=deferred(c=>c.workbenchReadinessCatalog);
export const supplementFollowUpCapabilities=deferred(c=>c.supplementFollowUpCapabilities);
export const supplementFollowUpSchemaReady=deferred(c=>c.supplementFollowUpSchemaReady);
