import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { record, sourceRoot, strings, hash, git, workspaceFiles } from './common.mjs';
import { ACCEPTANCE_PATH, currentAcceptance, currentSelection, currentShardPlan } from './current-acceptance.mjs';
import {closeOwnedPostgres} from './finalize-current-run.mjs';
import { counts, entryEnvironment } from './run-tests.mjs';
import { testEnvironment } from './routing.mjs';

function registeredCurrent(root:string):string[]{
  const registry=record(JSON.parse(readFileSync(path.join(root,'plans/typescript-migration/test-routing.json'),'utf8')) as unknown);
  assert.ok(Array.isArray(registry.entries));
  return strings(registry.entries.map(value=>record(value).path)).filter(file=>file!=='tests/yxx-ss-008-validation-scope.test.mjs').sort();
}

const knownWindowsDesktopFiles=[
  'tests/pc-admin-electron.browser.test.mts',
  'tests/workbench-desktop-session.browser.test.mts',
  'tests/workbench-desktop-session.gpu.browser.test.mts',
] as const;

test('owned PostgreSQL closure requires observed container and anonymous volume removal',()=>{
  const id='a'.repeat(64),volume='b'.repeat(64);
  const exercise=(remaining=false,foreign=false)=>{
    const calls:string[][]=[];
    const result=closeOwnedPostgres(id,args=>{
      calls.push(args);
      const stdout=args[0]==='inspect'&&args[2]?.includes('mounts')?JSON.stringify({id,image:'postgres:18',mounts:[{Type:foreign?'bind':'volume',Destination:'/var/lib/postgresql',RW:true,Name:volume,Source:'/var/lib/docker/volumes/'+volume+'/_data'}]}):
        args[0]==='inspect'?JSON.stringify({Running:false,ExitCode:0}):args[0]==='volume'&&remaining?volume+'\n':'';
      return {status:0,stdout,stderr:''};
    });
    return {result,calls};
  };
  const clean=exercise();assert.equal(clean.result.postgres_data_removed,true);assert.equal(clean.result.owned_residuals,0);
  assert.ok(clean.calls.some(args=>JSON.stringify(args)===JSON.stringify(['rm','--volumes',id])));
  const residual=exercise(true);assert.equal(residual.result.postgres_data_removed,false);assert.equal(residual.result.owned_residuals,1);assert.ok(residual.result.error_code);
  const foreign=exercise(false,true);assert.equal(foreign.result.postgres_data_removed,false);
  assert.equal(foreign.calls.some(args=>['stop','rm'].includes(args[0]??'')),false);
  const invalid=closeOwnedPostgres('unverified',()=>{throw Error('UNEXPECTED_DOCKER_CALL');});
  assert.equal(invalid.postgres_data_removed,false);assert.equal(invalid.commands.length,0);
});

test('current acceptance CLI accounts for all registered files and identifies historical scope separately', () => {
  const root=sourceRoot();
  const result=spawnSync(process.execPath,[path.join(root,'.build/tools/run-tests.mjs'),'--current-plan'],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:30_000,
  });
  assert.equal(result.status,0,result.stdout+result.stderr);
  const plan=record(JSON.parse(result.stdout) as unknown);
  const current=strings(plan.current_files),historical=strings(plan.historical_registered_files);
  assert.deepEqual(plan.additional_files,['tests/formal-backup-restore.integration.test.mts','tests/formal-database.integration.test.mts','tests/human-workbench-directory.browser.test.mts','tests/p2-007-manual-report-directory-coverage.test.mts','tests/workbench-assignment-reconciliation.browser.test.mts','tests/workbench-intake-projection.integration.test.mts']);
  const replaced=record(plan.replacements);
  assert.equal(Object.keys(replaced).length,5);
  for(const [old,next] of Object.entries(replaced)){
    assert.equal(current.includes(old),false);assert.ok(typeof next==='string'&&current.includes(next));
  }
  assert.ok(current.includes('tests/p2-007-manual-report-directory-coverage.test.mts'));
  const expected=registeredCurrent(root);assert.deepEqual(current,expected);assert.deepEqual(historical,['tests/yxx-ss-008-validation-scope.test.mjs']);
  assert.equal(new Set([...current,...historical]).size,expected.length+1);
  for(const file of ['tests/web01-workbench.test.mts','tests/web01-workbench.integration.test.mjs','tests/web01-workbench.browser.test.mjs'])assert.ok(current.includes(file));
  assert.ok(current.includes('tests/yxx-current-readiness.test.mts'));
  assert.ok(current.includes('tests/yxx-current-history.test.mts'));
  assert.ok(current.includes('tests/yxx-current-evidence.test.mts'));
  assert.ok(current.includes('tests/yxx-current-migrations.integration.test.mts'));
  assert.ok(current.includes('tests/yxx-ss-009-evidence-history.test.mjs'));
  assert.equal(plan.historical_head,'41edd855e7bc55149facb6a4b2e0076776c22e66');
  assert.deepEqual(plan.historical_strict_command,['node','scripts/validate-yxx-self-service.mjs','--require-ready']);
  assert.equal(plan.status,'EXECUTION_PLAN_NOT_READINESS');
});

test('current full runner requires an isolated database before starting execution', () => {
  const root=sourceRoot();
  const result=spawnSync(process.execPath,[path.join(root,'.build/tools/run-tests.mjs'),'--current-full'],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:30_000,
    env:{...process.env,PILOT_DATABASE_URL:'',TS_MIGRATION_TEST_DB_ISOLATED:'0'},
  });
  assert.equal(result.status,1);assert.match(result.stderr,/MIGRATION_ISOLATED_DATABASE_REQUIRED/u);
});

test('acceptance planning rejects omitted files duplicate obligations and changed historical identity',()=>{
  const source=sourceRoot(),root=mkdtempSync(path.join(tmpdir(),'current-acceptance-'));
  const git=(args:string[]):void=>{execFileSync('git',args,{cwd:source,windowsHide:true,stdio:'pipe'});};
  let attached=false;
  try{
    git(['worktree','add','--detach',root,'HEAD']);attached=true;
    copyFileSync(path.join(source,ACCEPTANCE_PATH),path.join(root,ACCEPTANCE_PATH));
    const testEntry=(file:string)=>/^(?:tests\/|\.github\/review\/).+\.test\.(?:mjs|mts)$/u.test(file);
    const currentFiles=new Set(workspaceFiles(source).filter(testEntry));
    for(const file of workspaceFiles(root).filter(testEntry))if(!currentFiles.has(file))rmSync(path.join(root,file));
    for(const file of [...currentFiles,'plans/typescript-migration/test-routing.json','package.json']){
      const target=path.join(root,file);mkdirSync(path.dirname(target),{recursive:true});copyFileSync(path.join(source,file),target);
    }
    const currentRoutes=record(JSON.parse(readFileSync(path.join(source,'plans/typescript-migration/test-routing.json'),'utf8')) as unknown);
    for(const file of [...new Set(Object.values(record(currentRoutes.subprocess_entries)).flatMap(strings))]){
      const target=path.join(root,file);mkdirSync(path.dirname(target),{recursive:true});copyFileSync(path.join(source,file),target);
    }
    assert.deepEqual(currentAcceptance(root).current_files,registeredCurrent(source));
    const doc=record(JSON.parse(readFileSync(path.join(root,ACCEPTANCE_PATH),'utf8')) as unknown),current=strings(doc.current_files);
    for(const changed of [{...doc,current_files:current.slice(1)},{...doc,current_files:current.filter(file=>!knownWindowsDesktopFiles.some(native=>native===file))},{...doc,current_files:[...current,current[0]]},
      {...doc,historical_head:'0'.repeat(40)},{...doc,historical_registered_files:[]}]){
      writeFileSync(path.join(root,ACCEPTANCE_PATH),JSON.stringify(changed));
      assert.throws(()=>currentAcceptance(root));
    }
    const fourth='tests/fourth-windows-only.test.mts';
    writeFileSync(path.join(root,fourth),'export {};\n');
    const selections=record(currentRoutes.selections);
    assert.ok(Array.isArray(currentRoutes.entries));
    const electron=currentRoutes.entries.map(record).find(entry=>entry.path===knownWindowsDesktopFiles[0]);assert.ok(electron);
    currentRoutes.entries.push({...electron,path:fourth});
    selections['pr-desktop']=[...strings(selections['pr-desktop']),fourth];
    writeFileSync(path.join(root,'plans/typescript-migration/test-routing.json'),JSON.stringify(currentRoutes));
    writeFileSync(path.join(root,ACCEPTANCE_PATH),JSON.stringify({...doc,current_files:[...current,fourth].sort()}));
    const plan=currentShardPlan(root,'4');
    assert.deepEqual(plan.windows_files,strings(selections['pr-desktop']).sort());
    assert.deepEqual(currentSelection(root,'windows').entries.map(entry=>entry.path),plan.windows_files);
    assert.ok(!plan.shards.some(shard=>shard.files.includes(fourth)));
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('current-acceptance-'));
    if(attached)git(['worktree','remove','--force',root]);else rmSync(root,{recursive:true,force:true});
  }
});

test('current shard plan partitions every registered obligation exactly once and preserves historical separation',()=>{
  const root=sourceRoot();
  const run=(args:string[])=>spawnSync(process.execPath,[path.join(root,'.build/tools/run-tests.mjs'),...args],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:30_000,
  });
  const result=run(['--current-plan','--shards','4']);
  assert.equal(result.status,0,result.stdout+result.stderr);
  const plan=record(JSON.parse(result.stdout) as unknown);
  assert.ok(Array.isArray(plan.shards));assert.equal(plan.shards.length,4);
  const current=registeredCurrent(root),windows=currentSelection(root,'windows');
  const registry=record(JSON.parse(readFileSync(path.join(root,'plans/typescript-migration/test-routing.json'),'utf8')) as unknown);
  const windowsDesktopFiles=strings(record(registry.selections)['pr-desktop']).sort();
  for(const file of knownWindowsDesktopFiles)assert.ok(windowsDesktopFiles.includes(file));
  assert.deepEqual(plan.windows_files,windowsDesktopFiles);
  assert.equal(windows.label,'yxx-current-shard-windows');
  assert.equal(windows.currentFull,true);
  assert.deepEqual(windows.entries.map(entry=>entry.path),windowsDesktopFiles);
  const ubuntu=current.filter(file=>!windowsDesktopFiles.includes(file));
  const numbered=plan.shards.flatMap((value:unknown,index:number)=>{
    const shard=record(value);assert.equal(shard.id,`${index+1}/4`);
    const selection=currentSelection(root,`${index+1}/4`);
    assert.equal(selection.label,`yxx-current-shard-${index+1}/4`);
    assert.equal(selection.currentFull,true);
    assert.deepEqual(selection.entries.map(entry=>entry.path),shard.files);
    const selected=strings(shard.files);
    assert.deepEqual(selected,ubuntu.filter((_,position)=>position%4===index));
    return selected;
  });
  const files=[...numbered,...strings(plan.windows_files)];
  assert.equal(new Set(files).size,files.length);assert.deepEqual([...files].sort(),current);
  assert.deepEqual([...files].sort(),currentAcceptance(root).current_files);
  assert.ok(!files.includes('tests/yxx-ss-008-validation-scope.test.mjs'));
  const certify=currentShardPlan(root,'4','certify');
  assert.deepEqual(certify.windows_files,[]);
  for(const [index,shard] of certify.shards.entries())assert.deepEqual(shard.files,current.filter((_,position)=>position%4===index));
  assert.equal(run(['--current-plan','--shards','4']).stdout,result.stdout);
  for(const count of ['0','-1','17','1.5','04','NaN']){
    const invalid=run(['--current-plan','--shards',count]);
    assert.equal(invalid.status,1);assert.match(invalid.stderr,/MIGRATION_CURRENT_SHARD_INVALID/u);
  }
});

test('full TAP distinguishes an automatic file pass from an explicitly registered case with the same name',()=>{
  const root=sourceRoot(),directory=mkdtempSync(path.join(tmpdir(),'current-registered-'));
  try{
    const file=path.join(directory,'same-name.test.mjs');
    const reporter=pathToFileURL(path.join(root,'.build/tools/current-tap-reporter.mjs')).href;
    const run=(source:string)=>{
      writeFileSync(file,source);
      const result=spawnSync(process.execPath,['--test','--test-reporter='+reporter,file],{
        cwd:directory,env:testEnvironment(root,[]),encoding:'utf8',windowsHide:true,timeout:30_000,
      });
      assert.equal(result.status,0,result.stderr);
      assert.equal(counts(result.stdout).pass,1);
      return result.stdout;
    };
    const empty=run('export {};\n');
    assert.match(empty,/# registered tests 0/u);
    assert.throws(()=>counts(empty,true),/MIGRATION_REGISTERED_TEST_COUNT_MISMATCH/u);
    const registered=run("import { test } from 'node:test'; test(process.argv[1], () => {});\n");
    assert.equal(registered.match(/^ok 1 - .+$/mu)?.[0],empty.match(/^ok 1 - .+$/mu)?.[0]);
    assert.equal(counts(registered,true).pass,1);
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('unsharded full and the Windows shard forward only the Electron opt-in on win32',t=>{
  const root=sourceRoot(),electron=knownWindowsDesktopFiles[0];
  const full=currentSelection(root),windows=currentSelection(root,'windows'),certify=currentSelection(root,'3/4','certify');
  const original=process.env.WECOM_DESKTOP_INTEGRATION;
  t.after(()=>{if(original===undefined)delete process.env.WECOM_DESKTOP_INTEGRATION;else process.env.WECOM_DESKTOP_INTEGRATION=original;});
  process.env.WECOM_DESKTOP_INTEGRATION='true';
  const env=testEnvironment(root,[]);
  const optIn=(entry:string,currentFull:boolean|undefined,platform:NodeJS.Platform)=>
    entryEnvironment(env,entry,root,currentFull,platform).WECOM_DESKTOP_INTEGRATION;
  assert.equal(full.label,'yxx-current-full');assert.equal(certify.currentFull,undefined);
  for(const selection of [full,windows]){
    assert.equal(optIn(electron,selection.currentFull,'win32'),'true');
    assert.equal(optIn(electron,selection.currentFull,'linux'),undefined);
    assert.equal(optIn(knownWindowsDesktopFiles[1],selection.currentFull,'win32'),undefined);
  }
  assert.equal(optIn(electron,certify.currentFull,'win32'),undefined);
  delete process.env.WECOM_DESKTOP_INTEGRATION;
  assert.equal(optIn(electron,full.currentFull,'win32'),undefined);
});

test('current shard execution validates its identity and isolation before building',()=>{
  const root=sourceRoot();
  const run=(args:string[])=>spawnSync(process.execPath,[path.join(root,'.build/tools/run-tests.mjs'),...args],{
    cwd:root,encoding:'utf8',windowsHide:true,timeout:30_000,
    env:{...process.env,PILOT_DATABASE_URL:'',TS_MIGRATION_TEST_DB_ISOLATED:'0'},
  });
  for(const id of ['1/4','2/4','3/4','4/4','windows']){
    const result=run(['--current-full','--shard',id]);
    assert.equal(result.status,1);assert.match(result.stderr,/MIGRATION_ISOLATED_DATABASE_REQUIRED/u);
  }
  for(const id of ['0/4','5/4','01/4','1/0','1/17','1.5/4','1']){
    const result=run(['--current-full','--shard',id]);
    assert.equal(result.status,1);assert.match(result.stderr,/MIGRATION_CURRENT_SHARD_INVALID/u);
  }
  for(const args of [['--shard','1/4'],['--current-full','--shard','1/4','--shard','2/4'],
    ['--current-full','--shard','1/4','--selection','canary']]){
    const result=run(args);assert.equal(result.status,1);assert.match(result.stderr,/MIGRATION_CURRENT_ARGUMENTS/u);
  }
});

test('CI shard collection validates all files and original logs and rejects incomplete or corrupt collections',()=>{
  const root=sourceRoot(),directory=mkdtempSync(path.join(tmpdir(),'current-shard-collection-'));
  try{
    const head=git(root,['rev-parse','HEAD']),tree=git(root,['rev-parse','HEAD^{tree}']);
    const manifest=Buffer.from(JSON.stringify({source:{head,tree,dirty:false},synthetic_collection_fixture:true}));
    const counts={tests:1,pass:1,fail:0,cancelled:0,skipped:0,todo:0};
    const summaries:{file:string;text:string}[]=[];
    for(const id of ['1/4','2/4','3/4','4/4','windows']){
      const folder=path.join(directory,'shard-'+id.split('/')[0]),tests=path.join(folder,'tests');mkdirSync(tests,{recursive:true});
      const platform=id==='windows'?'win32':'linux';
      const build=id==='windows'?Buffer.from(JSON.stringify({source:{head,tree,dirty:false},synthetic_windows_fixture:true})):manifest;
      writeFileSync(path.join(folder,'build-manifest.json'),build);
      const selection=currentSelection(root,id);
      const files=selection.entries.map((entry,number)=>{
        const stem=String(number+1).padStart(3,'0')+'-'+path.posix.basename(entry.path);
        const refs:Record<string,unknown>={};
        for(const [kind,suffix,bytes] of [['tap','.tap',Buffer.from('TAP version 13\n1..1\nok 1 - synthetic collection fixture\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# registered tests 1\n')],['stderr','.stderr',Buffer.alloc(0)],['case_trace','.cases.jsonl',Buffer.from('{"synthetic_collection_fixture":true}\n')]] as const){
          const name=stem+suffix;writeFileSync(path.join(tests,name),bytes);
          Object.assign(refs,{[kind+'_path']:name,[kind+'_sha256']:hash(bytes),[kind+'_bytes']:bytes.length});
        }
        const row={path:entry.path,status:'PASS',exit_code:0,signal:null,counts,...refs};
        writeFileSync(path.join(tests,stem+'.json'),JSON.stringify(row));
        return row;
      });
      const file=path.join(tests,'summary.json'),text=JSON.stringify({selection:selection.label,platform,status:'SELECTED_TESTS_PASS',
        representation:'EXPLICIT_ROUTED_HOSTS',manifest_sha256:hash(build),production_ready:false,
        selected_files:selection.entries.map(entry=>entry.path),files,not_run:[],counts:{...counts,tests:files.length,pass:files.length}});
      writeFileSync(file,text);summaries.push({file,text});
    }
    const run=()=>spawnSync(process.execPath,[path.join(root,'.build/tools/verify-current-shards.mjs'),directory,'--shards','4','--expected-head',head,'--with-windows'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:30_000});
    const positive=run();assert.equal(positive.status,0,positive.stdout+positive.stderr);
    const result=record(JSON.parse(positive.stdout) as unknown);assert.equal(result.files,registeredCurrent(root).length);assert.equal(result.readiness,false);
    const first=summaries[0];assert.ok(first);const original=record(JSON.parse(first.text) as unknown);
    for(const mutation of [{...original,not_run:['tests/missing.test.mjs']},{...original,selected_files:[]},
      {...original,selection:'yxx-current-shard-2/4'},{...original,counts:{...counts,tests:999}}]){
      writeFileSync(first.file,JSON.stringify(mutation));assert.equal(run().status,1);writeFileSync(first.file,first.text);
    }
    assert.ok(Array.isArray(original.files));
    const tap=path.join(path.dirname(first.file),String(record(original.files[0]).tap_path)),bytes=readFileSync(tap);writeFileSync(tap,'corrupted');
    assert.equal(run().status,1);writeFileSync(tap,bytes);
    const build=path.join(directory,'shard-1/build-manifest.json');writeFileSync(build,JSON.stringify({source:{head:'0'.repeat(40),tree,dirty:false}}));
    assert.equal(run().status,1);writeFileSync(build,manifest);
    const native=summaries.at(-1);assert.ok(native);
    const summary=record(JSON.parse(native.text) as unknown);
    assert.ok(Array.isArray(summary.files));const rows=summary.files.map(record);
    const electron=rows.find(row=>row.path===knownWindowsDesktopFiles[0]);assert.ok(electron);
    const graphics=rows.find(row=>row.path===knownWindowsDesktopFiles[1]);assert.ok(graphics);
    for(const mutation of [{...summary,platform:'linux'},{...summary,manifest_sha256:hash(manifest)},
      {...summary,selected_files:strings(summary.selected_files).filter(file=>file!==electron.path),files:rows.filter(row=>row!==electron)},
      {...summary,files:rows.map(row=>row===graphics?electron:row)}]){
      writeFileSync(native.file,JSON.stringify(mutation));assert.equal(run().status,1);
    }
    const nativeBuild=path.join(directory,'shard-windows/build-manifest.json'),nativeBytes=readFileSync(nativeBuild);
    const wrongHead=JSON.stringify({source:{head:'0'.repeat(40),tree,dirty:false}});
    writeFileSync(nativeBuild,wrongHead);writeFileSync(native.file,JSON.stringify({...summary,manifest_sha256:hash(wrongHead)}));
    assert.equal(run().status,1);writeFileSync(nativeBuild,nativeBytes);
    const nativeDir=path.dirname(native.file),nativeTap=path.join(nativeDir,String(electron.tap_path)),originalTap=readFileSync(nativeTap);
    const electronReceipt=nativeTap.slice(0,-'.tap'.length)+'.json';
    const writeElectron=(row:Record<string,unknown>,totals=summary.counts)=>{
      writeFileSync(native.file,JSON.stringify({...summary,files:rows.map(file=>file===electron?row:file),counts:totals}));
      writeFileSync(electronReceipt,JSON.stringify(row));
    };
    const skipped=originalTap.toString().replace('fixture\n','fixture # SKIP\n').replace('# pass 1','# pass 0').replace('# skipped 0','# skipped 1');
    writeFileSync(nativeTap,skipped);writeElectron({...electron,counts:{...counts,pass:0,skipped:1},tap_sha256:hash(skipped),tap_bytes:Buffer.byteLength(skipped)},
      {...counts,tests:rows.length,pass:rows.length-1,skipped:1});
    assert.equal(run().status,1);
    const empty=originalTap.toString().replace('# registered tests 1','# registered tests 0');
    writeFileSync(nativeTap,empty);writeElectron({...electron,tap_sha256:hash(empty),tap_bytes:Buffer.byteLength(empty)});
    const emptyResult=run();assert.equal(emptyResult.status,1);assert.match(emptyResult.stderr,/MIGRATION_REGISTERED_TEST_COUNT_MISMATCH/u);
    writeFileSync(nativeTap,originalTap);writeElectron(electron);
    rmSync(native.file);assert.equal(run().status,1);writeFileSync(native.file,native.text);
    const fourth=summaries[3];assert.ok(fourth);
    rmSync(fourth.file);assert.equal(run().status,1);writeFileSync(fourth.file,fourth.text);
    rmSync(electronReceipt);assert.equal(run().status,1);writeElectron(electron);
    writeFileSync(native.file,JSON.stringify({...summary,files:rows.map(row=>row===graphics?{...row,tap_path:electron.tap_path}:row)}));
    const reused=run();assert.equal(reused.status,1);assert.match(reused.stderr,/MIGRATION_SHARD_LOG_REUSED/u);
    for(const kind of ['tap','stderr','case_trace']){
      const field=kind+'_path';
      writeElectron({...electron,[field]:graphics[field]});
      const borrowed=run();assert.equal(borrowed.status,1);assert.match(borrowed.stderr,/MIGRATION_SHARD_LOG_(PATH_MISMATCH|REUSED)/u);
    }
    // Reproduce the missing Electron originals with all three paths pointing at graphics.
    const borrowed={...graphics,path:electron.path};
    writeElectron(borrowed);
    for(const field of ['tap_path','stderr_path','case_trace_path'])rmSync(path.join(nativeDir,String(electron[field])));
    rmSync(electronReceipt);
    const missing=run();assert.equal(missing.status,1);assert.match(missing.stderr,/MIGRATION_SHARD_LOG_(PATH_MISMATCH|REUSED)/u);
  }finally{
    assert.equal(path.dirname(directory),path.resolve(tmpdir()));assert.ok(path.basename(directory).startsWith('current-shard-collection-'));
    rmSync(directory,{recursive:true,force:true});
  }
});
