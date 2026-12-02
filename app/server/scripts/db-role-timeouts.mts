import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transactionP2016 } from '../src/p2-016-domain-contracts.mjs';
import { createPostgresPool, type PostgresTransaction } from '../src/platform/postgres-pool.mjs';

const targets = {
  statement_timeout: '5s',
  lock_timeout: '3s',
  idle_in_transaction_session_timeout: '30s',
} as const;

function identifier(name: string): string {
  if (!name || !name.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(name) || Buffer.byteLength(name) > 63) {
    throw Error('DB_ROLE_TIMEOUT_IDENTIFIER_INVALID');
  }
  return '"' + name.replaceAll('"', '""') + '"';
}

export function parseRoleTimeoutArgs(args: readonly string[]) {
  let role: string | undefined;
  let mode: 'check' | 'apply' | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--role' && role === undefined) {
      role = args[++index];
      if (!role || role.startsWith('--')) throw Error('DB_ROLE_TIMEOUT_ARGUMENTS_INVALID');
      identifier(role);
    } else if ((arg === '--check' || arg === '--apply') && mode === undefined) {
      mode = arg === '--apply' ? 'apply' : 'check';
    } else {
      throw Error('DB_ROLE_TIMEOUT_ARGUMENTS_INVALID');
    }
  }
  if (!role) throw Error('DB_ROLE_TIMEOUT_ROLE_REQUIRED');
  return { role, mode: mode ?? 'check' } as const;
}

// Ask the GUC itself to parse the stored spelling, including implicit units and
// rounding. The explicit keys are the only ones passed to set_config. In check
// mode the local values expire at the end of this single autocommit statement.
async function readSettings(tx: PostgresTransaction, role: string, expected: string | undefined) {
  const { rows } = await tx.query<{
    database: string; name: string; target: string; current: string | null; matches: boolean;
  }>(`SELECT d.datname AS database, t.name, t.target, split_part(kv.entry, '=', 2) AS current,
            CASE WHEN kv.entry IS NULL THEN false
                 ELSE pg_catalog.set_config(t.name, split_part(kv.entry, '=', 2), true) = t.target
            END AS matches
       FROM pg_catalog.pg_roles r
       JOIN pg_catalog.pg_database d ON d.datname = current_database()
       CROSS JOIN unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(name, target, ord)
       LEFT JOIN pg_catalog.pg_db_role_setting s ON s.setrole = r.oid AND s.setdatabase = d.oid
       LEFT JOIN LATERAL unnest(s.setconfig) AS kv(entry) ON split_part(kv.entry, '=', 1) = t.name
      WHERE r.rolname::text = $1
      ORDER BY t.ord`, [role, Object.keys(targets), Object.values(targets)]);
  const database = rows[0]?.database;
  if (!database) throw Error('DB_ROLE_NOT_FOUND');
  if (expected !== undefined && expected !== database) throw Error('WORKBENCH_EXPECTED_DATABASE_MISMATCH');
  const settings = rows.map(({ name, current, target, matches }) => ({ name, current, target, matches }));
  return { role, database, settings, ok: settings.every(setting => setting.matches) };
}

async function runRoleTimeouts(args: readonly string[], env: NodeJS.ProcessEnv) {
  const { role, mode } = parseRoleTimeoutArgs(args);
  if (!env.PILOT_DATABASE_URL) throw Error('PILOT_DATABASE_URL_REQUIRED');
  const expected = env.WORKBENCH_EXPECTED_DATABASE;
  if (mode === 'apply' && !expected) throw Error('WORKBENCH_EXPECTED_DATABASE_REQUIRED');
  const pool = createPostgresPool({ connectionString: env.PILOT_DATABASE_URL, max: 1, application_name: 'db_role_timeouts' });
  try {
    if (mode === 'check') return { mode, ...await readSettings(pool, role, expected) };
    return await transactionP2016(pool, async tx => {
      const database = (await tx.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name;
      if (!database || database !== expected) throw Error('WORKBENCH_EXPECTED_DATABASE_MISMATCH');
      const alter = `ALTER ROLE ${identifier(role)} IN DATABASE ${identifier(database)} SET`;
      for (const [name, value] of Object.entries(targets)) {
        await tx.query(`${alter} ${name} = '${value}'`);
      }
      const result = await readSettings(tx, role, database);
      if (!result.ok) throw Error('DB_ROLE_TIMEOUT_VERIFICATION_FAILED');
      return { mode, ...result };
    });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runRoleTimeouts(process.argv.slice(2), process.env);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    const code = error instanceof Error && /^(DB_ROLE_|PILOT_DATABASE_URL_|WORKBENCH_EXPECTED_DATABASE_)[A-Z_]+$/u.test(error.message)
      ? error.message : 'DB_ROLE_TIMEOUT_FAILED';
    console.error(code);
    process.exitCode = 1;
  }
}
