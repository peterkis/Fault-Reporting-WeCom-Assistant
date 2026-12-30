import {test} from 'node:test';
import assert from 'node:assert/strict';
import {emptyManualReportInput,hasManualReportInput,decodeManualReportCapabilities,decodeManualReportProjection,ManualReportContractError} from '../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mjs';
test('a manual source read preserves its unverified at-report facts and rejects identity, recipient and contact-policy substitutions',()=>{
  const source={source_kind:'MANUAL_REPORT',source:'ON_SITE',description:'原始合成现场描述',location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'手填报修人',contact:'人工联系2233',department:null},identity_source:'HAND_ENTERED',actor_principal_id:'00000000-0000-4000-8000-000000000001',manual_contact_required:true,external_notification:false};
  assert.deepEqual(decodeManualReportProjection(source),source);
  for(const value of [{...source,reporter:{...source.reporter,verification:'VERIFIED'}},{...source,identity_source:'DIRECTORY'},{...source,external_notification:true},{...source,manual_contact_required:false},
    {...source,wecom_userid:'invented-recipient'},{...source,reporter:{...source.reporter,person_id:'00000000-0000-4000-8000-000000000072'}},{...source,actor_principal_id:'invented-wecom-operator'},
    {...source,description:'字'.repeat(4001)},{...source,reporter:{...source.reporter,contact:'一行\n另一行'}},{...source,location:{unknown:true,text:'不应恢复为明确位置'}}])assert.throws(()=>decodeManualReportProjection(value),ManualReportContractError);
});

test('manual directory capabilities are explicit and preserve the closed legacy response',()=>{
  const legacy={can_create:true,manual_contact_required:true,external_notification:false,draft_recovery_enabled:false};
  assert.deepEqual(decodeManualReportCapabilities(legacy),legacy);
  const lookup={...legacy,reporter_directory_suggestions_enabled:true};
  const enabled={...lookup,reporter_directory_admission_enabled:true};
  for(const value of [lookup,enabled])assert.deepEqual(decodeManualReportCapabilities(value),value);
  for(const extra of [{reporter_directory_suggestions_enabled:1},{reporter_directory_admission_enabled:false},{private_identity:'invalid'}])
    assert.throws(()=>decodeManualReportCapabilities({...legacy,...extra}),ManualReportContractError);
});

test('a next report with just the previous source consumes no draft slot',()=>{
  for(const source of ['PHONE','ON_SITE'] as const){
    const form={...emptyManualReportInput(),source};
    assert.equal(hasManualReportInput(form),false);
    assert.equal(hasManualReportInput({...form,name:'   '}),false);
    assert.equal(hasManualReportInput({...form,unknown:true}),true);
    for(const field of ['name','contact','department','location','description']){
      assert.equal(hasManualReportInput({...form,[field]:'合成'}),true,field);
    }
  }
});
