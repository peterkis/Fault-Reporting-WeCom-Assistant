import {createHmac,timingSafeEqual} from 'node:crypto';
import type {ManualReporterSuggestion,ManualReporterSuggestionGroup,ManualReporterSuggestionPage} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import {statSync} from 'node:fs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {WorkbenchSessionPredicate} from './p2-016-workbench-wecom-auth.mjs';
import {readWorkbenchJson} from './human-workbench-configuration.mjs';
import {exactP2016,failP2016} from './p2-016-domain-contracts.mjs';
import {WorkbenchError} from './p2-006-workbench-query.mjs';
import {isNonProxyInstance,isTransientStorageFailure} from './platform/transient-storage-failure.mjs';
import type {ReporterSelectionRuntime} from './manual-reporter-members.mjs';
import {compactReporterName,reporterDictionary,reporterPrefix} from './manual-reporter-search.mjs';
import {candidateSexCodes,type ReporterSexDictionary} from './reporter-directory-fields.mjs';
import {candidateGenders} from './manual-reporter-contacts.mjs';
import {reporterClock} from './manual-reporter-sync.mjs';

export interface SuggestionSettings {contactCacheKeyFile?:string;scope:string;file:string;secret:string;pinyinEnabled?:boolean;candidateSexDictionary?:ReporterSexDictionary;selection?:ReporterSelectionRuntime}
type Input={terms:string[];department:string;limit:number;cursor:string|null};
type PersonGrant={person:string;employee:string};
type Grant={principalId:string;departmentIds:string[];people:PersonGrant[]|null;selectionFields?:string[];sexCodes?:string[]};
type Authority={expires:number;revision:number;forActor:(actor:string)=>Grant|undefined};
export type Guard=(start:number)=>WorkbenchSessionPredicate;
type Row={person:string;employee:string;name:string;department:string;label:string;ambiguous:boolean;score:number;sex:'MALE'|'FEMALE'|null};
type Result={version:string|null;last_success_at:string|null;rows:Row[];ready:boolean|null;stale:boolean|null};
type Group=ManualReporterSuggestionGroup & {people:ManualReporterSuggestion[]};
const pageBudget=16*1024, lifetime=300_000;
const invalidCursor=():never=>failP2016('CURSOR_INVALID',409);
const unavailable=():never=>failP2016('ACTION_FAILED',503);

function normalize(raw:unknown,max:number) {
  if(typeof raw!=='string'||!raw.isWellFormed()||raw.length>256||/[\p{Cc}\p{Cf}]/u.test(raw))failP2016();
  const value=raw.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
  if(!value||[...value].length>max||!/^[\p{Script=Han}a-zü0-9 ·'’()/-]+$/u.test(value))failP2016();
  return value;
}
export function parseSuggestionRequest(raw:unknown):Input {
  const value=exactP2016(raw,['q','department','limit','cursor'],['q']);
  const query=normalize(value.q,64),terms=query.split(' ');
  if(!validNameTerm(compactReporterName(query)))failP2016();
  const limit=value.limit===undefined?10:value.limit;
  if(typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>10)failP2016('LIMIT_INVALID');
  const cursor=value.cursor===undefined?null:value.cursor;
  if(cursor!==null&&(typeof cursor!=='string'||cursor.length>256))failP2016('CURSOR_INVALID',409);
  return {terms,limit,cursor,department:value.department===undefined?'':normalize(value.department,64)};
}

const validNameTerm=(term:string)=>/\p{Script=Han}|[a-z]{2}/u.test(term);

function queryAlternatives(terms:string[]){
  const result:{term:string;facet:string;prefix:string;latin:boolean}[]=[];
  function add(parts:string[],facet:string){
    const term=compactReporterName(parts.join(''));
    if(validNameTerm(term))result.push({term,facet,prefix:reporterPrefix(term),latin:/[a-z]/u.test(term)});
  }
  // Spaces between syllables belong to the name. A separate department
  // can precede or follow it. Never lower the minimum on the name side.
  if(terms.length===1||terms.some(part=>/[a-zü]/u.test(part)))add(terms,'');
  if(terms.length>1){
    add(terms.slice(1),terms[0]??'');
    add(terms.slice(0,-1),terms.at(-1)??'');
  }
  if(!result.length)failP2016();
  return result;
}

function record(value:unknown,keys:string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))return unavailable();
  return value as Record<string,unknown>;
}
function id(value:unknown):string {
  if(typeof value!=='string'||!value||value.length>256||value.trim()!==value||/[\p{Cc}\p{Cf}]/u.test(value))return unavailable();
  return value;
}
function departments(value:unknown):string[] {
  if(!Array.isArray(value)||!value.length)return unavailable();
  const ids=value.map(id);
  if(new Set(ids).size!==ids.length)return unavailable();
  return ids;
}
function parseAuthority(raw:unknown,scope:string,codes:ReturnType<typeof candidateSexCodes>):Authority {
  const data=record(raw,['schemaVersion','scope','revision','validUntilEpochMs','grants','departmentIds']);
  if(data.scope!==scope||typeof data.revision!=='number'||!Number.isSafeInteger(data.revision)||data.revision<1
    ||typeof data.validUntilEpochMs!=='string'||!/^\d{13}$/u.test(data.validUntilEpochMs))return unavailable();
  const expires=Number(data.validUntilEpochMs),revision=data.revision;
  if(data.schemaVersion===2){
    if(Object.hasOwn(data,'grants'))return unavailable();
    const departmentIds=departments(data.departmentIds);
    // Only the site scope is shared. actorSql still checks live staff and session
    // eligibility on every read, and each choice remains bound to its operator.
    return {expires,revision,forActor:principalId=>({principalId,departmentIds,people:null,selectionFields:['PHONE','SEX'],
      ...(codes?{sexCodes:[codes.MALE,codes.FEMALE]}:{})})};
  }
  if(data.schemaVersion!==1||Object.hasOwn(data,'departmentIds')||!Array.isArray(data.grants))return unavailable();
  const grants=new Map<string,Grant>();
  for(const item of data.grants) {
    const grant=record(item,['principalId','departmentIds','people','selectionFields','candidateSex']);
    const principalId=id(grant.principalId);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(principalId)
      ||grants.has(principalId))return unavailable();
    const departmentIds=departments(grant.departmentIds);
    let people:PersonGrant[]|null=null;
    if(Object.hasOwn(grant,'people')) {
      if(!Array.isArray(grant.people))return unavailable();
      people=grant.people.map(raw=>{
        const pair=record(raw,['person','employee']);
        return {person:id(pair.person),employee:id(pair.employee)};
      });
      if(new Set(people.map(p=>p.person)).size!==people.length)return unavailable();
    }
    const fields=grant.selectionFields;
    if(fields!==undefined&&(!Array.isArray(fields)||fields.some(f=>f!=='PHONE'&&f!=='SEX')||new Set(fields).size!==fields.length))return unavailable();
    if(grant.candidateSex!==undefined&&typeof grant.candidateSex!=='boolean')return unavailable();
    grants.set(principalId,{principalId,departmentIds,people,...(fields?{selectionFields:fields}:{}),
      ...(grant.candidateSex===true&&codes?{sexCodes:[codes.MALE,codes.FEMALE]}:{})});
  }
  return {expires,revision,forActor:actor=>grants.get(actor)};
}

// Only a parsed grant file is retained, never any search terms, pages or directory rows.
// Operators update by atomic replacement. Even on a cache hit check the file and expiry.
export function authorityReader({file,scope,candidateSexDictionary}:SuggestionSettings) {
  const codes=candidateSexCodes(candidateSexDictionary);
  let cached:{stamp:string;value:Authority}|null=null;
  function stamp(){
    const s=statSync(file,{bigint:true});
    if(!s.isFile()||s.size>131072n)return unavailable();
    return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join('/');
  }
  return (actor:string)=>{
    const before=stamp();
    if(!cached||before!==cached.stamp){
      const value=parseAuthority(readWorkbenchJson(file,'reporterSearchGrants'),scope,codes);
      if(before!==stamp())return unavailable();
      cached={stamp:before,value};
    }
    const {expires,revision,forActor}=cached.value;
    const grant=forActor(actor);
    if(!grant||expires<=Date.now())failP2016('FORBIDDEN',403);
    return {grant,revision,expires};
  };
}

export function actorSql(guard:WorkbenchSessionPredicate){
  return `SELECT 1 FROM pilot_ticket.pilot_principal p WHERE p.id=$2::uuid AND p.is_active AND (${guard.sql})
    AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id
      AND (r.role IN ('ADMIN','DISPATCHER') OR r.role='HANDLER' AND EXISTS(
        SELECT 1 FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.resolver_team t ON t.team_id=m.team_id
        WHERE m.principal_id=p.id AND t.is_active)))`;
}

// One guard statement follows this read, irrespective of page width. Restrict
// indexed candidates by the leading key, then authorize each actual department
// and employee pair before scoring. The OFFSET 0 fences keep a fresh snapshot
// with no planner statistics from scanning the whole index once per department.
const indexedCandidates=`candidates AS MATERIALIZED (
  SELECT k.person,q.term,q.facet,q.latin
  FROM snapshot s CROSS JOIN jsonb_to_recordset($5::jsonb) q(term text,facet text,prefix text,latin boolean)
  CROSS JOIN LATERAL (
    SELECT person FROM reporter_search.prefix WHERE source_scope=s.source_scope AND term=q.prefix COLLATE "C" OFFSET 0
  ) k WHERE s.ready
),`;

// Each Han character has its own key, including characters inside a name.
// For one Han the key alone proves the literal match. Keep the key set
// uncorrelated: before ANALYZE a direct join can rescan thousands of keys
// per person in a newly published scope. Do not load or score syllables.
const singleHanFilter=`AND s.ready AND (m.provider_user_id IN (
  SELECT person FROM reporter_search.prefix WHERE source_scope=$1 AND term=$5 COLLATE "C"
)) IS TRUE`;
const singleHanScores=`
  matches AS (
    SELECT v.*,CASE WHEN clean=term THEN 0 WHEN starts_with(clean,term) THEN 1 ELSE 5 END AS score
    FROM visible v CROSS JOIN LATERAL (
      SELECT translate(n,U&' \\0009\\000A\\000B\\000C\\000D\\2028\\2029\\FEFF·''’-','') AS clean
    ) normalized
  )`;

// No syllable can consume an all-Han name segment. Filter the one canonical
// spelling per member before fetching department memberships. Looking up
// every pronunciation of everyone with the same first character was costly
// even when a longer term selected only one person.
const hanCandidates=`candidates AS MATERIALIZED (
  SELECT person,normalized FROM reporter_search.reading
  WHERE source_scope=$1 AND NOT alias AND strpos(normalized,$5)>0
    AND EXISTS (SELECT 1 FROM snapshot WHERE ready)
),`;
const hanScores=`
  matches AS (
    SELECT v.*,CASE WHEN normalized=$5 THEN 0 WHEN starts_with(normalized,$5) THEN 1 ELSE 5 END AS score
    FROM visible v
  )`;

const indexedRelationships=`
  JOIN candidates c ON true
  JOIN LATERAL (
    SELECT provider_user_id,employee_id,nickname,account_status,sex FROM directory.member_current
    WHERE source_scope=s.source_scope AND snapshot_version=s.snapshot_version AND provider_user_id=c.person LIMIT 1
  ) m ON true
  JOIN LATERAL (
    SELECT source_scope,snapshot_version,provider_department_id FROM directory.membership_current
    WHERE source_scope=s.source_scope AND snapshot_version=s.snapshot_version AND provider_user_id=c.person OFFSET 0
  ) r ON true`;

const literalRelationships=`
  JOIN directory.membership_current r USING(source_scope,snapshot_version)
  JOIN directory.member_current m USING(source_scope,snapshot_version,provider_user_id)`;

// A mixed prefix consumes one Han, its full syllable or its initial at a time.
// The last syllable may be partial. UNION deduplicates identical (position,rest)
// states, bounded by the query length; never expand every spelling of a name.
const indexedScores=`
  scores AS MATERIALIZED (
    SELECT v.*,CASE
      WHEN k.normalized=v.term THEN 0
      WHEN starts_with(k.normalized,v.term) THEN 1
      WHEN k.spelling=v.term THEN 2
      WHEN k.initials=v.term THEN 3
      WHEN starts_with(k.spelling,v.term) OR starts_with(k.initials,v.term) THEN 4
      WHEN v.latin AND EXISTS (
        WITH RECURSIVE steps(i,rest) AS (
          SELECT 1,v.term COLLATE "C"
          UNION
          SELECT i+1,substr(rest,char_length(part)+1)
          FROM steps CROSS JOIN LATERAL (VALUES (substr(k.normalized,i,1)),(k.syllables[i]),(left(k.syllables[i],1))) parts(part)
          WHERE i<=cardinality(k.syllables) AND rest<>'' AND starts_with(rest,part)
        )
        SELECT 1 FROM steps WHERE rest='' OR starts_with(k.syllables[i],rest)
      ) THEN 4
      WHEN strpos(k.normalized,v.term)>0 THEN 5
    END AS quality
    FROM visible v JOIN LATERAL (
      SELECT normalized,spelling,initials,syllables FROM reporter_search.reading
      WHERE source_scope=$1 AND person=v.person LIMIT 2
    ) k ON true
  ), matches AS (
    SELECT person,employee,name,department,label,n,dep,sex,min(quality) AS score
    FROM scores WHERE quality IS NOT NULL GROUP BY person,employee,name,department,label,n,dep,sex
  )`;

const literalScores=`
  terms AS (
    SELECT *,CASE WHEN $6::text IS NULL THEN $5::text
      WHEN strpos(dep,$6)>0 AND strpos(n,$5)>0 THEN $5
      WHEN strpos(dep,$5)>0 THEN $6 END AS term FROM visible
  ), matches AS (
    SELECT *,CASE WHEN n=term THEN 0 WHEN starts_with(n,term) THEN 1 ELSE 2 END AS score
    FROM terms WHERE strpos(n,term)>0
  )`;

// Missing information on either side cannot distinguish two names. Never use
// an invisible field to disambiguate an otherwise identical pair of rows.
const sameName='min(person) OVER(PARTITION BY dep,n)<>max(person) OVER(PARTITION BY dep,n)';
const sameVisiblePerson=`(${sameName}) AND (bool_or(sex IS NULL) OVER(PARTITION BY dep,n)
  OR min(person) OVER(PARTITION BY dep,n,sex)<>max(person) OVER(PARTITION BY dep,n,sex))`;
const visibleSex=(param:string)=>`CASE m.sex WHEN (${param}::text[])[1] THEN 'MALE' WHEN (${param}::text[])[2] THEN 'FEMALE' END`;
async function readPage(pool:PostgresTransaction,scope:string,grant:Grant,input:Input,offset:number,guard:Guard,indexed:boolean) {
  const session=guard(grant.sexCodes?11:10);
  if(!indexed&&(input.terms.length>2||!input.terms.some(t=>validNameTerm(t))))failP2016();
  const han=indexed&&input.terms.length===1&&/^\p{Script=Han}[\p{Script=Han}0-9]*$/u.test(input.terms[0]??'');
  const singleHan=han&&Array.from(input.terms[0]??'').length===1;
  const useReadings=indexed&&!han;
  const candidates=useReadings?indexedCandidates:han&&!singleHan?hanCandidates:'';
  const scores=singleHan?singleHanScores:han?hanScores:useReadings?indexedScores:literalScores;
  // A continuation overlaps the last returned relationship by one to detect
  // deactivation without a new tree. Always use the relationship's exact key
  // for the department lookup, including immediately after publication.
  const result=await pool.query<Result>(`WITH actor AS MATERIALIZED (${actorSql(session)}),
    snapshot AS MATERIALIZED (
      SELECT s.*,${indexed?`EXISTS (SELECT 1 FROM reporter_search.publication p
        WHERE p.source_scope=s.source_scope AND p.snapshot_version=s.snapshot_version
          AND p.member_count=s.member_count AND p.dictionary=$6)`:'true'} AS ready
      FROM directory.current_snapshot s,actor WHERE s.source_scope=$1
    ), ${candidates}
    visible AS ${indexed?'MATERIALIZED':''} (
      SELECT m.provider_user_id AS person,m.employee_id AS employee,m.nickname AS name,r.provider_department_id AS department,d.name AS label,
        ${grant.sexCodes?visibleSex('$10'):'NULL::text'} AS sex,
        lower(normalize(m.nickname,NFKC)) AS n, lower(normalize(d.name,NFKC)) AS dep
        ${singleHan?',$5::text AS term':han?',c.normalized':useReadings?',c.term,c.latin':''}
      FROM snapshot s
      ${candidates?indexedRelationships:literalRelationships}
      JOIN LATERAL (
        SELECT name FROM directory.department_current
        WHERE source_scope=r.source_scope AND snapshot_version=r.snapshot_version
          AND provider_department_id=r.provider_department_id LIMIT 1
      ) d ON true
      WHERE r.provider_department_id=ANY($3::text[]) AND m.account_status IN ('ACTIVE','UNKNOWN')
        AND m.nickname IS NOT NULL AND ($4::jsonb IS NULL OR $4::jsonb->>m.provider_user_id=m.employee_id)
        AND strpos(lower(normalize(d.name,NFKC)),$7)>0
        ${singleHan?singleHanFilter:useReadings?'AND strpos(lower(normalize(d.name,NFKC)),c.facet)>0':''}
    ), ${scores}, ranked AS (
      SELECT *,${han?'score':'min(score) OVER(PARTITION BY person)'} AS priority,
        ${grant.sexCodes?sameVisiblePerson:sameName} AS ambiguous
      FROM matches
    ), page AS (
      SELECT person,employee,name,department,label,sex,ambiguous,score FROM ranked
      ORDER BY priority,n COLLATE "C",person COLLATE "C",dep COLLATE "C",department COLLATE "C"
      LIMIT $9 OFFSET $8
    )
    SELECT s.snapshot_version AS version,to_char(s.fetched_at,'YYYY-MM-DD HH24:MI:SS') AS last_success_at,s.ready,
      (s.fetched_at < date_bin(interval '1 day',${reporterClock}-interval '90 seconds',timestamp '2000-01-01')
       OR (SELECT r.status='FAILED' AND r.completed_at>=s.fetched_at FROM directory.sync_run r
          WHERE r.source_scope=s.source_scope AND r.status<>'RUNNING' AND r.error_code IS DISTINCT FROM 'ACCESS_REVOKED'
          ORDER BY r.started_at DESC,r.run_id DESC LIMIT 1) IS TRUE) AS stale,
      COALESCE((SELECT json_agg(row_to_json(page)) FROM page),'[]'::json) AS rows
    FROM actor LEFT JOIN snapshot s ON true`,
    [scope,grant.principalId,grant.departmentIds,grant.people?JSON.stringify(Object.fromEntries(grant.people.map(p=>[p.person,p.employee]))):null,
     useReadings?JSON.stringify(queryAlternatives(input.terms)):input.terms[0],indexed?reporterDictionary:input.terms[1]??null,
     input.department,Math.max(0,offset-1),100,...(grant.sexCodes?[grant.sexCodes]:[]),...session.values]);
  if(!result.rows[0])failP2016('FORBIDDEN',403);
  if(result.rows[0].ready===false)return unavailable();
  return result.rows[0];
}

// Recheck the actor, version and every emitted row in one statement. The scalar
// lookup has one exact membership PK; a missing match must fail the whole page.
// A nested NOT EXISTS can become an anti-join over the *entire* directory when
// statistics lag behind a newly published snapshot.
async function recheck(pool:PostgresTransaction,scope:string,actor:string,version:string|null,rows:Row[],guard:Guard,codes?:string[]) {
  const session=guard(codes?6:5);
  const result=await pool.query<{same:boolean}>(`SELECT
     (SELECT snapshot_version FROM directory.current_snapshot WHERE source_scope=$1) IS NOT DISTINCT FROM $3::text
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS shown(person text,employee text,department text,name text,label text,sex text)
       WHERE (
         SELECT true FROM directory.membership_current r
         JOIN directory.member_current m USING(source_scope,snapshot_version,provider_user_id)
         JOIN directory.department_current d USING(source_scope,snapshot_version,provider_department_id)
         WHERE r.source_scope=$1 AND r.provider_user_id=shown.person AND r.provider_department_id=shown.department
           AND r.snapshot_version=$3 AND m.account_status IN ('ACTIVE','UNKNOWN')
           ${codes?'AND ('+visibleSex('$5')+') IS NOT DISTINCT FROM shown.sex':''}
           AND m.employee_id=shown.employee AND m.nickname=shown.name AND d.name=shown.label) IS NOT TRUE)
     AS same FROM (${actorSql(session)}) actor`,[scope,actor,version,JSON.stringify(rows),...(codes?[codes]:[]),...session.values]);
  if(!result.rows[0])failP2016('FORBIDDEN',403);
  return result.rows[0].same;
}

export function suggestionSigner({scope,secret}:SuggestionSettings,actor:string){
  return (...parts:unknown[])=>createHmac('sha256',secret)
    .update(JSON.stringify(['manual-suggestions/1',scope,actor,...parts])).digest('base64url');
}

export function createReporterSuggestions(settings:SuggestionSettings) {
  if(!settings.file||!settings.scope||!settings.secret||Buffer.byteLength(settings.secret)<16)return unavailable();
  const authority=authorityReader(settings);
  return async function suggestions(pool:PostgresTransaction,actor:string,request:Input,guard:Guard):Promise<ManualReporterSuggestionPage> {
    try {
      const {scope}=settings, access=authority(actor);
      const sign=suggestionSigner(settings,actor);
      const grantId=sign('grant',access);
      const indexed=settings.pinyinEnabled===true;
      const queryId=sign('query',grantId,request.terms,request.department,request.limit,...(indexed?[reporterDictionary]:[]));
      let offset=0, expires=Math.min(access.expires,Date.now()+lifetime),previous:string|undefined,version:string|undefined;
      if(request.cursor!==null) {
        const match=/^([1-9]\d{0,4})\.(\d{13})\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/u.exec(request.cursor);
        if(!match?.[5])return invalidCursor();
        offset=Number(match[1]);expires=Number(match[2]);version=match[3];previous=match[4];
        const expected=sign('cursor',queryId,offset,expires,version,previous);
        if(offset>40000||expires<=Date.now()||expires>Date.now()+lifetime||
          !timingSafeEqual(Buffer.from(expected),Buffer.from(match[5])))return invalidCursor();
      }
      const page=await readPage(pool,scope,access.grant,request,offset,guard,indexed);
      const currentVersion=page.version?sign('snapshot',grantId,page.version):null;
      if(version&&version!==currentVersion)return invalidCursor();
      const reference=(row:Row)=>sign('relationship',currentVersion,row.person,row.employee,row.department);
      const rows=page.rows;
      // No provider reads, queue insertion or contact access on a search page.
      if(settings.contactCacheKeyFile&&settings.candidateSexDictionary&&access.grant.sexCodes&&
          access.grant.selectionFields?.includes('SEX')&&page.version){
        const known=await candidateGenders(pool,scope,page.version,rows.map(row=>row.person),
          settings.contactCacheKeyFile,settings.candidateSexDictionary);
        for(const row of rows)row.sex=known.get(row.person)??null;
      }
      if(offset){
        const anchor=rows.shift();
        if(!anchor||reference(anchor)!==previous||!rows.length)return invalidCursor();
      }
      const groups=new Map<string,Group>(),seen=new Set<string>(),emitted:Row[]=[];
      const scores=new Map<ManualReporterSuggestion,number>();
      const state:ManualReporterSuggestionPage['state']=!page.version?'NOT_READY':rows.length?'READY':'EMPTY';
      const response={schema_version:1 as const,state,...(page.stale&&page.version?{stale:true as const}:{}),
        directory_version:currentVersion,last_success_at:page.last_success_at,groups:[] as Group[],next_cursor:null as string|null};
      for(const row of rows){
        // Keep one probe row even if future responses use shorter references.
        if(emitted.length===96)break;
        if(!seen.has(row.person)&&seen.size===request.limit)break;
        if(!row.name.trim()||!row.label.trim()||/[\p{Cc}\p{Cf}<>]/u.test(row.name+row.label))return unavailable();
        const existing=groups.get(row.department);
        const group:Group=existing??{department_ref:sign('department',currentVersion,row.department),department_name:row.label,people:[]};
        const suggestion={person_ref:sign('person',currentVersion,row.person,row.employee),relationship_ref:reference(row),
          display_name:row.name,ambiguous:row.ambiguous,...(row.sex?{sex:row.sex}:{})};
        scores.set(suggestion,row.score);
        group.people.push(suggestion);
        if(!existing){groups.set(row.department,group);response.groups.push(group);}
        // Reserve a maximum-length cursor even for an unusually wide single person.
        if(Buffer.byteLength(JSON.stringify(response))+208>pageBudget){
          group.people.pop();if(!existing)response.groups.pop();
          if(!emitted.length)return unavailable();
          break;
        }
        seen.add(row.person);emitted.push(row);
      }
      // A person may match different terms in two departments. Keep the stable
      // SQL cursor order separate from the score of each displayed relationship.
      const score=(item?:ManualReporterSuggestion)=>item?scores.get(item)??Infinity:Infinity;
      for(const group of response.groups)group.people.sort((a,b)=>score(a)-score(b));
      response.groups.sort((a,b)=>score(a.people[0])-score(b.people[0]));
      if(emitted.length<rows.length) {
        const last=emitted.at(-1);
        if(!last)return unavailable();
        const next=offset+emitted.length,anchor=reference(last);
        response.next_cursor=[next,expires,currentVersion,anchor,sign('cursor',queryId,next,expires,currentVersion,anchor)].join('.');
      }
      const same=await recheck(pool,scope,actor,page.version,emitted,guard,settings.contactCacheKeyFile?undefined:access.grant.sexCodes);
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
