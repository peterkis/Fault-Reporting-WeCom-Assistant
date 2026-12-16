import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {g2TestFiles} from '../app/server/scripts/p2-g2-synthetic-e2e.mjs';
import {g2CandidateInventory} from '../app/server/src/p2-g2-candidate.mjs';
import {readYxxLocalValidationScope} from '../app/server/src/yxx-self-service-validation-scope.mjs';
import {SS009_BASE} from '../app/server/src/yxx-self-service-verification.mjs';
import {g2EvidenceTime,assertG2EvidenceTime} from '../app/server/src/p2-g2-evidence-time.mjs';
const git=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
const json=file=>JSON.parse(readFileSync(file,'utf8'));

test('SS-009 governance preserves historical baseline user files parent gate and full collector coverage',async()=>{
  assert.equal(git(['merge-base',SS009_BASE,'HEAD']),SS009_BASE);
  assert.throws(()=>readYxxLocalValidationScope(process.cwd()),{code:'YXX_LOCAL_VALIDATION_SCOPE_INVALID'});
  const start=json('evidence/yxx-ss-009-start.json');assertG2EvidenceTime(start);
  const t02='7eefaa99591bfaa2e787701efd315ff701c51f35';
  const t02Ignore=git(['rev-parse',t02+':.gitignore']);
  assert.equal(t02Ignore,'aa57596e5110d368ed27f59bf698f5433670544b');
  const scope=json('plans/yxx-current-readiness-scope.v4.json');
  assert.equal(scope.contract,'ADR-0066');
  const previous=json('plans/yxx-current-readiness-scope.v3.json');
  assert.equal(previous.contract,'ADR-0064');
  const added='database/migrations/080_workbench_read_indexes.sql';
  assert.equal(scope.files.filter(file=>file.path===added).length,1);
  assert.deepEqual(scope.files.filter(file=>file.path!==added),previous.files);
  assert.deepEqual(scope.default_files,previous.default_files);
  const pinned=scope.files.find(file=>file.path==='.gitignore');
  assert.equal(pinned.blob,'861ab26f11665993eb7f62adfc10d7892ed184db');
  assert.equal(git(['hash-object','.gitignore']),pinned.blob);
  assert.equal(git(['rev-parse',':.gitignore']),pinned.blob);
  const rules=text=>text.split(/\r?\n/u).filter(line=>line.length>0&&!line.startsWith('#'));
  const original=rules(execFileSync('git',['cat-file','blob',t02Ignore],{encoding:'utf8'}));
  const current=rules(readFileSync('.gitignore','utf8'));
  let matched=0;
  for(const rule of current)if(rule===original[matched])matched++;
  assert.equal(matched,original.length,'each original T02 ignore rule remains in its original order');
  const live=json('evidence/p2-g2-yxx-targeted-live-summary.json');assert.equal(live.identity.mode,'VERIFIED_DELEGATED_MAPPING');assert.equal(live.identity.raw_same_namespace,false);assert.equal(live.identity.official_A_B_conversion,'VERIFIED');assert.equal(live.full_p2_g2_live,'NOT_RUN');
  const frozen=JSON.parse(execFileSync('git',['show',SS009_BASE+':evidence/p2-g2-yxx-targeted-live-summary.json'],{encoding:'utf8'}));assert.deepEqual(live,frozen);
  const phase=json('plans/current_phase.json');assert.equal(phase.last_completed_task,'P2-012');assert.equal(phase.last_completed_gate,'P2-G1');assert.equal(phase.last_completed_architecture_task,'ARCH-006');
  const files=g2TestFiles('full'),candidate=g2CandidateInventory();
  const historicalFiles=new Set(git(['ls-tree','-r','--name-only',t02,'--','tests/']).split('\n'));
  const {loadRoutes,expandPatterns}=await import(new URL('../.build/tools/routing.mjs',import.meta.url));
  const routes=loadRoutes(process.cwd());
  const acceptance=json('plans/yxx-current-readiness-acceptance.v4.json');
  assert.equal(acceptance.contract,'ADR-0066');
  const obligations=new Set([...acceptance.current_files,...acceptance.historical_registered_files]);
  for(const name of ['evidence/p2-g2-yxx-entry-creation-v2-regression-run.json','evidence/yxx-ss-008-pr18-full-regression-run.json']){
    for(const file of json(name).files){
      assert.ok(historicalFiles.has(file.path),file.path);
      // The routing registry verifies the frozen legacy source and every named
      // replacement for retired entries. Missing unregistered paths must fail.
      for(const entry of expandPatterns([file.path],routes.entries,routes.retired)){
        assert.ok(files.includes(entry.path) && obligations.has(entry.path),entry.path);
      }
    }
  }
  assert.ok(files.length>=183);assert.equal(new Set(files).size,files.length);for(const file of files)assert.ok(candidate.files.some(f=>f.path.replace(/\.mts$/u,'.mjs')===file.replace(/\.mts$/u,'.mjs')));
  const stamp=g2EvidenceTime();assertG2EvidenceTime(stamp);assert.throws(()=>assertG2EvidenceTime({...stamp,event_epoch_ms:Number(stamp.event_epoch_ms)}));
});

const parse=file=>JSON.parse(execFileSync('python',['-c','import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.stdin.buffer.read().decode("utf-8"))))'],{input:readFileSync(file,'utf8'),encoding:'utf8'}));
// Keep the AC015/AC020 scenario identity pinned by the immutable SS009 mapping.
// The current contract includes eight APIs; retain its stronger assertions below.
test('SS-009 parsed OpenAPI resolves seven member APIs consistently with unique operation IDs and shared time types',()=>{
  const shared=parse('contracts/yxx_self_service.openapi.yaml');
  const endpoints=Object.keys(shared.paths).filter(p=>p.startsWith('/api/yixiaoxiu/'));assert.equal(endpoints.length,8);
  assert.ok(shared.paths['/api/yixiaoxiu/service-catalog']?.get,'PR51 current member catalog GET remains part of the contract');
  for(const file of ['contracts/openapi.yaml','contracts/conversation_center.openapi.yaml']){
    const doc=parse(file),seen=new Set();
    for(const [route,raw] of Object.entries(doc.paths)){
      let item=raw;
      if(raw.$ref){const [relative,pointer]=raw.$ref.split('#');const target=parse('contracts/'+relative.replace(/^\.\//u,''));item=pointer.split('/').slice(1).reduce((v,k)=>v[k.replaceAll('~1','/').replaceAll('~0','~')],target);assert.ok(item);}
      for(const method of ['get','post','put','delete','patch'])if(item[method]?.operationId){assert.ok(!seen.has(item[method].operationId));seen.add(item[method].operationId);}
      if(endpoints.includes(route))assert.deepEqual(item,shared.paths[route]);
    }
    for(const route of endpoints)assert.ok(doc.paths[route]);
  }
  for(const file of ['contracts/yxx_self_service_request_detail.schema.json','contracts/yxx_self_service_receipt.schema.json']){
    // Schemas use the existing platform contracts rather than RFC3339 dates.
    const text=readFileSync(file,'utf8');assert.ok(!text.includes('"format": "date-time"'));assert.ok(/local_datetime|epoch_ms_string/u.test(text));
  }
});
