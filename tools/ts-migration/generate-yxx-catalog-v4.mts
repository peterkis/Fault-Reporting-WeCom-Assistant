// Offline characterization only. The fixture creates, owns and drops the database.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Pool} from 'pg';

const base = '9033ae067ecf8606f061ca7d650b33a9be9b4d38';
const root = process.cwd();
const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', ...args], {cwd: root});
const tree = git('rev-parse', base + '^{tree}').toString().trim();
assert.equal(tree, '7cab8645d72c3efff603a3827a93912b8a8ed0ee');
const runtime = path.join(root, '.build/runtime');
const load = (file: string) => import(pathToFileURL(path.join(runtime, file + '.mjs')).href);
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const canonical = (bytes: Buffer) => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes).replaceAll('\r\n', '\n');
const files = git('ls-tree', '-r', '--name-only', base, '--', 'database/migrations').toString().trim().split('\n');
assert.equal(files.length, 63);
assert.equal(files.at(-1), 'database/migrations/080_workbench_read_indexes.sql');
const migrations = files.map(file => {
  const sha256_utf8_lf = hash(canonical(git('show', base + ':' + file)));
  assert.equal(hash(canonical(readFileSync(path.join(runtime, file)))), sha256_utf8_lf, file);
  return {path: file, sha256_utf8_lf};
});

const maintenance = process.env.PILOT_DATABASE_URL;
assert.equal(process.env.TS_MIGRATION_TEST_DB_ISOLATED, '1');
assert.ok(maintenance && new URL(maintenance).pathname === '/postgres' && !new URL(maintenance).search);
const {withP2015IsolatedDatabase} = await load('tests/helpers/p2-015-postgres-harness');
const {currentReplaySteps} = await load('tests/helpers/yxx-current-replay');
const {migrateCurrentBaselineWithYxx} = await load('app/server/scripts/migrate-current-baseline');
const {migrateWorkbenchAuth} = await load('app/server/scripts/p2-016-workbench-auth-migrate');
const {migrateThirdPartyStaffDirectory} = await load('app/server/scripts/p2-007-migrate');
const {yxxCatalogInventory} = await load('app/server/scripts/yxx-self-service-migrate');
const {p2012CatalogInventory} = await load('app/server/scripts/p2-012-migrate');
const {workbenchReadIndexesSchemaReady} = await load('app/server/scripts/workbench-read-indexes-migrate');

const catalogs = await withP2015IsolatedDatabase({
  databaseUrl: maintenance, purpose: 'yxxcatalog', namePrefix: 'p2_015_', max: 1,
  run: async ({databaseUrl, databaseName, pool}: {databaseUrl: string; databaseName: string; pool: Pool}) => {
    assert.match(databaseName, /^p2_015_yxxcatalog_[a-f0-9_]+$/u);
    const {rows: [server]} = await pool.query("SELECT current_database() AS name, current_setting('server_version_num')::int AS version");
    assert.equal(server.name, databaseName);
    assert.ok(server.version >= 180000 && server.version < 190000);
    const options = {databaseUrl, mode: 'apply'};
    const baseline = await migrateCurrentBaselineWithYxx(options);
    assert.equal(baseline.status, 'APPLIED');
    assert.equal(baseline.yxx.status, 'APPLIED');
    assert.deepEqual(baseline.legacy_applied, files.slice(0, 14).map(file => path.basename(file).slice(0, 3)));
    assert.equal((await migrateWorkbenchAuth(options)).status, 'APPLIED');
    assert.equal((await migrateThirdPartyStaffDirectory(options)).status, 'APPLIED');
    const steps = currentReplaySteps(databaseUrl);
    for (const [id, apply] of [...steps.v2, ...steps.v3, ...steps.v4]) assert.equal((await apply()).status, 'APPLIED', id);
    assert.equal(await workbenchReadIndexesSchemaReady(pool), true);
    const markers = await pool.query('SELECT migration_id, checksum_sha256, applied_at=platform.local_from_epoch_ms(applied_epoch_ms) AS time_pair FROM platform.schema_migration ORDER BY migration_id');
    assert.deepEqual(markers.rows, files.slice(14).map(file => ({
      migration_id: path.basename(file, '.sql'), checksum_sha256: hash(readFileSync(path.join(runtime, file))), time_pair: true,
    })));
    console.log(JSON.stringify({owned_database: databaseName, postgres_version_num: server.version, sql: files.length, markers: markers.rowCount}));
    return {yxx: await yxxCatalogInventory(pool), p2012: await p2012CatalogInventory(pool)};
  },
});
const json = JSON.stringify({schema_version: 1, contract: 'ADR-0066', base_head: base, base_tree: tree,
  migration_files: migrations, catalogs, live_authorized: false, sql_changes_authorized: false}, null, 2) + '\n';
const destination = 'contracts/yxx_current_migration_catalog.v4.json';
writeFileSync(path.join(root, destination), json);
console.log(destination, 'sha256=' + hash(json), 'owned_database_removed=true');
