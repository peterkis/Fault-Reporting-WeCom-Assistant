import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {WorkbenchError,WORKBENCH_ERROR_CODES} from './p2-006-workbench-query.mjs';

// Conflict is transient. Never wait behind team maintenance while holding
// receipt, session, ticket or stream locks. Roll the entire transaction back.
async function reserve(tx:PostgresTransaction,teams:readonly string[],write:boolean,all=false){
 const locks=['TEAM_MAINTENANCE:ALL',...new Set(teams.map(team=>'TEAM_MAINTENANCE:TEAM:'+team).sort())];
 const result=await tx.query<{acquired:boolean}>(`SELECT bool_and(
    CASE WHEN $2::boolean AND (key<>'TEAM_MAINTENANCE:ALL' OR $3::boolean)
    THEN pg_try_advisory_xact_lock(hashtextextended(key,0))
    ELSE pg_try_advisory_xact_lock_shared(hashtextextended(key,0)) END
   ) AS acquired FROM unnest($1::text[]) AS keys(key)`,[locks,write,all]);
 if(result.rows[0]?.acquired!==true)throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed,503);
}

export function reserveAssignment(tx:PostgresTransaction,source:string,target:string){
 return reserve(tx,[source,target],false);
}

export function reserveTeamMaintenance(tx:PostgresTransaction,team:string|null){
 // Full employee revocation can touch all teams, including a just-added one.
 return reserve(tx,team?[team]:[],true,team===null);
}
