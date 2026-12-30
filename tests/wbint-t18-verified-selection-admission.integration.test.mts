// NEXT_FIRST_NOT_RUN. Original external e3a05f9 source is separately preserved.
// Only the legal configured authority envelope/version/time were aligned; original
// public202/minimal13field/CoreQUEUED/originalUUID READ ACK assertions remain.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {get} from './helpers/t43-service-actions.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import {entryKey,entryConfig} from './helpers/p2-g2-yixiaoxiu-fixture.mjs';
import {exerciseManualUpgrade} from './helpers/manual-directory-upgrade.mjs';
import {checkDirectoryAdmission,withDirectoryAdmissionFixture} from './helpers/manual-directory-admission.mjs';
import {hashP2016,P2016_ERROR_CODES,transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {WORKBENCH_ERROR_CODES,WorkbenchError} from '../app/server/src/p2-006-workbench-query.mjs';
import {reporterVerificationAuthority,parseReporterVerification} from '../app/server/src/workbench-reporter-verification.mjs';
import {createWorkbenchReporterCandidates} from '../app/server/src/workbench-reporter-candidates.mjs';
import {formatEpochMsToShanghaiLocal} from '../app/server/src/platform/time-contract.mjs';
import {PostgresBoundaryError} from '../app/server/src/platform/postgres-pool.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import type {ManualReporterDirectoryOptions,ManualReporterVerificationInput,VerifiedManualReportCommand} from '../contracts/workbench_reporter_candidates_contracts.js';
interface Fixture {origin:string;databaseUrl:string;cookies:string[];principals:{id:string}[];pool:PostgresPool}
function object(value:unknown):Record<string,unknown>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function string(value:unknown):string{assert.equal(typeof value,'string');if(typeof value!=='string')throw Error('EXPECTED_STRING');return value;}
const diagnosticErrorCodes:readonly string[]=Object.freeze([...P2016_ERROR_CODES,...Object.values(WORKBENCH_ERROR_CODES)]);
// Retain only finite public error codes and a boolean. Body, message, labels, proof,
// headers and credentials are never diagnostic output. This is not a server-cause observer.
function safePublicError(input:unknown):{error_code:string;retryable:boolean|null}{
  const error=input!==null&&typeof input==='object'&&!Array.isArray(input)&&'error'in input?input.error:null;
  if(error===null||typeof error!=='object'||Array.isArray(error)||!('code'in error)
    ||typeof error.code!=='string'||!diagnosticErrorCodes.includes(error.code))return {error_code:'UNKNOWN',retryable:null};
  return {error_code:error.code,retryable:'retryable'in error&&typeof error.retryable==='boolean'?error.retryable:null};
}
type PostResponseShape='LEDGER_FAILURE_FRESH'|'LEDGER_FAILURE_REPLAY'|'ERROR_ONLY'|'UNKNOWN';
function safePostResponseShape(input:unknown):PostResponseShape{
  if(input===null||typeof input!=='object'||Array.isArray(input))return 'UNKNOWN';
  if('ok'in input&&input.ok===false&&'replayed'in input){
    if(input.replayed===false)return 'LEDGER_FAILURE_FRESH';
    if(input.replayed===true)return 'LEDGER_FAILURE_REPLAY';
  }
  if(!('ok'in input)&&!('replayed'in input)&&Object.keys(input).length===1&&safePublicError(input).error_code!=='UNKNOWN')return 'ERROR_ONLY';
  return 'UNKNOWN';
}
type ReceiptState='UNKNOWN'|'FAILED'|'COMMITTED';
function safeReceiptState(input:unknown):ReceiptState{
  if(input!==null&&typeof input==='object'&&!Array.isArray(input)&&'state'in input){
    const state=input.state;
    if(state==='UNKNOWN'||state==='FAILED'||state==='COMMITTED')return state;
  }
  return 'UNKNOWN';
}
type VerifierStage='CAPTURE'|'AUTHORITY_NORMALIZE'|'PARSE'|'FENCE';
type VerifierDiagnostic={stage:VerifierStage;status:'PASS'}|{stage:VerifierStage;status:'FAIL';error_code:string;error_name:'WorkbenchError'|'TypeError'|'Error'|'UNKNOWN'};
function safeVerifierFailure(error:unknown):{error_code:string;error_name:'WorkbenchError'|'TypeError'|'Error'|'UNKNOWN'}{
  const code=error!==null&&typeof error==='object'&&'code'in error&&typeof error.code==='string'&&diagnosticErrorCodes.includes(error.code)?error.code:'UNKNOWN';
  return {error_code:code,error_name:error instanceof WorkbenchError?'WorkbenchError':error instanceof TypeError?'TypeError':error instanceof Error?'Error':'UNKNOWN'};
}
const application={sourceCorpScope:'wbint-t18-synthetic-corp',sourceAppScope:'wbint-t18-synthetic-app'};
const directoryScope='WBINT_T18_SYNTHETIC_DIRECTORY',mappingHash='c'.repeat(64),mappingProof='T18_SYNTHETIC_MAPPING_PROOF';
// Controlled isolated authority represents an explicit mapped canonical member;
// this HMAC follows the existing member-purpose convention and is not live proof.
const targetScope={scopeHash:createHmac('sha256','T18_ISOLATED_SCOPE_SECRET_NOT_A_LIVE_CREDENTIAL').update(JSON.stringify(['member',application.sourceCorpScope,application.sourceAppScope,'T18_SYNTHETIC_CANONICAL_MEMBER_A'])).digest('hex'),
  ...application,proofRef:mappingProof};
const stableObservation={scope:targetScope,mapping_config_hash:mappingHash,verification_method:'VERIFIED_DELEGATED_MAPPING',profile_source:'THIRD_PARTY_STAFF_DIRECTORY',
  directory_source_scope:directoryScope,directory_snapshot_version:'T18_SYNTHETIC_DIRECTORY_V1',profile_at_report:{display_name:'合成成员甲',departments:['合成门诊']},
  binding_proof_ref:'T18_SYNTHETIC_BINDING_PROOF',account_status:'ACTIVE',binding_state:'VERIFIED',proof_kind:'SYNTHETIC',
  reachability:{status:'REACHABLE',target_scope_hash:targetScope.scopeHash}};
const candidate={candidate_ref:'t18_synthetic_allowed_candidate_01',candidate_version:hashP2016({candidate_ref:'t18_synthetic_allowed_candidate_01',...stableObservation}),
  display_name:'合成成员甲',departments:['合成门诊'],profile_source:'THIRD_PARTY_STAFF_DIRECTORY',binding_verified:true,message_reachability:'REACHABLE'};
test('MRD-11 verified directory admission keeps one owner, one intent and a private callback record',checkDirectoryAdmission);

test('MRD-23 draft access checks the original relationship locally without reading either provider or admitting a report',async()=>{
  await withDirectoryAdmissionFixture(async f=>{
    const picked=await f.pick(),calls=f.controls.calls;
    const {directory_version,person_ref,department_ref,relationship_ref,selection_ref}=picked;
    const choice={directory_version,person_ref,department_ref,relationship_ref,selection_ref};
    const check=(body:object)=>f.request('reporter-directory/draft-access',body);
    const initial=await check(choice);
    assert.equal(initial.status,200);
    assert.deepEqual(initial.body,{phone_allowed:true,sex_allowed:true});
    assert.equal((await check({...choice,phone:'110'})).status,400);
    assert.equal((await check({...choice,selection_ref:'x'.repeat(43)})).status,409);
    await f.publish('b','合成调岗点');
    assert.deepEqual((await check(choice)).body,initial.body);
    f.controls.rebound=true;await f.updateLinks();
    assert.equal((await check(choice)).status,409);
    await f.grant(false);
    assert.equal((await check(choice)).status,403);
    assert.equal(f.controls.calls,calls);
    assert.equal((await f.pool.query("SELECT 1 FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT'")).rowCount,0);
  });
});
test('a real verified selection is rechecked by server authority and produces one durable manual admission with a stored minimal acknowledgement',async()=>{
  let authorizedPrincipalId:string|null=null,verifyCalls=0;
  const verificationStages:string[]=[];
  const captured:{input:ManualReporterVerificationInput|null;envelope:unknown}={input:null,envelope:null};
  let profile={display_name:'合成成员甲',departments:['合成门诊']};
  const directory:ManualReporterDirectoryOptions={
    application,
    directorySourceScope:directoryScope,
    verificationAuthority:{mappingConfigHash:mappingHash,mappingProofRef:mappingProof,proofKind:'SYNTHETIC',validationProfile:'ISOLATED_TEST'},
    port:{
      async searchAuthorizedCandidates(input){
        assert.equal(input.principal_id,authorizedPrincipalId);
        assert.deepEqual(input.application,directory.application);
        assert.equal(input.directory_source_scope,directory.directorySourceScope);
        input.signal.throwIfAborted();
        return {schema_version:1,candidates:[candidate],next_cursor:null,manual_fallback_available:true};
      },
      async verifyAuthorizedCandidate(input){
        verifyCalls++;
        verificationStages.push('VERIFY_ENTERED');
        captured.input=input;
        assert.ok(authorizedPrincipalId);assert.equal(input.principal_id,authorizedPrincipalId);
        assert.deepEqual(input.application,directory.application);
        assert.equal(input.directory_source_scope,directory.directorySourceScope);
        assert.deepEqual(input.selection,{verification:'VERIFIED_SELECTION',candidate_ref:candidate.candidate_ref,candidate_version:candidate.candidate_version});
        assert.equal(input.purpose,'ADMISSION');assert.equal(input.committed_target_scope,null);
        verificationStages.push('VERIFY_ASSERTIONS_PASSED');
        input.signal.throwIfAborted();
        // Only a controlled synthetic authority supplies the identity/proof. No browser name,
        // phone, directory ID or raw WeCom ID is used to manufacture a binding.
        const epoch=String(Date.now()),local=formatEpochMsToShanghaiLocal(epoch),until=String(BigInt(epoch)+300_000n);
        verificationStages.push('VERIFY_ENVELOPE_RETURNING');
        const envelope={schema_version:1,purpose:'ADMISSION',selection:input.selection,application:directory.application,directory_source_scope:directory.directorySourceScope,
          actor_principal_id:authorizedPrincipalId,object_access:'ALLOWED',authorized_at:local,authorized_at_epoch_ms:epoch,
          valid_until:formatEpochMsToShanghaiLocal(until),valid_until_epoch_ms:until,
          proof:{source:'VERIFIED_DIRECTORY_SELECTION',...stableObservation,profile_at_report:profile,
            reachability:{...stableObservation.reachability,checked_at:local,checked_at_epoch_ms:epoch,proof_ref:'T18_SYNTHETIC_REACHABILITY_PROOF'},
            verified_at:local,verified_at_epoch_ms:epoch,actor_principal_id:authorizedPrincipalId}};
        captured.envelope=envelope;return envelope;
      },
    },
  };
  await withWeb01Fixture(async({origin,cookies,principals,pool,databaseUrl}:Fixture)=>{
    // Fixture-only forward migration after the shared fixture's original 045.
    // Read the compiled resource and retain existing migration ledger conventions.
    const migrationId='051_workbench_verified_manual_report_candidate_ref_check';
    const migrationSql=await readFile(new URL('../database/migrations/'+migrationId+'.sql',import.meta.url),'utf8');
    const migrationBody=/^\s*BEGIN;\s*([\s\S]*?)\s*COMMIT;\s*$/u.exec(migrationSql)?.[1];
    if(!migrationBody)throw new Error('T18_051_MIGRATION_BODY_INVALID');
    const checksum=createHash('sha256').update(migrationSql).digest('hex');
    await transactionP2016(pool,async tx=>{
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('VERIFIED_MANUAL_REPORTS_MIGRATION'))");
      if((await tx.query("SELECT 1 FROM platform.schema_migration WHERE migration_id='045_workbench_verified_manual_reports'")).rowCount!==1)throw new Error('T18_051_PREREQUISITE_MISSING');
      const old=(await tx.query<{checksum_sha256:string}>('SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1',[migrationId])).rows[0];
      if(old){if(old.checksum_sha256!==checksum)throw new Error('T18_051_CHECKSUM_CONFLICT');return;}
      await tx.query(migrationBody);
      await tx.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) INSERT INTO platform.schema_migration(migration_id,checksum_sha256,applied_at,applied_epoch_ms) SELECT $1,$2,platform.local_from_epoch_ms(epoch),epoch FROM stamp`,[migrationId,checksum]);
    });
    assert.ok(principals[0]);authorizedPrincipalId=principals[0].id;
    assert.ok(cookies[0]);const cookie=cookies[0];
    const get=(path:string)=>fetch(origin+path,{headers:{cookie}});
    const bootstrap=await get('/api/lifecycle/bootstrap');assert.equal(bootstrap.status,200);
    const csrf=string(object(await bootstrap.json()).csrf_token);
    const page=await get('/api/workbench/reporter-candidates?q='+encodeURIComponent('合成')+'&limit=2');
    assert.equal(page.status,200);assert.deepEqual(await page.json(),{schema_version:1,candidates:[candidate],next_cursor:null,manual_fallback_available:true});
    const command:VerifiedManualReportCommand={schema_version:1,client_command_id:randomUUID(),source:'PHONE',description:'合成经核实代录：打印机无法打印',location:{text:null,unknown:true},reporter:{verification:'VERIFIED_SELECTION',candidate_ref:candidate.candidate_ref,candidate_version:candidate.candidate_version}};
    const queryRejections:{sequence:number;event:'REJECT'|'SYNC_THROW';sqlstate:string;error_class:'PostgresBoundaryError'|'TypeError'|'Error'|'UNKNOWN'}[]=[];
    let querySequence=0,observerActive=true;
    function recordQueryFailure(sequence:number,event:'REJECT'|'SYNC_THROW',error:unknown):void{
      if(!observerActive)return;
      try{
        const code=error!==null&&typeof error==='object'&&'code'in error&&typeof error.code==='string'&&/^[A-Z0-9]{5}$/u.test(error.code)?error.code:'UNKNOWN';
        const error_class=error instanceof PostgresBoundaryError?'PostgresBoundaryError':error instanceof TypeError?'TypeError':error instanceof Error?'Error':'UNKNOWN';
        if(queryRejections.length<16)queryRejections.push({sequence,event,sqlstate:code,error_class});
      }catch{/* The observation branch never changes the original thrown/rejected object. */}
    }
    const originalConnect=pool.connect,restoreQueries=new Map<object,()=>void>();
    // Proxy the existing overloaded functions without replacing their return contracts.
    // Default property forwarding retains the existing guard marker; do not create one.
    pool.connect=new Proxy(originalConnect,{apply(target,thisArg:unknown,args:unknown[]):unknown{
      const connected:unknown=Reflect.apply(target,thisArg,args);
      try{if(connected instanceof Promise){
        void connected.then((value:unknown)=>{
          try{
            if(!observerActive)return;
            if(value===null||typeof value!=='object'||!('query'in value)||typeof value.query!=='function'||restoreQueries.has(value))return;
            const originalQuery=value.query,client=value;
            restoreQueries.set(client,()=>{client.query=originalQuery;});
            client.query=new Proxy(originalQuery,{apply(query,receiver:unknown,queryArgs:unknown[]):unknown{
              const sequence=++querySequence;
              let result:unknown;
              try{result=Reflect.apply(query,receiver,queryArgs);}
              catch(error){recordQueryFailure(sequence,'SYNC_THROW',error);throw error;}
              try{if(result instanceof Promise)void result.then(()=>{},(error:unknown)=>{recordQueryFailure(sequence,'REJECT',error);});}
              catch{/* Attaching observation cannot replace the original result. */}
              return result;
            }});
          }catch{/* Unsupported observation setup leaves original acquisition unchanged. */}
        },()=>{});
      }}catch{/* Return the same original connect Promise even if observation is unavailable. */}
      return connected;
    }});
    let admitted:Response;
    try{
      admitted=await fetch(origin+'/api/workbench/reports',{method:'POST',headers:{cookie,origin,'content-type':'application/json','idempotency-key':command.client_command_id,'x-csrf-token':csrf},body:JSON.stringify(command)});
    }finally{
      observerActive=false;
      pool.connect=originalConnect;for(const restore of restoreQueries.values())restore();
    }
    // This narrow window can include existing runtime queries; sequence is not causality.
    // Callback/stream failures are NOT_OBSERVED, while those returns remain unchanged.
    console.log('T18_QUERY_REJECTION_DIAGNOSTIC '+JSON.stringify(queryRejections));
    // Observe the same real response without consuming it or adding another request.
    // The prior d980 body remains NOT_CAPTURED; this successor retains safe fields only.
    let diagnosticPayload:unknown=null;try{diagnosticPayload=await admitted.clone().json();}catch{/* UNKNOWN, never print raw text */}
    console.log('T18_POST_DIAGNOSTIC '+JSON.stringify({http_phase:'POST_RETURNED',status:admitted.status,
      ...safePublicError(diagnosticPayload),response_shape:safePostResponseShape(diagnosticPayload),verify_stages:[...verificationStages]}));
    // Pure public verifier observation uses only this POST's actual producer objects.
    // Clone data after producer completion, retaining its exact AbortSignal reference.
    // Do not call Directory.verify, change clocks or probe any old archived object.
    const verifierDiagnostics:VerifierDiagnostic[]=[];
    if(captured.input===null||captured.envelope===null){
      verifierDiagnostics.push({stage:'CAPTURE',status:'FAIL',error_code:'UNKNOWN',error_name:'UNKNOWN'});
    }else{
      let stage:VerifierStage='CAPTURE';
      try{
        const {signal,...data}=captured.input;
        const inputCopy:ManualReporterVerificationInput={...structuredClone(data),signal};
        const envelopeCopy:unknown=structuredClone(captured.envelope);
        verifierDiagnostics.push({stage,status:'PASS'});
        stage='AUTHORITY_NORMALIZE';const authority=reporterVerificationAuthority(directory.verificationAuthority);
        verifierDiagnostics.push({stage,status:'PASS'});
        stage='PARSE';const parsed=parseReporterVerification(envelopeCopy,inputCopy,authority);
        verifierDiagnostics.push({stage,status:'PASS'});
        stage='FENCE';createWorkbenchReporterCandidates({enabled:true,directory}).fence(inputCopy.principal_id,inputCopy.selection,parsed,inputCopy.committed_target_scope);
        verifierDiagnostics.push({stage,status:'PASS'});
      }catch(error){verifierDiagnostics.push({stage,status:'FAIL',...safeVerifierFailure(error)});}
    }
    console.log('T18_PUBLIC_VERIFIER_DIAGNOSTIC '+JSON.stringify(verifierDiagnostics));
    // One existing public READ, using this POST's original UUID and current cookie.
    // Retain only status/state/finite code; never print receipt result, body or ID.
    const receiptDiagnostic:{status:number|null;state:ReceiptState;error_code:string}={status:null,state:'UNKNOWN',error_code:'UNKNOWN'};
    try{
      const receiptObservation=await get('/api/workbench/reports/commands/'+command.client_command_id);
      receiptDiagnostic.status=receiptObservation.status;
      let receiptPayload:unknown=null;try{receiptPayload=await receiptObservation.json();}catch{/* UNKNOWN, no raw text */}
      receiptDiagnostic.state=receiptObservation.status===200?safeReceiptState(receiptPayload):'UNKNOWN';
      receiptDiagnostic.error_code=safePublicError(receiptPayload).error_code;
    }catch{/* Observation remains UNKNOWN; original POST assertions still execute. */}
    console.log('T18_COMMAND_RECEIPT_DIAGNOSTIC '+JSON.stringify(receiptDiagnostic));
    assert.equal(admitted.status,202);const result=object(await admitted.json());
    assert.equal(verifyCalls,1);assert.equal(result.ok,true);assert.equal(result.client_command_id,command.client_command_id);
    assert.equal(result.reporter_verification,'VERIFIED');assert.equal(result.notification_eligibility,'ELIGIBLE');
    assert.equal(result.manual_contact_required,false);assert.equal(result.external_notification,false);assert.equal(result.replayed,false);
    assert.equal(object(result.ticket).status,'QUEUED');assert.equal(result.review,null);
    assert.deepEqual(Object.keys(result).sort(),['ok','client_command_id','intake_id','intake_no','source','reporter_verification','manual_contact_required','notification_eligibility','external_notification','result_code','ticket','review','replayed'].sort());
    // The minimal ACK is stored admission, not a re-read of current directory data.
    profile={display_name:'目录后来更名',departments:['目录后来调岗']};
    const acknowledgement=await get('/api/workbench/reports/commands/'+command.client_command_id);
    assert.equal(acknowledgement.status,200);
    assert.deepEqual(await acknowledgement.json(),{client_command_id:command.client_command_id,state:'COMMITTED',result:{...result,replayed:true}});
    assert.equal(verifyCalls,1);
    await exerciseManualUpgrade({databaseUrl,pool,origin,cookie,csrf,other:string(cookies[1]),commandId:command.client_command_id,result});
    assert.equal(verifyCalls,1,'MRD-39 old receipts and hand entry do not require a fresh directory lookup');
  },{workbenchManualReportsEnabled:true,workbenchReporterCandidatesEnabled:true,manualReporterDirectory:directory,workbenchDraftRecoveryEnabled:true});
});

test('MRD-11/27 authorized phonetic group, corrected callback and original OAuth owner survive a real Worker refresh',
 {timeout:240000},()=>withT43Fixture(async f=>{
  const client=f.staff[0],directory=f.directory;
  assert.ok(client&&directory);
  const caps=await get(client,'/api/workbench/reports/capabilities');
  assert.equal(caps.reporter_directory_admission_enabled,true);
  const selection=await chooseReporter(client);
  assert.equal(selection.page.groups.length,2);
  assert.ok(selection.page.groups.every(group=>group.people[0]?.sex==='FEMALE'));
  assert.doesNotMatch(JSON.stringify(selection.page),/t43-open|138000|synthetic-A|employee|phone/u);
  assert.equal(selection.member.phone,'13800000011');
  assert.equal(selection.member.message_reachability,'REACHABLE');
  assert.equal(directory.state.treeCalls,1);assert.equal(directory.state.detailCalls,1);
  directory.state.clinic='门诊办公室';
  await directory.publish();
  const path='/api/workbench/reports',command={
    schema_version:2,client_command_id:randomUUID(),source:'PHONE',description:'合成门诊电话打印机打印不了。',
    location:{text:'值班室',unknown:false},
    reporter:{...selection.reporter,department:'本次借调科室',contact:'8002',contact_edited:true},
  };
  const response=await client.post(path,command);
  assert.equal(response.status,202,response.raw);
  const original=await f.intake(string(response.body.intake_id));assert.ok(original.ticketId);
  assert.equal(directory.state.treeCalls,2);
  assert.equal(directory.state.detailCalls,2,'fresh verification at admission');
  assert.equal((await client.post(path,command)).status,200);
  const receipt=await client.get(path+'/commands/'+command.client_command_id);
  assert.equal(receipt.status,200,receipt.raw);
  assert.doesNotMatch(response.raw+receipt.raw,/138000|8002|selection_ref|person_ref|synthetic-A|t43-open-A|FEMALE/u);
  const expectedOwner=createHmac('sha256',entryKey).update(JSON.stringify(['member',entryConfig.corpId,entryConfig.agentId,'synthetic-A'])).digest('hex');
  const result=await f.pool.query(`SELECT i.manual_actor_principal_id::text AS actor,i.manual_report_snapshot->>'source' AS source,
      j.reporter_identity_hash AS owner,c.directory_department,c.report_department,c.contact,c.contact_source,
      p.reporter_sex,p.sex_source,(i.manual_report_snapshot::text LIKE '%8002%') AS contact_in_public
    FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id
    JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id
    JOIN intake.ticket_reporter_profile p ON p.source_intake_id=i.id AND p.ticket_id=j.linked_ticket_id
    WHERE i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'`);
  assert.deepEqual(result.rows,[{actor:f.principals[0],source:'PHONE',owner:expectedOwner,directory_department:'心内科',
    report_department:'本次借调科室',contact:'8002',contact_source:'MANUAL',reporter_sex:'FEMALE',sex_source:'REPORT_SNAPSHOT',contact_in_public:false}]);
  assert.equal(directory.people[0]?.phone,'13800000011');
  assert.equal(f.senderCalls.length,0);assert.equal(f.directoryCalls(),0);
  directory.state.failed=true;
  await assert.rejects(directory.publish(),/REPORTER_DIRECTORY_SYNC_FAILED/u);
  const older=await client.post('/api/workbench/reporter-directory/suggestions',{q:'张m'});
  assert.equal(older.status,200,older.raw);assert.equal(older.body.stale,true);assert.ok(older.body.last_success_at);
  directory.state.failed=false;
  await directory.publish();
  const latest=await client.post('/api/workbench/reporter-directory/suggestions',{q:'张m'});
  assert.equal(latest.status,200,latest.raw);assert.equal(latest.body.stale,undefined);
  assert.deepEqual(latest.body.groups,older.body.groups);
 },{reporterDirectory:true}));

test('verified local admissions preserve authorized cached sex, defer pending results and never infer a denied field',{timeout:120000},async()=>{
  await withT43Fixture(async f=>{
    const staff=f.staff[0],directory=f.directory;
    assert.ok(staff&&directory);
    const path='/api/workbench/reports';
    const stored=async(id:unknown)=>(await f.pool.query(`SELECT c.reporter_sex contact,p.reporter_sex profile
      FROM workbench_reporter.manual_report_contact c JOIN intake.ticket_reporter_profile p ON c.intake_id=p.source_intake_id
      WHERE c.intake_id=$1`,[id])).rows[0];
    const submit=async(q:string,lookup:boolean)=>{
      const {reporter,member}=await chooseReporter(staff,q);
      const {directory_version,person_ref,department_ref,relationship_ref}=reporter;
      if(lookup){
        const request=await staff.post('/api/workbench/reporter-directory/contact',{mode:'fill',
          choice:{directory_version,person_ref,department_ref,relationship_ref}});
        assert.equal(request.status,200);
        assert.equal(request.body.pending,true);
      }
      assert.equal(member.phone,null);
      const cmd={schema_version:2,client_command_id:randomUUID(),source:'PHONE',reporter,
        description:'合成护士站一号打印机打印不了。',location:{text:'一号室',unknown:false}};
      const reply=await staff.post(path,cmd);
      assert.equal(reply.status,202,reply.raw);
      assert.equal(reply.body.reporter_verification,'VERIFIED');
      return reply.body.intake_id;
    };
    const initial=await chooseReporter(staff);
    const {directory_version,person_ref,department_ref,relationship_ref}=initial.reporter;
    const fill=await staff.post('/api/workbench/reporter-directory/contact',{mode:'fill',
      choice:{directory_version,person_ref,department_ref,relationship_ref}});
    assert.equal(fill.status,200);
    await directory.refreshSex();
    const cached=await submit('zm',false);
    assert.deepEqual(await stored(cached),{contact:'FEMALE',profile:'FEMALE'});
    assert.equal(directory.state.detailCalls,1);

    const pending=await submit('lh',true);
    assert.deepEqual(await stored(pending),{contact:null,profile:null});
    await directory.refreshSex();
    assert.deepEqual(await stored(pending),{contact:null,profile:'MALE'});
    assert.equal(directory.state.detailCalls,2);

    await directory.grant(undefined,['PHONE'],false);
    const denied=await submit('zm',false);
    await directory.refreshSex();
    assert.deepEqual(await stored(denied),{contact:null,profile:null});
    assert.deepEqual(await stored(cached),{contact:'FEMALE',profile:'FEMALE'});
    assert.equal(directory.state.detailCalls,2);
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:'verified',reporterProfiles:true});
});

test('automatic native directory identity keeps contact independent and binds admission, H5 and notification to the same generation',{timeout:180000},async()=>{
  const {resolveOriginalAppTarget}=await import('../app/server/src/workbench-app-notification-target.mjs');
  await withT43Fixture(async f=>{
    const d=f.directory,staff=f.staff[0];assert.ok(d&&staff);
    const [a,b]=d.people;assert.ok(a&&b);
    const options=d.options.selection;assert.ok(options);
    const first=await chooseReporter(staff);
    assert.equal(first.member.message_reachability,'UNREACHABLE');
    assert.equal(first.member.state,'VERIFIED');
    assert.equal(first.member.phone,null);
    const {directory_version,person_ref,department_ref,relationship_ref}=first.reporter;
    const choice={directory_version,person_ref,department_ref,relationship_ref};
    const route='/api/workbench/reporter-directory/';
    const calls=d.state.memberCalls;
    const contact=await staff.post(route+'contact',{mode:'fill',choice});
    assert.equal(contact.body.phone,a.phone);assert.equal(d.state.memberCalls,calls);
    const stored=await f.pool.query('SELECT open_box FROM reporter_private.identity_candidate');
    assert.equal(stored.rowCount,2);
    assert.ok(!JSON.stringify(stored.rows).includes(a.openUserId));
    const visible=await f.pool.query('SELECT provider_wecom_id FROM directory.member_current WHERE source_scope=$1 AND provider_wecom_id IS NOT NULL',[d.options.scope]);
    assert.equal(visible.rowCount,0);
    await d.authorize();
    const approved=await chooseReporter(staff);
    assert.equal(approved.member.message_reachability,'REACHABLE');
    const send=await staff.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),source:'PHONE',
      description:'合成工作站无法登录，请协助处理',location:{text:'合成位置',unknown:false},reporter:approved.reporter});
    assert.equal(send.status,202,send.raw);
    assert.equal(send.body.reporter_verification,'VERIFIED');
    const intake=String(send.body.intake_id);
    const target=()=>resolveOriginalAppTarget(f.pool,intake,options.notifications);
    const active=await target();assert.equal(active?.target.target_id,a.openUserId);
    assert.ok(active);
    const owner=active.source.scope.scopeHash;
    const mine=async()=>JSON.stringify((await get(f.member,'/api/yixiaoxiu/my-reports?source=MANUAL')).items);
    assert.match(await mine(),/MANUAL_TICKET/u);
    const other=f.members[1];assert.ok(other);
    assert.doesNotMatch(JSON.stringify((await get(other,'/api/yixiaoxiu/my-reports?source=MANUAL')).items),/MANUAL_TICKET/u);
    await d.authorize([owner]);assert.equal(await target(),null);
    assert.match(await mine(),/MANUAL_TICKET/u);
    await d.authorize([],String(Date.now()-1000));assert.equal(await target(),null);
    await d.authorize([],undefined,'another-scope');assert.equal(await target(),null);
    await d.authorize();
    a.active=false;
    assert.equal((await staff.post(route+'selection',choice)).body.state,'UNBOUND');
    assert.equal((await staff.post(route+'contact',{mode:'fill',choice})).body.phone,a.phone);
    const deniedCalls=d.state.memberCalls;
    assert.equal((await staff.post(route+'selection',choice)).body.state,'UNBOUND');
    assert.equal(d.state.memberCalls,deniedCalls);
    a.active=true;
    d.state.ward='新心内科';await d.publish();
    assert.equal((await target())?.target.target_id,a.openUserId);
    assert.match(await mine(),/MANUAL_TICKET/u);
    const old=b.openUserId;b.openUserId=a.openUserId;
    await d.publish();
    assert.equal((await f.pool.query('SELECT * FROM reporter_private.identity_candidate')).rowCount,0);
    assert.equal(await target(),null);
    assert.doesNotMatch(await mine(),/MANUAL_TICKET/u);
    b.openUserId=old;await d.publish();
    assert.equal(await target(),null);
    assert.doesNotMatch(await mine(),/MANUAL_TICKET/u);
  },{reporterDirectory:true,localContacts:'automatic',appOnly:true,manualMemberH5:true});
});
