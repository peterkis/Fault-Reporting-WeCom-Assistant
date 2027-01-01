// Explicit optional dependency of the validation host. Never package this module with human-v1.
export {completionDismissalSchemaReady,requireCompletionDismissalSchema} from './completion-dismissal-migrate.mjs';
export {fkIndexesSchemaReady,predecessorIndexRows} from './fk-indexes-migrate.mjs';
export {notificationVocabularySchemaReady,requireNotificationVocabularySchema} from './notification-vocabulary-migrate.mjs';
export {realtimeStreamTailSchemaReady} from './realtime-stream-tail-migrate.mjs';
export {retentionTimeContractSchemaReady} from './retention-and-time-contract-migrate.mjs';
export {SERVICE_CLOSURE_MIGRATION_ID,requireServiceClosureSchema,serviceClosureSchemaReady} from './service-closure-migrate.mjs';
export {claimIndexesSchemaReady} from './skip-locked-claims-migrate.mjs';
export {requireSystemClosureRestoreSchema,systemClosureRestoreSchemaReady} from './system-closure-restore-migrate.mjs';
export {returnToDispatchMigrationReady} from './ticket-return-to-dispatch-migrate.mjs';
export {requireTicketTerminalAtSchema,ticketTerminalAtSchemaReady} from './ticket-terminal-at-migrate.mjs';
export {followReceiptSchemaReady,followSchemaReady,prepareFollowChecksums} from './workbench-follow-migrate.mjs';
export {followUpDueSchemaReady} from './workbench-follow-up-due-migrate.mjs';
export {followUpChecksum,followUpSchemaReady} from './workbench-follow-up-schedules-migrate.mjs';
export {personalReadSchemaReady} from './workbench-personal-read-migrate.mjs';
export {workbenchReadIndexesCompatible} from './workbench-read-indexes-migrate.mjs';
export {RECEIPT_RELATION,workbenchReadinessCatalog} from './workbench-readiness-catalog.mjs';
export {SUPPLEMENT_FOLLOW_UP_MIGRATION_ID,supplementFollowUpCapabilities,supplementFollowUpSchemaReady} from './workbench-supplement-follow-up-migrate.mjs';
