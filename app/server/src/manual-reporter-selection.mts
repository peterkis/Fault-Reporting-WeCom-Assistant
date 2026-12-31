import {candidate,checkGeneration} from './manual-reporter-identity.mjs';
import type {ReporterDirectoryChoice,ReporterDirectoryDetails,SavedReporterChoice} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {isNonProxyInstance,isTransientStorageFailure} from './platform/transient-storage-failure.mjs';
import {WorkbenchError} from './p2-006-workbench-query.mjs';
import {exactP2016,failP2016} from './p2-016-domain-contracts.mjs';
import {actorSql,authorityReader,suggestionSigner,type Guard,type SuggestionSettings} from './manual-reporter-suggestions.mjs';
import {candidateGenders,localContact,keepIntakeHint} from './manual-reporter-contacts.mjs';
import {createReporterMembers,selectedFields} from './manual-reporter-members.mjs';

const stale=():never=>failP2016('VERSION_CONFLICT',409);
const unavailable=():never=>failP2016('ACTION_FAILED',503);
function reference(value:unknown){
  if(typeof value!=='string'||!/^[\w-]{43}$/u.test(value))failP2016();
  return value;
}
export function parseReporterChoice(input:unknown):ReporterDirectoryChoice|SavedReporterChoice{
  const keys=['directory_version','department_ref','person_ref','relationship_ref'];
  const v=exactP2016(input,[...keys,'selection_ref'],keys);
  return {directory_version:reference(v.directory_version),department_ref:reference(v.department_ref),
    person_ref:reference(v.person_ref),relationship_ref:reference(v.relationship_ref),
    ...(v.selection_ref===undefined?{}:{selection_ref:reference(v.selection_ref)})};
}
type AuthorizedRow={person:string;employee:string;name:string;label:string;version:string};
type Grant=ReturnType<ReturnType<typeof authorityReader>>['grant'];
async function checkRow(pool:PostgresTransaction,scope:string,grant:Grant,row:AuthorizedRow,department:string,guard:Guard){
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
  async function relation(pool:PostgresTransaction,actor:string,input:ReporterDirectoryChoice|SavedReporterChoice,guard:Guard,signal:AbortSignal){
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
      if(!first?.version)return stale();
      const latest=sign('snapshot',grantId,first.version);
      // Old pages alone can never select a member. A saved choice must prove
      // the exact same operator, original person/employee, relationship and
      // approved application owner before it can be refreshed.
      if(latest!==version&&!('selection_ref' in input))return stale();
      const match=candidates.rows.find(r=>sign('person',version,r.person,r.employee)===input.person_ref);
      if(!match||sign('relationship',version,match.person,match.employee,department)!==input.relationship_ref)return stale();
      const {name,label}=match;
      if(!name.trim()||!label.trim()||/[\p{Cc}\p{Cf}<>]/u.test(name+label))return unavailable();
      return {match,department,access,authorized,latest,sign,version,name,label};
  }
  // These four references identify an authorized relationship, never a WeCom principal.
  async function contact(pool:PostgresTransaction,actor:string,input:ReporterDirectoryChoice,guard:Guard,
    mode:'fill'|'poll'|'draft'|'hint',intake?:{id:string;name:string}){
    if(selection?.settings.contactSource!=='LOCAL_CACHE'||!settings.contactCacheKeyFile||!settings.candidateSexDictionary||'selection_ref' in input)return unavailable();
    const {match,department,access,authorized}=await relation(pool,actor,input,guard,new AbortController().signal);
    const check=async()=>{
      if(!await checkRow(pool,scope,access.grant,match,department,guard))return stale();
      authorized();
    };
    await check();
    const fields=access.grant.selectionFields??[];
    if(mode==='hint'){
      if(intake&&fields.includes('SEX')&&match.name===intake.name){
        await keepIntakeHint(pool,scope,match,intake.id);
        await check();
      }
      return null;
    }
    const result=await localContact(pool,scope,match,settings.contactCacheKeyFile,settings.candidateSexDictionary,fields,mode);
    await check();
    return {...result,display_name:match.name,department_name:match.label,relationship_ref:input.relationship_ref};
  }
  async function locate(pool:PostgresTransaction,actor:string,input:ReporterDirectoryChoice|SavedReporterChoice,guard:Guard,signal:AbortSignal){
    try{
      const {match,department,access,authorized,latest,sign,version,name,label}=await relation(pool,actor,input,guard,signal);
      const native=selection?.identityFile?await candidate(pool,scope,{person:match.person},selection.identityFile,selection.entry,selection.reporterSecret):null;
      if(native&&(native.employee!==match.employee||native.name!==match.name||native.version!==match.version))return stale();
      const selected=resolve(match,match.version,native?.openId);
      const check=async(connection:PostgresTransaction=pool)=>{
        // All reads use the common pool directly. No client, transaction or
        // database lock is retained across member or provider waits.
        signal.throwIfAborted();
        // Waiting on a publication lock can outlive the operator's session.
        if(native&&!await checkGeneration(connection,scope,match.person,native.generation,connection!==pool))return stale();
        const valid=await checkRow(connection,scope,access.grant,match,department,guard);
        authorized();selected.current();
        if(!valid)return stale();
      };
      const relationship=sign('relationship',latest,match.person,match.employee,department);
      const base={directory_version:latest,person_ref:sign('person',latest,match.person,match.employee),
        department_ref:sign('department',latest,department),relationship_ref:relationship,
        schema_version:1 as const,display_name:name,department_name:label};
      const unbound:ReporterDirectoryDetails={...base,state:'UNBOUND',verified_at:null,selection_ref:null,
        message_reachability:'UNKNOWN',phone_status:'MANUAL',phone:null,sex:null};
      await check();
      if(!selected.bound){
        if('selection_ref' in input)return stale();
        return {bound:false as const,unbound};
      }
      const issued=(snapshot:string,relation:string)=>sign('selected-target/2',snapshot,relation,
        selected.owner,selected.openId,selected.authority.mappingConfigHash,access.revision,access.grant.selectionFields??[],
        selection?.settings.contactSource==='PROVIDER_DETAIL',selection?.settings.sexDictionary??null,...(native?[native.generation]:[]));
      if('selection_ref' in input&&input.selection_ref!==issued(version,input.relationship_ref))return stale();
      return {bound:true as const,unbound,base,selected,access,check,sign,match,department,native,
        current:()=>{authorized();selected.current();},
        selection_ref:issued(latest,relationship)};
    }catch(error){
      if(isNonProxyInstance(error,WorkbenchError)||isTransientStorageFailure(error))throw error;
      return unavailable();
    }
  }
  async function locateSaved(pool:PostgresTransaction,actor:string,input:SavedReporterChoice,guard:Guard){
    const saved=parseReporterChoice(input);
    if(!('selection_ref' in saved))return stale();
    const found=await locate(pool,actor,saved,guard,new AbortController().signal);
    if(!found.bound||!selection)return stale();
    return found;
  }
  async function authorizeRecent(pool:PostgresTransaction,actor:string,input:SavedReporterChoice,guard:Guard){
    const {selected,match,current,check}=await locateSaved(pool,actor,input,guard);
    if(!selection)return stale();
    return {scope,member:selected.member,openId:selected.openId,authority:selected.authority,version:match.version,current,check,
      botId:selection.entry.botId,legacy:selection.mapping.resolveOpenUserId(selected.openId),
      originalPerson:(operator:string,version:string)=>suggestionSigner(settings,operator)('person',version,match.person,match.employee)};
  }
  async function authorizeSaved(pool:PostgresTransaction,actor:string,input:SavedReporterChoice,guard:Guard){
    const found=await locateSaved(pool,actor,input,guard);
    if(!selection)return stale();
    const fields=found.access.grant.selectionFields??[];
    return {owner_hash:found.selected.owner,phone_allowed:selection.settings.contactSource==='PROVIDER_DETAIL'&&fields.includes('PHONE'),
      sex_allowed:Boolean(selection.settings.sexDictionary)&&fields.includes('SEX')};
  }
  async function observe(pool:PostgresPool,actor:string,input:ReporterDirectoryChoice|SavedReporterChoice,guard:Guard,signal:AbortSignal){
      const found=await locate(pool,actor,input,guard,signal);
      if(!found.bound)return {details:found.unbound,verified:false as const};
      const {check,selected,access,match,base,selection_ref,sign,department}=found;
      if(!selection)return unavailable();
      try{
        await selected.reachability();
        await check();
        let checked=await selected.verify(signal);
        if(!checked){await check();return {details:found.unbound,verified:false as const};}
        const fields=await selectedFields(selection,match,access.grant.selectionFields??[],()=>check(),signal);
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
        // No unrelated snapshot or clock in the contact comparison. The
        // original target itself was checked independently, above.
        const contact_version=sign('selected-contact/1',match.person,match.employee,department,selected.owner,
          match.label,profile.phone_status,profile.phone);
        const details={...base,...profile,state:'VERIFIED' as const,verified_at:formatEpochMsToShanghaiLocal(checked),
          message_reachability,selection_ref,contact_version};
        const validUntil=Math.min(Number(checked)+300_000,access.expires,selected.expires);
        const recheck=async(tx:PostgresTransaction)=>{
          // The target resolver is local-only. No provider or SDK call inside
          // the command transaction, including after a receipt lock wait.
          await check(tx);
          if(await selected.reachability()!==message_reachability)return stale();
          found.current();
          if(Date.now()>=validUntil)return stale();
        };
        // Only a fresh verified admission may take this snapshot. The browser's
        // choice and the identity proof do not themselves authorize any field.
        const captureSex=async(tx:PostgresTransaction,intakeId:string)=>{
          if(!settings.contactCacheKeyFile)return details.sex;
          if(!settings.candidateSexDictionary||!access.grant.selectionFields?.includes('SEX'))return null;
          await check(tx);
          let sex:'MALE'|'FEMALE'|null=null;
          await tx.query('SAVEPOINT verified_optional_sex');
          try{
            const cached=await candidateGenders(tx,scope,match.version,[match.person],
              settings.contactCacheKeyFile,settings.candidateSexDictionary);
            sex=cached.get(match.person)??null;
            if(!sex)await keepIntakeHint(tx,scope,match,intakeId);
          }catch{
            await tx.query('ROLLBACK TO SAVEPOINT verified_optional_sex');
            sex=null;
          }
          await tx.query('RELEASE SAVEPOINT verified_optional_sex');
          await check(tx);
          return sex;
        };
        return {details,captureSex,identity:found.native,verified:true as const,member:selected.member,method:selected.method,openId:selected.openId,
          authority:selected.authority,snapshot:match.version,scope,checked,validUntil,recheck};
      }catch(error){
        // A failed provider must not turn a revoked request into a retryable result.
        await check();
        if(isNonProxyInstance(error,WorkbenchError)||isTransientStorageFailure(error))throw error;
        return unavailable();
      }
  }
  async function prepare(pool:PostgresPool,actor:string,input:SavedReporterChoice,guard:Guard,signal:AbortSignal){
    if(!selection?.settings.admissionEnabled)failP2016('DISABLED',503);
    const observation=await observe(pool,actor,input,guard,signal);
    if(!observation.verified)return stale();
    return observation;
  }
  const select=async(pool:PostgresPool,actor:string,input:ReporterDirectoryChoice|SavedReporterChoice,
    guard:Guard,signal:AbortSignal):Promise<ReporterDirectoryDetails>=>(await observe(pool,actor,input,guard,signal)).details;
  return Object.assign(select,{prepare,authorizeSaved,authorizeRecent,contact});
}
export type DirectorySelectionService=NonNullable<ReturnType<typeof createReporterSelection>>;
export type DirectoryObservation=Awaited<ReturnType<DirectorySelectionService['prepare']>>;
