import {test} from 'node:test';
import assert from 'node:assert/strict';
import {directoryCommand,withDirectoryAdmissionFixture} from './helpers/manual-directory-admission.mjs';

test('current selection and saved command are both bound to the original verified identity',async()=>{
 await withDirectoryAdmissionFixture(async f=>{
  const command=directoryCommand(await f.pick());
  const accepted=await f.request('reports',command);assert.equal(accepted.status,202);
  const path='reports/commands/'+command.client_command_id;
  const changed=await f.request('reports',{...command,description:'不相同的内容'});
  assert.equal(changed.status,409);
  assert.equal((await f.request(path)).body.state,'COMMITTED');
  f.controls.rebound=true;await f.updateLinks();
  for(const denied of [await f.request(path),await f.request('reports',command)]){
   assert.ok([403,409].includes(denied.status));
   assert.doesNotMatch(JSON.stringify(denied.body),/intake_id|selection_ref|ticket_no/);
  }
  assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[command.client_command_id])).rowCount,1);
 });
});
