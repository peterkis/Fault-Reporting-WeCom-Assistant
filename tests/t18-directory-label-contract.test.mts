// SOURCE_NOT_RUN. Directory labels are retained observations: the public server
// accepts nonempty labels with boundary spaces, so browser readers must preserve them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {decodeManualReportProjection} from '../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mjs';

const name=' 合成成员甲 ',department=' 合成门诊 ';
test('the browser preserves legal original Directory label spacing in the retained VERIFIED safe projection',()=>{
  const original={source_kind:'MANUAL_REPORT',source:'ON_SITE',description:'合成现场原始报修',location:{text:null,unknown:true},
    reporter:{verification:'VERIFIED',name,departments:[department]},identity_source:'VERIFIED_DIRECTORY_SELECTION',actor_principal_id:randomUUID(),
    manual_contact_required:false,external_notification:false,notification_eligibility:'ELIGIBLE'};
  const decoded=decodeManualReportProjection(original);assert.ok(decoded.reporter.verification==='VERIFIED');
  assert.equal(decoded.reporter.name,name);assert.deepEqual(decoded.reporter.departments,[department]);
  assert.equal(decoded.identity_source,'VERIFIED_DIRECTORY_SELECTION');assert.equal(decoded.external_notification,false);
});
