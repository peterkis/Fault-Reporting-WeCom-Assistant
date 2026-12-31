import {createHash} from 'node:crypto';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {ReporterDirectorySettings,WorkbenchReporterProfileScope} from './human-workbench-configuration.mjs';
import type {WorkbenchSessionPredicate} from './p2-016-workbench-wecom-auth.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import type {DirectorySnapshot} from './p2-007-staff-directory-contracts.mjs';
import {failP2016,transactionP2016} from './p2-016-domain-contracts.mjs';
import {claimQueued,lockReporterScope as lock,recordScheduledRun,reporterClock as wallClock,
  requireSyncAuthority,SyncAuthorityRevoked,SyncLeaseExpired,type SyncClaim} from './manual-reporter-sync.mjs';
import {publishIdentities} from './manual-reporter-identity.mjs';
import {publishContacts} from './manual-reporter-contacts.mjs';
import {rebuildReporterSearch} from './manual-reporter-search.mjs';
import {candidateSexCodes,normalizeReporterSex} from './reporter-directory-fields.mjs';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
export function reporterScope(settings:ReporterDirectorySettings,corp:string,agent:string,profile:WorkbenchReporterProfileScope['validationProfile']){
  return 'workbench-reporter:'+digest(JSON.stringify([profile,corp,agent,settings.rootRef,[...settings.departmentIds].sort()]));
}

function reject():never{throw Error('REPORTER_DIRECTORY_INCOMPLETE');}
function record(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))reject();
  return value as Record<string,unknown>;
}
function checkBatch(part:Record<string,unknown>){
  for(const key of ['partial','truncated','has_more','hasMore']){
    if(Object.hasOwn(part,key)&&part[key]!==false)reject();
  }
  if(Object.hasOwn(part,'complete')&&part.complete!==true)reject();
  for(const key of ['next_cursor','nextCursor']){
    if(Object.hasOwn(part,key)&&part[key]!==null&&part[key]!=='')reject();
  }
}

// Validate completeness before the shared normalizer collapses identical edges.
// A repeated person in two departments is legal. A repeated edge is not.
export function validateReporterTree(raw:unknown,settings:ReporterDirectorySettings,observations?:Map<string,string|null>){
  const batch=record(raw);checkBatch(batch);
  const codes=candidateSexCodes(settings.candidateSexDictionary);
  const pending=new Set(settings.departmentIds);
  if(!Array.isArray(batch.data)||!batch.data.length||pending.size!==batch.data.length)reject();
  const visited=new Set<unknown>(),disabled=new Set<string>(),people=new Set<string>();
  let memberships=0;
  function walk(node:unknown,depth:number){
    if(visited.has(node)||depth>16||visited.size>=5000)reject();
    visited.add(node);
    const d=record(node);checkBatch(d);
    if(typeof d.id!=='string'||!d.id.trim()||typeof d.name!=='string'||!d.name.trim()||
      (depth===0&&!pending.delete(d.id))||!Array.isArray(d.users)||!Array.isArray(d.children))reject();
    if((d.user_count!==undefined&&d.user_count!==d.users.length)||
       (d.child_count!==undefined&&d.child_count!==d.children.length))reject();
    const seen=new Set<string>();
    for(const user of d.users){
      const u=record(user);
      if(++memberships>40000||typeof u.user_id!=='string'||!u.user_id.trim()||seen.has(u.user_id)||
         typeof u.tuishiben_id!=='string'||!u.tuishiben_id.trim()||typeof u.nickname!=='string'||!u.nickname.trim())reject();
      seen.add(u.user_id);people.add(u.user_id);
      if(codes&&observations){
        const sex=normalizeReporterSex(u.sex,settings.candidateSexDictionary);
        const observed=sex?codes[sex]:null;
        // A person can appear under more than one department. A disagreement
        // (including a missing value) cannot be decided by traversal order.
        observations.set(u.user_id,observations.has(u.user_id)&&observations.get(u.user_id)!==observed?null:observed);
      }
      if((u.account_status!==undefined&&!['UNKNOWN','ACTIVE','INACTIVE'].includes(String(u.account_status)))||
          (u.active!==undefined&&typeof u.active!=='boolean')||(u.disabled!==undefined&&typeof u.disabled!=='boolean'))reject();
      if(u.account_status==='INACTIVE'||u.active===false||u.disabled===true)disabled.add(u.user_id);
    }
    for(const child of d.children)walk(child,depth+1);
  }
  for(const node of batch.data)walk(node,0);
  if(!memberships||pending.size||
    (batch.member_count!==undefined&&batch.member_count!==people.size)||
    (batch.department_count!==undefined&&batch.department_count!==visited.size)||
    (batch.membership_count!==undefined&&batch.membership_count!==memberships))reject();
  return disabled;
}

function project(tree:DirectorySnapshot,disabled:Set<string>,observations:Map<string,string|null>,isolate:boolean){
  // The provider normalizer has already merged the same person across departments.
  // Count before filtering, including disabled accounts. Never pick a winner by order.
  const employees=new Set<string>(),conflicts=new Set<string>(),excluded=new Set<string>();
  const employeeKey=(id:string)=>id.trim().toLowerCase();
  for(const row of tree.members){
    const key=employeeKey(row.employee_id);
    if(employees.has(key))conflicts.add(key);
    employees.add(key);
  }
  if(conflicts.size&&!isolate)reject();
  const members=tree.members.filter(row=>{
    if(!conflicts.has(employeeKey(row.employee_id)))return true;
    excluded.add(row.provider_user_id);
    return false;
  }).map(({provider_user_id,employee_id,nickname})=>{
    const sex=observations.get(provider_user_id);
    return {provider_user_id,employee_id,nickname,account_status:disabled.has(provider_user_id)?'INACTIVE':'UNKNOWN',
      ...(sex&&!disabled.has(provider_user_id)?{sex}:{})};
  });
  const departments=tree.departments.map(({provider_department_id,parent_provider_department_id,name,depth})=>
    ({provider_department_id,parent_provider_department_id,name,depth}));
  const memberships=tree.memberships.filter(row=>!excluded.has(row.provider_user_id));
  if(!members.length||!memberships.length)reject();
  return {members,departments,memberships,excluded,conflicts:conflicts.size};
}

// Use the database's Shanghai wall clock, including after waiting for a lock.
// The worker only wakes the scheduler. No interval since process start owns a slot.
async function claim(pool:PostgresPool,scope:string,rootHash:string,scheduled:boolean,signal:AbortSignal,manual:boolean){
  return transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL lock_timeout='3s'");
    await lock(tx,scope);
    signal.throwIfAborted();
    await tx.query(`UPDATE directory.sync_run SET status='FAILED',completed_at=${wallClock},error_code='LEASE_EXPIRED'
      WHERE source_scope=$1 AND status='RUNNING' AND started_at<=${wallClock}-interval '90 seconds'`,[scope]);
    if(manual){
      const pending=await claimQueued(tx,scope,rootHash);
      if(pending!==undefined)return pending;
    }
    // The 036 ledger already records actual attempts. The latest due boundary
    // determines which missed retries to skip. A superseded lease is not a failed
    // attempt. Any successful refresh covers the slot in which it was published.
    const id=(await tx.query<{id:string}>(`WITH clock AS MATERIALIZED (SELECT ${wallClock} AS stamp),
      window_start AS (SELECT stamp,date_bin(interval '1 day',stamp,timestamp '2000-01-01') AS slot FROM clock),
      due AS (SELECT stamp,slot,slot + (SELECT max(delay) FROM
        (VALUES (interval '0 minutes'),(interval '5 minutes'),(interval '15 minutes'),(interval '30 minutes'))
          AS retries(delay) WHERE slot+delay<=stamp) AS boundary FROM window_start)
      INSERT INTO directory.sync_run(source_scope,root_ref_hash,status,started_at)
      SELECT $1,$2,'RUNNING',stamp FROM due
      WHERE NOT EXISTS(SELECT 1 FROM directory.sync_run WHERE source_scope=$1 AND status='RUNNING')
        AND (NOT $3::boolean OR (
          (stamp<slot+interval '1 hour' OR NOT EXISTS(SELECT FROM directory.current_snapshot WHERE source_scope=$1))
          AND NOT EXISTS(SELECT 1 FROM directory.current_snapshot WHERE source_scope=$1 AND fetched_at>=slot)
          AND NOT EXISTS(SELECT 1 FROM directory.sync_run WHERE source_scope=$1 AND started_at>=boundary
            AND status='FAILED' AND error_code IS DISTINCT FROM 'LEASE_EXPIRED' AND error_code IS DISTINCT FROM 'STOPPED'
            AND error_code IS DISTINCT FROM 'ACCESS_REVOKED')
        ))
      RETURNING run_id::text AS id`,[scope,rootHash,scheduled])).rows[0]?.id??null;
    if(!id)return null;
    if(manual)await recordScheduledRun(tx,scope,id);
    return {id,authority:null};
  });
}

// Compare distinct people, not edges. A reassigned provider ID is a removal
// and an addition. Only aggregate counts survive this publication transaction.
async function recordChanges(tx:PostgresTransaction,scope:string,id:string,data:ReturnType<typeof project>,unchanged:boolean){
  let added=0,removed=0,changed=0;
  if(!unchanged){
    const previous=await tx.query<{provider_user_id:string;employee_id:string;nickname:string|null;account_status:string;sex:string|null;departments:string[][]}>(`
      SELECT m.provider_user_id,m.employee_id,m.nickname,m.account_status,m.sex,
        jsonb_agg(jsonb_build_array(d.provider_department_id,d.name,d.parent_provider_department_id)) AS departments
      FROM directory.member_current m JOIN directory.membership_current x USING(source_scope,provider_user_id)
      JOIN directory.department_current d USING(source_scope,provider_department_id)
      WHERE m.source_scope=$1 GROUP BY m.source_scope,m.provider_user_id`,[scope]);
    const prior=new Map(previous.rows.map(row=>[row.provider_user_id,row]));
    const labels=new Map(data.departments.map(d=>[d.provider_department_id,
      JSON.stringify([d.provider_department_id,d.name,d.parent_provider_department_id])]));
    const memberships=new Map<string,Set<string>>();
    for(const row of data.memberships){
      const set=memberships.get(row.provider_user_id)??new Set<string>();
      set.add(labels.get(row.provider_department_id)??reject());
      memberships.set(row.provider_user_id,set);
    }
    for(const person of data.members){
      const old=prior.get(person.provider_user_id);
      if(!old||old.employee_id!==person.employee_id){added++;continue;}
      prior.delete(person.provider_user_id);
      const departments=memberships.get(person.provider_user_id);
      if(old.nickname!==person.nickname||old.account_status!==person.account_status||old.sex!==(person.sex??null)||
        old.departments.length!==departments?.size||old.departments.some(d=>!departments.has(JSON.stringify(d))))changed++;
    }
    removed=prior.size;
  }
  const update=await tx.query(`UPDATE reporter_sync.operation SET added=$3,changed=$4,removed=$5
    WHERE source_scope=$1 AND run_id=$2`,[scope,id,added,changed,removed]);
  if(update.rowCount!==1)reject();
}

async function publish(pool:PostgresPool,scope:string,rootHash:string,claim:SyncClaim,data:ReturnType<typeof project>,signal:AbortSignal,manual:boolean,searchScope:string|undefined,contacts?:{identity?:{entry:WorkbenchReporterProfileScope;secret:string;origin:DirectorySnapshot["members"]};file:string;phones:Map<string,string>;dictionary:NonNullable<ReporterDirectorySettings['candidateSexDictionary']>}){
  const {id}=claim;
  const {departments,members,memberships}=data;
  return transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL lock_timeout='3s'");
    await lock(tx,scope);
    signal.throwIfAborted();
    if(!(await tx.query(`SELECT 1 FROM directory.sync_run WHERE run_id=$1 AND source_scope=$2 AND status='RUNNING'
      AND started_at>${wallClock}-interval '90 seconds' FOR UPDATE`,[id,scope])).rowCount)reject();
    await requireSyncAuthority(tx,scope,claim);
    const previous=(await tx.query<{snapshot_version:string;member_count:number;department_count:number}>(`
      SELECT snapshot_version,member_count,department_count FROM directory.current_snapshot
      WHERE source_scope=$1 FOR UPDATE`,[scope])).rows[0];
    if(previous&&(members.length*2<previous.member_count||departments.length*2<previous.department_count))reject();
    // An organization tree is never sufficient evidence to reactivate an account.
    // Include the effective status in both the digest and the written projection.
    const inactive=await tx.query<{provider_user_id:string;employee_id:string}>(`
      SELECT provider_user_id,employee_id FROM directory.member_current
      WHERE source_scope=$1 AND account_status='INACTIVE' FOR UPDATE`,[scope]);
    const denied=new Map(inactive.rows.map(row=>[row.provider_user_id,row.employee_id]));
    for(const member of members){
      if(denied.get(member.provider_user_id)===member.employee_id){
        member.account_status='INACTIVE';
        delete member.sex;
      }
    }
    const version=digest(JSON.stringify([departments,members,memberships]));
    signal.throwIfAborted();
    if(manual)await recordChanges(tx,scope,id,data,previous?.snapshot_version===version);
    if(previous?.snapshot_version!==version){
      // Never carry per-person enrichment or verification into a replacement projection.
      // Preserve explicit revocations for surviving identities regardless of a newer tree.
      await tx.query(`UPDATE directory.identity_binding SET binding_status='STALE'
        WHERE source_scope=$1 AND binding_status='ACTIVE'`,[scope]);
      await tx.query('DELETE FROM directory.department_current WHERE source_scope=$1',[scope]);
      await tx.query(`INSERT INTO directory.department_current(source_scope,provider_department_id,parent_provider_department_id,name,depth,snapshot_version)
        SELECT $1,d.provider_department_id,d.parent_provider_department_id,d.name,d.depth,$2 FROM jsonb_to_recordset($3) AS d(
          provider_department_id text,parent_provider_department_id text,name text,depth int)`,[scope,version,JSON.stringify(departments)]);
      await tx.query(`INSERT INTO directory.member_current AS old(source_scope,provider_user_id,employee_id,nickname,account_status,sex,snapshot_version,fetched_at)
        SELECT $1,u.provider_user_id,u.employee_id,u.nickname,u.account_status,u.sex,$2,platform.local_now()
        FROM jsonb_to_recordset($3) AS u(provider_user_id text,employee_id text,nickname text,account_status text,sex text)
        ON CONFLICT(source_scope,provider_user_id) DO UPDATE SET employee_id=EXCLUDED.employee_id,nickname=EXCLUDED.nickname,
          account_status=CASE WHEN old.employee_id=EXCLUDED.employee_id AND old.account_status='INACTIVE' THEN 'INACTIVE' ELSE EXCLUDED.account_status END,
          phone=NULL,sex=EXCLUDED.sex,avatar_url=NULL,provider_wecom_id=NULL,snapshot_version=$2,fetched_at=platform.local_now(),updated_at=platform.local_now()`,
        [scope,version,JSON.stringify(members)]);
      // A temporary collision must not reset an earlier explicit revocation.
      // Keep only the inactive key outside the published snapshot, without any edges.
      const excluded=[...data.excluded];
      await tx.query(`DELETE FROM directory.member_current WHERE source_scope=$1 AND snapshot_version<>$2
        AND NOT (account_status='INACTIVE' AND provider_user_id=ANY($3::text[]))`,[scope,version,excluded]);
      if(excluded.length)await tx.query(`UPDATE directory.member_current SET nickname=NULL,sex=NULL,phone=NULL,
        avatar_url=NULL,provider_wecom_id=NULL WHERE source_scope=$1 AND account_status='INACTIVE'
        AND provider_user_id=ANY($2::text[])`,[scope,excluded]);
      await tx.query(`INSERT INTO directory.membership_current(source_scope,provider_user_id,provider_department_id,snapshot_version)
        SELECT $1,r.provider_user_id,r.provider_department_id,$2 FROM jsonb_to_recordset($3) AS r(provider_user_id text,provider_department_id text)`,
        [scope,version,JSON.stringify(memberships)]);
    }
    const counts=[departments.length,members.length,memberships.length];
    await tx.query(`INSERT INTO directory.current_snapshot AS current(source_scope,root_ref_hash,snapshot_version,
      department_count,member_count,membership_count,fetched_at)
      VALUES($1,$2,$3,$4,$5,$6,${wallClock})
      ON CONFLICT(source_scope) DO UPDATE SET snapshot_version=$3,department_count=$4,member_count=$5,membership_count=$6,
      fetched_at=EXCLUDED.fetched_at,published_at=CASE WHEN current.snapshot_version=$3 THEN current.published_at ELSE EXCLUDED.fetched_at END`,
      [scope,rootHash,version,...counts]);
    if(contacts)await publishContacts(tx,scope,version,members,contacts.phones,contacts.file,contacts.dictionary);
    if(contacts?.identity){
      const {origin,entry,secret}=contacts.identity;
      await publishIdentities(tx,scope,version,members,origin,contacts.file,entry,secret);
    }else if((await tx.query("SELECT 1 WHERE to_regclass('reporter_private.identity_candidate') IS NOT NULL")).rowCount){
      await tx.query('DELETE FROM reporter_private.identity_candidate WHERE source_scope=$1',[scope]);
    }
    if(searchScope){if(searchScope!==scope)reject();await rebuildReporterSearch(tx,scope,version,members);}
    else if(previous&&previous.snapshot_version!==version&&
      (await tx.query("SELECT 1 WHERE to_regclass('reporter_search.publication') IS NOT NULL")).rowCount){
      // An operator can turn off the index independently. Never retain a superseded roster.
      await tx.query('DELETE FROM reporter_search.publication WHERE source_scope=$1',[scope]);
    }
    signal.throwIfAborted();
    await requireSyncAuthority(tx,scope,claim,'LOCK');
    const finished=await tx.query(`UPDATE directory.sync_run SET status='SUCCEEDED',completed_at=${wallClock},
      snapshot_version=$3,department_count=$4,member_count=$5,membership_count=$6
      WHERE run_id=$1 AND source_scope=$2 AND status='RUNNING' AND started_at>${wallClock}-interval '90 seconds'`,
      [id,scope,version,...counts]);
    if(finished.rowCount!==1)reject();
    await requireSyncAuthority(tx,scope,claim);
    signal.throwIfAborted();
    return version;
  });
}

export function createReporterDirectorySync(pool:PostgresPool,settings:ReporterDirectorySettings&WorkbenchReporterProfileScope&{searchScope?:string},fetchImpl:typeof fetch,identitySecret?:string){
  const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile),rootHash=digest(settings.rootRef);
  const stop=new AbortController();
  const manual=settings.manualSyncEnabled===true;
  let active:SyncClaim|null=null;
  let disabled=new Set<string>();
  const observations=new Map<string,string|null>();
  const adapter=createThirdPartyStaffDirectoryAdapter({fetchImpl,keyProvider:()=>process.env.THIRD_STAFF_INFO_SYNC_KEY,
    beforeRequest:async()=>{
      if(!active)reject();
      await requireSyncAuthority(pool,scope,active,'FETCH');
    },
    reporterFields:{mobile:!!settings.contactCacheKeyFile,sex:!!settings.candidateSexDictionary&&!settings.contactCacheKeyFile},
    validateTree:body=>{observations.clear();disabled=validateReporterTree(body,settings,observations);}});
  async function sync(scheduled:boolean){
    const held=await claim(pool,scope,rootHash,scheduled,stop.signal,manual);if(!held)return null;
    active=held;
    try{
      stop.signal.throwIfAborted();
      const tree=await adapter.syncOrganizationTree({source_scope:scope,root_ref:settings.rootRef,signal:stop.signal});
      const data=project(tree,disabled,observations,settings.quarantineEmployeeConflicts===true);
      if(settings.contactCacheKeyFile&&!settings.candidateSexDictionary)reject();
      if(settings.directoryIdentityEnabled&&(!identitySecret||!settings.contactCacheKeyFile))reject();
      const contacts=settings.contactCacheKeyFile&&settings.candidateSexDictionary?{file:settings.contactCacheKeyFile,dictionary:settings.candidateSexDictionary,
        ...(settings.directoryIdentityEnabled&&identitySecret?{identity:{origin:tree.members,entry:settings,secret:identitySecret}}:{}),
        phones:new Map(tree.members.flatMap(m=>m.phone?[[m.provider_user_id,m.phone] as const]:[]))}:undefined;
      const version=await publish(pool,scope,rootHash,held,data,stop.signal,manual,settings.searchScope??(settings.searchGrantsFile?scope:undefined),contacts);
      if(data.conflicts)console.warn('REPORTER_DIRECTORY_EMPLOYEE_CONFLICTS',JSON.stringify({
        groups:data.conflicts,people:data.excluded.size,relationships:tree.memberships.length-data.memberships.length,
      }));
      return version;
    }catch(error){
      await pool.query(`UPDATE directory.sync_run SET status='FAILED',completed_at=${wallClock},error_code=$3
        WHERE source_scope=$1 AND run_id=$2 AND status='RUNNING'`,[scope,held.id,
          stop.signal.aborted?'STOPPED':error instanceof SyncAuthorityRevoked?'ACCESS_REVOKED':
            error instanceof SyncLeaseExpired?'LEASE_EXPIRED':'REPORTER_SYNC_FAILED']);
      if(stop.signal.aborted)return null;
      throw Error('REPORTER_DIRECTORY_SYNC_FAILED');
    }finally{active=null;disabled.clear();observations.clear();}
  }
  let running:Promise<string|null>|null=null,nextPoll=0;
  function runOnce(scheduled=false){
    if(stop.signal.aborted)return Promise.resolve(null);
    running??=sync(scheduled).finally(()=>{running=null;});
    return running;
  }
  return {
    runOnce,
    tick(){
      if(stop.signal.aborted||running||performance.now()<nextPoll)return;
      nextPoll=performance.now()+15_000;
      void runOnce(true).catch(()=>{if(!stop.signal.aborted)console.warn('REPORTER_DIRECTORY_SYNC_FAILED');});
    },
    async close(){stop.abort();await running?.catch(()=>{});adapter.close();},
  };
}

export async function reporterDirectoryStatus(tx:PostgresTransaction,scope:string,actor:string,guard:WorkbenchSessionPredicate){
  const result=await tx.query<{last_success_at:string|null;members:number;departments:number}>(`
    SELECT to_char(s.fetched_at,'YYYY-MM-DD HH24:MI:SS') AS last_success_at,
      COALESCE(s.member_count,0) AS members,COALESCE(s.department_count,0) AS departments
    FROM pilot_ticket.pilot_principal p LEFT JOIN directory.current_snapshot s ON s.source_scope=$1
    WHERE p.id=$2 AND p.is_active AND EXISTS(
      SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role='ADMIN')
      AND (${guard.sql})`,[scope,actor,...guard.values]);
  if(!result.rows[0])failP2016('FORBIDDEN',403);
  return result.rows[0];
}
