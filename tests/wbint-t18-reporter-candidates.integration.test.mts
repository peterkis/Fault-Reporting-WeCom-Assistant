import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import type {ManualReporterDirectoryOptions} from '../contracts/workbench_reporter_candidates_contracts.js';
import {mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createReporterSuggestions,parseSuggestionRequest} from '../app/server/src/manual-reporter-suggestions.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';

interface Fixture {origin:string;cookies:string[];principals:{id:string}[]}

test('MRD-07 authorized name and department pages are small, revocable and bound to one version',async t=>{
 const tmp=await mkdtemp(join(tmpdir(),'mrd-lookup-'));
 try{
  await withWeb01Fixture(async({pool,principals}:Fixture&{pool:PostgresPool})=>{
   const scope='workbench-reporter:'+'a'.repeat(64),version='b'.repeat(64),file=join(tmp,'grants.json');
   const [admin,handler]=principals;assert.ok(admin&&handler);
   const actor=handler.id;
   const departments=['a','b',...Array.from({length:110},(_,i)=>'wide-'+i)];
   const people=Array.from({length:19},(_,i)=>({person:'pid-'+i,employee:'badge-'+i}));
   // An unauthorized exact match must not take a slot or affect ambiguity.
   const grants=[{principalId:actor,departmentIds:departments,people},{principalId:admin.id,departmentIds:['a']}];
   const validUntilEpochMs=String(Date.now()+3_600_000);
   const replace=async(revision:number,items:unknown=grants)=>{
    await writeFile(file+'.next',JSON.stringify({schemaVersion:1,validUntilEpochMs,revision,grants:items,scope}));
    await rename(file+'.next',file);
   };
   await replace(1);
   await pool.query(`INSERT INTO directory.current_snapshot(source_scope,snapshot_version,root_ref_hash,
    department_count,member_count,membership_count,fetched_at,published_at)
    VALUES($1,$2,repeat('c',64),113,19,129,platform.local_now(),platform.local_now())`,[scope,version]);
   await pool.query(`INSERT INTO directory.department_current(source_scope,snapshot_version,provider_department_id,name,depth)
    SELECT $1,$2,id,CASE id WHEN 'a' THEN '合成甲科' WHEN 'b' THEN '合成乙科' WHEN 'secret' THEN '保密科室' ELSE repeat('宽',150) END,0
    FROM unnest($3::text[]) AS d(id)`,[scope,version,[...departments,'secret']]);
   await pool.query(`INSERT INTO directory.member_current(source_scope,snapshot_version,provider_user_id,employee_id,nickname,account_status,phone,avatar_url,fetched_at)
    SELECT $1,$2,'pid-'||n,CASE n WHEN 0 THEN 'reused-badge' ELSE 'badge-'||n END,
      CASE WHEN n IN (1,2) THEN '张同名' WHEN n IN (3,15) THEN '张单独' WHEN n=0 THEN '张'
           WHEN n=16 THEN '宽姓名' WHEN n=17 THEN 'Lin-Test' WHEN n=18 THEN '张隐藏' ELSE '张合成'||n END,
      CASE n WHEN 14 THEN 'INACTIVE' ELSE 'UNKNOWN' END,'13900009999','https://test.invalid/image',platform.local_now()
    FROM generate_series(0,18) n`,[scope,version]);
   await pool.query(`INSERT INTO directory.membership_current(source_scope,snapshot_version,provider_user_id,provider_department_id)
    SELECT $1,$2,'pid-'||n,CASE WHEN n IN (15,18) THEN 'secret' ELSE 'a' END FROM generate_series(0,18) n WHERE n<>16
    UNION ALL SELECT $1,$2,'pid-1','b'
    UNION ALL SELECT $1,$2,'pid-16','wide-'||n FROM generate_series(0,109) n`,[scope,version]);
   const search=createReporterSuggestions({scope,file,secret:'private-synthetic-key-for-tests'});
   let reads=0,delayed:(()=>Promise<void>)|undefined;
   const observed=new Proxy(pool,{get(target,key,receiver){
    if(key!=='query')return Reflect.get(target,key,receiver);
    return async(sql:string,params:unknown[])=>{
     reads++;
     assert.doesNotMatch(sql,/\b(?:UPDATE|INSERT|DELETE|MERGE)\b|张/u);
     const result=await target.query(sql,params);
     if(delayed){const change=delayed;delayed=undefined;await change();}
     return result;
    };
   }});
   const lookup=async(raw:unknown,user=actor)=>search(observed,user,parseSuggestionRequest(raw),()=>({sql:'TRUE',values:[]}));
   for(const q of ['',' ','t','Ｔ','%','*','_','12','张\n','张'.repeat(65)])
    await assert.rejects(lookup({q}),{status:400});
   await assert.rejects(lookup({q:'张',cursor:'invalid'}),{status:409});
   assert.equal(reads,0);
   const first=await lookup({q:'张'});
   assert.equal(first.state,'READY');const cursor=first.next_cursor;assert.ok(cursor);
   const distinct=(page:typeof first)=>new Set(page.groups.flatMap(g=>g.people.map(r=>r.person_ref)));
   assert.equal(distinct(first).size,10);
   const previous=reads;
   for(const request of [{q:'张',limit:5,cursor},{q:'王',cursor},{q:'张',department:'甲',cursor},{q:'张',cursor:'1'+cursor}]){
    await assert.rejects(lookup(request),{status:409});
   }
   await assert.rejects(lookup({q:'张',cursor},admin.id),{status:409});
   const later=Date.now()+301000;
   const clock=t.mock.method(Date,'now',()=>later);
   try{await assert.rejects(lookup({q:'张',cursor}),{status:409});}finally{clock.mock.restore();}
   assert.equal(reads,previous);
   const second=await lookup({q:'张',cursor});
   assert.equal(second.next_cursor,null);
   const entries=[...first.groups,...second.groups].flatMap(g=>g.people);
   assert.equal(entries.length,14);
   assert.equal(new Set(entries.map(r=>r.person_ref)).size,13);
   assert.equal(new Set(entries.map(r=>r.relationship_ref)).size,14);
   assert.equal(entries.filter(r=>r.ambiguous).length,2);
   for(const page of [first,second]){
    assert.deepEqual(Object.keys(page).sort(),['directory_version','groups','last_success_at','next_cursor','schema_version','state']);
    for(const group of page.groups)assert.deepEqual(Object.keys(group).sort(),['department_name','department_ref','people']);
   }
   for(const person of entries){
    assert.deepEqual(Object.keys(person).sort(),['ambiguous','display_name','person_ref','relationship_ref']);
    assert.doesNotMatch(person.display_name,/9999|张隐藏|张合成14/u);
   }
   assert.doesNotMatch(JSON.stringify([first,second]),/pid-|badge-|13900009999|test\.invalid|保密科室|workbench-reporter|private-synthetic/u);
   assert.equal((await lookup({q:'ＬＩ'})).groups[0]?.people[0]?.display_name,'Lin-Test');
   assert.equal((await lookup({q:'张 乙'})).groups[0]?.people[0]?.ambiguous,false);
   assert.equal((await lookup({q:'王'})).state,'EMPTY');
   const relations=new Set<string>();
   let next:string|null=null;
   do{
    const page:typeof first=await lookup({q:'宽',cursor:next});
    assert.ok(Buffer.byteLength(JSON.stringify(page))<=16384);
    for(const group of page.groups)for(const p of group.people){assert.ok(!relations.has(p.relationship_ref));relations.add(p.relationship_ref);}
    next=page.next_cursor;
   }while(next);
   assert.equal(relations.size,110);
   await replace(2);await assert.rejects(lookup({q:'张',cursor}),{status:409});
   const revised=(await lookup({q:'张'})).next_cursor;assert.ok(revised);
   await pool.query("UPDATE directory.current_snapshot SET snapshot_version=repeat('d',64) WHERE source_scope=$1",[scope]);
   await assert.rejects(lookup({q:'张',cursor:revised}),{status:409});
   await pool.query("UPDATE directory.current_snapshot SET snapshot_version=$2 WHERE source_scope=$1",[scope,version]);
   delayed=async()=>{await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='pid-1'",[scope]);};
   await assert.rejects(lookup({q:'张同名'}),{status:409});
   assert.equal((await lookup({q:'张同名'})).groups[0]?.people[0]?.ambiguous,false);
   delayed=async()=>{await pool.query("UPDATE directory.member_current SET employee_id='other-badge' WHERE source_scope=$1 AND provider_user_id='pid-2'",[scope]);};
   await assert.rejects(lookup({q:'张同名'}),{status:409});
   assert.equal((await lookup({q:'张同名'})).state,'EMPTY');
   delayed=async()=>{await replace(3,[]);};
   await assert.rejects(lookup({q:'张'}),{status:403});
   await replace(4);
   delayed=async()=>{await pool.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1",[actor]);};
   await assert.rejects(lookup({q:'张'}),{status:403});

   // A new publication can be large before the planner sees fresh statistics.
   // The bounded final check must still reject a relationship removed mid-read.
   await pool.query(`INSERT INTO directory.member_current(source_scope,snapshot_version,provider_user_id,employee_id,nickname,fetched_at)
     SELECT $1,$2,'bulk-'||i,'emp-'||i,'陈同名',platform.local_now() FROM generate_series(1,4273) i`,[scope,version]);
   await pool.query(`INSERT INTO directory.membership_current(source_scope,snapshot_version,provider_user_id,provider_department_id)
     SELECT $1,$2,'bulk-'||i,'a' FROM generate_series(1,4273) i`,[scope,version]);
   const beforeBulk=reads;
   const bulk=await lookup({q:'陈'},admin.id);
   assert.equal(reads-beforeBulk,2);
   assert.equal(distinct(bulk).size,10);
   assert.ok(bulk.groups.flatMap(g=>g.people).every(p=>p.ambiguous));
   assert.ok(bulk.next_cursor);
   delayed=async()=>{await pool.query("DELETE FROM directory.membership_current WHERE source_scope=$1 AND provider_user_id='bulk-1'",[scope]);};
   await assert.rejects(lookup({q:'陈'},admin.id),{status:409});
  },{workbenchManualReportsEnabled:true});
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('authorized staff can search a bounded reporter candidate in the configured application and object scope',async()=>{
  let authorizedPrincipalId:string|null=null;
  const directory:ManualReporterDirectoryOptions={
    application:{sourceCorpScope:'wbint-t18-synthetic-corp',sourceAppScope:'wbint-t18-synthetic-app'},
    directorySourceScope:'WBINT_T18_SYNTHETIC_DIRECTORY',
    port:{
      async searchAuthorizedCandidates(input){
        assert.deepEqual(input.application,{sourceCorpScope:'wbint-t18-synthetic-corp',sourceAppScope:'wbint-t18-synthetic-app'});
        assert.equal(input.directory_source_scope,'WBINT_T18_SYNTHETIC_DIRECTORY');
        assert.ok(authorizedPrincipalId);assert.equal(input.principal_id,authorizedPrincipalId);
        assert.equal(input.query,'合成');assert.equal(input.limit,2);assert.equal(input.cursor,null);
        input.signal.throwIfAborted();
        // This external authority's fixture contains only the allowed application/object page.
        // Same-name users in other scopes do not become equivalent bindings.
        return {schema_version:1,candidates:[{
          candidate_ref:'t18_synthetic_allowed_candidate_01',
          candidate_version:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          display_name:'合成成员甲',departments:['合成门诊'],profile_source:'THIRD_PARTY_STAFF_DIRECTORY',
          binding_verified:true,message_reachability:'REACHABLE',
        }],next_cursor:null,manual_fallback_available:true};
      },
      async verifyAuthorizedCandidate(){throw new Error('selection is outside this first GET slice');},
    },
  };
  await withWeb01Fixture(async({origin,cookies,principals}:Fixture)=>{
    assert.ok(principals[0]);authorizedPrincipalId=principals[0].id;
    assert.equal(typeof cookies[0],'string');assert.ok(cookies[0]);
    const bootstrap=await fetch(origin+'/api/lifecycle/bootstrap',{headers:{cookie:cookies[0]}});
    assert.equal(bootstrap.status,200);
    const response=await fetch(origin+'/api/workbench/reporter-candidates?q='+encodeURIComponent('合成')+'&limit=2',{headers:{cookie:cookies[0]}});
    assert.equal(response.status,200);
    const result:unknown=await response.json();
    assert.deepEqual(result,{schema_version:1,candidates:[{
      candidate_ref:'t18_synthetic_allowed_candidate_01',
      candidate_version:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      display_name:'合成成员甲',departments:['合成门诊'],profile_source:'THIRD_PARTY_STAFF_DIRECTORY',
      binding_verified:true,message_reachability:'REACHABLE',
    }],next_cursor:null,manual_fallback_available:true});
  },{workbenchManualReportsEnabled:true,workbenchReporterCandidatesEnabled:true,manualReporterDirectory:directory});
});
