import {createHash} from 'node:crypto';
import {exactP2016,failP2016,transactionP2016,uuidP2016} from './p2-016-domain-contracts.mjs';
import type {WorkbenchSessionPredicate} from './p2-016-workbench-wecom-auth.mjs';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';

export const reporterClock='platform.local_from_epoch_ms(platform.physical_epoch_ms())';
export const lockReporterScope=(tx:PostgresTransaction,scope:string)=>
  tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['THIRD_STAFF_DIRECTORY_SYNC:'+scope]);
const queued="trigger_kind='MANUAL' AND authority_id IS NULL AND withdrawn_at IS NULL";
const status="CASE WHEN o.withdrawn_at IS NOT NULL THEN 'FAILED' ELSE COALESCE(r.status,'QUEUED') END";
type Guard=(auth:unknown,actor:string,start:number)=>WorkbenchSessionPredicate;
type Operator={display_name:string;role_revision:string};

// A staff display value can fall back to an account string in old installations.
// Keep only a name, never an account, number or arbitrary provider label.
function operatorName(name:string){
  const text=name.trim();
  return /^(?:[\p{Script=Han}][\p{Script=Han}· ]{0,31}|[A-Za-z]+(?: [A-Za-z]+)+)$/u.test(text)&&text.length<=32?text:'管理员';
}
const displayName="CASE WHEN lower(btrim(p.display_name))=lower(btrim(p.wecom_user_id)) THEN '管理员' ELSE p.display_name END";

async function activeRun(tx:PostgresTransaction,scope:string){
  const current=await tx.query<{id:string;published_claim:boolean}>(`
    SELECT r.run_id::text AS id,o.run_id IS NOT NULL AS published_claim FROM directory.sync_run r
    LEFT JOIN reporter_sync.operation o USING(source_scope,run_id)
    WHERE r.source_scope=$1 AND r.status='RUNNING' AND r.started_at>${reporterClock}-interval '90 seconds'
    UNION ALL SELECT run_id::text,false FROM reporter_sync.operation WHERE source_scope=$1 AND ${queued}
    LIMIT 1`,[scope]);
  return current.rows[0];
}

export function createReporterSyncAdmin(pool:PostgresPool,scope:string){
  async function read(auth:unknown,actor:string,guard:Guard,query:URLSearchParams){
    if(query.size>1||(query.size&&!query.has('run_id')&&!query.has('client_command_id')))failP2016();
    const tracked=query.has('run_id')?uuidP2016(query.get('run_id')):null;
    const command=query.has('client_command_id')?uuidP2016(query.get('client_command_id')):null;
    const session=guard(auth,actor,5);
    // Bound history independently of the tracked UUID. Before 086 there were
    // only scheduled runs and no trustworthy change counts to reconstruct.
    const summary=await pool.query(`WITH target AS (
      SELECT COALESCE($3::uuid,(SELECT run_id FROM reporter_sync.request
        WHERE principal_id=$2 AND command_id=$4::uuid)) AS id
    ), recent AS (
      (SELECT run_id FROM directory.sync_run WHERE source_scope=$1 ORDER BY started_at DESC,run_id DESC LIMIT 10)
      UNION (SELECT run_id FROM reporter_sync.operation WHERE source_scope=$1 ORDER BY requested_at DESC,run_id DESC LIMIT 10)
      UNION SELECT id FROM target
    ), runs AS (
      SELECT k.run_id,COALESCE(o.requested_at,r.started_at) AS stamp,
        jsonb_build_object('run_id',k.run_id,'status',${status},
        'trigger',COALESCE(o.trigger_kind,'SCHEDULED'),'operator',o.operator_name,
        'requested_at',to_char(COALESCE(o.requested_at,r.started_at),'YYYY-MM-DD HH24:MI:SS'),
        'started_at',to_char(r.started_at,'YYYY-MM-DD HH24:MI:SS'),
        'completed_at',to_char(COALESCE(o.withdrawn_at,r.completed_at),'YYYY-MM-DD HH24:MI:SS'),
        'added',o.added,'changed',o.changed,'removed',o.removed,
        'error_code',CASE WHEN o.withdrawn_at IS NOT NULL THEN 'ACCESS_REVOKED'
          WHEN r.error_code IN ('ACCESS_REVOKED','LEASE_EXPIRED','STOPPED') THEN r.error_code
          WHEN r.status='FAILED' THEN 'REPORTER_SYNC_FAILED' END) AS item
      FROM recent k LEFT JOIN reporter_sync.operation o ON o.run_id=k.run_id AND o.source_scope=$1
      LEFT JOIN directory.sync_run r ON r.run_id=k.run_id AND r.source_scope=$1
      WHERE r.run_id IS NOT NULL OR o.run_id IS NOT NULL
    )
    SELECT s.fetched_at < ${reporterClock} - interval '24 hours' AS sync_delayed,
      to_char(s.fetched_at,'YYYY-MM-DD HH24:MI:SS') AS last_success_at,
      COALESCE(s.member_count,0) AS members,COALESCE(s.department_count,0) AS departments,
      to_char(date_bin(interval '1 day',${reporterClock},timestamp '2000-01-01')+interval '1 day','YYYY-MM-DD HH24:MI:SS') AS next_scheduled_at,
      COALESCE((SELECT jsonb_agg(item ORDER BY stamp DESC,run_id DESC)
        FROM (SELECT * FROM runs ORDER BY stamp DESC,run_id DESC LIMIT 10) page),'[]') AS history,
      (SELECT item FROM runs WHERE run_id=(SELECT id FROM target)) AS tracked
    FROM pilot_ticket.pilot_principal p LEFT JOIN directory.current_snapshot s ON s.source_scope=$1
    WHERE p.id=$2 AND p.is_active AND EXISTS(
      SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role='ADMIN')
      AND (${session.sql})`,[scope,actor,tracked,command,...session.values]);
    if(!summary.rows[0])failP2016('FORBIDDEN',403);
    // A relation lock can keep the history statement on an older snapshot.
    // Re-read session and ADMIN admission after materializing the response.
    const final=guard(auth,actor,2);
    const current=await pool.query(`SELECT 1 FROM pilot_ticket.pilot_principal p
      JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id AND r.role='ADMIN'
      WHERE p.id=$1 AND p.is_active AND (${final.sql})`,[actor,...final.values]);
    if(!current.rowCount)failP2016('FORBIDDEN',403);
    const {sync_delayed,...currentStatus}=summary.rows[0];
    return sync_delayed===true?{...currentStatus,sync_delayed:true}:currentStatus;
  }

  async function request(auth:unknown,actor:string,guard:Guard,idleTtlMs:number,input:unknown){
    const command=uuidP2016(exactP2016(input,['client_command_id']).client_command_id);
    const session=guard(auth,actor,4);
    if(!auth||typeof auth!=='object'||!('session_id' in auth)||!('csrf_token' in auth)||
      typeof auth.csrf_token!=='string'||!auth.csrf_token||!('expires_epoch_ms' in auth))failP2016('FORBIDDEN',403);
    const {session_id:sessionId,expires_epoch_ms:expires}=auth;
    const csrfHash=createHash('sha256').update(auth.csrf_token).digest('hex');
    async function authorize(tx:PostgresTransaction){
      const allowed=await tx.query<Operator>(`SELECT ${displayName} AS display_name,r.xmin::text AS role_revision
        FROM pilot_ticket.pilot_principal p
        JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id AND r.role='ADMIN'
        JOIN pilot_ticket.workbench_auth_session s ON s.principal_id=p.id
        WHERE p.id=$1 AND p.is_active AND s.session_id=$2 AND s.state='ACTIVE' AND s.csrf_token_hash=$3
          AND (${session.sql}) FOR SHARE OF p,r,s`,[actor,sessionId,csrfHash,...session.values]);
      return allowed.rows[0]??failP2016('FORBIDDEN',403);
    }
    return transactionP2016(pool,async tx=>{
      await tx.query("SET LOCAL lock_timeout='3s'");
      // Serialize retries even when they cross a scope change. A committed
      // claim has a permanent parent row. We can attach a request to it
      // without waiting for a large publication to release the scope lock.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['reporter-sync-request:'+actor+':'+command]);
      const observed=await activeRun(tx,scope);
      if(!observed?.published_claim)await lockReporterScope(tx,scope);
      const operator=await authorize(tx);
      const replay=(await tx.query<{run_id:string;source_scope:string}>(`SELECT r.run_id,o.source_scope
        FROM reporter_sync.request r JOIN reporter_sync.operation o USING(run_id)
        WHERE r.principal_id=$1 AND r.command_id=$2`,[actor,command])).rows[0];
      if(replay&&replay.source_scope!==scope)failP2016('VERSION_CONFLICT',409);
      let id=replay?.run_id;
      if(!id){
        const run=observed??await activeRun(tx,scope);
        if(run){
          id=run.id;
          if(!run.published_claim)await recordScheduledRun(tx,scope,id);
        }else id=(await tx.query<{id:string}>(`INSERT INTO reporter_sync.operation
          (source_scope,requested_at,trigger_kind,operator_name) VALUES($1,${reporterClock},'MANUAL',$2)
          RETURNING run_id::text AS id`,[scope,operatorName(operator.display_name)])).rows[0]?.id;
        if(!id)failP2016('PROVIDER_UNAVAILABLE',503);
        await tx.query(`INSERT INTO reporter_sync.request(run_id,principal_id,command_id,session_id,
          expires_epoch_ms,idle_ttl_ms,role_revision,requested_at) VALUES($1,$2,$3,$4,$5,$6,$7,${reporterClock})`,
          [id,actor,command,sessionId,expires,idleTtlMs,operator.role_revision]);
      }
      const result=await tx.query(`SELECT o.run_id,${status} AS status FROM reporter_sync.operation o
        LEFT JOIN directory.sync_run r ON r.source_scope=o.source_scope AND r.run_id=o.run_id
        WHERE o.source_scope=$1 AND o.run_id=$2`,[scope,id]);
      await authorize(tx);
      return result.rows[0]??failP2016('PROVIDER_UNAVAILABLE',503);
    });
  }
  return {read,request};
}

export async function recordScheduledRun(tx:PostgresTransaction,scope:string,id:string){
  await tx.query(`INSERT INTO reporter_sync.operation(run_id,source_scope,requested_at,trigger_kind)
    SELECT run_id,source_scope,started_at,'SCHEDULED' FROM directory.sync_run WHERE source_scope=$1 AND run_id=$2
    ON CONFLICT(run_id) DO NOTHING`,[scope,id]);
}

export type SyncClaim={id:string;authority:string|null};
export class SyncAuthorityRevoked extends Error {}
export class SyncLeaseExpired extends Error {}

// Neither cookies nor CSRF values enter the queue. The saved session reference,
// lifetime and exact ADMIN grant must still designate an active administrator.
async function eligible(tx:PostgresTransaction,scope:string,id:string,authority:string|null,lock:boolean){
  const result=await tx.query<{request_id:string;display_name:string;live:boolean}>(`
    SELECT q.request_id,${displayName} AS display_name,EXISTS(
      SELECT 1 FROM directory.sync_run a WHERE a.run_id=o.run_id AND a.source_scope=o.source_scope
        AND a.status='RUNNING' AND a.started_at>${reporterClock}-interval '90 seconds'
    ) AS live
    FROM reporter_sync.operation o JOIN reporter_sync.request q USING(run_id)
    JOIN pilot_ticket.pilot_principal p ON p.id=q.principal_id AND p.is_active
    JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id AND r.role='ADMIN' AND r.xmin=q.role_revision
    JOIN pilot_ticket.workbench_auth_session s ON s.session_id=q.session_id AND s.principal_id=p.id
    WHERE o.run_id=$1 AND o.source_scope=$2 AND o.trigger_kind='MANUAL' AND o.withdrawn_at IS NULL
      AND o.authority_id IS NOT DISTINCT FROM $3::uuid AND ($3::uuid IS NULL OR q.request_id=$3)
      AND s.state='ACTIVE' AND s.expires_epoch_ms=q.expires_epoch_ms
      AND s.expires_epoch_ms>platform.physical_epoch_ms()
      AND s.last_seen_epoch_ms+q.idle_ttl_ms>=platform.physical_epoch_ms()
    ORDER BY q.requested_at,q.request_id LIMIT 1 ${lock?'FOR SHARE OF p,r,s':''}`,[id,scope,authority]);
  return result.rows[0];
}

export async function requireSyncAuthority(tx:PostgresTransaction,scope:string,claim:SyncClaim,stage:'READ'|'FETCH'|'LOCK'='READ'){
  if(!claim.authority)return;
  const valid=await eligible(tx,scope,claim.id,claim.authority,stage==='LOCK');
  if(!valid)throw new SyncAuthorityRevoked();
  if(stage==='FETCH'&&!valid.live)throw new SyncLeaseExpired();
}

// Called under the very same per-scope lock as scheduled claims. A withdrawn
// request has an observable outcome, but never creates a scheduled attempt.
export async function claimQueued(tx:PostgresTransaction,scope:string,rootHash:string){
  const next=await tx.query<{id:string}>(`SELECT run_id AS id FROM reporter_sync.operation
    WHERE source_scope=$1 AND ${queued} FOR UPDATE`,[scope]);
  const id=next.rows[0]?.id;
  if(!id)return undefined;
  if((await tx.query("SELECT 1 FROM directory.sync_run WHERE source_scope=$1 AND status='RUNNING'",[scope])).rowCount)return null;
  const grant=await eligible(tx,scope,id,null,true);
  if(!grant){
    await tx.query(`UPDATE reporter_sync.operation SET withdrawn_at=${reporterClock} WHERE run_id=$1`,[id]);
    return null;
  }
  await tx.query('UPDATE reporter_sync.operation SET authority_id=$2,operator_name=$3 WHERE run_id=$1',
    [id,grant.request_id,operatorName(grant.display_name)]);
  await tx.query(`INSERT INTO directory.sync_run(run_id,source_scope,root_ref_hash,status,started_at)
    VALUES($1,$2,$3,'RUNNING',${reporterClock})`,[id,scope,rootHash]);
  return {id,authority:grant.request_id};
}
