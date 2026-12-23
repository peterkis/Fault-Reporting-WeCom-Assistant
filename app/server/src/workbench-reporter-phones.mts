import type {ReporterDirectoryPort,ReporterDirectoryResult} from '../../../contracts/p2_015_contracts.js';
import {readWeComResponse,type WeComAccessTokenProvider} from './p2-g2-wecom-oauth-provider.mjs';
import type {ReporterPhones,WorkbenchReporterProfileScope} from './human-workbench-configuration.mjs';
import type {H5ProfileMemberIdentity} from './yxx-h5-v2-profile-enricher.mjs';
import {applicationMemberId,createApplicationMemberVerifier} from './wecom-application-member.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import type {DirectoryMember,DirectorySnapshot} from './p2-007-staff-directory-contracts.mjs';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';

const deferred:ReporterDirectoryResult={status:'DEFERRED',snapshot:{}};
const employeeNamespace='THIRD_STAFF_EMPLOYEE_ID';
const validEmployee=(id:unknown):id is string=>typeof id==='string'&&/^[a-zA-Z0-9_.@-]{1,64}$/u.test(id)&&id!=='@all';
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

export function createReporterPhoneDirectory({scope,phones,keyProvider,accessTokenProvider,fetchImpl=fetch}:{
 scope:Pick<WorkbenchReporterProfileScope,'corpId'|'agentId'>;phones:ReporterPhones;keyProvider:()=>string;
 accessTokenProvider:WeComAccessTokenProvider;fetchImpl?:typeof fetch;
}){
 const provider=createThirdPartyStaffDirectoryAdapter({keyProvider,fetchImpl,timeoutMs:5000,uidResolver:{
  async resolveQueryUid({source_namespace,source_identity_ref}){
   return source_namespace===employeeNamespace&&validEmployee(source_identity_ref)
    ?{status:'RESOLVED',uid:source_identity_ref,method:employeeNamespace}
    :{status:'DEFERRED',reason_code:'UID_NAMESPACE_UNSUPPORTED'};
  },
 }});
 const verify=createApplicationMemberVerifier({accessTokenProvider,fetchImpl});
 let tree:DirectorySnapshot|null=null,expires=0,closed=false,active:AbortController|null=null;
 const verifyCurrentMember=Object.assign((identity:H5ProfileMemberIdentity)=>!closed&&identity.namespace==='APP_OPEN_USERID'
  &&identity.corpId===scope.corpId&&identity.appId===scope.agentId&&applicationMemberId(identity.memberId),{localOnly:true as const});

 async function lookup(openId:string,signal:AbortSignal){
  const first=await verify(openId,signal);
  if(!first?.displayName)return null;
  if(!tree||Date.now()>=expires){
   const next=await provider.syncOrganizationTree({root_ref:phones.rootRef,signal});
   signal.throwIfAborted();tree=next;expires=Date.now()+300_000;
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
  if(!row||!eligible(row))return null;
  const result=await provider.getPersonProfile({source_identity:{namespace:employeeNamespace,value:row.employee_id},expected_member:row,signal});
  if(result.status!=='RESOLVED'){tree=null;return null;}
  const detail=result.profile,mobile=detail.phone;
  if(!mobile||mobile!==row.phone||!/^(?:\+?86)?1[3-9]\d{9}$/u.test(mobile)||detail.display_name!==first.displayName)return null;
  const current=await verify(openId,signal);signal.throwIfAborted();
  if(!current||current.openUserId!==openId||current.displayName!==first.displayName)return null;
  return {mobile,displayName:current.displayName,checkedAt:formatEpochMsToShanghaiLocal(current.checkedEpochMs)};
 }

 function read(openId:string,parent?:AbortSignal){
  if(closed||active||!applicationMemberId(openId)||parent?.aborted)return Promise.resolve(null);
  const controller=new AbortController();active=controller;
  const timer=setTimeout(()=>controller.abort(),10000);
  const abort=()=>controller.abort();
  parent?.addEventListener('abort',abort,{once:true});
  // Do not release the actual provider slot on timeout.
  const operation=lookup(openId,controller.signal).catch(()=>null).finally(()=>{
   clearTimeout(timer);parent?.removeEventListener('abort',abort);active=null;
  });
  return Promise.race([operation,new Promise<null>(resolve=>controller.signal.addEventListener('abort',()=>resolve(null),{once:true}))]);
 }
 const directoryPort:ReporterDirectoryPort={async resolve(input){
  if(input.source!=='THIRD_PARTY_STAFF_DIRECTORY'||input.source_provider!=='YIXIAOXIU_WEB'||
     input.source_namespace!=='APP_OPEN_USERID'||!applicationMemberId(input.reporter_external_id))return deferred;
  const phone=await read(input.reporter_external_id);
  if(!phone)return deferred;
  return {status:'RESOLVED',snapshot:{source:'THIRD_PARTY_STAFF_DIRECTORY',version:'h5-verified-mobile/1',
   contact:{name:null,mobile:phone.mobile},memberships:[],fetched_at:phone.checkedAt}};
 }};
 return {directoryPort,verifyCurrentMember,phoneScope:scope,read,close(){closed=true;active?.abort();tree=null;provider.close();}};
}
