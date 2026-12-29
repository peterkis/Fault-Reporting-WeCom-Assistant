import {createHash} from 'node:crypto';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {ReporterDirectorySettings,WorkbenchReporterProfileScope} from './human-workbench-configuration.mjs';
import type {WorkbenchSessionPredicate} from './p2-016-workbench-wecom-auth.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import type {DirectorySnapshot} from './p2-007-staff-directory-contracts.mjs';
import {failP2016,transactionP2016} from './p2-016-domain-contracts.mjs';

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
export function validateReporterTree(raw:unknown,settings:ReporterDirectorySettings){
  const batch=record(raw);checkBatch(batch);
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

function project(tree:DirectorySnapshot,disabled:Set<string>){
  const employees=new Set<string>();
  const members=tree.members.map(({provider_user_id,employee_id,nickname})=>{
    const key=employee_id.trim().toLowerCase();
    if(employees.has(key))reject();
    employees.add(key);
    return {provider_user_id,employee_id,nickname,account_status:disabled.has(provider_user_id)?'INACTIVE':'UNKNOWN'};
  });
  const departments=tree.departments.map(({provider_department_id,parent_provider_department_id,name,depth})=>
    ({provider_department_id,parent_provider_department_id,name,depth}));
  const memberships=tree.memberships;
  return {members,departments,memberships};
}

const lock=(tx:PostgresTransaction,scope:string)=>tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['THIRD_STAFF_DIRECTORY_SYNC:'+scope]);
// Use the database's Shanghai wall clock, including after waiting for a lock.
// The worker only wakes the scheduler. No interval since process start owns a slot.
const wallClock='platform.local_from_epoch_ms(platform.physical_epoch_ms())';
async function claim(pool:PostgresPool,scope:string,rootHash:string,scheduled:boolean,signal:AbortSignal){
  return transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL lock_timeout='3s'");
    await lock(tx,scope);
    signal.throwIfAborted();
    await tx.query(`UPDATE directory.sync_run SET status='FAILED',completed_at=${wallClock},error_code='LEASE_EXPIRED'
      WHERE source_scope=$1 AND status='RUNNING' AND started_at<=${wallClock}-interval '90 seconds'`,[scope]);
    // The 036 ledger already records actual attempts. The latest due boundary
    // determines which missed retries to skip. A superseded lease is not a failed
    // attempt. Any successful refresh covers the slot in which it was published.
    return (await tx.query<{id:string}>(`WITH clock AS MATERIALIZED (SELECT ${wallClock} AS stamp),
      window_start AS (SELECT stamp,date_bin(interval '12 hours',stamp,timestamp '2000-01-01') AS slot FROM clock),
      due AS (SELECT stamp,slot,slot + (SELECT max(delay) FROM
        (VALUES (interval '0 minutes'),(interval '5 minutes'),(interval '15 minutes'),(interval '30 minutes'))
          AS retries(delay) WHERE slot+delay<=stamp) AS boundary FROM window_start)
      INSERT INTO directory.sync_run(source_scope,root_ref_hash,status,started_at)
      SELECT $1,$2,'RUNNING',stamp FROM due
      WHERE NOT EXISTS(SELECT 1 FROM directory.sync_run WHERE source_scope=$1 AND status='RUNNING')
        AND (NOT $3::boolean OR (
          NOT EXISTS(SELECT 1 FROM directory.current_snapshot WHERE source_scope=$1 AND fetched_at>=slot)
          AND NOT EXISTS(SELECT 1 FROM directory.sync_run WHERE source_scope=$1 AND started_at>=boundary
            AND status='FAILED' AND error_code IS DISTINCT FROM 'LEASE_EXPIRED' AND error_code IS DISTINCT FROM 'STOPPED')
        ))
      RETURNING run_id::text AS id`,[scope,rootHash,scheduled])).rows[0]?.id??null;
  });
}

async function publish(pool:PostgresPool,scope:string,rootHash:string,id:string,data:ReturnType<typeof project>,signal:AbortSignal){
  const {departments,members,memberships}=data;
  return transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL lock_timeout='3s'");
    await lock(tx,scope);
    signal.throwIfAborted();
    if(!(await tx.query(`SELECT 1 FROM directory.sync_run WHERE run_id=$1 AND source_scope=$2 AND status='RUNNING'
      AND started_at>${wallClock}-interval '90 seconds' FOR UPDATE`,[id,scope])).rowCount)reject();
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
      if(denied.get(member.provider_user_id)===member.employee_id)member.account_status='INACTIVE';
    }
    const version=digest(JSON.stringify([departments,members,memberships]));
    signal.throwIfAborted();
    if(previous?.snapshot_version!==version){
      // Never carry per-person enrichment or verification into a replacement projection.
      // Preserve explicit revocations for surviving identities regardless of a newer tree.
      await tx.query(`UPDATE directory.identity_binding SET binding_status='STALE'
        WHERE source_scope=$1 AND binding_status='ACTIVE'`,[scope]);
      await tx.query('DELETE FROM directory.department_current WHERE source_scope=$1',[scope]);
      await tx.query(`INSERT INTO directory.department_current(source_scope,provider_department_id,parent_provider_department_id,name,depth,snapshot_version)
        SELECT $1,d.provider_department_id,d.parent_provider_department_id,d.name,d.depth,$2 FROM jsonb_to_recordset($3) AS d(
          provider_department_id text,parent_provider_department_id text,name text,depth int)`,[scope,version,JSON.stringify(departments)]);
      await tx.query(`INSERT INTO directory.member_current AS old(source_scope,provider_user_id,employee_id,nickname,account_status,snapshot_version,fetched_at)
        SELECT $1,u.provider_user_id,u.employee_id,u.nickname,u.account_status,$2,platform.local_now()
        FROM jsonb_to_recordset($3) AS u(provider_user_id text,employee_id text,nickname text,account_status text)
        ON CONFLICT(source_scope,provider_user_id) DO UPDATE SET employee_id=EXCLUDED.employee_id,nickname=EXCLUDED.nickname,
          account_status=CASE WHEN old.employee_id=EXCLUDED.employee_id AND old.account_status='INACTIVE' THEN 'INACTIVE' ELSE EXCLUDED.account_status END,
          phone=NULL,sex=NULL,avatar_url=NULL,provider_wecom_id=NULL,snapshot_version=$2,fetched_at=platform.local_now(),updated_at=platform.local_now()`,
        [scope,version,JSON.stringify(members)]);
      await tx.query('DELETE FROM directory.member_current WHERE source_scope=$1 AND snapshot_version<>$2',[scope,version]);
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
    signal.throwIfAborted();
    const finished=await tx.query(`UPDATE directory.sync_run SET status='SUCCEEDED',completed_at=${wallClock},
      snapshot_version=$3,department_count=$4,member_count=$5,membership_count=$6
      WHERE run_id=$1 AND source_scope=$2 AND status='RUNNING' AND started_at>${wallClock}-interval '90 seconds'`,
      [id,scope,version,...counts]);
    if(finished.rowCount!==1)reject();
    signal.throwIfAborted();
    return version;
  });
}

export function createReporterDirectorySync(pool:PostgresPool,settings:ReporterDirectorySettings&WorkbenchReporterProfileScope,fetchImpl:typeof fetch){
  const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile),rootHash=digest(settings.rootRef);
  const stop=new AbortController();
  let disabled=new Set<string>();
  const adapter=createThirdPartyStaffDirectoryAdapter({fetchImpl,keyProvider:()=>process.env.THIRD_STAFF_INFO_SYNC_KEY,
    reporterFields:{mobile:false,sex:false},validateTree:body=>{disabled=validateReporterTree(body,settings);}});
  async function sync(scheduled:boolean){
    const id=await claim(pool,scope,rootHash,scheduled,stop.signal);if(!id)return null;
    try{
      stop.signal.throwIfAborted();
      const tree=await adapter.syncOrganizationTree({source_scope:scope,root_ref:settings.rootRef,signal:stop.signal});
      return await publish(pool,scope,rootHash,id,project(tree,disabled),stop.signal);
    }catch{
      await pool.query(`UPDATE directory.sync_run SET status='FAILED',completed_at=${wallClock},error_code=$3
        WHERE source_scope=$1 AND run_id=$2 AND status='RUNNING'`,[scope,id,stop.signal.aborted?'STOPPED':'REPORTER_SYNC_FAILED']);
      if(stop.signal.aborted)return null;
      throw Error('REPORTER_DIRECTORY_SYNC_FAILED');
    }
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
