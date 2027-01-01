import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hash, record, safeFile, strings } from './common.mjs';
import { loadRoutes, select, type Routes, type Selection } from './routing.mjs';

export const ACCEPTANCE_PATH='plans/yxx-current-readiness-acceptance.v4.json';
// ADR-0066 pins the original inventory. ADR-0084 records replacements without rewriting v4.
const replaced=new Map<string,string>([
  ['tests/t35-late-read-success.browser.test.mts','tests/t35-late-read-denial.browser.test.mts'],
  ['tests/wbint-t43-four-source-first.browser.test.mts','tests/human-workbench-process.browser.test.mts'],
  ['tests/wbint-t43-four-source-service-loop.browser.test.mts','tests/human-workbench-process.browser.test.mts'],
  ['tests/wbint-t43-material-projection.integration.test.mts','tests/workbench-intake-projection.integration.test.mts'],
  ['tests/wbint-t43-competition-recovery.browser.test.mts','tests/workbench-assignment-reconciliation.browser.test.mts'],
]);

const additions=['tests/formal-backup-restore.integration.test.mts','tests/formal-database.integration.test.mts','tests/human-workbench-directory.browser.test.mts','tests/p2-007-manual-report-directory-coverage.test.mts','tests/workbench-assignment-reconciliation.browser.test.mts','tests/workbench-intake-projection.integration.test.mts'];
function readAcceptance(root:string,routes:Routes): {
  status:string; contract_sha256:string; replacements:Record<string,string>; current_files:string[]; additional_files:string[]; historical_registered_files:string[];
  historical_head:string; historical_base:string; historical_strict_command:string[]; historical_regression_files:string[];
  live_authorized:false;
} {
  const text=readFileSync(safeFile(root,ACCEPTANCE_PATH),'utf8'),doc=record(JSON.parse(text) as unknown);
  assert.deepEqual(Object.keys(doc).sort(),['schema_version','contract','current_files','historical_registered_files',
    'historical_head','historical_base','historical_strict_command','historical_regression_files','live_authorized'].sort());
  assert.equal(doc.schema_version,1);assert.equal(doc.contract,'ADR-0066');assert.equal(doc.live_authorized,false);
  assert.equal(doc.historical_head,'41edd855e7bc55149facb6a4b2e0076776c22e66');
  assert.equal(doc.historical_base,'375d47b013017edb858206cc5f3475c9aed77dfd');
  const original=strings(doc.current_files),historical=strings(doc.historical_registered_files);
  assert.deepEqual(original,[...new Set(original)].sort());
  const current=[...original.filter(file=>!replaced.has(file)),...additions].sort();
  for(const [retired,replacement] of replaced){
    assert.ok(original.includes(retired)&&!current.includes(retired)&&current.includes(replacement),'CURRENT_REPLACEMENT_MISSING');
  }
  assert.deepEqual(historical,['tests/yxx-ss-008-validation-scope.test.mjs']);
  assert.deepEqual([...current,...historical].sort(),routes.entries.map(entry=>entry.path).sort());
  assert.deepEqual(current,[...new Set(current)].sort());
  const historicalStrict=strings(doc.historical_strict_command),regressions=strings(doc.historical_regression_files);
  assert.deepEqual(historicalStrict,['node','scripts/validate-yxx-self-service.mjs','--require-ready']);
  assert.deepEqual(regressions,[...historical,'tests/yxx-ss-009-evidence.test.mjs',
    'tests/yxx-ss-009-evidence-history.test.mjs','tests/yxx-ss-009-governance.test.mjs']);
  return {status:'EXECUTION_PLAN_NOT_READINESS',contract_sha256:hash(text.replaceAll('\r\n','\n')),
    replacements:Object.fromEntries(replaced),current_files:current,additional_files:[...additions],historical_registered_files:historical,historical_head:doc.historical_head,
    historical_base:doc.historical_base,historical_strict_command:historicalStrict,historical_regression_files:regressions,live_authorized:false};
}
export function currentAcceptance(root:string) {
  return readAcceptance(root,loadRoutes(root));
}

function windowsFiles(routes:Routes,current:string[]):string[] {
  const desktop=select(routes,'selection','pr-desktop').entries;
  const registered=new Set(desktop.map(entry=>entry.path));
  const files=current.filter(file=>registered.has(file));
  assert.equal(files.length,desktop.length,'MIGRATION_CURRENT_WINDOWS_SELECTION_INVALID');
  return files;
}

type DispatchMode='full'|'certify';
export function currentSelection(root:string,shardId?:string,mode:DispatchMode='full'):Selection {
  const routes=loadRoutes(root);
  let files:string[];
  if(shardId===undefined)files=readAcceptance(root,routes).current_files;
  else if(shardId==='windows'&&mode==='full')files=windowsFiles(routes,readAcceptance(root,routes).current_files);
  else {
    if(!/^[1-9][0-9]*\/[1-9][0-9]*$/u.test(shardId))throw new Error('MIGRATION_CURRENT_SHARD_INVALID');
    const shard=currentShardPlan(root,shardId.split('/')[1]??'',mode).shards.find(item=>item.id===shardId);
    if(!shard)throw new Error('MIGRATION_CURRENT_SHARD_INVALID');
    files=shard.files;
  }
  return {label:shardId===undefined?'yxx-current-full':`yxx-current-shard-${shardId}`,flags:[],...(mode==='full'?{currentFull:true}:{}),entries:files.map(file=>{
    const entry=routes.entries.find(entry=>entry.path===file);assert.ok(entry);return entry;
  })};
}

export function currentShardPlan(root:string,countText:string,mode:DispatchMode='full') {
  if(!/^(?:[1-9]|1[0-6])$/u.test(countText))throw new Error('MIGRATION_CURRENT_SHARD_INVALID');
  const count=Number(countText),routes=loadRoutes(root),plan=readAcceptance(root,routes);
  assert.ok(mode==='full'||mode==='certify','MIGRATION_CURRENT_MODE_INVALID');
  const windows_files=mode==='full'?windowsFiles(routes,plan.current_files):[];
  const numbered=plan.current_files.filter(file=>!windows_files.includes(file));
  if(count>numbered.length)throw new Error('MIGRATION_CURRENT_SHARD_INVALID');
  const shards=Array.from({length:count},(_,index)=>({id:`${index+1}/${count}`,
    files:numbered.filter((_,position)=>position%count===index)}));
  return {...plan,shards,windows_files};
}
