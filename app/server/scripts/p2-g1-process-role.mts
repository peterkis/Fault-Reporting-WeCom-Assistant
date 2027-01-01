// Isolated verification launcher. Production selects the three services directly.
import {pathToFileURL} from 'node:url';
import {assertLoopbackDatabaseUrl} from '../src/platform/loopback-database.mjs';
import {runApp as startApp,runWorker,runGateway} from './workbench-role-services.mjs';
import {P2_G1_PROCESS_ROLES} from '../src/p2-g1-process-metrics.mjs';
export {runWorker,runGateway,createAppPool} from './workbench-role-services.mjs';
export type {G1RoleCommand,G1ProviderResponse} from './workbench-role-services.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
function configuredPrincipals() {
  const values = (process.env.P2_G1_TEST_PRINCIPAL_IDS??'').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (values.length < 2 || values.length > 4 || new Set(values).size !== values.length || values.some((value) => !UUID.test(value))) {
    throw new Error('P2_G1_PROCESS_CONFIGURATION_INVALID');
  }
  return values;
}

type VerificationApp=NonNullable<Parameters<typeof startApp>[0]>&{
  fixtureAuthentication?: typeof import('../src/p2-g1-test-authentication.mjs').createP2G1TestAuthentication;
};
export async function runApp({fixtureAuthentication,...options}:VerificationApp={}){
  if(!fixtureAuthentication)return startApp(options);
  if(options.authenticationFactory)throw Error('P2_G1_AUTHENTICATION_REQUIRED');
  assertLoopbackDatabaseUrl(process.env.PILOT_DATABASE_URL??'');
  const principalIds=configuredPrincipals(),ttl=process.env.P2_G1_TEST_AUTH_TTL_MS;
  if(ttl!==undefined&&!/^[0-9]{5,7}$/u.test(ttl))throw Error('P2_G1_PROCESS_CONFIGURATION_INVALID');
  return startApp({...options,principalIds,authenticationFactory:({pool,publicOrigin})=>
    fixtureAuthentication({pool,publicOrigin,principalIds,ttlMs:ttl===undefined?15*60_000:Number(ttl)})});
}

function role(argv: string[]) {
  const value = argv.find((entry) => entry.startsWith('--role='))?.slice('--role='.length)?.toUpperCase();
  if (!P2_G1_PROCESS_ROLES.includes(value as string) || argv.length !== 1) throw new Error('P2_G1_PROCESS_ROLE_INVALID');
  return value;
}

function send(value: object) {
  if (typeof process.send !== 'function') throw new Error('P2_G1_PROCESS_IPC_REQUIRED');
  process.send(value);
}

function stableFailure(currentRole: unknown) {
  return `P2_G1_${currentRole}_PROCESS_FAILED`;
}

export async function main(argv = process.argv.slice(2)) {
  const selected = role(argv);
  if (selected === 'APP') throw new Error('P2_G1_AUTHENTICATION_REQUIRED');
  if (selected === 'WORKER') return runWorker();
  return runGateway();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(() => {
    try { send({ type: 'role-failed', role: process.argv[2]?.slice('--role='.length)?.toUpperCase() ?? 'UNKNOWN', error_code: stableFailure(process.argv[2]?.slice('--role='.length)?.toUpperCase() ?? 'UNKNOWN') }); }
    catch { /* no safe IPC channel remains */ }
    process.exitCode = 1;
  });
}
