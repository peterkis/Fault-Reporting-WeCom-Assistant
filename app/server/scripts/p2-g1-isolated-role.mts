// Standalone verification host. The human-v1 parent always supplies its own authenticated role.
import {main,runApp} from './p2-g1-process-role.mjs';
import {createP2G1TestAuthentication} from '../src/p2-g1-test-authentication.mjs';
import {assertLoopbackDatabaseUrl} from '../src/platform/loopback-database.mjs';

async function isolatedRole(){
  const role=process.argv[2];
  if(role!=='--role=app')return main();
  assertLoopbackDatabaseUrl(process.env.PILOT_DATABASE_URL??'');
  return runApp({fixtureAuthentication:createP2G1TestAuthentication});
}
await isolatedRole().catch(()=>{
  process.send?.({type:'role-failed',role:process.argv[2]?.slice(7).toUpperCase(),error_code:'P2_G1_PROCESS_CONFIGURATION_INVALID'});
  process.exitCode=1;
});
