import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {setup} from './helpers/manual-member-supplement.mjs';
import {start,complete} from './helpers/t43-service-actions.mjs';

test('without delivery authority a current directory owner can still read the original manual ticket',async()=>{
 await withT43Fixture(async f=>{
  const {ref,admin,ticket}=await setup(f,false,false);
  const active=await start(f,ticket);
  await complete(admin,active,'合成内部说明');
  const response=await f.member.get('/api/reporter/tickets/'+ref);
  assert.equal(response.status,200);
  assert.doesNotMatch(response.raw,/合成内部说明|selection_ref|manual_reporter_verification/);
  assert.equal(f.senderCalls.length,0);
  const intents=await f.pool.query("SELECT 1 FROM communication.ticket_notification_binding WHERE ticket_id=$1 AND destination_type='PERSON'",[ticket.ticketId]);
  assert.equal(intents.rowCount,0);
 },{reporterDirectory:true,manualMemberH5:true,syntheticDelivery:false});
});
