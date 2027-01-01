import {readFileSync,statSync} from 'node:fs';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
import type {MemberEntry,ReporterSelectionSettings} from './human-workbench-configuration.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import {failP2016} from './p2-016-domain-contracts.mjs';
import {type createYxxDelegatedIdentityMapping,yxxIdentityConfigHash} from './p2-g2-yixiaoxiu-delegated-identity.mjs';
import {applicationMemberId,type ApplicationMemberVerifier} from './wecom-application-member.mjs';
import {reporterVerificationAuthority} from './workbench-reporter-verification.mjs';
import {inspectAppTarget,normalizeAppNotificationOptions} from './workbench-app-notification-target.mjs';
import {applicationMemberBinding} from './yxx-application-member-auth.mjs';
import type {YxxMemberScope} from './yxx-self-service-authorization.mjs';
import {employeeNamespace,reporterEmployeeResolver} from './workbench-reporter-phones.mjs';
import {normalizeReporterSex} from './reporter-directory-fields.mjs';

export interface ReporterSelectionRuntime {
  identityFile?:string;
  settings:ReporterSelectionSettings;
  entry:MemberEntry;
  mapping:Awaited<ReturnType<typeof createYxxDelegatedIdentityMapping>>;
  verifyMember:ApplicationMemberVerifier;
  notifications:TicketAppNotificationOptions;
  reporterSecret:string;
  detailKey:()=>string|undefined;
  fetchImpl:typeof fetch;
}
type Binding={employee:string;openId:string;legacy:string|null;active:boolean};
type Links={stamp:string;version:string;expires:string;bindings:Map<string,Binding>;byOpenId:Map<string,string>};
type SelectedRow={person:string;employee:string;name:string};
const unavailable=():never=>failP2016('ACTION_FAILED',503);
const conflict=():never=>failP2016('VERSION_CONFLICT',409);
function record(value:unknown,fields:string[]){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length
    ||!fields.every(field=>Object.hasOwn(value,field)))return unavailable();
  return value as Record<string,unknown>;
}
function identifier(value:unknown):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=256&&value.isWellFormed()
    &&value.trim()===value&&!/[\p{Cc}\p{Cf}]/u.test(value);
}

// The approved directory-to-member correspondence is a separate authority.
// No name search, department, employee number or notification address creates it.
// The controlled file authorizes the mode. A directory candidate still requires
// live member verification. No positive verdict is reused across selections.
export function createReporterMembers(scope:string,runtime:ReporterSelectionRuntime){
  const {settings,entry,mapping,verifyMember,reporterSecret}=runtime;
  const notifications=normalizeAppNotificationOptions(runtime.notifications);
  if(!notifications||!entry.enabled||!['VERIFIED_APP_OPENID','VERIFIED_DELEGATED_MAPPING'].includes(entry.identityMode)
    ||!entry.proofKind||!entry.proofRef||mapping.configHash!==yxxIdentityConfigHash(entry))return unavailable();
  const authority=reporterVerificationAuthority({mappingConfigHash:mapping.configHash,mappingProofRef:entry.proofRef,
    proofKind:entry.proofKind,validationProfile:entry.validationProfile});
  const target=notifications.authority;
  if(target.sourceCorpScope!==entry.corpId||target.sourceAppScope!==entry.agentId||target.mappingConfigHash!==mapping.configHash
    ||target.mappingProofRef!==entry.proofRef||target.proofKind!==entry.proofKind||target.validationProfile!==entry.validationProfile)return unavailable();
  const file=settings.bindingsFile;
  let cached:Links|undefined;
  const retry=new Map<string,number>();
  function backoff(owner:string,delay:number){
    if(retry.size>=512)retry.delete(retry.keys().next().value??'');
    retry.set(owner,Date.now()+delay);
  }
  function stamp(){
    const s=statSync(file,{bigint:true});
    if(!s.isFile()||s.size>4194304n)return unavailable();
    return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join('/');
  }
  function links(){
    const initial=stamp();
    if(!cached||cached.stamp!==initial){
      const data=record(JSON.parse(readFileSync(file,'utf8')),['schemaVersion','scope','snapshotVersion','mappingConfigHash',
        'mappingProofRef','proofKind','validUntilEpochMs','bindings']);
      if(data.schemaVersion!==1||data.scope!==scope||data.mappingConfigHash!==authority.mappingConfigHash
        ||data.mappingProofRef!==authority.mappingProofRef||data.proofKind!==authority.proofKind
        ||typeof data.snapshotVersion!=='string'||!/^[a-f0-9]{64}$/u.test(data.snapshotVersion)
        ||typeof data.validUntilEpochMs!=='string'||!/^\d{13}$/u.test(data.validUntilEpochMs)
        ||!Array.isArray(data.bindings)||data.bindings.length>20000)return unavailable();
      const bindings=new Map<string,Binding>(),employees=new Set<string>(),targets=new Map<string,string>();
      for(const raw of data.bindings){
        const item=record(raw,['person','employee','openUserId','memberUserId','employment','bindingState']);
        const {person,employee,openUserId,memberUserId,employment,bindingState}=item;
        if(!identifier(person)||!identifier(employee)||!applicationMemberId(openUserId)
          ||(memberUserId!==null&&!applicationMemberId(memberUserId))
          ||!(employment==='ACTIVE'||employment==='INACTIVE'||employment==='UNKNOWN')
          ||!(bindingState==='VERIFIED'||bindingState==='REVOKED'||bindingState==='UNKNOWN')
          ||bindings.has(person)||employees.has(employee.toLowerCase())||targets.has(openUserId))return unavailable();
        // A delegated ID must be the exact result of the official conversion.
        // Only the confirmed application-member mode admits an application-only identity.
        if(mapping.resolveOpenUserId(openUserId)!==memberUserId
          ||(memberUserId===null&&entry.identityMode!=='VERIFIED_APP_OPENID'))return unavailable();
        employees.add(employee.toLowerCase());targets.set(openUserId,person);
        bindings.set(person,{employee,openId:openUserId,legacy:memberUserId,active:employment==='ACTIVE'&&bindingState==='VERIFIED'});
      }
      if(stamp()!==initial)return unavailable();
      cached={stamp:initial,version:data.snapshotVersion,expires:data.validUntilEpochMs,bindings,byOpenId:targets};
    }
    if(Number(cached.expires)<=Date.now())return unavailable();
    return cached;
  }

  function selected(row:SelectedRow,version:string,native?:string){

    const approved=links();
    // Automatic admission requires an explicitly approved native-only policy.
    // Never allow directory data to override a static approval or revocation.
    if(runtime.identityFile&&(entry.identityMode!=='VERIFIED_APP_OPENID'||approved.bindings.size))return unavailable();
    if(!runtime.identityFile&&approved.version!==version)return conflict();
    if(native&&(!runtime.identityFile||mapping.resolveOpenUserId(native)!==null))return conflict();
    const binding=native?{employee:row.employee,openId:native,legacy:null,active:true}:approved.bindings.get(row.person);
    if(binding&&binding.employee!==row.employee)return conflict();
    const current=()=>{
      if(links()!==approved)failP2016('FORBIDDEN',403);
    };
    if(!binding?.active)return {bound:false as const,current};
    const {openId,legacy}=binding;
    const owner=applicationMemberBinding(reporterSecret,entry,openId,legacy);
    const member:YxxMemberScope={scopeHash:owner as YxxMemberScope['scopeHash'],sourceCorpScope:entry.corpId,
      sourceAppScope:entry.agentId,proofRef:authority.mappingProofRef};
    async function reachability(){
      const result=await inspectAppTarget({source_kind:'VERIFIED_MANUAL_REPORT',scope:member,
        binding_proof_ref:member.proofRef,...(native?{manualDirectory:{scope,openId:native}}:{})},approved.expires,notifications);
      if(native&&(!result||!result.target))return 'UNREACHABLE' as const;
      if(!result)return unavailable();
      if(result.target){
        if(result.target.target_id!==(legacy??openId))return conflict();
        return 'REACHABLE' as const;
      }
      if(result.reason==='REVOKED')failP2016('FORBIDDEN',403);
      if(result.reason==='SCOPE_MISMATCH'||result.reason==='STALE')return conflict();
      // A missing manual delivery route does not invalidate a verified owner.
      return result.reason==='UNREACHABLE'?'UNREACHABLE' as const:'UNKNOWN' as const;
    }
    async function verify(signal:AbortSignal){
      const from=Date.now();
      if(native&&(retry.get(owner)??0)>from)return null;
      const verified=await verifyMember(openId,signal).catch(error=>{
        if(native&&!signal.aborted)backoff(owner,10_000);
        throw error;
      });
      signal.throwIfAborted();current();
      if(!verified){
        if(native)backoff(owner,60_000);
        return null;
      }
      if(native)retry.delete(owner);
      if(verified.openUserId!==openId||verified.displayName!==row.name)return conflict();
      if(!/^\d{13}$/u.test(verified.checkedEpochMs)||Number(verified.checkedEpochMs)<from
        ||Number(verified.checkedEpochMs)>Date.now())return unavailable();
      return verified.checkedEpochMs;
    }
    return {bound:true as const,current,owner,reachability,verify,member,openId,authority,
      method:legacy===null?'VERIFIED_APP_OPENID' as const:'VERIFIED_DELEGATED_MAPPING' as const,expires:Number(approved.expires)};
  }
  // Member reads start with OAuth, never a staff search grant or an address
  // supplied by the browser. Keep the operator's historical person proof for
  // comparison, even after a department or a phone number changes.
  function retained(openId:string,dynamic?:{person:string;employee:string;version:string;openId:string;generation:string;name:string}){
    if(runtime.identityFile){
      const approved=links();
      if(!dynamic||dynamic.openId!==openId||entry.identityMode!=='VERIFIED_APP_OPENID'||approved.bindings.size||mapping.resolveOpenUserId(openId)!==null)return null;
      return {...dynamic,legacy:null,current:()=>links()===approved};
    }
    const approved=links(),person=approved.byOpenId.get(openId);
    if(!person)return null;
    const row=approved.bindings.get(person);
    if(!row?.active)return null;
    return {person,employee:row.employee,legacy:row.legacy,version:approved.version,generation:null,name:null,
      current:()=>links()===approved};
  }
  return Object.assign(selected,{retained});
}

export async function selectedFields(runtime:ReporterSelectionRuntime,row:SelectedRow,fields:readonly string[],
  check:()=>Promise<void>,signal:AbortSignal){
  const mobile=runtime.settings.contactSource==='PROVIDER_DETAIL'&&fields.includes('PHONE');
  const dictionary=fields.includes('SEX')?runtime.settings.sexDictionary:undefined;
  const denied={phone_status:'NOT_AUTHORIZED' as const,phone:null};
  if(!mobile&&!dictionary)return {...denied,sex:null,read:false};
  // Query exactly the approved employee ID using the existing explicit UID
  // resolver. No organization tree or per-name conversion on this path.
  const adapter=createThirdPartyStaffDirectoryAdapter({keyProvider:runtime.detailKey,fetchImpl:runtime.fetchImpl,
    uidResolver:reporterEmployeeResolver,reporterFields:{mobile,sex:Boolean(dictionary)},timeoutMs:5000,
    beforeRequest:check});
  try{
    const detail=await adapter.getPersonProfile({source_identity:{namespace:employeeNamespace,value:row.employee},signal,
      expected_member:{provider_user_id:row.person,employee_id:row.employee,nickname:row.name,phone:null,provider_wecom_id:null}});
    signal.throwIfAborted();
    if(detail.status==='AMBIGUOUS')return conflict();
    if(detail.status!=='RESOLVED')return unavailable();
    const contact=!mobile?denied:detail.profile.phone?{phone_status:'AVAILABLE' as const,phone:detail.profile.phone}
      :{phone_status:'MANUAL' as const,phone:null};
    return {...contact,sex:normalizeReporterSex(detail.profile.sex,dictionary),read:true};
  }finally{adapter.close();}
}
