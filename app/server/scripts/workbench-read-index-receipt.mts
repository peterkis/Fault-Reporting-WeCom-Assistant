import type {PostgresTransaction} from '../src/platform/postgres-pool.mjs';

export const WORKBENCH_READ_INDEXES_MIGRATION_ID = '080_workbench_read_indexes';

// PG18 definitions rendered under the pinned catalog path, including expressions,
// predicate, key direction and the exact order of non-key columns.
function target(table:string, name:string, shape:string) {
  return {name, table, qualified:table.split('.')[0]+'.'+name,
    definition:'CREATE INDEX '+name+' ON '+table+' USING btree '+shape};
}
export const workbenchReadIndexes = [
  target('intake.service_intake', 'service_intake_open_board_idx',
    "(date_trunc('second'::text, updated_at) DESC, id DESC) INCLUDE (status, retention_until) WHERE ((pilot_ticket_id IS NULL) AND (status = ANY (ARRAY['RECEIVED'::text, 'WAITING_DESCRIPTION'::text, 'WAITING_TRIAGE'::text, 'FAILED'::text])))"),
  target('intake.manual_review_item', 'manual_review_pending_board_idx',
    "(date_trunc('second'::text, updated_at) DESC, id DESC) INCLUDE (service_intake_id, journey_id, linked_ticket_id, created_at) WHERE (status = 'PENDING'::text)"),
  target('intake.deterministic_decision', 'decision_intake_journey_ordinal_idx',
    '(service_intake_id, journey_id, decision_ordinal DESC)'),
  target('pilot_ticket.ticket_event', 'ticket_event_last_transition_idx',
    '(ticket_id, aggregate_version DESC, event_ordinal DESC) INCLUDE (created_at, new_status) WHERE (old_status IS DISTINCT FROM new_status)'),
  target('intake.manual_review_item', 'manual_review_resolved_board_idx',
    "(resolved_at, service_intake_id) INCLUDE (resolution_decision_id, journey_id, id, resolved_by_principal_id) WHERE (status = 'RESOLVED'::text)"),
] as const;

export async function lockWorkbenchReadIndexes(tx: PostgresTransaction) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[WORKBENCH_READ_INDEXES_MIGRATION_ID]);
}

export async function hasWorkbenchReadIndexObjects(tx: PostgresTransaction) {
  const rows=await tx.query(
    'SELECT 1 FROM pg_catalog.unnest($1::text[]) target WHERE pg_catalog.to_regclass(target) IS NOT NULL LIMIT 1',
    [workbenchReadIndexes.map(index=>index.qualified)]);
  return rows.rows.length>0;
}

// All callers use READ COMMITTED. The probe must be a new statement *after*
// the advisory lock wait, and precede any destructive predecessor DDL.
export async function requireWorkbenchReadIndexesRemoved(tx: PostgresTransaction) {
  await lockWorkbenchReadIndexes(tx);
  const markers = await tx.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=$1',[WORKBENCH_READ_INDEXES_MIGRATION_ID]);
  if (markers.rows.length || await hasWorkbenchReadIndexObjects(tx)) throw Error('WORKBENCH_READ_INDEX_ROLLBACK_REQUIRED');
}
