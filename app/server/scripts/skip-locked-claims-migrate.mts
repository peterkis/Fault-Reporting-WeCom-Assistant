import {requireWorkbenchReadIndexesRemoved} from './workbench-read-index-receipt.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createPostgresPool, type PostgresTransaction} from '../src/platform/postgres-pool.mjs';
import {readCatalogRow} from '../src/platform/postgres-catalog.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {migrationConnection} from './migration-database.mjs';
import {CLAIM_INDEX_MIGRATION, CLAIM_INDEX_PREREQUISITES} from './claim-index-receipts.mjs';

export {CLAIM_INDEX_MIGRATION};
// Legacy validation hosts still verify the exact 079 bytes. A B0001
// runtime must be able to import its readiness dependencies without them.
function claimSource(){
  const sql = readFileSync(new URL(`../../../database/migrations/${CLAIM_INDEX_MIGRATION}.sql`, import.meta.url), 'utf8');
  return {sql,checksum:createHash('sha256').update(sql).digest('hex')};
}
function index(relation:string, name:string, shape:string) {
  return {qualified:`${relation.split('.')[0]}.${name}`, definition:`CREATE INDEX ${name} ON ${relation} USING btree ${shape}`};
}
const common = [
  index('communication.delivery', 'delivery_claim_priority_epoch_idx', "(priority, next_attempt_epoch_ms, created_at, id) WHERE (status = ANY (ARRAY['PENDING'::text, 'LEASED'::text]))"),
  index('communication.delivery', 'delivery_sending_recovery_epoch_idx', "(lease_expires_epoch_ms, id) WHERE (status = 'SENDING'::text)"),
  index('intake.channel_leg', 'channel_leg_missing_binding_idx', '(id) WHERE ((conversation_session_id IS NULL) OR (conversation_thread_id IS NULL))'),
];
const playback = index('intake.web_media_upload', 'web_media_pending_playback_claim_idx', "(created_epoch_ms, media_ref) WHERE ((state = ANY (ARRAY['READY'::text, 'BOUND'::text])) AND (playback_status = 'PENDING'::text))");
const previews = index('intake.web_media_upload', 'web_media_pending_derivative_idx', "(created_epoch_ms, media_ref) WHERE ((state = ANY (ARRAY['READY'::text, 'BOUND'::text])) AND ((playback_status = 'PENDING'::text) OR ((kind = ANY (ARRAY['IMAGE'::text, 'VIDEO'::text])) AND (thumbnail_status = 'PENDING'::text))))");
const targets = JSON.stringify([...common,playback,previews]);

type Reader = Pick<PostgresTransaction, 'query'>;
interface State {
  marker:string|null;
  prerequisites:boolean;
  previews:boolean;
  thumbnail:boolean;
  objects:{qualified:string;oid:string;exact:boolean}[];
}
async function state(tx: Reader) {
  const row = await readCatalogRow<State>(tx,`
    SELECT (SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1) AS marker,
           (SELECT count(*)=cardinality($3::text[]) FROM platform.schema_migration WHERE migration_id=ANY($3)) AS prerequisites,
           EXISTS (SELECT 1 FROM platform.schema_migration WHERE migration_id='066_yixiaoxiu_h5_media_previews') AS previews,
           EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=pg_catalog.to_regclass('intake.web_media_upload')
             AND attname='thumbnail_status' AND attnum>0 AND NOT attisdropped) AS thumbnail,
           COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object('qualified',spec.qualified,'oid',cls.oid::text,
             'exact',COALESCE(idx.indisvalid AND idx.indisready AND idx.indislive AND cls.relpersistence='p'
               AND pg_catalog.pg_get_indexdef(idx.indexrelid)=spec.definition,false)) ORDER BY spec.qualified),'[]') AS objects
    FROM pg_catalog.jsonb_to_recordset($2::jsonb) AS spec(qualified text, definition text)
    JOIN pg_catalog.pg_class cls ON cls.oid=pg_catalog.to_regclass(spec.qualified)
    LEFT JOIN pg_catalog.pg_index idx ON idx.indexrelid=cls.oid`, [CLAIM_INDEX_MIGRATION, targets, CLAIM_INDEX_PREREQUISITES]);
  if (!row) throw Error('CLAIM_INDEX_STATE_MISSING');
  return row;
}

function profile(row:State) {
  if (row.previews !== row.thumbnail || row.objects.length !== common.length+1) return 'drift';
  const exact = new Set(row.objects.filter(object=>object.exact).map(object=>object.qualified));
  if (!common.every(entry=>exact.has(entry.qualified))) return 'drift';
  if (exact.has((row.previews ? previews : playback).qualified)) return 'ready';
  return row.previews && exact.has(playback.qualified) ? 'upgrade' : 'drift';
}

export async function claimIndexesSchemaReady(tx: Reader) {
  const row = await state(tx);
  return row.marker === claimSource().checksum && row.prerequisites && profile(row) === 'ready';
}

export async function migrateClaimIndexes({databaseUrl, mode = 'check'}: {databaseUrl: string; mode?: 'check'|'apply'|'rollback'}) {
  if (!databaseUrl || !['check','apply','rollback'].includes(mode)) throw Error('CLAIM_INDEX_ARGUMENT_INVALID');
  const {sql,checksum}=claimSource();
  const pool = createPostgresPool({...migrationConnection(databaseUrl), max: 1, application_name: 'claim_index_migrator'});
  try {
    const status = await transactionP2016(pool, async tx => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout=0; SET LOCAL lock_timeout='3s'");
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('SKIP_LOCKED_CLAIMS_MIGRATION'))");
      const registry = (await tx.query<{present: boolean}>("SELECT to_regclass('platform.schema_migration') IS NOT NULL AS present")).rows[0];
      if (!registry?.present) {
        if (mode === 'apply') throw Error('CLAIM_INDEX_PREREQUISITE_MISSING');
        return mode === 'rollback' ? 'NOT_APPLIED' : 'PENDING';
      }
      if (mode==='rollback') await requireWorkbenchReadIndexesRemoved(tx);
      const row = await state(tx);
      if (row.marker !== null) {
        const installed = profile(row);
        if (row.marker !== checksum || installed === 'drift') throw Error('CLAIM_INDEX_SCHEMA_DRIFT');
        if (mode !== 'rollback' && !row.prerequisites) throw Error('CLAIM_INDEX_PREREQUISITE_MISSING');
        if (mode !== 'rollback' && installed === 'ready') return 'NOOP_ALREADY_APPLIED';
        if (mode === 'check') return 'PENDING';
      } else {
        if (mode === 'rollback') return 'NOT_APPLIED';
        if (row.objects.length) throw Error('CLAIM_INDEX_TARGET_NAME_OCCUPIED');
        if (row.previews !== row.thumbnail) throw Error('CLAIM_INDEX_SCHEMA_DRIFT');
        if (mode === 'check') return 'PENDING';
        if (!row.prerequisites) throw Error('CLAIM_INDEX_PREREQUISITE_MISSING');
      }
      const commonLock = mode === 'rollback' ? 'ACCESS EXCLUSIVE' : row.marker === null ? 'SHARE' : 'SHARE UPDATE EXCLUSIVE';
      const mediaLock = row.marker === null ? 'SHARE' : 'ACCESS EXCLUSIVE';
      await tx.query(`LOCK TABLE communication.delivery, intake.channel_leg IN ${commonLock} MODE;
        LOCK TABLE intake.web_media_upload IN ${mediaLock} MODE`);
      const receipts = [CLAIM_INDEX_MIGRATION,'066_yixiaoxiu_h5_media_previews',...(mode === 'rollback' ? [] : CLAIM_INDEX_PREREQUISITES)];
      const held = await tx.query<{migration_id:string}>(`SELECT migration_id FROM platform.schema_migration
        WHERE migration_id=ANY($1::text[]) ORDER BY migration_id FOR UPDATE`,[receipts]);
      if (mode !== 'rollback' && !CLAIM_INDEX_PREREQUISITES.every(id=>held.rows.some(receipt=>receipt.migration_id===id))) throw Error('CLAIM_INDEX_PREREQUISITE_MISSING');
      const locked = await state(tx);
      if (locked.marker !== row.marker || locked.previews !== row.previews || locked.thumbnail !== row.thumbnail
          || JSON.stringify(locked.objects) !== JSON.stringify(row.objects)) throw Error('CLAIM_INDEX_SCHEMA_DRIFT');
      if (mode === 'rollback') {
        for (const object of locked.objects) await tx.query(`DROP INDEX ${object.qualified}`);
        if ((await tx.query('SELECT 1 FROM pg_catalog.pg_class WHERE oid=ANY($1::oid[])',[locked.objects.map(object=>object.oid)])).rowCount) throw Error('CLAIM_INDEX_SCHEMA_DRIFT');
        await tx.query('DELETE FROM platform.schema_migration WHERE migration_id=$1', [CLAIM_INDEX_MIGRATION]);
        return 'ROLLED_BACK';
      }
      if (locked.marker !== null) {
        await tx.query(`DROP INDEX ${playback.qualified}`);
        await tx.query(previews.definition);
      } else {
        const body = /^BEGIN;\s*([\s\S]+?)\s*COMMIT;\s*$/u.exec(sql)?.[1];
        if (!body) throw Error('CLAIM_INDEX_SOURCE_INVALID');
        await tx.query(body);
      }
      if (profile(await state(tx)) !== 'ready') throw Error('CLAIM_INDEX_SCHEMA_DRIFT');
      if (locked.marker !== null) return 'APPLIED';
      await tx.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch)
        INSERT INTO platform.schema_migration(migration_id,checksum_sha256,applied_at,applied_epoch_ms)
        SELECT $1,$2,platform.local_from_epoch_ms(epoch),epoch FROM stamp`, [CLAIM_INDEX_MIGRATION, checksum]);
      return 'APPLIED';
    });
    return {status, migration_id: CLAIM_INDEX_MIGRATION};
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option = '--check', ...extra] = process.argv.slice(2);
  const databaseUrl = process.env.PILOT_DATABASE_URL;
  if (!databaseUrl || extra.length || !['--apply','--rollback','--check'].includes(option)) throw Error('CLAIM_INDEX_ARGUMENT_INVALID');
  try {
    console.log(JSON.stringify(await migrateClaimIndexes({databaseUrl, mode: option === '--apply' ? 'apply' : option === '--rollback' ? 'rollback' : 'check'})));
  } catch (error) {
    console.error(JSON.stringify({ok: false, error_code: 'CLAIM_INDEX_MIGRATION_FAILED', detail: error instanceof Error ? error.message.slice(0, 200) : null}));
    process.exitCode = 1;
  }
}
