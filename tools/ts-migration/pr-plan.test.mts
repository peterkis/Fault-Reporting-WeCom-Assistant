import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {databaseMatrix,databaseShards,diff,isWindowsDesktopGraphics,localPlan,parseDiff,parsePolicy,planChanges,prExecution} from './pr-plan.mjs';
import {isWindowsDesktopEntry,loadRoutes} from './routing.mjs';
import {hash,sourceRoot,record} from './common.mjs';
import {verifiedFiles} from './resume-selection.mjs';

const root=sourceRoot(),routes=loadRoutes(root);
const raw=()=>JSON.parse(readFileSync(path.join(root,'plans/testing-policy.json'),'utf8')) as unknown;
const parse=(input:unknown)=>parsePolicy(input,routes);
const policy=()=>parse(raw());
const plan=(...paths:string[])=>planChanges(policy(),routes,paths.map(p=>({status:'M',paths:[p]})));
const paths=(p:ReturnType<typeof plan>)=>p.selection.entries.map(e=>e.path);
test('authentication changes cover desktop expiry and logout and the authenticated three-role host',()=>{
  for(const input of ['app/pc-admin/desktop/main.mts','app/server/src/p2-016-workbench-wecom-auth.mts','app/pc-admin/src/login/main.ts']){
    const selected=paths(plan(input));
    for(const flow of ['auth','logout'])assert.ok(selected.includes('tests/workbench-desktop-session-'+flow+'.browser.test.mts'),input);
  }
  for(const input of ['app/server/scripts/human-workbench-role.mts','app/server/src/p2-g1-runtime.mts','app/server/src/human-workbench-configuration.mts']){
    const selected=paths(plan(input));
    for(const file of ['configuration','process.browser','directory.browser'])assert.ok(selected.includes('tests/human-workbench-'+file+'.test.mts'),input+' '+file);
  }
});

test('local levels keep focused coverage and leave the PR union unchanged',()=>{
  const policyData=policy(),pr=plan('app/server/src/manual-reporter-suggestions.mts');
  const before=structuredClone(pr);
  const direct=localPlan(policyData,routes,pr,'L1'),batch=localPlan(policyData,routes,pr,'L2');
  assert.deepEqual(direct.selection.entries.map(e=>e.path),['tests/wbint-t18-reporter-candidates.integration.test.mts']);
  assert.ok(batch.selection.entries.some(e=>e.path==='tests/t18-candidate-proof-resources.test.mts'));
  assert.ok(batch.selection.entries.some(e=>e.path==='tests/human-workbench-process.browser.test.mts'));
  assert.ok(batch.selection.entries.some(e=>e.path==='tests/human-workbench-directory.browser.test.mts'));
  assert.equal(batch.requirements.windows,false);
  assert.equal(batch.blocked,null);
  assert.deepEqual(pr,before);
  assert.ok(batch.deferred.length>0);
});
test('local planning never silently accepts an unmapped path, invalid entry or native change',()=>{
  const p=policy(),unknown=plan('app/server/src/a-new-capability.mts');
  assert.equal(localPlan(p,routes,unknown,'L2').blocked,'SPECIFY_DIRECT_TESTS');
  assert.throws(()=>localPlan(p,routes,unknown,'L2',['not-registered']),/LOCAL_ENTRY_INVALID/);
  assert.equal(localPlan(p,routes,unknown,'L2',['tests/p2-006-workbench.test.mjs']).blocked,null);
  assert.equal(localPlan(p,routes,plan('app/pc-admin/desktop/main.mts'),'L2').blocked,'NATIVE_L3_REQUIRED');
  const packages=plan('package.json','package-lock.json');
  assert.equal(localPlan(p,routes,packages,'L2').blocked,'NATIVE_L3_REQUIRED');
  assert.equal(localPlan(p,routes,packages,'L2',[],true).requirements.windows,false);
  assert.equal(localPlan(p,routes,plan('docs/new.md'),'L2').requirements.build,false);
  const file='tests/t18-candidate-proof-resources.test.mts';
  const list=localPlan(p,routes,plan(file,'app/server/src/manual-reporter-selection.mts'),'L2',[file]);
  assert.equal(list.selection.entries.filter(e=>e.path===file).length,1);
});
test('resume checks the manifest, actual file, TAP and later failures before reusing a pass',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'local-validation-'));
  try{
    const entry=routes.entries.find(e=>e.mode==='SOURCE_HOST');assert.ok(entry);
    const file=path.join(dir,entry.path);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,'fixture');
    const report=path.join(dir,'report'),later=path.join(dir,'later');
    mkdirSync(report);mkdirSync(later);
    const prefix='001-'+path.basename(entry.path),tap='# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n';
    const row={path:entry.path,mode:entry.mode,executable:process.execPath,status:'PASS',exit_code:0,signal:null,case_count:1,
      source_sha256:hash('fixture'),executed_sha256:hash('fixture'),tap_path:prefix+'.tap',tap_sha256:hash(tap),
      case_trace_path:prefix+'.cases.jsonl',case_trace_sha256:hash('{}\n'),stderr_path:prefix+'.stderr',stderr_sha256:hash('')};
    const evidence={manifest_sha256:'same',representation:'EXPLICIT_ROUTED_HOSTS',files:[row]};
    writeFileSync(path.join(report,'summary.json'),JSON.stringify(evidence));
    writeFileSync(path.join(later,'summary.json'),JSON.stringify({...evidence,files:[{...row,status:'FAIL'}]}));
    writeFileSync(path.join(report,row.tap_path),tap);writeFileSync(path.join(report,row.case_trace_path),'{}\n');
    writeFileSync(path.join(report,row.stderr_path),'');
    const seen=(dirs=[report],digest='same')=>verifiedFiles(dir,[entry],dirs,digest).size;
    assert.equal(seen(),1);assert.equal(seen([report,later]),0);
    assert.throws(()=>seen([report],'different'),/RESUME_ARTIFACT_MISMATCH/);
    writeFileSync(file,'new');assert.equal(seen(),0);writeFileSync(file,'fixture');
    writeFileSync(path.join(report,row.tap_path),'changed');assert.throws(()=>seen(),/RESUME_EVIDENCE_DRIFT/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('role-timeout production changes keep their existing lane and select the PostgreSQL regression', () => {
  for (const [file, lane] of [
    ['app/server/scripts/db-role-timeouts.mts', 'core'],
    ['app/server/scripts/migration-database.mts', 'core'],
    ['app/server/scripts/perf-board.mts', 'core'],
    ['app/server/src/platform/postgres-maintenance.mts', 'mvp'],
  ] as const) {
    const selected = plan(file);
    assert.ok(selected.profiles.includes(lane));
    assert.ok(selected.requirements.database);
    assert.ok(paths(selected).includes('tests/card42b-role-timeouts.integration.test.mts'));
  }
});
test('documentation never prepares application resources or application build',()=>{
  const p=plan('docs/api/new-guide.md','plans/example/执行记录.md','plans/example/trace.png','adr/decision-diagram.svg','docs/ui/evidence/new.png','.github/review/README.md','app/pc-admin/README.md','app/h5/README.md','docs/agents/baseline-history.md','app/pc-admin/docs/screenshot.png');
  assert.equal(p.lane,'docs');assert.equal(p.build,false);assert.deepEqual(p.selection.entries,[]);
  assert.deepEqual(p.requirements,{database:false,browser:false,pyyaml:false,ffmpeg:false,windows:false,desktop_test:false,desktop_package:false});
  assert.ok(p.not_selected.every(e=>e.reason.startsWith('NOT_SELECTED')));
});
test('PC covers current commands, authorization and UNKNOWN without unrelated H5 or Incident',()=>{
  const p=plan('app/pc-admin/src/features/tickets/Ticket.tsx');
  assert.ok(p.build&&p.requirements.database&&p.requirements.browser);
  assert.ok(paths(p).some(s=>s.includes('unknown'))&&paths(p).some(s=>s.includes('authority')));
  assert.ok(paths(p).some(s=>s.includes('realtime-tracer')),'SSE identity and scoped recovery remain covered');
  assert.ok(paths(p).every(s=>!s.includes('h5')&&!s.includes('incident')));assert.equal(p.requirements.ffmpeg,false);
  const resource=plan('app/pc-admin/src/features/evidence/icon.svg');assert.ok(resource.build&&resource.profiles.includes('pc'));
});
test('H5 flow requests its media dependency and never native desktop',()=>{
  const p=plan('app/h5/src/pages/Result.tsx');assert.equal(p.requirements.windows,false);
  assert.ok(p.requirements.ffmpeg&&p.requirements.browser&&p.requirements.database);
  assert.ok(paths(p).includes('tests/yxx-h5-flow.integration.test.mts'));
  assert.ok(!paths(p).some(s=>s.includes('electron')));
});
test('identity and transaction expand to real service/PG and browser checks',()=>{
  for(const file of ['app/server/src/p2-016-auth.mts','app/server/src/commands/transaction.mts']){
    const p=plan(file);assert.ok(p.requirements.database&&p.requirements.browser);
    assert.ok(paths(p).some(s=>s.includes('atomic-rollback'))&&paths(p).some(s=>s.includes('workbench-auth')));
  }
});
test('SQL, shared assembly, lock and compiler changes reach the MVP union',()=>{
  for(const file of ['database/migrations/999-new.sql','shared/runtime.mts','package-lock.json','tsconfig.base.json','app/server/src/p2-016-runtime.mts','app/server/src/p2-g2-service-loop-assembly.mts']){
    const p=plan(file);assert.equal(p.build,true);assert.equal(p.lane,'database');
    assert.ok(paths(p).some(s=>s.includes('h5-flow'))&&paths(p).some(s=>s.includes('notification-policy')));
  }
});
test('notification risks include UNKNOWN, recipient authority and privacy admission',()=>{
  const p=plan('app/server/src/notification-sender.mts');
  for(const word of ['sender-unknown','notification-identity','notification-policy','exception-authorization'])assert.ok(paths(p).some(s=>s.includes(word)),word);
});
test('a new unrecognized production module gets a nonempty broader MVP fallback',()=>{
  for(const file of ['future-service/main.mts','future-service/assets/icon.svg','future-service/evidence/icon.svg','web/p2-reporter/assets/status.png']){
    const p=plan(file);assert.ok(p.build&&p.selection.entries.length>20,file);
    assert.match(p.reasons[0]?.reason??'',/Unknown path/u);assert.ok(p.profiles.includes('mvp'));
  }
});
test('multiple modules union entries once and keep original host/flags requirements',()=>{
  const p=plan('app/pc-admin/src/Test.tsx','app/h5/src/Test.tsx','app/server/src/commands/test.mts','app/pc-admin/src/Other.tsx');
  const expected=new Set([...paths(plan('app/pc-admin/src/Test.tsx')),...paths(plan('app/h5/src/Test.tsx')),...paths(plan('app/server/src/commands/test.mts'))]);
  assert.deepEqual(new Set(paths(p)),expected);assert.equal(paths(p).length,expected.size);
  for(const entry of p.selection.entries)assert.deepEqual(entry,routes.entries.find(e=>e.path===entry.path));
});
test('real Git NUL differences preserve rename origins, deletes, additions and Chinese paths',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'pr-plan-git-'));
  const git=(args:string[])=>execFileSync('git',args,{cwd:dir,encoding:'utf8',windowsHide:true});
  try{
    git(['init','-q']);git(['config','user.email','fixture@example.invalid']);git(['config','user.name','fixture']);
    mkdirSync(path.join(dir,'app/pc-admin/src'),{recursive:true});mkdirSync(path.join(dir,'docs'));
    writeFileSync(path.join(dir,'app/pc-admin/src/旧名字.tsx'),'unique production content\n');writeFileSync(path.join(dir,'shared.mts'),'delete me\n');
    git(['add','.']);git(['commit','-qm','base']);const base=git(['rev-parse','HEAD']).trim();
    git(['mv','app/pc-admin/src/旧名字.tsx','docs/中文.md']);git(['rm','shared.mts']);writeFileSync(path.join(dir,'新增.md'),'record\n');git(['add','.']);git(['commit','-qm','head']);
    const result=diff(dir,base);assert.ok(result.changes.some(c=>c.status==='R100'&&c.paths[0]==='app/pc-admin/src/旧名字.tsx'&&c.paths[1]==='docs/中文.md'));
    assert.ok(result.changes.some(c=>c.status==='D'&&c.paths[0]==='shared.mts'));assert.ok(result.changes.some(c=>c.status==='A'&&c.paths[0]==='新增.md'));
    assert.ok(planChanges(policy(),routes,result.changes).build,'rename into docs cannot hide production origin');
    for(const bad of ['', '--all', 'missing-base'])assert.throws(()=>diff(dir,bad));
    assert.throws(()=>diff(dir,base,'missing-head'));
    writeFileSync(path.join(dir,'app/pc-admin/src/dirty.tsx'),'uncommitted production change');
    const execution=spawnSync(process.execPath,[path.join(root,'.build/tools/pr-plan.mjs'),'--base',base,'--run','--report-dir',path.join(dir,'report')],{cwd:dir,encoding:'utf8',windowsHide:true});assert.notEqual(execution.status,0);assert.match(execution.stderr,/PR_EXECUTION_REQUIRES_CLEAN_HEAD/u);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('invalid profiles, missing entries and empty business execution fail before running',()=>{
  const r=record(raw());const rules=r.rules;assert.ok(Array.isArray(rules));record(rules[0]).profiles=['missing'];assert.throws(()=>parse(r),/UNKNOWN_PROFILE/u);
  const p=policy(),core=p.profiles['core'];assert.ok(core);core.selections=['missing'];assert.throws(()=>planChanges(p,routes,[]));
  const missing=structuredClone(routes);missing.selections['pr-core']=['tests/not-registered.test.mts'];assert.throws(()=>planChanges(policy(),missing,[]),/MISSING_ENTRY/u);
  const empty=policy(),emptyCore=empty.profiles['core'];assert.ok(emptyCore);emptyCore.selections=[];assert.throws(()=>planChanges(empty,routes,[]),/EMPTY_PROFILE/u);
  const fallback=policy();fallback.fallback=['docs'];assert.throws(()=>planChanges(fallback,routes,[]),/FALLBACK_MUST_EXECUTE/u);
  assert.throws(()=>parseDiff('M\0unterminated'));assert.throws(()=>parseDiff('R100\0only-one\0'));
  const cli=spawnSync(process.execPath,[path.join(root,'.build/tools/pr-plan.mjs')],{cwd:root,encoding:'utf8',windowsHide:true});assert.notEqual(cli.status,0);assert.match(cli.stderr,/PR_BASE_REQUIRED/u);
  const mismatch=spawnSync(process.execPath,[path.join(root,'.build/tools/pr-plan.mjs'),'--base','HEAD^','--head','HEAD^'],{cwd:root,encoding:'utf8',windowsHide:true});assert.notEqual(mismatch.status,0);assert.match(mismatch.stderr,/PR_HEAD_CHECKOUT_MISMATCH/u);
});
// Representative #209 name-status rows which activate the broad profiles without changing a gated input.
const broadDiff=parseDiff(`M app/server/scripts/fk-indexes-migrate.mts
M app/server/scripts/p2-007-migrate.mjs
M app/server/src/p2-016-ticket-query.mts
A database/migrations/075_ticket_terminal_at.sql
M plans/typescript-migration/test-routing.json
M tests/helpers/p2-015-postgres-harness.mjs
M tests/pc-admin-card37b-surfaces.browser.test.mts
M tests/pc-admin-card39c-owner.browser.test.mts
M tests/pc-admin-electron.browser.test.mts
M tests/visual/fixture.mts
M tests/wbint-t39-activity.integration.test.mts
M tests/yxx-h5-v2.integration.test.mts
M tools/ts-migration/routing.mts`.replace(/[ \n]/gu,'\0')+'\0');

const gateCases:Record<string,string[]>={
  'tests/p2-007-staff-directory-process-options.test.mjs':['app/server/src/p2-007-third-party-staff-directory.mts','app/server/src/p2-007-staff-directory-store.mts'],
  'tests/p2-007-staff-directory-sync.test.mjs':['app/server/src/p2-007-staff-directory-sync.mts'],
  'tests/p2-007-staff-directory-worker.test.mjs':['app/server/src/p2-015-worker.mts'],
  'tests/p2-007-third-party-staff-directory.test.mjs':['app/server/src/p2-007-third-party-staff-directory-adapter.mts','tests/helpers/p2-007-directory-fixture.mjs'],
  'tests/p2-015-contact-journey.test.mjs':['app/server/src/p2-015-contact-journey.mts','app/server/src/p2-015-reporter-profile.mts'],
  'tests/p2-015-worker.test.mjs':['app/server/src/p2-015-worker.mts','app/server/src/p2-007-domain-utils.mts'],
  'tests/pc-admin-card37b-shortcuts.test.mts':['app/pc-admin/src/features/efficiency/shortcuts.ts','tests/helpers/card37b-shortcut-module.mts'],
  'tests/pc-admin-card39c-bridge.test.mts':['app/pc-admin/src/features/hover-cards/hover-card-store.tsx','tests/fixtures/card39c-bridge-probe.tsx','docs/api/platform/auth-health.md'],
  'tests/pc-admin-motion-policy.test.mts':['app/pc-admin/motion-token-rule.mts','app/pc-admin/src/design/tokens.css'],
  'tests/pc-admin-motion-tools.test.mts':['app/pc-admin/src/design/motion/flip.ts','tests/helpers/browser-animations.mts','tests/helpers/motion-filmstrip.mts'],
  'tests/pc-admin-copy-terms.test.mts':['app/pc-admin/src/app/DiagnosticCopy.tsx','tests/helpers/pc-admin-plain-state.mts','plans/pc-admin-design-v21/card-35c-plain-state-whitelist.json'],
  'tests/pc-admin-navigation-guard.test.mts':['app/pc-admin/src/app/navigation-guard.mts'],
  'tests/pc-admin-presence-store.test.mts':['app/pc-admin/src/features/activity/presence-store.ts'],
  'tests/wbint-t39-activity-batch-view.test.mts':['app/server/src/workbench-activity.mts','contracts/workbench_activity_person.schema.json'],
  'tests/wbint-t39-activity-capacity.test.mts':['app/server/src/workbench-activity.mts'],
  'tests/wbint-t39-activity-hint-throttle.test.mts':['app/server/src/p2-003-realtime-sse.mts','app/server/src/p2-003-realtime-event-log.mts'],
  'tests/wbint-t39-activity-service.test.mts':['app/server/src/workbench-activity.mts'],
  'tests/wbint-t39-online-colleagues.test.mts':['tests/helpers/p2-016-schema-assert.mjs','contracts/workbench_online_view.schema.json'],
  'tests/yxx-h5-frontend.test.mts':['app/h5/src/hooks/useGreeting.ts','tests/helpers/h5-pure-module-loader.mts','app/h5/design-baseline/sha256.json','app/h5/compile-i18n.ts'],
  'tests/yxx-h5-static.test.mts':['app/server/src/yxx-h5-static.mts','app/server/src/static-encoding.mts'],
  'tools/ts-migration/design-system.test.mts':['docs/ui/design-system.md','app/pc-admin/src/design/tokens.css','app/pc-admin/eslint.config.mjs','package.json','package-lock.json','tools/ts-migration/design-system.mts'],
  'desktop:test':['app/pc-admin/desktop/policy.mts','.github/workflows/types-migration.yml'],
  'desktop:package':['app/pc-admin/desktop/desktop.ps1','app/pc-admin/desktop/installer.nsh','.github/workflows/types-migration.yml'],
};
function executed(p:ReturnType<typeof plan>,file:string):boolean{
  if(file==='desktop:test')return p.requirements.desktop_test;
  if(file==='desktop:package')return p.requirements.desktop_package;
  return p.tools.includes(file)||paths(p).includes(file);
}
test('broad #209 profiles explain every omitted gate and retain integration and browser coverage',()=>{
  const p=planChanges(policy(),routes,broadDiff);
  assert.deepEqual(new Set(p.gated.map(g=>g.path)),new Set(Object.keys(gateCases)));
  for(const g of p.gated){assert.equal(g.status,'GATED_NOT_SELECTED',g.path);assert.ok(g.reason.trim(),g.path);assert.equal(executed(p,g.path),false,g.path);}
  assert.ok(p.requirements.windows&&p.requirements.database&&p.requirements.browser);
  for(const file of [...policy().required.flatMap(r=>r.paths),
    'tests/wbint-t39-activity-batch-view.integration.test.mts','tests/wbint-t39-activity-http-boundaries.integration.test.mts',
    'tests/yxx-h5-flow.integration.test.mts','tests/yxx-h5-migrate.integration.test.mts','tests/p2-007-third-party-staff-directory.integration.test.mjs',
    'tests/p2-016-workbench-http.integration.test.mjs','tests/pc-admin-card37b-surfaces.browser.test.mts','tests/pc-admin-card39c-owner.browser.test.mts',
    'tests/readiness-cost-drift.integration.test.mts','tests/visual-regression.test.mts','tests/workbench-desktop-session.browser.test.mts','tests/workbench-desktop-session.gpu.browser.test.mts',
  ])assert.ok(paths(p).includes(file),file);
});
test('each gate runs on its own inputs and a direct file edit, even outside its broad profile',()=>{
  for(const [file,sources] of Object.entries(gateCases))for(const source of file.startsWith('desktop:')?sources:[file,...sources]){
    const p=plan(source),g=p.gated.find(g=>g.path===file);
    assert.equal(g?.status,'GATED_SELECTED',file+' <- '+source);assert.equal(g.matched_path,source);assert.ok(executed(p,file),file);
  }
});
const rootDependencyGates=[
  'tests/pc-admin-card37b-shortcuts.test.mts','tests/pc-admin-card39c-bridge.test.mts',
  'tests/pc-admin-motion-policy.test.mts','tests/pc-admin-motion-tools.test.mts',
  'tests/pc-admin-copy-terms.test.mts','tests/pc-admin-presence-store.test.mts','tests/yxx-h5-frontend.test.mts',
  'tools/ts-migration/design-system.test.mts','desktop:test','desktop:package',
];
test('each root manifest selects the gates which consume root-installed dependencies',()=>{
  for(const manifest of ['package.json','package-lock.json']){
    const p=plan(manifest),selected=p.gated.filter(g=>g.status==='GATED_SELECTED');
    assert.deepEqual(new Set(selected.map(g=>g.path)),new Set(rootDependencyGates),manifest);
    for(const g of selected){assert.equal(g.matched_path,manifest);assert.ok(executed(p,g.path),g.path);}
  }
});
test('#209 also touched the shared activity validator and root package manifests',()=>{
  const overlap=['app/server/src/p2-016-domain-contracts.mts','package.json','package-lock.json'];
  const p=planChanges(policy(),routes,[...broadDiff,...overlap.map(path=>({status:'M',paths:[path]}))]);
  const expected=[...Object.keys(gateCases).filter(path=>path.startsWith('tests/wbint-t39-')),...rootDependencyGates];
  assert.deepEqual(new Set(p.gated.filter(g=>g.status==='GATED_SELECTED').map(g=>g.path)),new Set(expected));
  for(const file of expected)assert.ok(executed(p,file),file);
});
test('the bridge probe covers workbench sources, Vite configs and entry points',()=>{
  const bridge='tests/pc-admin-card39c-bridge.test.mts';
  for(const source of ['src/features/conversations/client.ts','src/assets/yixiaoxiu-favicon.svg','src/feedback-recovery.ts','src/main.tsx','index.html','vite.config.ts','vite.login.config.ts']){
    const input='app/pc-admin/'+source,p=plan(input);
    assert.equal(p.gated.find(g=>g.path===bridge)?.matched_path,input);
    assert.ok(paths(p).includes(bridge),input);
  }
});
test('directory triggers ignore Markdown and READMEs while declared document inputs select their readers',()=>{
  for(const file of ['app/pc-admin/desktop/README.md','app/h5/design-baseline/README.md','app/pc-admin/src/design/README.md',
    'app/pc-admin/src/design/components/Button/notes.md','app/pc-admin/desktop/assets/README']){
    const p=plan(file);
    assert.ok(p.gated.every(g=>g.status==='GATED_NOT_SELECTED'&&!executed(p,g.path)),file);
  }
  const bridge='tests/pc-admin-card39c-bridge.test.mts',design='tools/ts-migration/design-system.test.mts';
  for(const [file,readers] of [['docs/api/platform/auth-health.md',[bridge]],['docs/ui/design-system.md',[bridge,design]]] as const){
    const p=plan(file);
    assert.deepEqual(p.gated.filter(g=>g.status==='GATED_SELECTED').map(g=>g.path),readers);
    for(const reader of readers)assert.ok(executed(p,reader),reader);
  }
});
test('a gated tool alone plans a build and runs in the no-database lane',()=>{
  const p=policy(),tool='tools/ts-migration/design-system.test.mts';
  p.gated=p.gated.filter(g=>g.path===tool);
  const result=planChanges(p,routes,[{status:'M',paths:['docs/ui/design-system.md']}]);
  assert.equal(result.build,true);assert.equal(result.lane,'no-database');
  assert.deepEqual(result.selection.entries,[]);assert.deepEqual(result.tools,[tool]);
});
const withGate=(path:string,triggers:string[])=>({...record(raw()),gated:[{path,triggers,reason:'fixture'}]});
test('gate validation rejects protected route names, resource flags and members of every required list',()=>{
  const file='tests/pc-admin-navigation-guard.test.mts',unit=routes.entries.find(e=>e.path===file);assert.ok(unit);
  for(const route of [
    {...unit,path:'tests/example.integration.test.mjs'},{...unit,path:'tests/example.browser.test.mts'},
    {...unit,requires_database:true},{...unit,requires_browser:true},{...unit,path:'tests/visual-regression.test.mts'},
  ]){
    const fixture={...routes,entries:[...routes.entries.filter(e=>e.path!==route.path),route]};
    assert.throws(()=>parsePolicy(withGate(route.path,['.']),fixture),/PR_GATED_PROTECTED_ROUTE/u,route.path);
  }
  for(const risk of policy().required)for(const path of risk.paths){
    assert.throws(()=>parse(withGate(path,['.'])),/PR_REQUIRED_IN_GATED/u,path);
  }
});
test('deleting a gated test or tool fails planning even with its registration intact',()=>{
  for(const path of ['tests/pc-admin-navigation-guard.test.mts','tools/ts-migration/design-system.test.mts']){
    assert.throws(()=>planChanges(policy(),routes,[{status:'D',paths:[path]}]),{message:'PR_GATED_PATH_DELETED: '+path});
  }
});
test('gate validation rejects unknown and triggerless entries and handles both sides of renames',()=>{
  const file='tests/pc-admin-navigation-guard.test.mts';
  for(const unknown of ['tests/unknown.test.mts','tools/ts-migration/unknown.test.mts','desktop:unknown'])assert.throws(()=>parse(withGate(unknown,['.'])),/PR_GATED_UNKNOWN_PATH/u);
  assert.throws(()=>parse(withGate(file,[])),/PR_GATED_TRIGGER_REQUIRED/u);
  const missing={...routes,entries:routes.entries.filter(e=>e.path!==file)};
  assert.throws(()=>parsePolicy(withGate(file,['.']),missing),/PR_GATED_UNKNOWN_PATH/u);
  const own=parse(withGate(file,['^tests/pc-admin-navigation-guard\\.test\\.mts$']));
  for(const [status,changed,selected] of [['M',[file],true],['R100',[file,'docs/moved.md'],false],['R100',['old.mts',file],true]] as const){
    const p=planChanges(own,routes,[{status,paths:[...changed]}]);assert.equal(executed(p,file),selected,status);
  }
});

test('historical-only checks cannot silently enter defaults, but a direct edit of a still-applicable one selects it explicitly',()=>{
  const p=policy(),h=p.history.find(h=>h.path==='tests/t35-late-read-denial.browser.test.mts');assert.ok(h?.applicable);
  assert.equal(p.history.filter(row=>row.class==='historical').length,4);
  assert.ok(p.history.filter(row=>row.class==='historical').every(row=>row.path.startsWith('tests/yxx-ss-009-')));
  assert.ok(!paths(plan('app/pc-admin/src/Feature.tsx')).includes(h.path));
  const direct=plan(h.path);assert.ok(paths(direct).includes(h.path));assert.equal(direct.history.find(r=>r.path===h.path)?.status,'DIRECT_CHANGE_REQUIRES_CHECK');
  const altered=structuredClone(routes);altered.selections['pr-pc']=[h.path];assert.throws(()=>planChanges(p,altered,[]),/HISTORY_IN_DEFAULT/u);
  const current=plan('app/pc-admin/src/Feature.tsx');for(const replacement of h.replacement)assert.ok(paths(current).includes(replacement));
  const presence=plan('app/server/src/workbench-activity-service.mts');assert.ok(paths(presence).includes('tests/wbint-t39-activity.integration.test.mts'));assert.ok(paths(presence).includes('tests/wbint-t39-activity-lifecycle.browser.test.mts'));
});

const status=(p:ReturnType<typeof plan>,file:string)=>p.history.find(h=>h.path===file)?.status;
test('a legacy test edited only for copy is reported, not executed, and never silently dropped',()=>{
  for(const file of ['tests/wbint-t27-unknown.browser.test.mts','tests/t28-followup-draft.browser.test.mts','tests/t37-shared-time-card-list.browser.test.mts','tests/conversation-inbox.browser.test.mts']){
    const p=plan(file);assert.ok(!paths(p).includes(file),file);assert.equal(status(p,file),'EDITED_NOT_SELECTED',file);
    assert.ok(p.history.find(h=>h.path===file)?.reason.length,file);
    assert.ok(p.build&&paths(p).length>0,'the PC profile still runs; an edit never becomes an empty pass');
  }
  // A UI-only change to a default-off or enhanced feature leaves its classified tests on demand.
  const ui=plan('app/pc-admin/src/features/incident-candidates/CandidateDetail.tsx','app/pc-admin/src/features/follow-up/SharedFollowUp.tsx');
  assert.ok(!paths(ui).some(p=>/wbint-t27-|t37-/u.test(p)));assert.equal(status(ui,'tests/wbint-t27-unknown.browser.test.mts'),'HISTORICAL_ONLY_NOT_SELECTED');
  // A current MVP test edited for copy still runs: only classified legacy tests can be excluded.
  const current=plan('tests/t11-completion.browser.test.mts');assert.ok(paths(current).includes('tests/t11-completion.browser.test.mts'));
});
test('on-demand entries still run when their risk area changes, with or without a test edit',()=>{
  for(const [file,source] of [['tests/t37-shared-time-card-list.browser.test.mts','app/server/src/workbench-follow-up-schedules.mts'],['tests/wbint-t34-follow.integration.test.mts','app/server/src/workbench-follow.mts'],['tests/t07-takeover.integration.test.mts','app/server/src/workbench-ticket-takeover.mts'],['tests/t07-draft-recovery.browser.test.mts','app/pc-admin/src/features/drafts/use-note-draft.ts']] as const){
    for(const p of [plan(source),plan(file,source)]){
      assert.equal(p.history.find(h=>h.path===file)?.class,'on-demand',file);
      assert.ok(paths(p).includes(file),file);
      assert.equal(status(p,file),'RISK_AREA_CHANGED_SELECTED',file);
    }
  }
});
test('out-of-scope risk changes are reported for manual execution, including when the test is edited',()=>{
  for(const [source,file] of [
    ['app/server/scripts/incident-delivery-control-migrate.mts','tests/wbint-t33-incident-delivery-reload-recovery.browser.test.mts'],
    ['app/server/src/p2-012-incident-command-service.mts','tests/wbint-t27-unknown.browser.test.mts'],
    ['contracts/workbench_incident_public_progress_command.schema.json','tests/wbint-t31-contracts.test.mts'],
    ['contracts/workbench_incident_owner_transfer_command.schema.json','tests/wbint-t29-contracts.test.mts'],
  ] as const){
    for(const p of [plan(source),plan(file,source)]){
      const reported=p.history.find(h=>h.path===file);
      assert.equal(reported?.class,'out-of-scope',file);
      assert.equal(reported.status,'RISK_AREA_CHANGED_ON_DEMAND',source);
      assert.match(reported.reason,/on-demand/u);
      assert.ok(!paths(p).includes(file),file);
    }
  }
});
test('an unrelated PC change keeps Incident, enhanced and old-candidate tests out of the default selection',()=>{
  const p=plan('app/pc-admin/src/features/tickets/Ticket.tsx'),selected=new Set(paths(p));
  for(const h of policy().history)if(!h.applicable){assert.ok(!selected.has(h.path),h.path);assert.equal(status(p,h.path),'HISTORICAL_ONLY_NOT_SELECTED');}
  assert.ok(!paths(plan('app/server/src/notification-sender.mts')).some(s=>/incident/u.test(s)),'Incident delivery stays out of the notification profile');
});
test('earlier T-numbered and conversation workbench tests stay in the PC profile instead of the wide MVP fallback',()=>{
  for(const file of ['tests/t06-assignment-recovery.browser.test.mts','tests/t18-postcommit-refusal.browser.test.mts','tests/all43-command-epoch.browser.test.mts','tests/conversation-inbox-contract.test.mts']){
    const p=plan(file);assert.deepEqual(p.profiles,['pc'],file);assert.doesNotMatch(p.reasons[0]?.reason??'',/Unknown path/u);
  }
  const receipt=plan('docs/ui/evidence/v227-card34/copy/receipt-34c-copy.json');assert.equal(receipt.build,false);assert.deepEqual(receipt.profiles,['docs']);
  const directory=plan('app/server/src/p2-007-staff-directory-store.mts');assert.ok(directory.selections.includes('t02-baseline'),'the retired directory workflow coverage moved into the plan');
});
test('the still-mounted V1 self-service API keeps its current tests; only SS009 evidence tooling is historical',()=>{
  const api=['tests/yxx-ss-007-native-http-errors.test.mjs','tests/yxx-ss-009-http-recovery.integration.test.mjs','tests/yxx-ss-010-runtime.integration.test.mjs'];
  for(const file of ['app/server/src/yxx-self-service-command.mts','app/server/src/yxx-self-service-authorization.mts','app/h5/src/pages/Result.tsx']){const p=plan(file);for(const t of api)assert.ok(paths(p).includes(t),file+' '+t);}
  const classified=new Set(policy().history.map(h=>h.path));for(const t of api)assert.ok(!classified.has(t),t);
  const evidence=plan('tests/yxx-ss-009-governance.test.mjs');assert.equal(status(evidence,'tests/yxx-ss-009-governance.test.mjs'),'EDITED_NOT_SELECTED');
});
test('contract-only changes reach their classified tests despite underscore contract filenames',()=>{
  for(const [contract,test] of [['contracts/workbench_follow_up_schedule_command.schema.json','tests/t37-follow-up-contracts.test.mts'],['contracts/workbench_personal_read_command.schema.json','tests/wbint-t35-visible-read.browser.test.mts'],['contracts/workbench_item_follow_command.schema.json','tests/wbint-t34-follow-contracts.test.mts'],['contracts/p2_016_takeover_command.schema.json','tests/t07-contract-boundaries.test.mts'],['contracts/workbench_supplement_follow_up_command.schema.json','tests/t36-contract.test.mts'],['contracts/workbench_reminder_query.schema.json','tests/wbint-t40-reminder-contracts.test.mts'],['contracts/workbench_search_criteria.schema.json','tests/t41-search-contract.test.mts'],['contracts/workbench_conversation_inbox_page.schema.json','tests/conversation-inbox-contract.test.mts']] as const){
    const p=plan(contract);assert.ok(paths(p).includes(test),contract+' -> '+test);assert.equal(status(p,test),'RISK_AREA_CHANGED_SELECTED',contract);
  }
});
test('every P2-007/015/016 path the retired directory workflow watched still runs its current regression',()=>{
  for(const file of ['app/server/src/p2-016-workbench-http.mts','app/server/src/p2-016-manual-review-facade.mts','app/server/src/p2-016-workbench-wecom-auth.mts','app/server/src/p2-016-reporter-access.mts','app/server/src/p2-016-wecom-sender.mts','app/server/src/p2-016-delivery-control.mts','app/server/src/p2-016-runtime.mts','app/server/scripts/p2-016-process-role.mts','app/server/src/p2-015-contact-journey.mts','app/server/src/p2-007-staff-directory-store.mts','tests/helpers/p2-016-postgres-harness.mts','app/server/src/platform/clock.mts','shared/runtime.mts','package.json']){
    const p=plan(file);assert.ok(p.selections.includes('t02-baseline'),file);assert.ok(paths(p).includes('tests/p2-016-workbench-http.integration.test.mjs'),file);
  }
  assert.ok(plan('app/server/src/p2-016-workbench-wecom-auth.mts').selections.includes('pr-identity'),'identity checks are kept alongside');
  assert.ok(plan('app/server/src/p2-016-wecom-sender.mts').selections.includes('pr-notification'),'notification checks are kept alongside');
});
test('legacy classification requires a reason, a class and its own risk-area triggers',()=>{
  const edit=(change:(h:Record<string,unknown>)=>void)=>{const r=record(raw());const history=r.history;assert.ok(Array.isArray(history));const h=history.map(record).find(h=>h.class==='out-of-scope');assert.ok(h);change(h);return r;};
  assert.throws(()=>parse(edit(h=>{h.disposition='  ';})),/REASON_REQUIRED/u);
  assert.throws(()=>parse(edit(h=>{h.risk='';})),/REASON_REQUIRED/u);
  assert.throws(()=>parse(edit(h=>{delete h.class;})),/HISTORY_CLASS/u);
  assert.throws(()=>parse(edit(h=>{h.class='legacy';})),/HISTORY_CLASS/u);
  assert.throws(()=>parse(edit(h=>{h.triggers=[];})),/TRIGGER_REQUIRED/u);
  assert.throws(()=>parse(edit(h=>{h.triggers=['^tests/']; })),/SELF_TRIGGER/u,'a test cannot name its own edit as its risk area');
  assert.throws(()=>parse(edit(h=>{h.triggers=['(']; })));
  const missing=record(raw());delete missing.required;assert.throws(()=>parse(missing),/POLICY_RULES/u);
});
test('MVP bottom lines stay required and cannot be classified away or dropped from the default union',()=>{
  const p=policy(),risks=p.required.map(r=>r.risk).join('\n');
  for(const word of ['UNKNOWN','Original-UUID','after a wait','loss-of-permission','SSE'])assert.match(risks,new RegExp(word,'u'));
  const fallback=paths(plan('future-service/main.mts'));for(const r of p.required)for(const file of r.paths)assert.ok(fallback.includes(file),file);
  const required=p.required[0]?.paths[0];assert.ok(required);
  const classified=policy();classified.history.push({path:required,class:'historical',risk:'r',applicable:false,disposition:'d',replacement:[],triggers:[],batchTriggers:[]});
  assert.throws(()=>planChanges(classified,routes,[]),/HISTORY_IN_DEFAULT|REQUIRED_IN_HISTORY/u);
  const removed=structuredClone(routes);for(const [name,list] of Object.entries(removed.selections)){assert.ok(Array.isArray(list));removed.selections[name]=list.filter((s:unknown)=>s!==required);}
  assert.throws(()=>planChanges(policy(),removed,[]),/REQUIRED_NOT_DEFAULT/u);
});
test('a legacy test deleted without removing its classification fails instead of disappearing',()=>{
  const p=policy(),h=p.history.find(h=>!h.applicable);assert.ok(h);
  const removed=structuredClone(routes);removed.entries=removed.entries.filter(e=>e.path!==h.path);
  assert.throws(()=>planChanges(p,removed,[{status:'D',paths:[h.path]}]),/HISTORY_MISSING_ENTRY/u);
});

function yaml(file:string):Record<string,unknown>{return record(JSON.parse(execFileSync('python',['-c',"import json,yaml,sys; print(json.dumps(yaml.load(open(sys.argv[1],encoding='utf-8'),Loader=yaml.BaseLoader)))",path.join(root,file)],{encoding:'utf8',windowsHide:true})) as unknown);}
test('PR shards cover the Linux union and tools exactly once and reject stale matrix sizes',()=>{
  const p=plan('app/pc-admin/src/app/App.tsx','app/pc-admin/desktop/policy.mts','tools/ts-migration/pr-plan.mts');
  const browser=routes.entries.filter(e=>e.requires_browser&&!isWindowsDesktopEntry(e.path));
  const other=p.selection.entries.filter(e=>!e.requires_browser||isWindowsDesktopEntry(e.path));
  assert.ok(browser.length>=32&&p.requirements.windows&&p.tools.length>0);
  for(const [count,size] of [[15,1],[16,2],[31,2],[32,4]] as const){
    const entries=[...other,...browser.slice(0,count)];
    const sample={...p,selection:{...p.selection,entries}};
    const ids=databaseShards(sample);
    assert.equal(ids.length,size);
    const shards=ids.map(n=>prExecution(sample,`${n}-of-${size}`));
    assert.ok(shards.every(s=>s.entries.length>0));
    assert.deepEqual(shards.flatMap(s=>s.entries.map(e=>e.path)).sort(),entries.filter(e=>!isWindowsDesktopEntry(e.path)).map(e=>e.path).sort());
    assert.deepEqual(shards.flatMap(s=>s.tools),p.tools);
    assert.deepEqual(shards[0]?.tools,p.tools);
    assert.deepEqual(prExecution(sample).entries,entries.filter(e=>!isWindowsDesktopEntry(e.path)));
  }
  const large={...p,selection:{...p.selection,entries:browser}};
  for(const invalid of ['','0-of-4','5-of-4','1-of-2','1-of-1'])assert.throws(()=>prExecution(large,invalid),/PR_SHARD_INVALID/u);
  assert.deepEqual(databaseShards({...large,lane:'no-database'}),[1]);
});
test('PR matrix prepares media only on the actual consumer and keeps policy tooling on shard one',()=>{
  const p=plan('tools/ts-migration/pr-plan.mts','tests/yxx-h5-media.test.mts');
  const media=p.selection.entries.find(e=>e.path==='tests/yxx-h5-media.test.mts');
  assert.ok(media?.requires_ffmpeg&&p.requirements.pyyaml);
  const browsers=routes.entries.filter(e=>e.requires_browser&&!isWindowsDesktopEntry(e.path)&&!e.requires_ffmpeg&&!e.requires_pyyaml).slice(0,32);
  assert.equal(browsers.length,32);
  const sample={...p,selection:{...p.selection,entries:[...browsers.slice(0,3),media,...browsers.slice(3)]}};
  const matrix=databaseMatrix(sample);
  assert.deepEqual(matrix.filter(s=>s.ffmpeg).map(s=>s.shard),[4]);
  assert.deepEqual(matrix.filter(s=>s.pyyaml).map(s=>s.shard),[1]);
  assert.ok(matrix.every(s=>s.browser));
  assert.deepEqual(databaseMatrix(p).map(s=>s.ffmpeg),[true]);
});
test('the actual workflow summary rejects failure, cancellation, skip and missing planned jobs',()=>{
  const workflow=yaml('.github/workflows/types-migration.yml'),jobs=record(workflow.jobs),job=record(jobs['typescript-merge-check']);
  assert.equal(job.if,"${{ always() && github.event_name == 'pull_request' }}");assert.deepEqual(job.needs,['pr-plan','pr-docs','pr-no-database','pr-database','pr-windows']);
  const steps=job.steps;assert.ok(Array.isArray(steps));const script=String(record(steps[0]).run);
  const bash=process.platform==='win32'?path.resolve(execFileSync('git',['--exec-path'],{encoding:'utf8',windowsHide:true}).trim(),'../../../bin/bash.exe'):'bash';
  const directory=mkdtempSync(path.join(tmpdir(),'pr-summary-'));
  try{
    for(const [lane,selected] of [['docs','DOCS'],['no-database','NO_DATABASE'],['database','DATABASE']] as const){
      const env={...process.env,PLAN:'success',LANE:lane,DOCS:'skipped',NO_DATABASE:'skipped',DATABASE:'skipped',WINDOWS_REQUIRED:'false',WINDOWS:'skipped',GITHUB_STEP_SUMMARY:path.join(directory,'summary.md'),[selected]:'success'};
      const result=(extra:Record<string,string>)=>spawnSync(bash,['-c',script],{env:{...env,...extra},windowsHide:true,encoding:'utf8'}).status;
      assert.equal(result({}),0);
      for(const status of ['failure','cancelled','skipped','pending','']){assert.notEqual(result({[selected]:status}),0);assert.notEqual(result({PLAN:status}),0);assert.notEqual(result({WINDOWS_REQUIRED:'true',WINDOWS:status}),0);}
      assert.equal(result({WINDOWS_REQUIRED:'true',WINDOWS:'success'}),0);assert.notEqual(result({LANE:'unknown'}),0);
    }
  }finally{rmSync(directory,{recursive:true,force:true});}
});
test('manual full and certify require Windows desktop tests and packaging', () => {
  const workflow = yaml('.github/workflows/types-migration.yml');
  const dispatch = record(record(workflow.on).workflow_dispatch);
  const modes = record(record(dispatch.inputs).mode).options;
  const jobs = record(workflow.jobs);
  const desktop = record(jobs['desktop-windows']);
  assert.equal(desktop.if, "${{ github.event_name == 'workflow_dispatch' }}");
  assert.equal(desktop.needs, undefined);
  assert.equal(desktop['runs-on'], 'windows-latest');
  assert.ok(Array.isArray(desktop.steps));
  const commands = desktop.steps.map(record).filter(step => String(step.run).startsWith('npm run desktop:'));
  assert.deepEqual(commands.map(step => String(step.run).split(' ')[2]), [
    'desktop:setup', 'desktop:build', 'desktop:test', 'desktop:package',
  ]);
  for (const step of commands) assert.equal(step.if, undefined, String(step.run));

  const steps=desktop.steps.map(record);
  const native=steps.find(step=>String(step.run).includes('npm run desktop:integration -- -CurrentShardReport'));
  assert.ok(native);assert.equal(native.if,"${{ inputs.mode == 'full' }}");
  assert.equal(record(native.env).TS_MIGRATION_WINDOWS_SOFTWARE_GRAPHICS,'1');
  assert.equal(record(native.env).TS_MIGRATION_TEST_DB_ISOLATED,'1');
  assert.match(String(native.run),/initdb\.exe.*--encoding=UTF8/u);
  assert.match(String(native.run),/Copy-Item -LiteralPath \.build\/runtime\/build-manifest\.json/u);
  const upload=steps.find(step=>step.with&&record(step.with).name==='current-shard-windows');
  assert.ok(upload);assert.equal(upload.if,"${{ always() && inputs.mode == 'full' }}");
  const current=record(jobs['current-regression']);assert.equal(record(current.env).DISPATCH_MODE,'${{ inputs.mode }}');
  assert.ok(Array.isArray(current.steps)&&current.steps.some(step=>String(record(step).run).includes('process.env.SHARD_ID,process.env.DISPATCH_MODE')));

  assert.ok(Array.isArray(modes));
  for (const mode of ['full', 'certify']) {
    assert.ok(modes.includes(mode), mode);
    const summary = record(jobs[mode + '-complete']);
    assert.ok(Array.isArray(summary.needs) && summary.needs.includes('desktop-windows'), mode);
    assert.ok(Array.isArray(summary.steps));
    const gate = record(summary.steps[0]);
    assert.equal(gate.if, undefined);
    assert.equal(record(gate.env).DESKTOP, "${{ needs['desktop-windows'].result }}", mode);
    const collection=summary.steps.map(record).find(step=>String(step.run).includes('verify-current-shards.mjs'));
    assert.ok(collection);assert.equal(String(collection.run).includes('--with-windows'),mode==='full');
    if(mode==='full'){
      assert.match(String(collection.run),/mv "\$OUT\/current-shard-windows" "\$OUT\/shard-windows"/u);
      assert.ok(summary.steps.map(record).some(step=>step.with&&record(step.with).pattern==='current-shard-*'));
    }
  }
});
test('resource preparation and builds stay on mutually exclusive actual workflow paths',()=>{
  const jobs=record(yaml('.github/workflows/types-migration.yml').jobs),action=yaml('.github/actions/pr-check/action.yml');
  assert.equal(record(jobs['pr-docs']).services,undefined);assert.equal(record(jobs['pr-no-database']).services,undefined);
  assert.match(String(record(jobs['pr-no-database']).if),/lane == 'no-database'/u);assert.match(String(record(jobs['pr-database']).if),/lane == 'database'/u);
  // A runner may have an older host pg_dump. Keep backup and recovery tests on
  // the same PostgreSQL major as the job's isolated service, including full runs.
  for(const [name,job] of Object.entries(jobs)){
    const data=record(job),steps=data.steps;assert.ok(Array.isArray(steps));
    const installed=steps.map(record).filter(step=>step.uses==='./.github/actions/pg18-tools');
    const expected=['pr-database','current-regression','strict-readiness'].includes(name);
    assert.equal(installed.length,expected?1:0,name);
    if(expected){
      assert.equal(record(record(data.services).postgres).image,'postgres:18');
      assert.equal(record(installed[0]?.with).container,'$'+'{{ job.services.postgres.id }}');
    }
  }
  const database=record(jobs['pr-database']),strategy=record(database.strategy);
  assert.equal(record(record(jobs['pr-plan']).outputs).database_shards,'${{ steps.plan.outputs.database_shards }}');
  assert.equal(record(strategy.matrix).include,'${{ fromJSON(needs.pr-plan.outputs.database_shards) }}');
  assert.equal(strategy['fail-fast'],'false');
  assert.ok(Array.isArray(database.steps));
  const run=database.steps.map(record).find(s=>s.uses==='./.github/actions/pr-check');
  assert.equal(record(run?.with).shard,'${{ matrix.shard }}-of-${{ strategy.job-total }}');
  for(const resource of ['browser','pyyaml','ffmpeg'])assert.equal(record(run?.with)[resource],'${{ matrix.'+resource+' }}');
  assert.equal(record(record(action.inputs).shard).default,'1-of-1');
  const steps=record(action.runs).steps;assert.ok(Array.isArray(steps));const code=steps.map(s=>String(record(s).run??'')).join('\n');
  assert.ok(code.includes('--shard "$PR_SHARD"'));
  assert.match(code,/timeout .*90s apt-get update[\s\S]*timeout .*120s apt-get install .*--download-only .*ffmpeg\s+sudo apt-get install .*--no-download .*ffmpeg/u);
  assert.ok(steps.map(record).some(s=>s.with&&String(record(s.with).name).includes('${{ inputs.shard }}-attempt-${{ github.run_attempt }}')));
  for(const input of Object.values(record(action.inputs)))assert.equal(typeof record(input).description,'string','GitHub requires descriptions for every composite action input');
  assert.equal([...code.matchAll(/npm run migration:build/gu)].length,1);assert.doesNotMatch(code,/run-tests\.mjs|--require-ready/u);assert.match(code,/pr-plan\.mjs.*--run/u);assert.match(code,/verify-artifact\.mjs/u);
  for(const resource of ['browser','pyyaml','ffmpeg'])assert.ok(steps.some(s=>String(record(s).if??'').includes('inputs.'+resource+" == 'true'")));
  for(const file of ['app/pc-admin/desktop/policy.mts','tests/p1-012-wecom-burst-ui-script.test.mjs']){
    const native=plan(file);assert.equal(native.requirements.windows,true);
    assert.deepEqual(native.selection.entries.filter(entry=>isWindowsDesktopGraphics(entry.path)).map(entry=>entry.path),[
      'tests/workbench-desktop-session.browser.test.mts','tests/workbench-desktop-session.gpu.browser.test.mts',
    ]);
  }
  assert.equal(isWindowsDesktopGraphics('tests/workbench-desktop-session-auth.browser.test.mts'),false);
  const unsafe=policy(),desktop=unsafe.profiles['desktop'];assert.ok(desktop);desktop.windows=false;assert.throws(()=>planChanges(unsafe,routes,[{status:'M',paths:['app/pc-admin/desktop/policy.mts']}]),/NATIVE_RESOURCE_REQUIRED/u);
  const nativeSteps=record(jobs['pr-windows']).steps;assert.ok(Array.isArray(nativeSteps));
  const commands=nativeSteps.map(record);
  const step=(command:string)=>{const matches=commands.filter(s=>String(s.run??'').includes(command));assert.equal(matches.length,1,command);const found=matches[0];assert.ok(found);return found;};
  const stage=step('npm run desktop:build'),nativeTest=step('npm run desktop:test'),integration=step('npm run desktop:integration'),pack=step('npm run desktop:package'),graphics=step('isWindowsDesktopGraphics');
  assert.ok(commands.indexOf(stage)<commands.indexOf(nativeTest)&&commands.indexOf(nativeTest)<commands.indexOf(integration),'the staged shell and icons precede policy and process checks');
  for(const s of [stage,integration,graphics])assert.equal(s.if,undefined);
  assert.match(String(integration.run),/NATIVE_PROCESS_NOT_REACHED/u);
  assert.match(String(graphics.run),/NATIVE_GRAPHICS_SELECTION_INCOMPLETE/u);
  const outputs=record(record(jobs['pr-plan']).outputs);
  for(const [key,s] of [['desktop_test',nativeTest],['desktop_package',pack]] as const){
    assert.equal(outputs[key],'${{ steps.plan.outputs.'+key+' }}');
    assert.equal(s.if,"${{ needs.pr-plan.outputs."+key+" == 'true' }}");
  }
  assert.match(readFileSync(path.join(root,'app/pc-admin/desktop/desktop.ps1'),'utf8'),/Invoke-DesktopNode @\('--test','--test-reporter=tap','--test-concurrency=1'/u,'native integration must emit the TAP contract checked by CI, independent of the Node default reporter');
  const nativeDatabase=nativeSteps.map(record).find(s=>s.id==='native-pg');assert.ok(nativeDatabase);assert.match(String(nativeDatabase.run),/initdb\.exe.*--encoding=UTF8/u,'Chinese baseline SQL must not inherit the Windows runner ANSI encoding');
  const nativeSetup=nativeSteps.map(record).find(s=>s.name==='Prepare existing native Electron tools');assert.ok(nativeSetup);const registry=record(nativeSetup.env).npm_config_registry;assert.equal(registry,'https://registry.npmmirror.com');
  const locked=record(record(JSON.parse(readFileSync(path.join(root,'package-lock.json'),'utf8')) as unknown).packages);for(const dependency of ['electron','electron-builder'])assert.ok(String(record(locked['node_modules/'+dependency]).resolved).startsWith(String(registry)+'/'),'native setup must retain the locked '+dependency+' registry');
  const cleanup=nativeSteps.map(record).find(s=>s.name==='Stop and remove only the owned native test cluster');assert.ok(cleanup);assert.equal(cleanup.if,"${{ always() && steps.native-pg.outputs.owned == 'true' }}");
  assert.match(String(cleanup.run),/if \(\$LASTEXITCODE -ne 3\) \{ throw 'NATIVE_DATABASE_STILL_RUNNING' \}/u);assert.match(String(cleanup.run).trim(),/exit 0$/u,'a verified stopped pg_ctl status must not become the PowerShell step exit code');
});

// Independent acceptance matrix. Neither the expectations nor their resource
// requirements come from the routing JSON or its trigger expressions.
type Need=readonly [string,...('database'|'browser'|'ffmpeg')[]];
const db=(...ids:string[]):Need[]=>ids.map(id=>['tests/'+id+'.integration.test.mts','database']);
const browserDb=(...ids:string[]):Need[]=>ids.map(id=>['tests/'+id+'.browser.test.mts','database','browser']);
const media:Need[]=[
 ...db('workbench-media-employee-read','workbench-media-compression','wbint-t16-attachments','wbint-t16-attachment-resources','yxx-h5-media','yxx-h5-media-races'),
 ...browserDb('workbench-detail-media','wbint-t16-attachments'),
 ['tests/workbench-media-employee-read.browser.test.mts','database','browser','ffmpeg'],
 ['tests/workbench-media-compression.test.mts','ffmpeg'],['tests/yxx-h5-media.test.mts','ffmpeg'],
 ['tests/yxx-h5-media-controller.test.mts'],['tests/wbint-t16-attachments.test.mts'],
];
const chat=db('conversation-inbox','conversation-rule-admission','mvp-group-replies',
 'wbint-t33-conversation-delivery-command','wbint-t33-conversation-delivery-aba');
const notice=db('mvp-notification-policy','t24-round-notifications','t24-round-notification-identity',
 't24-unassign-reaccept-first-identity','t24-synthetic-sender-unknown','t24-partial-intent-recovery-public-port','t24-consumer-restart-public-port');
const drafts=browserDb('wbint-t17-manual-form','t18-selection-recovery','wbint-t17-manual-unknown',
 'wbint-t17-manual-authority','wbint-t22-draft-races','wbint-t22-draft-coexist','t36-bound-draft-target');
const reasons:Need[]=[['tests/t10-waiting-contract.test.mts'],...browserDb('t10-cancel','wbint-t14-review'),...db('wbint-t14-review')];
const recovery:Need[]=[...db('formal-backup-restore','formal-database','yxx-h5-media'),
 ['tests/p1-011-encrypted-backup.test.mjs'],['tests/p1-011-backup-restore-script.test.mjs','database']];
const server=(...names:string[])=>names.map(name=>'app/server/src/'+name+'.mts');
const features=(...names:string[])=>names.map(name=>'app/pc-admin/src/features/'+name);
const searchQueue:Need[]=[
 ['tests/t41-search-contract.test.mts'],...db('t41-search-final-scope','t41-search-current-read',
 't41-search-pagination-authority','wbint-t41-search-http-first'),...browserDb('t41-search-production')];
const followSources:Need[]=[...db('wbint-t34-explicit-follow','wbint-t34-follow-risks','wbint-t34-follow'),
 ...browserDb('wbint-t34-follow-production')];
const memberPages:Need[]=[
 ['tests/yxx-h5-page-runtime.test.mts'],
 ...db('yxx-h5-v2','yxx-h5-read-batch','yxx-h5-entry'),
 ['tests/yxx-ss-005-member-queries.integration.test.mjs','database'],
 ['tests/t25-manual-bot-feedback-boundary.integration.test.mts','database','browser'],
 ['tests/yxx-h5-flow.integration.test.mts','database','browser','ffmpeg']];
const adjacent:readonly [string,Need[]][]=[
 ['app/pc-admin/src/features/manual-review/use-review-start-draft.ts',[
   ...db('wbint-t15-review-start-receipt','wbint-t15-review-start'),
   ...browserDb('wbint-t15-review-start-recovery','wbint-t15-review-start-restoration-boundaries')]],
 ['app/pc-admin/src/features/ticket-waiting/use-waiting-draft.ts',[
   ...browserDb('t10-waiting','t10-unknown-recovery','t10-purpose-expiry'),...db('t10-current-authority-wait')]],
 ['app/pc-admin/src/features/conversations/ConversationComposer.tsx',[
   ...db('conversation-inbox','conversation-rule-admission','wbint-t22-conversations'),
   ...browserDb('wbint-t22-draft-races','wbint-t22-draft-coexist')]],
 ['app/pc-admin/src/features/closure/client.ts',[...reasons,...db('t10-replay-current-read'),...browserDb('t10-unknown-recovery')]],
 ['.github/actions/pg18-tools/action.yml',recovery],
];
const pagingInputs=server('yxx-self-service-query','yxx-h5-batch-sql','yxx-manual-member-access');
const searchInputs=server('workbench-search-admission','workbench-search','workbench-search-http');
const coverage:readonly [string[],Need[]][]=[
 [pagingInputs,memberPages],[searchInputs,searchQueue],[server('workbench-follow'),followSources],
 [['app/h5/src/pages/Reports.tsx'],memberPages],
 ...adjacent.map(([file,needs]):[string[],Need[]]=>[[file],needs]),
 [server('workbench-web-report','web01-workbench-query','web01-workbench-http','p2-006-workbench-http',
   'workbench-media-http','workbench-attachments','workbench-attachment-store','workbench-command-session',
   'workbench-auth-contract','workbench-staff-access','p1-009-pilot-access-workbench','p2-006-workbench-authorization',
   'p2-016-runtime','p2-016-workbench-http','p2-016-ticket-query','p2-016-workbench-wecom-auth',
   'p2-g1-runtime','p2-g1-browser-sessions','human-workbench-configuration','human-workbench-cluster'),media],
 [['app/server/scripts/human-workbench-role.mts','app/server/scripts/workbench-role-services.mts',
   'tests/helpers/detail-restructure-fixture.mts','tests/helpers/isolated-workbench-runtime.mts',
   'app/pc-admin/src/features/attachments/client.ts','app/pc-admin/src/app/authorization.ts'],media],
 [server('conversation-rule-admission','conversation-topic-scope','p2-006-workbench-command-facade','mvp-group-replies'),chat],
 [server('mvp-notification-policy','workbench-ticket-round-notifications','service-closure-notifications',
   'workbench-ticket-unassign','p1-007-notification-outbox','p2-016-ticket-notification-projector'),notice],
 [server('p2-004-communication-delivery-worker'),[...chat,...notice]],
 [features('manual-report/ManualDraftSlots.tsx','drafts/encrypted-drafts.ts','drafts/use-note-draft.ts',
   'manual-report/use-manual-report-draft.ts'),drafts],
 [features('ticket-waiting/ClosureActions.tsx','manual-review/use-review-draft.ts'),[...reasons,...drafts]],
 [server('service-closure-records','workbench-intake-closure','p2-016-ticket-command-facade','p2-016-manual-review-facade','p2-015-manual-review'),reasons],
 [['app/pc-admin/src/design/components/TicketCard/closure-presentation.ts','app/pc-admin/src/features/manual-review/ReviewWorkspace.tsx'],reasons],
 [server('yxx-h5-media','yxx-h5-media-store'),[...media,...recovery]],
 [server('p1-011-encrypted-backup','platform/database-catalog','platform/formal-database','retention-cleanup-skeleton'),recovery],
 [['app/server/scripts/backup-snapshot.mts','app/server/scripts/formal-db.mts','database/formal/manifest.json'],recovery]
];

function mustCover(input:string,entries:ReturnType<typeof plan>['selection']['entries'],needs:Need[]){
 const byPath=new Map(entries.map(e=>[e.path,e]));
 assert.equal(entries.length,byPath.size,'duplicate entry for '+input);
 for(const [file,...deps] of needs){
   const e=byPath.get(file);assert.ok(e,input+' missing '+file);
   for(const dep of ['database','ffmpeg','browser'] as const)
    assert.equal(!!e[('requires_'+dep) as 'requires_database'|'requires_ffmpeg'|'requires_browser'],deps.includes(dep),input+' '+file+' '+dep);
 }
}

test('each critical file independently selects all mandatory PR and executable L2 checks',()=>{
 const current=policy(),primary={...current,rules:current.rules.filter(r=>!r.additive)};
 for(const [files,needs] of coverage)for(const input of files){
  assert.doesNotThrow(()=>readFileSync(path.join(root,input)),input);
  const change=[{status:'M',paths:[input]}];
  const pr=planChanges(current,routes,change),baseline=planChanges(primary,routes,change);
  const l2=localPlan(current,routes,pr,'L2');
  assert.equal(l2.blocked,null,input);
  assert.deepEqual(l2.unmapped,[],input);
  for(const original of baseline.profiles)assert.ok(pr.profiles.includes(original),input+' '+original);
  for(const original of paths(baseline))assert.ok(paths(pr).includes(original),input+' '+original);
  for(const target of [pr,l2]){
   mustCover(input,target.selection.entries,needs);
   for(const dep of ['database','browser','ffmpeg'] as const)
    if(needs.some(([, ...required])=>required.includes(dep)))assert.equal(target.requirements[dep],true,input+' '+dep);
  }
 }
});
test('combined changes preserve platform lanes and cannot hide an unknown neighbour',()=>{
 const inputs=['app/server/src/workbench-web-report.mts','app/server/src/p2-g1-runtime.mts',
  'app/server/scripts/formal-db.mts','app/pc-admin/src/features/drafts/encrypted-drafts.ts'];
 const combined=plan(...inputs),needed=[...media,...recovery,...drafts];
 const groups=databaseShards(combined),matrix=databaseMatrix(combined);
 const selected=groups.flatMap(id=>{
  const entries=prExecution(combined,id+'-of-'+groups.length).entries;
  const row=matrix.find(r=>r.shard===id);assert.ok(row);
  assert.equal(row.ffmpeg,entries.some(e=>e.requires_ffmpeg));
  assert.equal(row.browser,entries.some(e=>e.requires_browser));return entries;
 });
 mustCover('shards',selected,needed);
 const p=policy(),l2=localPlan(p,routes,combined,'L2');
 assert.equal(l2.blocked,null);mustCover('combined',l2.selection.entries,needed);
 assert.equal(localPlan(p,routes,plan(...inputs,'app/server/src/never-seen.mts'),'L2').blocked,'SPECIFY_DIRECT_TESTS');
 assert.equal(localPlan(p,routes,plan(...inputs,'app/pc-admin/desktop/main.mts'),'L2').blocked,'NATIVE_L3_REQUIRED');
 assert.ok(!plan('README.md').profiles.includes('media-access'));
 assert.ok(paths(combined).includes('tests/human-workbench-process.browser.test.mts'));
 const old=selected.find(e=>e.path==='tests/workbench-media-employee-read.browser.test.mts');assert.ok(old);
 assert.throws(()=>mustCover('drop',selected.filter(e=>e!==old),media),/missing/);
 assert.throws(()=>mustCover('duplicate',[...selected,old],media),/duplicate/);
 assert.throws(()=>mustCover('tool',selected.map(e=>e===old?{...e,requires_ffmpeg:false}:e),media),/ffmpeg/);
});

test('adjacent modules accumulate once across PR database shards and L2, including the CI client itself',()=>{
 const files=adjacent.map(([file])=>file),expected=adjacent.flatMap(([,checks])=>checks);
 const check=plan(...files),batch=localPlan(policy(),routes,check,'L2');
 assert.equal(batch.blocked,null);assert.ok(batch.requirements.database&&batch.requirements.browser);
 mustCover('adjacent L2',batch.selection.entries,expected);
 const partition=(pr:ReturnType<typeof plan>)=>{
  const groups=databaseShards(pr);
  return groups.flatMap(id=>prExecution(pr,id+'-of-'+groups.length).entries);
 };
 mustCover('adjacent shards',partition(check),expected);
 const clients=plan('.github/actions/pg18-tools/action.yml');
 assert.equal(clients.lane,'database');assert.equal(clients.requirements.windows,false);
 assert.equal(clients.requirements.browser,false);
 mustCover('client setup',partition(clients),recovery);
 assert.ok(localPlan(policy(),routes,clients,'L2').tools.includes('tools/ts-migration/pr-plan.test.mts'));
 assert.equal(localPlan(policy(),routes,plan(...files,'app/server/src/unmapped-neighbour.mts'),'L2').blocked,'SPECIFY_DIRECT_TESTS');
});

test('queue, follow and report pagination accumulate without hiding a neighbour or losing resources',()=>{
 const files=[...searchInputs,...pagingInputs,...server('workbench-follow')];
 const pr=plan(...files),batch=localPlan(policy(),routes,pr,'L2');
 assert.equal(batch.blocked,null);
 for(const target of [pr,batch]){
  assert.ok(target.requirements.database&&target.requirements.ffmpeg&&target.requirements.browser);
  mustCover('search and pages',target.selection.entries,[...searchQueue,...followSources,...memberPages]);
 }
 const ids=databaseShards(pr);
 mustCover('search and page shards',ids.flatMap(i=>prExecution(pr,i+'-of-'+ids.length).entries),
  [...searchQueue,...followSources,...memberPages]);
 assert.equal(localPlan(policy(),routes,plan(...files,'app/server/src/workbench-search-lookalike.mts'),'L2').blocked,'SPECIFY_DIRECT_TESTS');
 assert.ok(!plan(...searchInputs).profiles.includes('risk-member-pages'));
 assert.ok(!plan('app/server/src/workbench-follow.mts').profiles.includes('risk-search-queue'));
});
