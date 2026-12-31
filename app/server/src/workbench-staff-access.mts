import {reserveTeamMaintenance} from './team-maintenance.mjs';
import {createHash} from 'node:crypto';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {WorkbenchSessionPredicate} from './p2-016-workbench-wecom-auth.mjs';
import {exactP2016,failP2016,transactionP2016,uuidP2016,codeP2016} from './p2-016-domain-contracts.mjs';
import {applicationMemberId,type ApplicationMemberVerifier} from './wecom-application-member.mjs';
import type {WeComAccessTokenProvider} from './p2-g2-wecom-oauth-provider.mjs';
import {convertedMember} from './workbench-reporter-phones.mjs';

type Person={employee:string;name:string;provider:string;open:string|null;departments:string[];ambiguous:boolean};
type Principal={id:string;employee:string;active:boolean;protected:boolean;handler:boolean;teams:string[]};
type Team={id:string;name:string};
type Entry=Person&{principal:Principal|null;pending:string|null;key:string};
type Guard=(auth:unknown,id:string)=>WorkbenchSessionPredicate;
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const conflict=():never=>failP2016('VERSION_CONFLICT',409);
const allowedEmployee=(s:string)=>/^[a-zA-Z0-9_.@-]{1,64}$/u.test(s)&&s!=='@all';
const prefix='WORKBENCH_PREAUTH:';
const method='ADMIN_SELECTED';
const loginMethod='WORKBENCH_OAUTH';
const loginPrefix='WORKBENCH_LOGIN:';
const bindingKey=(scope:string,id:string,provider:string,employee:string,open:string,name:string)=>
  digest([loginMethod,scope,id,provider,employee,open,name]);
const canWork=(p:Principal)=>p.active&&(p.handler||p.protected);

async function roster(tx:PostgresTransaction,scope:string){
  const snapshot=(await tx.query<{version:string}>(`SELECT snapshot_version AS version FROM directory.current_snapshot
    WHERE source_scope=$1 AND fetched_at>platform.local_now()-interval '15 minutes'`,[scope])).rows[0];
  if(!snapshot)failP2016('PROVIDER_UNAVAILABLE',503);
  const departments=(await tx.query<{id:string;name:string;parent:string|null}>(`SELECT provider_department_id AS id,name,parent_provider_department_id AS parent
    FROM directory.department_current WHERE source_scope=$1 ORDER BY depth,name,provider_department_id`,[scope])).rows;
  const people=(await tx.query<Person>(`SELECT m.employee_id AS employee,COALESCE(m.nickname,'') AS name,
    m.provider_user_id AS provider,m.provider_wecom_id AS open,array_agg(x.provider_department_id ORDER BY x.provider_department_id) AS departments,
    (count(*) OVER (PARTITION BY lower(m.employee_id))>1 OR
      m.provider_wecom_id IS NOT NULL AND count(*) OVER (PARTITION BY m.provider_wecom_id)>1 OR m.account_status='INACTIVE') AS ambiguous
    FROM directory.member_current m JOIN directory.membership_current x USING(source_scope,provider_user_id)
    WHERE m.source_scope=$1 GROUP BY m.source_scope,m.provider_user_id ORDER BY m.nickname,m.employee_id,m.provider_user_id`,[scope])).rows;
  const teams=(await tx.query<Team>('SELECT team_id AS id,display_name AS name FROM pilot_ticket.resolver_team WHERE is_active ORDER BY team_id')).rows;
  const principals=(await tx.query<Principal>(`SELECT p.id::text,p.wecom_user_id AS employee,p.is_active AS active,
    EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role IN ('ADMIN','DISPATCHER')) AS protected,
    EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role='HANDLER') AS handler,
    ARRAY(SELECT team_id FROM pilot_ticket.pilot_team_member m WHERE m.principal_id=p.id ORDER BY team_id) AS teams
    FROM pilot_ticket.pilot_principal p ORDER BY p.id`)).rows;
  const bindings=(await tx.query<{key:string;namespace:string}>(`SELECT reporter_identity_hash AS key,source_namespace AS namespace
    FROM directory.identity_binding WHERE source_scope=$1 AND resolution_method=$2 AND binding_status='ACTIVE' ORDER BY 1`,[scope,method])).rows;
  const byKey=new Map(bindings.map(b=>[b.key,b.namespace]));
  const accounts=new Map<string,Principal[]>();
  for(const p of principals){
    const key=p.employee.toLowerCase();
    accounts.set(key,[...(accounts.get(key)??[]),p]);
  }
  const entries=new Map<string,Entry>();
  for(const row of people){
    const id=row.employee.toLowerCase(),previous=entries.get(id);
    if(previous){previous.departments=[...new Set([...previous.departments,...row.departments])];continue;}
    const identity=[scope,row.provider,row.employee,row.name];
    const pinned=digest([...identity,row.open]);
    // Pre-existing grants pinned the provider, employee and name only.
    const legacy=digest(identity);
    const key=byKey.has(legacy)?legacy:pinned;
    const namespace=byKey.get(key);
    const matches=accounts.get(id)??[];
    const principal=matches[0]??null;
    const pending=namespace?.startsWith(prefix)?namespace.slice(prefix.length):null;
    entries.set(id,{...row,principal,pending,key,ambiguous:row.ambiguous||matches.length>1||!allowedEmployee(row.employee)||!row.name.trim()||row.name.length>128});
  }
  const revision=digest([scope,snapshot.version,principals,teams,bindings]);
  const view={revision,departments,teams,people:[...entries.values()].map(row=>{
    const p=row.principal;
    const status=row.ambiguous||p&&(!p.active||!canWork(p)&&p.teams.length)?'blocked':p?.protected?'protected':p?.handler?'active':row.pending?'pending':'none';
    return {employee:row.employee,name:row.name,departments:row.departments,status,teams:p&&canWork(p)?p.teams:row.pending?[row.pending]:[]};
  })};
  return {view,entries};
}

async function serialize(tx:PostgresTransaction,scope:string){
  await tx.query("SET LOCAL lock_timeout='1500ms'");
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['THIRD_STAFF_DIRECTORY_SYNC:'+scope]);
}

async function admin(tx:PostgresTransaction,auth:unknown,actor:string,guard:Guard,lock=false){
  const proof=guard(auth,actor);
  const query=await tx.query(`SELECT 1 FROM pilot_ticket.pilot_principal p
    JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id AND r.role='ADMIN'
    JOIN pilot_ticket.workbench_auth_session s ON s.principal_id=p.id AND s.session_id=$1::uuid
    WHERE p.is_active AND p.id=$2::uuid AND ${proof.sql}${lock?' FOR SHARE OF p,r,s':''}`,proof.values);
  if(query.rowCount!==1)failP2016('FORBIDDEN',403);
}

export function createStaffAccess(pool:PostgresPool,scope:string,verify:ApplicationMemberVerifier,token:WeComAccessTokenProvider,fetchImpl:typeof fetch){
  async function manage(auth:unknown,actor:string,guard:Guard,input?:unknown){
    await admin(pool,auth,actor,guard);
    return transactionP2016(pool,async tx=>{
      await serialize(tx,scope);
      await admin(tx,auth,actor,guard,input!==undefined);
      const {view,entries}=await roster(tx,scope);
      if(input===undefined){await admin(tx,auth,actor,guard);return view;}
      const cmd=exactP2016(input,['client_command_id','revision','action','team','name','employees']);
      const {action,name,employees}=cmd;
      const uuid=uuidP2016(cmd.client_command_id);
      if(typeof action!=='string'||!['create','rename','grant','revoke','join','leave'].includes(action)
        ||!Array.isArray(employees)||employees.length>1000||typeof name!=='string')failP2016();
      const key='staff:'+actor+':'+uuid;
      const proof=digest([scope,cmd.revision,action,cmd.team,name,employees]);
      const saved=(await tx.query<{checksum:string}>("SELECT metadata->>'checksum_sha256' AS checksum FROM operations.audit_event WHERE event_key=$1 AND actor_principal_id=$2::uuid",[key,actor])).rows[0];
      if(saved){
        if(saved.checksum!==proof)failP2016('COMMAND_CONFLICT',409);
        await admin(tx,auth,actor,guard);return view;
      }
      if(view.revision!==cmd.revision)conflict();
      const team=action==='create'?'TEAM_'+uuid.replaceAll('-','').toUpperCase():action==='revoke'?'':codeP2016(cmd.team);
      if((action==='create'||action==='revoke')&&cmd.team!=='')failP2016();
      await reserveTeamMaintenance(tx,team||null);
      if(team&&action!=='create'&&!(await tx.query('SELECT 1 FROM pilot_ticket.resolver_team WHERE team_id=$1 AND is_active FOR SHARE',[team])).rowCount)conflict();
      if(action==='create'||action==='rename'){
        if(employees.length||!name.trim()||name!==name.trim()||name.length>64||/[\p{Cc}\p{Cf}]/u.test(name))failP2016();
        if(view.teams.some(t=>t.name===name))conflict();
        if(action==='create')await tx.query('INSERT INTO pilot_ticket.resolver_team(team_id,display_name) VALUES($1,$2)',[team,name]);
        else await tx.query('UPDATE pilot_ticket.resolver_team SET display_name=$2 WHERE team_id=$1',[team,name]);
      }else{
        if(name||!employees.length||employees.some(id=>typeof id!=='string'||!allowedEmployee(id)))failP2016();
        const selected=[...new Set((employees as string[]).map(e=>e.toLowerCase()))].sort();
        for(const id of selected){
          const row=entries.get(id)??failP2016('TARGET_INVALID',400);
          const p=row.principal;
          if(row.ambiguous||p&&!p.active||p?.id===actor&&action==='revoke')failP2016('TARGET_INVALID',400);
          if(action==='grant'){
            if(p&&(canWork(p)||p.teams.length)||row.pending)conflict();
            await tx.query(`INSERT INTO directory.identity_binding(source_scope,reporter_identity_hash,source_namespace,provider_user_id,resolution_method,bound_snapshot_version)
              SELECT source_scope,$2,$3,$4,$5,snapshot_version FROM directory.current_snapshot WHERE source_scope=$1
              ON CONFLICT(source_scope,reporter_identity_hash) DO UPDATE SET binding_status='ACTIVE',source_namespace=EXCLUDED.source_namespace,
              bound_snapshot_version=EXCLUDED.bound_snapshot_version,last_verified_at=platform.local_now()`,[scope,row.key,prefix+team,row.provider,method]);
            continue;
          }
          if(action==='revoke'&&row.pending){
            await tx.query('DELETE FROM directory.identity_binding WHERE source_scope=$1 AND reporter_identity_hash=$2',[scope,row.key]);continue;
          }
          if(!p||!canWork(p)||action==='revoke'&&p.protected)failP2016('TARGET_INVALID',400);
          const locked=await tx.query('SELECT id FROM pilot_ticket.pilot_principal WHERE id=$1 AND is_active AND wecom_user_id=$2 FOR UPDATE',[p.id,p.employee]);
          if(!locked.rowCount)conflict();
          const roles=(await tx.query<{role:string}>(`SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1
            AND role IN ('HANDLER','DISPATCHER','ADMIN') ORDER BY role FOR SHARE`,[p.id])).rows;
          if(!roles.length||action==='revoke'&&roles.some(r=>r.role!=='HANDLER'))conflict();
          if(action==='join'){
            if(p.teams.includes(team))conflict();
            await tx.query('INSERT INTO pilot_ticket.pilot_team_member(team_id,principal_id) VALUES($1,$2)',[team,p.id]);
          }else{
            if(action==='leave'&&(!p.teams.includes(team)||!p.protected&&p.teams.length===1))conflict();
            if((await tx.query(`SELECT 1 FROM pilot_ticket.ticket WHERE assignee_id=$1 AND ($2='' OR resolver_team_id=$2)
              AND status NOT IN ('COMPLETED','DISMISSED') LIMIT 1`,[p.id,team])).rowCount)failP2016('ASSIGNMENT_STATE_CONFLICT',409);
            await tx.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND ($2='' OR team_id=$2)",[p.id,team]);
            if(action==='revoke'){
              await tx.query('DELETE FROM directory.identity_binding WHERE source_scope=$1 AND resolution_method=$2 AND source_namespace=$3',[scope,loginMethod,loginPrefix+p.id]);
              await tx.query("DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1 AND role='HANDLER'",[p.id]);
              await tx.query(`UPDATE pilot_ticket.workbench_auth_session SET state='REVOKED',revoked_epoch_ms=stamp.ms,revoked_at=platform.local_from_epoch_ms(stamp.ms)
                FROM (SELECT platform.physical_epoch_ms() AS ms) stamp WHERE principal_id=$1 AND state='ACTIVE'`,[p.id]);
            }
          }
        }
      }
      await tx.query(`INSERT INTO operations.audit_event(event_key,event_type,actor_principal_id,trace_id,metadata)
        VALUES($1,'audit.accessed',$2,$3,jsonb_build_object('checksum_sha256',$4::text,'result','SUCCEEDED','verified_object_count',$5::int))`,
        [key,actor,'staff:'+action+':'+team,proof,employees.length]);
      const result=await roster(tx,scope);
      await admin(tx,auth,actor,guard);
      return result.view;
    });
  }

  // The principal continues to carry its hospital employee key. Only a successful
  // OAuth login can create this separate application-scoped correspondence.
  // A changed enterprise, application or department root cannot turn a native
  // principal back into a legacy account. A foreign scope only reserves its ID.
  async function mappings(){
    const rows=await pool.query<{id:string;employee:string;provider:string;open:string|null;name:string;key:string;valid:boolean}>(`
      SELECT p.id::text,p.wecom_user_id AS employee,b.provider_user_id AS provider,
        m.provider_wecom_id AS open,m.nickname AS name,b.reporter_identity_hash AS key,
        b.source_scope=$1 AND b.binding_status='ACTIVE' AND m.account_status<>'INACTIVE' AND m.employee_id=p.wecom_user_id
          AND NOT EXISTS(SELECT FROM directory.member_current x WHERE x.source_scope=m.source_scope
            AND x.provider_user_id<>m.provider_user_id AND (x.provider_wecom_id=m.provider_wecom_id
              OR lower(x.employee_id)=lower(m.employee_id))) AS valid
      FROM directory.identity_binding b JOIN pilot_ticket.pilot_principal p ON b.source_namespace=$3||p.id::text
      LEFT JOIN directory.member_current m ON m.source_scope=b.source_scope AND m.provider_user_id=b.provider_user_id
      WHERE b.resolution_method=$2`,[scope,loginMethod,loginPrefix]);
    const mapped=new Map<string,{open:string;name:string}|null>();
    for(const row of rows.rows){
      const ok=!mapped.has(row.id)&&row.valid&&row.open&&applicationMemberId(row.open)&&
        row.key===bindingKey(scope,row.id,row.provider,row.employee,row.open,row.name);
      mapped.set(row.id,ok&&row.open?{open:row.open,name:row.name}:null);
    }
    return mapped;
  }
  async function confirm(id:string,open:string){
    const entry=(await mappings()).get(id);
    if(!entry||entry.open!==open)return false;
    const member=await verify(open,AbortSignal.timeout(10000));
    const current=(await mappings()).get(id);
    return member?.openUserId===open&&member.displayName===entry.name&&current?.open===open&&current.name===entry.name;
  }

  // Only a successful OAuth callback can activate an explicit directory binding.
  // Do network work outside the transaction, then recheck every identity and team.
  async function activate(openId:string){
    if(!applicationMemberId(openId))return null;
    const before=await transactionP2016(pool,async tx=>{await serialize(tx,scope);return roster(tx,scope);});
    const candidates=[...before.entries.values()].filter(row=>row.pending&&!row.ambiguous);
    if(!candidates.length)return null;
    const signal=AbortSignal.timeout(10_000);
    const member=await verify(openId,signal);
    if(!member?.displayName||member.openUserId!==openId)return null;
    const matching=candidates.filter(row=>row.name===member.displayName);
    const direct=matching.find(row=>row.open===openId);
    const found=direct?null:await convertedMember(matching.filter(row=>!row.open).map(row=>({employee_id:row.employee,provider_user_id:row.provider,nickname:row.name,provider_wecom_id:row.open,phone:null})),openId,token,fetchImpl,signal);
    const selected=direct??(found&&matching.find(m=>m.provider===found.provider_user_id));
    if(!selected)return null;
    // A conflicting positive directory match must never fall through to another account.
    if([...before.entries.values()].some(e=>e.open===openId&&e.provider!==selected.provider))return null;
    const current=await verify(openId,signal);
    if(signal.aborted||current?.openUserId!==openId||current.displayName!==member.displayName)return null;
    return transactionP2016(pool,async tx=>{
      await serialize(tx,scope);
      const {entries}=await roster(tx,scope);
      const row=entries.get(selected.employee.toLowerCase());
      if(!row||row.ambiguous||row.key!==selected.key||row.open!==selected.open||[...entries.values()].some(e=>e.open===openId&&e.key!==row.key)||!row.pending||row.pending!==selected.pending||
        row.principal&&(!row.principal.active||canWork(row.principal)||row.principal.teams.length))return null;
      await reserveTeamMaintenance(tx,row.pending);
      if(!(await tx.query('SELECT 1 FROM pilot_ticket.resolver_team WHERE team_id=$1 AND is_active FOR SHARE',[row.pending])).rowCount)return null;
      const employee=row.principal?.employee??row.employee;
      const p=row.principal
        ?(await tx.query<{id:string}>(`UPDATE pilot_ticket.pilot_principal SET display_name=$2
            WHERE wecom_user_id=$1 AND id=$3 AND is_active RETURNING id::text`,[employee,row.name,row.principal.id])).rows[0]
        :(await tx.query<{id:string}>(`INSERT INTO pilot_ticket.pilot_principal(wecom_user_id,display_name) VALUES($1,$2)
            ON CONFLICT DO NOTHING RETURNING id::text`,[employee,row.name])).rows[0];
      if(!p||signal.aborted)failP2016('VERSION_CONFLICT',409);
      const invalid=await tx.query(`SELECT 1 FROM pilot_ticket.pilot_team_member WHERE principal_id=$1
        UNION ALL SELECT 1 FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1 AND role<>'REPORTER'`,[p.id]);
      if(invalid.rowCount)failP2016('VERSION_CONFLICT',409);
      if(direct){
        if(employee!==row.employee)failP2016('VERSION_CONFLICT',409);
        await tx.query(`INSERT INTO directory.identity_binding(source_scope,reporter_identity_hash,source_namespace,
          provider_user_id,resolution_method,bound_snapshot_version)
          SELECT source_scope,$2,$3,$4,$5,snapshot_version FROM directory.current_snapshot WHERE source_scope=$1`,
          [scope,bindingKey(scope,p.id,row.provider,employee,openId,row.name),loginPrefix+p.id,row.provider,loginMethod]);
      }
      await tx.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES($1,'HANDLER')",[p.id]);
      await tx.query('INSERT INTO pilot_ticket.pilot_team_member(team_id,principal_id) VALUES($1,$2)',[row.pending,p.id]);
      await tx.query('DELETE FROM directory.identity_binding WHERE source_scope=$1 AND reporter_identity_hash=$2',[scope,row.key]);
      if(signal.aborted)failP2016('PROVIDER_UNAVAILABLE',503);
      return {id:p.id,employee,direct:Boolean(direct)};
    });
  }
  return {manage,activate,mappings,confirm};
}

export async function reservedStaffAccounts(pool:PostgresTransaction){
  const rows=await pool.query<{id:string}>(`SELECT p.id::text AS id FROM directory.identity_binding b
    JOIN pilot_ticket.pilot_principal p ON b.source_namespace=$1||p.id::text WHERE b.resolution_method=$2`,
    [loginPrefix,loginMethod]);
  return new Map(rows.rows.map(row=>[row.id,null] as const));
}
