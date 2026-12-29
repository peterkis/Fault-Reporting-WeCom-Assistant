import type {ReporterDirectoryChoice,ReporterDirectoryDetails} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import type {PostgresPool} from './platform/postgres-pool.mjs';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {isNonProxyInstance,isTransientStorageFailure} from './platform/transient-storage-failure.mjs';
import {WorkbenchError} from './p2-006-workbench-query.mjs';
import {exactP2016,failP2016} from './p2-016-domain-contracts.mjs';
import {actorSql,authorityReader,suggestionSigner,type Guard,type SuggestionSettings} from './manual-reporter-suggestions.mjs';
import {createReporterMembers,selectedFields} from './manual-reporter-members.mjs';

const stale=():never=>failP2016('VERSION_CONFLICT',409);
const unavailable=():never=>failP2016('ACTION_FAILED',503);
function reference(value:unknown){
  if(typeof value!=='string'||!/^[\w-]{43}$/u.test(value))failP2016();
  return value;
}
export function parseReporterChoice(input:unknown):ReporterDirectoryChoice{
  const v=exactP2016(input,['directory_version','department_ref','person_ref','relationship_ref']);
  return {directory_version:reference(v.directory_version),department_ref:reference(v.department_ref),
    person_ref:reference(v.person_ref),relationship_ref:reference(v.relationship_ref)};
}
type AuthorizedRow={person:string;employee:string;name:string;label:string;version:string};
type Grant=ReturnType<ReturnType<typeof authorityReader>>['grant'];
async function checkRow(pool:PostgresPool,scope:string,grant:Grant,row:AuthorizedRow,department:string,guard:Guard){
  const session=guard(12);
  // Name ambiguity is meaningful only inside the operator's visible set.
  // An employee identifier collision anywhere in the source, on the other
  // hand, makes a single-person detail request unsafe.
  const result=await pool.query<{valid:boolean}>(`SELECT EXISTS(
    SELECT 1 FROM directory.current_snapshot s
    JOIN directory.membership_current r USING(source_scope,snapshot_version)
    JOIN directory.member_current m USING(source_scope,snapshot_version,provider_user_id)
    JOIN directory.department_current d USING(source_scope,snapshot_version,provider_department_id)
    WHERE s.source_scope=$1 AND s.snapshot_version=$3 AND r.provider_user_id=$4 AND r.provider_department_id=$5
      AND m.employee_id=$6 AND m.nickname=$7 AND d.name=$8 AND m.account_status IN ('ACTIVE','UNKNOWN')
      AND NOT EXISTS(SELECT 1 FROM directory.member_current other
        WHERE other.source_scope=$1 AND lower(trim(other.employee_id))=lower(trim($6)) AND other.provider_user_id<>$4)
      AND NOT EXISTS(
        SELECT 1 FROM directory.membership_current rel
        JOIN directory.member_current other USING(source_scope,snapshot_version,provider_user_id)
        JOIN directory.department_current dep USING(source_scope,snapshot_version,provider_department_id)
        LEFT JOIN jsonb_to_recordset($10::jsonb) allowed(person text,employee text)
          ON (allowed.person,allowed.employee)=(other.provider_user_id,other.employee_id)
        WHERE rel.source_scope=$1 AND rel.snapshot_version=$3 AND other.provider_user_id<>$4
          AND rel.provider_department_id=ANY($9::text[]) AND ($10::jsonb IS NULL OR allowed.person IS NOT NULL)
          AND other.account_status IN ('ACTIVE','UNKNOWN')
          AND (m.sex=ANY($11::text[]) AND other.sex=ANY($11::text[]) AND m.sex<>other.sex) IS NOT TRUE
          AND lower(normalize(dep.name,NFKC))=lower(normalize($8,NFKC))
          AND lower(normalize(other.nickname,NFKC))=lower(normalize($7,NFKC)))
    ) AS valid FROM (${actorSql(session)}) actor`,[scope,grant.principalId,row.version,row.person,department,
    row.employee,row.name,row.label,grant.departmentIds,grant.people?JSON.stringify(grant.people):null,grant.sexCodes??[],...session.values]);
  if(!result.rows[0])failP2016('FORBIDDEN',403);
  return result.rows[0].valid;
}

export function createReporterSelection(settings:SuggestionSettings){
  const {selection,scope}=settings;
  if(!selection)return null;
  const grants=authorityReader(settings),resolve=createReporterMembers(scope,selection);
  return async(pool:PostgresPool,actor:string,input:ReporterDirectoryChoice,guard:Guard,signal:AbortSignal):Promise<ReporterDirectoryDetails>=>{
    try{
      const access=grants(actor),sign=suggestionSigner(settings,actor),grantId=sign('grant',access);
      const authorized=()=>{
        signal.throwIfAborted();
        if(sign('grant',grants(actor))!==grantId)failP2016('FORBIDDEN',403);
      };
      const {directory_version:version}=input;
      const department=access.grant.departmentIds.find(id=>sign('department',version,id)===input.department_ref);
      if(!department)return stale();
      // Restrict to one authorized department and any person allowlist in SQL.
      // HMAC hints are one-way. Match only within that subset, not by a label,
      // never returning extra fields or using an unscoped identity cache.
      const session=guard(5);
      const candidates=await pool.query<AuthorizedRow>(`SELECT visible.* FROM (${actorSql(session)}) actor LEFT JOIN LATERAL (
        SELECT m.provider_user_id AS person,m.employee_id AS employee,m.nickname AS name,
               d.name AS label,s.snapshot_version AS version
        FROM directory.current_snapshot s
        JOIN directory.membership_current r USING(source_scope,snapshot_version)
        JOIN directory.member_current m USING(source_scope,snapshot_version,provider_user_id)
        JOIN directory.department_current d USING(source_scope,snapshot_version,provider_department_id)
        LEFT JOIN jsonb_to_recordset($4::jsonb) allowed(person text,employee text)
          ON (allowed.person,allowed.employee)=(m.provider_user_id,m.employee_id)
        WHERE s.source_scope=$1 AND r.provider_department_id=$3
          AND m.account_status IN ('ACTIVE','UNKNOWN') AND m.nickname IS NOT NULL
          AND ($4::jsonb IS NULL OR allowed.person IS NOT NULL)
        LIMIT 20001) visible ON true`,[scope,actor,department,access.grant.people?JSON.stringify(access.grant.people):null,...session.values]);
      authorized();
      if(!candidates.rows.length)failP2016('FORBIDDEN',403);
      if(candidates.rows.length>20000)return unavailable();
      const first=candidates.rows[0];
      if(!first?.version||sign('snapshot',grantId,first.version)!==version)return stale();
      const match=candidates.rows.find(r=>sign('person',version,r.person,r.employee)===input.person_ref);
      if(!match||sign('relationship',version,match.person,match.employee,department)!==input.relationship_ref)return stale();
      const {name,label}=match;
      if(!name.trim()||!label.trim()||/[\p{Cc}\p{Cf}<>]/u.test(name+label))return unavailable();
      const selected=resolve(match,match.version);
      const check=async()=>{
        // All reads use the common pool directly. No client, transaction or
        // database lock is retained across member or provider waits.
        signal.throwIfAborted();
        const valid=await checkRow(pool,scope,access.grant,match,department,guard);
        authorized();selected.current();
        if(!valid)return stale();
      };
      const base={...input,schema_version:1 as const,display_name:name,department_name:label};
      const unbound:ReporterDirectoryDetails={...base,state:'UNBOUND',verified_at:null,selection_ref:null,
        message_reachability:'UNKNOWN',phone_status:'MANUAL',phone:null,sex:null};
      await check();
      if(!selected.bound)return unbound;
      try{
        await selected.reachability();
        await check();
        let checked=await selected.verify(signal);
        if(!checked){await check();return unbound;}
        const fields=await selectedFields(selection,match,access.grant.selectionFields??[],check,signal);
        if(fields.read){
          await check();
          // Even absent or malformed phones require a final check of the original member.
          checked=await selected.verify(signal);
          if(!checked)failP2016('FORBIDDEN',403);
        }
        await check();
        const message_reachability=await selected.reachability();
        await check();
        const {read,...profile}=fields;
        return {...base,...profile,state:'VERIFIED',verified_at:formatEpochMsToShanghaiLocal(checked),
          message_reachability,selection_ref:sign('selection',version,input.relationship_ref,selected.owner)};
      }catch(error){
        // A failed provider must not turn a revoked request into a retryable result.
        await check();
        throw error;
      }
    }catch(error){
      if(isNonProxyInstance(error,WorkbenchError)||isTransientStorageFailure(error))throw error;
      return unavailable();
    }
  };
}
