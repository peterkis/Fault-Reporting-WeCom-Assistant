import {test} from 'node:test';
import assert from 'node:assert/strict';
import {directoryCommand,withDirectoryAdmissionFixture} from './helpers/manual-directory-admission.mjs';

test('V2 admission rechecks a revoked site during the provider wait and leaves no receipt',async()=>{
 await withDirectoryAdmissionFixture(async f=>{
  const command=directoryCommand(await f.pick());
  f.controls.onDetail=()=>f.grant(false);
  assert.equal((await f.request('reports',command)).status,403);
  await f.grant(true);
  assert.equal((await f.request('reports/commands/'+command.client_command_id)).body.state,'UNKNOWN');
  assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[command.client_command_id])).rowCount,0);
 });
});

test('V2 admission loses the active employee role during verification without committing a command',async()=>{
 await withDirectoryAdmissionFixture(async f=>{
  const command=directoryCommand(await f.pick());
  f.controls.onDetail=async()=>{await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[f.actor]);};
  assert.ok([401,403].includes((await f.request('reports',command)).status));
  assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[command.client_command_id])).rowCount,0);
 });
});
