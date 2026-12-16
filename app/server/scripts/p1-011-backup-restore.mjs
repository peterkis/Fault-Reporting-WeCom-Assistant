import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPostgresPool } from '../src/platform/postgres-pool.mjs';
import { decryptBackupStream, encryptBackupStream } from '../src/p1-011-encrypted-backup.mjs';
import {
  applyPilotOperationsMigration,
  createPilotAlertRegistry,
  createPilotOperationsService,
} from '../src/p1-011-pilot-operations-baseline.mjs';
import { captureBackupSnapshot } from './backup-snapshot.mjs';

function failure(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function nonEmpty(value, code, maximum = 4_096) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw failure(code);
  }
  return value;
}

function parsePositiveInteger(value, code, maximum) {
  if (!/^\d+$/u.test(String(value ?? ''))) {
    throw failure(code);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw failure(code);
  }
  return parsed;
}

function safeDatabaseName(value, code) {
  const database = nonEmpty(value, code, 63);
  if (!/^[A-Za-z0-9_-]+$/u.test(database)) {
    throw failure(code);
  }
  return database;
}

function executable(binary, directory) {
  if (directory === null) {
    return binary;
  }
  if (typeof directory !== 'string' || !isAbsolute(directory)) {
    throw failure('P1_011_PG_BIN_INVALID');
  }
  return join(directory, process.platform === 'win32' ? `${binary}.exe` : binary);
}

function commandEnvironment(baseEnvironment, password) {
  const {
    PILOT_DATABASE_URL: _databaseUrl,
    PILOT_BACKUP_ENCRYPTION_KEY: _encryptionKey,
    ...withoutDatabaseCredentials
  } = baseEnvironment;
  return { ...withoutDatabaseCredentials, PGPASSWORD: password };
}

/**
 * Returns password-free PostgreSQL utility arguments. The password remains in
 * closures used only for child-process environment construction and Pool setup.
 */
export function buildPgConnectionArgs(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(nonEmpty(databaseUrl, 'P1_011_DATABASE_URL_INVALID'));
  } catch {
    throw failure('P1_011_DATABASE_URL_INVALID');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
    || parsed.hostname.length === 0
    || /\s/u.test(parsed.hostname)) {
    throw failure('P1_011_DATABASE_URL_INVALID');
  }
  const username = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const database = safeDatabaseName(decodeURIComponent(parsed.pathname.replace(/^\//u, '')), 'P1_011_DATABASE_URL_INVALID');
  const port = parsed.port.length === 0
    ? '5432'
    : String(parsePositiveInteger(parsed.port, 'P1_011_DATABASE_URL_INVALID', 65_535));
  if (username.length === 0 || password.length === 0 || username.length > 256) {
    throw failure('P1_011_DATABASE_URL_INVALID');
  }
  const host = parsed.hostname.startsWith('[') ? parsed.hostname.slice(1, -1) : parsed.hostname;
  const commonArgs = Object.freeze([
    '--host', host,
    '--port', port,
    '--username', username,
  ]);
  const argsForDatabase = (targetDatabase) => Object.freeze([
    ...commonArgs,
    '--dbname', safeDatabaseName(targetDatabase, 'P1_011_DATABASE_NAME_INVALID'),
  ]);
  return Object.freeze({
    args: argsForDatabase(database),
    common_args: commonArgs,
    database,
    argsForDatabase,
    environmentFor: (baseEnvironment = process.env) => commandEnvironment(baseEnvironment, password),
    poolConfigFor: (targetDatabase) => Object.freeze({
      host,
      port: Number(port),
      user: username,
      password,
      database: safeDatabaseName(targetDatabase, 'P1_011_DATABASE_NAME_INVALID'),
      max: 1,
      connectionTimeoutMillis: 5_000,
    }),
  });
}

export function parseBackupRestoreArgs(argv) {
  if (argv.length === 0 || (argv.length === 1 && argv[0] === '--check')) {
    return Object.freeze({ mode: 'check' });
  }
  if (argv.length === 1 && argv[0] === '--drill') {
    return Object.freeze({ mode: 'drill' });
  }
  throw failure('P1_011_BACKUP_ARGS');
}

export function validateBackupRestoreConfig(env = process.env) {
  const keyText = nonEmpty(env.PILOT_BACKUP_ENCRYPTION_KEY, 'P1_011_BACKUP_ENCRYPTION_KEY_MISSING', 512);
  const encryptionKey = Buffer.from(keyText, 'base64');
  if (encryptionKey.length !== 32 || encryptionKey.toString('base64') !== keyText) {
    throw failure('P1_011_BACKUP_ENCRYPTION_KEY_INVALID');
  }
  const encryptionKeyId = nonEmpty(env.PILOT_BACKUP_ENCRYPTION_KEY_ID, 'P1_011_BACKUP_ENCRYPTION_KEY_ID_MISSING', 128);
  if (!/^[A-Za-z0-9_.:-]+$/u.test(encryptionKeyId)) {
    throw failure('P1_011_BACKUP_ENCRYPTION_KEY_ID_INVALID');
  }
  const retentionDays = parsePositiveInteger(env.PILOT_BACKUP_RETENTION_DAYS, 'P1_011_BACKUP_RETENTION_DAYS_INVALID', 3_650);
  const pgBinDirectory = env.PILOT_PG_BIN ? String(env.PILOT_PG_BIN) : null;
  const workDirectory = env.PILOT_BACKUP_WORK_DIRECTORY ? String(env.PILOT_BACKUP_WORK_DIRECTORY) : null;
  if (workDirectory !== null && !isAbsolute(workDirectory)) {
    throw failure('P1_011_BACKUP_WORK_DIRECTORY_INVALID');
  }
  return Object.freeze({
    connection: buildPgConnectionArgs(env.PILOT_DATABASE_URL),
    encryptionKey,
    encryptionKeyId,
    retentionDays,
    pgBinDirectory,
    workDirectory,
    drillApproved: String(env.PILOT_BACKUP_RESTORE_DRILL_APPROVED ?? '').toLowerCase() === 'true',
  });
}

function waitForExit(child, code) {
  return new Promise((resolvePromise, reject) => {
    child.once('error', () => reject(failure(code)));
    child.once('close', (exitCode) => {
      if (exitCode === 0) {
        resolvePromise();
      } else {
        reject(failure(code));
      }
    });
  });
}

function runQuiet(command, args, environment, code, { stdin = 'ignore', stdout = 'ignore' } = {}) {
  const child = spawn(command, args, {
    env: environment,
    stdio: [stdin, stdout, 'ignore'],
    windowsHide: true,
  });
  return Object.freeze({ child, completed: waitForExit(child, code) });
}

async function hashArtifact(artifactPath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(artifactPath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function restoreDatabaseName() {
  return `p1_011_restore_${randomUUID().replaceAll('-', '')}`;
}

function assertRestoreDatabaseName(value) {
  if (!/^p1_011_restore_[a-f0-9]{32}$/u.test(value)) {
    throw failure('P1_011_RESTORE_DATABASE_INVALID');
  }
}

// A stream can fail before any bytes are piped (for example GCM authentication).
// Always close the pipe and reap the utility before dropping the temporary database.
async function transfer({ child, completed }, stream, code) {
  const pump = Promise.resolve().then(() => stream(child));
  try {
    await Promise.all([completed, pump]);
  } catch (error) {
    child.stdin?.destroy();
    child.stdout?.destroy();
    if (child.exitCode === null && child.pid) child.kill();
    await Promise.allSettled([completed, pump]);
    throw failure(stableErrorCode(error, code));
  }
}

function stableErrorCode(error, fallback = 'P1_011_BACKUP_RESTORE_FAILED') {
  const code = error?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,127}$/u.test(code)
    ? code
    : fallback;
}

function attachDrillFailure(error, context) {
  const target = error instanceof Error ? error : failure('P1_011_BACKUP_RESTORE_FAILED');
  const failureCode = stableErrorCode(target);
  target.code = failureCode;
  target.p1_011_drill = Object.freeze({
    ...context,
    failure_code: failureCode,
  });
  return target;
}

export async function runBackupRestoreDrill({
  env = process.env,
  now = () => new Date(),
  alerts = null,
  onCheckpoint = null,
} = {}) {
  const config = validateBackupRestoreConfig(env);
  if (!config.drillApproved) {
    throw failure('P1_011_BACKUP_RESTORE_DRILL_APPROVAL_REQUIRED');
  }
  if (typeof now !== 'function') {
    throw new TypeError('now must be a function.');
  }
  if (alerts !== null && (!alerts || typeof alerts.raise !== 'function')) {
    throw failure('P1_011_BACKUP_ALERTS_INVALID');
  }
  if (onCheckpoint !== null && typeof onCheckpoint !== 'function') {
    throw failure('P1_011_BACKUP_CHECKPOINT_CALLBACK_INVALID');
  }
  const environment = config.connection.environmentFor(env);
  const root = config.workDirectory === null ? tmpdir() : resolve(config.workDirectory);
  const restoreDatabase = restoreDatabaseName();
  const backupId = `backup-${randomUUID()}`;
  const restoreId = `restore-${randomUUID()}`;
  const occurredAt = new Date(now());
  if (Number.isNaN(occurredAt.getTime())) {
    throw failure('P1_011_BACKUP_TIME_INVALID');
  }
  const retentionUntil = new Date(occurredAt.getTime() + config.retentionDays * 86_400_000);
  let temporaryDirectory = null;
  let restoreCreated = false;
  let primaryFailure = null;
  const cleanupErrors = [];
  let checkpoint = null;
  let checkpointPersisted = false;
  let outcome = null;
  try {
    temporaryDirectory = await mkdtemp(join(root, 'p1-011-backup-'));
    const artifactPath = join(temporaryDirectory, 'pilot-core.backup');
    const pgDump = executable('pg_dump', config.pgBinDirectory);
    const dumpFailure = 'P1_011_BACKUP_COMMAND_FAILED';
    if (config.pgBinDirectory) await access(pgDump).catch(() => { throw failure(dumpFailure); });
    const verifyRestore = await captureBackupSnapshot(
      config.connection.poolConfigFor(config.connection.database),
      (snapshot) => transfer(runQuiet(pgDump, [
        '--format=custom', '--no-owner', '--no-privileges', '--snapshot', snapshot,
        ...config.connection.args,
      ], environment, dumpFailure, { stdout: 'pipe' }), (child) => encryptBackupStream({
        input: child.stdout,
        artifactPath,
        encryptionKey: config.encryptionKey,
        iv: randomBytes(12),
      }), dumpFailure),
    );
    const checksumSha256 = await hashArtifact(artifactPath);
    const resolvedSizeBytes = (await stat(artifactPath)).size;
    checkpoint = Object.freeze({
      backup_id: backupId,
      checksum_sha256: checksumSha256,
      size_bytes: resolvedSizeBytes,
      encryption_key_id: config.encryptionKeyId,
      retention_until: retentionUntil.toISOString(),
      occurred_at: occurredAt.toISOString(),
    });
    if (onCheckpoint !== null) {
      await onCheckpoint(checkpoint);
      checkpointPersisted = true;
    }

    assertRestoreDatabaseName(restoreDatabase);
    await runQuiet(
      executable('createdb', config.pgBinDirectory),
      ['--maintenance-db=postgres', '--template=template0', ...config.connection.common_args, restoreDatabase],
      environment,
      'P1_011_RESTORE_DATABASE_CREATE_FAILED',
    ).completed;
    restoreCreated = true;
    const restoreFailure = 'P1_011_RESTORE_COMMAND_FAILED';
    await transfer(runQuiet(
      executable('pg_restore', config.pgBinDirectory),
      ['--format=custom', '--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error',
        ...config.connection.argsForDatabase(restoreDatabase)],
      environment, restoreFailure, { stdin: 'pipe' },
    ), (child) => decryptBackupStream({
      artifactPath,
      encryptionKey: config.encryptionKey,
      output: child.stdin,
    }), restoreFailure);
    const verifiedObjectCount = await verifyRestore(config.connection.poolConfigFor(restoreDatabase));
    outcome = Object.freeze({
      ...checkpoint,
      restore_id: restoreId,
      verified_object_count: verifiedObjectCount,
      status: 'SUCCEEDED',
    });
  } catch (error) {
    primaryFailure = error;
  }
  try {
    if (restoreCreated) {
      assertRestoreDatabaseName(restoreDatabase);
      await runQuiet(
        executable('dropdb', config.pgBinDirectory),
        ['--if-exists', ...config.connection.common_args, restoreDatabase],
        environment,
        'P1_011_RESTORE_CLEANUP_FAILED',
      ).completed;
    }
  } catch {
    cleanupErrors.push('P1_011_RESTORE_CLEANUP_FAILED');
    primaryFailure ??= failure('P1_011_RESTORE_CLEANUP_FAILED');
  }
  try {
    if (temporaryDirectory !== null) {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  } catch {
    cleanupErrors.push('P1_011_ARTIFACT_CLEANUP_FAILED');
    primaryFailure ??= failure('P1_011_ARTIFACT_CLEANUP_FAILED');
  }
  if (primaryFailure !== null) {
    alerts?.raise('PILOT_RESTORE_DRILL_FAILED', 'restore');
    throw attachDrillFailure(primaryFailure, {
      backup_checkpoint: checkpoint,
      cleanup_error_codes: Object.freeze(cleanupErrors),
      checkpoint_persisted: checkpointPersisted,
      restore_id: restoreId,
      occurred_at: occurredAt.toISOString(),
    });
  }
  if (typeof alerts?.resolve === 'function') {
    alerts.resolve('PILOT_RESTORE_DRILL_FAILED', 'restore');
  }
  return outcome;
}

async function persistCheckpoint(operations, checkpoint) {
  return operations.recordBackupCheckpoint({
    backupId: checkpoint.backup_id,
    checksumSha256: checkpoint.checksum_sha256,
    sizeBytes: checkpoint.size_bytes,
    encryptionKeyId: checkpoint.encryption_key_id,
    retentionUntil: new Date(checkpoint.retention_until),
    occurredAt: new Date(checkpoint.occurred_at),
  });
}

export async function persistDrillResult(operations, context) {
  // occurred_at belongs to the backup. Let the operations clock timestamp
  // the restore result after verification and cleanup, including failures.
  if (context.status === 'SUCCEEDED') {
    return operations.recordRestoreDrill({
      backupId: context.backup_id,
      restoreId: context.restore_id,
      verifiedObjectCount: context.verified_object_count,
    });
  }
  if (context.backup_checkpoint !== null && context.checkpoint_persisted !== true) {
    try {
      await persistCheckpoint(operations, context.backup_checkpoint);
    } catch {
      // A standalone immutable failed-drill event is still recorded below.
    }
  }
  const backupId = context.backup_checkpoint?.backup_id ?? null;
  const failedDrill = { restoreId: context.restore_id, failureCode: context.failure_code };
  try {
    return await operations.recordRestoreDrillFailure({ ...failedDrill, backupId });
  } catch (error) {
    if (backupId === null) {
      throw error;
    }
    return operations.recordRestoreDrillFailure(failedDrill);
  }
}

async function main() {
  let options;
  let config;
  try {
    options = parseBackupRestoreArgs(process.argv.slice(2));
    config = validateBackupRestoreConfig(process.env);
    if (options.mode === 'drill' && !config.drillApproved) {
      throw failure('P1_011_BACKUP_RESTORE_DRILL_APPROVAL_REQUIRED');
    }
  } catch (error) {
    console.log(JSON.stringify({ test_id: 'P1-011', event: 'p1_011_backup_restore_failed', error_code: error.code ?? 'P1_011_BACKUP_CONFIG_INVALID' }));
    process.exitCode = 1;
    return;
  }
  if (options.mode === 'check') {
    console.log(JSON.stringify({
      test_id: 'P1-011',
      event: 'p1_011_backup_restore_ready',
      encryption: 'AES_256_GCM',
      drill_requires_explicit_approval: true,
      scope: 'DATABASE_ONLY',
      restore_verified: false,
      retention_days_configured: config.retentionDays,
    }));
    return;
  }
  const alerts = createPilotAlertRegistry();
  let pool = null;
  let operations = null;
  let completedDrill = null;
  try {
    pool = createPostgresPool(config.connection.poolConfigFor(config.connection.database));
    await applyPilotOperationsMigration({ pool });
    operations = createPilotOperationsService({ pool, alerts });
    completedDrill = await runBackupRestoreDrill({
      env: process.env,
      alerts,
      onCheckpoint: (checkpoint) => persistCheckpoint(operations, checkpoint),
    });
    await operations.assessBackupFreshness({
      maximumAgeMs: config.retentionDays * 86_400_000,
    });
    await persistDrillResult(operations, completedDrill);
    console.log(JSON.stringify({
      test_id: 'P1-011',
      event: 'p1_011_backup_restore_drill_succeeded',
      scope: 'DATABASE_ONLY',
      backup_id: completedDrill.backup_id,
      checksum_sha256: completedDrill.checksum_sha256,
      size_bytes: completedDrill.size_bytes,
      restore_id: completedDrill.restore_id,
      verified_object_count: completedDrill.verified_object_count,
      status: completedDrill.status,
    }));
  } catch (error) {
    const context = error?.p1_011_drill ?? (completedDrill === null
      ? null
      : {
        backup_checkpoint: {
          backup_id: completedDrill.backup_id,
          checksum_sha256: completedDrill.checksum_sha256,
          size_bytes: completedDrill.size_bytes,
          encryption_key_id: completedDrill.encryption_key_id,
          retention_until: completedDrill.retention_until,
          occurred_at: completedDrill.occurred_at,
        },
        checkpoint_persisted: true,
        restore_id: completedDrill.restore_id,
        failure_code: stableErrorCode(error),
      });
    let failureRecorded = false;
    if (operations !== null && context !== null) {
      try {
        await persistDrillResult(operations, context);
        failureRecorded = true;
      } catch {
        // The CLI still emits a fixed alert code when the audit store itself is unavailable.
      }
    }
    if (context !== null) {
      alerts.raise('PILOT_RESTORE_DRILL_FAILED', 'restore');
    }
    console.log(JSON.stringify({
      test_id: 'P1-011',
      event: 'p1_011_backup_restore_failed',
      error_code: stableErrorCode(error),
      ...(context === null ? {} : { alert_codes: alerts.snapshot().map((alert) => alert.code) }),
      ...(context?.cleanup_error_codes?.length ? { cleanup_error_codes: context.cleanup_error_codes } : {}),
      ...(failureRecorded ? { operations_failure_recorded: true } : {}),
    }));
    process.exitCode = 1;
  } finally {
    if (pool !== null) {
      await pool.end();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
