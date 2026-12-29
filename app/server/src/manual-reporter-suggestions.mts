import {createHmac,timingSafeEqual} from 'node:crypto';
import type {ManualReporterSuggestion,ManualReporterSuggestionGroup,ManualReporterSuggestionPage} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import {statSync} from 'node:fs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {WorkbenchSessionPredicate} from './p2-016-workbench-wecom-auth.mjs';
import {readWorkbenchJson} from './human-workbench-configuration.mjs';
import {exactP2016,failP2016} from './p2-016-domain-contracts.mjs';
import {WorkbenchError} from './p2-006-workbench-query.mjs';
import {isNonProxyInstance,isTransientStorageFailure} from './platform/transient-storage-failure.mjs';

export interface SuggestionSettings {scope:string;file:string;secret:string}
type Input={terms:string[];department:string;limit:number;cursor:string|null};
type PersonGrant={person:string;employee:string};
type Grant={principalId:string;departmentIds:string[];people:PersonGrant[]|null};
type Authority={expires:number;revision:number;grants:Map<string,Grant>};
type Guard=(start:number)=>WorkbenchSessionPredicate;
type Row={person:string;employee:string;name:string;department:string;label:string;ambiguous:boolean};
type Result={version:string|null;last_success_at:string|null;rows:Row[]};
type Group=ManualReporterSuggestionGroup & {people:ManualReporterSuggestion[]};
const pageBudget=16*1024, lifetime=300_000;
const invalidCursor=():never=>failP2016('CURSOR_INVALID',409);
const unavailable=():never=>failP2016('ACTION_FAILED',503);

function normalize(raw:unknown,max:number) {
  if(typeof raw!=='string'||!raw.isWellFormed()||raw.length>256||/[\p{Cc}\p{Cf}]/u.test(raw))failP2016();
  const value=raw.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
  if(!value||[...value].length>max||!/^[\p{Script=Han}a-z0-9 ·'()-]+$/u.test(value))failP2016();
  return value;
}
export function parseSuggestionRequest(raw:unknown):Input {
  const value=exactP2016(raw,['q','department','limit','cursor'],['q']);
  const query=normalize(value.q,64),terms=query.split(' ');
  if(terms.length>2||!terms.some(term=>/\p{Script=Han}|[a-z]{2}/u.test(term)))failP2016();
  const limit=value.limit===undefined?10:value.limit;
  if(typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>10)failP2016('LIMIT_INVALID');
  const cursor=value.cursor===undefined?null:value.cursor;
  if(cursor!==null&&(typeof cursor!=='string'||cursor.length>256))failP2016('CURSOR_INVALID',409);
  return {terms,limit,cursor,department:value.department===undefined?'':normalize(value.department,64)};
}

function record(value:unknown,keys:string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))return unavailable();
  return value as Record<string,unknown>;
}
function id(value:unknown):string {
  if(typeof value!=='string'||!value||value.length>256||value.trim()!==value||/[\p{Cc}\p{Cf}]/u.test(value))return unavailable();
  return value;
}
function parseAuthority(raw:unknown,scope:string):Authority {
  const data=record(raw,['schemaVersion','scope','revision','validUntilEpochMs','grants']);
  if(data.schemaVersion!==1||data.scope!==scope||typeof data.revision!=='number'||!Number.isSafeInteger(data.revision)||data.revision<1
    ||typeof data.validUntilEpochMs!=='string'||!/^\d{13}$/u.test(data.validUntilEpochMs)||!Array.isArray(data.grants))return unavailable();
  const grants=new Map<string,Grant>();
  for(const item of data.grants) {
    const grant=record(item,['principalId','departmentIds','people']);
    const principalId=id(grant.principalId);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(principalId)
      ||grants.has(principalId)||!Array.isArray(grant.departmentIds)||!grant.departmentIds.length)return unavailable();
    const departmentIds=grant.departmentIds.map(id);
    if(new Set(departmentIds).size!==departmentIds.length)return unavailable();
    let people:PersonGrant[]|null=null;
    if(Object.hasOwn(grant,'people')) {
      if(!Array.isArray(grant.people))return unavailable();
      people=grant.people.map(raw=>{
        const pair=record(raw,['person','employee']);
        return {person:id(pair.person),employee:id(pair.employee)};
      });
      if(new Set(people.map(p=>p.person)).size!==people.length)return unavailable();
    }
    grants.set(principalId,{principalId,departmentIds,people});
  }
  return {expires:Number(data.validUntilEpochMs),revision:data.revision,grants};
}

// Only a parsed grant file is retained, never any search terms, pages or directory rows.
// Operators update by atomic replacement. Even on a cache hit check the file and expiry.
function authorityReader({file,scope}:SuggestionSettings) {
  let cached:{stamp:string;value:Authority}|null=null;
  function stamp(){
    const s=statSync(file,{bigint:true});
    if(!s.isFile()||s.size>131072n)return unavailable();
    return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join('/');
  }
  return (actor:string)=>{
    const before=stamp();
    if(!cached||before!==cached.stamp){
      const value=parseAuthority(readWorkbenchJson(file,'reporterSearchGrants'),scope);
      if(before!==stamp())return unavailable();
      cached={stamp:before,value};
    }
    const {expires,revision,grants}=cached.value;
    const grant=grants.get(actor);
    if(!grant||expires<=Date.now())failP2016('FORBIDDEN',403);
    return {grant,revision,expires};
  };
}

function actorSql(guard:WorkbenchSessionPredicate){
  return `SELECT 1 FROM pilot_ticket.pilot_principal p WHERE p.id=$2::uuid AND p.is_active AND (${guard.sql})
    AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id
      AND (r.role IN ('ADMIN','DISPATCHER') OR r.role='HANDLER' AND EXISTS(
        SELECT 1 FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.resolver_team t ON t.team_id=m.team_id
        WHERE m.principal_id=p.id AND t.is_active)))`;
}

async function readPage(pool:PostgresTransaction,scope:string,grant:Grant,input:Input,offset:number,guard:Guard) {
  const session=guard(10);
  // Only authorized relationships take part in ranking or ambiguity detection.
  // A continuation overlaps the last returned relationship by one to detect
  // changes before the page boundary, including deactivation without a new tree.
  // Resolve the department from each relationship's unique key. Starting with
  // all departments can rescan the whole membership index once per department
  // immediately after the first publication, before statistics are available.
  const result=await pool.query<Result>(`WITH actor AS MATERIALIZED (${actorSql(session)}),
    snapshot AS MATERIALIZED (SELECT s.* FROM directory.current_snapshot s,actor WHERE s.source_scope=$1),
    visible AS (
      SELECT m.provider_user_id AS person,m.employee_id AS employee,m.nickname AS name,r.provider_department_id AS department,d.name AS label,
        lower(normalize(m.nickname,NFKC)) AS n, lower(normalize(d.name,NFKC)) AS dep
      FROM snapshot s
      JOIN directory.membership_current r USING(source_scope,snapshot_version)
      JOIN directory.member_current m USING(source_scope,snapshot_version,provider_user_id)
      JOIN LATERAL (
        SELECT name FROM directory.department_current
        WHERE source_scope=r.source_scope AND snapshot_version=r.snapshot_version
          AND provider_department_id=r.provider_department_id LIMIT 1
      ) d ON true
      LEFT JOIN jsonb_to_recordset($4::jsonb) allowed(person text,employee text)
        ON (allowed.person,allowed.employee)=(m.provider_user_id,m.employee_id)
      WHERE r.provider_department_id=ANY($3::text[]) AND m.account_status IN ('ACTIVE','UNKNOWN')
        AND m.nickname IS NOT NULL AND ($4::jsonb IS NULL OR allowed.person IS NOT NULL)
    ), terms AS (
      SELECT *,CASE WHEN $6::text IS NULL THEN $5::text
        WHEN strpos(dep,$6)>0 AND strpos(n,$5)>0 THEN $5
        WHEN strpos(dep,$5)>0 THEN $6 END AS term
      FROM visible WHERE strpos(dep,$7)>0
    ), ranked AS (
      SELECT *,min(CASE WHEN n=term THEN 0 WHEN starts_with(n,term) THEN 1 ELSE 2 END) OVER(PARTITION BY person) AS priority,
        min(person) OVER(PARTITION BY dep,n)<>max(person) OVER(PARTITION BY dep,n) AS ambiguous
      FROM terms WHERE strpos(n,term)>0
    ), page AS (
      SELECT person,employee,name,department,label,ambiguous FROM ranked
      ORDER BY priority,n COLLATE "C",person COLLATE "C",dep COLLATE "C",department COLLATE "C"
      LIMIT $9 OFFSET $8
    )
    SELECT s.snapshot_version AS version,to_char(s.fetched_at,'YYYY-MM-DD HH24:MI:SS') AS last_success_at,
      COALESCE((SELECT json_agg(row_to_json(page)) FROM page),'[]'::json) AS rows
    FROM actor LEFT JOIN snapshot s ON true`,
    [scope,grant.principalId,grant.departmentIds,grant.people?JSON.stringify(grant.people):null,
     input.terms[0],input.terms[1]??null,input.department,Math.max(0,offset-1),100,...session.values]);
  if(!result.rows[0])failP2016('FORBIDDEN',403);
  return result.rows[0];
}

// Recheck the actor, version and every emitted row in one statement. The scalar
// lookup has one exact membership PK; a missing match must fail the whole page.
// A nested NOT EXISTS can become an anti-join over the *entire* directory when
// statistics lag behind a newly published snapshot.
async function recheck(pool:PostgresTransaction,scope:string,actor:string,version:string|null,rows:Row[],guard:Guard) {
  const session=guard(5);
  const result=await pool.query<{same:boolean}>(`SELECT
     (SELECT snapshot_version FROM directory.current_snapshot WHERE source_scope=$1) IS NOT DISTINCT FROM $3::text
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS shown(person text,employee text,department text,name text,label text)
       WHERE (
         SELECT true FROM directory.membership_current r
         JOIN directory.member_current m USING(source_scope,snapshot_version,provider_user_id)
         JOIN directory.department_current d USING(source_scope,snapshot_version,provider_department_id)
         WHERE r.source_scope=$1 AND r.provider_user_id=shown.person AND r.provider_department_id=shown.department
           AND r.snapshot_version=$3 AND m.account_status IN ('ACTIVE','UNKNOWN')
           AND m.employee_id=shown.employee AND m.nickname=shown.name AND d.name=shown.label) IS NOT TRUE)
     AS same FROM (${actorSql(session)}) actor`,[scope,actor,version,JSON.stringify(rows),...session.values]);
  if(!result.rows[0])failP2016('FORBIDDEN',403);
  return result.rows[0].same;
}

export function createReporterSuggestions(settings:SuggestionSettings) {
  if(!settings.file||!settings.scope||!settings.secret||Buffer.byteLength(settings.secret)<16)return unavailable();
  const authority=authorityReader(settings);
  return async function suggestions(pool:PostgresTransaction,actor:string,request:Input,guard:Guard):Promise<ManualReporterSuggestionPage> {
    try {
      const {scope,secret}=settings, access=authority(actor);
      const sign=(...parts:unknown[])=>createHmac('sha256',secret)
        .update(JSON.stringify(['manual-suggestions/1',scope,actor,...parts])).digest('base64url');
      const grantId=sign('grant',access);
      const queryId=sign('query',grantId,request.terms,request.department,request.limit);
      let offset=0, expires=Math.min(access.expires,Date.now()+lifetime),previous:string|undefined,version:string|undefined;
      if(request.cursor!==null) {
        const match=/^([1-9]\d{0,4})\.(\d{13})\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/u.exec(request.cursor);
        if(!match?.[5])return invalidCursor();
        offset=Number(match[1]);expires=Number(match[2]);version=match[3];previous=match[4];
        const expected=sign('cursor',queryId,offset,expires,version,previous);
        if(offset>40000||expires<=Date.now()||expires>Date.now()+lifetime||
          !timingSafeEqual(Buffer.from(expected),Buffer.from(match[5])))return invalidCursor();
      }
      const page=await readPage(pool,scope,access.grant,request,offset,guard);
      const currentVersion=page.version?sign('snapshot',grantId,page.version):null;
      if(version&&version!==currentVersion)return invalidCursor();
      const reference=(row:Row)=>sign('relationship',currentVersion,row.person,row.employee,row.department);
      const rows=page.rows;
      if(offset){
        const anchor=rows.shift();
        if(!anchor||reference(anchor)!==previous||!rows.length)return invalidCursor();
      }
      const groups=new Map<string,Group>(),seen=new Set<string>(),emitted:Row[]=[];
      const state:ManualReporterSuggestionPage['state']=!page.version?'NOT_READY':rows.length?'READY':'EMPTY';
      const response={schema_version:1 as const,state,
        directory_version:currentVersion,last_success_at:page.last_success_at,groups:[] as Group[],next_cursor:null as string|null};
      for(const row of rows){
        // Keep one probe row even if future responses use shorter references.
        if(emitted.length===96)break;
        if(!seen.has(row.person)&&seen.size===request.limit)break;
        if(!row.name.trim()||!row.label.trim()||/[\p{Cc}\p{Cf}<>]/u.test(row.name+row.label))return unavailable();
        const existing=groups.get(row.department);
        const group:Group=existing??{department_ref:sign('department',currentVersion,row.department),department_name:row.label,people:[]};
        group.people.push({person_ref:sign('person',currentVersion,row.person,row.employee),relationship_ref:reference(row),
          display_name:row.name,ambiguous:row.ambiguous});
        if(!existing){groups.set(row.department,group);response.groups.push(group);}
        // Reserve a maximum-length cursor even for an unusually wide single person.
        if(Buffer.byteLength(JSON.stringify(response))+208>pageBudget){
          group.people.pop();if(!existing)response.groups.pop();
          if(!emitted.length)return unavailable();
          break;
        }
        seen.add(row.person);emitted.push(row);
      }
      if(emitted.length<rows.length) {
        const last=emitted.at(-1);
        if(!last)return unavailable();
        const next=offset+emitted.length,anchor=reference(last);
        response.next_cursor=[next,expires,currentVersion,anchor,sign('cursor',queryId,next,expires,currentVersion,anchor)].join('.');
      }
      const same=await recheck(pool,scope,actor,page.version,emitted,guard);
      if(sign('grant',authority(actor))!==grantId)failP2016('FORBIDDEN',403);
      if(!same||Date.now()>=expires)return invalidCursor();
      if(Buffer.byteLength(JSON.stringify(response))>pageBudget)return unavailable();
      return response;
    } catch(error) {
      // The common read boundary rechecks the original session on SQL failures.
      if(isNonProxyInstance(error,WorkbenchError)||isTransientStorageFailure(error))throw error;
      // No query, path, grant file or provider detail reaches request logs or errors.
      return unavailable();
    }
  };
}
