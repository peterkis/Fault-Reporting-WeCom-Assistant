import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadRoutes, testEnvironment } from './routing.mjs';
import { batchSelection } from './batches.mjs';
import { GIT_MAX_BUFFER, record, sourceRoot, strings, workspaceFiles } from './common.mjs';
import { findNpmLauncher, runNpm } from './npm-launcher.mjs';
import {ownedSpawnSync} from './owned-process.mjs';
import { runSelection } from './run-tests.mjs';

const original = sourceRoot();
test('source-host routes typed helpers and rejects checkout TypeScript observed in a child', () => {
  const entry = loadRoutes(original).entries.find(item => item.path === 'tests/p2-012-schema-live-guards.test.mjs');
  assert.ok(entry);
  const directory = mkdtempSync(path.join(tmpdir(), 'source-host-coverage-'));
  const helpers = ['app/server/scripts/migration-database', 'tests/helpers/capacity-dataset'];
  const fileUrl = (relative: string) => pathToFileURL(path.join(original, relative)).href;
  const probe = path.join(directory, 'imports.mjs');
  const receipt = (run: string) => record(JSON.parse(readFileSync(
    path.join(directory, run, '001-p2-012-schema-live-guards.test.mjs.json'), 'utf8')) as unknown);
  const selection = { entries: [entry], label: entry.path,
    flags: ['--test-name-pattern=^P2-012 live runner fails before network', '--import=' + pathToFileURL(probe).href] };
  try {
    writeFileSync(probe, helpers.map(helper => 'import ' + JSON.stringify(fileUrl(helper + '.mts')) + ';').join('\n'));
    const reportDir = path.join(directory, 'routed');
    assert.equal(runSelection(original, selection, { reportDir }).pass, 1);
    const loaded = strings(receipt('routed').loaded_project_files);
    for (const helper of helpers) assert.ok(loaded.includes('.build/runtime/' + helper + '.mjs'));
    assert.ok(loaded.every(file => !file.endsWith('.mts')));

    // A subprocess can execute a typed entry without installing the source-host hook.
    const leaf = path.join(original, 'tests/helpers/blocked-control.mts');
    writeFileSync(probe, "import { execFileSync } from 'node:child_process';\nexecFileSync(process.execPath, [" + JSON.stringify(leaf) + "]);\n");
    assert.throws(() => runSelection(original, selection, { reportDir: path.join(directory, 'refused') }),
      /MIGRATION_SOURCE_IMPLEMENTATION_LOADED/u);
    assert.ok(strings(receipt('refused').loaded_project_files).includes('tests/helpers/blocked-control.mts'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the Foundation npm seam accepts real wrappers and JavaScript symlinks', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'npm %SYNTHETIC_VARIABLE% wrapper '));
  try {
    const found = findNpmLauncher({ encoding: 'utf8' });
    const wrapper = path.join(root, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    writeFileSync(wrapper, process.platform === 'win32'
      ? `@echo off\r\n${/\.[cm]?js$/iu.test(found) ? '"' + process.execPath.replaceAll('%', '%%') + '" ' : ''}"${found.replaceAll('%', '%%')}" %*\r\n`
      : `#!/bin/sh\nexec '${found.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, TS_MIGRATION_TEST_SOURCE_ROOT: original };
    env.SYNTHETIC_VARIABLE = 'EXPANSION_MUST_NOT_HAPPEN';
    delete env.NODE_TEST_CONTEXT;
    const inheritedPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    env.PATH = root + path.delimiter + inheritedPath;
    const run = () => ownedSpawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^the original preflight npm',
      path.join(original, '.build/runtime/tests/p1-foundation-cli.test.mjs')], {
      cwd: original, env, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    await t.test(process.platform === 'win32' ? 'cmd wrapper' : 'shell wrapper', () => {
      const result = run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /# pass 1/u);
    });
    await t.test('real npm preserves literal arguments and the script exit code', () => {
      writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, scripts: { fixture: 'node argv.mjs' } }));
      writeFileSync(path.join(root, 'argv.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));process.exitCode=17;\n');
      const values = ['space value', 'x&y', 'caret^value', 'a!b', '%SYNTHETIC_VARIABLE%'];
      env.SYNTHETIC_VARIABLE = 'EXPANSION_MUST_NOT_HAPPEN';
      const result = runNpm(['--silent', 'run', 'fixture', '--', ...values], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
      assert.equal(result.status, 17, result.stdout + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout.trim()), values);
      for (const values of [['quote"value', 'pipe|value'], ['quote"value', 'less<more>']]) {
        const result = runNpm(['--silent', 'run', 'fixture', '--', ...values], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
        assert.equal(result.status, 17, result.stdout + result.stderr);
        assert.deepEqual(JSON.parse(result.stdout.trim()), values);
      }
    });
    if (process.platform !== 'win32') await t.test('JavaScript symlink launcher', () => {
      const target = path.join(root, 'npm-forwarder.mjs');
      writeFileSync(target, '#!/usr/bin/env node\nimport {spawnSync} from "node:child_process";\n'
        + `const run=spawnSync(${JSON.stringify(found)},process.argv.slice(2),{stdio:'inherit'});\n`
        + 'if(run.error)throw run.error;process.exitCode=run.status??1;\n', { mode: 0o755 });
      rmSync(wrapper); symlinkSync(target, wrapper);
      const result = run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /# pass 1/u);
    });
    if (process.env.TS_MIGRATION_NPM_WRAPPER_HOST !== '1') await t.test('a wrapped host npm also passes the launcher regressions without an installation layout', () => {
      const host = path.join(root, 'host-wrapper'); mkdirSync(host);
      let hostPath = host + path.delimiter + inheritedPath;
      if (process.platform === 'win32') {
        copyFileSync(process.execPath, path.join(host, 'node.exe'));
        writeFileSync(path.join(host, 'npm.cjs'), '(async()=>{\n'
          + `const {runNpmLauncher}=await import(${JSON.stringify(pathToFileURL(path.join(original, '.build/tools/npm-launcher.mjs')).href)});\n`
          + `const run=runNpmLauncher(${JSON.stringify(found)},process.argv.slice(2),{stdio:'inherit',encoding:'utf8',env:{...process.env,PATH:${JSON.stringify(inheritedPath)}}});\n`
          + 'if(run.error)throw run.error;process.exitCode=run.status??1;\n})().catch(error=>{console.error(error);process.exitCode=1;});\n');
        const git = execFileSync('where.exe', ['git'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/u)[0];
        assert.ok(git); assert.ok(process.env.SystemRoot);
        hostPath = [host, path.dirname(git), path.join(process.env.SystemRoot, 'System32')].join(path.delimiter);
        assert.notEqual(spawnSync('where.exe', ['npm.cmd'], { env: { ...env, PATH: hostPath }, encoding: 'utf8', windowsHide: true }).status, 0);
      } else writeFileSync(path.join(host, 'npm'), `#!/bin/sh\nexec '${found.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
      const result = ownedSpawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^the Foundation npm seam', path.join(original, '.build/tools/batches.test.mjs')], {
        cwd: original, env: { ...env, PATH: hostPath, PATHEXT: (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD') + ';.CJS', TS_MIGRATION_NPM_WRAPPER_HOST: '1' }, encoding: 'utf8', windowsHide: true, timeout: 60_000,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('T04-05 closes the entire P1 stage and retains the personnel and boundary baselines', () => {
  const selected = batchSelection(original, 'T04-05');
  for (const name of ['tests/p1-001-pilot-foundation.test.mjs', 'tests/p1-008-first-acknowledgement.test.mjs', 'tests/p1-011-encrypted-backup.test.mjs', 'tests/p1-012-pilot-e2e-integration.test.mjs', 'tests/p1-012-live-e2e-script.test.mjs', 'tests/p1-009-pilot-access-workbench.test.mjs', 'tests/p1-foundation-cli.test.mts', 'tests/p1-migration-compatibility.test.mts', 'tests/p2-007-third-party-staff-directory.integration.test.mjs']) assert.ok(selected.entries.some(e => e.path === name));
});
test('a historical batch naming a registered retirement runs its declared replacements and nothing retired', () => {
  const routes = loadRoutes(original), retired = routes.retired?.find(r => r.path === 'tests/yxx-ss-007-native-ui.browser.test.mjs');
  assert.ok(retired);
  const selected = batchSelection(original, 'T04-05');
  for (const replacement of retired.replacements) assert.ok(selected.entries.some(e => e.path === replacement), replacement);
  assert.ok(selected.entries.every(e => !routes.retired?.some(r => r.path === e.path)));
  assert.equal(new Set(selected.entries.map(e => e.path)).size, selected.entries.length);
});
test('T04-04 selection covers SDK, Intake, access, subprocesses and the retained baseline', () => {
  const selected = batchSelection(original, 'T04-04');
  // Of the original 131 paths, the replacements in #145 yield a net loss of two and #179 breaks even.
  assert.equal(selected.entries.length, 129);
  for (const name of ['tests/p1-002-wecom-sdk-adapter.test.mjs', 'tests/p1-004-service-intake.test.mjs', 'tests/p1-009-pilot-access-workbench.test.mjs', 'tests/p1-003-channel-message-inbox.test.mjs', 'tests/p2-g2-process-assembly.integration.test.mjs', 'tests/yxx-ss-010-runtime.integration.test.mjs', 'tests/p2-007-third-party-staff-directory.integration.test.mjs']) assert.ok(selected.entries.some(e => e.path === name));
});
test('batch selection includes every T03 reverse dependency and the personnel baseline', () => {
  const selected = batchSelection(original, 'T03-01');
  assert.ok(selected.entries.length >= 166);
  for (const name of ['tests/platform-postgres-time.integration.test.mjs', 'tests/yxx-ss-009-evidence.test.mjs', 'tests/p2-007-third-party-staff-directory.integration.test.mjs']) assert.ok(selected.entries.some(e => e.path === name));
  assert.throws(() => batchSelection(original, 'unknown'), /UNKNOWN_BATCH/u);
});

// The workflow's `gate.mjs types` strict preflight took 34s and 60s on two
// hosted Windows runs. Use their ratio as a runner-speed proxy for the longest
// completed batch call (285s), with 25% headroom rounded up to whole minutes.
// ceil(285 * 60 / 34 * 1.25 / 60) = 11.
const gateTimeout = process.platform === 'win32' && process.env.DISPATCH_MODE === 'full' ? 11 * 60_000 : 360_000;

function createBatchFixture(){
  const root = mkdtempSync(path.join(tmpdir(), 'migration-batch-test-'));
  // Populate the index from HEAD and the worktree once from the actual source.
  // This preserves checkout bytes, additions and deletions, including real renames.
  execFileSync('git', ['clone', '--quiet', '--no-hardlinks', '--no-checkout', original, root], { windowsHide: true, stdio: 'pipe' });
  execFileSync('git', ['read-tree', 'HEAD'], { cwd: root, windowsHide: true, stdio: 'pipe' });
  for (const relative of workspaceFiles(original)) {
    const target = path.join(root, relative); mkdirSync(path.dirname(target), { recursive: true }); copyFileSync(path.join(original, relative), target);
  }
  symlinkSync(path.join(original, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  // Finish the copied clone's index refresh before timing each real gate.
  // Every gate still rechecks the complete current source identity.
  execFileSync('git', ['status', '--porcelain'], { cwd: root, windowsHide: true, stdio: 'pipe', maxBuffer: GIT_MAX_BUFFER });
  const file = 'tests/platform-time-contract.test.mjs';
  const registry = path.join(root, 'plans/typescript-migration/batches.json');
  const doc = record(JSON.parse(readFileSync(registry, 'utf8')) as unknown);
  assert.ok(Array.isArray(doc.batches));
  const batch = record(doc.batches[0]);
  const fixture = { ...batch, direct_tests: [file], impacted_tests: [file], baseline_tests: [file], supplemental_tests: [] };
  const setBatch = (value: unknown): void => writeFileSync(registry, JSON.stringify({ schema_version: 1, batches: [value] }));
  return {root,file,fixture,setBatch};
}

test('batch CLI runs non-canary tests and reports failure without certifying review', async t => {
  const {root,file,fixture,setBatch}=createBatchFixture();
  await t.test('empty and unregistered selections fail closed', () => {
    setBatch({ ...fixture, impacted_tests: [] }); assert.throws(() => batchSelection(root, 'T03-01'), /EMPTY_BATCH/u);
    setBatch({ ...fixture, impacted_tests: ['tests/absent.test.mjs'] }); assert.throws(() => batchSelection(root, 'T03-01'), /UNKNOWN_TEST/u);
  });
  setBatch(fixture);
  for (const scenario of ['pass', 'fail', 'skip'] as const) {
    let completed=false;
    await t.test(scenario, () => {
    writeFileSync(path.join(root, file), `import {test} from 'node:test'; import assert from 'node:assert/strict'; test('real batch probe', {skip:${scenario === 'skip'}},()=>assert.equal(1,${scenario === 'fail' ? 2 : 1}));\n`);
    const report = mkdtempSync(path.join(tmpdir(), 'migration batch report '));
    const started=performance.now();
    const run = runNpm(['run', 'migration:gate', '--', '--batch', 'T03-01', '--report-dir', report], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: gateTimeout });
    t.diagnostic(JSON.stringify({scenario,elapsed_ms:Math.round(performance.now()-started),exit_code:run.status,signal:run.signal,timed_out:run.error!==undefined&&'code' in run.error&&run.error.code==='ETIMEDOUT'}));
    assert.ifError(run.error);assert.equal(run.signal,null);
    assert.equal(run.status, scenario === 'pass' ? 0 : 1, run.stderr);
    const summary = record(JSON.parse(readFileSync(path.join(report, 'tests/summary.json'), 'utf8')) as unknown);
    assert.deepEqual(summary.selected_files, [file]); assert.deepEqual(summary.not_run, []);
    const receipt = record(JSON.parse(readFileSync(path.join(report, 'batch.json'), 'utf8')) as unknown);
    assert.equal(receipt.behavior, scenario === 'pass' ? 'PASS' : 'FAIL');
    assert.equal(receipt.review, 'NOT_RUN'); assert.equal(receipt.production_ready, false);
    if (scenario !== 'pass') assert.doesNotMatch(run.stdout, /MIGRATION_AUTOMATED_CHECKS_PASS/u);
    completed=true;
    });
    if(!completed)return;
  }
  await t.test('npm wrapper rejects unknown batches and preserves the no-argument gate', () => {
    const rejected = runNpm(['run', 'migration:gate', '--', '--batch', 'UNKNOWN'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: gateTimeout });
    assert.ifError(rejected.error); assert.equal(rejected.signal, null);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /MIGRATION_UNKNOWN_BATCH/u);
    const normal = runNpm(['run', 'migration:gate'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: gateTimeout });
    assert.ifError(normal.error);assert.equal(normal.signal,null);
    assert.equal(normal.status, 0, normal.stdout + normal.stderr);
    assert.match(normal.stdout, /MIGRATION_GATE_PASS/u);
  });

  // Preserve the owned clone and reports for diagnosis; no user checkout is mutated.
});

test('T04-03 selection includes operations, reverse dependencies, baseline and compatibility tests', () => {
  const selected = batchSelection(original, 'T04-03');
  // Of the original 96 paths, #145 removes two net and #179 adds one after deduplication.
  assert.equal(selected.entries.length, 95);
  for (const name of ['tests/p1-011-typescript-compatibility.test.mjs', 'tests/p1-011-encrypted-backup.test.mjs', 'tests/p2-007-third-party-staff-directory.integration.test.mjs', 'tests/yxx-ss-010-runtime.integration.test.mjs']) assert.ok(selected.entries.some(e => e.path === name));
});

test('source review executes only the emitted implementation after a real rename',()=>{
  const {root,file,fixture,setBatch}=createBatchFixture();setBatch(fixture);
  // This direct CLI needs the fixture's source hook. The npm wrapper builds its own tools.
  execFileSync(process.execPath, ['--experimental-strip-types', 'tools/ts-migration/bootstrap.mts'], { cwd: root, windowsHide: true, stdio: 'pipe' });
    // Use a retained legacy module independent of the forthcoming platform type tests.
    rmSync(path.join(root, 'app/server/src/g0-003-frame-capture.mjs'));
    writeFileSync(path.join(root, 'app/server/src/g0-003-frame-capture.mts'), "export const migratedProbe: string = 'compiled-platform';\n");
    writeFileSync(path.join(root, file), "import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {migratedProbe} from '../app/server/src/g0-003-frame-capture.mjs';test('source text and compiled execution',()=>{assert.equal(migratedProbe,'compiled-platform');assert.match(readFileSync('app/server/src/g0-003-frame-capture.mts','utf8'),/: string/u);});\n");
    const routeFile = path.join(root, 'plans/typescript-migration/test-routing.json');
    const routes = record(JSON.parse(readFileSync(routeFile, 'utf8')) as unknown);
    assert.ok(Array.isArray(routes.entries));
    routes.entries = routes.entries.map(value => { const e = record(value); return e.path === file ? { ...e, mode: 'SOURCE_HOST' } : e; });
    writeFileSync(routeFile, JSON.stringify(routes));
    const report = mkdtempSync(path.join(tmpdir(), 'migration-rename-report-'));
    const run = ownedSpawnSync(process.execPath, [path.join(original, '.build/tools/gate.mjs'), '--batch', 'T03-01', '--report-dir', report], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: gateTimeout });
    assert.ifError(run.error);assert.equal(run.signal,null);
    assert.equal(run.status, 0, run.stderr);
    const summary = record(JSON.parse(readFileSync(path.join(report, 'tests/summary.json'), 'utf8')) as unknown);
    assert.ok(Array.isArray(summary.files));
    const result = record(summary.files[0]);
    assert.ok(Array.isArray(result.loaded_project_files));
    assert.ok(result.loaded_project_files.includes('.build/runtime/app/server/src/g0-003-frame-capture.mjs'));
    assert.ok(!result.loaded_project_files.includes('app/server/src/g0-003-frame-capture.mjs'));
    rmSync(path.join(root, '.build/runtime/app/server/src/g0-003-frame-capture.mjs'));
    const missing = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(original, '.build/tools/source-hook.mjs')).href, '--test', file], { cwd: root, env: testEnvironment(root, []), encoding: 'utf8', windowsHide: true });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stdout + missing.stderr, /ENOENT/u);
});
