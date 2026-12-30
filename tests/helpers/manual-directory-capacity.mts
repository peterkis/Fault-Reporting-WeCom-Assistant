import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {arch,cpus,freemem,platform,release,totalmem} from 'node:os';
import {join,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createReporterSuggestions,parseSuggestionRequest} from '../../app/server/src/manual-reporter-suggestions.mjs';
import {withT43Fixture,rows,text,type T43Fixture} from './t43-full-service-fixture.mjs';
import {chooseReporter,type ManualDirectoryFixture} from './t43-manual-directory.mjs';
import {checkStalePage,measureInputs,type Measurement,type RecordMeasurement} from './manual-directory-browser-sample.mjs';

type Fixture=T43Fixture&{directory:ManualDirectoryFixture};
type Size=3000|4000|4273;
const scenarios=[
  ['han','张','张'],['broad','陈','陈'],['initials','ztm','张'],['mixed','张tm','张'],
  ['full','zhangtongming','张'],['empty','liux','林'],['department','合成科室1 张','合成科室1 张'],
  ['literal','陈测试410','陈测试410'],
] as const;
const write=(file:string,data:unknown)=>writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
function percent(values:number[]){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  const pick=(q:number)=>sorted.length?Number(sorted[Math.ceil(sorted.length*q)-1]?.toFixed(2)):null;
  return {samples:sorted.length,p50:pick(.5),p95:pick(.95),max:pick(1)};
}

function summarize(samples:Measurement[]){
  const buckets=new Map<string,Measurement[]>();
  for(const sample of samples){
    const key=sample.scenario+'/'+sample.delay+(sample.round<0?'/cold':'');
    const bucket=buckets.get(key)??[];
    bucket.push(sample);buckets.set(key,bucket);
  }
  return Object.fromEntries([...buckets].map(([name,items])=>{
    const finished=items.filter(r=>r.outcome==='visible');
    const durations=percent(finished.map(r=>r.ms));
    const phase=(key:'wait'|'http'|'render'|'prepare'|'query'|'recheck')=>percent(finished.flatMap(r=>typeof r[key]==='number'?[r[key]]:[]));
    return [name,{attempts:items.length,success:finished.length,
      refused:items.filter(r=>r.outcome==='refused').length,cancelled:items.filter(r=>r.outcome==='cancelled').length,
      timeout:items.filter(r=>r.outcome==='timeout').length,incorrect:items.filter(r=>r.outcome==='incorrect').length,
      otherFailures:items.filter(r=>r.outcome==='failure').length,
      requests:items.reduce((n,r)=>n+r.requests,0),cancelledRequests:items.reduce((n,r)=>n+(r.cancellations??0),0),
      rejectedRequests:items.reduce((n,r)=>n+(r.rejections??0),0),ms:durations,dispatch:phase('wait'),http:phase('http'),render:phase('render'),
      ...(items[0]?.prepare===undefined?{}:{preQuery:phase('prepare'),pageSql:phase('query'),recheckSql:phase('recheck')}),
      ...(items[0]?.delay&&durations.p50!==null&&durations.p95!==null&&items[0].round>=0?
        {p50DeltaMs:Number((durations.p50-150).toFixed(2)),p95DeltaMs:Number((durations.p95-250).toFixed(2))}:{}),
    }];
  }));
}

// Plans must not carry SQL parameters or original identity predicates into the report.
function compactPlan(raw:unknown):Record<string,unknown>{
  assert.ok(raw&&typeof raw==='object');
  const row=raw as Record<string,unknown>;
  const keys=['Node Type','Relation Name','Index Name','Actual Loops','Actual Rows','Actual Total Time',
    'Shared Hit Blocks','Shared Read Blocks','Temp Read Blocks','Temp Written Blocks'];
  return {...Object.fromEntries(keys.filter(key=>key in row).map(key=>[key,row[key]])),
    ...(Array.isArray(row.Plans)?{Plans:row.Plans.map(compactPlan)}:{})};
}

async function measureService(f:Fixture,size:Size,count:number,folder:string,record:RecordMeasurement){
  const {options,state}=f.directory,actor=f.principals[0];assert.ok(actor);
  const plans:Record<string,unknown[]>={};
  let calls=0,queries=0,largest=0;
  const observed=new Proxy(f.pool,{get(target,key,receiver){
    if(key!=='query')return Reflect.get(target,key,receiver);
    return async(sql:string,params:unknown[])=>{
      assert.doesNotMatch(sql,/\b(?:UPDATE|INSERT|DELETE|MERGE)\b/u);
      const start=performance.now();
      const result=await target.query(sql,params);
      queries++;last.push({sql,params,start,ms:performance.now()-start});return result;
    };
  }});
  const indexed=createReporterSuggestions(options),literal=createReporterSuggestions({...options,pinyinEnabled:false});
  const last:{sql:string;params:unknown[];start:number;ms:number}[]=[];
  const session=()=>({sql:'TRUE',values:[]});
  async function run(q:string,index=true,cursor:string|null=null){
    assert.ok(actor);
    last.length=0;calls++;
    const start=performance.now();
    const result=await (index?indexed:literal)(observed,actor,parseSuggestionRequest({q,cursor}),session);
    const ms=performance.now()-start;
    assert.equal(last.length,2);const payload=JSON.stringify(result);
    assert.doesNotMatch(payload,/person-|employee-|t43-open|1380000|application_member_id|workbench-reporter:/u);
    const size=Buffer.byteLength(payload);largest=Math.max(largest,size);
    assert.ok(size<=16384);
    const people=result.groups.flatMap(g=>g.people);
    assert.ok(new Set(people.map(p=>p.person_ref)).size<=10);
    const [page,check]=last;assert.ok(page&&check);
    return {result,ms,size,people,timing:{prepare:page.start-start,query:page.ms,recheck:check.ms}};
  }
  const counts=await f.pool.query(`SELECT member_count,department_count,membership_count,
     (SELECT count(*)::int FROM directory.member_current WHERE source_scope=$1 AND nickname='张同名') AS homonyms,
     (SELECT count(*)::int FROM reporter_search.prefix WHERE source_scope=$1) AS prefixes
     FROM directory.current_snapshot WHERE source_scope=$1`,[options.scope]);
  assert.equal(counts.rows[0]?.member_count,size);assert.equal(counts.rows[0]?.department_count,330);
  assert.equal(counts.rows[0]?.homonyms,409);assert.equal(counts.rows[0]?.membership_count,size+Math.floor(size/7));
  const expect=new Map<string,Awaited<ReturnType<typeof run>>>();
  for(const [name,q,plain] of scenarios){
    const sample=await run(q);
    record({scenario:'service-'+name,delay:0,round:-1,outcome:'visible',ms:sample.ms,...sample.timing,requests:1,rows:sample.people.length});
    plans[name]=[];
    for(const {sql,params} of last){
      const row=await f.pool.query<{'QUERY PLAN':{Plan:unknown}[]}>('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,params);
      plans[name].push(compactPlan(row.rows[0]?.['QUERY PLAN'][0]?.Plan));
    }
    const baseline=await run(plain,false);
    assert.deepEqual(sample.result.groups,baseline.result.groups);
    assert.equal(sample.result.state,baseline.result.state);expect.set(name,baseline);
  }
  for(let n=0;n<count;n++){
    for(let offset=0;offset<scenarios.length;offset++){
      const scenario=scenarios[(n+offset)%scenarios.length];assert.ok(scenario);
      const [key,q]=scenario;
      const x=await run(q),ref=expect.get(key);assert.ok(ref);
      assert.equal(x.result.state,ref.result.state);assert.equal(!!x.result.next_cursor,!!ref.result.next_cursor);
      assert.deepEqual(x.result.groups,ref.result.groups);
      record({scenario:'service-'+key,delay:0,round:n,ms:x.ms,...x.timing,outcome:'visible',requests:1,rows:x.people.length});
    }
  }
  let cursor:string|null=null,pages=0;
  const members=new Set<string>(),relations=new Set<string>();
  do{
    const row=await run('ztm',true,cursor);cursor=row.result.next_cursor;
    for(const p of row.people){
      assert.equal(p.display_name,'张同名');assert.ok(!relations.has(p.relationship_ref));
      members.add(p.person_ref);relations.add(p.relationship_ref);
    }
    pages++;
    record({scenario:'service-page',delay:0,round:pages,ms:row.ms,...row.timing,outcome:'visible',requests:1,rows:row.people.length});
  }while(cursor!==null);
  assert.equal(members.size,409);assert.equal(relations.size,467);
  assert.equal(state.treeCalls,1);assert.equal(state.detailCalls,0);assert.equal(queries,calls*2);
  write(join(folder,'plans.json'),plans);
  return {counts:counts.rows[0],calls,queries,largest,pages,uniqueMembers:members.size,uniqueRelationships:relations.size};
}

export async function exerciseConcurrency(f:Fixture,folder:string){
  const {state,grant,hooks,publish}=f.directory;
  const operator=f.staff[8],caller=f.principals[8];assert.ok(operator&&caller);
  const scopes=new Map(f.principals.slice(0,8).map((id,i)=>[id,['s'+(i+1)]]));
  await grant(f.principals,['PHONE','SEX'],true,scopes);
  const choice=await chooseReporter(operator,'陈测试410','合成科室80');
  const path='/api/workbench/reporter-directory/suggestions';
  let mixed=0,notGranted=0,lastSuccess='';
  async function wave(tag:string,expected:string[],stale=false){
    const start=performance.now();
    const results=await Promise.all(f.staff.slice(0,8).map(async(client,index)=>{
      const t=performance.now();
      const r=await client.post(path,{q:'ztm'});const ms=performance.now()-t;
      if(r.status===409&&tag==='overlap')return {status:r.status,ms};
      assert.equal(r.status,200);
      const groups=rows(r.body.groups);
      assert.equal(groups.length,1);
      const names=groups.map(g=>text(g.department_name));
      const gen=expected.find(prefix=>names.every(name=>name.startsWith(prefix)));
      if(!gen)mixed++;
      if(!names.every(name=>name===gen+String(index+1)))notGranted++;
      const entries=groups.flatMap(g=>rows(g.people));
      const expectedRows=Array.from({length:409},(_,i)=>i+1).filter(n=>
        n%330===index+1||(n%7===0&&(n+1)%330===index+1));
      assert.equal(entries.length,expectedRows.length);
      assert.ok(entries.every(p=>p.display_name==='张同名'));
      assert.equal(Boolean(r.body.stale),stale);
      if(stale)lastSuccess=text(r.body.last_success_at);
      assert.doesNotMatch(r.raw,/phone|employee-|person-|t43-open|1380000/u);
      return {status:r.status,ms,gen};
    }));
    assert.equal(results.length,8);
    return {tag,results,ms:performance.now()-start};
  }
  const previousDetails=state.detailCalls;
  let release=()=>{},entered=()=>{};
  const block=new Promise<void>(resolve=>{release=resolve;});
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  hooks.beforeTree=async()=>{entered();await block;};
  state.ward='更新科室';
  const updating=publish();
  const command={schema_version:2,client_command_id:randomUUID(),source:'PHONE',description:'合成门诊电话打印机打印不了。',
    location:{text:'合成位置',unknown:false},reporter:choice.reporter};
  const waves:Awaited<ReturnType<typeof wave>>[]=[];
  let begin=performance.now(),admission=0;
  try{
    await Promise.race([ready,updating.then(()=>assert.fail('expected a held publication'))]);
    begin=performance.now();
    const [first,created]=await Promise.all([wave('publishing',['合成科室']),operator.post('/api/workbench/reports',command)
      .then(response=>{admission=performance.now()-begin;return response;})]);
    assert.equal(created.status,202);assert.ok((await f.intake(text(created.body.intake_id))).ticketId);
    assert.equal((await operator.post('/api/workbench/reports',command)).status,200);
    assert.equal(state.detailCalls,previousDetails+1);
    waves.push(first);
  }finally{release();delete hooks.beforeTree;}
  const resumed=performance.now();
  const [duringUpdate,publishMs]=await Promise.all([wave('overlap',['合成科室','更新科室']),updating.then(()=>performance.now()-resumed)]);
  waves.push(duringUpdate,await wave('published',['更新科室']));
  const again=performance.now();state.failed=true;
  await assert.rejects(publish(),/REPORTER_DIRECTORY_SYNC_FAILED/u);
  waves.push(await wave('failed',['更新科室'],true));
  const failureAndStaleReadMs=performance.now()-again;
  assert.ok(lastSuccess);
  let restored=0;
  await checkStalePage(f,folder,lastSuccess,async()=>{
    state.failed=false;state.ward='合成科室';
    const before=performance.now();await publish();
    restored=performance.now()-before;
  });
  waves.push(await wave('restored',['合成科室']));
  await grant(f.principals.slice(1),['PHONE','SEX'],true,scopes);
  const denied=await f.staff[0]?.post(path,{q:'ztm'});
  assert.equal(denied?.status,403);assert.doesNotMatch(denied.raw,/张同名|person_ref|合成科室/u);
  assert.equal(mixed,0);assert.equal(notGranted,0);
  assert.equal((await f.pool.query('SELECT 1 FROM workbench_reporter.manual_report_contact')).rowCount,1);
  assert.equal(f.senderCalls.length,0);assert.equal(state.treeCalls,4);assert.equal(state.detailCalls,previousDetails+1);
  return {waves,mixed,notGranted,admission,accepted:1,replay:1,denied:denied.status,lastSuccess,staleUi:true,recoveredUi:true,
    publishMs,restoredMs:restored,failureAndStaleReadMs,detailCalls:state.detailCalls,treeCalls:state.treeCalls,memberCalls:state.memberCalls};
}

export async function measureDirectory(size:Size,folder:string,probe=false){
  const db=new URL(process.env.PILOT_DATABASE_URL??'');
  assert.ok(process.env.TS_MIGRATION_TEST_DB_ISOLATED==='1'&&db.hostname==='127.0.0.1'&&db.pathname==='/migration_ci');
  assert.ok(isAbsolute(folder)&&!existsSync(folder));
  const source=process.env.TS_MIGRATION_TEST_SOURCE_ROOT,runtime=process.env.TS_MIGRATION_TEST_RUNTIME_ROOT;
  assert.ok(source&&runtime);
  for(const path of [source,runtime]){
    const outside=relative(path,folder);
    assert.ok(isAbsolute(outside)||/^\.\.[\\/]/u.test(outside));
  }
  mkdirSync(folder);
  const manifest=readFileSync(join(runtime,'build-manifest.json'));
  const samples:Measurement[]=[],count=probe?2:100;
  const record:RecordMeasurement=row=>{samples.push(row);appendFileSync(join(folder,'timings.jsonl'),JSON.stringify(row)+'\n');};
  const machine={node:process.versions.node,platform:platform(),release:release(),arch:arch(),cpu:cpus()[0]?.model,cores:cpus().length,
    memory:totalmem(),clock:'performance.now / monotonic milliseconds',network:'local loopback TLS; synthetic external identities',
    commit:JSON.parse(manifest.toString('utf8')).source.head,manifest:createHash('sha256').update(manifest).digest('hex'),size,count,probe};
  write(join(folder,'machine.json'),machine);
  const started=performance.now(),cpu=process.cpuUsage();
  let rss=0,minimumFree=freemem(),busy=0,queued=0;
  await withT43Fixture(async f=>{
    assert.ok(f.directory);
    const checked={...f,directory:f.directory};
    const interval=setInterval(()=>{
      rss=Math.max(rss,process.memoryUsage().rss);minimumFree=Math.min(minimumFree,freemem());
      busy=Math.max(busy,f.pool.totalCount-f.pool.idleCount);queued=Math.max(queued,f.pool.waitingCount);
    },100);
    try{
      const version=(await f.pool.query("SELECT current_setting('server_version') AS postgres,current_setting('TimeZone') AS timezone")).rows[0];
      const service=await measureService(checked,size,count,folder,record);write(join(folder,'service.json'),service);
      const ui=await measureInputs(f,count,folder,record);write(join(folder,'ui.json'),ui);
      const concurrent=await exerciseConcurrency(checked,folder);write(join(folder,'concurrent.json'),concurrent);
      const elapsed=performance.now()-started;
      write(join(folder,'summary.json'),{machine,version,elapsed,stats:summarize(samples),service,ui,
        resources:{nodePeakRss:rss,minFree:minimumFree,peakBusy:busy,peakQueued:queued,nodeCpuUsec:process.cpuUsage(cpu)}});
    }finally{clearInterval(interval);}
  },{reporterDirectory:true,directorySize:size});
  write(join(folder,'released.json'),{released:true});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,amount,folder]=process.argv.slice(2);
  const size=Number(amount);
  assert.ok(process.argv.length===5&&(mode==='--probe'||mode==='--measure')&&folder&&
    (size===3000||size===4000||size===4273),'use --probe or --measure, roster size and a fresh absolute output directory');
  await measureDirectory(size,folder,mode==='--probe');
}
