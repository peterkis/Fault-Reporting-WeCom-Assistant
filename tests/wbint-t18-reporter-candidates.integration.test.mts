import {migrateReporterSync} from '../app/server/scripts/manual-reporter-sync-migrate.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import type {ManualReporterDirectoryOptions} from '../contracts/workbench_reporter_candidates_contracts.js';
import {mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createReporterSuggestions,parseSuggestionRequest} from '../app/server/src/manual-reporter-suggestions.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {migrateReporterSearch} from '../app/server/scripts/manual-reporter-search-migrate.mjs';
import {initializeReporterSearch} from '../app/server/src/manual-reporter-search.mjs';
import {createReporterDirectorySync,reporterScope} from '../app/server/src/manual-reporter-directory.mjs';
import {createPostgresClient} from '../app/server/src/platform/postgres-pool.mjs';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {Server} from 'node:http';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {createT18Directory,applyT18ForwardCheck} from './helpers/t18-verified-fixture.mjs';
import type {PoolConfig} from 'pg';
import {withT43Fixture,object,rows,text} from './helpers/t43-full-service-fixture.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import {complete,start} from './helpers/t43-service-actions.mjs';
import {checkManualReporterSelection} from './helpers/manual-reporter-selection.mjs';

interface Fixture {origin:string;cookies:string[];principals:{id:string}[]}

test('workbench directory follows staff eligibility without per-user grants and keeps choices private',async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory,[admin,handler,dispatcher]=f.staff,actor=f.principals[1];
    assert.ok(d&&admin&&handler&&dispatcher&&actor);
    const person=d.people[0];assert.ok(person);
    const {scope,file}=d.options;
    const site={schemaVersion:2,scope,revision:2,validUntilEpochMs:String(Date.now()+3600000),departmentIds:['ward']};
    const replace=async(value:unknown)=>{
      await writeFile(file+'.new',JSON.stringify(value));
      await rename(file+'.new',file);
    };
    const base='/api/workbench/reporter-directory/';
    const search=(client:typeof admin)=>client.post(base+'suggestions',{q:'zm'});
    const pick=async(client:typeof admin)=>{
      const page=await search(client);
      assert.equal(page.status,200);
      assert.ok(!page.raw.includes(person.phone));
      const groups=rows(page.body.groups);assert.equal(groups.length,1);
      const group=object(groups[0]),first=object(rows(group.people)[0]);
      assert.equal(group.department_name,d.state.ward);
      return {sex:first.sex,choice:{directory_version:page.body.directory_version,department_ref:group.department_ref,
        person_ref:first.person_ref,relationship_ref:first.relationship_ref}};
    };
    const fill=(client:typeof admin,choice:unknown)=>client.post(base+'contact',{choice,mode:'fill'});
    await d.grant([]);
    assert.equal((await search(handler)).status,403);
    await replace(site);
    const first=await pick(admin);
    assert.equal((await fill(admin,first.choice)).body.phone,person.phone);
    await d.refreshSex();
    const calls=d.state.detailCalls;
    for(const client of [admin,handler,dispatcher]){
      const {sex,choice}=await pick(client);
      assert.equal(sex,'FEMALE');
      assert.equal((await fill(client,choice)).body.phone,person.phone);
    }
    assert.equal(d.state.detailCalls,calls);
    assert.equal((await fill(handler,first.choice)).status,409);
    const own=await pick(handler);
    await f.pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[actor]);
    assert.equal((await search(handler)).status,403);
    assert.equal((await fill(handler,own.choice)).status,403);
    await f.pool.query("INSERT INTO pilot_ticket.pilot_team_member(principal_id,team_id) VALUES($1,'PILOT_IT')",[actor]);
    assert.equal((await pick(handler)).sex,'FEMALE');
    await replace({...site,validUntilEpochMs:String(Date.now()-1000)});
    assert.equal((await search(handler)).status,403);
    for(const bad of [{grants:[]},{departmentIds:[]},{scope:'wrong'},{schemaVersion:1,grants:[]}]){
      await replace({...site,...bad});
      assert.equal((await search(admin)).status,503);
    }
    await replace(site);
    await f.pool.query("UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1",[actor]);
    assert.equal((await search(handler)).status,401);
    assert.equal((await pick(admin)).sex,'FEMALE');
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:'automatic'});
});

test('MRD-07 authorized name and department pages are small, revocable and bound to one version',async t=>{
 const tmp=await mkdtemp(join(tmpdir(),'mrd-lookup-'));
 try{
  await withWeb01Fixture(async({pool,principals,databaseConnection,databaseUrl}:Fixture&{pool:PostgresPool;databaseConnection:PoolConfig;databaseUrl:string})=>{
   const scope='workbench-reporter:'+'a'.repeat(64),version='b'.repeat(64),file=join(tmp,'grants.json');
   const [admin,handler]=principals;assert.ok(admin&&handler);
   await migrateReporterSearch({databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply'});
   await t.test('MRD-10 a single authorized member is rechecked after each wait, including the delivery lookup',async()=>{
     await checkManualReporterSelection(tmp,databaseConnection,handler.id,admin.id);
   });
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
   await initializeReporterSearch(pool,scope);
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
   assert.equal(second.stale,undefined);
   await pool.query("UPDATE directory.current_snapshot SET fetched_at=fetched_at-interval '2 days' WHERE source_scope=$1",[scope]);
   const older=await lookup({q:'张',cursor});
   assert.equal(older.stale,true);assert.ok(older.last_success_at);
   assert.deepEqual(older.groups,second.groups);
   await pool.query('UPDATE directory.current_snapshot SET fetched_at=platform.local_now() WHERE source_scope=$1',[scope]);
   assert.equal((await lookup({q:'张'})).stale,undefined);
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
   // Match the real publication boundary after replacing the synthetic roster.
   await pool.query('UPDATE directory.current_snapshot SET member_count=member_count+4273,membership_count=membership_count+4273 WHERE source_scope=$1',[scope]);
   await initializeReporterSearch(pool,scope);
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

test('MRD-08 authorized roster oracle, pinyin projection, mixed prefix ranking and stable pages',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mrd-phonetic-'));
  const previousKey=process.env.THIRD_STAFF_INFO_SYNC_KEY;
  try{
    process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
    await withWeb01Fixture(async({pool,principals,databaseUrl,databaseName}:Fixture&{
      pool:PostgresPool;databaseUrl:string;databaseName:string;
    })=>{
      const migration={databaseUrl,expectedDatabase:databaseName};
      await migrateReporterSync({...migration,mode:'apply'});
      assert.equal((await migrateReporterSearch(migration)).status,'PENDING');
      await assert.rejects(migrateReporterSearch({...migration,mode:'apply',expectedDatabase:'another'}),/WRONG_DATABASE/);
      const attempts=await Promise.all([1,2].map(()=>migrateReporterSearch({...migration,mode:'apply'})));
      assert.deepEqual(attempts.map(x=>x.status).sort(),['APPLIED','NOOP_ALREADY_APPLIED']);
      assert.equal((await migrateReporterSearch(migration)).status,'NOOP_ALREADY_APPLIED');
      const settings={rootRef:'synthetic',departmentIds:['a'],corpId:'test',agentId:'112',validationProfile:'ISOLATED_TEST' as const};
      const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile);
      const actor=principals[1]?.id;assert.ok(actor);
      const file=join(temp,'grants.json'),secret='private-synthetic-key-for-tests';

      // Hand-labeled readings and grants. The oracle enumerates all spellings
      // of this small corpus without using the production dictionary or index.
      const fixture=(nickname:string,pronunciations:string,areas='a')=>({nickname,pronunciations,areas});
      const corpus=[
        fixture('An','a n'),fixture('An梅','a n mei'),fixture('安','an','ab'),fixture('安宁','an ning'),
        fixture('昂','ang'),fixture('冉an','ran a n'),fixture('张明','zhang ming','abc'),
        fixture('张明河','zhang ming he'),fixture('张梅','zhang mei'),fixture('章铭','zhang ming','b'),
        fixture('单明','dan ming|shan ming','abc'),fixture('解安','jie an|xie an'),
        fixture('仇明','chou ming|qiu ming'),fixture('曾华','ceng hua|zeng hua'),fixture('缪敏','miu min|miao min'),
        fixture('查云','cha yun|zha yun'),fixture('乐美','le mei|yue mei'),fixture('朴明','pu ming|piao ming'),
        fixture('区敏','qu min|ou min'),fixture('尉迟明','wei chi ming|yu chi ming'),
        fixture('吕梅','lv mei'),fixture('𠮷尔','𠮷 er'),
        ...Array.from({length:12},()=>fixture('张明','zhang ming')),
        fixture('单明','dan ming|shan ming','c'),fixture('单明','dan ming|shan ming'),
        fixture('单明','dan ming|shan ming'),fixture('张明','zhang ming'),
      ].map((entry,i)=>({...entry,id:'p'+i,employee:'e'+i}));
      const disabled=corpus.at(-3),reused=corpus.at(-2),denied=corpus.at(-1);
      assert.ok(disabled&&reused&&denied);
      const department=(id:string,name:string)=>({id,name,users:corpus.filter(p=>p.areas.includes(id)).map(p=>({
        user_id:p.id,tuishiben_id:p.employee,nickname:p.nickname,disabled:p===disabled,
      })),children:[]});
      const a=department('a','心内一科/病区'),b=department('b','儿科'),c=department('c','隐藏科室');
      const tree=[{...a,children:[b,c]}];
      let treeReads=0;
      const fetchImpl:typeof fetch=async request=>{
        const path=new URL(request instanceof Request?request.url:String(request)).pathname;
        if(path.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'test'}});
        assert.equal(path,'/8024/token/getOrganizationTree');
        treeReads++;return Response.json({result:'TRUE',data:tree});
      };
      const people=corpus.filter(p=>p!==denied).map(p=>({person:p.id,employee:p===reused?'old-employee':p.employee}));
      await writeFile(file,JSON.stringify({schemaVersion:1,scope,revision:1,validUntilEpochMs:String(Date.now()+3600000),
        grants:[{principalId:actor,departmentIds:['a','b'],people}]}));
      const legacy=createReporterDirectorySync(pool,settings,fetchImpl);
      const worker=createReporterDirectorySync(pool,{...settings,searchScope:scope},fetchImpl);
      const search=createReporterSuggestions({scope,file,secret});
      const guard=()=>({sql:'TRUE',values:[]});
      const lookup=async(raw:unknown)=>search(pool,actor,parseSuggestionRequest(raw),guard);
      try{
        const old=await legacy.runOnce();assert.ok(old);
        await assert.rejects(lookup({q:'张 明 心内'}),{status:503});
        await assert.rejects(lookup({q:'zm'}),{status:503});
        await initializeReporterSearch(pool,scope);
        const first=await lookup({q:'zm'});assert.ok(first.next_cursor);
        // A single Han must not rescan the prefix range for every member. Check
        // actual visits, allowing PG to choose the physical access method.
        function visits(node:unknown,relation:string):number{
          if(!node||typeof node!=='object')return 0;
          if('Relation Name' in node&&node['Relation Name']===relation){
            assert.ok('Actual Loops' in node&&typeof node['Actual Loops']==='number');
            return node['Actual Loops'];
          }
          return Object.values(node).reduce<number>((sum,value:unknown)=>sum+visits(value,relation),0);
        }
        let statements=0;
        const measured=new Proxy(pool,{get(target,key,receiver){
          if(key!=='query')return Reflect.get(target,key,receiver);
          return async(sql:string,params:unknown[])=>{
            if(++statements===1){
              const plan=await target.query('EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) '+sql,params);
              if(params[4]==='张'){
                assert.doesNotMatch(sql,/reporter_search\.reading/u);
                assert.equal(visits(plan.rows,'prefix'),1);
              }else{
                assert.equal(visits(plan.rows,'reading'),1);
                assert.doesNotMatch(sql,/WITH RECURSIVE steps/u);
              }
            }
            return target.query(sql,params);
          };
        }});
        for(const q of ['张','张明','张明河']){
          statements=0;
          const actual=await search(measured,actor,parseSuggestionRequest({q}),guard);
          assert.equal(actual.state,'READY');
          assert.equal(statements,2);
          assert.deepEqual(actual.groups,(await lookup({q})).groups);
        }
        const published=async()=>(await pool.query(`SELECT xmin::text AS stamp,snapshot_version
          FROM reporter_search.publication WHERE source_scope=$1`,[scope])).rows[0];
        const original=await published();assert.equal(original?.snapshot_version,old);
        await initializeReporterSearch(pool,scope);
        assert.equal(treeReads,1);
        assert.equal(await worker.runOnce(),old);
        assert.deepEqual(await published(),original);
        for(const q of ['Z','Ｚ－'," z’ ",'--','*','1','%','张\n','张'.repeat(65)]){
          await assert.rejects(lookup({q}),{status:400});
        }
        const reference=(purpose:string,...parts:string[])=>createHmac('sha256',secret)
          .update(JSON.stringify(['manual-suggestions/1',scope,actor,purpose,first.directory_version,...parts])).digest('base64url');
        const allowed=corpus.filter(p=>p!==denied&&p!==reused&&p!==disabled);
        const byText=(left:string,right:string)=>Buffer.compare(Buffer.from(left),Buffer.from(right));
        const rank=(person:typeof corpus[number],term:string)=>{
          const name=person.nickname.toLowerCase();
          if(name===term)return 0;
          if(name.startsWith(term))return 1;
          let score=name.includes(term)?5:Infinity;
          for(const reading of person.pronunciations.split('|')){
            const parts=reading.split(' '),full=parts.join(''),initials=parts.map(p=>[...p][0]).join('');
            if(full===term)score=Math.min(score,2);
            if(initials===term)score=Math.min(score,3);
            let forms=[''];
            for(const [index,sound] of parts.entries()){
              const choices=new Set([[...name][index],sound,[...sound][0]]);
              forms=forms.flatMap(form=>[...choices].map(choice=>form+choice));
            }
            if(forms.some(form=>form.startsWith(term)))score=Math.min(score,4);
          }
          return score;
        };
        const compare=async(q:string,term:string,facet='',limit=4)=>{
          const ranked=allowed.filter(p=>[a,b].some(d=>p.areas.includes(d.id)&&d.name.includes(facet)))
            .map(p=>({...p,score:rank(p,term)})).filter(p=>Number.isFinite(p.score))
            .sort((x,y)=>x.score-y.score||byText(x.nickname.toLowerCase(),y.nickname.toLowerCase())||byText(x.id,y.id));
          const seen=new Set<string>();
          let cursor:string|null=null;
          for(let start=0;start<Math.max(1,ranked.length);start+=limit){
            const page:typeof first=await lookup({q,limit,cursor});
            const groups=new Map<string,Array<{person_ref:string;relationship_ref:string;display_name:string;ambiguous:boolean}>>();
            for(const p of ranked.slice(start,start+limit)){
              for(const d of [b,a]){
                if(!p.areas.includes(d.id)||!d.name.includes(facet))continue;
                const group=groups.get(d.name)??[];
                group.push({person_ref:reference('person',p.id,p.employee),relationship_ref:reference('relationship',p.id,p.employee,d.id),
                  display_name:p.nickname,ambiguous:ranked.some(other=>other.id!==p.id&&other.nickname===p.nickname&&other.areas.includes(d.id))});
                groups.set(d.name,group);
              }
            }
            assert.deepEqual(page.groups.map(g=>[g.department_name,g.people]),[...groups],q);
            assert.equal(page.state,groups.size?'READY':'EMPTY',q);
            assert.doesNotMatch(JSON.stringify(page),/隐藏科室|old-employee|synthetic|full_name|spelling|initials|syllables/u);
            for(const group of page.groups)for(const row of group.people){
              assert.ok(!seen.has(row.relationship_ref));seen.add(row.relationship_ref);
            }
            cursor=page.next_cursor;
            assert.equal(Boolean(cursor),start+limit<ranked.length,q);
          }
        };
        await compare('Ａｎ','an','',10); // literal, prefix, full, initials, mixed prefix, infix
        for(const q of ['安','明','𠮷','张','张明','zm','zhangming','张m河','z明h','zmi','zhangm','shanming','sm','danming','xiean',
          'qiuming','zenghua','miaomin','zhayun','yuemei','piaoming','oumin','yuchiming','𠮷er','zzzz'])await compare(q,q);
        for(const q of [' Ｚ M ','z-m','z·m','z’m'])await compare(q,'zm');
        for(const q of ["ZHANG'Ming",'zhang  ming','ＺＨＡＮＧ－ＭＩＮＧ'])await compare(q,'zhangming');
        await compare('LÜ MEI','lvmei');
        await compare('心内一科/病区 张明','张明','心内一科/病区');
        await compare('zhang ming 心内一科／病区','zhangming','心内一科/病区');
        assert.deepEqual((await lookup({q:'张明',department:'心内一科／病区'})).groups,(await lookup({q:'张明 心内一科/病区'})).groups);
        await assert.rejects(lookup({q:'张明',department:'心内/%'}),{status:400});
        for(const q of ['张明 心内','心内 张明'])await compare(q,'张明','心内');
        for(const q of ['zhang ming 心内','心内 zhang ming'])await compare(q,'zhangming','心内');
        assert.deepEqual((await lookup({q:'张明 心内'})).groups,(await lookup({q:'心内 张明'})).groups);
        assert.equal((await lookup({q:'shanming',department:'隐藏'})).state,'EMPTY');
        assert.equal(treeReads,2);

        // A failed index write cannot publish a new roster with old keys.
        const changed=a.users.find(u=>u.nickname==='仇明');assert.ok(changed);
        changed.nickname='王华';
        await pool.query("ALTER TABLE reporter_search.reading ADD CONSTRAINT fail_test CHECK(normalized<>'王华') NOT VALID");
        await assert.rejects(migrateReporterSearch(migration),/SCHEMA_DRIFT/);
        await assert.rejects(worker.runOnce(),/REPORTER_DIRECTORY_SYNC_FAILED/);
        assert.deepEqual(await published(),original);
        await compare('qiuming','qiuming');
        await pool.query('ALTER TABLE reporter_search.reading DROP CONSTRAINT fail_test');
        assert.notEqual(await worker.runOnce(),old);
        assert.equal((await lookup({q:'wanghua'})).state,'READY');
        assert.equal((await lookup({q:'qiuming'})).state,'EMPTY');
        await assert.rejects(lookup({q:'zm',cursor:first.next_cursor}),{status:409});
        changed.nickname='王林';
        await legacy.runOnce();
        assert.equal(await published(),undefined);
        await assert.rejects(lookup({q:'王林'}),{status:503});
        await initializeReporterSearch(pool,scope);
        assert.equal((await lookup({q:'王林'})).state,'READY');
      }finally{await worker.close();await legacy.close();}
    },{workbenchManualReportsEnabled:true});
  }finally{
    if(previousKey===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;
    else process.env.THIRD_STAFF_INFO_SYNC_KEY=previousKey;
    await rm(temp,{recursive:true,force:true});
  }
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

test('MRD-09 eight employee searches leave capacity for verified admission on the same four connections',async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'mrd09-')),file=join(tmp,'grants.json');
  const scope='workbench-reporter:'+'a'.repeat(64),version='d'.repeat(64),source=createT18Directory();
  let pending:Promise<void>|undefined,observed:AbortSignal|undefined,verifyCalls=0,verifierAt=0;
  let afterVerify:(()=>Promise<void>)|undefined;
  const directory:ManualReporterDirectoryOptions={...source.directory,port:{...source.directory.port,
    async verifyAuthorizedCandidate(input){
      verifierAt=performance.now();verifyCalls++;
      if(pending){observed=input.signal;await pending;}
      const proof=await source.directory.port.verifyAuthorizedCandidate(input);
      await afterVerify?.();
      return proof;
    }}};
  try {
    await withWeb01Fixture(async({pool,origin,backendOrigin,databaseConnection,principals,cookies,runtime,databaseUrl}:Fixture&{databaseUrl:string;
      pool:PostgresPool;backendOrigin:string;databaseConnection:Parameters<typeof createPostgresClient>[0];runtime:{server:Server;stop():Promise<unknown>};
    })=>{
      const admin=principals[0],adminCookie=cookies[0];assert.ok(admin&&adminCookie);
      source.setPrincipal(admin.id);await applyT18ForwardCheck(pool);
      const auth=await fetch(backendOrigin+'/api/lifecycle/bootstrap',{headers:{cookie:adminCookie}});
      assert.equal(auth.status,200);
      const {csrf_token:adminToken}=await auth.json() as {csrf_token:string};
      const access=createPilotAccessService({pool}),staff:{id:string;department:string;cookie:string;csrf:string}[]=[];
      const hash=(token:string)=>createHash('sha256').update(token).digest('hex');
      // All nine identities use the regular Cookie, CSRF, staff and current session checks.
      for(let index=0;index<8;index++){
        const {id}=await access.upsertPrincipal({wecomUserId:'mrd09-'+index,displayName:'合成员工'+index,roles:['HANDLER'],resolverTeamIds:['PILOT_IT']});
        const session=randomBytes(32).toString('base64url'),csrf=randomBytes(32).toString('base64url');
        const issued=Date.now();
        await pool.query(`INSERT INTO pilot_ticket.workbench_auth_session(session_token_hash,csrf_token_hash,principal_id,
          identity_hash,created_at,created_epoch_ms,last_seen_at,last_seen_epoch_ms,expires_epoch_ms,expires_at)
          VALUES($1,$2,$3::uuid,$4,platform.local_from_epoch_ms($5),$5,platform.local_from_epoch_ms($5),$5,$6,platform.local_from_epoch_ms($6))`,
          [hash(session),hash(csrf),id,hash('synthetic-'+id),issued,issued+3_600_000]);
        staff.push({id,department:'dept-'+index,cookie:'__Host-wecom_workbench_session='+session+'; __Host-wecom_workbench_csrf='+csrf,csrf});
      }
      const grants=staff.map(actor=>({principalId:actor.id,departmentIds:[actor.department]}));
      await writeFile(file,JSON.stringify({schemaVersion:1,scope,revision:1,validUntilEpochMs:String(Date.now()+3_600_000),grants}));
      await pool.query(`INSERT INTO directory.current_snapshot(source_scope,snapshot_version,root_ref_hash,department_count,member_count,membership_count,fetched_at)
        VALUES($1,$2,repeat('c',64),8,4000,4000,platform.local_now())`,[scope,version]);
      await pool.query(`INSERT INTO directory.department_current(source_scope,snapshot_version,provider_department_id,name,depth)
        SELECT $1,$2,'dept-'||i,'合成科室'||i,0 FROM generate_series(0,7) i`,[scope,version]);
      await pool.query(`INSERT INTO directory.member_current(source_scope,snapshot_version,provider_user_id,employee_id,nickname,fetched_at)
        SELECT $1,$2,'person-'||i,'staff-'||i,CASE WHEN i<8 THEN '陈同名' ELSE '陈合成'||i END,platform.local_now()
        FROM generate_series(0,3999) i`,[scope,version]);
      await pool.query(`INSERT INTO directory.membership_current(source_scope,snapshot_version,provider_user_id,provider_department_id)
        SELECT $1,$2,'person-'||i,'dept-'||(i%8) FROM generate_series(0,3999) i`,[scope,version]);

      await migrateReporterSearch({databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply'});
      await initializeReporterSearch(pool,scope);
      const post=async(path:string,body:object,headers:Record<string,string>,signal?:AbortSignal)=>{
        const start=performance.now(),sentAt=Date.now();
        const response=await fetch(backendOrigin+'/api/workbench/'+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},
          body:JSON.stringify(body),signal:signal??AbortSignal.timeout(10_000)});
        assert.equal(response.headers.get('cache-control'),'no-store');
        return {status:response.status,body:await response.json() as Record<string,unknown>,retry:response.headers.get('retry-after'),
          sentAt,ms:Math.ceil(performance.now()-start),toVerifierMs:path==='reports'&&verifierAt>=start?Math.ceil(verifierAt-start):null};
      };
      const lookup=(who:typeof staff[number],q:string,signal?:AbortSignal)=>post('reporter-directory/suggestions',{q},
        {cookie:who.cookie,'x-csrf-token':who.csrf},signal);
      const commandId=randomUUID();
      const admit=(id=commandId)=>post('reports',{schema_version:1,client_command_id:id,source:'PHONE',description:'合成核实代录，打印机无法打印',
        location:{text:null,unknown:true},reporter:{verification:'VERIFIED_SELECTION',candidate_ref:source.candidate.candidate_ref,candidate_version:source.candidate.candidate_version}},
        {cookie:adminCookie,'x-csrf-token':adminToken,'idempotency-key':id});

      // An independent test controller pauses the real SELECTs, without borrowing
      // an application connection or replacing either of the service methods.
      const controller=createPostgresClient(databaseConnection);
      await controller.connect();
      try {
        const started=performance.now();
        await controller.query('BEGIN');
        await controller.query('LOCK TABLE directory.membership_current IN ACCESS EXCLUSIVE MODE');
        const searches=Promise.all(staff.map(actor=>lookup(actor,'陈同名')));
        const blocked=async()=>Number((await controller.query(`SELECT count(*) AS n FROM pg_locks
          WHERE relation='directory.membership_current'::regclass AND NOT granted`)).rows[0]?.n);
        async function waitForReaders(){
          const end=performance.now()+5_000;
          while(await blocked()<3&&performance.now()<end)await delay(10);
          assert.equal(await blocked(),3,'a fourth blocked query starves all commands');
        }
        let unlocked=false,verifiedWhileBlocked=0,connections=0,waiting=0,heldMs=0;
        try {
          await waitForReaders();
          // Release at the externally verified proof, not after disk-dependent
          // ticket commit. Retain real queue and SQL timeouts throughout.
          afterVerify=async()=>{
            verifiedWhileBlocked=await blocked();connections=pool.totalCount;waiting=pool.waitingCount;
            await controller.query('ROLLBACK');unlocked=true;heldMs=Math.ceil(performance.now()-started);
          };
          const admitted=await admit();
          assert.equal(admitted.status,202);assert.equal(admitted.body.reporter_verification,'VERIFIED');
          assert.equal(admitted.body.external_notification,false);assert.equal(source.calls.verify,1);
          assert.equal(verifiedWhileBlocked,3);assert.equal(connections,4);assert.equal(waiting,0);
          t.diagnostic('MRD09 admission '+JSON.stringify({completed:1,ms:admitted.ms,toVerifierMs:admitted.toVerifierMs,verifiedWhileBlocked,heldMs,connections,waiting,retries:0,rejections:0,cancellations:0}));
        } finally {
          afterVerify=undefined;
          if(!unlocked)await controller.query('ROLLBACK');
          await searches;
        }
        const pages=await searches;
        for(const [index,page] of pages.entries()){
          assert.equal(page.status,200);assert.equal(page.body.state,'READY');
          const groups=page.body.groups as {department_name:string;people:{display_name:string}[]}[];
          assert.equal(groups.length,1);assert.equal(groups[0]?.department_name,'合成科室'+index);
          assert.equal(groups[0]?.people.length,1);assert.equal(groups[0]?.people[0]?.display_name,'陈同名');
        }
        assert.equal(source.calls.search,0);
        // Authentication records its start clock, so this includes loopback
        // transport and pre-auth queue time, not just the database statements.
        const toAuthMs=async(requests:typeof pages)=>{
          const rows=await pool.query<{seen:string}>(`SELECT s.last_seen_epoch_ms AS seen FROM
            unnest($1::uuid[]) WITH ORDINALITY AS u(id,n)
            JOIN pilot_ticket.workbench_auth_session s ON s.principal_id=u.id ORDER BY u.n`,[staff.map(p=>p.id)]);
          assert.equal(rows.rowCount,8);
          return requests.map((page,i)=>Number(rows.rows[i]?.seen)-page.sentAt);
        };
        t.diagnostic('MRD09 suggestions '+JSON.stringify({completed:pages.length,ms:pages.map(p=>p.ms),toAuthMs:await toAuthMs(pages),retries:0,rejections:0,cancellations:0}));
        const first=staff[0],other=staff[1];assert.ok(first&&other);
        // Repeat without the table lock to report ordinary HTTP time separately.
        const normalId=randomUUID();
        const [normal,parallel]=await Promise.all([Promise.all(staff.map(actor=>lookup(actor,'陈同名'))),admit(normalId)]);
        for(const [i,page] of normal.entries())assert.deepEqual(page.body,pages[i]?.body);
        assert.equal(parallel.status,202);assert.equal(parallel.body.reporter_verification,'VERIFIED');assert.equal(verifyCalls,2);
        t.diagnostic('MRD09 unblocked '+JSON.stringify({completed:normal.length,ms:normal.map(p=>p.ms),toAuthMs:await toAuthMs(normal),
          admissionMs:parallel.ms,toVerifierMs:parallel.toVerifierMs}));

        // Abort a request after it reached the server, while all three reads
        // are still blocked. No queued request should have touched its session.
        await controller.query('BEGIN');
        await controller.query('LOCK TABLE directory.membership_current IN ACCESS EXCLUSIVE MODE');
        const readers=Promise.all(staff.slice(2,5).map(actor=>lookup(actor,'陈同名')));
        let released=false;
        try {
          await waitForReaders();
          const lastSeen=async()=>(await controller.query('SELECT last_seen_epoch_ms FROM pilot_ticket.workbench_auth_session WHERE principal_id=$1',[other.id])).rows[0]?.last_seen_epoch_ms;
          const before=await lastSeen(),abort=new AbortController();
          const closed=new Promise<void>(resolve=>runtime.server.once('request',(_request,res)=>{
            res.once('close',resolve);
            setImmediate(()=>abort.abort());
          }));
          await assert.rejects(lookup(other,'陈同名',abort.signal),{name:'AbortError'});
          await closed;
          assert.equal(await lastSeen(),before);
          assert.equal(await blocked(),3);
          const revoked=staff[5];assert.ok(revoked);
          const queued=new Promise<void>(resolve=>runtime.server.once('request',()=>resolve()));
          const denied=lookup(revoked,'陈同名');
          await queued;
          await controller.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[revoked.id]);
          await controller.query('COMMIT');released=true;
          const forbidden=await denied;
          assert.equal(forbidden.status,403);
          assert.deepEqual(forbidden.body,{error:{code:'P2_016_FORBIDDEN',retryable:false}});
        }finally{
          if(!released)await controller.query('ROLLBACK');
          assert.ok((await readers).every(page=>page.status===200));
        }
        const recovered=await lookup(other,'陈同名');assert.deepEqual(recovered.body,pages[1]?.body);
        t.diagnostic('MRD09 disconnected suggestions '+JSON.stringify({cancellations:1,retries:1,recoveredMs:recovered.ms}));

        assert.equal((await lookup(first,'无匹配')).body.state,'EMPTY');
        for(let i=0;i<8;i++)assert.equal((await lookup(first,'陈')).status,200);
        const busy=await lookup(first,'陈');
        assert.equal(busy.status,429);assert.deepEqual(busy.body,{error:{code:'P2_016_SEARCH_RATE_LIMITED',retryable:true}});
        assert.ok(Number(busy.retry)>0);
        assert.equal((await lookup(other,'陈')).status,200);
        await pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[first.id]);
        assert.equal((await lookup(first,'陈')).status,403,'lost manual authority is not another throttling result');
        t.diagnostic('MRD09 overload '+JSON.stringify({rateLimited:1,retryAfterSeconds:Number(busy.retry),forbidden:2,empty:1}));
        const recorded=async(id:string)=>(await pool.query(`SELECT r.state,i.id FROM pilot_ticket.ticket_command_receipt r
          LEFT JOIN intake.service_intake i ON i.manual_command_receipt_id=r.id WHERE r.client_command_id=$1`,[id])).rows;
        for(const id of [commandId,normalId]){
          const original=await recorded(id);
          assert.equal(original.length,1);assert.equal(original[0]?.state,'COMMITTED');assert.ok(original[0]?.id);
        }
        // Simulate an external verifier that ignores AbortSignal even after
        // the HTTP deadline. Retrying the exact UUID cannot open a second call.
        const retryId=randomUUID();
        const legacySearch=()=>fetch(backendOrigin+'/api/workbench/reporter-candidates?q='+encodeURIComponent('合成'),{headers:{cookie:adminCookie}});
        let finish=()=>{};
        pending=new Promise<void>(resolve=>{finish=resolve;});
        try{
          const timeout=await admit(retryId);
          assert.equal(timeout.status,503);assert.equal(observed?.aborted,true);assert.equal(verifyCalls,3);
          const retry=await admit(retryId);
          assert.equal(retry.status,503);assert.equal(verifyCalls,3);assert.deepEqual(await recorded(retryId),[]);
          const legacy=await legacySearch();
          assert.equal(legacy.status,503);await legacy.arrayBuffer();assert.equal(source.calls.search,0);
          assert.equal((await lookup(other,'陈同名')).status,200,'local lookup never needs the external verification slot');
          t.diagnostic('MRD09 unresolved verifier '+JSON.stringify({timeouts:1,ms:timeout.ms,rejectedRetries:1,refusalMs:retry.ms,cancelSignals:1}));
        }finally{finish();await pending;pending=undefined;await new Promise<void>(resolve=>setImmediate(resolve));}
        const retried=await admit(retryId);
        assert.equal(retried.status,202);assert.equal(verifyCalls,4);
        const rows=await recorded(retryId);
        assert.equal(rows.length,1);assert.equal(rows[0]?.state,'COMMITTED');assert.ok(rows[0]?.id);
        const legacy=await legacySearch();
        assert.equal(legacy.status,200);await legacy.arrayBuffer();assert.equal(source.calls.search,1);
        t.diagnostic('MRD09 settled verifier '+JSON.stringify({successfulRetries:1,recoveredMs:retried.ms}));
        // Stop the real one-second projection loop before asserting that
        // every checkout is idle. The fixture, not the runtime, owns the pool.
        await runtime.stop();
        assert.equal(pool.waitingCount,0);assert.equal(pool.idleCount,pool.totalCount);
        t.diagnostic('MRD09 drained '+JSON.stringify({waiting:pool.waitingCount,idle:pool.idleCount,connections:pool.totalCount}));
      } finally {await controller.end();}
    },{workbenchManualReportsEnabled:true,workbenchReporterCandidatesEnabled:true,manualReporterDirectory:directory,
      realWorkbenchAuthentication:true,reporterSuggestions:{scope,file,secret:'synthetic-search-key-only'}});
  } finally {await rm(tmp,{recursive:true,force:true});}
});

test('MRD-30 checks the original reporter, current ticket READ, Beijing creation window and post-wait withdrawal',async()=>{
  await withT43Fixture(async f=>{
    const [admin,handler]=f.staff;
    const directory=f.directory;
    assert.ok(admin&&handler&&directory);
    const path='/api/workbench/reporter-directory/recent-tickets';
    const chosen=await chooseReporter(admin);
    const request=({directory_version,department_ref,person_ref,relationship_ref,selection_ref}:typeof chosen.member)=>
      ({directory_version,department_ref,person_ref,relationship_ref,selection_ref});
    const choice=request(chosen.member);
    const handlerChoice=request((await chooseReporter(handler)).member);
    const read=async(client=admin,body=choice)=>{
      const response=await client.post(path,body);
      assert.equal(response.status,200,response.raw);
      assert.match(text(response.headers['cache-control']),/no-store/u);
      assert.deepEqual(Object.keys(response.body).sort(),['items','schema_version','selection_ref']);
      assert.equal(response.body.selection_ref,body.selection_ref);
      assert.equal(response.body.schema_version,1);
      assert.doesNotMatch(response.raw,/owner_hash|synthetic-A|t43-open|138000|person_ref|内部过程/u);
      const list=rows(response.body.items);
      for(const item of list)assert.deepEqual(Object.keys(item).sort(),['created_at','id','number','status','title']);
      return list;
    };
    const visible=(items:Record<string,unknown>[])=>items.map(item=>text(item.id)).sort();
    assert.deepEqual(await read(),[]);
    assert.equal((await admin.post(path,{...choice,phone:'13800000011'})).status,400);
    assert.equal((await admin.post(path,{...choice,selection_ref:'A'.repeat(43)})).status,409);
    const bot=await f.inbound('group','合成群聊打印机打印不了。');
    const other=await f.inbound('single','合成其他成员的打印机打印不了。','synthetic-B');
    const web=await f.webReport('合成网页打印机打印不了。');
    const report={source:'PHONE',description:'合成门诊电话打印机打印不了。',location:{text:'值班室',unknown:false}};
    const manual=await admin.post('/api/workbench/reports',{...report,schema_version:2,client_command_id:randomUUID(),
      reporter:{...chosen.reporter,contact:'8002',contact_edited:true}});
    assert.equal(manual.status,202,manual.raw);
    const original=await f.intake(text(manual.body.intake_id));
    const hand=await admin.post('/api/workbench/reports',{...report,schema_version:1,client_command_id:randomUUID(),
      reporter:{verification:'UNVERIFIED',name:chosen.member.display_name,contact:chosen.member.phone,department:chosen.member.department_name}});
    assert.equal(hand.status,202,hand.raw);
    assert.ok(object(hand.body.ticket).id&&bot.ticketId&&other.ticketId&&web.ticketId&&original.ticketId);
    const all=[bot.ticketId,web.ticketId,original.ticketId].sort();
    const details=directory.state.detailCalls,members=directory.state.memberCalls;
    const early=await read();
    assert.deepEqual(visible(early),all);
    assert.equal(directory.state.detailCalls,details);
    assert.equal(directory.state.memberCalls,members);
    assert.deepEqual(visible(await read(handler,handlerChoice)),all);
    const foreign=await handler.post(path,choice);
    assert.ok([403,409].includes(foreign.status));assert.doesNotMatch(foreign.raw,/items|IT-|ticket_no/u);
    assert.deepEqual(visible(await read(admin,request((await chooseReporter(admin,'lh')).member))),[other.ticketId]);

    // Preserve the same underlying canonical key but change its enterprise.
    // Equality of one identity column must not override the original app scope.
    const originalCorp=directory.options.selection?.entry.corpId;
    assert.ok(originalCorp);
    await f.pool.query("UPDATE intake.web_request_binding SET source_corp_scope='other-corp' WHERE intake_id=$1",[web.intakeId]);
    assert.deepEqual(visible(await read()),[bot.ticketId,original.ticketId].sort());
    await f.pool.query("UPDATE intake.web_request_binding SET source_corp_scope=$2 WHERE intake_id=$1",[web.intakeId,originalCorp]);
    await f.pool.query("UPDATE intake.service_intake SET source_bot_id='other-bot' WHERE id=$1",[bot.intakeId]);
    assert.deepEqual(visible(await read()),[web.ticketId,original.ticketId].sort());
    await f.pool.query("UPDATE intake.service_intake SET source_bot_id=$2 WHERE id=$1",[bot.intakeId,directory.options.selection?.entry.botId]);

    const timestamp=await f.pool.query<{created_at:string}>(`UPDATE pilot_ticket.ticket
      SET created_at=platform.local_now()-interval '23 hours 59 minutes'
      WHERE id=$1 RETURNING to_char(created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at`,[bot.ticketId]);
    assert.equal((await read()).find(item=>item.id===bot.ticketId)?.created_at,timestamp.rows[0]?.created_at);
    await f.pool.query("UPDATE pilot_ticket.ticket SET created_at=platform.local_now()-interval '24 hours 1 second' WHERE id=$1",[bot.ticketId]);
    assert.deepEqual(visible(await read()),[web.ticketId,original.ticketId].sort());
    await f.pool.query("UPDATE pilot_ticket.ticket SET created_at=platform.local_now()+interval '1 hour',updated_at=platform.local_now()+interval '1 hour' WHERE id=$1",[bot.ticketId]);
    assert.deepEqual(visible(await read()),[web.ticketId,original.ticketId].sort());
    await f.pool.query("UPDATE pilot_ticket.ticket SET created_at=platform.local_now(),updated_at=platform.local_now() WHERE id=$1",[bot.ticketId]);
    const completed=await complete(admin,await start(f,original),'内部过程不得外传');
    assert.deepEqual(visible(await read()),[bot.ticketId,web.ticketId].sort());
    await f.pool.query("UPDATE pilot_ticket.ticket SET status='REOPENED',version=version+1,terminal_at=NULL,terminal_epoch_ms=NULL WHERE id=$1",[completed.id]);
    const reopened=await read();
    assert.equal(reopened.find(item=>item.id===completed.id)?.status,'REOPENED');
    assert.deepEqual(visible(reopened),all);
    await f.pool.query("INSERT INTO pilot_ticket.resolver_team(team_id,display_name) VALUES ('MRD_OTHER','合成其他处理组')");
    await f.pool.query("UPDATE pilot_ticket.ticket SET resolver_team_id='MRD_OTHER' WHERE id=$1",[web.ticketId]);
    assert.equal((await handler.get('/api/workbench/items/ticket/'+web.ticketId)).status,404);
    assert.deepEqual(visible(await read(handler,handlerChoice)),[bot.ticketId,original.ticketId].sort());

    const gate=await f.pool.connect();
    let locked=false,pending:ReturnType<typeof handler.post>|undefined;
    try{
      await gate.query('BEGIN');locked=true;
      await gate.query('LOCK TABLE pilot_ticket.ticket IN ACCESS EXCLUSIVE MODE');
      pending=handler.post(path,handlerChoice);void pending.catch(()=>undefined);
      const until=performance.now()+1800;
      while(!(await gate.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) AND query LIKE '%SELECT visible.%'`)).rowCount){
        assert.ok(performance.now()<until,'wait for the recent ticket HTTP query');await delay(10);
        await gate.query('SELECT pg_stat_clear_snapshot()');
      }
      await gate.query("UPDATE pilot_ticket.ticket SET resolver_team_id='MRD_OTHER' WHERE id=$1",[bot.ticketId]);
      await gate.query('COMMIT');locked=false;
      const result=await pending;
      assert.equal(result.status,200,result.raw);
      assert.deepEqual(visible(rows(result.body.items)),[original.ticketId]);
      assert.ok(!result.raw.includes(bot.ticketId)&&!result.raw.includes(web.ticketId));
    }finally{
      if(locked)await gate.query('ROLLBACK');await pending?.catch(()=>undefined);gate.release();
    }
    assert.deepEqual(visible(await read()),all,'current admin still sees all three original sources');
    await directory.grant([]);
    const denied=await admin.post(path,choice);
    assert.equal(denied.status,403);
    assert.doesNotMatch(denied.raw,/items|IT-|ticket_no/u);
    assert.deepEqual(f.senderCalls,[]);
  },{reporterDirectory:true});
});
