import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {directoryCommand,withDirectoryAdmissionFixture} from './helpers/manual-directory-admission.mjs';

test('current V2 selection and a hand-entered name have distinct ownership even for identical labels',async()=>{
 await withDirectoryAdmissionFixture(async f=>{
  const original=directoryCommand(await f.pick());
  const manual={...original,schema_version:1,client_command_id:randomUUID(),
    reporter:{verification:'UNVERIFIED',name:'张明',contact:'2233',department:'甲科'}};
  for(const command of [original,manual]){
   const result=await f.request('reports',command);assert.equal(result.status,202);
   const verified=command.schema_version===2;
   assert.equal(result.body.reporter_verification,verified?'VERIFIED':'UNVERIFIED');
   const stored=await f.pool.query(`SELECT i.manual_report_snapshot AS snapshot,
     i.manual_reporter_verification->>'schema_version' AS version, c.intake_id IS NOT NULL AS contact
     FROM intake.service_intake i LEFT JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id WHERE i.id=$1`,[result.body.intake_id]);
   assert.equal(stored.rowCount,1);const row=stored.rows[0];assert.ok(row);
   assert.equal(row.version,verified?'2':null);assert.equal(row.contact,verified);
   assert.doesNotMatch(JSON.stringify(row.snapshot),/selection_ref|candidate_ref|mapping_config_hash|app-original/);
  }
 });
});
