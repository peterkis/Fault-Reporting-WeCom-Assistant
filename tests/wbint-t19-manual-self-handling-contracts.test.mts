import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {decodeManualSelfHandlingCommand,decodeManualSelfHandlingContext,decodeManualSelfHandlingResult,manualSelfHandlingCommand,encodeManualSelfHandlingDraft,decodeManualSelfHandlingDraft} from '../app/pc-admin/src/contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {directoryReportCommand,emptyManualReportInput,decodeManualReportCommand} from '../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mjs';

test('MRD-12 only the chosen relationship, explicit group and callback participate in the frozen v2 command',()=>{
  const field=(letter:string)=>letter.repeat(43);
  const member={schema_version:1,state:'VERIFIED',directory_version:field('a'),person_ref:field('b'),department_ref:field('c'),
    relationship_ref:field('d'),selection_ref:field('e'),contact_version:field('f'),display_name:'张明',department_name:'心内科',
    sex:'FEMALE',message_reachability:'REACHABLE',verified_at:'2026-12-29 12:00:00',phone:'13800000011',phone_status:'AVAILABLE'} as const;
  const value={...emptyManualReportInput(),name:member.display_name,contact:'8002',department:'借调科室',description:'字'.repeat(4000),unknown:true};
  const id=randomUUID(),base=directoryReportCommand(value,id,member,true);
  assert.deepEqual(decodeManualReportCommand(base),base);
  assert.equal(base.reporter.contact_edited,true);
  const command=decodeManualSelfHandlingCommand({...base,resolver_team_id:'PILOT_IT'});
  const encoded=encodeManualSelfHandlingDraft({value,team:'PILOT_IT',pending:command});
  assert.ok(Buffer.byteLength(encoded)<16384);
  assert.doesNotMatch(encoded,/张明|心内科|13800000011|FEMALE|verified_at|REACHABLE/u);
  assert.deepEqual(decodeManualSelfHandlingDraft(encoded).pending,{...base,resolver_team_id:'PILOT_IT'});
  assert.throws(()=>directoryReportCommand({...value,name:'李华'},id,member,true));
  for(const candidate of [base,{...command,resolver_team_id:''},{...command,schema_version:1},
    ...[{sex:'MALE'},{actor_principal_id:randomUUID()},{contact:''},{contact_edited:'false'},{selection_ref:'short'},
      {contact_version:null},{department_ref:''},{relationship_ref:field('!')}].map(extra=>({...command,reporter:{...base.reporter,...extra}}))]){
    assert.throws(()=>decodeManualSelfHandlingCommand(candidate));
  }
  const acknowledgement={ok:true,client_command_id:id,intake_id:randomUUID(),intake_no:'INT-20261229-1001',source:'PHONE',
    reporter_verification:'VERIFIED',notification_eligibility:'NOT_REACHABLE',manual_contact_required:true,external_notification:false,
    result_code:'TICKET_ELIGIBLE',ticket:{id:randomUUID(),number:'IT-20261229-1001',status:'IN_PROGRESS'},review:null,replayed:true};
  assert.deepEqual(decodeManualSelfHandlingResult(acknowledgement,id),acknowledgement);
  assert.throws(()=>decodeManualSelfHandlingResult({...acknowledgement,manual_contact_required:false},id));
  assert.throws(()=>decodeManualSelfHandlingResult({...acknowledgement,ticket:{...acknowledgement.ticket,status:'QUEUED'}},id));
});
test('T19 the original captured self handling command round trips a full Unicode intent without losing its UUID or selected group',()=>{
  const value={...emptyManualReportInput(),name:'合成报修人',contact:'合成内线19',description:'字'.repeat(4000),unknown:true},id=randomUUID(),command=manualSelfHandlingCommand(value,id,'PILOT_IT');
  const encoded=encodeManualSelfHandlingDraft({value,team:'PILOT_IT',pending:command});assert.ok(Buffer.byteLength(encoded)<16384);assert.deepEqual(decodeManualSelfHandlingDraft(encoded),{value,team:'PILOT_IT',pending:command});assert.equal(command.client_command_id,id);assert.equal(command.description.length,4000);
});
test('T19 its closed command and recovery decoder reject actor injection, directory-selection substitution and changed or incomplete envelopes',()=>{
  const value={...emptyManualReportInput(),name:'合成',contact:'内线',description:'打印机无法打印',unknown:true},command=manualSelfHandlingCommand(value,randomUUID(),'PILOT_IT');
  for(const input of [{...command,actor_principal_id:randomUUID()},{...command,resolver_team_id:''},{...command,reporter:{verification:'VERIFIED_SELECTION',candidate_ref:'a'.repeat(32),candidate_version:'b'.repeat(64)}},{...command,client_command_id:'not-a-uuid'}])assert.throws(()=>decodeManualSelfHandlingCommand(input));
  assert.throws(()=>decodeManualSelfHandlingDraft(JSON.stringify({schema:1,pending:command,value})));
  assert.throws(()=>decodeManualSelfHandlingDraft(JSON.stringify({schema:1,value})));
});
test('T19 current-context decoder rejects false eligibility, duplicate or oversized group pages and extra authority fields',()=>{
  const context={can_take_and_start:true,resolver_teams:[{id:'PILOT_IT',name:'合成组'}],manual_contact_required:true,external_notification:false,draft_recovery_enabled:true};assert.deepEqual(decodeManualSelfHandlingContext(context),context);
  for(const input of [{...context,can_take_and_start:false},{...context,actor_principal_id:randomUUID()},{...context,resolver_teams:[...context.resolver_teams,...context.resolver_teams]},{...context,resolver_teams:Array.from({length:101},(_,n)=>({id:'TEAM_'+n,name:'合成组'}))}])assert.throws(()=>decodeManualSelfHandlingContext(input));
});
test('T19 never decodes a queued or Review-only admission as successful immediate handling',()=>{
  const id=randomUUID(),result={ok:true,client_command_id:id,intake_id:randomUUID(),intake_no:'INT-20261015-0019',source:'PHONE',reporter_verification:'UNVERIFIED',manual_contact_required:true,external_notification:false,result_code:'TICKET_ELIGIBLE',ticket:{id:randomUUID(),number:'IT-20261015-0019',status:'IN_PROGRESS'},review:null,replayed:false};assert.deepEqual(decodeManualSelfHandlingResult(result,id),result);
  assert.throws(()=>decodeManualSelfHandlingResult({...result,ticket:{...result.ticket,status:'QUEUED'}},id));assert.throws(()=>decodeManualSelfHandlingResult({...result,ticket:null,review:{id:randomUUID(),status:'PENDING'}},id));assert.throws(()=>decodeManualSelfHandlingResult(result,randomUUID()));
});
