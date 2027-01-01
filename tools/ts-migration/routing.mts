import path from 'node:path';
import { record, strings, readJson, safeFile, workspaceFiles, git, outputPath } from './common.mjs';

export const ROUTING_BASE = '84d39b964d02db335c6c0c900d56d5b0a383f621';
export type Host = 'SOURCE_HOST' | 'STAGED_RUNTIME' | 'MIXED_EXPLICIT_ROOTS';
export type Entry = { path: string; mode: Host; node_flags: string[]; requires_database: boolean; requires_browser: boolean; requires_powershell: boolean; requires_pyyaml: boolean;requires_ffmpeg?:boolean };
export type Selection = { entries: Entry[]; flags: string[]; label: string; currentFull?: true };
export const desktopIntegrationEntry = 'tests/pc-admin-electron.browser.test.mts';
export const windowsGraphics: ReadonlySet<string> = new Set([
  'tests/workbench-desktop-session.browser.test.mts',
  'tests/workbench-desktop-session.gpu.browser.test.mts',
]);
export function isWindowsDesktopGraphics(entryPath: string): boolean {
  return windowsGraphics.has(entryPath);
}
export function isWindowsDesktopEntry(entryPath: string): boolean {
  return entryPath === desktopIntegrationEntry || isWindowsDesktopGraphics(entryPath);
}
export type RetiredEntry = {path:string;replacements:string[]};
export type Routes = { entries: Entry[]; selections: Record<string, unknown>; aliases: Record<string, unknown>; frozen: Record<string, unknown>; subprocesses: Record<string, unknown>;retired?:RetiredEntry[] };
// Each retirement class names the legacy UI its original queued file must have driven.
const RETIREMENT_KINDS:readonly {prefix:string;legacy:(prior:string)=>boolean}[]=[
  {prefix:'LEGACY_GREEN_UI_RETIRED:',legacy:prior=>prior.includes('launchSystemBrowser')&&prior.includes('/workbench')},
  {prefix:'LEGACY_V1_SELF_SERVICE_UI_RETIRED:',legacy:prior=>(prior.includes('launchSystemBrowser')||prior.includes('createYxxBrowserFixture'))&&prior.includes('/wecom/yixiaoxiu/')}];
export const logical = (p: string): string => p.endsWith('.mts') ? p.slice(0, -4) + '.mjs' : p;
const hostNames = new Set(['SOURCE_HOST', 'STAGED_RUNTIME', 'MIXED_EXPLICIT_ROOTS']);
export function flags(value: unknown): string[] {
  const result = strings(value);
  if (result.some(f => !/^(?:--expose-gc|--experimental-test-module-mocks|--test-concurrency=[1-9]\d*)$/u.test(f))) throw new Error('MIGRATION_TEST_FLAG_REJECTED');
  return result;
}
export function loadRoutes(root: string): Routes {
  const raw = record(readJson(safeFile(root, 'plans/typescript-migration/test-routing.json')));
  if (raw.schema_version !== 2 || !Array.isArray(raw.entries)) throw new Error('MIGRATION_ROUTING_SCHEMA');
  const entries: Entry[] = raw.entries.map((value: unknown) => {
    const e = record(value);
    if (typeof e.path !== 'string' || !/^(?:tests\/|\.github\/review\/).+\.test\.(?:mjs|mts)$/u.test(e.path)
      || typeof e.mode !== 'string' || !hostNames.has(e.mode)) throw new Error('MIGRATION_TEST_ENTRY');
    for (const field of ['requires_database', 'requires_browser', 'requires_powershell', 'requires_pyyaml']) if (typeof e[field] !== 'boolean') throw new Error('MIGRATION_TEST_REQUIREMENT');
    if(e.requires_ffmpeg!==undefined&&typeof e.requires_ffmpeg!=='boolean')throw new Error('MIGRATION_TEST_REQUIREMENT');
    return { path: e.path, mode: e.mode as Host, node_flags: flags(e.node_flags), requires_database: e.requires_database === true,
      requires_browser: e.requires_browser === true, requires_powershell: e.requires_powershell === true, requires_pyyaml: e.requires_pyyaml === true,...(e.requires_ffmpeg===undefined?{}:{requires_ffmpeg:e.requires_ffmpeg===true}) };
  });
  const current = workspaceFiles(root, p => /^(?:tests\/|\.github\/review\/).+\.test\.(?:mjs|mts)$/u.test(p)).sort();
  const declared = entries.map(e => e.path).sort();
  if (new Set(declared.map(logical)).size !== declared.length || JSON.stringify(current) !== JSON.stringify(declared)) throw new Error('MIGRATION_TEST_INVENTORY_MISMATCH');
  const old = record(JSON.parse(git(root, ['show', ROUTING_BASE + ':plans/typescript-migration/test-routing.json'])) as unknown);
  const required = Object.values(record(old.proposed_groups)).flatMap(strings);
  if(raw.retired_entries!==undefined&&!Array.isArray(raw.retired_entries))throw Error('MIGRATION_RETIREMENT_INVALID');
  const retired:RetiredEntry[]=(raw.retired_entries??[]).map((value:unknown)=>{
    const r=record(value),replacement=strings(r.replacements);
    if(Object.keys(r).sort().join(',')!=='issue,path,reason,replacements'||typeof r.path!=='string'
      ||!required.includes(r.path)||declared.map(logical).includes(logical(r.path))
      ||!Number.isSafeInteger(r.issue)||(r.issue as number)<1||typeof r.reason!=='string'||!RETIREMENT_KINDS.some(kind=>(r.reason as string).startsWith(kind.prefix))
      ||!replacement.length||new Set(replacement).size!==replacement.length||replacement.some(p=>!declared.includes(p)))throw Error('MIGRATION_RETIREMENT_INVALID');
    const prior=git(root,['show',ROUTING_BASE+':'+r.path]),kind=RETIREMENT_KINDS.find(item=>(r.reason as string).startsWith(item.prefix));
    if(!kind?.legacy(prior))throw Error('MIGRATION_RETIREMENT_NOT_LEGACY_UI');
    return {path:r.path,replacements:replacement};
  });
  if(new Set(retired.map(r=>r.path)).size!==retired.length)throw Error('MIGRATION_RETIREMENT_INVALID');
  if (required.some(f => !declared.map(logical).includes(logical(f))&&!retired.some(r=>r.path===f))) throw new Error('MIGRATION_LEGACY_TEST_REMOVED');
  for (const e of entries) { safeFile(root, e.path); if (e.mode === 'SOURCE_HOST' && e.path.endsWith('.mts')) throw new Error('MIGRATION_TYPED_SOURCE_TEST_REQUIRES_MIXED_HOST'); }
  const aliases = record(raw.legacy_commands), pkg = record(readJson(safeFile(root, 'package.json')));
  const original = record(JSON.parse(git(root, ['show', ROUTING_BASE + ':package.json'])) as unknown);
  const originalAliases = Object.entries(record(original.scripts)).filter(([name, command]) => name.startsWith('test:') && typeof command === 'string'
    && (/^node .*--test(?: |$)/u.test(command) || /^node scripts\/p2-g2-synthetic-e2e\.mjs --suite=(?:g2|integration|browser)$/u.test(command))).map(([name]) => name).sort();
  // The old :integration spelling only added --env-file=.env.pilot. Verify
  // both original selections before retiring it. Never load that file in tests.
  const merged=new Set<string>();
  for(let n=3;n<=11;n++){
    const name='test:p1:'+String(n).padStart(3,'0'), oldName=name+':integration';
    const old=parseOriginal(String(record(original.scripts)[oldName]));
    const current=parseOriginal(String(record(original.scripts)[name]));
    if(JSON.stringify(old)!==JSON.stringify(current)||record(aliases[name]).environment!=='ISOLATED_VALUES_NO_ENV_FILE'
      ||Object.hasOwn(record(pkg.scripts),oldName))throw Error('MIGRATION_INTEGRATION_ALIAS_DRIFT');
    merged.add(oldName);
  }
  if (JSON.stringify(Object.keys(aliases).sort()) !== JSON.stringify(originalAliases.filter(name=>!merged.has(name)))) throw new Error('MIGRATION_TEST_ALIAS_INVENTORY_MISMATCH');
  for (const [name, value] of Object.entries(aliases)) {
    const spec = record(value);
    if (!name.startsWith('test:') || spec.original !== record(original.scripts)[name]
      || record(pkg.scripts)[name] !== 'npm run migration:tools && node .build/tools/run-tests.mjs --alias ' + name) throw new Error('MIGRATION_TEST_ALIAS_DRIFT: ' + name);
    const reconstructed = parseOriginal(String(spec.original));
    if (JSON.stringify(flags(spec.node_flags)) !== JSON.stringify(reconstructed.flags)
      || JSON.stringify(strings(spec.patterns)) !== JSON.stringify(reconstructed.patterns)) throw new Error('MIGRATION_TEST_ALIAS_SELECTION_DRIFT: ' + name);
  }
  const frozen = record(raw.frozen_checks);
  if (JSON.stringify(frozen) !== JSON.stringify({ p2016: { mode: 'FROZEN_CHECKOUT', command: ['node', 'scripts/validate-p2-016-historical.mjs'], entry_host: 'SOURCE_HOST', historical_only: true } })) throw new Error('MIGRATION_FROZEN_ROUTE_DRIFT');
  const subprocesses = record(raw.subprocess_entries);
  for (const [entry, targets] of Object.entries(subprocesses)) {
    if (!declared.includes(entry)) throw new Error('MIGRATION_SUBPROCESS_ENTRY_UNKNOWN');
    for (const target of strings(targets)) safeFile(root, target);
  }
  return { entries, selections: record(raw.selections), aliases, frozen, subprocesses,retired };
}
export function parseOriginal(command: string): { flags: string[]; patterns: string[] } {
  if (command.startsWith('node scripts/p2-g2-synthetic-e2e.mjs --suite=')) {
    const suite = command.split('--suite=')[1];
    const pattern = suite === 'g2' ? 'tests/p2-g2-*.test.mjs' : suite === 'integration' ? 'tests/p2-g2-*.integration.test.mjs' : suite === 'browser' ? 'tests/p2-g2-*browser*.test.mjs' : '';
    if (!pattern) throw new Error('MIGRATION_UNSUPPORTED_G2_SUITE');
    return { flags: ['--expose-gc', '--test-concurrency=1'], patterns: [pattern] };
  }
  const parts = command.split(/\s+/u);
  if (parts.shift() !== 'node' || !parts.includes('--test')) throw new Error('MIGRATION_UNSUPPORTED_TEST_ALIAS');
  const selectedFlags = parts.filter(p => p.startsWith('--') && p !== '--test' && p !== '--env-file=.env.pilot');
  const patterns = parts.filter(p => !p.startsWith('--'));
  flags(selectedFlags);
  if (!patterns.length || patterns.some(p => !/^tests\/[\w./*-]+\.test\.mjs$/u.test(p))) throw new Error('MIGRATION_UNSUPPORTED_TEST_PATTERN');
  return { flags: selectedFlags, patterns };
}
export function expandPatterns(patterns: string[], entries: Entry[],retired:RetiredEntry[]=[]): Entry[] {
  const selected = new Map<string, Entry>();
  for (const pattern of patterns) {
    const re = new RegExp('^' + pattern.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('[^/]*') + '$', 'u');
    const matches = entries.filter(e => re.test(logical(e.path)));
    for(const r of retired.filter(r=>re.test(logical(r.path))))for(const path of r.replacements){const entry=entries.find(e=>e.path===path);if(!entry)throw Error('MIGRATION_RETIREMENT_INVALID');matches.push(entry);}
    if (!matches.length) throw new Error('MIGRATION_EMPTY_TEST_PATTERN: ' + pattern);
    for (const entry of matches) selected.set(entry.path, entry);
  }
  return [...selected.values()].sort((a,b) => a.path.localeCompare(b.path, 'en'));
}
export function select(routes: Routes, kind: 'alias' | 'selection', name: string): Selection {
  if (kind === 'alias') {
    const spec = record(routes.aliases[name]);
    return { entries: expandPatterns(strings(spec.patterns), routes.entries,routes.retired), flags: flags(spec.node_flags), label: name };
  }
  const names = strings(routes.selections[name]);
  if (!names.length) throw new Error('MIGRATION_EMPTY_SELECTION');
  return { label: name, flags: [], entries: names.map(p => {
    const e = routes.entries.find(v => logical(v.path) === logical(p));
    if (!e) throw new Error('MIGRATION_SELECTION_UNKNOWN_ENTRY: ' + p);
    return e;
  }) };
}
export function testEnvironment(root: string, entries: Entry[], input: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','HOME','USERPROFILE','TEMP','TMP','TMPDIR','LOCALAPPDATA','APPDATA','LANG','LC_ALL','TZ','npm_config_cache','PYTHONDONTWRITEBYTECODE']) {
    if (input[name] !== undefined) result[name] = input[name];
  }
  // No .env loading, NODE_OPTIONS, provider credentials or production flags.
  if (entries.some(e => e.requires_database)) {
    const raw = input.PILOT_DATABASE_URL;
    if (input.TS_MIGRATION_TEST_DB_ISOLATED !== '1' || !raw) throw new Error('MIGRATION_ISOLATED_DATABASE_REQUIRED');
    const url = new URL(raw);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1','localhost','[::1]'].includes(url.hostname.toLowerCase())
      || !url.pathname || url.search || url.hash) throw new Error('MIGRATION_TEST_DATABASE_NOT_LOOPBACK');
    result.PILOT_DATABASE_URL = raw;
  }
  if (input.TS_MIGRATION_BROWSER_EXECUTABLE) result.TS_MIGRATION_BROWSER_EXECUTABLE = input.TS_MIGRATION_BROWSER_EXECUTABLE;
  if (process.platform === 'win32' && entries.some(entry => entry.requires_browser) && input.TS_MIGRATION_WINDOWS_SOFTWARE_GRAPHICS === '1') {
    result.TS_MIGRATION_WINDOWS_SOFTWARE_GRAPHICS = '1';
  }
  if(entries.some(entry=>entry.requires_ffmpeg)){
    for(const name of ['H5_MEDIA_FFMPEG','H5_MEDIA_FFPROBE'] as const){
      const value=input[name];if(!value||!path.isAbsolute(value)||/[\x00-\x1f\x7f]/u.test(value))throw new Error('MIGRATION_H5_MEDIA_TOOL_REQUIRED: '+name);
      result[name]=value;
    }
  }
  result.TS_MIGRATION_TEST_SOURCE_ROOT = root;
  result.TS_MIGRATION_TEST_RUNTIME_ROOT = path.join(root, '.build/runtime');
  return result;
}
export function execution(root: string, entry: Entry, reference = false): { cwd: string; file: string; mode: string } {
  const source = reference || entry.mode === 'SOURCE_HOST';
  if (reference && entry.path.endsWith('.mts')) throw new Error('MIGRATION_TYPED_TEST_HAS_NO_SOURCE_REFERENCE');
  const cwd = source ? root : path.join(root, '.build/runtime');
  return { cwd, file: safeFile(cwd, source ? entry.path : outputPath(entry.path)), mode: reference ? 'REFERENCE_SOURCE_NOT_MIGRATION_PROOF' : entry.mode };
}
