import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  desktopIntegrationEntry, isWindowsDesktopEntry, isWindowsDesktopGraphics, windowsGraphics,
  type Entry, type Routes, type Selection,
} from './routing.mjs';
import {GIT_MAX_BUFFER} from './common.mjs';
export {isWindowsDesktopGraphics};

type Requirements={database:boolean;browser:boolean;pyyaml:boolean;ffmpeg:boolean;windows:boolean;desktop_test:boolean;desktop_package:boolean};
type Profile={selections:string[];tools:string[];build:boolean;pyyaml:boolean;windows:boolean};
export const HISTORY_CLASSES=['historical','on-demand','out-of-scope'] as const;
type HistoryClass=typeof HISTORY_CLASSES[number];
// A direct edit selects a still-applicable test. Run out-of-scope tests on demand via manual workflow_dispatch (full/certify).
// For other tests, triggers select the entry even when an edit alone would not.
type History={path:string;class:HistoryClass;risk:string;applicable:boolean;disposition:string;replacement:string[];triggers:string[]};
type Required={risk:string;paths:string[]};
type Gate={path:string;triggers:string[];documents:string[];reason:string};
type GateDecision={path:string;status:'GATED_SELECTED'|'GATED_NOT_SELECTED';reason:string;matched_path?:string};
export type Policy={schema_version:1;profiles:Record<string,Profile>;rules:{pattern:string;profiles:string[];reason:string}[];fallback:string[];required:Required[];history:History[];gated:Gate[]};
export type Change={status:string;paths:string[]};
export type Plan={base:string;head:string;changes:Change[];profiles:string[];reasons:{path:string;profiles:string[];reason:string}[];selection:Selection;selections:string[];tools:string[];build:boolean;requirements:Requirements;lane:'docs'|'no-database'|'database';not_selected:{profile:string;reason:string}[];history:{path:string;class:string;status:HistoryStatus;reason:string}[];gated:GateDecision[]};
export type HistoryStatus='DIRECT_CHANGE_REQUIRES_CHECK'|'RISK_AREA_CHANGED_SELECTED'|'RISK_AREA_CHANGED_ON_DEMAND'|'EDITED_NOT_SELECTED'|'HISTORICAL_ONLY_NOT_SELECTED';

const desktopSteps=new Set(['desktop:test','desktop:package']);
const protectedRouteName=/(?:[.-](?:integration|browser)|\/visual-regression)\.test\.m[jt]s$/u;
const documentPath=/(?:\.(?:md|mdx|markdown)|(?:^|\/)readme(?:\.[^/]*)?)$/iu;
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw Error('PR_POLICY_OBJECT');return value as Record<string,unknown>;}
function strings(value:unknown):string[]{if(!Array.isArray(value)||!value.every((v:unknown)=>typeof v==='string'&&v.length>0)||new Set(value).size!==value.length)throw Error('PR_POLICY_STRINGS');return value;}
export function parsePolicy(input:unknown,routes:Routes):Policy{
  const raw=object(input);if(raw.schema_version!==1)throw Error('PR_POLICY_VERSION');
  const profiles:Record<string,Profile>={};
  for(const [name,value] of Object.entries(object(raw.profiles))){
    const p=object(value);if(!/^[a-z][a-z0-9-]*$/u.test(name)||['build','pyyaml','windows'].some(k=>typeof p[k]!=='boolean'))throw Error('PR_PROFILE_INVALID');
    const tools=strings(p.tools);if(tools.some(t=>!/^tools\/ts-migration\/[a-z0-9-]+\.test\.mts$/u.test(t)))throw Error('PR_TOOL_PATH');
    profiles[name]={selections:strings(p.selections),tools,build:p.build===true,pyyaml:p.pyyaml===true,windows:p.windows===true};
  }
  if(!Array.isArray(raw.rules)||!raw.rules.length||!Array.isArray(raw.history)||!Array.isArray(raw.required)||!raw.required.length)throw Error('PR_POLICY_RULES');
  const rules=raw.rules.map((v:unknown)=>{const r=object(v);if(typeof r.pattern!=='string'||typeof r.reason!=='string'||!r.reason)throw Error('PR_POLICY_RULE');new RegExp(r.pattern,'u');return {pattern:r.pattern,profiles:strings(r.profiles),reason:r.reason};});
  const history=raw.history.map((v:unknown)=>{const h=object(v);
    if(typeof h.path!=='string'||!h.path||typeof h.risk!=='string'||!h.risk.trim()||typeof h.applicable!=='boolean'||typeof h.disposition!=='string'||!h.disposition.trim())throw Error('PR_HISTORY_REASON_REQUIRED: '+String(h.path));
    if(!HISTORY_CLASSES.includes(h.class as HistoryClass))throw Error('PR_HISTORY_CLASS: '+h.path);
    const replacement=strings(h.replacement),triggers=strings(h.triggers);if(h.applicable&&!replacement.length)throw Error('PR_HISTORY_REPLACEMENT_REQUIRED');
    // Triggers select on-demand tests and identify out-of-scope tests to report for manual execution.
    if(h.class!=='historical'&&!triggers.length)throw Error('PR_HISTORY_TRIGGER_REQUIRED: '+h.path);
    for(const t of triggers){new RegExp(t,'u');if(t.startsWith('^tests/')&&new RegExp(t,'u').test(h.path))throw Error('PR_HISTORY_SELF_TRIGGER: '+h.path);}
    return {path:h.path,class:h.class as HistoryClass,risk:h.risk,applicable:h.applicable,disposition:h.disposition,replacement,triggers};});
  const required=raw.required.map((v:unknown)=>{const r=object(v);if(typeof r.risk!=='string'||!r.risk.trim())throw Error('PR_REQUIRED_INVALID');const paths=strings(r.paths);if(!paths.length)throw Error('PR_REQUIRED_INVALID');return {risk:r.risk,paths};});
  const fallback=strings(raw.fallback);
  if(!fallback.length||rules.some(r=>!r.profiles.length))throw Error('PR_POLICY_EMPTY');
  for(const name of [...fallback,...rules.flatMap(r=>r.profiles)])if(!Object.hasOwn(profiles,name))throw Error('PR_UNKNOWN_PROFILE: '+name);
  if(new Set(history.map(h=>h.path)).size!==history.length)throw Error('PR_HISTORY_DUPLICATE');
  if(!Array.isArray(raw.gated))throw Error('PR_POLICY_GATES');
  const entries=new Map(routes.entries.map(e=>[e.path,e]));
  const registered=new Set([...entries.keys(),...Object.values(profiles).flatMap(p=>p.tools),...desktopSteps]);
  const requiredPaths=new Set(required.flatMap(r=>r.paths));
  const gated=raw.gated.map((v:unknown)=>{const g=object(v);
    if(typeof g.path!=='string'||!registered.has(g.path))throw Error('PR_GATED_UNKNOWN_PATH: '+String(g.path));
    if(requiredPaths.has(g.path))throw Error('PR_REQUIRED_IN_GATED: '+g.path);
    const entry=entries.get(g.path);
    if(entry&&(entry.requires_database||entry.requires_browser||protectedRouteName.test(entry.path))){
      throw Error('PR_GATED_PROTECTED_ROUTE: '+entry.path);
    }
    if(history.some(h=>h.path===g.path))throw Error('PR_GATED_CONFLICT: '+g.path);
    if(typeof g.reason!=='string'||!g.reason.trim())throw Error('PR_GATED_REASON_REQUIRED: '+g.path);
    const triggers=strings(g.triggers);if(!triggers.length||triggers.some(t=>!t.trim()))throw Error('PR_GATED_TRIGGER_REQUIRED: '+g.path);
    for(const t of triggers)new RegExp(t,'u');
    const documents=g.documents===undefined?[]:strings(g.documents);
    if(documents.some(p=>!documentPath.test(p)))throw Error('PR_GATED_DOCUMENT_PATH: '+g.path);
    return {path:g.path,reason:g.reason,triggers,documents};});
  if(new Set(gated.map(g=>g.path)).size!==gated.length)throw Error('PR_GATED_DUPLICATE');
  return {schema_version:1,profiles,rules,fallback,required,history,gated};
}
export function parseDiff(raw:string):Change[]{
  const fields=raw.split('\0');if(fields.pop()!=='')throw Error('PR_DIFF_NOT_NUL_TERMINATED');
  const changes:Change[]=[];
  for(let i=0;i<fields.length;){const status=fields[i++];if(!status||!/^(?:[ADMT]|R\d{1,3}|C\d{1,3})$/u.test(status))throw Error('PR_DIFF_STATUS');const paths=fields.slice(i,i+(/^[RC]/u.test(status)?2:1));i+=paths.length;
    if(paths.length!==(/^[RC]/u.test(status)?2:1)||paths.some(p=>!p||p.includes('\0')||p.startsWith('/')||p.split('/').some(s=>s==='..'||s==='.')))throw Error('PR_DIFF_PATH');changes.push({status,paths});}
  return changes;
}
export function diff(root:string,base:string,head='HEAD'):{base:string;head:string;changes:Change[]}{
  const git=(args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:GIT_MAX_BUFFER});
  const resolve=(ref:string)=>{if(!ref||ref.startsWith('-')||/[\x00-\x20\x7f]/u.test(ref))throw Error('PR_BASE_HEAD_REQUIRED');try{return git(['rev-parse','--verify',ref+'^{commit}']).trim();}catch{throw Error('PR_BASE_HEAD_INVALID: '+ref);}};
  const b=resolve(base),h=resolve(head);
  return {base:b,head:h,changes:parseDiff(git(['diff','--name-status','--find-renames','-z',b,h,'--']))};
}
export function planChanges(policy:Policy,routes:Routes,changes:Change[],base='sample-base',head='sample-head'):Plan{
  const selected=new Set<string>(),direct=new Set<string>(),reasons:Plan['reasons']=[];
  const historyPaths=new Set(policy.history.map(h=>h.path));
  const registered=new Map(routes.entries.map(e=>[e.path,e]));
  const entries=new Map<string,Entry>();const selections=new Set<string>(),tools=new Set<string>();
  const resolve=(name:string):Entry[]=>{
    const names=strings(routes.selections[name]);if(!names.length)throw Error('PR_EMPTY_SELECTION: '+name);
    return names.map(p=>{const e=routes.entries.find(e=>e.path.replace(/\.mts$/u,'.mjs')===p.replace(/\.mts$/u,'.mjs'));if(!e)throw Error('PR_MISSING_ENTRY: '+p);return e;});
  };
  // Validate all profiles, including dormant ones, so policy drift cannot hide behind a path filter.
  for(const [name,p] of Object.entries(policy.profiles)){
    if(!p.build&&(p.selections.length||p.tools.length||p.windows||p.pyyaml))throw Error('PR_SELECTION_REQUIRES_BUILD');
    if(p.build&&!p.selections.length)throw Error('PR_EMPTY_PROFILE: '+name);
    for(const selection of p.selections)for(const e of resolve(selection))if(historyPaths.has(e.path))throw Error('PR_HISTORY_IN_DEFAULT: '+e.path);
  }
  if(!policy.fallback.some(name=>policy.profiles[name]?.build))throw Error('PR_FALLBACK_MUST_EXECUTE');
  for(const h of policy.history){if(!routes.entries.some(e=>e.path===h.path)||h.replacement.some(p=>!routes.entries.some(e=>e.path===p)))throw Error('PR_HISTORY_MISSING_ENTRY');}
  // MVP bottom lines must stay in the default (fallback) union and can never be classified away.
  const fallbackPaths=new Set(policy.fallback.flatMap(n=>policy.profiles[n]?.selections??[]).flatMap(s=>resolve(s).map(e=>e.path)));
  for(const g of policy.gated)fallbackPaths.delete(g.path);
  for(const r of policy.required)for(const p of r.paths){if(historyPaths.has(p))throw Error('PR_REQUIRED_IN_HISTORY: '+p);if(!fallbackPaths.has(p))throw Error('PR_REQUIRED_NOT_DEFAULT: '+p);}
  const changedPaths=[...new Set(changes.flatMap(c=>c.paths))];
  const edited=new Set(changes.filter(c=>c.status!=='D').flatMap(c=>c.paths.slice(-1)));
  const deleted=new Set(changes.filter(c=>c.status==='D').flatMap(c=>c.paths));
  const renamedFrom=new Set(changes.filter(c=>c.status.startsWith('R')).flatMap(c=>c.paths.slice(0,1)));
  for(const p of changedPaths){
    const rule=policy.rules.find(r=>new RegExp(r.pattern,'u').test(p));const names=rule?.profiles??policy.fallback;
    for(const name of names){if(!policy.profiles[name])throw Error('PR_UNKNOWN_PROFILE: '+name);selected.add(name);}
    const existing=registered.get(p);
    if(existing&&edited.has(p)){direct.add(p);if(!historyPaths.has(p))entries.set(p,existing);}
    reasons.push({path:p,profiles:names,reason:rule?.reason??'Unknown path: current MVP fallback; never an empty production pass'});
  }
  const status=(h:History):HistoryStatus=>{
    if(h.class!=='out-of-scope'&&direct.has(h.path)&&h.applicable)return 'DIRECT_CHANGE_REQUIRES_CHECK';
    if(h.triggers.some(t=>changedPaths.some(p=>new RegExp(t,'u').test(p)))){
      return h.class==='out-of-scope'?'RISK_AREA_CHANGED_ON_DEMAND':'RISK_AREA_CHANGED_SELECTED';
    }
    return direct.has(h.path)?'EDITED_NOT_SELECTED':'HISTORICAL_ONLY_NOT_SELECTED';
  };
  const history=policy.history.map(h=>({path:h.path,class:h.class,status:status(h),reason:h.disposition}));
  for(const h of history){
    if(h.status==='DIRECT_CHANGE_REQUIRES_CHECK'||h.status==='RISK_AREA_CHANGED_SELECTED'){
      const entry=routes.entries.find(e=>e.path===h.path);if(entry)entries.set(entry.path,entry);
    }
  }
  const gated:GateDecision[]=[],excluded=new Set<string>();
  let build=false;
  for(const {path,reason,triggers,documents} of policy.gated){
    if(deleted.has(path))throw Error('PR_GATED_PATH_DELETED: '+path);
    const patterns=triggers.map(t=>new RegExp(t,'u'));
    const matched=edited.has(path)?path:changedPaths.find(p=>p!==path&&(documentPath.test(p)?documents.includes(p):patterns.some(re=>re.test(p))));
    if(!matched||(renamedFrom.has(path)&&!edited.has(path))){
      excluded.add(path);gated.push({path,reason,status:'GATED_NOT_SELECTED'});continue;
    }
    gated.push({path,reason,status:'GATED_SELECTED',matched_path:matched});
    if(desktopSteps.has(path)){selected.add('desktop');continue;}
    if(path.startsWith('tools/'))tools.add(path);
    else {const entry=registered.get(path);if(!entry)throw Error('PR_MISSING_ENTRY: '+path);entries.set(path,entry);}
    build=true;
  }
  const requirements:Requirements={database:false,browser:false,pyyaml:false,ffmpeg:false,windows:false,desktop_test:false,desktop_package:false};
  for(const name of selected){const p=policy.profiles[name];if(!p)throw Error('PR_UNKNOWN_PROFILE');build ||= p.build;requirements.pyyaml ||= p.pyyaml;requirements.windows ||= p.windows;
    for(const tool of p.tools)if(!excluded.has(tool))tools.add(tool);
    for(const s of p.selections){selections.add(s);for(const e of resolve(s))if(!excluded.has(e.path))entries.set(e.path,e);}}
  const candidates=[...entries.values()];
  requirements.windows ||= candidates.some(e=>e.requires_powershell);
  if(entries.has(desktopIntegrationEntry)&&!requirements.windows)throw Error('PR_NATIVE_RESOURCE_REQUIRED');
  requirements.windows ||= candidates.some(e=>isWindowsDesktopGraphics(e.path));
  if(requirements.windows)for(const p of windowsGraphics){
    const entry=registered.get(p);if(!entry)throw Error('PR_MISSING_ENTRY: '+p);entries.set(p,entry);
  }
  requirements.desktop_test=requirements.windows&&!excluded.has('desktop:test');
  requirements.desktop_package=requirements.windows&&!excluded.has('desktop:package');
  const sorted=[...entries.values()].sort((a,b)=>a.path.localeCompare(b.path,'en'));
  for(const e of sorted){requirements.database ||= e.requires_database;requirements.browser ||= e.requires_browser;requirements.pyyaml ||= e.requires_pyyaml;requirements.ffmpeg ||= e.requires_ffmpeg===true;}
  if(sorted.length&&!build)throw Error('PR_ENTRIES_REQUIRE_BUILD');
  if(build&&!sorted.length&&!tools.size)throw Error('PR_EMPTY_EXECUTION');
  // No silent drop: a changed registered test is either executed or reported as an explained, classified exclusion.
  const reportedExclusions=new Set(history.filter(h=>h.status==='EDITED_NOT_SELECTED'||h.status==='RISK_AREA_CHANGED_ON_DEMAND').map(h=>h.path));
  for(const p of direct)if(!entries.has(p)&&!reportedExclusions.has(p))throw Error('PR_SILENT_DROP: '+p);
  return {base,head,changes,profiles:[...selected].sort(),reasons,selection:{entries:sorted,flags:[],label:'pr-impact'},selections:[...selections].sort(),tools:[...tools].sort(),build,requirements,lane:!build?'docs':requirements.database?'database':'no-database',
    not_selected:Object.keys(policy.profiles).filter(n=>!selected.has(n)).map(profile=>({profile,reason:'NOT_SELECTED: no matching change; not a test pass'})),
    history,gated};
}
export async function createPlan(root:string,base:string,head='HEAD'):Promise<Plan>{
  const {loadRoutes}=await import('./routing.mjs');
  const delta=diff(root,base,head);
  const checkout=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  if(delta.head!==checkout)throw Error('PR_HEAD_CHECKOUT_MISMATCH');
  const routes=loadRoutes(root),policy=parsePolicy(JSON.parse(readFileSync(path.join(root,'plans/testing-policy.json'),'utf8')) as unknown,routes);
  const plan=planChanges(policy,routes,delta.changes,delta.base,delta.head);
  for(const tool of plan.tools)readFileSync(path.join(root,tool));
  return plan;
}
// Browser scenarios dominate the serial PR lane. Keep small plans on one runner.
export function databaseShards(plan:Plan):number[]{
  const browsers=plan.selection.entries.filter(e=>e.requires_browser&&!isWindowsDesktopEntry(e.path)).length;
  if(plan.lane!=='database'||browsers<16)return [1];
  return browsers<32?[1,2]:[1,2,3,4];
}
export function prExecution(plan:Plan,shard?:string){
  const linux=plan.selection.entries.filter(e=>!isWindowsDesktopEntry(e.path));
  if(shard===undefined)return {entries:linux,tools:plan.tools};
  const ids=databaseShards(plan);
  const id=ids.find(n=>shard===`${n}-of-${ids.length}`);
  if(id===undefined)throw Error('PR_SHARD_INVALID');
  // Partition the same sorted union on every host. Tool checks have a single owner.
  return {entries:linux.filter((_,i)=>i%ids.length===id-1),tools:id===1?plan.tools:[]};
}
export function databaseMatrix(plan:Plan){
  const ids=databaseShards(plan);
  return ids.map(shard=>{
    const {entries,tools}=prExecution(plan,`${shard}-of-${ids.length}`);
    return {
      shard,
      browser:entries.some(e=>e.requires_browser),
      ffmpeg:entries.some(e=>e.requires_ffmpeg),
      pyyaml:entries.some(e=>e.requires_pyyaml)||(tools.length>0&&plan.requirements.pyyaml),
    };
  });
}
async function run(root:string,plan:Plan,reportDir:string,shard?:string):Promise<void>{
  const {runSelection}=await import('./run-tests.mjs');
  // The caller has built once; runSelection retains exact artifact/host/flags/cleanup checks.
  const {entries,tools}=prExecution(plan,shard);
  const label=shard?`${plan.selection.label}-${shard}`:plan.selection.label;
  if(entries.length)runSelection(root,{...plan.selection,label,entries},{reportDir});
  if(tools.length){const result=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-concurrency=1',...tools.map(p=>path.join(root,'.build/tools',path.basename(p).replace(/\.mts$/u,'.mjs')))],{cwd:root,stdio:'inherit',windowsHide:true});if(result.error||result.status!==0)throw Error('PR_TOOL_TESTS_FAILED');}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2),options=new Map<string,string>();let execute=false,docs=false;
  while(args.length){const key=args.shift();if(key==='--run'){if(execute)throw Error('PR_ARGUMENTS');execute=true;continue;}if(key==='--check-docs'){if(docs)throw Error('PR_ARGUMENTS');docs=true;continue;}if(!key||!['--base','--head','--out','--report-dir','--shard'].includes(key)||options.has(key))throw Error('PR_ARGUMENTS');const value=args.shift();if(!value||value.startsWith('--'))throw Error('PR_ARGUMENTS');options.set(key,value);}
  if(options.has('--shard')&&!execute)throw Error('PR_ARGUMENTS');
  const base=options.get('--base');if(!base)throw Error('PR_BASE_REQUIRED');
  if(execute&&execFileSync('git',['status','--porcelain','-z'],{cwd:process.cwd(),encoding:'utf8',windowsHide:true,maxBuffer:GIT_MAX_BUFFER}).length)throw Error('PR_EXECUTION_REQUIRES_CLEAN_HEAD');
  const plan=await createPlan(process.cwd(),base,options.get('--head'));
  if(docs){const {checkAgentDocs}=await import('./check-agent-docs.mjs');const issues=checkAgentDocs(process.cwd(),plan.changes.flatMap(c=>c.paths));if(issues.length)throw Error('PR_DOCUMENT_LINKS: '+JSON.stringify(issues));}
  const json=JSON.stringify(plan,null,2)+'\n';const out=options.get('--out');if(out)writeFileSync(out,json);else process.stdout.write(json);
  if(process.env.GITHUB_OUTPUT&&!execute)appendFileSync(process.env.GITHUB_OUTPUT,Object.entries({lane:plan.lane,...plan.requirements,database_shards:JSON.stringify(databaseMatrix(plan))}).map(([key,value])=>`${key}=${value}\n`).join(''));
  if(execute){const report=options.get('--report-dir');if(!report)throw Error('PR_REPORT_DIR_REQUIRED');await run(process.cwd(),plan,report,options.get('--shard'));}
}
