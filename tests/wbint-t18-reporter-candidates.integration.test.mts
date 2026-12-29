import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import type {ManualReporterDirectoryOptions} from '../contracts/workbench_reporter_candidates_contracts.js';
import {mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createReporterSuggestions,parseSuggestionRequest} from '../app/server/src/manual-reporter-suggestions.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {createHmac} from 'node:crypto';
import {migrateReporterSearch} from '../app/server/scripts/manual-reporter-search-migrate.mjs';
import {initializeReporterSearch} from '../app/server/src/manual-reporter-search.mjs';
import {createReporterDirectorySync,reporterScope} from '../app/server/src/manual-reporter-directory.mjs';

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

test('MRD-08 authorized roster oracle, pinyin projection, mixed prefix ranking and stable pages',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mrd-phonetic-'));
  const previousKey=process.env.THIRD_STAFF_INFO_SYNC_KEY;
  try{
    process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
    await withWeb01Fixture(async({pool,principals,databaseUrl,databaseName}:Fixture&{
      pool:PostgresPool;databaseUrl:string;databaseName:string;
    })=>{
      const migration={databaseUrl,expectedDatabase:databaseName};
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
      const a=department('a','心内一科'),b=department('b','儿科'),c=department('c','隐藏科室');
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
      const worker=createReporterDirectorySync(pool,{...settings,pinyinEnabled:true},fetchImpl);
      const search=createReporterSuggestions({scope,file,secret,pinyinEnabled:true});
      const literal=createReporterSuggestions({scope,file,secret});
      const guard=()=>({sql:'TRUE',values:[]});
      const lookup=async(raw:unknown)=>search(pool,actor,parseSuggestionRequest(raw),guard);
      try{
        const old=await legacy.runOnce();assert.ok(old);
        await assert.rejects(literal(pool,actor,parseSuggestionRequest({q:'张 明 心内'}),guard),{status:400});
        await assert.rejects(lookup({q:'zm'}),{status:503});
        await initializeReporterSearch(pool,scope);
        const first=await lookup({q:'zm'});assert.ok(first.next_cursor);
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
        for(const q of ['张','张明','zm','zhangming','张m河','z明h','zmi','zhangm','shanming','sm','danming','xiean',
          'qiuming','zenghua','miaomin','zhayun','yuemei','piaoming','oumin','yuchiming','𠮷er','zzzz'])await compare(q,q);
        for(const q of [' Ｚ M ','z-m','z·m','z’m'])await compare(q,'zm');
        for(const q of ["ZHANG'Ming",'zhang  ming','ＺＨＡＮＧ－ＭＩＮＧ'])await compare(q,'zhangming');
        await compare('LÜ MEI','lvmei');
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
        assert.equal((await literal(pool,actor,parseSuggestionRequest({q:'王林'}),guard)).state,'READY');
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
