import {formalSchema} from './platform/formal-database.mjs';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';
import {transactionP2016} from './p2-016-domain-contracts.mjs';

export const reporterSearchMigration='reporter_search/087_name_index';
export const reporterSearchChecksum='439968757eb2a7260297604c23d085d3504689e7427d52c754c730c5ed9279ad';
export const reporterDictionary='pinyin-pro@3.29.5/1';

export async function reporterSearchSignature(tx:PostgresTransaction){
  const row=await readCatalogRow<{digest:string}>(tx,`SELECT encode(sha256(convert_to(
    jsonb_agg(jsonb_build_array(c.relname,(
      SELECT jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
        a.attcollation::regcollation::text,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    ),(
      SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname COLLATE "C")
      FROM pg_constraint k WHERE k.conrelid=c.oid
    ),(
      SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid) COLLATE "C")
      FROM pg_index i WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready
    )) ORDER BY c.relname COLLATE "C")::text,'UTF8')),'hex') AS digest
    FROM pg_class c WHERE c.relnamespace=to_regnamespace('reporter_search')
      AND c.relname IN ('migration','publication','reading','prefix') AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relrowsecurity AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
      AND NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conrelid=c.oid AND (NOT k.convalidated OR NOT k.conenforced OR k.condeferrable))
    HAVING count(*)=4`,[]);
  if(!row?.digest)throw Error('REPORTER_SEARCH_SCHEMA_DRIFT');
  return row.digest;
}

export async function requireReporterSearch(tx:PostgresTransaction){
  if(formalSchema(tx))return;

  const signature=await reporterSearchSignature(tx);
  const valid=await tx.query(`SELECT 1 FROM reporter_search.migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
      AND (SELECT count(*) FROM reporter_search.migration)=1`,[reporterSearchMigration,reporterSearchChecksum,signature]);
  if(valid.rowCount!==1)throw Error('REPORTER_SEARCH_SCHEMA_DRIFT');
}

type Member={provider_user_id:string;nickname:string|null};
type Reading={person:string;alias:boolean;normalized:string;spelling:string;initials:string;syllables:string[]};
type Pinyin=typeof import('pinyin-pro').pinyin;

// A pronunciation here is a search aid only. Do not expand arbitrary polyphonic
// characters or generate a Cartesian product of possible readings of a name.
const checkedSurnames=new Map([
  ['单','shan'],['解','xie'],['仇','qiu'],['查','zha'],['区','ou'],['曾','zeng'],
  ['乐','yue'],['朴','piao'],['缪','miao'],['尉迟','yu'],
]);

export function compactReporterName(name:string){
  return name.normalize('NFKC').toLowerCase().replace(/[\s·'’-]/gu,'').replaceAll('ü','v');
}

// Only the first two keystrokes are materialized for mixed input. A single Han
// character can also start a query. Include literal infixes for the older API.
export function reporterPrefix(term:string){
  return term.match(/^\p{Script=Han}|^.{1,2}/us)?.[0]??'';
}

function indexMember(member:Member,pinyin:Pinyin){
  const person=member.provider_user_id,normalized=compactReporterName(member.nickname??'');
  const chars=[...normalized],prefixes=new Set<string>(),readings:Reading[]=[];
  for(let i=0;i<chars.length;i++)prefixes.add(reporterPrefix(chars.slice(i,i+2).join('')));
  const add=(syllables:string[],alias:boolean)=>{
    const initials=syllables.map(s=>[...s][0]).join(''),spelling=syllables.join('');
    readings.push({person,alias,normalized,spelling,initials,syllables});
    // Either an entire syllable or its initial may be followed by a Han
    // character. Non-Han names and unmapped characters stay searchable.
    for(const first of [chars[0],syllables[0],[...initials][0]]){
      if(!first)continue;
      for(const second of [chars[1],syllables[1]])prefixes.add(reporterPrefix(first+(second??'')));
    }
  };
  const syllables=pinyin(normalized,{type:'array',toneType:'none',v:true,surname:'off'});
  if(syllables.length!==chars.length||syllables.some(s=>!s)){
    add(chars,false);
  }else{
    add(syllables,false);
    const surname=checkedSurnames.get(chars.slice(0,2).join(''))??checkedSurnames.get(chars[0]??'');
    if(surname&&surname!==syllables[0])add([surname,...syllables.slice(1)],true);
  }
  return {readings,prefixes:[...prefixes].map(term=>({person,term}))};
}

// Called inside the directory publication transaction, under the same scope
// lock. The startup path below also covers a pre-087 snapshot with no refresh.
export async function rebuildReporterSearch(tx:PostgresTransaction,scope:string,version:string,members:Member[]){
  if((await tx.query(`SELECT 1 FROM reporter_search.publication
    WHERE source_scope=$1 AND snapshot_version=$2 AND dictionary=$3 AND member_count=$4`,
    [scope,version,reporterDictionary,members.length])).rowCount)return;
  const {pinyin}=await import('pinyin-pro');
  await tx.query('DELETE FROM reporter_search.publication WHERE source_scope=$1',[scope]);
  const publication=await tx.query(`INSERT INTO reporter_search.publication
    SELECT source_scope,snapshot_version,$3,member_count FROM directory.current_snapshot
    WHERE source_scope=$1 AND snapshot_version=$2 AND member_count=$4`,[scope,version,reporterDictionary,members.length]);
  if(publication.rowCount!==1)throw Error('REPORTER_SEARCH_SNAPSHOT_INVALID');
  for(let i=0;i<members.length;i+=500){
    const batch=members.slice(i,i+500).map(member=>indexMember(member,pinyin));
    await tx.query(`INSERT INTO reporter_search.reading
      SELECT $1,person,alias,normalized,spelling,initials,syllables FROM jsonb_to_recordset($2) AS r(
        person text,alias boolean,normalized text,spelling text,initials text,syllables text[])`,
      [scope,JSON.stringify(batch.flatMap(b=>b.readings))]);
    await tx.query(`INSERT INTO reporter_search.prefix
      SELECT $1,term,person FROM jsonb_to_recordset($2) AS k(term text,person text)`,
      [scope,JSON.stringify(batch.flatMap(b=>b.prefixes))]);
  }
}

export async function initializeReporterSearch(pool:PostgresPool,scope:string){
  await requireReporterSearch(pool);
  await transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL lock_timeout='3s'");
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['THIRD_STAFF_DIRECTORY_SYNC:'+scope]);
    const snapshot=(await tx.query<{snapshot_version:string}>(`SELECT s.snapshot_version
      FROM directory.current_snapshot s WHERE s.source_scope=$1 AND NOT EXISTS(
        SELECT 1 FROM reporter_search.publication k WHERE k.source_scope=s.source_scope
          AND k.snapshot_version=s.snapshot_version AND k.dictionary=$2 AND k.member_count=s.member_count)
      FOR UPDATE`,[scope,reporterDictionary])).rows[0];
    if(!snapshot)return;
    const {rows}=await tx.query<Member>(`SELECT provider_user_id,nickname FROM directory.member_current
      WHERE source_scope=$1 AND snapshot_version=$2`,[scope,snapshot.snapshot_version]);
    await rebuildReporterSearch(tx,scope,snapshot.snapshot_version,rows);
  });
}
