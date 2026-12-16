import {migrateWorkbenchSourceGroups} from '../../app/server/scripts/workbench-source-groups-migrate.mjs';
import {migrateTicketSelfHandling} from '../../app/server/scripts/ticket-self-handling-migrate.mjs';
import {migrateTicketStaffCompletion} from '../../app/server/scripts/ticket-staff-completion-migrate.mjs';
import {migrateTicketRoundNotifications} from '../../app/server/scripts/ticket-round-notifications-migrate.mjs';
import {migrateWorkbenchManualReports} from '../../app/server/scripts/workbench-manual-reports-migrate.mjs';
import {migrateTicketReopenRounds} from '../../app/server/scripts/ticket-reopen-rounds-migrate.mjs';
import {migrateWorkbenchVerifiedManualReports} from '../../app/server/scripts/workbench-verified-manual-reports-migrate.mjs';
import {migrateWorkbenchPersonalRead} from '../../app/server/scripts/workbench-personal-read-migrate.mjs';
import {migrateWorkbenchFollow} from '../../app/server/scripts/workbench-follow-migrate.mjs';
import {migrateTicketUnassign} from '../../app/server/scripts/ticket-unassign-migrate.mjs';
import {migrateTicketReturnToDispatch} from '../../app/server/scripts/ticket-return-to-dispatch-migrate.mjs';
import {migrateWorkbenchFollowUpSchedules} from '../../app/server/scripts/workbench-follow-up-schedules-migrate.mjs';
import {migrateBotReporterFeedback} from '../../app/server/scripts/bot-reporter-feedback-migrate.mjs';
import {migrateWorkbenchFollowUpDueSignals} from '../../app/server/scripts/workbench-follow-up-due-migrate.mjs';
import {migrateIncidentInternalNotes} from '../../app/server/scripts/incident-internal-notes-migrate.mjs';
import {migrateIncidentPublicProgress} from '../../app/server/scripts/incident-public-progress-migrate.mjs';
import {migrateIncidentOwnerTransfer} from '../../app/server/scripts/incident-owner-transfer-migrate.mjs';
import {migrateIncidentDeliveryControl} from '../../app/server/scripts/incident-delivery-control-migrate.mjs';
import {migrateConversationDeliveryCommands} from '../../app/server/scripts/conversation-delivery-commands-migrate.mjs';
import {migrateWorkbenchSupplementFollowUp} from '../../app/server/scripts/workbench-supplement-follow-up-migrate.mjs';
import {migrateMvpNotifications} from '../../app/server/scripts/mvp-notifications-migrate.mjs';
import {migrateYxxH5} from '../../app/server/scripts/yxx-h5-migrate.mjs';
import {migrateTicketReporterProfiles} from '../../app/server/scripts/ticket-reporter-profiles-migrate.mjs';
import {migrateWorkbenchDisplayMedia} from '../../app/server/scripts/workbench-display-media-migrate.mjs';
import {migrateServiceClosure} from '../../app/server/scripts/service-closure-migrate.mjs';
import {migrateCompletionDismissal} from '../../app/server/scripts/completion-dismissal-migrate.mjs';
import {migrateNotificationVocabulary} from '../../app/server/scripts/notification-vocabulary-migrate.mjs';
import {migrateSystemClosureRestore} from '../../app/server/scripts/system-closure-restore-migrate.mjs';
import {migrateTicketTerminalAt} from '../../app/server/scripts/ticket-terminal-at-migrate.mjs';
import {migrateFkIndexes} from '../../app/server/scripts/fk-indexes-migrate.mjs';
import {migrateRetentionTimeContract} from '../../app/server/scripts/retention-and-time-contract-migrate.mjs';
import {migrateRealtimeStreamTail} from '../../app/server/scripts/realtime-stream-tail-migrate.mjs';
import {migrateClaimIndexes} from '../../app/server/scripts/skip-locked-claims-migrate.mjs';
import {migrateWorkbenchReadIndexes} from '../../app/server/scripts/workbench-read-indexes-migrate.mjs';

type ReplayStep = [migration: string, apply: () => Promise<{status: string}>];

// A 049-first installation lacks the 048 receipt. Keep both calls to the
// return-to-dispatch migrator on opposite sides of the 049 installation.
export function currentReplaySteps(databaseUrl: string, catalogProfile?: 'CURRENT_V3_62'|'CURRENT_V4_63'): {v2: ReplayStep[]; v3: ReplayStep[]; v4: ReplayStep[]} {
  const options = {databaseUrl, mode: 'apply' as const};
  const targeted = {...options, expectedDatabase: new URL(databaseUrl).pathname.slice(1)};
  return {
    v2: [
      ['037', () => migrateWorkbenchSourceGroups(options)],
      ['039', () => migrateTicketSelfHandling(options)],
      ['040', () => migrateTicketStaffCompletion(options)],
      ['041/052', () => migrateTicketRoundNotifications(options)],
      ['042', () => migrateWorkbenchManualReports(options)],
      ['043', () => migrateTicketReopenRounds(options)],
      ['045/051', () => migrateWorkbenchVerifiedManualReports(options)],
      ['047', () => migrateWorkbenchPersonalRead(options)],
      ['044', () => migrateWorkbenchFollow(options)],
      ['046', () => migrateTicketUnassign(options)],
      ['048', () => migrateTicketReturnToDispatch(options)],
      ['049', () => migrateWorkbenchFollowUpSchedules(options)],
      ['057', () => migrateTicketReturnToDispatch(options)],
      ['050', () => migrateBotReporterFeedback(options)],
      ['053', () => migrateWorkbenchFollowUpDueSignals(options)],
      ['055', () => migrateIncidentInternalNotes(options)],
      ['058', () => migrateIncidentPublicProgress(options)],
      ['054', () => migrateIncidentOwnerTransfer(options)],
      ['060', () => migrateIncidentDeliveryControl(options)],
      ['061', () => migrateConversationDeliveryCommands(options)],
      ['062', () => migrateWorkbenchSupplementFollowUp(options)],
      ['063', () => migrateMvpNotifications(options)],
      ['064/065/066', () => migrateYxxH5({...targeted, includePreviews: true, ...(catalogProfile && {catalogProfile})})],
    ],
    v3: [
      ['067', () => migrateTicketReporterProfiles(targeted)],
      ['068', () => migrateWorkbenchDisplayMedia({...targeted, target: 'avatars'})],
      ['069', () => migrateWorkbenchDisplayMedia({...targeted, target: 'media'})],
      ['070', () => migrateWorkbenchDisplayMedia({...targeted, target: 'previews'})],
      ['071', () => migrateServiceClosure(options)],
      ['072', () => migrateCompletionDismissal(options)],
      ['073', () => migrateNotificationVocabulary(options)],
      ['074', () => migrateSystemClosureRestore(options)],
      ['075', () => migrateTicketTerminalAt(options)],
      ['076', () => migrateFkIndexes(options)],
      ['077', () => migrateRetentionTimeContract(options)],
      ['078', () => migrateRealtimeStreamTail(options)],
      ['079', () => migrateClaimIndexes(options)],
    ],
    v4: [
      ['080', () => migrateWorkbenchReadIndexes(options)],
    ],
  };
}
