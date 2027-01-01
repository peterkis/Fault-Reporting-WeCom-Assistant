// Opt in only from a loopback fixture. Importing the application host never installs an identity.
import {createP2G1TestAuthentication} from '../../app/server/src/p2-g1-test-authentication.mjs';
import {createP2G1Runtime as g1,type G1RuntimeOptions} from '../../app/server/src/p2-g1-runtime.mjs';
import {createP2016Runtime as current,createSS010LimitedRuntime as limited,type P2016RuntimeOptions} from '../../app/server/src/p2-016-runtime.mjs';
import {createP2012Runtime as incident,type P2012RuntimeOptions} from '../../app/server/src/p2-012-workbench-assembly.mjs';
import {createYxxProfile as profile} from '../../app/server/src/p2-g2-yixiaoxiu-profile.mjs';
export type {P2016EnabledRuntime} from '../../app/server/src/p2-016-runtime.mjs';

function fixture<T extends G1RuntimeOptions|P2016RuntimeOptions|undefined>(options:T):T{
  if(!options||options.authentication||('workbenchAuthentication' in options&&options.workbenchAuthentication)
    ||(!options.principalId&&!options.principalIds))return options;
  const {pool,principalId,principalIds,publicOrigin,testAuthTtlMs}=options;
  const authentication=createP2G1TestAuthentication({...(pool?{pool}:{}),principalId,publicOrigin,
    ...(principalIds?{principalIds}:{}),...(testAuthTtlMs===undefined?{}:{ttlMs:testAuthTtlMs})});
  return {...options,authentication};
}

export const createP2G1Runtime:typeof g1=options=>g1(fixture(options));
export const createP2016Runtime=((options?:P2016RuntimeOptions)=>current(fixture(options))) as typeof current;
export const createP2012Runtime=((options?:P2012RuntimeOptions)=>incident(fixture(options))) as typeof incident;
export const createSS010LimitedRuntime:typeof limited=(options,protect)=>limited(fixture(options),protect);
export const createYxxProfile=((options:Parameters<typeof profile>[0])=>
  profile(options.profile==='FULL_SERVICE_LOOP'?fixture(options):options)) as typeof profile;
