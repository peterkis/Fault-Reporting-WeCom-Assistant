import type {PostgresTransaction} from '../src/platform/postgres-pool.mjs';
import {requireWorkbenchReadIndexesRemoved} from './workbench-read-index-receipt.mjs';

export const CLAIM_INDEX_MIGRATION = '079_skip_locked_claims';
export const CLAIM_INDEX_PREREQUISITES = ['076_fk_indexes','077_retention_and_time_contract'] as const;

export async function rollbackClaimIndexPrerequisite(tx:PostgresTransaction, id:typeof CLAIM_INDEX_PREREQUISITES[number], restore:(tx:PostgresTransaction)=>Promise<void>) {
  async function requireNoSuccessor() {
    if ((await tx.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=$1',[CLAIM_INDEX_MIGRATION])).rowCount) {
      throw Error('CLAIM_INDEX_ROLLBACK_REQUIRED');
    }
    // A missing 079 receipt cannot authorize a rollback under a live or partial 080.
    await requireWorkbenchReadIndexesRemoved(tx);
  }
  await requireNoSuccessor();
  await restore(tx);
  await tx.query('DELETE FROM platform.schema_migration WHERE migration_id=$1',[id]);
  await requireNoSuccessor();
}
