import type {WeComAccessTokenProvider} from './p2-g2-wecom-oauth-provider.mjs';
import {createReporterDirectoryPort,reporterIdentityHash} from './p2-015-contact-journey.mjs';
import {convertWorkbenchBotUserId} from './human-workbench-bot-member-admission.mjs';
import {createApplicationMemberVerifier,applicationMemberId} from './wecom-application-member.mjs';
import {assertEpochMsString,formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import type {createReporterPhoneDirectory} from './workbench-reporter-phones.mjs';
import {botReporterFields,type BotIntakeDirectory} from './bot-reporter-sex.mjs';
import {hmacIdentity} from './p2-015-domain-contracts.mjs';
import {applicationRecipientProof} from './yxx-application-member-auth.mjs';
export interface ReporterApplicationScope {corpId:string;agentId:string;scopeSecret:string}

/** Worker-only display material. No delivery permission or staff principal is created. */
export function createWorkbenchReporterDirectory({botId,identityHmacKey,accessTokenProvider,fetchImpl=fetch,applicationScope,readBotPhone,readBotFields,botReporterSexSinceEpochMs}:{
 readBotPhone?:(id:string,signal:AbortSignal)=>Promise<{displayName:string;mobile:string}|null>;
 readBotFields?:ReturnType<typeof createReporterPhoneDirectory>['readFields'];botReporterSexSinceEpochMs?:string;
 botId:string;identityHmacKey:string;accessTokenProvider:WeComAccessTokenProvider;fetchImpl?:typeof fetch;applicationScope?:ReporterApplicationScope
}):BotIntakeDirectory{
 if(!botId||botId.length>128||identityHmacKey.length<16||typeof accessTokenProvider!=='function')throw Error('WORKBENCH_REPORTER_DIRECTORY_CONFIG_INVALID');
 if(applicationScope&&(!applicationScope.corpId||!applicationScope.agentId||applicationScope.scopeSecret.length<32))throw Error('WORKBENCH_REPORTER_DIRECTORY_CONFIG_INVALID');
 const member=createApplicationMemberVerifier({accessTokenProvider,fetchImpl});
 const convert=async(sender:string,signal:AbortSignal)=>{
  const token=await accessTokenProvider({signal});signal.throwIfAborted();
  if(typeof token!=='string'||!token||token.length>4096)throw Error('WORKBENCH_REPORTER_TOKEN_UNAVAILABLE');
  return convertWorkbenchBotUserId({sender,token,accessTokenProvider,fetchImpl,signal});
 };
 const port=createReporterDirectoryPort({timeoutMs:2000,resolveProfile:async(input,{signal})=>{
  if(!applicationMemberId(input.reporter_external_id))return {status:'NOT_FOUND'};
  const started=performance.now();
  let id:string|null;
  if(input.source_provider==='WECOM_AIBOT'){
   if(input.source_namespace!=='WECOM_AIBOT'||input.bot_id!==botId
    ||input.reporter_identity_hash!==reporterIdentityHash({provider:'WECOM_AIBOT',bot_id:botId,reporter_external_id:input.reporter_external_id,hmac_key:identityHmacKey}))return {status:'NOT_FOUND'};
   id=await convert(input.reporter_external_id,signal);
  }else if(input.source_provider==='YIXIAOXIU_WEB'){
   if(!applicationScope||input.source_namespace!=='APP_OPEN_USERID'||input.source_corp_scope!==applicationScope.corpId||input.source_app_scope!==applicationScope.agentId
    ||typeof input.reporter_identity_hash!=='string'||!/^[a-f0-9]{64}$/u.test(input.reporter_identity_hash)
    ||input.recipient_proof!==applicationRecipientProof(applicationScope.scopeSecret,{scopeHash:input.reporter_identity_hash,sourceCorpScope:applicationScope.corpId,sourceAppScope:applicationScope.agentId},input.reporter_external_id))return {status:'NOT_FOUND'};
   id=input.reporter_external_id;
  }else return {status:'NOT_FOUND'};
  if(!id)return {status:'NOT_FOUND'};
  const profile=await member.profileRead?.(id,signal);signal.throwIfAborted();if(!profile)return {status:'NOT_FOUND'};
  const stamp=formatEpochMsToShanghaiLocal(profile.checkedEpochMs);
  // Use only a verified Bot sender. Reserve time for the ordinary name and
  // department result even if the optional third-party request times out.
  const remaining=Math.floor(1800-(performance.now()-started));
  const capture=input.capture===true&&input.source_provider==='WECOM_AIBOT'&&readBotFields&&applicationScope;
  const target=capture?hmacIdentity(JSON.stringify([capture.corpId,capture.agentId,id]),identityHmacKey):null;
  if(capture&&input.expectedTarget!==null&&input.expectedTarget!==target)return {status:'NOT_FOUND'};
  const fieldSignal=remaining>0?AbortSignal.any([signal,AbortSignal.timeout(remaining)]):null;
  const fields=capture&&fieldSignal&&profile.displayName
   ?await readBotFields({memberId:id,namespace:'APP_OPEN_USERID',corpId:capture.corpId,appId:capture.agentId},fieldSignal).catch(()=>null):null;
  // readFields already rechecks application membership. Recheck the original
  // Bot-to-application mapping as well, inside the same acquisition budget.
  const confirmed=fields&&fieldSignal&&fields.displayName===profile.displayName&&
   (await convert(input.reporter_external_id,fieldSignal).catch(()=>null))===id?fields:null;
  const phone=capture?(readBotPhone?confirmed:null):readBotPhone&&input.nameOnly!==true&&input.source_provider==='WECOM_AIBOT'&&fieldSignal&&profile.displayName
   ?await readBotPhone(id,fieldSignal).catch(()=>null):null;
  signal.throwIfAborted();
  const mobile=phone&&phone.displayName===profile.displayName?phone.mobile:null;
  const sex=confirmed?.sex==='MALE'||confirmed?.sex==='FEMALE'?confirmed.sex:null;
  return {status:'RESOLVED',snapshot:{source:'WECOM_DIRECTORY',version:mobile?'bot-verified-mobile/1':'wecom-application-member/1',
   ...(capture?{target,sex,checked:sex?confirmed?.checkedEpochMs:null}:{}),
   contact:{name:profile.displayName,...(mobile?{mobile}:{})},memberships:profile.departmentName?[{name:profile.departmentName,role:'MEMBER'}]:[],fetched_at:stamp,valid_at:stamp}};
 }});
 if(!readBotFields)return port;
 if(!applicationScope||!botReporterSexSinceEpochMs)throw Error('WORKBENCH_REPORTER_DIRECTORY_CONFIG_INVALID');
 return botReporterFields({
  botId,identityHmacKey,corpId:applicationScope.corpId,agentId:applicationScope.agentId,sinceEpochMs:botReporterSexSinceEpochMs,
  ordinary:{resolve:input=>port.resolve({...input,capture:false})},
  async lookup(input,expectedTarget){
   const result=await port.resolve({...input,capture:true,expectedTarget});
   if(result.status!=='RESOLVED')return {profile:result,target:null,value:null,epoch:null};
   // Only the private, server-side hook sees these fields. The normal Journey
   // snapshot and all legacy mobile/version contracts are unchanged.
   const {target,sex,checked,...snapshot}=result.snapshot as Record<string,unknown>;
   const profile={status:'RESOLVED' as const,snapshot};
   const binding=typeof target==='string'?target:null;
   if(binding&&(sex==='MALE'||sex==='FEMALE')&&typeof checked==='string'){
    try{return {profile,target:binding,value:sex,epoch:assertEpochMsString(checked)};}
    catch{/* Do not manufacture a timestamp for invalid upstream material. */}
   }
   return {profile,target:binding,value:null,epoch:null};
  },
 });
}
