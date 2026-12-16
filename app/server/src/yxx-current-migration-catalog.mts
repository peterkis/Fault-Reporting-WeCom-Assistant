import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {CURRENT_YXX_BASE,CURRENT_YXX_TREE,CURRENT_YXX_CONTRACT,V2_YXX_BASE,V2_YXX_TREE,V3_YXX_BASE,V3_YXX_TREE} from './yxx-current-readiness-scope.mjs';

const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const digest=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');

const profiles = {
  CURRENT_V2_49: {contract: 'ADR-0045', base: V2_YXX_BASE, tree: V2_YXX_TREE, count: 49,
    file: 'yxx_current_migration_catalog.v2.json', sha256: '432cb1544b4050383a59c23b4ecb95a625ad48239a73bc4221e34454b312a165'},
  CURRENT_V3_62: {contract: 'ADR-0064', base: V3_YXX_BASE, tree: V3_YXX_TREE, count: 62,
    file: 'yxx_current_migration_catalog.v3.json', sha256: '06b57065652c5cc289b4dbc219e7d326416098f19b3070c47338a8ac8c1608ba'},
  CURRENT_V4_63: {contract: CURRENT_YXX_CONTRACT, base: CURRENT_YXX_BASE, tree: CURRENT_YXX_TREE, count: 63,
    file: 'yxx_current_migration_catalog.v4.json', sha256: '347ffb759ae90732628f22ec395a8d1f8040ec731f7e485c2c07951e4aea1056'},
} as const;

function readCatalog(profile:keyof typeof profiles) {
  const expectedProfile = profiles[profile];
  // Starting with v3, a leading BOM is part of the hashed input. Preserve v2 decoding.
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: profile !== 'CURRENT_V2_49'});
  const utf8Lf = (input: Uint8Array): string => decoder.decode(input).replaceAll('\r\n', '\n');
  const bytes=readFileSync(new URL('../../../contracts/'+expectedProfile.file,import.meta.url));assert.ok(bytes.length<=16*1024*1024);
  const text = utf8Lf(bytes);
  assert.equal(digest(text), expectedProfile.sha256);
  const contract:unknown=JSON.parse(text);assert.ok(record(contract));
  assert.equal(contract.schema_version,1);assert.equal(contract.contract,expectedProfile.contract);
  assert.equal(contract.base_head,expectedProfile.base);assert.equal(contract.base_tree,expectedProfile.tree);
  assert.equal(contract.live_authorized,false);assert.equal(contract.sql_changes_authorized,false);
  assert.ok(record(contract.catalogs));assert.deepEqual(Object.keys(contract.catalogs).sort(),['p2012','yxx']);
  assert.ok(Array.isArray(contract.migration_files));
  const files=contract.migration_files.map((value:unknown)=>{
    assert.ok(record(value));assert.deepEqual(Object.keys(value).sort(),['path','sha256_utf8_lf']);
    assert.ok(typeof value.path==='string'&&/^database\/migrations\/[0-9]{3}_[a-z0-9_]+\.sql$/u.test(value.path));
    assert.ok(typeof value.sha256_utf8_lf==='string'&&/^[a-f0-9]{64}$/u.test(value.sha256_utf8_lf));
    const sql=readFileSync(new URL('../../../'+value.path,import.meta.url));
    assert.equal(digest(utf8Lf(sql)),value.sha256_utf8_lf);
    return {path:value.path,checksum_sha256:digest(sql),canonical:value.sha256_utf8_lf};
  });
  assert.equal(files.length,expectedProfile.count);assert.deepEqual(files.map(file=>file.path),[...new Set(files.map(file=>file.path))].sort());
  if (profile !== 'CURRENT_V2_49') {
    const paths = readdirSync(new URL('../../../database/migrations/', import.meta.url)).sort();
    // Explicit v3 diagnostics run either from the original tree or alongside 080.
    if (profile === 'CURRENT_V3_62' && paths.at(-1) === '080_workbench_read_indexes.sql') paths.pop();
    assert.deepEqual(paths, files.map(file => path.posix.basename(file.path)));
  }
  return {catalogs:contract.catalogs,files};
}

// New releases use exact LF bytes. Historical replay retains its original raw-byte contract.
export function releaseMigrationReceipts(profile: 'CURRENT_V3_62'|'CURRENT_V4_63' = 'CURRENT_V4_63'){
  if (profile !== 'CURRENT_V3_62' && profile !== 'CURRENT_V4_63') throw Error('INVALID_RELEASE_CATALOG_PROFILE');
  const {files}=readCatalog(profile);
  const receipts=new Map<string,string>();
  for(const file of files.slice(14)){
    const id=path.posix.basename(file.path,'.sql');
    if(file.checksum_sha256!==file.canonical)throw Error('NON_CANONICAL_MIGRATION_BYTES');
    receipts.set(id,file.checksum_sha256);
  }
  return receipts;
}

/** Explicit offline replay profile; never substitutes for a historical default. */
export async function assertCurrentMigrationCatalog(tx: Pick<PostgresTransaction,'query'>, kind: 'yxx'|'p2012',
  inventory: unknown, profile: keyof typeof profiles): Promise<void> {
  try{
    assert.ok(typeof profile === 'string' && Object.hasOwn(profiles, profile));
    assert.ok(['yxx','p2012'].includes(kind));
    const {catalogs,files}=readCatalog(profile);
    assert.ok(record(catalogs[kind]));assert.ok(isDeepStrictEqual(inventory,catalogs[kind]),'current catalog differs');
    const expected=files.slice(14).map(file=>({migration_id:path.posix.basename(file.path,'.sql'),checksum_sha256:file.checksum_sha256,time_pair:true}));
    const markers=await tx.query<{migration_id:string;checksum_sha256:string;time_pair:boolean}>(
      'SELECT migration_id,checksum_sha256,applied_at=platform.local_from_epoch_ms(applied_epoch_ms) AS time_pair FROM platform.schema_migration ORDER BY migration_id');
    assert.deepEqual(markers.rows,expected,'current replay requires the complete applied combination');
    if (profile === 'CURRENT_V4_63') {
      // The Intake inventory covers four of the five indexes. Also check the
      // Ticket event index even when only one catalog is being replayed.
      const {workbenchReadIndexesSchemaReady} = await import('../scripts/workbench-read-indexes-migrate.mjs');
      assert.ok(await workbenchReadIndexesSchemaReady(tx));
    }
  }catch{
    throw Object.assign(new Error('CURRENT_MIGRATION_CATALOG_INVALID'),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
  }
}
