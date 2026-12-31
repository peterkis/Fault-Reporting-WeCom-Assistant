import {exerciseManualFeedback} from './helpers/manual-member-feedback.mjs';
import {exerciseManualMemberReads} from './helpers/manual-member-read.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {setup} from './helpers/manual-member-supplement.mjs';
import {start,complete} from './helpers/t43-service-actions.mjs';

test('manual ownership does not authorize Bot feedback or a Bot receipt',async()=>{
 await withT43Fixture(async f=>{
  const {ref,admin,ticket}=await setup(f,false,false);
  const active=await start(f,ticket);
  await complete(admin,active,'合成完工记录');
  const endpoint='/api/reporter/tickets/'+ref;
  const view=await f.member.get(endpoint);assert.equal(view.status,200);
  assert.equal(view.body.feedback_context,undefined);
  const command=randomUUID();
  const path=endpoint+'/feedback';
  assert.equal((await f.member.get(path+'/commands/'+command)).status,404);
  const boot=await f.member.get('/api/reporter/feedback/bootstrap');assert.equal(boot.status,200);assert.equal(boot.body.write_enabled,true);
  const before=await admin.get('/api/tickets/'+ticket.ticketId);
  const result=await f.member.post(path,{schema_version:1,client_command_id:command,
    expected_ticket_version:before.body.version,completed_round_ref:'A'.repeat(32),feedback:'STILL_UNRESOLVED'});
  assert.equal(result.status,404);
  assert.equal((await admin.get('/api/tickets/'+ticket.ticketId)).body.version,before.body.version);
 },{reporterDirectory:true,manualMemberH5:true});
});

for(const appOnly of [false,true]){
  test('MRD-16 '+(appOnly?'app-only':'delegated')+' owner reads unavailable manual tickets, real H5, switch and revoke',
    {timeout:240000},()=>exerciseManualMemberReads(appOnly));
  test('MRD-18 '+(appOnly?'app-only original feedback recovery in H5 and PC':'delegated original feedback rollback, replay and concurrency'),
    {timeout:240000},()=>exerciseManualFeedback(appOnly));
}
