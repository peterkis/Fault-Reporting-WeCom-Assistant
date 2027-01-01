import assert from 'node:assert/strict';
import {testManualSupplement,testManualSupplementDenials,testManualSupplementDisabled} from './helpers/manual-member-supplement.mjs';
test('MRD17 a standalone host missing 089 rejects manual writes and keeps Web requests and original manual reading available',{timeout:120000},testManualSupplementDisabled);
test('MRD17 rejects expired foreign and cross-ticket uploads, stale versions and revocation after a media lock',{timeout:120000},testManualSupplementDenials);
test('MRD17 original member attaches one retained update and staff follow it once',{timeout:120000},testManualSupplement);
import {test} from 'node:test';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {setup} from './helpers/manual-member-supplement.mjs';

test('a directory manual card reauthenticates and reveals only the original member view',async()=>{
 await withT43Fixture(async f=>{
  const {ref}=await setup(f,false,false);
  const path='/api/reporter/tickets/'+ref;
  const owner=await f.member.get(path);assert.equal(owner.status,200);
  assert.equal(owner.body.manual_source,'PHONE');
  assert.doesNotMatch(owner.raw,/selection_ref|mapping_config_hash|1380000|manual_reporter_verification/);
  const other=f.members[1];assert.ok(other);
  for(const route of [path,path+'/timeline']){
   assert.equal((await other.get(route)).status,404);
   assert.equal((await f.member.get(route)).status,200);
  }
 },{reporterDirectory:true,manualMemberH5:true});
});
