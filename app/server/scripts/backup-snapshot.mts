import {createHash} from 'node:crypto';
import type { PoolConfig } from 'pg';
import { createPostgresPool, type PostgresPoolClient } from '../src/platform/postgres-pool.mjs';

const required = [
  'channel.message_inbox', 'intake.service_intake', 'intake.service_intake_event',
  'pilot_ticket.ticket', 'pilot_ticket.ticket_event', 'pilot_ticket.pilot_principal',
  'notification.outbox', 'notification.delivery', 'notification.delivery_attempt',
  'notification.card_action_task', 'operations.audit_event', 'operations.backup_checkpoint',
  'operations.restore_drill',
];

function verificationFailed(): never {
  const code = 'P1_011_RESTORE_VERIFICATION_FAILED';
  throw Object.assign(new Error(code), { code });
}

async function readSnapshot<T>(config: PoolConfig, read: (tx: PostgresPoolClient) => Promise<T>): Promise<T> {
  const pool = createPostgresPool(config);
  try {
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // Only this dedicated read transaction needs to survive a large dump or table scan.
      await tx.query(`SET LOCAL search_path = pg_catalog; SET LOCAL quote_all_identifiers = off;
        SET LOCAL row_security = off; SET LOCAL TimeZone = 'UTC'; SET LOCAL lock_timeout = '30s';
        SET LOCAL statement_timeout = '15min'; SET LOCAL idle_in_transaction_session_timeout = '30min'`);
      return await read(tx);
    } finally {
      // Closing this disposable connection rolls back the read-only transaction,
      // even when the server has already closed it after an error.
      tx.release(true);
    }
  } finally { await pool.end(); }
}

// A bounded, order-independent check for accidental data loss. The archive itself
// is authenticated by AES-GCM. No business rows leave PostgreSQL or enter the audit.
async function inventory(tx: PostgresPoolClient) {
  const tables = await tx.query<{ name: string }>(`
    SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    ORDER BY 1`);
  const result = new Map<string, string>();
  for (const {name} of tables.rows) {
    // Identifiers are quoted by format('%I.%I') above. ONLY counts each physical row once.
    const {rows: [row]} = await tx.query<{ fingerprint: string }>(`
      SELECT concat(count(*), ':', sum(hashtextextended(to_jsonb(t.*)::text, 0))) AS fingerprint
      FROM ONLY ${name} AS t`);
    if (!row) verificationFailed();
    result.set(name, row.fingerprint);
  }
  if (required.some(name => !result.has(name))) verificationFailed();
  return result;
}

/** pg_dump and the reference counts must see exactly the same rows, even when
 * an audit checkpoint or another writer commits during the drill. */
export async function captureBackupSnapshot(source: PoolConfig, dump: (snapshot: string) => Promise<void>) {
  const expected = await readSnapshot(source, async tx => {
    const {rows: [row]} = await tx.query<{ snapshot: string }>('SELECT pg_export_snapshot() AS snapshot');
    if (!row?.snapshot) verificationFailed();
    await dump(row.snapshot);
    return inventory(tx);
  });
  return async function verifyRestoredDatabase(target: PoolConfig): Promise<number> {
    const actual = await readSnapshot(target, inventory);
    if (actual.size !== expected.size) verificationFailed();
    for (const [name, fingerprint] of expected) {
      if (actual.get(name) !== fingerprint) verificationFailed();
    }
    return actual.size;
  };
}

/** No row text leaves PostgreSQL. Include the sequence positions separately
 * since logical snapshots do not freeze advancing sequences. Quiesce writers. */
export async function backupInventoryDigest(tx:PostgresPoolClient){
  const checks=await inventory(tx);
  const sequences=await tx.query<{name:string}>(`SELECT format('%I.%I',n.nspname,c.relname) AS name
   FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind='S' AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema' ORDER BY 1`);
  for(const {name} of sequences.rows){
    const state=(await tx.query<{last_value:string;is_called:boolean}>('SELECT last_value::text,is_called FROM '+name)).rows[0];
    if(!state)verificationFailed();
    checks.set(name,JSON.stringify(state));
  }
  return {objects:checks.size,sha256:createHash('sha256').update(JSON.stringify([...checks])).digest('hex')};
}
