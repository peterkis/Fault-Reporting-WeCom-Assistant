import { spawnSync } from 'node:child_process';
import {ownedSpawnSync,retireArchivedStreams} from './owned-process.mjs';
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hash, isRuntimeCodeFile, record, safeFile, slash, sourceRoot, outputPath, codeFiles, strings, git } from './common.mjs';
import { build } from './build.mjs';
import { verifyArtifact } from './verify-artifact.mjs';
import { desktopIntegrationEntry, loadRoutes, select, testEnvironment, execution, type Selection } from './routing.mjs';
import { currentAcceptance, currentSelection, currentShardPlan } from './current-acceptance.mjs';
import {isProductionSource} from './backend-layout.mjs';

export type Counts = { tests: number; pass: number; fail: number; cancelled: number; skipped: number; todo: number };
export function counts(tap: string, requireRegisteredCases = false): Counts {
  const result = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  for (const key of Object.keys(result) as (keyof Counts)[]) {
    const matches = [...tap.matchAll(new RegExp('^# ' + key + ' (\\d+)\\r?$', 'gmu'))];
    const match = matches.at(-1)?.[1];
    if (match === undefined) throw new Error('MIGRATION_TEST_REPORT_INCOMPLETE: ' + key);
    result[key] = Number(match);
  }
  if (requireRegisteredCases && (!result.tests || !tap.trimEnd().endsWith('\n# registered tests ' + result.tests))) {
    throw new Error('MIGRATION_REGISTERED_TEST_COUNT_MISMATCH');
  }
  return result;
}
export function fileReportPrefix(index: number, entryPath: string): string {
  return String(index + 1).padStart(3, '0') + '-' + path.posix.basename(entryPath);
}
/** These measured long entries run independent browser scenarios serially. */
const longSerialBrowserEntries=new Set([
  'tests/pc-admin-card35a-states.browser.test.mts',
  'tests/pc-admin-card36b-motion.browser.test.mts',
  'tests/pc-admin-card37a-motion.browser.test.mts',
  'tests/pc-admin-card37a-optimistic.browser.test.mts',
  'tests/pc-admin-card37b-keys.browser.test.mts',
  'tests/pc-admin-card37b-pauses.browser.test.mts',
  'tests/pc-admin-card37b-recovery.browser.test.mts',
  'tests/pc-admin-card37b-surfaces.browser.test.mts',
  'tests/web01-workbench.browser.test.mjs',
]);
export function entryTimeoutMs(entryPath:string):number {
  if(entryPath==='tests/yxx-ss-009-capacity.integration.test.mjs')return 900_000;
  if(longSerialBrowserEntries.has(entryPath))return 600_000;
  return 240_000;
}
function loadedFiles(coverage: string): string[] {
  const urls = new Set<string>();
  for (const name of readdirSync(coverage).filter(n => n.endsWith('.json'))) {
    const doc = record(JSON.parse(readFileSync(path.join(coverage, name), 'utf8')) as unknown);
    if (!Array.isArray(doc.result)) throw new Error('MIGRATION_COVERAGE_SCHEMA');
    for (const item of doc.result) {
      const value = record(item);
      if (typeof value.url === 'string' && value.url.startsWith('file:')) urls.add(fileURLToPath(value.url));
    }
  }
  return [...urls].sort();
}
export function archiveScreenshots(tap:string,directory:string,prefix:string):Record<string,unknown>[] {
  const archived:Record<string,unknown>[]=[],sources:string[]=[],folders=new Set<string>();
  for(const channel of ['SS009_RECEIPT','SS010_BROWSER','WEB01_BROWSER']){
    for(const match of tap.matchAll(new RegExp('^# '+channel+' (.+)\\r?$','gmu'))){
      const receipt=record(JSON.parse(match[1]??'') as unknown);
      if(channel==='SS009_RECEIPT'&&receipt.kind!=='browser')continue;
      if(!Array.isArray(receipt.screenshots)||receipt.screenshots.length>16)throw Error('MIGRATION_SCREENSHOT_INVALID');
      for(const value of receipt.screenshots){
        const image=record(value);
        if(typeof image.file!=='string'||!path.isAbsolute(image.file)||typeof image.width!=='number'||typeof image.height!=='number')throw Error('MIGRATION_SCREENSHOT_INVALID');
        const source=path.resolve(image.file),folder=path.dirname(source),name=path.basename(source);
        const marker=channel==='WEB01_BROWSER'?'web01-ui-':channel==='SS010_BROWSER'?'ss010-ui-':'ss009-ui-';
        const validName=channel==='WEB01_BROWSER'?(/^(reminder-muted-1280|reminder-located-1280|failure-(1280|1920|900))\.png$/u.test(name)||/^new-((board|list|detail|offline)-(1920|900)|board-1280|detail-page-1920|detail-1280|detail-page-1280|detail-600)\.png$/u.test(name)):/^[a-f0-9-]{36}\.png$/u.test(name);
        if(path.dirname(folder)!==path.resolve(tmpdir())||!new RegExp('^'+marker+'[a-f0-9-]{36}$','u').test(path.basename(folder))||!validName)throw Error('MIGRATION_SCREENSHOT_OUTSIDE_OWNED_TEMP');
        safeFile(tmpdir(),slash(path.relative(tmpdir(),source)));
        if(lstatSync(source).size>64*1024*1024)throw Error('MIGRATION_SCREENSHOT_INVALID');
        const bytes=readFileSync(source);
        if(bytes.length<24||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.readUInt32BE(8)!==13||bytes.subarray(12,16).toString('ascii')!=='IHDR'
          ||bytes.readUInt32BE(16)!==image.width||bytes.readUInt32BE(20)!==image.height||hash(bytes)!==image.sha256||sources.includes(source))throw Error('MIGRATION_SCREENSHOT_INVALID');
        const target=prefix+'-screenshot-'+(archived.length+1)+'.png';
        copyFileSync(source,path.join(directory,target),constants.COPYFILE_EXCL);
        if(!readFileSync(path.join(directory,target)).equals(bytes))throw Error('MIGRATION_SCREENSHOT_COPY_FAILED');
        archived.push({path:target,source_path:image.file,width:image.width,height:image.height,bytes:bytes.length,sha256:hash(bytes)});
        sources.push(source);folders.add(folder);
      }
    }
  }
  // Only the original files just verified and archived belong to this run.
  for(const source of sources)unlinkSync(source);
  for(const folder of folders)if(readdirSync(folder).length===0)rmdirSync(folder);
  return archived;
}
export function entryEnvironment(env: NodeJS.ProcessEnv, entryPath: string, log: string, currentFull = false, platform = process.platform): NodeJS.ProcessEnv {
  const { CARD39B_DIAG_DIR: _parentDir, T12_PRODUCTION_FORM_DIAG_DIR: _parentT12Dir, ...childEnv } = env;
  if (entryPath === 'tests/pc-admin-card39b-arrival.browser.test.mts') {
    childEnv.CARD39B_DIAG_DIR = path.resolve(log, 'card39b-diag');
  } else if (entryPath === 'tests/t12-production-form.browser.test.mts') {
    childEnv.T12_PRODUCTION_FORM_DIAG_DIR = path.resolve(log, 't12-production-form-diag');
  }
  if (currentFull && platform === 'win32' && entryPath === desktopIntegrationEntry && process.env.WECOM_DESKTOP_INTEGRATION === 'true') {
    childEnv.WECOM_DESKTOP_INTEGRATION = 'true';
  }
  return childEnv;
}
export function runSelection(root: string, selection: Selection, options: { reference?: boolean; reportDir?: string } = {}): Counts {
  const manifest = verifyArtifact(root), env = testEnvironment(root, selection.entries);
  if (options.reference && codeFiles(root).some(p => (isProductionSource(p)||/^(src|scripts)\//u.test(p)) && p.endsWith('.mts') && !p.endsWith('/migration-canary.mts'))) throw new Error('MIGRATION_SOURCE_REFERENCE_RETIRED');
  const total: Counts = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  const log = options.reportDir ?? mkdtempSync(path.join(tmpdir(), 'ts-migration-results-'));
  if (path.relative(root, path.resolve(log)) === '' || !path.relative(root, path.resolve(log)).startsWith('..') && !path.isAbsolute(path.relative(root, path.resolve(log)))) throw new Error('MIGRATION_REPORT_MUST_BE_OUTSIDE_SOURCE');
  mkdirSync(log, { recursive: true });
  if (readdirSync(log).length) throw new Error('MIGRATION_REPORT_ALREADY_EXISTS');
  const files: Record<string, unknown>[] = [];
  const routes = loadRoutes(root);
  let completed = false;
  const summary = (): void => writeFileSync(path.join(log, 'summary.json'), JSON.stringify({
    selection: selection.label, status: completed ? 'SELECTED_TESTS_PASS' : 'SELECTED_TESTS_FAIL',
    ...(selection.currentFull ? { platform: process.platform } : {}),
    representation: options.reference ? 'REFERENCE_SOURCE' : 'EXPLICIT_ROUTED_HOSTS', manifest_sha256: manifest,
    selected_files: selection.entries.map(e => e.path), files,
    not_run: selection.entries.filter(e => !files.some(f => f.path === e.path)).map(e => e.path),
    counts: total, production_ready: false,
  }, null, 2) + '\n');
  try {
  for (const [index, entry] of selection.entries.entries()) {
    const target = execution(root, entry, options.reference), coverage = mkdtempSync(path.join(tmpdir(), 'ts-migration-coverage-'));
    // Legacy tests own and remove their files here; an empty scratch directory is not an artifact.
    if (target.cwd !== root) mkdirSync(path.join(target.cwd, 'tmp'), { recursive: true });
    const nodeFlags = [...new Set([...selection.flags, ...entry.node_flags])];
    if (!nodeFlags.some(f => f.startsWith('--test-concurrency='))) nodeFlags.push('--test-concurrency=1');
    const sourceHook = !options.reference && entry.mode === 'SOURCE_HOST' ? ['--import', pathToFileURL(path.join(root, '.build/tools/source-hook.mjs')).href] : [];
    // Preserve each scenario's own deadline; the file budget must cover its serial scenarios.
    const timeoutMs = entryTimeoutMs(entry.path);
    const prefix = fileReportPrefix(index, entry.path);
    const casePath = prefix + '.cases.jsonl';
    const reporterRoot = options.reference ? root : path.join(root, '.build/runtime');
    const tapReporter = selection.currentFull ? new URL('./current-tap-reporter.mjs', import.meta.url).href : 'tap';
    const args = [...sourceHook, ...nodeFlags, '--test', '--test-reporter=' + tapReporter, '--test-reporter-destination=stdout',
      '--test-reporter=' + pathToFileURL(path.join(reporterRoot, 'app/server/scripts/p2-g2-case-reporter.mjs')).href,
      '--test-reporter-destination=' + path.resolve(log, casePath), target.file];
    const fileResult: Record<string, unknown> = { path: entry.path, runtime_path: outputPath(entry.path),
      executed_path: slash(path.relative(root, target.file)), execution_cwd: slash(path.relative(root, target.cwd)) || '.',
      executable: process.execPath, argv: args,
      source_sha256: hash(readFileSync(path.join(root, entry.path))), executed_sha256: hash(readFileSync(target.file)),
      case_line_basis: 'EXECUTED_FILE', mode: target.mode, node_flags: [...sourceHook, ...nodeFlags], status: 'RUNNING', timeout_ms: timeoutMs };
    const childEnv = entryEnvironment({ ...env, NODE_V8_COVERAGE: coverage }, entry.path, log, selection.currentFull);
    const diagnosticsDir = childEnv.CARD39B_DIAG_DIR ?? childEnv.T12_PRODUCTION_FORM_DIAG_DIR;
    if (diagnosticsDir) fileResult.diagnostics_dir = path.relative(log, diagnosticsDir);
    files.push(fileResult);
    try {
      const result = ownedSpawnSync(process.execPath, args, { cwd: target.cwd, env: childEnv, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
      if(result.ownership_receipt)fileResult.ownership_receipt=result.ownership_receipt;
      const redact = (text: string): string => {
        const raw = env.PILOT_DATABASE_URL;
        const secrets = raw ? [raw, new URL(raw).password, decodeURIComponent(new URL(raw).password)].filter(Boolean) : [];
        return secrets.reduce((output, secret) => output.replaceAll(secret, '[REDACTED]'), text);
      };
      const text = redact(result.stdout ?? ''), stderr = redact(result.stderr ?? '');
      writeFileSync(path.join(log, prefix + '.tap'), text); writeFileSync(path.join(log, prefix + '.stderr'), stderr);
      process.stdout.write(text); process.stderr.write(stderr);
      Object.assign(fileResult, { exit_code: result.status, signal: result.signal,
        tap_path: prefix + '.tap', tap_sha256: hash(text), tap_bytes: Buffer.byteLength(text),
        stderr_path: prefix + '.stderr', stderr_sha256: hash(stderr), stderr_bytes: Buffer.byteLength(stderr) });
      fileResult.screenshot_artifacts=archiveScreenshots(text,log,prefix);
      if (result.error) throw result.error;
      const trace = redact(readFileSync(path.join(log, casePath), 'utf8'));
      writeFileSync(path.join(log, casePath), trace);
      Object.assign(fileResult, { case_trace_path: casePath, case_trace_sha256: hash(trace), case_trace_bytes: Buffer.byteLength(trace) });
      const c = counts(text, selection.currentFull), loaded = loadedFiles(coverage);
      // Preserve the already observed V8 load provenance before its owned scratch is removed.
      fileResult.loaded_files = loaded.map(file => {
        try {const bytes=readFileSync(file);return {path:file,bytes:bytes.length,sha256:hash(bytes)};}
        catch {return {path:file,hash_status:'NOT_READABLE_AFTER_RUN'};}
      });
      fileResult.counts = c;
      for (const key of Object.keys(total) as (keyof Counts)[]) total[key] += c[key];
      if (!loaded.some(p => path.relative(p, target.file) === '')) throw new Error('MIGRATION_TEST_NOT_EXECUTED: ' + entry.path);
      const projectLoaded = loaded.map(file => path.relative(root, file))
        .filter(relative => relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
        .map(slash);
      fileResult.loaded_project_files = projectLoaded;
      // Reject source implementations in the runtime and test graph. Development
      // tooling, including the Stylelint configuration plugin, stays in the load receipt.
      if (!options.reference && projectLoaded.some(p => p.startsWith('src/') || p.startsWith('app/server/src/') || p.startsWith('shared/')
        || p.endsWith('.mts') && (isRuntimeCodeFile(p) || p.startsWith('app/pc-admin/desktop/') || p.startsWith('app/h5/src/')))) throw new Error('MIGRATION_SOURCE_IMPLEMENTATION_LOADED: ' + entry.path);
      if (!options.reference && entry.mode !== 'SOURCE_HOST' && projectLoaded.some(p => /^(?:(?:app\/server\/)?(?:src|scripts)|tests)\//u.test(p))) throw new Error('MIGRATION_RUNTIME_LOADED_SOURCE: ' + entry.path);
      const requiredChildren = strings(routes.subprocesses[entry.path] ?? []).map(p => options.reference ? p : '.build/runtime/' + outputPath(p));
      if (requiredChildren.some(p => !projectLoaded.includes(p))) throw new Error('MIGRATION_SUBPROCESS_NOT_OBSERVED: ' + entry.path);
      fileResult.observed_subprocess_entries = requiredChildren;
      if (result.status !== 0 || c.fail || c.cancelled || c.skipped || c.todo || !c.tests || c.tests !== c.pass) throw new Error('MIGRATION_TEST_NOT_PASS: ' + entry.path);
      try {
        const cases = trace.trim().split('\n').map(line => record(JSON.parse(line) as unknown));
        if (!cases.length || cases.some(item => {
          if (item.event !== 'test:pass' || typeof item.name !== 'string' || !item.name || item.skip !== false || item.todo !== false
            || typeof item.file !== 'string' || path.isAbsolute(item.file) || item.file.includes('\\')
            || typeof item.line !== 'number' || !Number.isInteger(item.line) || item.line < 1) return true;
          const actual = path.resolve(target.cwd, item.file), relative = path.relative(root, actual);
          return relative.startsWith('..') || path.isAbsolute(relative) || !loaded.some(file => path.relative(file, actual) === '');
        })) throw new Error('INVALID_CASE');
        fileResult.case_count = cases.length;
      } catch { throw new Error('MIGRATION_CASE_TRACE_INVALID: ' + entry.path); }
      fileResult.status = 'PASS';
      if(result.ownership_receipt)fileResult.duplicate_streams_retired=retireArchivedStreams(result,path.join(log,prefix+'.tap'),path.join(log,prefix+'.stderr'));
    } catch (error) {
      fileResult.status = 'FAIL'; fileResult.error = error instanceof Error ? error.message : 'MIGRATION_UNKNOWN_FAILURE'; throw error;
    } finally {
      writeFileSync(path.join(log, prefix + '.json'), JSON.stringify(fileResult, null, 2) + '\n');
      rmSync(coverage, { recursive: true, force: true });
    }
  }
  verifyArtifact(root, manifest);
  completed = true;
  } finally { summary(); }
  console.log(JSON.stringify({ selection: selection.label, ...total, log_directory: log, production_ready: false }));
  return total;
}
export function runFrozen(root: string, name: string, reportDir: string): void {
  const route = record(loadRoutes(root).frozen[name]);
  const command = strings(route.command);
  const relative = path.relative(root, path.resolve(reportDir));
  if (!relative || !relative.startsWith('..') && !path.isAbsolute(relative)) throw new Error('MIGRATION_REPORT_MUST_BE_OUTSIDE_SOURCE');
  mkdirSync(reportDir, { recursive: true });
  const result = spawnSync(process.execPath, command.slice(1), { cwd: root, env: testEnvironment(root, []), encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  const stdout = result.stdout ?? '', stderr = result.stderr ?? '';
  writeFileSync(path.join(reportDir, 'historical.stdout'), stdout); writeFileSync(path.join(reportDir, 'historical.stderr'), stderr);
  writeFileSync(path.join(reportDir, 'summary.json'), JSON.stringify({ mode: 'FROZEN_CHECKOUT', entry_host: 'SOURCE_HOST', source_head: git(root, ['rev-parse', 'HEAD']), command,
    exit_code: result.status, status: result.status === 0 && !result.error ? 'PASS' : 'FAIL', stdout_sha256: hash(stdout), stderr_sha256: hash(stderr), historical_only: true, production_ready: false }, null, 2) + '\n');
  process.stdout.write(stdout); process.stderr.write(stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('MIGRATION_FROZEN_CHECK_FAILED');
}
export function runTests(root: string): void { runSelection(root, select(loadRoutes(root), 'selection', 'canary')); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = sourceRoot();
  let kind: 'alias' | 'selection' = 'selection', name = 'canary', reference = false;
  let reportDir: string | undefined;
  let frozen: string | undefined;
  let currentFull = false;
  let shardId: string | undefined;
  const args = process.argv.slice(2);
  if (args[0] === '--current-plan') {
    if(args.length===1)console.log(JSON.stringify(currentAcceptance(root)));
    else if(args.length===3&&args[1]==='--shards')console.log(JSON.stringify(currentShardPlan(root,args[2]??'')));
    else throw new Error('MIGRATION_CURRENT_ARGUMENTS');
  } else {
  for (let i=0; i<args.length; i++) {
    const arg = args[i];
    if (arg === '--reference-source') reference = true;
    else if (arg === '--current-full') {
      if (currentFull) throw new Error('MIGRATION_CURRENT_ARGUMENTS');
      currentFull = true;
    }
    else if (arg === '--shard') {
      if(shardId!==undefined)throw new Error('MIGRATION_CURRENT_ARGUMENTS');
      shardId=args[++i];
      if(!shardId||shardId.startsWith('--'))throw new Error('MIGRATION_CURRENT_SHARD_INVALID');
    }
    else if (arg === '--alias' || arg === '--selection' || arg === '--report-dir' || arg === '--frozen') {
      const value = args[++i]; if (!value || value.startsWith('--')) throw new Error('MIGRATION_ARGUMENT_VALUE_REQUIRED');
      if (arg === '--report-dir') reportDir = path.resolve(value); else if (arg === '--frozen') frozen = value; else { kind = arg === '--alias' ? 'alias' : 'selection'; name = value; }
    } else throw new Error('MIGRATION_UNKNOWN_RUNNER_ARGUMENT');
  }
  if(shardId!==undefined&&!currentFull)throw new Error('MIGRATION_CURRENT_ARGUMENTS');
  if (currentFull && args.some(arg => ['--alias','--selection','--reference-source','--frozen'].includes(arg))) throw new Error('MIGRATION_CURRENT_ARGUMENTS');
  if (frozen) {
    runFrozen(root, frozen, reportDir ?? mkdtempSync(path.join(tmpdir(), 'ts-migration-history-')));
  } else {
  const selected = currentFull ? currentSelection(root,shardId) : select(loadRoutes(root), kind, name);
  testEnvironment(root, selected.entries); // Fail missing isolation before doing build work.
  build(root);
  runSelection(root, selected, { reference, ...(reportDir ? { reportDir } : {}) });
  }
}
}
