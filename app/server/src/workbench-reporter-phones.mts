import type {SharedReporterFields} from './manual-reporter-contacts.mjs';
import type {ReporterDirectoryPort,ReporterDirectoryResult} from '../../../contracts/p2_015_contracts.js';
import {readWeComResponse,type WeComAccessTokenProvider} from './p2-g2-wecom-oauth-provider.mjs';
import type {ReporterPhones,WorkbenchReporterProfileScope} from './human-workbench-configuration.mjs';
import type {H5ProfileMemberIdentity} from './yxx-h5-v2-profile-enricher.mjs';
import {applicationMemberId,createApplicationMemberVerifier} from './wecom-application-member.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import type {DirectoryMember,DirectorySnapshot,UidResolver} from './p2-007-staff-directory-contracts.mjs';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {normalizeReporterSex,validReporterSexDictionary,type ReporterSexDictionary} from './reporter-directory-fields.mjs';

const deferred:ReporterDirectoryResult={status:'DEFERRED',snapshot:{}};
export const employeeNamespace='THIRD_STAFF_EMPLOYEE_ID';
const validEmployee=(id:unknown):id is string=>typeof id==='string'&&/^[a-zA-Z0-9_.@-]{1,64}$/u.test(id)&&id!=='@all';
export const reporterEmployeeResolver:UidResolver=Object.freeze({
 async resolveQueryUid({source_namespace,source_identity_ref}:Parameters<UidResolver['resolveQueryUid']>[0]){
  return source_namespace===employeeNamespace&&validEmployee(source_identity_ref)
   ?{status:'RESOLVED' as const,uid:source_identity_ref,method:employeeNamespace}
   :{status:'DEFERRED' as const,reason_code:'UID_NAMESPACE_UNSUPPORTED'};
 },
});
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);

// A name only limits which candidates are submitted for conversion. Even one
// candidate must produce exactly the signed, case-sensitive application ID.
export async function convertedMember(candidates:DirectoryMember[],openId:string,tokenProvider:WeComAccessTokenProvider,fetchImpl:typeof fetch,signal:AbortSignal){
 if(!candidates.length)return null;
 const token=await tokenProvider({signal});signal.throwIfAborted();
 if(typeof token!=='string'||!token||token.length>4096)return null;
 const url=new URL('https://qyapi.weixin.qq.com/cgi-bin/batch/userid_to_openuserid');
 url.searchParams.set('access_token',token);
 const seen=new Set<string>();
 let match:DirectoryMember|undefined;
 for(let offset=0;offset<candidates.length;offset+=32){
  const batch=candidates.slice(offset,offset+32);
  const pending=new Map(batch.map(row=>[row.employee_id.toLowerCase(),row]));
  const response=await fetchImpl(url,{method:'POST',redirect:'error',signal,headers:{'content-type':'application/json'},
   body:JSON.stringify({userid_list:batch.map(row=>row.employee_id)})});
  const value=await readWeComResponse(response,signal);signal.throwIfAborted();
  if(!record(value))return null;
  if(value.errcode!==0){
   if(value.errcode===40014||value.errcode===42001)tokenProvider.invalidate?.(token);
   return null;
  }
  const invalid=value.invalid_userid_list??[];
  if(!Array.isArray(value.open_userid_list)||!Array.isArray(invalid))return null;
  for(const entry of value.open_userid_list){
   if(!record(entry)||!validEmployee(entry.userid)||!applicationMemberId(entry.open_userid)||seen.has(entry.open_userid))return null;
   const key=entry.userid.toLowerCase(),row=pending.get(key);
   if(!row)return null;
   pending.delete(key);seen.add(entry.open_userid);
   if(entry.open_userid===openId)match=row;
  }
  for(const id of invalid)if(!validEmployee(id)||!pending.delete(id.toLowerCase()))return null;
  if(pending.size)return null;
 }
 return match??null;
}

export function createReporterPhoneDirectory({scope,phones,sex,authorize,keyProvider,accessTokenProvider,sharedFields,fetchImpl=fetch}:{
 sharedFields?:()=>SharedReporterFields|undefined;
 scope:Pick<WorkbenchReporterProfileScope,'corpId'|'agentId'>;phones?:ReporterPhones;keyProvider:()=>string;
 /** Trusted server grants. No dictionary or root is supplied by a client. */
 sex?:{rootRef:string;dictionary:ReporterSexDictionary};
 authorize?:(identity:Readonly<H5ProfileMemberIdentity>)=>boolean;
 accessTokenProvider:WeComAccessTokenProvider;fetchImpl?:typeof fetch;
}){
 const rootRef=phones?.rootRef??sex?.rootRef;
 if(phones&&sex&&phones.rootRef!==sex.rootRef)throw new Error('REPORTER_DIRECTORY_SCOPE_CONFLICT');
 const dictionary=validReporterSexDictionary(sex?.dictionary)
  ?Object.freeze({male:sex.dictionary.male,female:sex.dictionary.female}):null;
 const mobileEnabled=Boolean(phones?.rootRef);
 const provider=createThirdPartyStaffDirectoryAdapter({keyProvider,fetchImpl,timeoutMs:5000,
  reporterFields:{mobile:mobileEnabled,sex:dictionary!==null},uidResolver:reporterEmployeeResolver});
 const verify=createApplicationMemberVerifier({accessTokenProvider,fetchImpl});
 let tree:DirectorySnapshot|null=null,expires=0,closed=false,active:AbortController|null=null;
 const verifyCurrentMember=Object.assign((identity:H5ProfileMemberIdentity)=>!closed&&identity.namespace==='APP_OPEN_USERID'
  &&identity.corpId===scope.corpId&&identity.appId===scope.agentId&&applicationMemberId(identity.memberId),{localOnly:true as const});

 async function lookup(openId:string,signal:AbortSignal,allowed:()=>boolean){
  if(!rootRef?.trim()||(!mobileEnabled&&!dictionary)||!allowed())return null;
  const first=await verify(openId,signal);
  if(!first?.displayName||!allowed())return null;
  if(!tree||Date.now()>=expires){
   const next=await provider.syncOrganizationTree({root_ref:rootRef,signal});
   signal.throwIfAborted();if(!allowed())return null;tree=next;expires=Date.now()+300_000;
  }
  const members=tree.members;
  const direct=members.filter(row=>row.provider_wecom_id===openId);
  if(direct.length>1)return null;
  const counts=new Map<string,number>();
  for(const row of members){
   const key=row.employee_id.toLowerCase();
   counts.set(key,(counts.get(key)??0)+1);
  }
  const eligible=(row:DirectoryMember)=>row.nickname===first.displayName&&validEmployee(row.employee_id)&&counts.get(row.employee_id.toLowerCase())===1;
  // A conflicting exact match must not fall through to another person.
  const row=direct[0]??await convertedMember(members.filter(eligible),openId,accessTokenProvider,fetchImpl,signal);
  if(!row||!eligible(row)||!allowed())return null;
  const shared=dictionary?sharedFields?.():undefined;
  if(shared){
   const cached=await shared.read(row);
   signal.throwIfAborted();
   if(!allowed())return null;
   // A changed callback is not a change of identity. Return only the
   // independently confirmed field while telephone observations disagree.
   if(cached){
    const current=await verify(openId,signal);
    if(!current||current.openUserId!==openId||current.displayName!==first.displayName||!allowed())return null;
    const checked=await shared.read(row);
    signal.throwIfAborted();
    if(!checked||!allowed()||checked.sex!==cached.sex)return null;
    return {mobile:mobileEnabled&&checked.phone===cached.phone&&checked.phone===row.phone?checked.phone:null,sex:checked.sex,displayName:current.displayName,
     checkedEpochMs:current.checkedEpochMs,checkedAt:formatEpochMsToShanghaiLocal(current.checkedEpochMs)};
   }
  }
  const result=await provider.getPersonProfile({source_identity:{namespace:employeeNamespace,value:row.employee_id},expected_member:row,signal})
   .catch(async(error:unknown)=>{
    if(shared&&allowed()&&!signal.aborted)await shared.record(row,{kind:'failure'});
    throw error;
   });
  if(result.status!=='RESOLVED'){
   if(shared&&allowed()&&!signal.aborted)await shared.record(row,{kind:result.status==='AMBIGUOUS'&&result.mismatches.some(field=>field!=='phone')?'conflict':'failure'});
   tree=null;return null;
  }
  const detail=result.profile;
  if(detail.display_name!==first.displayName||!allowed())return null;
  // A missing phone is not a failed identity check. Always revalidate after
  // the detail request, including responses with neither optional field.
  const current=await verify(openId,signal);signal.throwIfAborted();
  if(!current||current.openUserId!==openId||current.displayName!==first.displayName||!allowed())return null;
  if(shared){
   await shared.record(row,{kind:'detail',raw:detail.sex});
   signal.throwIfAborted();if(!allowed())return null;
  }
  const mobile=mobileEnabled&&detail.phone===row.phone?detail.phone:null;
  return {mobile,sex:normalizeReporterSex(detail.sex,dictionary),displayName:current.displayName,
   checkedEpochMs:current.checkedEpochMs,checkedAt:formatEpochMsToShanghaiLocal(current.checkedEpochMs)};
 }

 function readFields(identity:H5ProfileMemberIdentity,parent?:AbortSignal){
  if(closed||active||!verifyCurrentMember(identity)||parent?.aborted)return Promise.resolve(null);
  const subject=Object.freeze({...identity});
  const allowed=()=>verifyCurrentMember(subject)&&verifyCurrentMember(identity)&&identity.memberId===subject.memberId
   &&(!authorize||authorize(subject)===true);
  const controller=new AbortController();active=controller;
  const timer=setTimeout(()=>controller.abort(),10000);
  const abort=()=>controller.abort();
  parent?.addEventListener('abort',abort,{once:true});
  // Do not release the actual provider slot on timeout.
  const operation=lookup(subject.memberId,controller.signal,allowed).catch(()=>null).finally(()=>{
   clearTimeout(timer);parent?.removeEventListener('abort',abort);active=null;
  });
  return Promise.race([operation,new Promise<null>(resolve=>controller.signal.addEventListener('abort',()=>resolve(null),{once:true}))]);
 }
 // Existing H5 and Bot paths are phone-only. Do not change their receipt
 // versions or implicitly attach the new field to a retained journey.
 async function read(openId:string,parent?:AbortSignal){
  if(!mobileEnabled)return null;
  const fields=await readFields({memberId:openId,corpId:scope.corpId,appId:scope.agentId,namespace:'APP_OPEN_USERID'},parent);
  return fields?.mobile?{mobile:fields.mobile,displayName:fields.displayName,checkedAt:fields.checkedAt}:null;
 }
 const directoryPort:ReporterDirectoryPort={async resolve(input){
  if(input.source!=='THIRD_PARTY_STAFF_DIRECTORY'||input.source_provider!=='YIXIAOXIU_WEB'||
     (input.source_corp_scope!==undefined&&input.source_corp_scope!==scope.corpId)||
     (input.source_app_scope!==undefined&&input.source_app_scope!==scope.agentId)||
     input.source_namespace!=='APP_OPEN_USERID'||!applicationMemberId(input.reporter_external_id))return deferred;
  const phone=await read(input.reporter_external_id);
  if(!phone)return deferred;
  return {status:'RESOLVED',snapshot:{source:'THIRD_PARTY_STAFF_DIRECTORY',version:'h5-verified-mobile/1',
   contact:{name:null,mobile:phone.mobile},memberships:[],fetched_at:phone.checkedAt}};
 }};
 return {directoryPort,verifyCurrentMember,phoneScope:scope,readFields,read,close(){closed=true;active?.abort();tree=null;provider.close();}};
}
