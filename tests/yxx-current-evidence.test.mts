import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {testRoots} from './helpers/migration-roots.mjs';
import {withScopeCheckout,freezeCurrentCandidateFixture} from './helpers/yxx-current-scope-checkout.mjs';
import {g2CandidateInventory} from '../app/server/src/p2-g2-candidate.mjs';
import {checkSS010,SS010_ACCEPTANCE} from '../app/server/src/yxx-self-service-readiness.mjs';
import {verifyCurrentYxxExecution,verifyCurrentYxxReviews,verifyCurrentYxxCleanup,verifyCurrentYxxHistoricalProof,verifyCurrentYxxSpecializedProof,deriveCurrentYxxSourceAudit,verifyCurrentYxxSourceAccounting,deriveCurrentYxxScenarios,verifyCurrentYxxScenarios,verifyCurrentYxxArtifact,verifyCurrentYxxMigrationProof} from '../app/server/src/yxx-current-evidence.mjs';
import {SS009_VALIDATORS} from '../app/server/src/yxx-self-service-verification.mjs';
import {verifyCurrentYxxCatalog,currentRuntimeFingerprint,readCurrentYxxScenarioCases} from '../app/server/src/yxx-current-evidence.mjs';
import {g2EvidenceTime} from '../app/server/src/p2-g2-evidence-time.mjs';

function syntheticExecution(root:string){
  const digest=(bytes:Buffer):string=>createHash('sha256').update(bytes).digest('hex');
  const save=(file:string,value:string|object)=>{
    const bytes=Buffer.from(typeof value==='string'?value:JSON.stringify(value));
    mkdirSync(path.dirname(path.join(root,file)),{recursive:true});writeFileSync(path.join(root,file),bytes);
    return {path:file,sha256:digest(bytes),bytes:bytes.length};
  };
  const declared='tests/synthetic.test.mjs',directory='evidence/yxx-current-fixture/current';
  const historical='tests/yxx-ss-008-validation-scope.test.mjs';
  const code='// Synthetic parser fixture, not evidence of a real acceptance run.\n';
  const input=save(declared,code),output=save('.build/runtime/'+declared,code);
  const inputs=[{path:declared,sha256:input.sha256}];
  const manifest={schema_version:1,status:'STAGED_NOT_ACTIVATED',node_major:24,compiler:'5.9.3',
    source:{head:'a'.repeat(40),tree:'b'.repeat(40),dirty:false,inputs,input_hash:digest(Buffer.from(JSON.stringify(inputs)))},
    outputs:[{source:declared,path:declared,kind:'LEGACY',sha256:output.sha256}]};
  const build=save('evidence/yxx-current-fixture/build-manifest.json',manifest);save('.build/runtime/build-manifest.json',manifest);
  save('plans/yxx-current-readiness-acceptance.v4.json',{schema_version:1,contract:'ADR-0066',live_authorized:false,current_files:[declared],historical_registered_files:[historical]});
  save('plans/typescript-migration/test-routing.json',{entries:[{path:declared,mode:'STAGED_RUNTIME'},{path:historical,mode:'SOURCE_HOST'}]});
  const tap=save(directory+'/one.tap','TAP version 13\nok 1 - synthetic consistency case\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n');
  const stderr=save(directory+'/one.stderr','');
  const trace=save(directory+'/one.cases.jsonl',JSON.stringify({...g2EvidenceTime(),time_basis:'REPORTER_OBSERVED_AT',event:'test:pass',name:'synthetic consistency case',file:declared,line:1,nesting:0,skip:false,todo:false})+'\n');
  const counts={tests:1,pass:1,fail:0,cancelled:0,skipped:0,todo:0};
  const notRun:string[]=[];
  const document={status:'SELECTED_TESTS_PASS',representation:'EXPLICIT_ROUTED_HOSTS',production_ready:false,manifest_sha256:build.sha256,
    selected_files:[declared],not_run:notRun,counts,files:[{path:declared,status:'PASS',exit_code:0,signal:null,counts,
      mode:'STAGED_RUNTIME',execution_cwd:'.build/runtime',executed_path:'.build/runtime/'+declared,
      runtime_path:declared,source_sha256:input.sha256,executed_sha256:output.sha256,
      case_line_basis:'EXECUTED_FILE',case_count:1,loaded_project_files:['.build/runtime/'+declared],
      case_trace_path:'one.cases.jsonl',case_trace_sha256:trace.sha256,case_trace_bytes:trace.bytes,
      tap_path:'one.tap',tap_sha256:tap.sha256,tap_bytes:tap.bytes,stderr_path:'one.stderr',stderr_sha256:stderr.sha256,stderr_bytes:stderr.bytes}]};
  const report={run_id:'fixture',tested_head:manifest.source.head,tested_tree:manifest.source.tree,build,current_runs:[save(directory+'/summary.json',document)]};
  const commit=()=>{report.current_runs[0]=save(directory+'/summary.json',document);};
  const sealRuntime=()=>{
    const runtime=path.join(root,'.build/runtime');const files:string[]=[];
    const walk=(relative:string):void=>{for(const entry of readdirSync(path.join(runtime,relative),{withFileTypes:true})){
      const file=relative?relative+'/'+entry.name:entry.name;if(entry.isDirectory())walk(file);else if(file!=='build-manifest.json')files.push(file);
    }};walk('');
    manifest.outputs=files.sort().map(file=>({source:file,path:file,kind:file.endsWith('.mjs')?'LEGACY':'RESOURCE',sha256:digest(readFileSync(path.join(runtime,file)))}));
    const updated=save('evidence/yxx-current-fixture/build-manifest.json',manifest);Object.assign(build,updated);save('.build/runtime/build-manifest.json',manifest);
    document.manifest_sha256=build.sha256;commit();return currentRuntimeFingerprint(runtime);
  };
  return {report,document,save,sealRuntime,tap:path.join(root,tap.path),commit};
}

test('complete artifact catalog binds all original files without a report hash cycle',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-catalog-proof-'));
  try{
    const fixture=syntheticExecution(root),prefix='evidence/yxx-current-fixture';
    const identity={tested_head:'a'.repeat(40),tested_tree:'b'.repeat(40),candidate_fingerprint:'c'.repeat(64)};
    const report={schema_version:1,run_id:'fixture',...identity};
    const reportReference=fixture.save(prefix+'/report.json',report);
    const catalog={schema_version:1,...g2EvidenceTime(),...identity,kind:'CURRENT_ORIGINAL_ARTIFACT_CATALOG',
      report:{...reportReference,encoding:'utf-8'},files:[
        'build-manifest.json','current/one.cases.jsonl','current/one.stderr','current/one.tap','current/summary.json','report.json',
      ].map(file=>{const target=prefix+'/'+file,bytes=readFileSync(path.join(root,target));
        return {path:target,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),encoding:'utf-8'};})};
    const pointer:Record<string,unknown>={schema_version:2,report:reportReference};
    const seal=()=>{
      const catalogReference=fixture.save(prefix+'/artifact-catalog.json',catalog);
      pointer.artifact_catalog=catalogReference;
      pointer.artifact_catalog_attestation=fixture.save(prefix+'/artifact-catalog-attestation.json',{
        schema_version:1,...g2EvidenceTime(),...identity,kind:'CURRENT_ARTIFACT_CATALOG_ATTESTATION',
        report:catalog.report,catalog:catalogReference,original_files:catalog.files.length,
        original_records_stored_once:true,summary_files_role:'DERIVED_AGGREGATE_OF_PER_FILE_ORIGINALS',readiness:false,live_authorized:false});
    };
    seal();verifyCurrentYxxCatalog(root,report,pointer);
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,{schema_version:1,report:reportReference}),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    const originals=catalog.files.slice();catalog.files.pop();seal();
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    for(const changed of [originals.slice(1),[...originals,originals[0]],originals.slice().reverse(),
      originals.map((item,index)=>index===0?{...item,sha256:'0'.repeat(64)}:item),
      originals.map((item,index)=>index===0?{...item,bytes:item.bytes+1}:item),
      originals.map((item,index)=>index===0?{...item,encoding:'binary'}:item)]){
      // Catalog/attestation hashes and counts are refreshed: the content must reject.
      assert.ok(changed.every(item=>item!==undefined));catalog.files=changed.filter(item=>item!==undefined);seal();
      assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    }
    catalog.files=originals;seal();verifyCurrentYxxCatalog(root,report,pointer);
    fixture.save(prefix+'/extra-original.txt','unlisted original');
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    rmSync(path.join(root,prefix,'extra-original.txt'));
    for(const changed of [{...pointer,artifact_catalog:undefined},
      {...pointer,artifact_catalog:pointer.artifact_catalog_attestation},
      {...pointer,artifact_catalog_attestation:pointer.artifact_catalog}]){
      assert.throws(()=>verifyCurrentYxxCatalog(root,report,changed),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    }
    catalog.tested_head='d'.repeat(40);seal();
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    catalog.tested_head=identity.tested_head;seal();
    const attestation=JSON.parse(readFileSync(path.join(root,prefix,'artifact-catalog-attestation.json'),'utf8')) as Record<string,unknown>;
    pointer.artifact_catalog_attestation=fixture.save(prefix+'/artifact-catalog-attestation.json',{...attestation,original_files:999});
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    seal();
    // Even a rehashed UTF-8 declaration must reject non-UTF-8 bytes.
    const textPath=prefix+'/current/one.stderr',invalidUtf8=Buffer.from([0xff,0xfe]);writeFileSync(path.join(root,textPath),invalidUtf8);
    catalog.files=originals.map(item=>item.path===textPath?{...item,bytes:invalidUtf8.length,
      sha256:createHash('sha256').update(invalidUtf8).digest('hex')}:item);seal();
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
    writeFileSync(path.join(root,textPath),Buffer.alloc(0));catalog.files=originals;seal();
    symlinkSync(root,path.join(root,prefix,'linked-originals'),process.platform==='win32'?'junction':'dir');
    assert.throws(()=>verifyCurrentYxxCatalog(root,report,pointer),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-catalog-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('combined migration proof rejects incomplete SQL scope wrong markers and failed replay with matching hashes',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-migration-proof-'));
  try{
    // Synthetic parser fixture. The actual owned-PG characterization is separate.
    const source=testRoots().sourceRoot,fixture=syntheticExecution(root),runtime=path.join(root,'.build/runtime');
    const scopeText=readFileSync(path.join(source,'plans/yxx-current-readiness-scope.v4.json'),'utf8');
    fixture.save('plans/yxx-current-readiness-scope.v4.json',scopeText);
    const scope=JSON.parse(scopeText) as {files:Array<{path:string;sha256_utf8_lf:string}>};
    const sql=scope.files.filter(item=>item.path.startsWith('database/migrations/')).map(item=>({path:item.path,sha256_utf8_lf:item.sha256_utf8_lf}));
    for(const dir of ['app/server/src','app/server/scripts','shared','web','contracts','config_examples','database/migrations'])mkdirSync(path.join(runtime,dir),{recursive:true});
    for(const name of ['package.json','package-lock.json','.env.example'])fixture.save('.build/runtime/'+name,'{}');
    for(const item of sql)fixture.save('.build/runtime/'+item.path,readFileSync(path.join(source,item.path),'utf8'));
    const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
    const runtimeFingerprint=fixture.sealRuntime();
    const report={...fixture.report,candidate_fingerprint:'c'.repeat(64),scope_sha256:digest(scopeText.replaceAll('\r\n','\n'))};
    const receipt={...g2EvidenceTime(),status:'PASS',candidate_fingerprint:runtimeFingerprint,
      scope_sha256:report.scope_sha256,database_scope:'OWNED_ISOLATED_DATABASE',postgres_version_num:180004,migration_files:sql,
      legacy_applied:sql.slice(0,14).map(item=>path.posix.basename(item.path).slice(0,3)),
      markers:sql.slice(14).map(item=>({migration_id:path.posix.basename(item.path,'.sql'),checksum_sha256:digest(readFileSync(path.join(runtime,item.path))),time_pair:true})),
      marker_times:sql.slice(14).map(item=>({migration_id:path.posix.basename(item.path,'.sql'),applied_epoch_ms:'0',applied_at:'1970-01-01 08:00:00'})),
      initial:{baseline:'APPLIED',yxx:'APPLIED',workbench_auth:'APPLIED',directory:'APPLIED'},replay:'ALL_NOOP_MARKERS_UNCHANGED',catalog_verified:true,
      business_rows:{tickets:0,intakes:0},live_authorized:false};
    const file=fixture.document.files[0];assert.ok(file);file.path='tests/yxx-current-migrations.integration.test.mts';file.mode='MIXED_EXPLICIT_ROOTS';
    const tapPath='evidence/yxx-current-fixture/current/one.tap',original=readFileSync(fixture.tap,'utf8');
    const proof={schema_version:1,...g2EvidenceTime(),tested_head:report.tested_head,tested_tree:report.tested_tree,candidate_fingerprint:report.candidate_fingerprint,
      kind:'CURRENT_MIGRATION_SCOPE',observation:{tap_path:tapPath,receipt_index:0}};
    const verify=(value:object)=>{
      const ref=fixture.save(tapPath,original+'# CURRENT_SCOPE_CATALOG '+JSON.stringify(value)+'\n');file.tap_sha256=ref.sha256;file.tap_bytes=ref.bytes;fixture.commit();
      verifyCurrentYxxMigrationProof(root,{...report,migration_scope:fixture.save('evidence/yxx-current-fixture/migration-scope.json',proof)});
    };
    verify(receipt);assert.throws(()=>checkSS010({root,requireReady:true}));
    assert.equal(sql.length,63);assert.equal(receipt.markers.length,49);
    assert.equal(receipt.markers.at(-1)?.migration_id,'080_workbench_read_indexes');
    for(const changed of [{...receipt,migration_files:sql.slice(1)},{...receipt,legacy_applied:receipt.legacy_applied.slice(1)},
      {...receipt,migration_files:sql.slice(0,-1),markers:receipt.markers.slice(0,-1),marker_times:receipt.marker_times.slice(0,-1)},
      {...receipt,markers:receipt.markers.slice(0,-1)},{...receipt,marker_times:receipt.marker_times.slice(0,-1)},
      {...receipt,markers:receipt.markers.map(item=>({...item,checksum_sha256:'0'.repeat(64)}))},
      {...receipt,marker_times:receipt.marker_times.map(item=>({...item,applied_epoch_ms:'1000'}))},
      {...receipt,markers:receipt.markers.map(item=>({...item,time_pair:false}))},{...receipt,replay:'NOT_RUN'},
      {...receipt,initial:{...receipt.initial,directory:'NOT_RUN'}},{...receipt,catalog_verified:false},{...receipt,postgres_version_num:170000},
      {...receipt,business_rows:{tickets:1,intakes:0}},{...receipt,candidate_fingerprint:report.candidate_fingerprint},{...receipt,scope_sha256:'0'.repeat(64)}])
      assert.throws(()=>verify(changed),{code:'CURRENT_MIGRATION_PROOF_INVALID'});
    verify(receipt);proof.observation.receipt_index=1;assert.throws(()=>verify(receipt),{code:'CURRENT_MIGRATION_PROOF_INVALID'});
    proof.observation.receipt_index=0;file.path='tests/unrelated.test.mts';assert.throws(()=>verify(receipt),{code:'CURRENT_MIGRATION_PROOF_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-migration-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('current evidence artifact guard rejects changed runtime bytes and a missing build',()=>{
  const {sourceRoot,runtimeRoot}=testRoots(),target=path.join(runtimeRoot,'app/server/src/p1-003-channel-message-inbox.mjs'),original=readFileSync(target);
  verifyCurrentYxxArtifact(sourceRoot);
  try{
    writeFileSync(target,Buffer.concat([original,Buffer.from('\n// synthetic artifact drift\n')]));
    assert.throws(()=>verifyCurrentYxxArtifact(sourceRoot),{code:'CURRENT_BUILD_INVALID'});
  }finally{writeFileSync(target,original);assert.ok(readFileSync(target).equals(original));}
  verifyCurrentYxxArtifact(sourceRoot);
  const root=mkdtempSync(path.join(tmpdir(),'yxx-no-artifact-'));
  try{assert.throws(()=>verifyCurrentYxxArtifact(root),{code:'CURRENT_BUILD_INVALID'});}
  finally{assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-no-artifact-'));rmSync(root,{recursive:true,force:true});}
});

type ScenarioTraceRow = {file:string; name:string; line:number};
type ScenarioObligation = {id:string; tests:ReadonlyArray<{name:string; file?:string}>};

function scenarioFixture(root:string) {
  const source=testRoots().sourceRoot,fixture=syntheticExecution(root),file=fixture.document.files[0];assert.ok(file);
  for(const dir of ['app/server/src','app/server/scripts','shared','web','contracts','config_examples','database/migrations'])mkdirSync(path.join(root,dir),{recursive:true});
  for(const name of ['package.json','package-lock.json','.env.example'])fixture.save(name,'{}');
  for(const name of ['plans/yxx-ss-009-acceptance.json','evidence/p2-g2-yxx-entry-creation-v2-scenario-matrix.json','evidence/p2-g2-yxx-entry-creation-v2-g2-scenario-matrix.json'])
    fixture.save(name,readFileSync(path.join(source,name),'utf8'));
  const report010=JSON.parse(readFileSync(path.join(source,'evidence/yxx-ss-010-report.json'),'utf8')) as {
    tested_head:string; tested_tree:string; case_trace:{path:string;sha256:string};
  };
  const git=(args:string[])=>execFileSync('git',['--no-replace-objects',...args],{cwd:source,encoding:'utf8',windowsHide:true});
  assert.equal(git(['rev-parse',report010.tested_head+'^{tree}']).trim(),report010.tested_tree);
  assert.equal(report010.case_trace.path,'evidence/yxx-ss-010-full-cases.jsonl');
  const trace=readFileSync(path.join(source,report010.case_trace.path),'utf8').replaceAll('\r\n','\n');
  assert.equal(createHash('sha256').update(trace).digest('hex'),report010.case_trace.sha256);
  const cases=trace.trim().split('\n').map(line=>JSON.parse(line) as ScenarioTraceRow);
  const capture=(rows=cases)=>{
    const ref=fixture.save('evidence/yxx-current-fixture/current/one.cases.jsonl',rows.map(item=>JSON.stringify(item)).join('\n')+'\n');
    file.case_count=rows.length;file.case_trace_sha256=ref.sha256;file.case_trace_bytes=ref.bytes;fixture.commit();
  };
  return {source,fixture,cases,capture,git,report010};
}

test('scenario mapping requires unique executed cases and preserves execution line provenance and historical limits',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-scenario-proof-'));
  try {
    const {source,fixture,cases,capture}=scenarioFixture(root);
    cpSync(path.join(source,'tests'),path.join(root,'tests'),{recursive:true});
    const runtime=testRoots().runtimeRoot;
    const manifestText=readFileSync(path.join(runtime,'build-manifest.json'),'utf8');
    fixture.report.build=fixture.save('evidence/yxx-current-fixture/build-manifest.json',manifestText);
    fixture.document.manifest_sha256=fixture.report.build.sha256;
    const manifest=JSON.parse(manifestText) as {outputs:{source:string;path:string;sha256:string;kind:string}[]};
    const outputs=new Map(manifest.outputs.map(output=>[output.path,output]));
    capture();
    const report={...fixture.report,candidate_fingerprint:'c'.repeat(64)};
    const bindings=()=>readCurrentYxxScenarioCases(root,report);
    const current=bindings();
    const refusal=(id:string)=>({code:'CURRENT_SCENARIOS_INVALID',stage:'SCENARIOS',scenario_id:id});
    const planned=JSON.parse(readFileSync(path.join(root,'plans/yxx-ss-009-acceptance.json'),'utf8')) as {scenarios:ScenarioObligation[]};
    const obligations=[...planned.scenarios.slice(0,90),...SS010_ACCEPTANCE.map(({id,tests})=>({id,tests:tests.map(name=>({name}))}))];
    const blocked=new Set(['YXX-AC-064','YXX-AC-065','YXX-AC-066','YXX-AC-067','YXX-AC-068',
      'YXX-AC-069','YXX-AC-070','YXX-AC-071','YXX-AC-072','YXX-AC-073','YXX-AC-093']);
    assert.deepEqual(obligations.map(item=>item.id),Array.from({length:94},(_,i)=>'YXX-AC-'+String(i+1).padStart(3,'0')));
    for (const {id,tests} of obligations) {
      const map=()=>current.forScenario(id,tests);
      if (blocked.has(id)) {
        assert.throws(map,refusal(id));
      } else {
        const expected=tests.map(({name})=>{
          const rows=cases.filter(row=>row.name===name);assert.equal(rows.length,1,name);
          const [row]=rows;assert.ok(row);
          const output=outputs.get(row.file);assert.ok(output,row.file);
          const sourceText=readFileSync(path.join(root,output.source),'utf8').replaceAll('\r\n','\n');
          assert.ok(sourceText.includes(name),id);
          return {file:output.source,name,sha256:createHash('sha256').update(sourceText).digest('hex'),
            executed_path:'.build/runtime/'+row.file,executed_line:row.line,line_basis:'EXECUTED_FILE'};
        });
        assert.deepEqual(map(),expected,id);
      }
    }
    // A complete proof must reject even though individual scenarios still bind.
    assert.throws(()=>deriveCurrentYxxScenarios(root,report,SS010_ACCEPTANCE),refusal('YXX-AC-064'));
    const header={...g2EvidenceTime(),...report,schema_version:1,kind:'CURRENT_SCENARIO_MAPPING',
      technical_only:true,live_authorized:false,historical_live_facts:'PRESERVED_NOT_REVALIDATED'};
    assert.throws(()=>verifyCurrentYxxScenarios(root,{...report,scenarios:fixture.save('evidence/yxx-current-fixture/scenarios.json',header)},
      SS010_ACCEPTANCE),refusal('YXX-AC-064'));

    for (const [matrix,count,unmapped] of [
      ['evidence/p2-g2-yxx-entry-creation-v2-scenario-matrix.json',48,[]],
      ['evidence/p2-g2-yxx-entry-creation-v2-g2-scenario-matrix.json',37,
        ['G2-E06','G2-E07','G2-T01','G2-T02','G2-T03','G2-T04','G2-I01','G2-I02','G2-I03','G2-I07','G2-C01']],
    ] as const) {
      const history=JSON.parse(readFileSync(path.join(root,matrix),'utf8')) as {scenarios:{scenario_id:string;test_names:string[]}[]};
      assert.equal(history.scenarios.length,count);
      const missing=new Set<string>(unmapped);
      for (const {scenario_id:id,test_names:names} of history.scenarios) {
        const map=()=>current.forScenario(id,names.map(name=>({name})));
        if (missing.delete(id)) assert.throws(map,refusal(id));
        else assert.deepEqual(map().map(binding=>binding.name),names,id);
      }
      assert.equal(missing.size,0);
    }
    const ac093=SS010_ACCEPTANCE.find(item=>item.id==='YXX-AC-093');assert.ok(ac093);
    const [browser,revocation]=ac093.tests;assert.ok(browser&&revocation);
    const available=cases.filter(row=>outputs.has(row.file));
    assert.equal(available.some(row=>row.name===browser),false);
    capture(available);
    const availableBindings=bindings();
    assert.throws(()=>availableBindings.forScenario(ac093.id,[{name:browser}]),refusal(ac093.id));
    assert.equal(availableBindings.forScenario(ac093.id,[{name:revocation}])[0]?.name,revocation);

    const limited=SS010_ACCEPTANCE.find(item=>item.id==='YXX-AC-091');assert.ok(limited);
    const [name]=limited.tests;assert.ok(name);
    const required=cases.find(row=>row.name===name);assert.ok(required);
    const checkRequired=()=>bindings().forScenario(limited.id,[{name}]);
    capture([...cases,required]);assert.throws(checkRequired,refusal(limited.id));
    capture(cases.filter(row=>row!==required));assert.throws(checkRequired,refusal(limited.id));
    capture();assert.equal(checkRequired().length,1);
    const governance=planned.scenarios[0];assert.ok(governance);
    const original=cases.find(row=>row.name===governance.tests[0]?.name);assert.ok(original);
    capture(cases.map(row=>row===original?{...row,file:'tests/yxx-ss-009-evidence.test.mjs'}:row));
    assert.throws(()=>bindings().forScenario(governance.id,governance.tests),refusal('YXX-AC-001'));
    capture();assert.equal(bindings().forScenario(governance.id,governance.tests).length,1);

    // SS010 predates the TS migration. This separately archived execution supplies a real compiled-file line.
    const typed=JSON.parse(readFileSync(path.join(source,'evidence/yxx-current-r01-fb93999-20261006/current/shard-1/005-migration-canary.test.mts.cases.jsonl'),'utf8')) as ScenarioTraceRow;
    const output=outputs.get(typed.file);assert.ok(output);
    assert.equal(output.kind,'COMPILED');assert.equal(output.source,'tests/migration-canary.test.mts');
    assert.equal(output.path,'tests/migration-canary.test.mjs');
    const emitted=readFileSync(path.join(runtime,output.path));
    assert.equal(createHash('sha256').update(emitted).digest('hex'),output.sha256);
    assert.ok(emitted.toString('utf8').includes(typed.name));
    capture([typed]);
    const sourceBytes=readFileSync(path.join(root,output.source),'utf8').replaceAll('\r\n','\n');
    assert.deepEqual(bindings().forScenario('migration-canary',[{file:output.path,name:typed.name}]),[{
      file:output.source,name:typed.name,sha256:createHash('sha256').update(sourceBytes).digest('hex'),
      executed_path:'.build/runtime/'+output.path,executed_line:typed.line,line_basis:'EXECUTED_FILE'}]);
  } finally {
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-scenario-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('historical SS010 parser binds all original scenarios and preserves the historical limits',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-scenario-proof-'));
  try{
    const {fixture,cases,capture,git,report010}=scenarioFixture(root);
    // Materialize the actual sources for every recorded case, including tests retired since SS010.
    // Only this parser fixture stages the historical JS. It never executes these modules.
    for(const file of new Set(cases.map(row=>row.file))){
      assert.ok(typeof file==='string' && /^tests\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.mjs$/u.test(file));
      const original=git(['show',report010.tested_head+':'+file]);
      fixture.save(file,original);
      fixture.save('.build/runtime/'+file,original);
    }
    fixture.sealRuntime();
    capture();
    const report={...fixture.report,candidate_fingerprint:'c'.repeat(64)};
    const proof={schema_version:1,...g2EvidenceTime(),tested_head:report.tested_head,tested_tree:report.tested_tree,candidate_fingerprint:report.candidate_fingerprint,
      kind:'CURRENT_SCENARIO_MAPPING',technical_only:true,live_authorized:false,historical_live_facts:'PRESERVED_NOT_REVALIDATED',
      ...deriveCurrentYxxScenarios(root,report,SS010_ACCEPTANCE)};
    const verify=()=>verifyCurrentYxxScenarios(root,{...report,scenarios:fixture.save('evidence/yxx-current-fixture/scenarios.json',proof)},SS010_ACCEPTANCE);
    verify();assert.equal(proof.scenarios.length,94);assert.deepEqual(proof.historical_bindings.map(item=>item.count),[48,37]);
    assert.ok(proof.scenarios.flatMap(item=>item.tests).every(item=>item.line_basis==='EXECUTED_FILE'&&item.executed_path.startsWith('.build/runtime/')));
    assert.throws(()=>checkSS010({root,requireReady:true}));
    const last=proof.scenarios.pop();assert.ok(last);assert.throws(verify,{code:'CURRENT_SCENARIOS_INVALID'});proof.scenarios.push(last);
    proof.live_authorized=true;assert.throws(verify,{code:'CURRENT_SCENARIOS_INVALID'});proof.live_authorized=false;
    const required=cases.find(item=>item.name==='SS010 AC091 artifact references reject path traversal missing and corrupted execution data');assert.ok(required);
    cases.push({...required});capture();assert.throws(verify,{code:'CURRENT_SCENARIOS_INVALID'});cases.pop();capture();verify();
    const originalName=required.name;required.name='missing required scenario';capture();assert.throws(verify,{code:'CURRENT_SCENARIOS_INVALID'});required.name=originalName;capture();verify();
    const governance=cases.find(item=>item.name==='SS-009 governance preserves historical baseline user files parent gate and full collector coverage');assert.ok(governance);
    const originalFile=governance.file;governance.file='tests/yxx-ss-009-evidence.test.mjs';capture();assert.throws(verify,{code:'CURRENT_SCENARIOS_INVALID'});
    governance.file=originalFile;capture();verify();
    // Every row must bind before a complete proof can pass, including cases outside the scenario plan.
    capture([...cases,{...required,name:'unplanned case',file:'tests/unmapped-case.test.mjs'}]);
    assert.throws(verify,{code:'CURRENT_SCENARIOS_INVALID',stage:'SCENARIOS'});
    capture();verify();
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-scenario-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('source accounting preserves semantic limits and rejects missing execution or manual review even with fresh hashes',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-source-accounting-'));
  try{
    // Replay historical bytes as a parser fixture, never as current execution proof.
    const source=testRoots().sourceRoot,fixture=syntheticExecution(root),file=fixture.document.files[0];assert.ok(file);
    cpSync(path.join(source,'tests/fixtures'),path.join(root,'tests/fixtures'),{recursive:true});
    const original=readFileSync(path.join(source,'evidence/yxx-ss-009-r7-full.tap'),'utf8').replaceAll('\r\n','\n');
    const counts={tests:1205,pass:1205,fail:0,cancelled:0,skipped:0,todo:0};
    fixture.document.counts={...counts};file.counts={...counts};
    const report={...fixture.report,candidate_fingerprint:'c'.repeat(64)};
    const capture=(tap:string)=>{
      const ref=fixture.save('evidence/yxx-current-fixture/current/one.tap',tap);file.tap_sha256=ref.sha256;file.tap_bytes=ref.bytes;fixture.commit();
    };
    capture(original);
    const proof={schema_version:1,...g2EvidenceTime(),tested_head:report.tested_head,tested_tree:report.tested_tree,
      candidate_fingerprint:report.candidate_fingerprint,kind:'CURRENT_SOURCE_ACCOUNTING',derivation:'SORTED_FILE_TAP_WITH_RECOMPUTED_TOTALS_V1',
      source_audit:deriveCurrentYxxSourceAudit(root,report)};
    const verify=()=>verifyCurrentYxxSourceAccounting(root,{...report,source_accounting:fixture.save('evidence/yxx-current-fixture/source-accounting.json',proof)});
    verify();assert.equal(proof.source_audit.total_source_cases,202);assert.equal(proof.source_audit.observed_normal_pass_cases,122);
    assert.equal(proof.source_audit.original_semantics_all_passed,false);assert.throws(()=>checkSS010({root,requireReady:true}));
    proof.source_audit.original_semantics_all_passed=true;assert.throws(verify,{code:'CURRENT_SOURCE_ACCOUNTING_INVALID'});
    proof.source_audit=deriveCurrentYxxSourceAudit(root,report);verify();
    capture(original.replaceAll('C001','UNOBSERVED'));
    proof.source_audit=deriveCurrentYxxSourceAudit(root,report);
    assert.notEqual(proof.source_audit.observed_normal_pass_cases,122);assert.throws(verify,{code:'CURRENT_SOURCE_ACCOUNTING_INVALID'});
    capture(original.replaceAll('MANUAL_REVIEW','NO_MANUAL_ACTION'));
    proof.source_audit=deriveCurrentYxxSourceAudit(root,report);
    assert.notDeepEqual(proof.source_audit.manual_review_observation_missing,[]);assert.throws(verify,{code:'CURRENT_SOURCE_ACCOUNTING_INVALID'});
    capture(original);proof.source_audit=deriveCurrentYxxSourceAudit(root,report);verify();
    // Raw corruption remains rejected before any parsed coverage can be trusted.
    writeFileSync(fixture.tap,original+'changed');assert.throws(verify,{code:'CURRENT_SOURCE_ACCOUNTING_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-source-accounting-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('specialized proof binds raw observations and screenshots to the archived runtime candidate',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-specialized-proof-'));
  try{
    // Historical records/images are parser fixtures only, never current run evidence.
    const source=testRoots().sourceRoot,fixture=syntheticExecution(root),runtime=path.join(root,'.build/runtime');
    for(const dir of ['app/server/src','app/server/scripts','shared','web','contracts','config_examples','database/migrations'])mkdirSync(path.join(runtime,dir),{recursive:true});
    for(const file of ['package.json','package-lock.json','.env.example'])fixture.save('.build/runtime/'+file,'{}');
    const fingerprint=fixture.sealRuntime();
    const identity={tested_head:fixture.report.tested_head,tested_tree:fixture.report.tested_tree,candidate_fingerprint:'c'.repeat(64)};
    const historical=(kind:string)=>JSON.parse(readFileSync(path.join(source,'evidence/yxx-ss-009-r7-'+kind+'.json'),'utf8')) as {records:Record<string,unknown>[];receipts:Record<string,unknown>[]};
    let receipts:Record<string,unknown>[]=['fault','capacity','catalog','browser'].flatMap(kind=>historical(kind).records)
      .concat(historical('cleanup').receipts.filter(item=>item.kind==='cleanup')).map(item=>({...item,candidate_fingerprint:fingerprint}));
    const browser=receipts.find(item=>item.kind==='browser');assert.ok(browser);
    const limited={...browser,kind:undefined,real_postgres:true};
    const file=fixture.document.files[0];assert.ok(file);
    const observations:Array<{tap_path:string;channel:string;receipt_index:number}>=[];
    const images:Array<{observation:{tap_path:string;channel:string;receipt_index:number};width:number;height:number;artifact:{path:string;sha256:string;bytes:number}}>=[];
    const proof={schema_version:1,...g2EvidenceTime(),...identity,kind:'CURRENT_SPECIALIZED_PROOF',observations,images};
    const originalTap=readFileSync(fixture.tap,'utf8'),tapPath='evidence/yxx-current-fixture/current/one.tap';
    const capture=()=>{
      const ref=fixture.save(tapPath,originalTap+receipts.map(item=>'# SS009_RECEIPT '+JSON.stringify(item)+'\n').join('')+'# SS010_BROWSER '+JSON.stringify(limited)+'\n');
      file.tap_sha256=ref.sha256;file.tap_bytes=ref.bytes;fixture.commit();
      observations.splice(0,observations.length,...receipts.map((_,index)=>({tap_path:tapPath,channel:'SS009_RECEIPT',receipt_index:index})),
        {tap_path:tapPath,channel:'SS010_BROWSER',receipt_index:0});
    };
    capture();
    for(const channel of ['SS009_RECEIPT','SS010_BROWSER'])for(const [width,height] of [[390,844],[1440,900]]){
      assert.ok(width&&height);const bytes=readFileSync(path.join(source,'evidence/yxx-ss-009-r7-ui-'+width+'.png'));
      const target='evidence/yxx-current-fixture/'+channel+'-'+width+'.png';writeFileSync(path.join(root,target),bytes);
      images.push({observation:{tap_path:tapPath,channel,receipt_index:channel==='SS009_RECEIPT'?receipts.indexOf(browser):0},width,height,
        artifact:{path:target,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});
    }
    const verify=()=>verifyCurrentYxxSpecializedProof(root,{...fixture.report,...identity,specialized:fixture.save('evidence/yxx-current-fixture/specialized.json',proof)});
    verify();assert.throws(()=>checkSS010({root,requireReady:true}));
    // Publishing evidence changes H's manifest identity, not C's already tested runtime.
    const currentManifest=JSON.parse(readFileSync(path.join(runtime,'build-manifest.json'),'utf8')) as {source:{head:string;tree:string}};
    currentManifest.source.head='d'.repeat(40);currentManifest.source.tree='e'.repeat(40);fixture.save('.build/runtime/build-manifest.json',currentManifest);
    assert.notEqual(currentRuntimeFingerprint(runtime),fingerprint);verify();
    const originalCode=readFileSync(path.join(runtime,'tests/synthetic.test.mjs'),'utf8');fixture.save('.build/runtime/tests/synthetic.test.mjs',originalCode+'// drift\n');
    assert.throws(verify,{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});fixture.save('.build/runtime/tests/synthetic.test.mjs',originalCode);verify();
    browser.candidate_fingerprint=identity.candidate_fingerprint;capture();assert.throws(verify,{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});
    browser.candidate_fingerprint=fingerprint;capture();verify();
    const first=observations.shift();assert.ok(first);assert.throws(verify,{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});observations.unshift(first);
    const saved=receipts;receipts=receipts.filter(item=>item.kind!=='capacity');capture();assert.throws(verify,{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});
    receipts=saved;capture();verify();
    limited.real_postgres=false;capture();assert.throws(verify,{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});limited.real_postgres=true;capture();verify();
    const image=images[0];assert.ok(image);writeFileSync(path.join(root,image.artifact.path),'corrupt');assert.throws(verify,{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-specialized-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('historical proof verifies originals and rejects rehashed wrong identity omitted checks and false successes',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-history-proof-'));
  try{
    // Synthetic consistency fixture only; no checkout or actual acceptance is claimed.
    const fixture=syntheticExecution(root),source=testRoots().sourceRoot;
    for(const file of ['plans/yxx-current-readiness-acceptance.v4.json','evidence/yxx-ss-009-r7-report.json'])fixture.save(file,readFileSync(path.join(source,file),'utf8'));
    const contract=JSON.parse(readFileSync(path.join(root,'plans/yxx-current-readiness-acceptance.v4.json'),'utf8')) as {historical_head:string;historical_base:string;historical_regression_files:string[]};
    const r7=JSON.parse(readFileSync(path.join(root,'evidence/yxx-ss-009-r7-report.json'),'utf8')) as {candidate_fingerprint:string;tested_head:string;tested_tree:string};
    const save=(name:string,value:object|string)=>{const ref=fixture.save('evidence/yxx-current-fixture/historical/'+name,value);return {...ref,path:name};};
    const identity={schema_version:1,head:contract.historical_head,base:contract.historical_base,historical_only:true,production_ready:false};
    const preflight={status:'REVIEW_HISTORY_PREFLIGHT_PASS_NOT_READINESS',checkout_role:'PUBLISHED_PR_HEAD',expected_head:identity.head,checkout_head:identity.head,
      checkout_tree:'54969cbcd2785f62b562ac32aa431e16ee300bd8',checkout_parents:['0d1cfa2935f028ca5c0a97838615dad1ab453563'],
      report_path:'evidence/yxx-ss-009-r7-report.json',tested_head:r7.tested_head,tested_tree:r7.tested_tree,merge_base:r7.tested_head,
      shallow:false,history_overlays:false,worktree_clean:true};
    const strict={ok:true,status:'SS009_LOCAL_VERIFICATION_COMPLETE',candidate_fingerprint:r7.candidate_fingerprint,live_authorized:false,parent_gate_advanced:false};
    const caseNames=['unchanged published r6 positive control','uncommitted rewrite of an unreferenced published r5 report',
      'committed rewrite with a clean checkout','rewrite and restore cannot erase the audit violation'];
    const probe={status:'PUBLISHED_EVIDENCE_HISTORY_PROBE_PASS',historical_fixture:'a1a48f9839315d7683d9973a1d9febfd14aa39a8',
      current_candidate_fingerprint:r7.candidate_fingerprint,protected_files:1090,candidate_unchanged:true,owned_worktree_removed:true,
      experiments:caseNames.map((name,index)=>({case:name,legacy:{exit_code:0,status:'SS009_LOCAL_VERIFICATION_COMPLETE'},
        ...(index===0?{fixed_history:'SS009_EVIDENCE_HISTORY_VALID'}:{fixed:{status:'REJECTED',error_code:'SS009_PUBLISHED_EVIDENCE_CHANGED',
          missing_or_changed_file:'evidence/yxx-ss-009-r5-review-fix-report.md',modes:['STRUCTURE','STRICT','PRETAMPER']}})}))};
    const cases=Array.from({length:36},(_,index)=>({...g2EvidenceTime(),time_basis:'REPORTER_OBSERVED_AT',event:'test:pass',name:'synthetic case '+index,
      file:contract.historical_regression_files[index%4],line:1,nesting:0,skip:false,todo:false}));
    const tap='TAP version 13\n'+cases.map((item,index)=>'ok '+(index+1)+' - '+item.name+'\n').join('')+
      '1..36\n# tests 36\n# suites 0\n# pass 36\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
    const record=(name:string,command:string[],output:object|string)=>({name,command,exit_code:0,signal:null,error_code:null,
      stdout:save(name+'.stdout',output),stderr:save(name+'.stderr','')});
    const records=[record('preflight',['node','.github/review/verify-published-history.mjs','--expected-head',identity.head],preflight),
      record('strict',['node','scripts/validate-yxx-self-service.mjs','--require-ready'],strict),
      record('regression',['node','--test','--test-concurrency=1','--test-reporter=tap','--test-reporter-destination=stdout',
        '--test-reporter=./scripts/p2-g2-case-reporter.mjs','--test-reporter-destination=/synthetic/regression.cases.jsonl',...contract.historical_regression_files],tap),
      record('r6-probe',['node','.github/review/ss009-evidence-history-probe.mjs'],probe),
      ...SS009_VALIDATORS.map((file:string)=>record('validator-'+file.replace(/\.mjs$/u,''),['node','scripts/'+file],
        file==='validate-v1-4-architecture.mjs'?'V1.4 architecture validation passed (407 checks).':
          file==='validate-arch-006-rule-first-service-loop.mjs'?'ARCH-006 rule-first service loop validation passed (1 checks).':{ok:true}))];
    const proof={...identity,kind:'HISTORICAL_SS009_PROOF',status:'PASS',checkout_clean:true,node_version:'v24.18.0',records,
      github_metadata:save('github-pr19.json',{head:identity.head,base:identity.base,merged:true,state:'closed',merge_commit:'c1af81a86951054f4898f043c43381a5842abbf2'})};
    const catalog={...identity,kind:'HISTORICAL_SS009_CATALOG',proof:save('proof.json',proof),case_count:36,
      case_trace:save('regression.cases.jsonl',cases.map(item=>JSON.stringify(item)).join('\n')+'\n')};
    const verify=()=>{catalog.proof=save('proof.json',proof);const ref=save('catalog.json',catalog);
      verifyCurrentYxxHistoricalProof(root,{run_id:'fixture',historical:{...ref,path:'evidence/yxx-current-fixture/historical/'+ref.path}});};
    verify();
    proof.head='f'.repeat(40);assert.throws(verify,{code:'CURRENT_HISTORICAL_PROOF_INVALID'});proof.head=identity.head;
    const last=records.pop();assert.ok(last);assert.throws(verify,{code:'CURRENT_HISTORICAL_PROOF_INVALID'});records.push(last);
    const strictRecord=records.find(item=>item.name==='strict');assert.ok(strictRecord);
    strictRecord.stdout=save('strict.stdout',{...strict,status:'NOT_READY'});assert.throws(verify,{code:'CURRENT_HISTORICAL_PROOF_INVALID'});
    strictRecord.stdout=save('strict.stdout',strict);
    const probeRecord=records.find(item=>item.name==='r6-probe');assert.ok(probeRecord);
    probeRecord.stdout=save('r6-probe.stdout',{...probe,experiments:probe.experiments.slice(0,3)});assert.throws(verify,{code:'CURRENT_HISTORICAL_PROOF_INVALID'});
    probeRecord.stdout=save('r6-probe.stdout',probe);
    catalog.case_trace=save('regression.cases.jsonl',cases.slice(1).map(item=>JSON.stringify(item)).join('\n')+'\n');
    assert.throws(verify,{code:'CURRENT_HISTORICAL_PROOF_INVALID'});
    catalog.case_trace=save('regression.cases.jsonl',cases.map(item=>JSON.stringify(item)).join('\n')+'\n');verify();
    save('strict.stdout',{...strict,live_authorized:true});assert.throws(verify,{code:'CURRENT_HISTORICAL_PROOF_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-history-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('review evidence requires distinct axes reviewers and exact candidate binding',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-review-proof-'));
  try{
    const fixture=syntheticExecution(root),identity={tested_head:'a'.repeat(40),tested_tree:'b'.repeat(40),candidate_fingerprint:'c'.repeat(64)};
    const raw=(axis:string,reviewer:string)=>({schema_version:1,kind:'CURRENT_INDEPENDENT_REVIEW_RECORD',...g2EvidenceTime(),...identity,axis,reviewer,
      independent:true,verdict:'PASS',unresolved_findings:0,historical_limitations_reviewed:true,findings:[],
      review_text:'Synthetic parser review, not an actual independent acceptance review.'});
    const review=(axis:string,reviewer:string)=>({schema_version:1,...g2EvidenceTime(),...identity,axis,reviewer,independent:true,
      verdict:'PASS',unresolved_findings:0,historical_limitations_reviewed:true,findings:[],
      raw_review:fixture.save('evidence/yxx-current-fixture/'+axis.toLowerCase()+'-raw.json',raw(axis,reviewer))});
    const spec=review('SPEC','synthetic-spec'),standards=review('STANDARDS','synthetic-standards');
    const verify=(second:object)=>verifyCurrentYxxReviews(root,{run_id:'fixture',...identity,reviews:[
      fixture.save('evidence/yxx-current-fixture/review-spec.json',spec),fixture.save('evidence/yxx-current-fixture/review-standards.json',second)]});
    verify(standards);
    // A PASS summary cannot replace the original independent review record.
    assert.throws(()=>verify({...standards,raw_review:undefined}),{code:'CURRENT_REVIEW_INVALID'});
    const wrongCandidate=fixture.save('evidence/yxx-current-fixture/wrong-candidate-raw.json',
      {...raw('STANDARDS','synthetic-standards'),tested_head:'d'.repeat(40)});
    assert.throws(()=>verify({...standards,raw_review:wrongCandidate}),{code:'CURRENT_REVIEW_INVALID'});
    const wrongReviewer=fixture.save('evidence/yxx-current-fixture/wrong-reviewer-raw.json',
      {...raw('STANDARDS','synthetic-standards'),reviewer:'different-reviewer'});
    assert.throws(()=>verify({...standards,raw_review:wrongReviewer}),{code:'CURRENT_REVIEW_INVALID'});
    for(const reference of [{...standards.raw_review,sha256:'0'.repeat(64)},
      {...standards.raw_review,bytes:standards.raw_review.bytes+1},
      {...standards.raw_review,path:'evidence/yxx-current-fixture/missing-raw.json'},spec.raw_review,
      fixture.save('evidence/yxx-current-fixture/malformed-raw.json','not a review record')]){
      assert.throws(()=>verify({...standards,raw_review:reference}),{code:'CURRENT_REVIEW_INVALID'});
    }
    for(const [index,changed] of [{tested_tree:'d'.repeat(40)},{candidate_fingerprint:'d'.repeat(64)},
      {axis:'SPEC'},{verdict:'FAIL'},{unresolved_findings:1},{independent:false},
      {historical_limitations_reviewed:false},{findings:[{resolved:false}]},{review_text:' '},
      {kind:'SUMMARY'},{schema_version:2}].entries()){
      const reference=fixture.save('evidence/yxx-current-fixture/changed-raw-'+index+'.json',
        {...raw('STANDARDS','synthetic-standards'),...changed});
      assert.throws(()=>verify({...standards,raw_review:reference}),{code:'CURRENT_REVIEW_INVALID'});
    }
    // A correct checksum does not turn non-UTF-8 bytes into a valid original.
    const invalidUtf8=Buffer.from([0xff,0xfe]);
    const invalidPath='evidence/yxx-current-fixture/invalid-utf8-raw.json';
    writeFileSync(path.join(root,invalidPath),invalidUtf8);
    assert.throws(()=>verify({...standards,raw_review:{path:invalidPath,bytes:invalidUtf8.length,
      sha256:createHash('sha256').update(invalidUtf8).digest('hex')}}),{code:'CURRENT_REVIEW_INVALID'});
    for(const changed of [{...standards,reviewer:spec.reviewer},{...standards,reviewer:spec.reviewer+' '},
      {...standards,reviewer:spec.reviewer.toUpperCase()},{...standards,axis:'SPEC'},
      {...standards,tested_head:'d'.repeat(40)},{...standards,independent:false},{...standards,verdict:'NOT_RUN'},
      {...standards,historical_limitations_reviewed:false},{...standards,findings:[{resolved:false}]}]){
      assert.throws(()=>verify(changed),{code:'CURRENT_REVIEW_INVALID'});
    }
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-review-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('cleanup proof requires measured zero residuals and matching successful environment cleanup',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-cleanup-proof-'));
  try{
    const fixture=syntheticExecution(root),file=fixture.document.files[0];assert.ok(file);
    const identity={tested_head:fixture.report.tested_head,tested_tree:fixture.report.tested_tree,candidate_fingerprint:'c'.repeat(64)};
    const resources=['owned_database','owned_database_backends','owned_child','app_pool','worker_process','browser_process','browser_profile','browser_command_timers'].map(resource=>({resource,remaining:0}));
    const originalTap=readFileSync(fixture.tap,'utf8');
    const capture=()=>{
      const receipt={...g2EvidenceTime(),kind:'cleanup',scope:'OWNED_RUN_RESOURCES_ONLY',preexisting_resources_touched:false,resources};
      const ref=fixture.save('evidence/yxx-current-fixture/current/one.tap',originalTap+'# SS009_RECEIPT '+JSON.stringify(receipt)+'\n');
      file.tap_sha256=ref.sha256;file.tap_bytes=ref.bytes;fixture.commit();
      const summary=fixture.report.current_runs[0];assert.ok(summary);return summary.sha256;
    };
    const environment={schema_version:1,...g2EvidenceTime(),...identity,kind:'OWNED_TEST_ENVIRONMENT',status:'CLEANUP_CONFIRMED',
      execution_summary_sha256:capture(),owned_residuals:0,preexisting_resources_touched:false,test_exit_code:0,
      postgres_stop_exit_code:0,postgres_stopped:true,postgres_data_removed:true};
    const verify=(env:object,observations=[{tap_path:'evidence/yxx-current-fixture/current/one.tap',receipt_index:0}])=>{
      const cleanup=fixture.save('evidence/yxx-current-fixture/cleanup.json',{schema_version:1,...g2EvidenceTime(),...identity,
        kind:'CURRENT_OWNED_RESOURCE_CLEANUP',observations,environments:[fixture.save('evidence/yxx-current-fixture/environment.json',env)]});
      verifyCurrentYxxCleanup(root,{...fixture.report,...identity,cleanup});
    };
    verifyCurrentYxxExecution(root,fixture.report);verify(environment);
    for(const changed of [{...environment,postgres_stopped:false},{...environment,postgres_data_removed:false},
      {...environment,execution_summary_sha256:'0'.repeat(64)},{...environment,tested_head:'d'.repeat(40)},
      {...environment,test_exit_code:1},{...environment,preexisting_resources_touched:true}]){
      assert.throws(()=>verify(changed),{code:'CURRENT_CLEANUP_INVALID'});
    }
    assert.throws(()=>verify(environment,[]),{code:'CURRENT_CLEANUP_INVALID'});
    const resource=resources[0];assert.ok(resource);resource.remaining=1;environment.execution_summary_sha256=capture();
    assert.throws(()=>verify(environment),{code:'CURRENT_CLEANUP_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-cleanup-proof-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('execution proof binds executed bytes to the archived build and matching source input',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-execution-unit-'));
  try{
    const fixture=syntheticExecution(root);verifyCurrentYxxExecution(root,fixture.report);
    const file=fixture.document.files[0];assert.ok(file);file.executed_sha256='0'.repeat(64);fixture.commit();
    assert.throws(()=>verifyCurrentYxxExecution(root,fixture.report),{code:'CURRENT_EXECUTION_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-execution-unit-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('execution proof rejects a missing case even when the replacement trace hash matches',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-execution-unit-'));
  try{
    const fixture=syntheticExecution(root);verifyCurrentYxxExecution(root,fixture.report);
    const trace=fixture.save('evidence/yxx-current-fixture/current/one.cases.jsonl',''),file=fixture.document.files[0];assert.ok(file);
    file.case_trace_bytes=trace.bytes;file.case_trace_sha256=trace.sha256;file.case_count=0;fixture.commit();
    assert.throws(()=>verifyCurrentYxxExecution(root,fixture.report),{code:'CURRENT_EXECUTION_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-execution-unit-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('execution proof rejects consistent hashes with failing counts omitted work or misbound cases',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-execution-unit-'));
  type Fixture=ReturnType<typeof syntheticExecution>;
  const row=(fixture:Fixture)=>{const value=fixture.document.files[0];assert.ok(value);return value;};
  const changes:Array<[string,(fixture:Fixture)=>void]>=[
    ['aggregate counts',f=>{f.document.counts={...f.document.counts,tests:2,pass:2};f.commit();}],
    ['file counts',f=>{row(f).counts.tests=2;row(f).counts.pass=2;f.commit();}],
    ['not run',f=>{f.document.not_run.push(row(f).path);f.commit();}],
    ['duplicate shard',f=>{const ref=f.report.current_runs[0];assert.ok(ref);f.report.current_runs.push(ref);}],
    ['wrong execution root',f=>{row(f).execution_cwd='.';f.commit();}],
    ['source fallback',f=>{row(f).loaded_project_files.push('app/server/src/uncompiled.mjs');f.commit();}],
    ['path traversal',f=>{row(f).tap_path='../one.tap';f.commit();}],
    ['stderr bytes',f=>{f.save('evidence/yxx-current-fixture/current/one.stderr','changed');}],
    ['rehashed failing TAP',f=>{
      const ref=f.save('evidence/yxx-current-fixture/current/one.tap',readFileSync(f.tap,'utf8').replace('ok 1','not ok 1'));
      row(f).tap_sha256=ref.sha256;row(f).tap_bytes=ref.bytes;f.commit();
    }],
    ['rehashed wrong case',f=>{
      const ref=f.save('evidence/yxx-current-fixture/current/one.cases.jsonl',JSON.stringify({...g2EvidenceTime(),time_basis:'REPORTER_OBSERVED_AT',
        event:'test:pass',name:'unexecuted case',file:row(f).path,line:1,nesting:0,skip:false,todo:false})+'\n');
      row(f).case_trace_sha256=ref.sha256;row(f).case_trace_bytes=ref.bytes;f.commit();
    }],
  ];
  try{
    for(const [name,mutate] of changes){
      const fixture=syntheticExecution(root);verifyCurrentYxxExecution(root,fixture.report);mutate(fixture);
      assert.throws(()=>verifyCurrentYxxExecution(root,fixture.report),{code:'CURRENT_EXECUTION_INVALID'},name);
    }
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-execution-unit-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('execution proof checks original TAP bytes instead of trusting PASS counts',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yxx-execution-unit-'));
  try{
    const fixture=syntheticExecution(root);
    verifyCurrentYxxExecution(root,fixture.report);
    // This is a synthetic parser fixture; it can never satisfy actual readiness.
    assert.throws(()=>checkSS010({root,requireReady:true}));
    writeFileSync(fixture.tap,readFileSync(fixture.tap,'utf8').replace('ok 1','not ok 1'));
    assert.throws(()=>verifyCurrentYxxExecution(root,fixture.report),{code:'CURRENT_EXECUTION_INVALID'});
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('yxx-execution-unit-'));
    rmSync(root,{recursive:true,force:true});
  }
});

test('strict current readiness rejects a PASS summary without the complete current execution set',()=>{
  withScopeCheckout(root=>{
    const git=(args:string[]):string=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
    freezeCurrentCandidateFixture(root);
    const digest=(bytes:Buffer):string=>createHash('sha256').update(bytes).digest('hex');
    const canonical=(file:string):string=>digest(Buffer.from(readFileSync(path.join(root,file),'utf8').replaceAll('\r\n','\n')));
    const save=(file:string,value:unknown):{path:string;sha256:string;bytes:number}=>{
      const bytes=Buffer.from(JSON.stringify(value));mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      writeFileSync(path.join(root,file),bytes);return {path:file,sha256:digest(bytes),bytes:bytes.length};
    };
    const run=save('evidence/yxx-current-fixture/current/summary.json',{
      status:'SELECTED_TESTS_PASS',selected_files:['tests/migration-canary.test.mts'],files:[],not_run:[],
      counts:{tests:1,pass:1,fail:0,cancelled:0,skipped:0,todo:0},production_ready:false,
    });
    const header={
      schema_version:1,contract:'ADR-0066',run_id:'fixture',tested_head:git(['rev-parse','HEAD']),tested_tree:git(['rev-parse','HEAD^{tree}']),
      candidate_fingerprint:g2CandidateInventory(root).fingerprint,scope_sha256:canonical('plans/yxx-current-readiness-scope.v4.json'),
      acceptance_sha256:canonical('plans/yxx-current-readiness-acceptance.v4.json'),
    };
    const report=save('evidence/yxx-current-fixture/report.json',{...header,current_runs:[run]});
    save('plans/yxx-current-readiness.json',{schema_version:1,report});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_EXECUTION_INVALID'});
    const noReviews=save('evidence/yxx-current-fixture/report.json',{...header,reviews:[]});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:noReviews});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_REVIEW_INVALID'});
    const cleanup=save('evidence/yxx-current-fixture/cleanup.json',{status:'PASS'});
    const unmeasured=save('evidence/yxx-current-fixture/report.json',{...header,cleanup});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:unmeasured});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_CLEANUP_INVALID'});
    const historical=save('evidence/yxx-current-fixture/historical/catalog.json',{status:'PASS'});
    const unsupportedHistory=save('evidence/yxx-current-fixture/report.json',{...header,historical});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:unsupportedHistory});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_HISTORICAL_PROOF_INVALID'});
    const specialized=save('evidence/yxx-current-fixture/specialized.json',{status:'PASS'});
    const unsupportedSpecialized=save('evidence/yxx-current-fixture/report.json',{...header,specialized});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:unsupportedSpecialized});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_SPECIALIZED_PROOF_INVALID'});
    const sourceAccounting=save('evidence/yxx-current-fixture/source-accounting.json',{status:'PASS'});
    const unsupportedAccounting=save('evidence/yxx-current-fixture/report.json',{...header,source_accounting:sourceAccounting});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:unsupportedAccounting});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_SOURCE_ACCOUNTING_INVALID'});
    const scenarios=save('evidence/yxx-current-fixture/scenarios.json',{status:'PASS'});
    const unsupportedScenarios=save('evidence/yxx-current-fixture/report.json',{...header,scenarios});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:unsupportedScenarios});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_SCENARIOS_INVALID'});
    const migrationScope=save('evidence/yxx-current-fixture/migration-scope.json',{status:'PASS'});
    const unsupportedMigrations=save('evidence/yxx-current-fixture/report.json',{...header,migration_scope:migrationScope});
    save('plans/yxx-current-readiness.json',{schema_version:1,report:unsupportedMigrations});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_MIGRATION_PROOF_INVALID'});
    const artifactCatalog=save('evidence/yxx-current-fixture/artifact-catalog.json',{status:'PASS'});
    const artifactCatalogAttestation=save('evidence/yxx-current-fixture/artifact-catalog-attestation.json',{status:'PASS'});
    const unsupportedCatalog=save('evidence/yxx-current-fixture/report.json',header);
    save('plans/yxx-current-readiness.json',{schema_version:2,report:unsupportedCatalog,
      artifact_catalog:artifactCatalog,artifact_catalog_attestation:artifactCatalogAttestation});
    assert.throws(()=>checkSS010({root,requireReady:true}),{code:'CURRENT_ARTIFACT_CATALOG_INVALID'});
  });
});
