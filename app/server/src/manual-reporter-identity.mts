import {formalSchema} from './platform/formal-database.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';
import {applicationMemberId} from './wecom-application-member.mjs';
import {applicationMemberBinding} from './yxx-application-member-auth.mjs';
import {contactKey,seal,open} from './manual-reporter-contacts.mjs';

export const identityMigration='reporter_private/092_directory_identity';
export const identityChecksum='31004248789132900dcb32d4a9f96348b0aa61fd12aba55da678685786c16129';
export async function identitySignature(tx:PostgresTransaction){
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
    FROM pg_class c WHERE c.relnamespace=to_regnamespace('reporter_private')
      AND c.relname IN ('identity_migration','identity_candidate','manual_identity') AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relrowsecurity AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
      AND NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conrelid=c.oid AND (NOT k.convalidated OR NOT k.conenforced OR k.condeferrable))
    HAVING count(*)=3`,[]);
  if(!row?.digest)throw Error('REPORTER_PRIVATE_SCHEMA_DRIFT');
  return row.digest;
}

export async function requireIdentityDirectory(tx:PostgresTransaction){
  if(formalSchema(tx))return;

  const signature=await identitySignature(tx);
  const valid=await tx.query(`SELECT 1 FROM reporter_private.identity_migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
      AND (SELECT count(*) FROM reporter_private.identity_migration)=1`,[identityMigration,identityChecksum,signature]);
  if(valid.rowCount!==1)throw Error('REPORTER_PRIVATE_SCHEMA_DRIFT');
}

type Source={corpId:string;agentId:string};
type Member={provider_user_id:string;employee_id:string;account_status:string;nickname:string|null};
type Origin={provider_user_id:string;provider_wecom_id:string|null};
type Identity={person:string;employee:string;version:string;generation:string;owner:string;box:string;name:string};

// Only the worker sees the complete unfiltered source. Count collisions before
// quarantine so an excluded employee cannot make a second identity look unique.
export async function publishIdentities(tx:PostgresTransaction,scope:string,version:string,people:readonly Member[],
  origin:readonly Origin[],file:string,entry:Source,secret:string){
  const key=contactKey(file);
  const ids=new Map<string,string>(),seen=new Set<string>(),ambiguous=new Set<string>();
  for(const m of origin){
    const id=m.provider_wecom_id;
    if(!id||!applicationMemberId(id))continue;
    if(seen.has(id))ambiguous.add(id);
    seen.add(id);ids.set(m.provider_user_id,id);
  }
  const entries:{person:string;employee:string;owner:string;box:string}[]=[];
  for(const m of people){
    const person=m.provider_user_id,employee=m.employee_id,id=ids.get(person);
    if(!id||ambiguous.has(id)||m.account_status==='INACTIVE'||!m.nickname?.trim())continue;
    entries.push({person,employee,owner:applicationMemberBinding(secret,entry,id,null),
      box:seal(key,scope,{person,employee,version},'identity',id)});
  }
  const values=[scope,JSON.stringify(entries)];
  // Once absent, reassigned, disabled or conflicted, an identity may never
  // inherit an old ticket through a subsequent reuse of either identifier.
  await tx.query(`DELETE FROM reporter_private.identity_candidate c WHERE c.source_scope=$1
    AND NOT EXISTS(SELECT FROM jsonb_to_recordset($2::jsonb) u(person text,employee text,owner text)
      WHERE (u.person,u.employee,u.owner)=(c.person,c.employee,c.owner_hash))`,values);
  await tx.query(`INSERT INTO reporter_private.identity_candidate(source_scope,person,employee,owner_hash,open_box)
    SELECT $1,person,employee,owner,box FROM jsonb_to_recordset($2::jsonb) u(person text,employee text,owner text,box text)
    ON CONFLICT(source_scope,person) DO UPDATE SET open_box=excluded.open_box`,values);
}

export async function candidate(tx:PostgresTransaction,scope:string,lookup:{person:string}|{owner:string},file:string,entry:Source,secret:string){
  const row=(await tx.query<Identity>(`SELECT c.person,c.employee,c.generation::text,c.owner_hash AS owner,c.open_box AS box,
    m.nickname AS name,m.snapshot_version AS version FROM reporter_private.identity_candidate c
    JOIN directory.member_current m ON m.source_scope=c.source_scope AND m.provider_user_id=c.person AND m.employee_id=c.employee
    JOIN directory.current_snapshot s ON s.source_scope=m.source_scope AND s.snapshot_version=m.snapshot_version
    WHERE c.source_scope=$1 AND ${'person' in lookup?'c.person':'c.owner_hash'}=$2
      AND m.account_status<>'INACTIVE' AND s.fetched_at>platform.local_now()-interval '7 days'`,
    [scope,'person' in lookup?lookup.person:lookup.owner])).rows[0];
  if(!row)return null;
  const openId=open(contactKey(file),scope,row,'identity',row.box);
  if(!applicationMemberId(openId)||applicationMemberBinding(secret,entry,openId,null)!==row.owner)return null;
  return {openId,generation:row.generation,person:row.person,employee:row.employee,name:row.name,version:row.version};
}

export async function checkGeneration(tx:PostgresTransaction,scope:string,person:string,generation:string,lock=false){
  const result=await tx.query(`SELECT 1 FROM reporter_private.identity_candidate c JOIN directory.current_snapshot s USING(source_scope)
    WHERE c.source_scope=$1 AND c.person=$2 AND c.generation=$3 AND s.fetched_at>platform.local_now()-interval '7 days'
    ${lock?'FOR SHARE OF c,s':''}`,[scope,person,generation]);
  return result.rowCount===1;
}
