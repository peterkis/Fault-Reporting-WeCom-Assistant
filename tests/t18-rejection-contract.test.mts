import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeManualReportReceipt,decodeManualReportDraft,decodeManualReportCommand,ManualReportContractError} from '../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mjs';

const commandId='00000000-0000-4000-8000-000000000018';
const otherId='00000000-0000-4000-8000-000000000019';
const code='P2_016_VERSION_CONFLICT';
test('only the original UUID can recover current FAILED and UNKNOWN receipts',()=>{
  const receipt={client_command_id:commandId,state:'FAILED',error:{code,retryable:false}};
  assert.deepEqual(decodeManualReportReceipt(receipt,commandId),receipt);
  const pending={client_command_id:commandId,state:'UNKNOWN'};
  assert.deepEqual(decodeManualReportReceipt(pending,commandId),pending);
  for(const bad of [{...receipt,client_command_id:otherId},{...receipt,proof:'PRIVATE'},{...receipt,error:{code}},
    {...receipt,error:{code,retryable:true}},{...receipt,error:{...receipt.error,details:'PRIVATE'}},{...receipt,state:'COMMITTED'},
    {...pending,client_command_id:otherId},{error:receipt.error,receipt}]){
    assert.throws(()=>decodeManualReportReceipt(bad,commandId),ManualReportContractError);
  }
});

test('a retired selection cannot submit or return as a hand-entered draft',()=>{
  const pending={schema_version:1,client_command_id:commandId,source:'PHONE',description:'合成报修',
    location:{text:null,unknown:true},reporter:{verification:'VERIFIED_SELECTION',candidate_ref:'a'.repeat(43),candidate_version:'0'.repeat(64)}};
  assert.throws(()=>decodeManualReportCommand(pending),ManualReportContractError);
  assert.throws(()=>decodeManualReportDraft(JSON.stringify({schema:1,pending})),ManualReportContractError);
});
