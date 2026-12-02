import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {assertEpochMsString} from './platform/time-contract.mjs';
import {WorkbenchError,WORKBENCH_ERROR_CODES} from './p2-006-workbench-query.mjs';
import {failP2016} from './p2-016-domain-contracts.mjs';
import type {createWeComWorkbenchAuthentication} from './p2-016-workbench-wecom-auth.mjs';

export type CurrentSessionPredicate=ReturnType<typeof createWeComWorkbenchAuthentication>['currentSessionPredicate'];

export async function assertCommandSession(authContext:unknown,principalId:string,tx:PostgresTransaction,currentSessionPredicate?:CurrentSessionPredicate){
  if(currentSessionPredicate&&authContext&&typeof authContext==='object'&&'auth_method' in authContext&&authContext.auth_method==='COOKIE'){
   const proof=currentSessionPredicate(authContext,principalId);
   const session=(await tx.query<{current:boolean}>('SELECT '+proof.sql+' AS current',proof.values)).rows[0];
   if(session?.current!==true)throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated,401);
  }
  if(authContext&&typeof authContext==='object'&&'expires_epoch_ms' in authContext){
   let expires:string;try{expires=assertEpochMsString(authContext.expires_epoch_ms);}catch{failP2016('FORBIDDEN',403);}
   if(BigInt(expires)<=BigInt(Date.now()))failP2016('FORBIDDEN',403);
  }
}
