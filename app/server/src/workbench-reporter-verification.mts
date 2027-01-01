import type {ManualReporterVerificationAuthority,ManualReporterSelection} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import type {YxxMemberScope} from './yxx-self-service-authorization.mjs';
import {exactP2016,failP2016,publicP2016,uuidP2016} from './p2-016-domain-contracts.mjs';

function unavailable():never {failP2016('ACTION_FAILED',503);}
function label(value:unknown,maximum=100):string {
  if(typeof value!=='string'||!value.trim()||[...value].length>maximum||/[\u0000-\u001f\u007f]/u.test(value))unavailable();return value;
}
function hash(value:unknown):string {if(typeof value!=='string'||!/^[a-f0-9]{64}$/u.test(value))unavailable();return value;}
function reference(value:unknown):string {if(typeof value!=='string'||value.length>256||!/^[A-Za-z0-9][A-Za-z0-9_./-]*$/u.test(value))unavailable();return value;}
function scope(value:unknown):YxxMemberScope {
  const v=exactP2016(value,['scopeHash','sourceCorpScope','sourceAppScope','proofRef']);
  return {scopeHash:hash(v.scopeHash) as YxxMemberScope['scopeHash'],sourceCorpScope:label(v.sourceCorpScope,128),sourceAppScope:label(v.sourceAppScope,128),proofRef:reference(v.proofRef)};
}
export function reporterSelection(input:unknown):ManualReporterSelection {
  const v=exactP2016(input,['verification','candidate_ref','candidate_version']);
  if(v.verification!=='VERIFIED_SELECTION'||typeof v.candidate_ref!=='string'||!/^[A-Za-z0-9_-]{32,256}$/u.test(v.candidate_ref)
    ||typeof v.candidate_version!=='string'||!/^[a-f0-9]{64}$/u.test(v.candidate_version))failP2016();
  return publicP2016({verification:'VERIFIED_SELECTION',candidate_ref:v.candidate_ref,candidate_version:v.candidate_version});
}
export function reporterVerificationAuthority(input:ManualReporterVerificationAuthority|null|undefined):ManualReporterVerificationAuthority {
  if(!input||(input.proofKind!=='LIVE'&&input.proofKind!=='SYNTHETIC')||(input.validationProfile!=='DEPLOYMENT'&&input.validationProfile!=='ISOLATED_TEST')
    ||input.proofKind==='SYNTHETIC'&&input.validationProfile!=='ISOLATED_TEST')unavailable();
  return Object.freeze({mappingConfigHash:hash(input.mappingConfigHash),mappingProofRef:reference(input.mappingProofRef),proofKind:input.proofKind,validationProfile:input.validationProfile});
}
/** The V2 evidence contains the immutable 045 selection identity. Never accept that identity as input. */
export function retainedReporterTarget(input:unknown,principalId:string,selection:ManualReporterSelection):YxxMemberScope {
  try {
    const v=exactP2016(input,['schema_version','purpose','selection','application','directory_source_scope','actor_principal_id','object_access','authorized_at','authorized_at_epoch_ms','valid_until','valid_until_epoch_ms','proof']);
    const original=reporterSelection(v.selection),p=exactP2016(v.proof,['source','scope','mapping_config_hash','verification_method','profile_source','directory_source_scope','directory_snapshot_version','profile_at_report','binding_proof_ref','account_status','binding_state','proof_kind','reachability','verified_at','verified_at_epoch_ms','actor_principal_id']);
    const application=exactP2016(v.application,['sourceCorpScope','sourceAppScope']),target=scope(p.scope);
    const supported=v.schema_version===2&&(p.verification_method==='VERIFIED_APP_OPENID'||p.verification_method==='VERIFIED_DELEGATED_MAPPING');
  if(!supported||v.purpose!=='ADMISSION'||v.object_access!=='ALLOWED'||uuidP2016(v.actor_principal_id)!==principalId
      ||uuidP2016(p.actor_principal_id)!==principalId||original.candidate_ref!==selection.candidate_ref||original.candidate_version!==selection.candidate_version
      ||p.source!=='VERIFIED_DIRECTORY_SELECTION'||p.account_status!=='ACTIVE'||p.binding_state!=='VERIFIED'
      ||application.sourceCorpScope!==target.sourceCorpScope||application.sourceAppScope!==target.sourceAppScope)unavailable();
    return publicP2016(target);
  }catch{unavailable();}
}
