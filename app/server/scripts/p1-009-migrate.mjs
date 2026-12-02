import { migrationConnection } from './migration-database.mjs';
import { createPostgresPool } from '../src/platform/postgres-pool.mjs';
import { stopLegacyMigrationAfterArch005 } from '../src/platform/legacy-migration-guard.mjs';
import { applyChannelMessageInboxMigration } from '../src/p1-003-channel-message-inbox.mjs';
import { applyServiceIntakeMigration } from '../src/p1-004-service-intake.mjs';
import { applyPilotTicketCoreMigration } from '../src/p1-005-pilot-ticket-core.mjs';
import { applyTicketStateActionMigration } from '../src/p1-006-ticket-state-actions.mjs';
import { applyPilotAccessMigration } from '../src/p1-009-pilot-access-workbench.mjs';

const databaseUrl = process.env.PILOT_DATABASE_URL;
if (typeof databaseUrl !== 'string' || databaseUrl.length === 0) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'PILOT_DATABASE_URL_REQUIRED', retryable: false } })}\n`);
  process.exitCode = 1;
} else {
  const pool = createPostgresPool({ ...migrationConnection(databaseUrl), max: 1, connectionTimeoutMillis: 2_000 });
  try {
    await stopLegacyMigrationAfterArch005(pool, '006_p1_009_pilot_access');
    await applyChannelMessageInboxMigration({ pool });
    await applyServiceIntakeMigration({ pool });
    await applyPilotTicketCoreMigration({ pool });
    await applyTicketStateActionMigration({ pool });
    await applyPilotAccessMigration({ pool });
    process.stdout.write(`${JSON.stringify({
      ok: true,
      task: 'P1-009',
      relations: [
        'pilot_ticket.pilot_principal',
        'pilot_ticket.pilot_principal_role',
        'pilot_ticket.pilot_team_member',
      ],
    })}\n`);
  } catch {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'P1_009_MIGRATION_FAILED', retryable: true } })}\n`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
