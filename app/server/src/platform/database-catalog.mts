import {createHash} from 'node:crypto';
import type {PostgresTransaction} from './postgres-pool.mjs';

// OIDs, physical addresses, planner statistics and sequence values vary between
// installations. Keep the object definitions, ownership and security attributes.
const inventory = `WITH ns AS MATERIALIZED (
  SELECT oid,nspname,nspowner,nspacl FROM pg_namespace
  WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
), owner_role AS (SELECT datdba FROM pg_database WHERE datname=current_database()),
rels AS MATERIALIZED (
  SELECT c.*,n.nspname AS ns FROM pg_class c JOIN ns n ON n.oid=c.relnamespace
), objects(kind,namespace,object_name,definition) AS (
  SELECT 'schema',nspname::text,'',jsonb_build_array(nspowner=datdba,nspowner='pg_database_owner'::regrole,CASE WHEN nspacl=acldefault('n',nspowner) THEN NULL ELSE nspacl::text END) FROM ns CROSS JOIN owner_role
  UNION ALL
  SELECT 'relation',ns,relname,jsonb_build_array(relkind,relowner=datdba,relpersistence,relrowsecurity,relforcerowsecurity,
    relreplident,relispartition,reloptions,relacl::text,amname,
    CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(c.oid,false) END)
    FROM rels c CROSS JOIN owner_role LEFT JOIN pg_am am ON am.oid=c.relam
  UNION ALL
  SELECT 'column',c.ns,c.relname||'.'||a.attname,jsonb_build_array(
    row_number() OVER(PARTITION BY c.oid ORDER BY a.attnum),format_type(a.atttypid,a.atttypmod),
    a.attnotnull,a.attidentity,a.attgenerated,a.attstorage,a.attcompression,a.attacl::text,
    CASE WHEN a.attcollation<>0 THEN a.attcollation::regcollation::text END,pg_get_expr(d.adbin,d.adrelid,false))
    FROM rels c JOIN pg_attribute a ON c.oid=a.attrelid AND a.attnum>0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE c.relkind IN ('r','p','v','m','f','c')
  UNION ALL
  SELECT 'constraint',n.nspname,coalesce(c.relname::text,t.typname::text,'')||'.'||k.conname,
    jsonb_build_array(k.contype,k.condeferrable,k.condeferred,k.convalidated,k.conenforced,k.connoinherit,
    -- PostgreSQL can regroup equivalent ANDs when restoring a BETWEEN constraint.
    -- Use the catalog's own precedence-aware rendering for both fresh and restored databases.
    k.confupdtype,k.confdeltype,k.confmatchtype,pg_get_constraintdef(k.oid,true))
    FROM pg_constraint k JOIN ns n ON n.oid=k.connamespace LEFT JOIN rels c ON c.oid=k.conrelid
    LEFT JOIN pg_type t ON t.oid=k.contypid
  UNION ALL
  SELECT 'index',c.ns,c.relname,jsonb_build_array(i.indisunique,i.indisprimary,i.indisvalid,i.indisready,i.indislive,
    i.indnullsnotdistinct,i.indisreplident,pg_get_indexdef(i.indexrelid))
    FROM pg_index i JOIN rels c ON c.oid=i.indexrelid
  UNION ALL
  SELECT 'trigger',c.ns,c.relname||'.'||t.tgname,jsonb_build_array(t.tgenabled,pg_get_triggerdef(t.oid,false))
    FROM pg_trigger t JOIN rels c ON c.oid=t.tgrelid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'disabled-system-trigger',c.ns,c.relname,to_jsonb(t.tgenabled::text) FROM pg_trigger t
    JOIN rels c ON c.oid=t.tgrelid WHERE t.tgisinternal AND t.tgenabled<>'O'
  UNION ALL
  SELECT 'routine',n.nspname,pr.proname||'('||pg_get_function_identity_arguments(pr.oid)||')',
    jsonb_build_array(pr.proowner=datdba,pr.proacl::text,pr.prosecdef,pr.provolatile,pr.proconfig,pr.prokind,
      CASE WHEN pr.prokind<>'a' THEN pg_get_functiondef(pr.oid) END)
    FROM pg_proc pr JOIN ns n ON n.oid=pr.pronamespace CROSS JOIN owner_role
  UNION ALL
  SELECT 'sequence',c.ns,c.relname,jsonb_build_array(s.seqtypid::regtype::text,s.seqstart,s.seqincrement,s.seqmax,s.seqmin,
    s.seqcache,s.seqcycle,d.deptype,r.ns,r.relname,a.attname)
    FROM pg_sequence s JOIN rels c ON c.oid=s.seqrelid
    LEFT JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype IN ('a','i')
    LEFT JOIN rels r ON r.oid=d.refobjid LEFT JOIN pg_attribute a ON a.attrelid=d.refobjid AND a.attnum=d.refobjsubid
  UNION ALL
  SELECT 'type',n.nspname,t.typname,jsonb_build_array(t.typtype,t.typowner=datdba,t.typacl::text)
    FROM pg_type t JOIN ns n ON n.oid=t.typnamespace CROSS JOIN owner_role WHERE t.typrelid=0 AND t.typelem=0
  UNION ALL
  SELECT 'policy',c.ns,c.relname||'.'||p.polname,jsonb_build_array(p.polcmd,p.polpermissive,p.polroles,
    pg_get_expr(p.polqual,c.oid),pg_get_expr(p.polwithcheck,c.oid)) FROM pg_policy p JOIN rels c ON c.oid=p.polrelid
  UNION ALL
  SELECT 'extension','',extname,to_jsonb(extversion) FROM pg_extension WHERE extname<>'plpgsql'
  UNION ALL
  SELECT 'event-trigger','',evtname,to_jsonb(evtenabled) FROM pg_event_trigger
  UNION ALL
  SELECT 'default-acl',coalesce(n.nspname,''),d.defaclobjtype::text,to_jsonb(d.defaclacl::text)
    FROM pg_default_acl d LEFT JOIN ns n ON n.oid=d.defaclnamespace
  UNION ALL
  SELECT 'rule',c.ns,c.relname||'.'||r.rulename,to_jsonb(pg_get_ruledef(r.oid)) FROM pg_rewrite r JOIN rels c ON c.oid=r.ev_class
  UNION ALL
  SELECT 'collation',n.nspname,c.collname,to_jsonb(c.collprovider) FROM pg_collation c JOIN ns n ON n.oid=c.collnamespace
  UNION ALL SELECT 'publication','',pubname,to_jsonb(puballtables) FROM pg_publication
  UNION ALL SELECT 'server','',srvname,to_jsonb(srvtype) FROM pg_foreign_server
)
SELECT kind, namespace, object_name, encode(sha256(convert_to(definition::text,'UTF8')),'hex') AS signature
  FROM objects ORDER BY kind COLLATE "C",namespace COLLATE "C",object_name COLLATE "C",definition::text COLLATE "C"`;

export type CatalogEntry = {kind:string; namespace:string; object_name:string; signature:string};

export async function readPhysicalCatalog(tx:PostgresTransaction) {
  const {rows}=await tx.query<CatalogEntry>(inventory);
  const digest=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return {digest,rows};
}

// Only the comparison harness needs every object name. During startup use
// the same sorted projection and exact bytes, returning a single digest.
export async function physicalDigest(tx:PostgresTransaction){
 const result=await tx.query<{digest:string}>(`SELECT encode(sha256(convert_to(
    array_to_json(array_agg(entry))::text,'UTF8')),'hex') AS digest FROM (${inventory}) entry`);
 return result.rows[0]?.digest;
}

export async function requireEmptyDatabase(tx:PostgresTransaction){
  const {rows}=await readPhysicalCatalog(tx);
  if(rows.length!==1||rows[0]?.kind!=='schema'||rows[0].namespace!=='public'
    ||(await tx.query(`SELECT 1 FROM pg_largeobject_metadata
      UNION ALL SELECT 1 FROM pg_depend dep JOIN pg_namespace n ON dep.refclassid='pg_namespace'::regclass AND dep.refobjid=n.oid
        WHERE n.nspname='public' LIMIT 1`)).rowCount)throw Error('DB_NOT_EMPTY');
}
