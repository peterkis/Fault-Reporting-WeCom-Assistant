import type { PostgresTransaction } from './postgres-pool.mjs';

// Keep the inherited idle-in-transaction guard. Individual jobs may set tighter
// limits after BEGIN. A caller sharing its pool must use the local form.
export const maintenanceLocalSql = "SET LOCAL statement_timeout = 0; SET LOCAL lock_timeout = '30s'";

export async function initializeMaintenanceSession(client: PostgresTransaction): Promise<void> {
  await client.query("SET statement_timeout = 0; SET lock_timeout = '30s'");
}
