import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {checkMigrationReceipts,compareMigrationReceipts} from '../app/server/scripts/check-migration-receipts.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Pool} from 'pg';
import {testRoots} from './helpers/migration-roots.mjs';
import {withSS009Database} from './helpers/yxx-ss-009-resources.mjs';
import {readCurrentYxxScope} from '../app/server/src/yxx-current-readiness-scope.mjs';
import {currentRuntimeFingerprint} from '../app/server/src/yxx-current-evidence.mjs';
import {g2EvidenceTime} from '../app/server/src/p2-g2-evidence-time.mjs';
import {assertCurrentMigrationCatalog} from '../app/server/src/yxx-current-migration-catalog.mjs';
import {migrateCurrentBaselineWithYxx} from '../app/server/scripts/migrate-current-baseline.mjs';
import {migrateWorkbenchAuth} from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import {migrateThirdPartyStaffDirectory,validateThirdPartyStaffDirectoryCatalog} from '../app/server/scripts/p2-007-migrate.mjs';
import {yxxCatalogInventory,validateYxxCatalog} from '../app/server/scripts/yxx-self-service-migrate.mjs';
import {migrateYxxH5} from '../app/server/scripts/yxx-h5-migrate.mjs';
import {migrateWorkbenchReadIndexes} from '../app/server/scripts/workbench-read-indexes-migrate.mjs';
import {currentReplaySteps} from './helpers/yxx-current-replay.mjs';

test('new migration receipts use the same Git bytes under both autocrlf settings',t=>{
  const {sourceRoot,runtimeRoot}=testRoots(),files=readCurrentYxxScope(sourceRoot).migration_files.slice(14);
  const dir=mkdtempSync(path.join(tmpdir(),'release-lf-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:dir,windowsHide:true,stdio:'pipe'});
  git('init','--quiet');
  cpSync(path.join(sourceRoot,'.gitattributes'),path.join(dir,'.gitattributes'));
  for(const file of files){
    const bytes=readFileSync(path.join(runtimeRoot,file));
    assert.ok(!bytes.includes(13),'non-LF release SQL: '+file);
    cpSync(path.join(runtimeRoot,file),path.join(dir,file));
  }
  git('-c','core.autocrlf=false','add','--','.gitattributes',...files);
  for(const autocrlf of ['true','false']){
    git('-c','core.autocrlf='+autocrlf,'checkout-index','--prefix='+autocrlf+'/','--',...files);
    for(const file of files)assert.ok(readFileSync(path.join(dir,autocrlf,file)).equals(readFileSync(path.join(runtimeRoot,file))),file);
  }
});

test('current authorized 49 migrations coexist and replay after the preserved 22-file predecessor positive',async t=>{
  const {sourceRoot,runtimeRoot}=testRoots(),scope=readCurrentYxxScope(sourceRoot);
  const replayRoot = mkdtempSync(path.join(tmpdir(), 'yxx-catalog-replay-'));
  t.after(() => rmSync(replayRoot, {recursive: true, force: true}));
  const catalogModule = 'app/server/src/yxx-current-migration-catalog.mjs';
  for (const relative of [catalogModule, 'app/server/src/yxx-current-readiness-scope.mjs',
    'contracts/yxx_current_migration_catalog.v2.json', 'contracts/yxx_current_migration_catalog.v3.json',
    'contracts/yxx_current_migration_catalog.v4.json', 'database/migrations']) {
    cpSync(path.join(runtimeRoot, relative), path.join(replayRoot, relative), {recursive: true, dereference: true});
  }
  const copy:typeof import('../app/server/src/yxx-current-migration-catalog.mjs')=await import(pathToFileURL(path.join(replayRoot,catalogModule)).href);
  const assertCopiedCatalog:typeof assertCurrentMigrationCatalog=copy.assertCurrentMigrationCatalog;
  await t.test('a stale CRLF checkout cannot supply the new LF release even when the text matches',()=>{
    const sql=path.join(replayRoot,'database/migrations/076_fk_indexes.sql'),original=readFileSync(sql);
    try{
      writeFileSync(sql,original.toString('utf8').replaceAll('\n','\r\n'));
      assert.throws(()=>copy.releaseMigrationReceipts(),/NON_CANONICAL_MIGRATION_BYTES/u);
    }finally{writeFileSync(sql,original);}
    assert.equal(copy.releaseMigrationReceipts('CURRENT_V3_62').size,48);
    assert.equal(copy.releaseMigrationReceipts().size,49);
    assert.throws(()=>Reflect.apply(copy.releaseMigrationReceipts,undefined,[['CURRENT_V4_63']]),/INVALID_RELEASE_CATALOG_PROFILE/u);
  });
  const cleanupReceipts:Record<string,unknown>[]=[];
  const testContext={diagnostic(message:string){
    t.diagnostic(message);
    if(message.startsWith('SS009_RECEIPT '))cleanupReceipts.push(JSON.parse(message.slice('SS009_RECEIPT '.length)) as Record<string,unknown>);
  }};
  const digest=(bytes:Buffer|string):string=>createHash('sha256').update(bytes).digest('hex');
  const files=scope.migration_files.map(file=>({path:file,sha256_utf8_lf:digest(readFileSync(path.join(runtimeRoot,file),'utf8').replaceAll('\r\n','\n'))}));
  assert.equal(files.length,63);
  const v3Scope=JSON.parse(readFileSync(path.join(sourceRoot,'plans/yxx-current-readiness-scope.v3.json'),'utf8')) as {files:typeof files};
  const v3Files=v3Scope.files.filter(file=>file.path.startsWith('database/migrations/')).map(({path,sha256_utf8_lf})=>({path,sha256_utf8_lf}));
  assert.equal(v3Files.length,62);
  assert.deepEqual(files.slice(0,62),v3Files);
  const readIndexId='080_workbench_read_indexes';
  assert.equal(files.at(-1)?.path,'database/migrations/'+readIndexId+'.sql');
  await withSS009Database({testContext,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'yxxcurrent',namePrefix:'p2_015_',max:1,candidateRoot:runtimeRoot,candidateRepresentation:'STAGED_RUNTIME',
    run:async({pool,databaseUrl,databaseName}:{pool:Pool;databaseUrl:string;databaseName:string})=>{
      const [server]=(await pool.query<{name:string;version:number}>(
        "SELECT current_database() AS name, current_setting('server_version_num')::int AS version")).rows;
      assert.ok(server);
      assert.match(server.name,/^p2_015_yxxcurrent_[a-f0-9_]+$/u);
      assert.equal(server.name,databaseName);
      const version=server.version;
      assert.ok(version>=180000&&version<190000);
      const options={databaseUrl,mode:'apply' as const};
      await assert.rejects(migrateCurrentBaselineWithYxx({...options,catalogProfile:'UNAPPROVED'}),{code:'ARCH_005_CATALOG_PROFILE_INVALID'});
      const baseline=await migrateCurrentBaselineWithYxx(options);assert.ok(baseline.yxx);
      assert.equal(baseline.status,'APPLIED');assert.equal(baseline.yxx.status,'APPLIED');
      const legacy=scope.migration_files.slice(0,14).map(file=>path.posix.basename(file).slice(0,3));
      assert.deepEqual(baseline.legacy_applied,legacy);
      const auth=await migrateWorkbenchAuth(options),directory=await migrateThirdPartyStaffDirectory(options);assert.ok(auth&&directory);
      assert.equal(auth.status,'APPLIED');assert.equal(directory.status,'APPLIED');
      const initial={baseline:baseline.status,yxx:baseline.yxx.status,workbench_auth:auth.status,directory:directory.status};
      const readMarkers=async()=> (await pool.query<{migration_id:string;checksum_sha256:string;time_pair:boolean}>(
        'SELECT migration_id,checksum_sha256,applied_at=platform.local_from_epoch_ms(applied_epoch_ms) AS time_pair FROM platform.schema_migration ORDER BY migration_id')).rows;
      const predecessor=JSON.parse(readFileSync(path.join(sourceRoot,'plans/yxx-current-readiness-scope.json'),'utf8')) as {files:{path:string;sha256_utf8_lf:string}[]};
      const predecessorSql=predecessor.files.filter(file=>file.path.startsWith('database/migrations/')).map(({path,sha256_utf8_lf})=>({path,sha256_utf8_lf}));
      assert.equal(predecessorSql.length,22);assert.deepEqual(files.slice(0,22),predecessorSql);
      const predecessorMarkers=await readMarkers();assert.deepEqual(predecessorMarkers.map(row=>row.migration_id),predecessorSql.slice(14).map(file=>path.posix.basename(file.path,'.sql')));
      const partial=await checkMigrationReceipts(databaseUrl,databaseName,'applied');
      assert.ok(partial.ok);assert.equal(partial.pending.length,41);
      assert.equal(partial.pending.at(-1),readIndexId);
      assert.equal((await checkMigrationReceipts(databaseUrl,databaseName,'complete-v4')).ok,false);
      assert.equal((await checkMigrationReceipts(databaseUrl,databaseName,'complete-v3')).ok,false);
      await assert.rejects(checkMigrationReceipts(databaseUrl,databaseName+'_other','applied'),/RECEIPT_DATABASE_MISMATCH/u);
      assert.deepEqual(await readMarkers(),predecessorMarkers);
      validateYxxCatalog(await yxxCatalogInventory(pool));await validateThirdPartyStaffDirectoryCatalog(pool);
      assert.equal((await migrateCurrentBaselineWithYxx(options)).status,'NOOP_ALREADY_APPLIED');
      assert.equal((await migrateWorkbenchAuth(options))?.status,'NOOP_ALREADY_APPLIED');assert.equal((await migrateThirdPartyStaffDirectory(options))?.status,'NOOP_ALREADY_APPLIED');
      assert.deepEqual(await readMarkers(),predecessorMarkers);
      const v2Options={...options,catalogProfile:'CURRENT_V2_49' as const};
      const v3Options={...options,catalogProfile:'CURRENT_V3_62' as const};
      const v4Options={...options,catalogProfile:'CURRENT_V4_63' as const};
      const h5={...options,expectedDatabase:new URL(databaseUrl).pathname.slice(1),includePreviews:true};
      await assert.rejects(migrateCurrentBaselineWithYxx(v2Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
      await assert.rejects(migrateCurrentBaselineWithYxx(v3Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'},'a v3 replay profile cannot apply a partial combination');
      await assert.rejects(migrateCurrentBaselineWithYxx(v4Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'},'a v4 replay profile cannot apply a partial combination');
      assert.deepEqual(await readMarkers(),predecessorMarkers);
      t.diagnostic('CURRENT_PREDECESSOR_CATALOG '+JSON.stringify({contract:'ADR-0027',status:'PASS',migration_files:predecessorSql,replay:'ALL_NOOP_MARKERS_UNCHANGED',historical_execution:false}));
      const steps=currentReplaySteps(databaseUrl);
      const applyForward=async(forward: typeof steps.v2, expected:'APPLIED'|'NOOP_ALREADY_APPLIED')=>{
        for(const [migration,apply] of forward){t.diagnostic('CURRENT_SCOPE_STEP '+JSON.stringify({migration,expected}));assert.equal((await apply()).status,expected,migration);}
      };
      const assertFileDrift = async (file: string, catalog: unknown, profile: 'CURRENT_V2_49'|'CURRENT_V3_62',
        change: (original: Buffer) => Buffer) => {
        const target = path.join(replayRoot, file);
        const original = readFileSync(target);
        await assertCopiedCatalog(pool, 'yxx', catalog, profile);
        try {
          writeFileSync(target, change(original));
          await assert.rejects(assertCopiedCatalog(pool, 'yxx', catalog, profile), {code: 'CURRENT_MIGRATION_CATALOG_INVALID'}, file);
        } finally {
          writeFileSync(target, original);
          assert.ok(readFileSync(target).equals(original), file);
        }
        await assertCopiedCatalog(pool, 'yxx', catalog, profile);
      };
      const checkCatalogDrift = async (profile: 'CURRENT_V2_49'|'CURRENT_V3_62'|'CURRENT_V4_63', markers: Awaited<ReturnType<typeof readMarkers>>) => {
        const catalog = await yxxCatalogInventory(pool);
        assert.throws(() => validateYxxCatalog(catalog), {code:'YXX_SELF_SERVICE_CATALOG_DRIFT'}, 'default 034');
        await assertCurrentMigrationCatalog(pool, 'yxx', catalog, profile);
        await validateThirdPartyStaffDirectoryCatalog(pool);
        await assert.rejects(migrateCurrentBaselineWithYxx(options), {code:'P2_012_SCHEMA_DRIFT'}, 'default 032');
        const mutations = [
          'ALTER TABLE intake.web_request_binding ADD COLUMN unapproved_current_scope boolean',
          "DELETE FROM platform.schema_migration WHERE migration_id='066_yixiaoxiu_h5_media_previews'",
          "UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id='066_yixiaoxiu_h5_media_previews'",
        ];
        if (profile !== 'CURRENT_V2_49') mutations.push(
          "DELETE FROM platform.schema_migration WHERE migration_id='079_skip_locked_claims'",
          "UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id='079_skip_locked_claims'",
        );
        if (profile === 'CURRENT_V4_63') mutations.push(
          "DELETE FROM platform.schema_migration WHERE migration_id='080_workbench_read_indexes'",
          "UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id='080_workbench_read_indexes'",
          'DROP INDEX intake.manual_review_resolved_board_idx',
          'DROP INDEX pilot_ticket.ticket_event_last_transition_idx',
        );
        for (const mutation of mutations) {
          const tx = await pool.connect();
          try {
            await tx.query('BEGIN');
            const changed = await tx.query(mutation);
            if (mutation.startsWith('DELETE') || mutation.startsWith('UPDATE')) assert.equal(changed.rowCount, 1);
            await assert.rejects(assertCurrentMigrationCatalog(tx, 'yxx', await yxxCatalogInventory(tx), profile),
              {code:'CURRENT_MIGRATION_CATALOG_INVALID'}, mutation);
          } finally { await tx.query('ROLLBACK'); tx.release(); }
        }
        assert.deepEqual(await readMarkers(), markers);
        if (profile !== 'CURRENT_V4_63') {
          await assertFileDrift('database/migrations/066_yixiaoxiu_h5_media_previews.sql', catalog, profile,
            original => Buffer.concat([original, Buffer.from('\n-- synthetic unapproved runtime SQL\n')]));
        } else {
          // The copy contains only the manifest reader. Exercise its bytes
          // separately from the full v4 physical check on the real database.
          for (const file of ['database/migrations/066_yixiaoxiu_h5_media_previews.sql',
            'database/migrations/080_workbench_read_indexes.sql','contracts/yxx_current_migration_catalog.v4.json']) {
            const target=path.join(replayRoot,file), original=readFileSync(target);
            try {
              writeFileSync(target,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),original]));
              assert.throws(()=>copy.releaseMigrationReceipts(profile),file);
            } finally { writeFileSync(target,original); }
            assert.equal(copy.releaseMigrationReceipts(profile).size,49);
          }
          const extra=path.join(replayRoot,'database/migrations/999_synthetic_unapproved.sql');
          try {
            writeFileSync(extra,'SELECT 1;',{flag:'wx'});
            assert.throws(()=>copy.releaseMigrationReceipts(profile));
          } finally { rmSync(extra,{force:true}); }
          assert.equal(copy.releaseMigrationReceipts(profile).size,49);
        }
        t.diagnostic('CURRENT_CATALOG_DRIFT_MATRIX '+JSON.stringify({profile,markers:markers.length,transaction_probes:mutations.length,sql_bytes_restored:true}));
      };
      await applyForward(steps.v2,'APPLIED');
      const v2Markers=await readMarkers();
      assert.equal(v2Markers.length,35);
      const v2Scope=JSON.parse(readFileSync(path.join(sourceRoot,'plans/yxx-current-readiness-scope.v2.json'),'utf8')) as typeof predecessor;
      assert.deepEqual(files.slice(0,49),v2Scope.files.filter(file=>file.path.startsWith('database/migrations/')).map(({path,sha256_utf8_lf})=>({path,sha256_utf8_lf})));
      assert.deepEqual(v2Markers.map(row=>row.migration_id),files.slice(14,49).map(file=>path.posix.basename(file.path,'.sql')));
      for (const marker of v2Markers) {
        assert.equal(marker.checksum_sha256,digest(readFileSync(path.join(runtimeRoot,'database/migrations/'+marker.migration_id+'.sql'))));
        assert.equal(marker.time_pair,true,marker.migration_id);
      }
      await checkCatalogDrift('CURRENT_V2_49',v2Markers);
      const v2Replay=await migrateCurrentBaselineWithYxx(v2Options);
      assert.equal(v2Replay.status,'NOOP_ALREADY_APPLIED');assert.equal(v2Replay.yxx?.status,'NOOP_ALREADY_APPLIED');
      assert.deepEqual(v2Replay.legacy_applied,[]);
      assert.equal((await migrateWorkbenchAuth(options))?.status,'NOOP_ALREADY_APPLIED');
      assert.equal((await migrateThirdPartyStaffDirectory(options))?.status,'NOOP_ALREADY_APPLIED');
      await applyForward(steps.v2,'NOOP_ALREADY_APPLIED');
      await assert.rejects(migrateCurrentBaselineWithYxx(v3Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
      await assert.rejects(migrateYxxH5({...h5,catalogProfile:'CURRENT_V3_62'}),{message:'H5_MIGRATION_FAILED'});
      await assert.rejects(migrateCurrentBaselineWithYxx(v4Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
      await assert.rejects(migrateYxxH5({...h5,catalogProfile:'CURRENT_V4_63'}),{message:'H5_MIGRATION_FAILED'});
      assert.deepEqual(await readMarkers(),v2Markers);
      t.diagnostic('CURRENT_PREDECESSOR_CATALOG '+JSON.stringify({contract:'ADR-0045',status:'PASS',sql_count:49,marker_count:35,replay:'ALL_NOOP_MARKERS_UNCHANGED',historical_execution:false}));
      const businessRows=async()=>(await pool.query<{tickets:number;intakes:number}>('SELECT (SELECT count(*)::int FROM pilot_ticket.ticket) AS tickets,(SELECT count(*)::int FROM intake.service_intake) AS intakes')).rows;
      assert.deepEqual(await businessRows(),[{tickets:0,intakes:0}]);
      const readTimes=async()=> (await pool.query<{migration_id:string;applied_at:string;applied_epoch_ms:string}>(
        "SELECT migration_id,to_char(applied_at,'YYYY-MM-DD HH24:MI:SS') AS applied_at,applied_epoch_ms::text FROM platform.schema_migration ORDER BY migration_id")).rows;
      await t.test('all 62 ADR-0064 migrations replay on the complete successor with identical receipts',async v3=>{
        await applyForward(steps.v3,'APPLIED');
        const markerTimes=await readTimes();
        const markers=await readMarkers();
        assert.deepEqual(markers.map(row=>row.migration_id),v3Files.slice(14).map(file=>path.posix.basename(file.path,'.sql')));
        for(const marker of markers){assert.equal(marker.checksum_sha256,digest(readFileSync(path.join(runtimeRoot,'database/migrations/'+marker.migration_id+'.sql'))));assert.equal(marker.time_pair,true,marker.migration_id);}
        const exact=await checkMigrationReceipts(databaseUrl,databaseName,'complete-v3');
        assert.deepEqual(exact,{ok:true,mode:'complete-v3',registered:48,unexpected:0,crlf:[],different:[],pending:[],write_performed:false,readiness:false});
        const preflight=await checkMigrationReceipts(databaseUrl,databaseName,'applied');
        assert.ok(preflight.ok);assert.deepEqual(preflight.pending,[readIndexId]);
        assert.equal((await checkMigrationReceipts(databaseUrl,databaseName,'complete-v4')).ok,false);
        await assert.rejects(migrateCurrentBaselineWithYxx(v4Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
        await assert.rejects(migrateYxxH5({...h5,catalogProfile:'CURRENT_V4_63'}),{message:'H5_MIGRATION_FAILED'});
        const id='076_fk_indexes';
        const simulate=(hash:string)=>compareMigrationReceipts(markers.map(row=>row.migration_id===id?{...row,checksum_sha256:hash}:row),'applied');
        const crlf=simulate(digest(readFileSync(path.join(runtimeRoot,'database/migrations/'+id+'.sql'),'utf8').replaceAll('\n','\r\n')));
        assert.equal(crlf.ok,false);assert.deepEqual(crlf.crlf,[id]);assert.deepEqual(crlf.different,[]);
        const drift=simulate('a'.repeat(64));assert.equal(drift.ok,false);assert.deepEqual(drift.different,[id]);
        assert.equal(compareMigrationReceipts([],'applied').ok,false);
        assert.equal(compareMigrationReceipts([...markers,{migration_id:'UNKNOWN',checksum_sha256:'b'.repeat(64)}],'applied').ok,false);
        assert.deepEqual(await readMarkers(),markers);
        await checkCatalogDrift('CURRENT_V3_62',markers);
        for (const file of ['database/migrations/001_p1_003_channel_message_inbox.sql', 'contracts/yxx_current_migration_catalog.v3.json']) {
          await v3.test(`v3 rejects a leading UTF-8 BOM in ${file} and accepts the restored bytes`, async () => {
            const catalog = await yxxCatalogInventory(pool);
            await assertFileDrift(file, catalog, 'CURRENT_V3_62', original => {
              const bom = Buffer.from([0xef, 0xbb, 0xbf]);
              assert.ok(!original.subarray(0, bom.length).equals(bom));
              return Buffer.concat([bom, original]);
            });
          });
        }
        await v3.test('catalog rejects an omitted, non-string or unknown profile on a valid v3 database',async()=>{
          const catalog=await yxxCatalogInventory(pool);
          await assertCurrentMigrationCatalog(pool,'yxx',catalog,'CURRENT_V3_62');
          // Exercise JavaScript callers at the runtime boundary, including coercible property keys.
          for (const args of [[], [undefined], [null], [62], [['CURRENT_V3_62']], [{toString:()=>'CURRENT_V3_62'}], ['UNKNOWN']]) {
            await assert.rejects(Reflect.apply(assertCurrentMigrationCatalog,undefined,[pool,'yxx',catalog,...args]),
              {code:'CURRENT_MIGRATION_CATALOG_INVALID'});
          }
        });
        await assert.rejects(migrateCurrentBaselineWithYxx(v2Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
        await assert.rejects(migrateYxxH5(h5),
          {message:'H5_MIGRATION_STRUCTURE_DRIFT'},'the original 066 image-only catalog still rejects the 070 successor');
        const indexName='intake.web_media_pending_thumbnail';
        const originalIndex=(await pool.query<{definition:string}>('SELECT pg_get_indexdef($1::regclass) AS definition',[indexName])).rows[0];
        assert.ok(originalIndex);
        await pool.query('DROP INDEX intake.web_media_pending_thumbnail');
        try {
          // Retain VIDEO in an incorrect predicate: a keyword-only 070 check would pass.
          await pool.query("CREATE INDEX web_media_pending_thumbnail ON intake.web_media_upload(created_epoch_ms,media_ref) WHERE kind='VIDEO'");
          await assert.rejects(migrateYxxH5({...h5,catalogProfile:'CURRENT_V3_62'}),{message:'H5_MIGRATION_STRUCTURE_DRIFT'});
        } finally {
          await pool.query('DROP INDEX IF EXISTS intake.web_media_pending_thumbnail');
          await pool.query(originalIndex.definition);
        }
        const repeated=await migrateCurrentBaselineWithYxx(v3Options);assert.ok(repeated.yxx);
        assert.equal(repeated.status,'NOOP_ALREADY_APPLIED');assert.equal(repeated.yxx.status,'NOOP_ALREADY_APPLIED');
        assert.deepEqual(repeated.legacy_applied,[]);
        const repeatedAuth=await migrateWorkbenchAuth(options),repeatedDirectory=await migrateThirdPartyStaffDirectory(options);assert.ok(repeatedAuth&&repeatedDirectory);
        assert.equal(repeatedAuth.status,'NOOP_ALREADY_APPLIED');assert.equal(repeatedDirectory.status,'NOOP_ALREADY_APPLIED');
        const replay=currentReplaySteps(databaseUrl,'CURRENT_V3_62');
        await applyForward([...replay.v2,...replay.v3],'NOOP_ALREADY_APPLIED');
        assert.deepEqual(await readTimes(),markerTimes);
        assert.deepEqual(await readMarkers(),markers);
        const empty=await businessRows();
        assert.deepEqual(empty,[{tickets:0,intakes:0}]);
        t.diagnostic('CURRENT_PREDECESSOR_CATALOG '+JSON.stringify({contract:'ADR-0064',status:'PASS',sql_count:62,marker_count:48,replay:'ALL_NOOP_MARKERS_UNCHANGED',historical_execution:false}));
      });
      await t.test('all 63 ADR-0066 migrations replay without changing 49 receipts or creating business rows',async v4=>{
        const prior=await readMarkers(), priorTimes=await readTimes();
        assert.equal(prior.length,48);
        await applyForward(steps.v4,'APPLIED');
        assert.equal((await checkMigrationReceipts(databaseUrl,databaseName,'complete-v4')).ok,true);
        assert.equal((await migrateWorkbenchReadIndexes({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
        assert.deepEqual(await readMarkers(),prior);
        assert.deepEqual(await readTimes(),priorTimes);
        assert.equal((await migrateCurrentBaselineWithYxx(v3Options)).yxx?.status,'NOOP_ALREADY_APPLIED');
        await assert.rejects(migrateCurrentBaselineWithYxx(v4Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
        await applyForward(steps.v4,'APPLIED');
        const markerTimes=await readTimes(), markers=await readMarkers();
        assert.deepEqual(markers.slice(0,-1),prior);
        assert.deepEqual(markerTimes.slice(0,-1),priorTimes);
        assert.deepEqual(markers.map(row=>row.migration_id),scope.migration_files.slice(14).map(file=>path.posix.basename(file,'.sql')));
        for(const marker of markers) {
          assert.equal(marker.checksum_sha256,digest(readFileSync(path.join(runtimeRoot,'database/migrations/'+marker.migration_id+'.sql'))));
          assert.equal(marker.time_pair,true,marker.migration_id);
        }
        assert.deepEqual(await checkMigrationReceipts(databaseUrl,databaseName,'complete-v4'),
          {ok:true,mode:'complete-v4',registered:49,unexpected:0,crlf:[],different:[],pending:[],write_performed:false,readiness:false});
        assert.equal((await checkMigrationReceipts(databaseUrl,databaseName,'complete-v3')).ok,false);
        await assert.rejects(migrateCurrentBaselineWithYxx(v3Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
        await assert.rejects(migrateYxxH5({...h5,catalogProfile:'CURRENT_V3_62'}),{message:'H5_MIGRATION_FAILED'});
        await checkCatalogDrift('CURRENT_V4_63',markers);
        await v4.test('the read-only receipt scan catches a sorted fiftieth row',async()=>{
          await pool.query(`INSERT INTO platform.schema_migration (migration_id,checksum_sha256,applied_at,applied_epoch_ms)
            SELECT '999_unapproved',checksum_sha256,applied_at,applied_epoch_ms FROM platform.schema_migration WHERE migration_id=$1`,[readIndexId]);
          try {
            const extra=await checkMigrationReceipts(databaseUrl,databaseName,'complete-v4');
            assert.equal(extra.ok,false);
            assert.equal(extra.unexpected,1);
            assert.equal(extra.registered,50);
          } finally { await pool.query("DELETE FROM platform.schema_migration WHERE migration_id='999_unapproved'"); }
        });
        await v4.test('replay checks the transition index outside the Intake inventory',async()=>{
          const index='pilot_ticket.ticket_event_last_transition_idx';
          const {rows:[original]}=await pool.query<{definition:string}>('SELECT pg_get_indexdef($1::regclass) AS definition',[index]);
          assert.ok(original);
          await pool.query('DROP INDEX pilot_ticket.ticket_event_last_transition_idx');
          try {
            await assert.rejects(migrateCurrentBaselineWithYxx(v4Options),{code:'CURRENT_MIGRATION_CATALOG_INVALID'});
            await assert.rejects(migrateYxxH5({...h5,catalogProfile:'CURRENT_V4_63'}),{message:'H5_MIGRATION_FAILED'});
          } finally { await pool.query(original.definition); }
        });
        const repeated=await migrateCurrentBaselineWithYxx(v4Options);
        assert.equal(repeated.status,'NOOP_ALREADY_APPLIED');assert.equal(repeated.yxx?.status,'NOOP_ALREADY_APPLIED');
        assert.deepEqual(repeated.legacy_applied,[]);
        assert.equal((await migrateWorkbenchAuth(options))?.status,'NOOP_ALREADY_APPLIED');
        assert.equal((await migrateThirdPartyStaffDirectory(options))?.status,'NOOP_ALREADY_APPLIED');
        const replay=currentReplaySteps(databaseUrl,'CURRENT_V4_63');
        await applyForward([...replay.v2,...replay.v3,...replay.v4],'NOOP_ALREADY_APPLIED');
        assert.deepEqual(await readTimes(),markerTimes);
        assert.deepEqual(await readMarkers(),markers);
        const empty=await businessRows();
        assert.deepEqual(empty,[{tickets:0,intakes:0}]);
        t.diagnostic('CURRENT_SCOPE_CATALOG '+JSON.stringify({...g2EvidenceTime(),status:'PASS',
          candidate_fingerprint:currentRuntimeFingerprint(runtimeRoot),scope_sha256:scope.scope_sha256,
          database_scope:'OWNED_ISOLATED_DATABASE',postgres_version_num:version,migration_files:files,legacy_applied:legacy,markers,marker_times:markerTimes,
          initial,
          replay:'ALL_NOOP_MARKERS_UNCHANGED',catalog_verified:true,business_rows:empty[0],live_authorized:false}));
      });
    }});
  assert.equal(cleanupReceipts.length,1);
  assert.equal(cleanupReceipts[0]?.candidate_fingerprint,currentRuntimeFingerprint(runtimeRoot),
    'cleanup receipt must bind the actual executed runtime, independently of the canonical source root');
});
