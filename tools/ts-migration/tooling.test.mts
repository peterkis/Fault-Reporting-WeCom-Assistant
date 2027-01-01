import assert from 'node:assert/strict';
import { test } from 'node:test';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
import ts from 'typescript';
import { execFileSync, spawnSync,spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, lstatSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import { build,buildSyntaxEvidence,strictTypeProof } from './build.mjs';
import { verifyArtifact,runtimeOutputInventory } from './verify-artifact.mjs';
import { GIT_MAX_BUFFER, cleanGenerated, controlledBuildRoot, program, sourceRoot, workspaceFiles,runNode,git as runGit,hash,record,resourceBytes } from './common.mjs';
import {checkCompiledSyntax} from './syntax-check.mjs';
import {typecheckWeb,withWebTypecheckCache,finalizeDesktopLogin} from './web.mjs';
import {ownedSpawnSync,launchOwnedProcess} from './owned-process.mjs';
import {cssGate} from './gate.mjs';

const original = sourceRoot();

test('Git helpers read repository listings larger than 1 MiB', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'migration-git-buffer-'));
  try {
    const gitOptions = { cwd: root, encoding: 'utf8' as const, windowsHide: true };
    execFileSync('git', ['init', '--quiet'], gitOptions);
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { ...gitOptions, input: '' }).trim();
    const missing = Array.from({length: 5000}, (_, index) => String(index).padStart(4, '0') + '-' + 'x'.repeat(210));
    const present = 'present.txt';
    const entries = [...missing, present].map(file => `100644 ${blob}\t${file}\0`).join('');
    // An index-only inventory exercises the real Git output without creating thousands of files.
    execFileSync('git', ['update-index', '-z', '--index-info'], { ...gitOptions, input: entries });
    writeFileSync(path.join(root, present), '');

    await t.test('git returns the complete porcelain status', () => {
      const status = runGit(root, ['status', '--porcelain']);
      assert.ok(Buffer.byteLength(status) > 1024 * 1024);
      const lines = status.split('\n');
      assert.equal(lines.length, missing.length + 1);
      assert.equal(lines.at(-1), 'A  ' + present);
    });
    await t.test('workspaceFiles finds the tracked file beyond the old limit', () => {
      assert.ok(Buffer.byteLength(missing.join('\0')) > 1024 * 1024);
      assert.deepEqual(workspaceFiles(root), [present]);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CSS gate accepts semantic tokens and rejects forbidden visual values',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'migration-css-gate-'));
  const project=path.join(root,'app/pc-admin');
  try{
    mkdirSync(path.join(project,'src'),{recursive:true});
    copyFileSync(path.join(original,'app/pc-admin/.stylelintrc.json'),path.join(project,'.stylelintrc.json'));
    copyFileSync(path.join(original,'app/pc-admin/motion-token-rule.mts'),path.join(project,'motion-token-rule.mts'));
    symlinkSync(path.join(original,'node_modules'),path.join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
    const file=path.join(project,'src/probe.css');
    writeFileSync(file,'.probe {color:var(--text-primary);font-size:var(--fs-md);border-radius:var(--radius-sm);box-shadow:var(--shadow-1);z-index:var(--z-modal)}');
    cssGate(root);
    for(const declaration of ['color:#315fed','font-size:15px','border-radius:5px','box-shadow:0 1px 4px #000','z-index:2000','padding:1rem','color:inherit!important']){
      writeFileSync(file,'.probe {'+declaration+'}');
      assert.throws(()=>cssGate(root),declaration);
    }
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-css-gate-'));
    // Remove the junction itself before deleting only this owned scratch tree.
    if(existsSync(path.join(root,'node_modules')))unlinkSync(path.join(root,'node_modules'));
    rmSync(root,{recursive:true,force:true});
  }
});

if(process.platform==='win32')test('owned Windows subprocesses reclaim descendants on exit and timeout while a separate process survives',async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'migration-owned-process-'));
  const foreign=spawn(process.execPath,['-e','setInterval(()=>{},10000)'],{stdio:'ignore',windowsHide:true});
  const foreignPid=foreign.pid;assert.ok(foreignPid);
  const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='ESRCH')return false;throw error;}};
  try{
    for(const scenario of ['root-exit','timeout'] as const)await t.test(scenario,()=>{
      const childScript="process.stdout.write('CHILD_READY\\n');setInterval(()=>{},10000);";
      const script="const{spawn}=require('node:child_process');const p=spawn(process.execPath,['-e',"+JSON.stringify(childScript)+"],{stdio:['ignore','pipe','ignore'],windowsHide:true,detached:true});p.stdout.once('data',()=>{console.log(JSON.stringify({root:process.pid,child:p.pid,child_ready:true}));"+(scenario==='root-exit'?'process.exit(0);':'setInterval(()=>{},10000);')+'});';
      const result=ownedSpawnSync(process.execPath,['-e',script],{cwd:root,encoding:'utf8',windowsHide:true,timeout:scenario==='timeout'?1000:5000});
      const receipt=result.ownership_receipt;assert.ok(receipt);
      const parsed:unknown=JSON.parse(result.stdout),child=record(parsed);assert.equal(typeof child.root,'number');assert.equal(typeof child.child,'number');
      if(typeof child.root!=='number'||typeof child.child!=='number')throw Error('OWNED_PROCESS_ACTUAL_PIDS_REQUIRED');
      assert.equal(child.child_ready,true);
      const start:unknown=JSON.parse(readFileSync(path.join(receipt,'started.json'),'utf8')),end:unknown=JSON.parse(readFileSync(path.join(receipt,'closed.json'),'utf8'));
      const started=record(start),closed=record(end);
      assert.equal(started.root_pid,child.root);assert.equal(started.owner_pid,process.pid);assert.equal(started.root_parent_pid,started.supervisor_pid);
      assert.equal(started.suspended_assigned_before_execution,true);assert.equal(started.verified_member_before_resume,true);
      assert.equal(typeof started.root_created_utc,'string');assert.equal(typeof started.owner_created_utc,'string');
      assert.equal(closed.cleanup_active_processes,0);assert.equal(alive(child.root),false);assert.equal(alive(child.child),false);assert.equal(alive(foreignPid),true);
      if(scenario==='timeout'){assert.ok(result.error&&'code' in result.error);assert.equal(result.error.code,'ETIMEDOUT');}
      else{assert.equal(result.error,undefined);assert.equal(result.status,0);assert.equal(closed.forced_cleanup,true);}
      t.diagnostic(JSON.stringify({scenario,receipt,actual_root_gone:true,actual_descendant_gone:true,separate_process_survived:true}));
    });
  }finally{
    if(foreign.exitCode===null&&foreign.signalCode===null)foreign.kill('SIGTERM');
    await new Promise<void>(resolve=>foreign.exitCode!==null||foreign.signalCode!==null?resolve():foreign.once('close',()=>resolve()));
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-owned-process-'));rmSync(root,{recursive:true,force:true});
  }
});

if(process.platform==='win32')test('owned Windows browser leases preserve a successful launcher handoff until explicit stop',async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'migration-browser-lease-'));
  const receiptFile=path.join(root,'launcher.json');
  const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='ESRCH')return false;throw error;}};
  const childScript="process.stdout.write('CHILD_READY\\n');setInterval(()=>{},10000);";
  const script="const{spawn}=require('node:child_process');const{writeFileSync}=require('node:fs');const p=spawn(process.execPath,['-e',"+JSON.stringify(childScript)+"],{stdio:['ignore','pipe','ignore'],windowsHide:true,detached:true});p.stdout.once('data',()=>{writeFileSync("+JSON.stringify(receiptFile)+",JSON.stringify({root:process.pid,child:p.pid,child_ready:true}));process.exit(0);});";
  const lease=await launchOwnedProcess({executable:process.execPath,args:['-e',script],cwd:root,profile:root});
  try{
    const deadline=performance.now()+10000;
    let observed=false;
    while(performance.now()<deadline){
      if(existsSync(receiptFile)){
        const actual=record(JSON.parse(readFileSync(receiptFile,'utf8')));
        if(typeof actual.root!=='number'||typeof actual.child!=='number')throw Error('BROWSER_LEASE_ACTUAL_PIDS_REQUIRED');
        if(!alive(actual.root)&&alive(actual.child)){
          assert.equal(actual.child_ready,true);assert.equal(actual.root,lease.proof.root_pid);
          assert.equal(existsSync(path.join(lease.receiptDirectory,'closed.json')),false);assert.equal(lease.child.exitCode,null);
          const closed=await lease.close();
          const samples=readFileSync(path.join(lease.receiptDirectory,'members.jsonl'),'utf8').trim().split(/\r?\n/u).map(line=>record(JSON.parse(line)));
          assert.ok(samples.some(sample=>Array.isArray(sample.members)&&sample.members.some(member=>record(member).pid===actual.child&&record(member).job_descendant===true)));
          assert.equal(closed.status,'STOPPED');assert.equal(closed.root_exit_code,0);assert.equal(closed.forced_cleanup,true);assert.equal(closed.cleanup_active_processes,0);
          assert.equal(alive(actual.root),false);assert.equal(alive(actual.child),false);observed=true;
          t.diagnostic(JSON.stringify({receipt:lease.receiptDirectory,launcher_gone:true,owned_descendant_survived_handoff:true,explicit_stop:true,cleanup_active_processes:0}));break;
        }
      }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(observed,true,'BROWSER_LEASE_HANDOFF_NOT_OBSERVED');
  }finally{
    await lease.close();assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-browser-lease-'));rmSync(root,{recursive:true,force:true});
  }
});

test('runtime identity binds every output and source map while preserving the archived C manifest',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'migration-runtime-identity-'));
  try{
    const files=[{path:'code.mjs',bytes:Buffer.from('export const actual=1;\n')},{path:'code.mjs.map',bytes:Buffer.from('{"sources":["../code.mts"]}\n')},{path:'asset.bin',bytes:Buffer.from([0,1,255])}];
    for(const file of files)writeFileSync(path.join(root,file.path),file.bytes);
    const manifest={schema_version:1,status:'STAGED_NOT_ACTIVATED',node_major:24,source:{head:'a'.repeat(40),inputs:[]},
      outputs:files.map(file=>({path:file.path,source:file.path,kind:'RESOURCE',sha256:hash(file.bytes)}))};
    const archived=Buffer.from(JSON.stringify(manifest)+'\n'),file=path.join(root,'build-manifest.json');writeFileSync(file,archived);
    const current=runtimeOutputInventory(root);assert.equal(current.file_count,4);assert.ok(current.files.includes('code.mjs.map'));
    writeFileSync(path.join(root,'code.mjs.map'),'changed');assert.throws(()=>runtimeOutputInventory(root),/MIGRATION_OUTPUT_TAMPERED/u);writeFileSync(path.join(root,'code.mjs.map'),files[1]?.bytes??Buffer.alloc(0));
    writeFileSync(path.join(root,'extra.txt'),'undeclared');assert.throws(()=>runtimeOutputInventory(root),/MIGRATION_UNDECLARED_OUTPUT/u);rmSync(path.join(root,'extra.txt'));
    manifest.source.head='b'.repeat(40);writeFileSync(file,JSON.stringify(manifest));assert.notEqual(runtimeOutputInventory(root).fingerprint,current.fingerprint);
    assert.equal(runtimeOutputInventory(root,archived).fingerprint,current.fingerprint);
    const first=manifest.outputs[0];assert.ok(first);first.source='different.mts';writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>runtimeOutputInventory(root,archived),/MIGRATION_RUNTIME_ARCHIVE_MISMATCH/u);
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-runtime-identity-'));rmSync(root,{recursive:true,force:true});
  }
});

test('successful Git warnings stay captured while nonzero Git commands still fail',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'migration-git-diagnostics-'));
  try{
    execFileSync('git',['init','--quiet',root],{windowsHide:true,stdio:'pipe'});
    writeFileSync(path.join(root,'native.txt'),'synthetic LF\n');writeFileSync(path.join(root,'captured.txt'),'synthetic LF\n');
    const options=['-c','core.autocrlf=true','-c','core.safecrlf=warn','add','--'];
    const native=spawnSync('git',[...options,'native.txt'],{cwd:root,encoding:'utf8',windowsHide:true});
    assert.equal(native.status,0);assert.notEqual(native.stderr.trim(),'','the regression requires a genuine Git diagnostic');
    const module=pathToFileURL(path.join(original,'.build/tools/common.mjs')).href;
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      `import {git} from ${JSON.stringify(module)};git(process.cwd(),${JSON.stringify([...options,'captured.txt'])});console.log('GIT_SUCCEEDED');`],
    {cwd:root,encoding:'utf8',windowsHide:true});
    assert.equal(child.status,0);assert.equal(child.stdout.trim(),'GIT_SUCCEEDED');assert.equal(child.stderr,'');
    assert.ok(runGit(root,['diff','--cached','--name-only']).includes('captured.txt'));
    assert.throws(()=>runGit(root,['not-a-git-command']),error=>error instanceof Error&&'status' in error&&error.status!==0&&'stderr' in error&&typeof error.stderr==='string'&&error.stderr.length>0);
  }finally{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-git-diagnostics-'));
    rmSync(root,{recursive:true,force:true});
  }
});

function scratch(reference = false): string {
  const root = mkdtempSync(path.join(tmpdir(), 'types-migration-test-'));
  execFileSync('git', ['clone', '--quiet', '--no-hardlinks', original, root], { stdio: 'pipe', windowsHide: true });
  if (reference) execFileSync('git', ['checkout', '--quiet', '--detach', '7eefaa99591bfaa2e787701efd315ff701c51f35'], { cwd: root, windowsHide: true });
  // Overlay deletions as well as additions, so uncommitted renames cannot create dual sources.
  if (!reference) { const current = new Set(workspaceFiles(original)); for (const relative of workspaceFiles(root)) if (!current.has(relative)) rmSync(path.join(root, relative)); for (const directory of ['src','scripts']) if (!workspaceFiles(original).some(file=>file.startsWith(directory+'/'))) rmSync(path.join(root,directory),{recursive:true,force:true}); }
  for (const relative of reference ? [] : workspaceFiles(original)) {
    const target = path.join(root, relative); mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(original, relative), target);
  }
  symlinkSync(path.join(original, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  return root;
}
function alter(root: string, relative: string, content: string, fn: () => void): void {
  const file = path.join(root, relative), previous = existsSync(file) ? readFileSync(file) : null;
  mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, content);
  try { fn(); } finally { if (previous) writeFileSync(file, previous); else rmSync(file); }
}

test('T01 build and negative checks run on an owned full clone, never on user source', async t => {
  const root = scratch();
  try {
    const first = build(root), digest = verifyArtifact(root);
    await t.test('WEB01 source identity and hashed browser assets cannot fall back or drift',()=>{
      const pcSources=workspaceFiles(root).filter(file=>file.startsWith('app/pc-admin/'));
      assert.ok(pcSources.length>0);
      assert.deepEqual(first.source.inputs.filter(file=>file.path.startsWith('app/pc-admin/')).map(file=>file.path),pcSources);
      assert.ok(!first.source.inputs.some(file=>file.path.startsWith('web/admin-workbench/')));
      const asset=first.outputs.find(f=>f.kind==='WEB'&&f.path.startsWith('web/admin-workbench/')&&f.path.endsWith('.js'));
      assert.ok(asset,'real frontend output must be in the artifact');
      assert.ok(first.outputs.filter(file=>file.kind==='WEB'&&file.path.startsWith('web/admin-workbench/')).every(file=>file.source==='app/pc-admin/index.html'));
      alter(root,asset.path.replace(/^web\//u,'.build/runtime/web/'),'tampered browser script',()=>assert.throws(()=>verifyArtifact(root),/MIGRATION_OUTPUT_TAMPERED/u));
      const target=path.join(root,'.build/runtime',asset.path),bytes=readFileSync(target);
      rmSync(target);try{assert.throws(()=>verifyArtifact(root));}finally{writeFileSync(target,bytes);}
      const source='app/pc-admin/src/api/client.ts';
      alter(root,source,readFileSync(path.join(root,source),'utf8')+'\n// changed input\n',()=>assert.throws(()=>verifyArtifact(root),/MIGRATION_INPUT_DRIFT/u));
    });
    await t.test('PC source relocation preserves strict checking and complete source coverage',()=>{
      const probe='app/pc-admin/src/migration-layout-probe.ts';
      withWebTypecheckCache(root,()=>{
        alter(root,probe,'export const checked: string = "valid";\n',()=>typecheckWeb(root));
        alter(root,probe,'export const checked: string = 42;\n',()=>assert.throws(()=>typecheckWeb(root),/TS2322/u));
      });
      // Outside tsconfig.include: a valid TS file must still be rejected as unchecked.
      alter(root,'app/pc-admin/migration-layout-probe.ts','export const checked: string = "synthetic";\n',()=>assert.throws(()=>typecheckWeb(root),/WEB01_UNCHECKED_SOURCE/u));
      alter(root,'app/pc-admin/src/unimported-layout-probe.mts','export const checked = "synthetic";\n',()=>assert.throws(()=>program(root,'tsconfig.migration.json'),/MIGRATION_UNCHECKED_TARGET/u));
    });
    await t.test('native backend and shared outputs retain explicit ownership and complete checking',()=>{
      for(const file of ['app/server/src/migration-canary.mts','shared/workbench-search-contracts.mts','app/pc-admin/src/contracts/workbench-reminder-browser-contracts.mts','app/pc-admin/src/realtime/workbench-realtime-client.mts'])assert.ok(first.typed_implementations.includes(file));
      assert.ok(first.outputs.every(file=>!file.path.startsWith('src/')&&!file.path.startsWith('scripts/')));
      for(const file of ['g0-001-test-wss.ps1','p1-012-wecom-burst-ui.ps1','p2-g2-postgres-native.sh'])assert.ok(!first.outputs.some(output=>output.path==='app/server/scripts/'+file));
      alter(root,'app/server/src/unimported-layout-probe.mts','export const checked: string = 42;\n',()=>assert.throws(()=>program(root,'tsconfig.migration.json'),/not assignable/u));
    });
    assert.ok(first.typed_implementations.includes('app/server/src/migration-canary.mts'));
    assert.ok(first.typed_implementations.includes('app/server/src/p2-015-incident-correlation.mts'));
    assert.ok(first.typed_implementations.includes('app/server/src/p2-g2-service-loop-assembly.mts'));
    await t.test('two clean builds produce identical manifests', () => {
      assert.deepEqual(buildSyntaxEvidence(first),{actual_node_checks:first.typed_implementations.length,reused_checks:0,covered_files:first.typed_implementations.length,node_sha256:hash(readFileSync(process.execPath))});
      const second=build(root,{syntaxReference:first});assert.equal(verifyArtifact(root), digest);
      assert.deepEqual(buildSyntaxEvidence(second),{actual_node_checks:0,reused_checks:first.typed_implementations.length,covered_files:first.typed_implementations.length,node_sha256:hash(readFileSync(process.execPath))});
    });
    await t.test('a strict proof replaces only the repeated type check and yields the checked artifact', () => {
      const proof=strictTypeProof(root);
      assert.throws(()=>build(root,{strictReference:{...proof}}),/MIGRATION_STRICT_PROOF_NOT_OWNED/u);
      const proven=build(root,{strictReference:proof});assert.equal(verifyArtifact(root),digest,'emit after the strict proof is byte-identical to the checked emit');
      assert.deepEqual(proven.outputs,first.outputs);
      const source='app/server/src/migration-canary.mts';
      // A type error introduced after the proof changes the source identity, so the build checks again and fails.
      alter(root,source,"export const wrong: number = 'bad';\n",()=>{
        assert.throws(()=>build(root,{strictReference:proof}),/MIGRATION_COMMAND_FAILED/u);
        assert.equal(existsSync(path.join(root,'.build/runtime/build-manifest.json')),false);
      });
      build(root);assert.equal(verifyArtifact(root),digest);
    });
    await t.test('copied files keep their bytes and the B0001 output matches the ordered SQL modules', () => {
      const output = 'database/formal/B0001.sql', manifest = 'database/formal/manifest.json';
      const resources = first.outputs.filter(x => x.kind === 'LEGACY' || x.kind === 'RESOURCE');
      const assembled = resources.filter(f => f.path !== f.source);
      assert.deepEqual(assembled.map(f => [f.kind, f.source, f.path]), [['RESOURCE', manifest, output]]);
      for (const f of resources) {
        if (f.path === output) continue;
        assert.ok(readFileSync(path.join(root, '.build/runtime', f.path)).equals(readFileSync(path.join(root, f.source))), f.path);
      }
      // Independently reconstruct the frozen release, including the single LF between modules.
      const directory = path.join(root, 'database/formal/B0001');
      const parts = readdirSync(directory).sort();
      const expected = Buffer.from(parts.map(name => readFileSync(path.join(directory, name), 'utf8')).join('\n'));
      const actual = readFileSync(path.join(root, '.build/runtime', output));
      assert.equal(hash(expected), '0572c3eb720d2f76b63105a7509ca43746677010cebd3e0a623e93e9037982bf');
      assert.ok(actual.equals(expected), output);
      assert.equal(resources.some(f => f.path.startsWith('database/formal/B0001/')), false);
      alter(root, 'database/formal/B0001/00-namespaces.sql', '-- changed', () =>
        assert.throws(() => resourceBytes(root, manifest, output), /DATABASE_PART_DRIFT/u));
      alter(root, manifest, readFileSync(path.join(root, manifest), 'utf8') + '\n', () =>
        assert.throws(() => resourceBytes(root, manifest, output), /DATABASE_MANIFEST_DRIFT/u));
    });
    for (const relative of ['app/server/src/migration-canary.mts', 'tsconfig.base.json', 'package-lock.json', 'plans/testing-policy.json', '.github/actions/pr-check/action.yml']) {
      await t.test('input drift is rejected: ' + relative, () => {
        alter(root, relative, readFileSync(path.join(root, relative), 'utf8') + '\n', () => assert.throws(() => verifyArtifact(root), /MIGRATION_INPUT_DRIFT/u));
      });
    }
    for (const relative of ['app/server/src/migration-canary.mjs', 'app/server/src/p2-015-decision-store.mjs', 'contracts/conversation_thread.schema.json', 'database/formal/B0001.sql']) {
      await t.test('artifact tampering is rejected: ' + relative, () => {
        alter(root, '.build/runtime/' + relative, '// changed', () => assert.throws(() => verifyArtifact(root), /MIGRATION_OUTPUT_TAMPERED/u));
      });
    }
    await t.test('manifest tampering is rejected by an outer digest', () => {
      alter(root, '.build/runtime/build-manifest.json', '{}', () => assert.throws(() => verifyArtifact(root), /MIGRATION_MANIFEST_TAMPERED/u));
    });
    await t.test('unexpected files, including env files, cannot hide in the artifact', () => {
      alter(root, '.build/runtime/.env', 'SYNTHETIC_ONLY=1', () => assert.throws(() => verifyArtifact(root), /MIGRATION_UNDECLARED_OUTPUT/u));
    });
    await t.test('omitting a root target is rejected even when transitively imported', () => {
      const relative = 'tsconfig.migration.json';
      const config: unknown = JSON.parse(readFileSync(path.join(root, relative), 'utf8'));
      assert.ok(config && typeof config === 'object');
      alter(root, relative, JSON.stringify({ ...config, include: ['tests/migration-canary.test.mts'] }), () => assert.throws(() => program(root, relative), /MIGRATION_UNCHECKED_TARGET/u));
    });
    await t.test('new untyped production is rejected even if a current inventory edit calls it legacy', () => {
      for (const relative of ['app/server/src/new-service.mjs', 'app/server/scripts/new-service.mjs', 'app/server/src/new-service.js', 'app/server/src/new-service.cjs']) {
        alter(root, relative, 'export const untyped = true;', () => {
          assert.throws(() => program(root, 'tsconfig.migration.json'), /MIGRATION_NEW_UNTYPED_PRODUCTION/u);
          alter(root, 'plans/typescript-migration/scope.json', '{}', () => assert.throws(() => build(root), /MIGRATION_NEW_UNTYPED_PRODUCTION/u));
          assert.equal(existsSync(path.join(root, '.build/artifact-proof.json')), false);
        });
      }
    });
    await t.test('a committed MTS migration cannot be silently restored as grandfathered MJS', () => {
      const retiredRoot = scratch(true);
      try {
        const js = path.join(retiredRoot, 'src/g0-002-sdk-lifecycle.mjs');
        const typed = path.join(retiredRoot, 'src/g0-002-sdk-lifecycle.mts');
        const originalBytes = readFileSync(js);
        rmSync(js); writeFileSync(typed, originalBytes);
        execFileSync('git', ['add', 'src/g0-002-sdk-lifecycle.mjs', 'src/g0-002-sdk-lifecycle.mts'], { cwd: retiredRoot });
        execFileSync('git', ['-c', 'user.name=Migration test fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Synthetic fixture: record typed migration'], { cwd: retiredRoot });
        rmSync(typed); writeFileSync(js, originalBytes);
        assert.throws(() => program(retiredRoot, 'tsconfig.migration.json'), /MIGRATION_RETIRED_LEGACY/u);
        assert.throws(() => build(retiredRoot), /MIGRATION_RETIRED_LEGACY/u);
      } finally { rmSync(retiredRoot, { recursive: true, force: true }); }
    });
    await t.test('parentheses, satisfies and angle assertions cannot disguise double casts', () => {
      for (const expression of ['value as unknown as string', '(value as unknown) as string', '(((value as unknown))) as string',
        '(value as unknown satisfies unknown) as string', '<string>(<unknown>value)']) {
        alter(root, 'app/server/src/assertion-negative.mts', 'const value = 1; export const result = ' + expression + ';', () => {
          assert.throws(() => program(root, 'tsconfig.migration.json'), /MIGRATION_TYPE_ESCAPE/u);
        });
      }
    });
    await t.test('new JavaScript tools are not grandfathered by a directory', () => {
      for (const relative of ['tools/helper.mjs', '.github/review/helper.mjs', 'tools/ts-migration/helper.js']) {
        alter(root, relative, 'export const unchecked = 1;', () => {
          assert.throws(() => program(root, 'tsconfig.tools.json'), /MIGRATION_NEW_UNTYPED_TOOL/u);
          assert.throws(() => build(root), /MIGRATION_NEW_UNTYPED_TOOL/u);
        });
      }
    });
    await t.test('local declarations cannot hide any or a suppressed error', () => {
      for (const [relative, content] of [
        ['app/server/src/declaration-negative.d.mts', 'export const unchecked: any;'],
        ['app/server/src/declaration-negative.d.mts', '// @ts-ignore\nexport const invalid: MissingType;'],
        ['app/server/src/declaration-negative.d.ts', 'export const unchecked: any;'],
        ['contracts/declaration-negative.d.cts', 'export const unchecked: any;'],
        ['contracts/declaration-negative.d.cts', '// @ts-ignore\nexport const invalid: MissingType;'],
      ]) {
        if (!relative || !content) throw new Error('invalid negative fixture');
        alter(root, relative, content, () => {
          const specifier = relative.endsWith('.d.cts') ? '../../../contracts/declaration-negative.cjs' : relative.endsWith('.d.mts') ? './declaration-negative.mjs' : './declaration-negative.js';
          alter(root, 'app/server/src/declaration-negative-consumer.mts', `import { ${content.includes('unchecked') ? 'unchecked' : 'invalid'} } from '${specifier}';`, () => {
            assert.throws(() => program(root, 'tsconfig.migration.json'), /MIGRATION_TYPE_(?:ESCAPE|SUPPRESSION)/u);
          });
        });
      }
    });
    await t.test('expect-error requires substantive explanation rather than padding', () => {
      for (const reason of ['        ', '\t\t\t\t\t\t\t\t', '********']) {
        alter(root, 'tests/types/padding-negative.mts', `// @ts-expect-error -- ${reason}\nconst rejected: number = 'wrong';`, () => {
          assert.throws(() => program(root, 'tsconfig.type-tests.json'), /MIGRATION_TYPE_SUPPRESSION/u);
        });
      }
    });
    await t.test('same logical MJS and MTS are rejected and stale success is removed', () => {
      alter(root, 'app/server/src/g0-002-sdk-lifecycle.mts', 'export const duplicate = true;', () => {
        assert.throws(() => build(root), /MIGRATION_DUPLICATE_LOGICAL_SOURCE/u);
        assert.equal(existsSync(path.join(root, '.build/artifact-proof.json')), false);
        assert.equal(existsSync(path.join(root, '.build/runtime/build-manifest.json')), false);
      });
    });
    await t.test('missing required resources fail without source fallback', () => {
      const resource = path.join(root, 'contracts/conversation_thread.schema.json'), content = readFileSync(resource);
      rmSync(resource);
      try { assert.throws(() => build(root)); assert.equal(existsSync(path.join(root, '.build/artifact-proof.json')), false); }
      finally { writeFileSync(resource, content); }
    });
    await t.test('compile failure leaves no previously successful artifact', () => {
      assert.throws(()=>build(root,{syntaxReference:{...first}}),/MIGRATION_SYNTAX_PROOF_NOT_OWNED/u);
      assert.equal(existsSync(path.join(root,'.build/artifact-proof.json')),false);
      const source='app/server/src/migration-canary.mts';
      alter(root,source,readFileSync(path.join(root,source),'utf8')+'\n// A changed controlled input cannot borrow the prior syntax proof.\n',()=>{
        const changed=build(root,{syntaxReference:first});const proof=buildSyntaxEvidence(changed);
        assert.equal(proof.actual_node_checks,changed.typed_implementations.length);assert.equal(proof.reused_checks,0);
        alter(root,source,"export const wrong: number = 'bad';",()=>{
          assert.throws(() => build(root)); assert.equal(existsSync(path.join(root, '.build/runtime/build-manifest.json')), false);
        });
      });
    });
    await t.test('disabled strictness and unsafe emit directories are rejected', () => {
      for (const override of [{ strict: false }, { strictNullChecks: false }, { noCheck: true }, { outDir: './src' }]) {
        const relative = 'tsconfig.migration.json';
        alter(root, relative, JSON.stringify({ extends: './tsconfig.base.json', compilerOptions: { rootDir: '.', outDir: './.build/emit', allowJs: true, ...override }, include: ['app/server/src/**/*.mts', 'tests/migration-canary.test.mts'] }), () => assert.throws(() => program(root, relative), /MIGRATION_/u));
      }
    });
    await t.test('tooling never recursively removes an unowned build directory', () => {
      const marker = path.join(root, '.build/.migration-owner'), content = readFileSync(marker);
      writeFileSync(marker, 'not this project');
      try { assert.throws(() => cleanGenerated(root, 'runtime'), /MIGRATION_UNOWNED_BUILD_ROOT/u); }
      finally { writeFileSync(marker, content); }
    });
    await t.test('a symlink build root is rejected without deleting its destination', () => {
      const other = mkdtempSync(path.join(tmpdir(), 'types-owned-link-'));
      const linkRoot = mkdtempSync(path.join(tmpdir(), 'types-link-root-'));
      try {
        writeFileSync(path.join(other, 'keep'), 'keep');
        symlinkSync(other, path.join(linkRoot, '.build'), process.platform === 'win32' ? 'junction' : 'dir');
        assert.throws(() => controlledBuildRoot(linkRoot), /MIGRATION_UNSAFE_BUILD_ROOT/u);
        assert.equal(readFileSync(path.join(other, 'keep'), 'utf8'), 'keep');
      } finally { rmSync(linkRoot, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
    });
    await t.test('the real tsc CLI rejects a wrong call and accepts its corrected form', () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'types-negative-cli-'));
      try {
        const file = path.join(dir, 'negative.mts');
        for (const bad of [true, false]) {
          writeFileSync(file, `import { canary } from '${path.join(root, 'app/server/src/migration-canary.mjs').replaceAll('\\', '/')}';\ncanary({ label: 'cli', sequence: ${bad ? "'wrong'" : '1'} });`);
          const result = spawnSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--types', 'node', '--typeRoots', path.join(root, 'node_modules/@types'), file], { cwd: root, encoding: 'utf8', windowsHide: true });
          assert.equal(result.error, undefined);
          if (bad) { assert.notEqual(result.status, 0); assert.match(result.stdout, /TS2322/u); }
          else assert.equal(result.status, 0, result.stdout);
        }
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ARCH-006 CLI rejects content changes within an already reviewed path', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'arch006-content-regression-'));
  try {
    execFileSync('git', ['clone', '--quiet', '--no-hardlinks', original, root], { windowsHide: true, stdio: 'pipe' });
    execFileSync('git', ['checkout', '--quiet', '--detach', '1911d364e48530683032f8856c41678c80f69dc9'], { cwd: root, windowsHide: true });
    const base = '87de2bc9e8835882cd390b024a04e2865cd367f9';
    execFileSync('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root, windowsHide: true });
    const report = mkdtempSync(path.join(tmpdir(), 'arch006-logs-'));
    const scope = '- valid pinned local self-service successor scope\n';
    const evidence = '- historical Evidence is immutable; authorized current reports require exact snapshots and current READY proof\n';
    writeFileSync(path.join(report, 'base-arch006.txt'), 'ARCH-006 validation failed with 2 error(s):\n' + scope + evidence);
    writeFileSync(path.join(report, 'current-arch006.txt'), 'ARCH-006 validation failed with 3 error(s):\n- no forbidden Runtime Migration web archive or secret path changed\n' + scope + evidence);
    const run = (expectedBase: string | undefined = base) => spawnSync(process.execPath, [path.join(original, '.build/tools/arch006-baseline.mjs'), report], {
      cwd: root, env: { ...process.env, EXPECTED_BASE: expectedBase }, encoding: 'utf8', windowsHide: true,
    });
    const accepted = run();
    assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
    assert.match(accepted.stdout, /ARCH006_KNOWN_BASELINE_NOT_READY/u);
    assert.notEqual(run('1911d364e48530683032f8856c41678c80f69dc9').status, 0, 'a different PR base requires its own review');
    assert.notEqual(run('').status, 0, 'the PR-event base is mandatory');
    const currentLog = path.join(report, 'current-arch006.txt');
    const originalLog = readFileSync(currentLog, 'utf8');
    writeFileSync(currentLog, originalLog + '- unexpected failure\n');
    assert.match(run().stderr, /ARCH006_CURRENT_REJECTION_DRIFT/u);
    writeFileSync(currentLog, 'ARCH-006 rule-first service loop validation passed (1 checks).\n');
    assert.notEqual(run().status, 0, 'a readiness PASS cannot be classified as known non-readiness');
    writeFileSync(currentLog, originalLog);
    writeFileSync(path.join(root, 'README.md'), readFileSync(path.join(root, 'README.md'), 'utf8') + '\nSynthetic documentation successor.\n');
    execFileSync('git', ['add', 'README.md'], { cwd: root, windowsHide: true });
    execFileSync('git', ['-c', 'user.name=Migration test fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Synthetic documentation successor'], { cwd: root, windowsHide: true });
    assert.equal(run().status, 0, 'documentation-only successors retain the reviewed runtime content');
    execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: root, windowsHide: true });
    assert.equal(run().status, 0, 'a moving origin/main must not change the PR-event comparison');
    writeFileSync(path.join(report, 'current-arch006.txt'), readFileSync(path.join(report, 'base-arch006.txt')));
    assert.equal(run().status, 0, 'the original two-error rejection can also be retained');
    const file = path.join(root, 'src/p1-001-pilot-foundation.mts');
    writeFileSync(file, readFileSync(file, 'utf8') + "\nthrow new Error('SYNTHETIC_RUNTIME_REGRESSION');\n");
    assert.notEqual(run().status, 0, 'uncommitted runtime content cannot borrow the clean HEAD fingerprint');
    execFileSync('git', ['add', 'src/p1-001-pilot-foundation.mts'], { cwd: root, windowsHide: true });
    execFileSync('git', ['-c', 'user.name=Migration test fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Synthetic same-path runtime regression'], { cwd: root, windowsHide: true });
    const rejected = run();
    assert.notEqual(rejected.status, 0, 'a same-path production mutation must not share the reviewed exception');
    assert.match(rejected.stdout + rejected.stderr, /ARCH006_REVIEWED_RUNTIME_DELTA_DRIFT/u);
    execFileSync('git', ['checkout', '--quiet', '--detach', '1911d364e48530683032f8856c41678c80f69dc9'], { cwd: root, windowsHide: true });
    assert.equal(run().status, 0);
    if (process.platform !== 'win32') chmodSync(file, 0o755);
    execFileSync('git', ['update-index', '--chmod=+x', 'src/p1-001-pilot-foundation.mts'], { cwd: root, windowsHide: true });
    execFileSync('git', ['-c', 'user.name=Migration test fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Synthetic runtime mode regression'], { cwd: root, windowsHide: true });
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: GIT_MAX_BUFFER }).trim(), '', 'the mode regression must be a clean committed object');
    assert.match(run().stderr, /ARCH006_REVIEWED_RUNTIME_DELTA_DRIFT/u);
    execFileSync('git', ['checkout', '--quiet', '--detach', '1911d364e48530683032f8856c41678c80f69dc9'], { cwd: root, windowsHide: true });
    for (const relative of ['database/migrations/999_synthetic.sql', 'evidence/synthetic-rewrite.json']) {
      writeFileSync(path.join(root, relative), 'synthetic only\n');
      execFileSync('git', ['add', relative], { cwd: root, windowsHide: true });
      execFileSync('git', ['-c', 'user.name=Migration test fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Synthetic out-of-scope regression'], { cwd: root, windowsHide: true });
      assert.match(run().stderr, /ARCH006_REVIEWED_RUNTIME_DELTA_DRIFT/u);
      execFileSync('git', ['checkout', '--quiet', '--detach', '1911d364e48530683032f8856c41678c80f69dc9'], { cwd: root, windowsHide: true });
    }
    rmSync(report, { recursive: true, force: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('bounded native syntax jobs parse every emitted file without executing code',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'migration-syntax-check-'));
 try{
  const output=path.join(root,'.build/runtime');mkdirSync(output,{recursive:true});
  const files=['one.mjs','two.mjs','three.mjs'].map(name=>path.join(output,name));
  for(const file of files)writeFileSync(file,"throw new Error('PARSE_ONLY_MUST_NOT_EXECUTE'); export const value=1;\n");
  const state=await checkCompiledSyntax(root,files);
  assert.deepEqual(state,{started:3,checked:3,active:0,max_active:2});
  assert.ok(files[0]);writeFileSync(files[0],"export const =1;\n");
  await assert.rejects(checkCompiledSyntax(root,files),error=>{
   assert.ok(error instanceof Error);assert.match(error.message,/MIGRATION_COMMAND_FAILED/u);
   assert.ok('syntax_state' in error);const state=error.syntax_state;
   assert.ok(state!==null&&typeof state==='object'&&'active' in state&&'max_active' in state);
   assert.equal(state.active,0);assert.equal(state.max_active,2);return true;
  });
 }finally{assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-syntax-check-'));rmSync(root,{recursive:true,force:true});}
});


test('compile-only observer boundary keeps actual execution coverage and native checks',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'migration-coverage-boundary-')),prior=process.env.NODE_V8_COVERAGE;
 try{
  const coverage=path.join(root,'coverage'),file=path.join(root,'real.mjs');mkdirSync(coverage);
  writeFileSync(file,"export const value=1;\n");process.env.NODE_V8_COVERAGE=coverage;
  runNode(root,['--check',file]);assert.deepEqual(readdirSync(coverage).filter(name=>name.endsWith('.json')),[]);
  writeFileSync(file,"export const =1;\n");assert.throws(()=>runNode(root,['--check',file]),/MIGRATION_COMMAND_FAILED/u);
  assert.deepEqual(readdirSync(coverage).filter(name=>name.endsWith('.json')),[]);
  writeFileSync(file,"export const value=1;\n");runNode(root,[file]);assert.ok(readdirSync(coverage).filter(name=>name.endsWith('.json')).length>0);
 }finally{
  if(prior===undefined)delete process.env.NODE_V8_COVERAGE;else process.env.NODE_V8_COVERAGE=prior;
  assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-coverage-boundary-'));rmSync(root,{recursive:true,force:true});
 }
});


test('direct syntax API excludes parse coverage and preserves actual execution coverage',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'migration-direct-syntax-coverage-')),prior=process.env.NODE_V8_COVERAGE;
 try{
  const output=path.join(root,'.build/runtime'),coverage=path.join(root,'coverage');mkdirSync(output,{recursive:true});mkdirSync(coverage);
  const files=['one.mjs','two.mjs','three.mjs'].map(name=>path.join(output,name));
  for(const file of files)writeFileSync(file,"throw new Error('DIRECT_PARSE_MUST_NOT_EXECUTE'); export const value=1;\n");
  process.env.NODE_V8_COVERAGE=coverage;
  const state=await checkCompiledSyntax(root,files);assert.deepEqual(state,{started:3,checked:3,active:0,max_active:2});
  assert.deepEqual(readdirSync(coverage).filter(name=>name.endsWith('.json')),[]);
  assert.equal(process.env.NODE_V8_COVERAGE,coverage,'the parent observer must remain enabled');
  assert.ok(files[0]);writeFileSync(files[0],"export const =1;\n");
  await assert.rejects(checkCompiledSyntax(root,files),error=>{
   assert.ok(error instanceof Error);assert.match(error.message,/MIGRATION_COMMAND_FAILED/u);
   assert.ok('syntax_state' in error);const state=error.syntax_state;
   assert.ok(state!==null&&typeof state==='object'&&'active' in state&&'max_active' in state);
   assert.equal(state.active,0);assert.equal(state.max_active,2);return true;
  });
  assert.deepEqual(readdirSync(coverage).filter(name=>name.endsWith('.json')),[]);
  const real=path.join(output,'actual.mjs');writeFileSync(real,"export const value=1;\n");runNode(root,[real]);
  assert.ok(readdirSync(coverage).filter(name=>name.endsWith('.json')).length>0,'actual execution must still be observed');
 }finally{
  if(prior===undefined)delete process.env.NODE_V8_COVERAGE;else process.env.NODE_V8_COVERAGE=prior;
  assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.ok(path.basename(root).startsWith('migration-direct-syntax-coverage-'));rmSync(root,{recursive:true,force:true});
 }
});


test('desktop login environment finalizer binds one identity payload and rejects missing extra sidecar or drifted assets',()=>{
 const parent=realpathSync(tmpdir()),root=mkdtempSync(path.join(parent,'login-env-'));
 const sourceRelative='app/pc-admin/src/login/assets',source=path.join(root,sourceRelative);
 const asset='assets/login-environment-v1-Fixture.pmrem',payloadName='login-environment-v1.pmrem',metadataName='login-environment-v1.manifest.json';
 const expectedHash='dfe29d470a36a2cb171559d79437ad2ab95478d7a94a42037188c6f0005bec3b';
 const sourcePayload=path.join(original,sourceRelative,payloadName),sourceMetadata=path.join(original,sourceRelative,metadataName);
 const metadataFile=path.join(source,metadataName);
 const fixture=(name:string)=>{
  const output=path.join(root,name);mkdirSync(path.join(output,'.vite'),{recursive:true});mkdirSync(path.join(output,'assets'));
  copyFileSync(sourceMetadata,metadataFile);copyFileSync(path.join(source,payloadName),path.join(output,asset));
  writeFileSync(path.join(output,'assets/login-Fixture.js'),'export const loginFixture=true;\n');
  writeFileSync(path.join(output,'.vite/manifest.json'),JSON.stringify({'src/login/main.ts':{file:'assets/login-Fixture.js',isEntry:true,assets:[asset]}})+'\n');
  return output;
 };
 const changeMetadata=(change:(metadata:Record<string,unknown>)=>void)=>{
  const parsed:unknown=JSON.parse(readFileSync(metadataFile,'utf8')),metadata=record(parsed);change(metadata);writeFileSync(metadataFile,JSON.stringify(metadata)+'\n');
 };
 try{
  mkdirSync(source,{recursive:true});copyFileSync(path.join(original,'package-lock.json'),path.join(root,'package-lock.json'));copyFileSync(sourcePayload,path.join(source,payloadName));
  const payload=readFileSync(path.join(source,payloadName));assert.equal(payload.length,880178);assert.equal(hash(payload),expectedHash);
  const output=fixture('valid');finalizeDesktopLogin(root,output);
  assert.equal(hash(readFileSync(path.join(output,asset))),expectedHash);
  const parsed:unknown=JSON.parse(readFileSync(path.join(output,'.vite/manifest.json'),'utf8'));
  const representations=record(record(parsed)['src/login/main.ts']).loginRepresentations;
  assert.ok(Array.isArray(representations));const entries=representations.map((entry:unknown)=>record(entry));
  assert.deepEqual(entries.filter(entry=>entry.source===asset),[{file:asset,source:asset,encoding:'identity',bytes:880178,sha256:expectedHash}]);
  assert.deepEqual(entries.filter(entry=>entry.source==='assets/login-Fixture.js').map(entry=>entry.encoding).sort(),['br','gzip','identity']);
  assert.deepEqual(readdirSync(path.join(output,'assets')).sort(),[asset.slice(7),'login-Fixture.js','login-Fixture.js.br','login-Fixture.js.gz'].sort());
  let totalBytes=0;for(const entry of entries){const bytes=entry.bytes;assert.ok(typeof bytes==='number'&&bytes>=0&&bytes<=4*1024*1024);totalBytes+=bytes;}assert.ok(totalBytes<=16*1024*1024);
  const cases:ReadonlyArray<{name:string;mutate:(output:string)=>void;error:RegExp}>=[
   {name:'missing',mutate:out=>rmSync(path.join(out,asset)),error:/^DESKTOP_LOGIN_ENVIRONMENT_MISSING$/u},
   {name:'extra',mutate:out=>copyFileSync(path.join(source,payloadName),path.join(out,'assets/login-environment-v1-Extra.pmrem')),error:/^DESKTOP_LOGIN_ENVIRONMENT_LIMIT$/u},
   {name:'sidecar',mutate:out=>writeFileSync(path.join(out,asset+'.gz'),'unexpected sidecar'),error:/^DESKTOP_LOGIN_BUILD_OUTPUT_INVALID$/u},
   {name:'bytes',mutate:out=>{const damaged=Buffer.from(payload);damaged.writeUInt8(damaged.readUInt8(0)^1,0);writeFileSync(path.join(out,asset),damaged);},error:/^DESKTOP_LOGIN_ENVIRONMENT_PAYLOAD_DRIFT$/u},
   {name:'metadata',mutate:()=>changeMetadata(metadata=>{record(metadata.decoded).width=1;}),error:/^DESKTOP_LOGIN_ENVIRONMENT_METADATA_INVALID$/u},
   {name:'version',mutate:()=>changeMetadata(metadata=>{metadata.version=2;}),error:/^DESKTOP_LOGIN_ENVIRONMENT_REBAKE_REQUIRED$/u},
   {name:'three',mutate:()=>changeMetadata(metadata=>{record(metadata.engine).version='0.186.2';}),error:/^DESKTOP_LOGIN_ENVIRONMENT_REBAKE_REQUIRED$/u},
   {name:'recipe',mutate:()=>changeMetadata(metadata=>{record(metadata.generator).buildEnvironmentBodySha256='0'.repeat(64);}),error:/^DESKTOP_LOGIN_ENVIRONMENT_REBAKE_REQUIRED$/u}
  ];
  for(const scenario of cases){const out=fixture(scenario.name);scenario.mutate(out);assert.throws(()=>finalizeDesktopLogin(root,out),error=>error instanceof Error&&scenario.error.test(error.message),scenario.name);}
 }finally{
  assert.equal(path.dirname(root),parent);assert.ok(path.basename(root).startsWith('login-env-'));
  // Refuse cleanup if this owned tree acquired any symlink/junction or escaped its canonical parent.
  const inspect=(directory:string):void=>{
   assert.equal(lstatSync(directory).isSymbolicLink(),false);assert.equal(realpathSync(directory),path.resolve(directory));
   for(const name of readdirSync(directory)){const file=path.join(directory,name),stat=lstatSync(file);assert.equal(stat.isSymbolicLink(),false);if(stat.isDirectory())inspect(file);else assert.ok(stat.isFile());}
  };
  inspect(root);rmSync(root,{recursive:true,force:true});
 }
});


test('desktop login preparation plugin locks vendor inputs and prepares cached pipelines without a frame',{timeout:240_000},async t=>{
 const parent=path.resolve(original,'.local/electron/temp');mkdirSync(parent,{recursive:true});
 const scratch=mkdtempSync(path.join(parent,'migration-login-prepare-')),emit=path.join(scratch,'emit');
 try{
  mkdirSync(emit);writeFileSync(path.join(emit,'package.json'),'{"type":"module"}');
  const project=path.join(original,'app/pc-admin'),pluginSource=path.join(project,'desktop-login-prepare-plugin.ts');
  runNode(original,['node_modules/typescript/bin/tsc','--strict','--noEmitOnError','--target','ES2022','--module','ESNext','--moduleResolution','Bundler','--esModuleInterop','--types','node','--rootDir',project,'--outDir',emit,pluginSource]);
  const compiled=record(await import(pathToFileURL(path.join(emit,'desktop-login-prepare-plugin.js')).href));
  const verifySource=compiled.verifyDesktopLoginPrepareSource,transformSource=compiled.transformDesktopLoginPrepareCore,pluginFactory=compiled.desktopLoginPreparePlugin;
  assert.ok(typeof verifySource==='function');assert.ok(typeof transformSource==='function');assert.ok(typeof pluginFactory==='function');
  const verifyDesktopLoginPrepareSource=(version:string,core:string,std:string):void=>{Reflect.apply(verifySource,null,[version,core,std]);};
  const transformDesktopLoginPrepareCore=(core:string):string=>{const value:unknown=Reflect.apply(transformSource,null,[core]);assert.ok(typeof value==='string');return value;};
  const desktopLoginPreparePlugin=()=>{const value:unknown=Reflect.apply(pluginFactory,null,[]);return record(value);};
const require=createRequire(path.join(original,'package.json')),coreFile=realpathSync(require.resolve('shaders/core'));
const source=readFileSync(coreFile,'utf8'),std=readFileSync(path.join(path.dirname(coreFile),'std-Bc4WfKLW.js'),'utf8');
const checks:string[]=[];const check=(name:string,run:()=>void)=>{run();checks.push(name);};
check('locked-4.0.5-source',()=>verifyDesktopLoginPrepareSource('4.0.5',source,std));
check('reject-version-drift',()=>assert.throws(()=>verifyDesktopLoginPrepareSource('4.0.7',source,std),/version/));
check('reject-core-byte-drift',()=>assert.throws(()=>verifyDesktopLoginPrepareSource('4.0.5',source+' ',std),/core-sha256/));
check('reject-std-byte-drift',()=>assert.throws(()=>verifyDesktopLoginPrepareSource('4.0.5',source,std+' '),/std-sha256/));
const patched=transformDesktopLoginPrepareCore(source);
check('reject-second-application',()=>assert.throws(()=>transformDesktopLoginPrepareCore(patched),/transform-core-sha256/));
function hook(plugin:unknown,key:string,args:unknown[]=[]):unknown{
  assert.ok(plugin!==null&&typeof plugin==='object');const method:unknown=Reflect.get(plugin,key);
  assert.ok(typeof method==='function');return Reflect.apply(method,{},args);
}
const plugin=desktopLoginPreparePlugin();
check('only-build-pre-plugin',()=>{assert.equal(plugin.apply,'build');assert.equal(plugin.enforce,'pre');});
const loginEntry=path.join(original,'app/pc-admin/src/login/main.ts');
const loginRoot=path.resolve(path.dirname(loginEntry),'../..');
check('reject-wrong-entry',()=>assert.throws(()=>hook(plugin,'configResolved',[{root:loginRoot,build:{rolldownOptions:{input:'/other/main.ts'}}}]),/entry/));
check('accept-exact-login-entry',()=>hook(plugin,'configResolved',[{root:loginRoot,build:{rolldownOptions:{input:loginEntry}}}]));
hook(plugin,'buildStart');
check('ignore-other-modules',()=>assert.equal(hook(plugin,'transform',['unrelated source','/other/module.js']),null));
check('missing-transform-rejects-build',()=>assert.throws(()=>hook(plugin,'generateBundle'),/missing-transform/));
const transformed:unknown=hook(plugin,'transform',[source,coreFile]);
assert.ok(transformed!==null&&typeof transformed==='object'&&'code'in transformed);assert.equal(transformed.code,patched);
check('duplicate-transform-rejects-build',()=>assert.throws(()=>hook(plugin,'transform',[source,coreFile]),/duplicate-transform/));
hook(plugin,'buildStart');hook(plugin,'transform',[source,coreFile]);hook(plugin,'generateBundle');checks.push('one-transform-allows-build');

const parsed=ts.createSourceFile('patched-core.js',patched,ts.ScriptTarget.ESNext,true,ts.ScriptKind.JS);
function find(node:ts.Node,predicate:(candidate:ts.Node)=>boolean):ts.Node|undefined{
  if(predicate(node))return node;let result:ts.Node|undefined;ts.forEachChild(node,child=>{if(!result)result=find(child,predicate);});return result;
}
const managerNode=find(parsed,node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createPassManager');assert.ok(managerNode&&ts.isFunctionDeclaration(managerNode));
const prepareNode=find(parsed,node=>ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='desktopLoginPrepareAsync');assert.ok(prepareNode&&ts.isVariableDeclaration(prepareNode)&&prepareNode.initializer);
const rendererPrepare=prepareNode.initializer.getText(parsed);
check('prepare-does-not-enter-frame-path',()=>assert.ok(!/renderFrame|markReady|recordFrame|afterRender|beforeRender|noteRenderFailure|lastRenderTime|updateAnimatedTime/.test(rendererPrepare)));
const originalParsed=ts.createSourceFile('original.js',source,ts.ScriptTarget.ESNext,true,ts.ScriptKind.JS);
for(const name of ['renderFrameInternal','noteRenderFailure']){
  const declaration=(file:ts.SourceFile)=>find(file,node=>ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===name);
  const before=declaration(originalParsed),after=declaration(parsed);assert.ok(before&&after);
  check('original-'+name+'-byte-identical',()=>assert.equal(after.getText(parsed),before.getText(originalParsed)));
}
function deferred(){let resolve:()=>void=()=>{},reject:(error:unknown)=>void=()=>{};const promise=new Promise<void>((ok,bad)=>{resolve=ok;reject=bad;});return {promise,resolve,reject};}
const pipelines:{initCalls:number;drawCalls:number;job:ReturnType<typeof deferred>}[]=[];
const effects={draws:0,dispatch:0,logs:0,binds:0,builds:0,ready:0,after:0,frames:0};
const root={device:{limits:{maxSampledTexturesPerShaderStage:16}},createBindGroup:()=>({}),createRenderPipeline:()=>{
  const state={initCalls:0,drawCalls:0,job:deferred()};pipelines.push(state);let ready=false;
  const pipeline={initAsync(){state.initCalls++;return state.job.promise.then(()=>{ready=true;});},with(){return pipeline;},withColorAttachment(){return pipeline;},draw(){assert.ok(ready);state.drawCalls++;effects.draws++;}};return pipeline;
},unwrap:()=>({createView:()=>({})})};
const createManager:unknown=runInNewContext('('+managerNode.getText(parsed)+')',{preferredCanvasFormat:()=> 'rgba8unorm',fullScreenTriangle:{},SHARED_SAMPLER_LAYOUT:{},debugWarn:()=>{effects.logs++;},debugError:()=>{effects.logs++;}});
assert.ok(typeof createManager==='function');
const textureManager={samplers:{},createRenderTexture:()=>({texture:{},resize:()=>false,destroy:()=>{}})},dispatcher={dispatch:()=>{effects.dispatch++;}};
const manager:unknown=Reflect.apply(createManager,null,[root,{textureManager,dispatcher}]);
assert.ok(manager!==null&&typeof manager==='object');
const call=(target:object,key:string,args:unknown[]=[]):unknown=>{const method:unknown=Reflect.get(target,key);assert.ok(typeof method==='function');return Reflect.apply(method,target,args);};
const fragment={reads:[],externalReads:[],entry:{}};
const ir={textures:[],externalTextures:[],computeSteps:[],rttPasses:[],finalPass:fragment};
call(manager,'setComposition',[ir,{}, {width:750,height:733}]);assert.equal(pipelines.length,1);assert.equal(effects.draws,0);
const composition={passManager:manager};const cache=new Map<string,typeof composition>();
const context:Record<string,unknown>={failureReason:null,canRender:()=>true,structuralDirty:true,desiredHash:null,computeStructuralHash:()=> 'same-composition',
  authorError:()=>{effects.logs++;},
  pipelineCache:{getOrBuild:(hash:string,build:()=>typeof composition)=>{let entry=cache.get(hash);if(!entry){entry=build();cache.set(hash,entry);}return entry;}},
  buildComposition:()=>{effects.builds++;return composition;},bindComposition:(value:unknown)=>{assert.equal(value,composition);effects.binds++;}};
const prepare:unknown=runInNewContext('('+rendererPrepare+')',context);assert.ok(typeof prepare==='function');
let completed=false;const pending=Promise.resolve(Reflect.apply(prepare,null,[])).then(()=>{completed=true;});
await Promise.resolve();assert.equal(completed,false);assert.equal(pipelines[0]?.initCalls,1);assert.equal(effects.draws,0);assert.equal(effects.logs,0);assert.equal(effects.ready,0);assert.equal(effects.frames,0);
checks.push('same-existing-pipeline-async-only','pending-prepare-no-submit-ready-error-or-frame');
pipelines[0]?.job.resolve();await pending;assert.equal(completed,true);assert.equal(effects.builds,1);assert.equal(effects.binds,1);
call(manager,'render',[{},{}]);effects.ready++;effects.after++;assert.equal(effects.draws,1);assert.equal(effects.logs,0);checks.push('first-real-draw-after-prepare','no-normal-startup-pending-error');
await Reflect.apply(prepare,null,[]);assert.equal(effects.builds,1);assert.equal(pipelines.length,1);checks.push('same-cache-and-pipeline-reused');
const second:unknown=Reflect.apply(createManager,null,[root,{textureManager,dispatcher}]);assert.ok(second!==null&&typeof second==='object');
await assert.rejects(Promise.resolve(call(second,'prepareAsync')),/NO_COMPOSITION/);checks.push('no-composition-fails-closed');
const computeIr={...ir,computeSteps:[{}]};call(second,'setComposition',[computeIr,{}, {width:750,height:733}]);
await assert.rejects(Promise.resolve(call(second,'prepareAsync')),/COMPUTE_UNSUPPORTED/);checks.push('unsupported-compute-fails-closed-without-dispatch');
context.canRender=()=>false;await assert.rejects(Promise.resolve(Reflect.apply(prepare,null,[])),/NOT_INITIALIZED/);checks.push('uninitialized-capability-fails-closed');
const rttManager:unknown=Reflect.apply(createManager,null,[root,{textureManager,dispatcher}]);assert.ok(rttManager!==null&&typeof rttManager==='object');
const pipelineStart=pipelines.length;
call(rttManager,'setComposition',[{...ir,textures:[{kind:'rtt',key:'rtt-a'}],rttPasses:[{fragment,textureKey:'rtt-a'}]}, {},{width:750,height:733}]);
const rttPending=Promise.resolve(call(rttManager,'prepareAsync'));const added=pipelines.slice(pipelineStart);assert.equal(added.length,2);assert.ok(added.every(pipeline=>pipeline.initCalls===1&&pipeline.drawCalls===0));
added.forEach(pipeline=>pipeline.job.resolve());await rttPending;checks.push('existing-rtt-and-final-pipelines-both-prepared-without-draw');
const failedManager:unknown=Reflect.apply(createManager,null,[root,{textureManager,dispatcher}]);assert.ok(failedManager!==null&&typeof failedManager==='object');call(failedManager,'setComposition',[ir,{}, {width:750,height:733}]);
cache.clear();context.canRender=()=>true;context.structuralDirty=true;context.desiredHash=null;context.buildComposition=()=>({passManager:failedManager});context.bindComposition=()=>{};
const logsBefore=effects.logs,realError=new Error('expected genuine native compile failure');const failure=Promise.resolve(Reflect.apply(prepare,null,[]));pipelines.at(-1)?.job.reject(realError);
await assert.rejects(failure,error=>error===realError);assert.equal(effects.logs,logsBefore+1);checks.push('genuine-native-error-keeps-authorError-and-rejects-unchanged');

  assert.equal(checks.length,25,'all locked source and injected preparation mechanisms remain covered');
  t.diagnostic(JSON.stringify({kind:'COMPILED_BUILD_PLUGIN_AND_INJECTED_VM_ONLY',checks,normalPrepareDraws:0,normalPrepareFrames:0,normalPrepareErrors:0,realGpu:'NOT_RUN_IN_THIS_GROUP'}));
 }finally{
  assert.equal(path.dirname(scratch),parent);assert.ok(path.basename(scratch).startsWith('migration-login-prepare-'));rmSync(scratch,{recursive:true,force:true});
 }
});

if(process.platform==='win32')test('owned scratch retires only confirmed duplicates and keeps failed or changed evidence',()=>{
  const module=pathToFileURL(path.join(original,'.build/tools/owned-process.mjs')).href;
  for(const scenario of ['success','failure','drift','unexpected']){
    const dir=mkdtempSync(path.join(tmpdir(),'workbench-cleanup-proof-'));
    const code=`
      import {ownedSpawnSync,retireArchivedStreams} from ${JSON.stringify(module)};
      import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
      const mode=process.argv[1],cwd=process.cwd();
      const result=ownedSpawnSync(process.execPath,['-e',"console.log(123);process.exitCode="+(mode==='failure'?1:0)],{cwd,encoding:'utf8',windowsHide:true});
      assert.equal(result.status,mode==='failure'?1:0);
      const receipt=result.ownership_receipt;assert.ok(receipt);
      const tap=path.join(cwd,'copy.tap'),err=path.join(cwd,'copy.stderr');
      fs.writeFileSync(tap,mode==='drift'?'changed':result.stdout);fs.writeFileSync(err,result.stderr);
      const helper=fs.readdirSync(cwd).find(f=>f.startsWith('owned-process-native-'));assert.ok(helper);
      if(mode==='unexpected')fs.writeFileSync(path.join(cwd,helper,'unowned'),'retain');
      const cleaned=retireArchivedStreams(result,tap,err);
      assert.equal(cleaned,mode==='success'||mode==='unexpected');
      assert.equal(fs.existsSync(path.join(receipt,'stdout.log')),!cleaned);
      assert.ok(fs.existsSync(path.join(receipt,'closed.json'))&&fs.existsSync(tap));
    `;
    const run=spawnSync(process.execPath,['--input-type=module','-e',code,scenario],{
      cwd:dir,env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir},encoding:'utf8',windowsHide:true,timeout:30_000,
    });
    assert.equal(run.status,0,run.stderr);
    const helpers=readdirSync(dir).filter(f=>f.startsWith('owned-process-native-'));
    assert.equal(helpers.length,scenario==='failure'||scenario==='unexpected'?1:0,scenario);
    if(scenario==='unexpected')assert.equal(readFileSync(path.join(dir,helpers[0]??'','unowned'),'utf8'),'retain');
    assert.equal(path.dirname(dir),path.resolve(tmpdir()));
    rmSync(dir,{recursive:true,force:true});
  }
});
