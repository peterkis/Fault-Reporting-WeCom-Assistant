import {FOLLOW_UP_MIGRATION_ID,followUpChecksum} from '../app/server/scripts/workbench-follow-up-schedules-migrate.mjs';
import {FOLLOW_UP_DUE_MIGRATION_ID} from '../app/server/scripts/workbench-follow-up-due-migrate.mjs';
const reminderMigrations=[FOLLOW_UP_MIGRATION_ID,FOLLOW_UP_DUE_MIGRATION_ID];
import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createYxxH5Runtime,validateYxxH5RuntimeOptions,createYxxH5RequestAuthentication} from '../app/server/src/yxx-h5-runtime.mjs';
import {readWorkbenchH5RuntimeOptions,readHumanWorkbenchConfiguration,workbenchRoleEnvironment} from '../app/server/src/human-workbench-configuration.mjs';
import {createPostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {workbenchTestSettings} from './helpers/human-workbench-test-settings.mjs';
import {createYxxH5Media} from '../app/server/src/yxx-h5-media.mjs';
import type {H5MediaPrivateStore} from '../contracts/yxx_h5_media_contracts.js';
import {createSourceFile,createPrinter,factory,isImportDeclaration,ScriptKind,ScriptTarget} from 'typescript';
import {createHash} from 'node:crypto';
import {yxxIdentityConfigHash} from '../app/server/src/p2-g2-yixiaoxiu-delegated-identity.mjs';
import {requireServiceClosureSchema,SERVICE_CLOSURE_MIGRATION_ID} from '../app/server/scripts/service-closure-migrate.mjs';
import {COMPLETION_DISMISSAL_MIGRATION_ID} from '../app/server/scripts/completion-dismissal-migrate.mjs';
import {NOTIFICATION_VOCABULARY_MIGRATION_ID} from '../app/server/scripts/notification-vocabulary-migrate.mjs';
import {SYSTEM_CLOSURE_RESTORE_MIGRATION_ID} from '../app/server/scripts/system-closure-restore-migrate.mjs';
import type {CatalogSnapshot} from '../app/server/src/platform/postgres-catalog.mjs';
import {TICKET_TERMINAL_AT_MIGRATION_ID,type TicketTerminalCatalogRow} from '../app/server/scripts/ticket-terminal-at-migrate.mjs';
import {FK_INDEXES_MIGRATION_ID,FK_INDEX_TARGETS} from '../app/server/scripts/fk-indexes-migrate.mjs';
import {CLAIM_INDEX_MIGRATION} from '../app/server/scripts/skip-locked-claims-migrate.mjs';
import {WORKBENCH_READ_INDEXES_MIGRATION_ID} from '../app/server/scripts/workbench-read-indexes-migrate.mjs';
import {RETENTION_TIME_CONTRACT_MIGRATION_ID,RETENTION_INDEX_TARGETS} from '../app/server/scripts/retention-and-time-contract-migrate.mjs';
import {REALTIME_STREAM_TAIL_MIGRATION_ID} from '../app/server/scripts/realtime-stream-tail-migrate.mjs';

const privatePath=join(tmpdir(),'yxx-h5-runtime-private');
const h5Env={YIXIAOXIU_H5_ENABLED:'true',YIXIAOXIU_H5_PRIVATE_ROOT:privatePath,YIXIAOXIU_H5_MEDIA_KEY_HEX:'12'.repeat(32),
  // The readiness-only harness checks file ownership; it never runs a codec.
  YIXIAOXIU_H5_FFMPEG_PATH:process.env.H5_MEDIA_FFMPEG??process.execPath,YIXIAOXIU_H5_FFPROBE_PATH:process.env.H5_MEDIA_FFPROBE??process.execPath};
const isolatedSchemaUrl='postgres://synthetic:synthetic@127.0.0.1:9/p2_015_h5_no_connection';
const releaseProbe="SELECT 1 WHERE to_regclass('platform.release_version') IS NOT NULL";
const pool=()=>createPostgresPool({connectionString:isolatedSchemaUrl,max:1,connectionTimeoutMillis:100});

interface SchemaRow {migration_id?:string;checksum_sha256?:string;record?:boolean;termination?:boolean;baseline?:boolean;column?:boolean;ready?:boolean;structural_match_count?:number;retention_index_count?:number;local_now_ok?:boolean;physical_epoch_ok?:boolean;legacy_expiry_absent?:boolean;epoch_expiry_valid?:boolean}
interface ClaimCatalog {marker:string|null;prerequisites:boolean;previews:boolean;thumbnail:boolean;objects:{qualified:string;oid:string;exact:boolean}[]}
interface AbsentReadIndexCatalog {receipts:null;objects:[]}
function absentReadIndexes(){
  return {rowCount:1,rows:[{snapshot:{receipts:null,objects:[]}} satisfies CatalogSnapshot<AbsentReadIndexCatalog>]};
}
interface SchemaDatabase {query:(sql:string,values?:readonly unknown[])=>Promise<{rowCount:number;rows:(SchemaRow|CatalogSnapshot<TicketTerminalCatalogRow|ClaimCatalog|AbsentReadIndexCatalog>)[]}>}
const moduleData=(body:string)=>'data:text/javascript;base64,'+Buffer.from(body).toString('base64');
/** Preserve compiled business imports; replace only named process/DB launch leaves. */
async function importRole(moduleName:string,overrides:Readonly<Record<string,string>>,processUrl:string){
  const roleUrl=new URL('../app/server/scripts/'+moduleName+'.mjs',import.meta.url);
  const source=createSourceFile(roleUrl.pathname,await readFile(roleUrl,'utf8'),ScriptTarget.ES2022,true,ScriptKind.JS);
  const statements=source.statements.map(statement=>{
    if(!isImportDeclaration(statement)||!('text' in statement.moduleSpecifier)||typeof statement.moduleSpecifier.text!=='string')return statement;
    const specifier=statement.moduleSpecifier.text;
    const target=overrides[specifier]??(specifier.startsWith('.')?new URL(specifier,roleUrl).href:specifier);
    return factory.updateImportDeclaration(statement,statement.modifiers,statement.importClause,factory.createStringLiteral(target),statement.attributes);
  });
  const module:unknown=await import(moduleData('import process from '+JSON.stringify(processUrl)+';\n'+createPrinter().printFile(factory.updateSourceFile(source,statements))));
  return module;
}
/** Exercise current roles' public main; the actual beforeReady guard remains real. */
async function roleBeforeReady(moduleName:'human-workbench-role'|'p2-016-process-role',role:'worker'|'gateway',environment:NodeJS.ProcessEnv){
  const processUrl=moduleData('export default {env:globalThis.process.env,argv:[],send(){return true},once(){},exit(){throw Error("UNEXPECTED_PROCESS_EXIT")}};');
  const launchUrl=moduleData('export function runWorker(options){return options} export function runApp(){throw Error("UNEXPECTED_APP_START")} export function runGateway(options){return options}');
  const module=await importRole(moduleName,{'./p2-g1-process-role.mjs':launchUrl,'./workbench-role-services.mjs':launchUrl},processUrl);
  assert.ok(module&&typeof module==='object'&&'main' in module&&typeof module.main==='function');
  const names=[...new Set([...Object.keys(environment),...Object.keys(h5Env),'YIXIAOXIU_H5_PERFORMANCE_ENABLED','YIXIAOXIU_H5_PROGRESS_ENABLED','YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT','APP_SECRET','WECOM_BOT_SECRET','THIRD_STAFF_DIRECTORY_ENABLED','P2_G1_GATEWAY_ENABLED','P2_G1_SENDER_ENABLED'])];
  const original=new Map(names.map(name=>[name,process.env[name]]));
  let options:unknown;
  try{
    for(const name of names){const value=environment[name];if(value===undefined)delete process.env[name];else process.env[name]=value;}
    options=await Reflect.apply(module.main,undefined,[['--role='+role],{fetchImpl:async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');},clientFactory:()=>{throw Error('UNEXPECTED_GATEWAY_START');}}]);
  }finally{for(const [name,value]of original){if(value===undefined)delete process.env[name];else process.env[name]=value;}}
  assert.ok(options&&typeof options==='object'&&'beforeReady' in options&&typeof options.beforeReady==='function');
  const beforeReady=options.beforeReady;
  return async(database:SchemaDatabase)=>{
    const saved=new Map(names.map(name=>[name,process.env[name]]));
    try{for(const name of names){const value=environment[name];if(value===undefined)delete process.env[name];else process.env[name]=value;}await Reflect.apply(beforeReady,undefined,[{pool:database}]);}
    finally{for(const [name,value]of saved){if(value===undefined)delete process.env[name];else process.env[name]=value;}}
  };
}
async function workerBeforeReady(h5:NodeJS.ProcessEnv){
  return roleBeforeReady('human-workbench-role','worker',{PILOT_DATABASE_URL:isolatedSchemaUrl,WORKBENCH_RUNTIME_PROFILE:'human-v1',WORKBENCH_ROLE_SETTINGS:JSON.stringify({role:'WORKER',transportEnabled:false,botId:'synthetic-worker-bot'}),
    PILOT_LOG_IDENTITY_HASH_KEY:'synthetic-worker-identity-key',P2_016_REPORTER_HMAC_SECRET:'synthetic-worker-reporter-secret'.repeat(2),...h5});
}
function schemaPool(migrations:ReadonlySet<string>,catalog:{record?:boolean;termination?:boolean;checksum?:string;completionChecksum?:string;baseline?:boolean;vocabularyChecksum?:string;vocabularyBaseline?:boolean;restoreChecksum?:string;restoreColumn?:boolean;terminalChecksum?:string;terminalColumns?:boolean;terminalConstraint?:boolean;terminalIndex?:boolean;fkChecksum?:string;fkMatchCount?:number;retentionChecksum?:string;retentionIndexCount?:number;localNowOk?:boolean;physicalEpochOk?:boolean;legacyExpiryAbsent?:boolean;epochExpiryValid?:boolean}={}){
  const queried:string[][]=[];
  return {queried,query:async(sql:string,values?:readonly unknown[])=>{
    // This fixture models v4 without the formal release ledger, independent of the runner's own database.
    if(sql===releaseProbe)return {rowCount:0,rows:[]};
    if(values?.[0]===FOLLOW_UP_MIGRATION_ID){
      assert.match(sql,/follow_up_current_time_pair/u);assert.match(sql,/follow_up_revision_time_pair/u);
      const rows=migrations.has(FOLLOW_UP_MIGRATION_ID)?[{checksum_sha256:await followUpChecksum(),
        current_table:'pilot_ticket.follow_up_schedule',revision_table:'pilot_ticket.follow_up_schedule_revision',
        current_time_pair:true,revision_time_pair:true}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[0]===FOLLOW_UP_DUE_MIGRATION_ID){
      assert.match(sql,/^SELECT checksum_sha256 FROM platform\.schema_migration/u);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/053_workbench_follow_up_due_signals.sql',import.meta.url),'utf8')).digest('hex');
      const rows=migrations.has(FOLLOW_UP_DUE_MIGRATION_ID)?[{checksum_sha256:checksum}]:[];
      return {rowCount:rows.length,rows};
    }
    if(sql.includes("to_regclass('pilot_ticket.follow_up_due_signal')")){
      assert.match(sql,/follow_up_due_signal_revision_fk/u);assert.match(sql,/follow_up_due_signal_positive_version/u);
      return {rowCount:1,rows:[{ready:migrations.has(FOLLOW_UP_DUE_MIGRATION_ID)}]};
    }
    if(sql.includes("migration_id='070_workbench_media_video_thumbnails'")){
      assert.match(sql,/web_media_thumbnail_state/u);
      return {rowCount:1,rows:[{ready:migrations.has('070_workbench_media_video_thumbnails')}]};
    }
    if(sql.includes("migration_id='069_h5_media_conversion_diagnostics'")){
      assert.match(sql,/conversion_error_stage/u);
      return {rowCount:1,rows:[{ready:migrations.has('069_h5_media_conversion_diagnostics')}]};
    }
    if(values?.[0]===SERVICE_CLOSURE_MIGRATION_ID){
      assert.match(sql,/^SELECT checksum_sha256,/u);assert.match(sql,/to_regclass\('pilot_ticket\.closure_record'\)/u);
      queried.push([SERVICE_CLOSURE_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/071_unified_service_closure.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(SERVICE_CLOSURE_MIGRATION_ID)?[{migration_id:SERVICE_CLOSURE_MIGRATION_ID,checksum_sha256:catalog.checksum??checksum,record:catalog.record??true,termination:catalog.termination??true}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[0]===COMPLETION_DISMISSAL_MIGRATION_ID){
      assert.match(sql,/^SELECT checksum_sha256,/u);assert.match(sql,/to_regclass\('pilot_ticket\.completion_dismissal_baseline'\)/u);
      queried.push([COMPLETION_DISMISSAL_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/072_ticket_completion_dismissal.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(COMPLETION_DISMISSAL_MIGRATION_ID)?[{checksum_sha256:catalog.completionChecksum??checksum,baseline:catalog.baseline??true}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[0]===NOTIFICATION_VOCABULARY_MIGRATION_ID){
      assert.match(sql,/^SELECT checksum_sha256,/u);assert.match(sql,/to_regclass\('pilot_ticket\.notification_vocabulary_baseline'\)/u);
      queried.push([NOTIFICATION_VOCABULARY_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/073_notification_vocabulary.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(NOTIFICATION_VOCABULARY_MIGRATION_ID)?[{checksum_sha256:catalog.vocabularyChecksum??checksum,baseline:catalog.vocabularyBaseline??true}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[0]===SYSTEM_CLOSURE_RESTORE_MIGRATION_ID){
      assert.match(sql,/^SELECT checksum_sha256,/u);assert.match(sql,/column_name='restore_source'/u);
      queried.push([SYSTEM_CLOSURE_RESTORE_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/074_system_closure_restore.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(SYSTEM_CLOSURE_RESTORE_MIGRATION_ID)?[{checksum_sha256:catalog.restoreChecksum??checksum,column:catalog.restoreColumn??true}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[0]===TICKET_TERMINAL_AT_MIGRATION_ID){
      assert.match(sql,/^\s*WITH caller_path AS MATERIALIZED/u);assert.match(sql,/FROM rendered\s+WHERE pg_catalog\.set_config/u);assert.match(sql,/FROM \(WITH cons AS/u);assert.match(sql,/ticket_terminal_status_check/u);assert.match(sql,/AS ready/u);
      queried.push([TICKET_TERMINAL_AT_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/075_ticket_terminal_at.sql',import.meta.url))).digest('hex');
      const snapshot=migrations.has(TICKET_TERMINAL_AT_MIGRATION_ID)?{checksum_sha256:catalog.terminalChecksum??checksum,ready:catalog.terminalColumns!==false&&catalog.terminalConstraint!==false&&catalog.terminalIndex!==false}:null;
      return {rowCount:1,rows:[{snapshot} satisfies CatalogSnapshot<TicketTerminalCatalogRow>]};
    }
    if(values?.[0]===WORKBENCH_READ_INDEXES_MIGRATION_ID){
      queried.push([WORKBENCH_READ_INDEXES_MIGRATION_ID]);
      return absentReadIndexes();
    }
    if(values?.[0]===CLAIM_INDEX_MIGRATION){
      queried.push([CLAIM_INDEX_MIGRATION]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/079_skip_locked_claims.sql',import.meta.url))).digest('hex');
      const previews=migrations.has('066_yixiaoxiu_h5_media_previews');
      const names=['communication.delivery_claim_priority_epoch_idx','communication.delivery_sending_recovery_epoch_idx',
        'intake.channel_leg_missing_binding_idx',previews?'intake.web_media_pending_derivative_idx':'intake.web_media_pending_playback_claim_idx'];
      const marker=migrations.has(CLAIM_INDEX_MIGRATION)?checksum:null;
      return {rowCount:1,rows:[{snapshot:{marker,prerequisites:migrations.has(FK_INDEXES_MIGRATION_ID)&&migrations.has(RETENTION_TIME_CONTRACT_MIGRATION_ID),previews,thumbnail:previews,
        objects:marker?names.map((qualified,index)=>({qualified,oid:String(index+1),exact:true})):[]}} satisfies CatalogSnapshot<ClaimCatalog>]};
    }
    if(values?.[1]===FK_INDEXES_MIGRATION_ID){
      assert.match(sql,/^\s*SELECT/u);assert.match(sql,/jsonb_to_recordset/u);
      queried.push([FK_INDEXES_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/076_fk_indexes.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(FK_INDEXES_MIGRATION_ID)?[{checksum_sha256:catalog.fkChecksum??checksum,structural_match_count:catalog.fkMatchCount??FK_INDEX_TARGETS.length}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[0]===REALTIME_STREAM_TAIL_MIGRATION_ID){
      assert.match(sql,/^SELECT checksum_sha256,/u);assert.match(sql,/pg_catalog\.pg_index/u);
      queried.push([REALTIME_STREAM_TAIL_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/078_realtime_stream_tail.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(REALTIME_STREAM_TAIL_MIGRATION_ID)?[{checksum_sha256:checksum,ready:true}]:[];
      return {rowCount:rows.length,rows};
    }
    if(values?.[2]===RETENTION_TIME_CONTRACT_MIGRATION_ID){
      assert.match(sql,/^\s*SELECT/u);assert.match(sql,/local_now/u);
      queried.push([RETENTION_TIME_CONTRACT_MIGRATION_ID]);
      const checksum=createHash('sha256').update(await readFile(new URL('../database/migrations/077_retention_and_time_contract.sql',import.meta.url))).digest('hex');
      const rows:SchemaRow[]=migrations.has(RETENTION_TIME_CONTRACT_MIGRATION_ID)?[{checksum_sha256:catalog.retentionChecksum??checksum,retention_index_count:catalog.retentionIndexCount??11,local_now_ok:catalog.localNowOk??true,physical_epoch_ok:catalog.physicalEpochOk??true,legacy_expiry_absent:catalog.legacyExpiryAbsent??true,epoch_expiry_valid:catalog.epochExpiryValid??true}]:[];
      return {rowCount:rows.length,rows};
    }
    assert.match(sql,/^SELECT migration_id FROM platform\.schema_migration WHERE migration_id\s*(?:IN|=\s*ANY)/u);
    const parameter=values?.[0];
    const required=Array.isArray(parameter)?parameter.map(value=>{assert.equal(typeof value,'string');return String(value);}):[...sql.matchAll(/'(\d{3}_[a-z0-9_]+)'/gu)].map(match=>match[1]??'');
    assert.ok(required.length>0);queried.push(required);
    const rows:SchemaRow[]=required.filter(id=>migrations.has(id)).map(migration_id=>({migration_id}));return {rowCount:rows.length,rows};
  }};
}

/** Keep the P2016 extension and its real schema guards; replace only the G1 host lifecycle. */
async function workbenchReadiness(database:ReturnType<typeof pool>,h5Options:ReturnType<typeof readWorkbenchH5RuntimeOptions>,withRequestHandler=false){
  const runtimeUrl=new URL('../app/server/src/p2-016-runtime.mjs',import.meta.url);
  const data=(body:string)=>'data:text/javascript;base64,'+Buffer.from(body).toString('base64');
  const hostUrl=data(`export function createP2G1Runtime(options){
    const extension=options.extensionFactory({controlService:{},realtime:{wakeup(){}},queryService:{},commandFacade:{},authorization:{}});
    return {readiness:()=>extension.readiness({ok:true,checks:{host:true}}),stop:async()=>({stopped:true}),observability:{recordProjection(){}}};
  }`);
  const source=createSourceFile(runtimeUrl.pathname,await readFile(runtimeUrl,'utf8'),ScriptTarget.ES2022,true,ScriptKind.JS);
  const statements=source.statements.map(statement=>{
    if(!isImportDeclaration(statement)||!('text' in statement.moduleSpecifier)||typeof statement.moduleSpecifier.text!=='string')return statement;
    const specifier=statement.moduleSpecifier.text;
    const target=specifier.endsWith('/p2-g1-runtime.mjs')||specifier==='./p2-g1-runtime.mjs'?hostUrl:specifier.startsWith('.')?new URL(specifier,runtimeUrl).href:specifier;
    return factory.updateImportDeclaration(statement,statement.modifiers,statement.importClause,factory.createStringLiteral(target),statement.attributes);
  });
  const module:unknown=await import(data(createPrinter().printFile(factory.updateSourceFile(source,statements))+'\n//# sourceURL='+runtimeUrl.href));
  assert.ok(module&&typeof module==='object'&&'createP2016Runtime' in module&&typeof module.createP2016Runtime==='function');
  const memberEntry={enabled:true,corpId:'synthetic-corp',agentId:'1000002',botId:'bot-test',identityMode:'VERIFIED_DELEGATED_MAPPING',memberIdsConfirmed:true,
    proofRef:'tests/synthetic-identity-correspondence',proofKind:'SYNTHETIC',validationProfile:'ISOLATED_TEST',reporterUserIds:['synthetic-reader']};
  const runtime:unknown=Reflect.apply(module.createP2016Runtime,undefined,[{pool:database,...(withRequestHandler?{limitedRequestGuard:async()=>false}:{}),flags:{TICKET_LIFECYCLE_WORKBENCH_ENABLED:true,REPORTER_TIMELINE_ENABLED:true},
    publicOrigin:'https://synthetic.invalid',reporterOrigin:'https://synthetic.invalid',gatewayEnabled:false,senderEnabled:false,externalSendEnabled:false,
    reporterHmacSecret:'synthetic-runtime-reporter-secret'.repeat(2),identityHmacKey:'synthetic-runtime-identity-key',reporterPolicy:'MEMBER_REQUIRED',
    reporterMemberEntry:memberEntry,identityMapping:{configHash:yxxIdentityConfigHash(memberEntry),resolve:()=>null},
    wecomWebOAuth:{enabled:true,corpId:'synthetic-corp',agentId:'1000002',resolveCode:async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');}},
    yxxSelfService:{featureFlags:{YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true}},yxxH5:h5Options}]);
  assert.ok(runtime&&typeof runtime==='object'&&'readiness' in runtime&&typeof runtime.readiness==='function'&&'stop' in runtime&&typeof runtime.stop==='function');
  const readiness=runtime.readiness,stop=runtime.stop;
  return {ready:async()=>{const result:unknown=await Reflect.apply(readiness,runtime,[]);assert.ok(result&&typeof result==='object'&&'ok' in result&&'checks' in result);return result;},close:async()=>{await Reflect.apply(stop,runtime,[]);}};
}

const visualMigrations=['064_yixiaoxiu_h5_member_service','065_yixiaoxiu_h5_web_media','066_yixiaoxiu_h5_media_previews','070_workbench_media_video_thumbnails','069_h5_media_conversion_diagnostics'];

test('even an isolated Worker or Gateway must stop after a formal verification failure when the release ledger exists',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'formal-role-startup-'));
  try{
    const settings=workbenchTestSettings(directory);
    const config=readHumanWorkbenchConfiguration(settings.env,{isolatedBoundaries:true});assert.ok(config.enabled);
    const gateway=await roleBeforeReady('human-workbench-role','gateway',{...workbenchRoleEnvironment(config,'GATEWAY'),PILOT_DATABASE_URL:isolatedSchemaUrl});
    for(const guard of [await workerBeforeReady({}),gateway]){
      const calls:string[]=[];
      const db={
        async query(sql:string){calls.push(sql);assert.equal(sql,releaseProbe);return {rowCount:1,rows:[{}]};},
        async connect(){calls.push('connect');throw Error('FORMAL_DATABASE_UNAVAILABLE');},
      };
      await assert.rejects(guard(db),{message:'FORMAL_DATABASE_UNAVAILABLE'});
      assert.deepEqual(calls,[releaseProbe,'connect']);
    }
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('isolated v4 Worker refuses readiness before 066 and accepts the same database after 066 exists',async()=>{
  const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');});
  try{
    const ready=await workerBeforeReady({...h5Env,YIXIAOXIU_H5_PERFORMANCE_ENABLED:'true'});
    const migrations=new Set([SERVICE_CLOSURE_MIGRATION_ID,COMPLETION_DISMISSAL_MIGRATION_ID,NOTIFICATION_VOCABULARY_MIGRATION_ID,SYSTEM_CLOSURE_RESTORE_MIGRATION_ID,TICKET_TERMINAL_AT_MIGRATION_ID,FK_INDEXES_MIGRATION_ID,RETENTION_TIME_CONTRACT_MIGRATION_ID,REALTIME_STREAM_TAIL_MIGRATION_ID,CLAIM_INDEX_MIGRATION,...reminderMigrations,...visualMigrations]),database=schemaPool(migrations);
    migrations.delete('066_yixiaoxiu_h5_media_previews');
    await assert.rejects(ready(database),{message:'HUMAN_WORKBENCH_SCHEMA_REQUIRED:yxx_h5_schema'});
    migrations.add('066_yixiaoxiu_h5_media_previews');await ready(database);
    assert.deepEqual(database.queried,[[SERVICE_CLOSURE_MIGRATION_ID],visualMigrations,[SERVICE_CLOSURE_MIGRATION_ID],visualMigrations,[COMPLETION_DISMISSAL_MIGRATION_ID],[NOTIFICATION_VOCABULARY_MIGRATION_ID],[SYSTEM_CLOSURE_RESTORE_MIGRATION_ID],[TICKET_TERMINAL_AT_MIGRATION_ID],[FK_INDEXES_MIGRATION_ID],[RETENTION_TIME_CONTRACT_MIGRATION_ID],[REALTIME_STREAM_TAIL_MIGRATION_ID],[WORKBENCH_READ_INDEXES_MIGRATION_ID],[CLAIM_INDEX_MIGRATION]]);
    assert.equal(fetch.mock.callCount(),0);
  }finally{fetch.mock.restore();}
});

test('all enabled H5 Workers require the same visual schema even without page performance features',async()=>{
  const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');});
  try{
    for(const performance of [undefined,'false']){
      const ready=await workerBeforeReady({...h5Env,...(performance===undefined?{}:{YIXIAOXIU_H5_PERFORMANCE_ENABLED:performance})});
      const migrations=new Set([SERVICE_CLOSURE_MIGRATION_ID,COMPLETION_DISMISSAL_MIGRATION_ID,NOTIFICATION_VOCABULARY_MIGRATION_ID,SYSTEM_CLOSURE_RESTORE_MIGRATION_ID,TICKET_TERMINAL_AT_MIGRATION_ID,FK_INDEXES_MIGRATION_ID,RETENTION_TIME_CONTRACT_MIGRATION_ID,REALTIME_STREAM_TAIL_MIGRATION_ID,CLAIM_INDEX_MIGRATION,...reminderMigrations,...visualMigrations]),database=schemaPool(migrations);
      await ready(database);assert.deepEqual(database.queried,[[SERVICE_CLOSURE_MIGRATION_ID],visualMigrations,[COMPLETION_DISMISSAL_MIGRATION_ID],[NOTIFICATION_VOCABULARY_MIGRATION_ID],[SYSTEM_CLOSURE_RESTORE_MIGRATION_ID],[TICKET_TERMINAL_AT_MIGRATION_ID],[FK_INDEXES_MIGRATION_ID],[RETENTION_TIME_CONTRACT_MIGRATION_ID],[REALTIME_STREAM_TAIL_MIGRATION_ID],[WORKBENCH_READ_INDEXES_MIGRATION_ID],[CLAIM_INDEX_MIGRATION]]);
      for(const missing of visualMigrations){
        migrations.delete(missing);
        const reason=missing.startsWith('070')?'media_previews':missing.startsWith('069')?'h5_media_conversion_diagnostics':'yxx_h5_schema';
        await assert.rejects(ready(database),{message:'HUMAN_WORKBENCH_SCHEMA_REQUIRED:'+reason});migrations.add(missing);
      }
    }
    assert.equal(fetch.mock.callCount(),0);
  }finally{fetch.mock.restore();}
});

test('disabled H5 Worker readiness checks the formal host only and never calls a Provider',async()=>{
  const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');});
  // U3/U4 closure is a current runtime dependency even when optional H5 is off.
  try{const ready=await workerBeforeReady({}),database=schemaPool(new Set([SERVICE_CLOSURE_MIGRATION_ID,COMPLETION_DISMISSAL_MIGRATION_ID,NOTIFICATION_VOCABULARY_MIGRATION_ID,SYSTEM_CLOSURE_RESTORE_MIGRATION_ID,TICKET_TERMINAL_AT_MIGRATION_ID,FK_INDEXES_MIGRATION_ID,RETENTION_TIME_CONTRACT_MIGRATION_ID,REALTIME_STREAM_TAIL_MIGRATION_ID,CLAIM_INDEX_MIGRATION,...reminderMigrations]));await ready(database);assert.deepEqual(database.queried,[[SERVICE_CLOSURE_MIGRATION_ID],[COMPLETION_DISMISSAL_MIGRATION_ID],[NOTIFICATION_VOCABULARY_MIGRATION_ID],[SYSTEM_CLOSURE_RESTORE_MIGRATION_ID],[TICKET_TERMINAL_AT_MIGRATION_ID],[FK_INDEXES_MIGRATION_ID],[RETENTION_TIME_CONTRACT_MIGRATION_ID],[REALTIME_STREAM_TAIL_MIGRATION_ID],[WORKBENCH_READ_INDEXES_MIGRATION_ID],[CLAIM_INDEX_MIGRATION]]);assert.equal(fetch.mock.callCount(),0);}finally{fetch.mock.restore();}
});

test('isolated v4 Human and P2016 Worker/Gateway require 071-078 and Human Worker also requires 079 even with H5 disabled',async()=>{
  const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');});
  const directory=await mkdtemp(join(tmpdir(),'closure-current-role-startup-'));
  try{
    const f=workbenchTestSettings(directory),configuration=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(configuration.enabled);
    const gatewayEnvironment={...workbenchRoleEnvironment(configuration,'GATEWAY'),PILOT_DATABASE_URL:'postgres://synthetic:synthetic@127.0.0.1:9/p2_015_closure_startup'};
    const humanWorker=await workerBeforeReady({});
    const guards=[
      ['HUMAN_WORKBENCH',humanWorker],['HUMAN_WORKBENCH',await roleBeforeReady('human-workbench-role','gateway',gatewayEnvironment)],
      ['P2_016',await roleBeforeReady('p2-016-process-role','worker',{})],['P2_016',await roleBeforeReady('p2-016-process-role','gateway',{})],
    ] as const;
    for(const [profile,guard] of guards){
      const migrations=new Set<string>(),database=schemaPool(migrations);
      await assert.rejects(guard(database),{message:'SERVICE_CLOSURE_SCHEMA_REQUIRED'});
      migrations.add(SERVICE_CLOSURE_MIGRATION_ID);
      if(guard===humanWorker)for(const required of reminderMigrations){
        await assert.rejects(guard(database),{message:'HUMAN_WORKBENCH_SCHEMA_REQUIRED:follow_up_due_schema'});
        migrations.add(required);
      }
      await assert.rejects(guard(database),{message:'COMPLETION_DISMISSAL_SCHEMA_REQUIRED'});
      migrations.add(COMPLETION_DISMISSAL_MIGRATION_ID);await assert.rejects(guard(database),{message:'NOTIFICATION_VOCABULARY_SCHEMA_REQUIRED'});
      migrations.add(NOTIFICATION_VOCABULARY_MIGRATION_ID);await assert.rejects(guard(database),{message:'SYSTEM_CLOSURE_RESTORE_SCHEMA_REQUIRED'});
      migrations.add(SYSTEM_CLOSURE_RESTORE_MIGRATION_ID);await assert.rejects(guard(database),{message:'TICKET_TERMINAL_AT_SCHEMA_REQUIRED'});
      const schemaRequired=profile+'_SCHEMA_REQUIRED:';
      migrations.add(TICKET_TERMINAL_AT_MIGRATION_ID);await assert.rejects(guard(database),{message:schemaRequired+'fk_indexes_schema,retention_time_contract_schema,realtime_stream_tail_schema'});
      migrations.add(FK_INDEXES_MIGRATION_ID);await assert.rejects(guard(database),{message:schemaRequired+'retention_time_contract_schema,realtime_stream_tail_schema'});
      migrations.add(RETENTION_TIME_CONTRACT_MIGRATION_ID);await assert.rejects(guard(database),{message:schemaRequired+'realtime_stream_tail_schema'});
      migrations.add(REALTIME_STREAM_TAIL_MIGRATION_ID);
      if(guard===humanWorker){await assert.rejects(guard(database),{message:schemaRequired+'skip_locked_claims_schema'});migrations.add(CLAIM_INDEX_MIGRATION);}
      await guard(database);
      for(const catalog of [{record:false},{termination:false},{checksum:'0'.repeat(64)}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:'SERVICE_CLOSURE_SCHEMA_REQUIRED'});
      for(const catalog of [{completionChecksum:'0'.repeat(64)},{baseline:false}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:'COMPLETION_DISMISSAL_SCHEMA_REQUIRED'});
      for(const catalog of [{vocabularyChecksum:'0'.repeat(64)},{vocabularyBaseline:false}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:'NOTIFICATION_VOCABULARY_SCHEMA_REQUIRED'});
      for(const catalog of [{restoreChecksum:'0'.repeat(64)},{restoreColumn:false}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:'SYSTEM_CLOSURE_RESTORE_SCHEMA_REQUIRED'});
      for(const catalog of [{terminalChecksum:'0'.repeat(64)},{terminalColumns:false},{terminalConstraint:false},{terminalIndex:false}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:'TICKET_TERMINAL_AT_SCHEMA_REQUIRED'});
      for(const catalog of [{fkChecksum:'0'.repeat(64)},{fkMatchCount:FK_INDEX_TARGETS.length-1}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:schemaRequired+'fk_indexes_schema'});
      for(const catalog of [{retentionChecksum:'0'.repeat(64)},{retentionIndexCount:RETENTION_INDEX_TARGETS.length-1},{localNowOk:false},{physicalEpochOk:false},{legacyExpiryAbsent:false},{epochExpiryValid:false}])await assert.rejects(guard(schemaPool(migrations,catalog)),{message:schemaRequired+'retention_time_contract_schema'});
      assert.ok(database.queried.every(ids=>ids.length===1&&[SERVICE_CLOSURE_MIGRATION_ID,COMPLETION_DISMISSAL_MIGRATION_ID,NOTIFICATION_VOCABULARY_MIGRATION_ID,SYSTEM_CLOSURE_RESTORE_MIGRATION_ID,TICKET_TERMINAL_AT_MIGRATION_ID,FK_INDEXES_MIGRATION_ID,RETENTION_TIME_CONTRACT_MIGRATION_ID,REALTIME_STREAM_TAIL_MIGRATION_ID,WORKBENCH_READ_INDEXES_MIGRATION_ID,...(guard===humanWorker?[CLAIM_INDEX_MIGRATION]:[])].includes(ids[0]??'')),'disabled H5 does not gain any optional schema dependency');
    }
    await assert.rejects(requireServiceClosureSchema({pool:{query:async()=>{throw Error('SYNTHETIC_DATABASE_UNAVAILABLE');}}}),{message:'SERVICE_CLOSURE_SCHEMA_REQUIRED'});
    assert.equal(fetch.mock.callCount(),0);
  }finally{fetch.mock.restore();await rm(directory,{recursive:true,force:true});}
});

test('Gateway awaits its explicit schema guard before constructing intake or starting SDK and releases a rejected pool',async()=>{
  const key='__closureStartupGatewayProbe_'+String(Date.now()),trace:string[]=[],messages:Record<string,unknown>[]=[],listeners=new Map<string,(value:unknown)=>unknown>();
  let stopped=()=>{},poolEnds=0;
  const stoppedPromise=new Promise<void>(resolve=>{stopped=resolve;});
  const migrations=new Set<string>(),database=schemaPool(migrations);
  const fakePool={...database,end:async()=>{poolEnds++;trace.push('pool-end');}};
  const fakeProcess={env:{PILOT_DATABASE_URL:'postgres://synthetic:synthetic@127.0.0.1:9/p2_015_gateway_startup',P2_G1_GATEWAY_ENABLED:'true',P2_G1_SENDER_ENABLED:'false',PILOT_LOG_IDENTITY_HASH_KEY:'synthetic-startup-identity-key',WECOM_BOT_ID:'synthetic-bot',WECOM_BOT_SECRET:'synthetic-secret',WECOM_WS_URL:'wss://synthetic.invalid'},argv:[],
    send:(value:Record<string,unknown>)=>{messages.push(value);if(value.type==='role-stopped')stopped();return true;},on:(name:string,handler:(value:unknown)=>unknown)=>{listeners.set(name,handler);},once:()=>{},exit:()=>{}};
  Reflect.set(globalThis,key,{pool:fakePool,process:fakeProcess});
  const state='globalThis['+JSON.stringify(key)+']';
  const processUrl=moduleData('export default '+state+'.process;');
  const poolUrl=moduleData(`
    export function reserveReadPlans(){throw Error('Gateway must not reserve APP search plans');}
    export function createPostgresPool(config){
      if(config.max!==1 || config.min!==undefined || config.idleTimeoutMillis!==undefined || config.onConnect!==undefined)
        throw Error('Gateway must keep its own connection policy');
      return ${state}.pool;
    }`);
  const metricsUrl=moduleData('export const P2_G1_PROCESS_ROLES=["APP","WORKER","GATEWAY"];export function createP2G1ProcessMetrics(){return {sample(){return {}},close(){}};}');
  try{
    const module=await importRole('workbench-role-services',{'../src/platform/postgres-pool.mjs':poolUrl,'../src/p2-g1-process-metrics.mjs':metricsUrl},processUrl);
    assert.ok(module&&typeof module==='object'&&'runGateway' in module&&typeof module.runGateway==='function');
    const options={beforeReady:async(input:Parameters<typeof requireServiceClosureSchema>[0])=>{trace.push('guard');await requireServiceClosureSchema(input);trace.push('guard-passed');},
      intakeFactory:()=>{trace.push('intake');return {accept:async()=>({ok:true})};},
      gatewayFactory:()=>{trace.push('gateway');return {start:async()=>{trace.push('sdk-start');},stop:async()=>{trace.push('sdk-stop');},getStatus:()=>({enabled:true,started:true,authenticated:true,reconnect_total:0})};},
      senderFactory:()=>({send:async()=>{throw Error('UNEXPECTED_SEND');}})};
    await assert.rejects(Reflect.apply(module.runGateway,undefined,[options]),{message:'SERVICE_CLOSURE_SCHEMA_REQUIRED'});
    assert.deepEqual(trace,['guard','pool-end']);assert.equal(messages.length,0);assert.equal(poolEnds,1);
    trace.length=0;migrations.add(SERVICE_CLOSURE_MIGRATION_ID);await Reflect.apply(module.runGateway,undefined,[options]);
    assert.deepEqual(trace,['guard','guard-passed','intake','gateway','sdk-start']);assert.ok(messages.some(value=>value.type==='role-ready'&&value.role==='GATEWAY'));
    const stop=listeners.get('message');assert.ok(stop);stop({type:'stop'});await stoppedPromise;assert.equal(poolEnds,2);
  }finally{
    const stop=listeners.get('message');if(stop&&poolEnds<2){stop({type:'stop'});await stoppedPromise;}
    Reflect.deleteProperty(globalThis,key);
  }
});

test('H5 runtime and CLI stay disabled by default and reject non-boolean enablement',()=>{
  assert.equal(validateYxxH5RuntimeOptions(undefined),false);
  assert.equal(validateYxxH5RuntimeOptions(null),false);
  assert.deepEqual(readWorkbenchH5RuntimeOptions({}),{enabled:false});
  assert.deepEqual(readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_ENABLED:'false'}),{enabled:false});
  for(const value of ['TRUE','1','yes',''])assert.throws(()=>readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_ENABLED:value}),/YIXIAOXIU_H5_ENABLED/u);
  // Exercise malformed JavaScript input without weakening the TypeScript contract.
  assert.throws(()=>Reflect.apply(validateYxxH5RuntimeOptions,undefined,[{enabled:'true'}]),/CONFIG_INVALID/u);
  assert.deepEqual(readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_PROGRESS_ENABLED:'true'}),{enabled:false});
  assert.equal(readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_PERFORMANCE_ENABLED:'true'}).enabled,false);
  assert.throws(()=>readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT:privatePath}),/YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT/u);
  assert.equal(validateYxxH5RuntimeOptions({enabled:false}),false);
});

test('explicit H5 configuration requires a private absolute root, 256-bit key and Worker executable pair',()=>{
  const app=readWorkbenchH5RuntimeOptions(h5Env);
  assert.equal(app.enabled,true);assert.equal(app.key?.byteLength,32);assert.equal(Object.hasOwn(app,'performanceEnabled'),false);
  assert.equal(app.ffmpegPath,undefined);assert.equal(app.ffprobePath,undefined);
  assert.equal(validateYxxH5RuntimeOptions(app),true);
  assert.throws(()=>validateYxxH5RuntimeOptions(app,'WORKER'),/CONFIG_INVALID/u);
  const worker=readWorkbenchH5RuntimeOptions(h5Env,{worker:true});
  assert.equal(validateYxxH5RuntimeOptions(worker,'WORKER'),true);
  for(const key of ['YIXIAOXIU_H5_PRIVATE_ROOT','YIXIAOXIU_H5_MEDIA_KEY_HEX','YIXIAOXIU_H5_FFMPEG_PATH','YIXIAOXIU_H5_FFPROBE_PATH'])
    assert.throws(()=>readWorkbenchH5RuntimeOptions({...h5Env,[key]:undefined},{worker:true}),new RegExp(key,'u'));
  assert.throws(()=>readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PRIVATE_ROOT:'relative/root'}),/PRIVATE_ROOT/u);
  assert.throws(()=>readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_MEDIA_KEY_HEX:'gg'.repeat(32)}),/MEDIA_KEY_HEX/u);
  assert.throws(()=>validateYxxH5RuntimeOptions({...worker,key:Buffer.alloc(31)}),/CONFIG_INVALID/u);
  assert.deepEqual(readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PROGRESS_ENABLED:'true'}),readWorkbenchH5RuntimeOptions(h5Env));
  assert.deepEqual(readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PERFORMANCE_ENABLED:'false'}),app);
  assert.equal(readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT:privatePath}).previousStaticRoot,privatePath);
  assert.deepEqual(readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PERFORMANCE_ENABLED:'1'}),app);
  assert.throws(()=>readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT:'relative'}),/PREVIOUS_STATIC_ROOT/u);
});

test('supervisor sends H5 storage to App and Worker while retaining role credential separation',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'yxx-h5-runtime-config-'));
  try{
    const f=workbenchTestSettings(directory),c=readHumanWorkbenchConfiguration({...f.env,...h5Env,YIXIAOXIU_H5_PERFORMANCE_ENABLED:'true',YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT:privatePath},{isolatedBoundaries:true});
    assert.ok(c.enabled);
    const app=workbenchRoleEnvironment(c,'APP'),worker=workbenchRoleEnvironment(c,'WORKER'),gateway=workbenchRoleEnvironment(c,'GATEWAY');
    assert.equal(app.YIXIAOXIU_H5_ENABLED,'true');assert.equal(worker.YIXIAOXIU_H5_ENABLED,'true');
    assert.equal(app.YIXIAOXIU_H5_PERFORMANCE_ENABLED,undefined);assert.equal(worker.YIXIAOXIU_H5_PERFORMANCE_ENABLED,undefined);
    assert.equal(app.YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT,privatePath);assert.equal(gateway.YIXIAOXIU_H5_PERFORMANCE_ENABLED,undefined);assert.equal(gateway.YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT,undefined);
    assert.equal(app.YIXIAOXIU_H5_MEDIA_KEY_HEX,h5Env.YIXIAOXIU_H5_MEDIA_KEY_HEX);
    assert.equal(app.YIXIAOXIU_H5_FFMPEG_PATH,undefined);assert.equal(worker.YIXIAOXIU_H5_FFMPEG_PATH,h5Env.YIXIAOXIU_H5_FFMPEG_PATH);
    assert.equal(worker.APP_SECRET,undefined);assert.equal(worker.WECOM_BOT_SECRET,undefined);
    for(const key of Object.keys(h5Env))assert.equal(gateway[key],undefined);
    assert.equal(JSON.parse(worker.WORKBENCH_ROLE_SETTINGS??'').memberEntry,undefined);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('overlapping reads share one qualification and recheck locally until the HTTP request is released',async()=>{
  let authenticateCalls=0,rechecks=0,settle:((context:{scope:string})=>void)|undefined;
  const authentication=createYxxH5RequestAuthentication({authenticate:async(_request:object)=>{authenticateCalls++;return new Promise<{scope:string}>(resolve=>{settle=resolve;});},
    recheck:()=>{rechecks++;return {scope:'current'};}});
  const request={};
  const first=authentication.authenticate(request),second=authentication.authenticate(request);
  await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(authenticateCalls,1);assert.ok(settle);settle({scope:'initial'});
  assert.deepEqual(await first,{scope:'initial'});assert.deepEqual(await second,{scope:'current'});assert.equal(rechecks,1);
  assert.deepEqual(await authentication.authenticate(request),{scope:'current'});assert.equal(authenticateCalls,1);
  authentication.release(request);
  const again=authentication.authenticate(request);await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(authenticateCalls,2);assert.ok(settle);settle({scope:'new-request'});await again;
  authentication.release(request);
});

test('qualification unavailability stays 503 and local revocation is checked before reuse',async()=>{
  const unavailable=Object.assign(new Error('YXX_UNAVAILABLE'),{status:503,code:'YXX_UNAVAILABLE'});
  let calls=0,revoked=false;
  const failing=createYxxH5RequestAuthentication({authenticate:async(_request:object)=>{calls++;throw unavailable;},recheck:()=>true});
  const request={};
  await assert.rejects(failing.authenticate(request),error=>error===unavailable);
  await assert.rejects(failing.authenticate(request),error=>error===unavailable);assert.equal(calls,1);failing.release(request);
  const ready=createYxxH5RequestAuthentication({authenticate:(_request:object)=>true,recheck:()=>{if(revoked)throw Object.assign(new Error('YXX_AUTH_REQUIRED'),{status:401});return true;}});
  await ready.authenticate(request);revoked=true;
  await assert.rejects(ready.authenticate(request),{message:'YXX_AUTH_REQUIRED'});ready.release(request);
});

test('entry and general authentication overlap on the same pending qualification in either order',async()=>{
  for(const firstPurpose of ['ENTRY','BASE'] as const){
    const calls={ENTRY:0,BASE:0};let rechecks=0,revoked=false,release=()=>{},entered=()=>{};
    const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
    const qualify=async(purpose:'ENTRY'|'BASE')=>{calls[purpose]++;entered();await gate;return {scope:purpose};};
    const authentication=createYxxH5RequestAuthentication<object,{scope:string}>({authenticate:()=>qualify('BASE'),authenticateEntry:()=>qualify('ENTRY'),
      recheck:()=>{rechecks++;if(revoked)throw Object.assign(new Error('YXX_AUTH_REQUIRED'),{status:401});return {scope:'current'};}});
    const request={};
    try{
      const first=firstPurpose==='ENTRY'?authentication.authenticateEntry(request):authentication.authenticate(request);
      const second=firstPurpose==='ENTRY'?authentication.authenticate(request):authentication.authenticateEntry(request);
      const third=authentication.authenticateEntry(request);
      await started;assert.deepEqual(calls,firstPurpose==='ENTRY'?{ENTRY:1,BASE:0}:{ENTRY:0,BASE:1});assert.equal(rechecks,0);
      release();const contexts=await Promise.all([first,second,third]);
      assert.deepEqual(contexts,[{scope:firstPurpose},{scope:'current'},{scope:'current'}]);assert.equal(rechecks,2);
      assert.deepEqual(await authentication.authenticateEntry(request),{scope:'current'});
      assert.deepEqual(await authentication.authenticate(request),{scope:'current'});assert.equal(rechecks,4);
      revoked=true;await Promise.all([assert.rejects(authentication.authenticateEntry(request),{status:401}),assert.rejects(authentication.authenticate(request),{status:401})]);
      assert.deepEqual(calls,firstPurpose==='ENTRY'?{ENTRY:1,BASE:0}:{ENTRY:0,BASE:1});
    }finally{release();authentication.release(request);}
  }
});

test('a failed entry or base qualification is shared across purposes without retry until release',async()=>{
  const unavailable=Object.assign(new Error('YXX_UNAVAILABLE'),{status:503,code:'YXX_UNAVAILABLE'});
  for(const firstPurpose of ['ENTRY','BASE'] as const){
    const calls={ENTRY:0,BASE:0};let rechecks=0;
    const fail=async(purpose:'ENTRY'|'BASE'):Promise<boolean>=>{calls[purpose]++;throw unavailable;};
    const authentication=createYxxH5RequestAuthentication<object,boolean>({authenticate:()=>fail('BASE'),authenticateEntry:()=>fail('ENTRY'),recheck:()=>{rechecks++;return true;}}),request={};
    try{
      const first=firstPurpose==='ENTRY'?authentication.authenticateEntry(request):authentication.authenticate(request);
      const second=firstPurpose==='ENTRY'?authentication.authenticate(request):authentication.authenticateEntry(request);
      await Promise.all([assert.rejects(first,error=>error===unavailable),assert.rejects(second,error=>error===unavailable)]);
      await assert.rejects(authentication.authenticateEntry(request),error=>error===unavailable);await assert.rejects(authentication.authenticate(request),error=>error===unavailable);
      assert.equal(rechecks,0);assert.deepEqual(calls,firstPurpose==='ENTRY'?{ENTRY:1,BASE:0}:{ENTRY:0,BASE:1});
      authentication.release(request);await assert.rejects(authentication.authenticateEntry(request),error=>error===unavailable);
      assert.deepEqual(calls,firstPurpose==='ENTRY'?{ENTRY:2,BASE:0}:{ENTRY:1,BASE:1});
    }finally{authentication.release(request);}
  }
});

test('disabled composition performs no IO and leaves its externally owned pool open',async()=>{
  const database=pool(),end=mock.method(database,'end');
  const runtime=createYxxH5Runtime({pool:database,scopeSecret:'runtime-test-secret'.repeat(3),publicOrigin:'https://synthetic.invalid',corpId:'synthetic',agentId:'1'});
  try{
    assert.equal(runtime.enabled,false);assert.equal(runtime.media,null);assert.equal(runtime.wecom,null);assert.equal(runtime.lifecycle,null);
    assert.equal(await runtime.ready(),true);await runtime.runOnce();await runtime.close();await runtime.close();
    assert.equal(database.totalCount,0);assert.equal(end.mock.callCount(),0);
  }finally{end.mock.restore();await database.end();}
});

test('concurrent media close waits for the same pending underlying close exactly once',async()=>{
  const database=pool();let release=()=>{},started=()=>{},closeCalls=0,secondFinished=false;
  const gate=new Promise<void>(resolve=>{release=resolve;}),entered=new Promise<void>(resolve=>{started=resolve;});
  const store:H5MediaPrivateStore={write:async()=>{throw new Error('UNUSED');},read:async()=>{throw new Error('UNUSED');},remove:async()=>{throw new Error('UNUSED');},
    close:async()=>{closeCalls++;started();await gate;},ownedResourceState:()=>({active:0,handles:0,plaintext_bytes:0})};
  const media=createYxxH5Media({pool:database,store,enabled:true});
  try{
    const first=media.close();await entered;const second=media.close().then(()=>{secondFinished=true;});
    await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(secondFinished,false);assert.equal(closeCalls,1);
    release();await Promise.all([first,second]);assert.equal(secondFinished,true);assert.equal(closeCalls,1);assert.deepEqual(media.ownedResourceState(),{active:0,plaintext_bytes:0});
  }finally{release();await media.close();await database.end();}
});

test('performance readiness requires the incremental media schema and does not enable H5 implicitly',async()=>{
  const database=pool(),directory=await mkdtemp(join(tmpdir(),'yxx-h5-runtime-ready-'));
  const migrations=new Set(['036_p2_007_third_party_staff_directory','064_yixiaoxiu_h5_member_service','065_yixiaoxiu_h5_web_media','069_h5_media_conversion_diagnostics','070_workbench_media_video_thumbnails','043_ticket_reopen_rounds']);
  const query=mock.method(database,'query',async(_sql:string,values:readonly unknown[])=>{
    const required=values[0];assert.ok(Array.isArray(required));
    const rows=required.filter((value):value is string=>typeof value==='string'&&migrations.has(value)).map(migration_id=>({migration_id}));
    return {rows,rowCount:rows.length};
  });
  const runtime=createYxxH5Runtime({pool:database,scopeSecret:'runtime-ready-secret'.repeat(3),publicOrigin:'https://synthetic.invalid',corpId:'synthetic',agentId:'1',options:{enabled:true,privateRoot:directory,key:Buffer.alloc(32,4)}});
  try{
    assert.equal(runtime.enabled,true);assert.equal(await runtime.ready(),false);
    migrations.add('066_yixiaoxiu_h5_media_previews');assert.equal(await runtime.ready(),true);
  }finally{await runtime.close();query.mock.restore();await database.end();await rm(directory,{recursive:true,force:true});}
});

test('App H5 readiness requires the directory schema while a media-only Worker does not',async()=>{
  const database=pool(),directory=await mkdtemp(join(tmpdir(),'yxx-h5-runtime-directory-ready-'));
  const migrations=new Set(['064_yixiaoxiu_h5_member_service','065_yixiaoxiu_h5_web_media','069_h5_media_conversion_diagnostics','070_workbench_media_video_thumbnails','043_ticket_reopen_rounds','066_yixiaoxiu_h5_media_previews']);
  const query=mock.method(database,'query',async(sql:string,values:readonly unknown[])=>schemaPool(migrations).query(sql,values));
  const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');});
  try{
    {
      const app=createYxxH5Runtime({pool:database,scopeSecret:'runtime-ready-secret'.repeat(3),publicOrigin:'https://synthetic.invalid',corpId:'synthetic',agentId:'1',options:{enabled:true,privateRoot:directory,key:Buffer.alloc(32,4)}});
      try{
        assert.equal(await app.ready(),false,'missing 036 must fail before the first App profile read');
        migrations.add('036_p2_007_third_party_staff_directory');assert.equal(await app.ready(),true);
        migrations.delete('036_p2_007_third_party_staff_directory');
      }finally{await app.close();}
      const worker=createYxxH5Runtime({pool:database,scopeSecret:'runtime-ready-secret'.repeat(3),role:'WORKER',options:{enabled:true,privateRoot:directory,key:Buffer.alloc(32,4),ffmpegPath:h5Env.YIXIAOXIU_H5_FFMPEG_PATH,ffprobePath:h5Env.YIXIAOXIU_H5_FFPROBE_PATH}});
      try{assert.equal(await worker.ready(),true,'media-only Worker has no direct directory query');}finally{await worker.close();}
    }
    assert.equal(database.totalCount,0);assert.equal(fetch.mock.callCount(),0);
  }finally{fetch.mock.restore();query.mock.restore();await database.end();await rm(directory,{recursive:true,force:true});}
});

test('H5-enabled P2016 readiness checks reminder tables even when follow-up actions are disabled',async()=>{
  const database=pool(),directory=await mkdtemp(join(tmpdir(),'yxx-h5-runtime-reminders-ready-'));
  const scheduleId='049_workbench_follow_up_schedules',dueId='053_workbench_follow_up_due_signals',closureId='071_unified_service_closure',completionId=COMPLETION_DISMISSAL_MIGRATION_ID,vocabularyId=NOTIFICATION_VOCABULARY_MIGRATION_ID,restoreId=SYSTEM_CLOSURE_RESTORE_MIGRATION_ID,terminalId=TICKET_TERMINAL_AT_MIGRATION_ID,fkId=FK_INDEXES_MIGRATION_ID,retId=RETENTION_TIME_CONTRACT_MIGRATION_ID,tailId=REALTIME_STREAM_TAIL_MIGRATION_ID;
  const checksum=async(id:string)=>createHash('sha256').update(await readFile(new URL('../database/migrations/'+id+'.sql',import.meta.url))).digest('hex');
  const checksums=new Map([[scheduleId,await checksum(scheduleId)],[dueId,await checksum(dueId)],[closureId,await checksum(closureId)],[completionId,await checksum('072_ticket_completion_dismissal')],[vocabularyId,await checksum('073_notification_vocabulary')],[restoreId,await checksum('074_system_closure_restore')],[terminalId,await checksum('075_ticket_terminal_at')],[fkId,await checksum('076_fk_indexes')],[retId,await checksum(retId)],[tailId,await checksum(tailId)]]);
  const migrations=new Set(['031_p2_016_ticket_lifecycle_workbench_notifications','033_yxx_self_service_intake','034_yxx_self_service_direct_chat_check','036_p2_007_third_party_staff_directory','064_yixiaoxiu_h5_member_service','065_yixiaoxiu_h5_web_media','043_ticket_reopen_rounds','066_yixiaoxiu_h5_media_previews','069_h5_media_conversion_diagnostics','070_workbench_media_video_thumbnails',closureId,completionId,vocabularyId,restoreId,terminalId,fkId,retId,tailId]);
  let validCatalog=true,fkMatchCount=FK_INDEX_TARGETS.length,localNowOk=true;const queriedIds:string[]=[];
  const query=mock.method(database,'query',async(sql:string,values?:readonly unknown[])=>{
    const id=values?.[0];
    if(id===closureId){const rows=migrations.has(closureId)?[{checksum_sha256:checksums.get(closureId),record:true,termination:true}]:[];return {rows,rowCount:rows.length};}
    if(id===completionId){const rows=migrations.has(completionId)?[{checksum_sha256:checksums.get(completionId),baseline:true}]:[];return {rows,rowCount:rows.length};}
    if(id===vocabularyId){const rows=migrations.has(vocabularyId)?[{checksum_sha256:checksums.get(vocabularyId),baseline:true}]:[];return {rows,rowCount:rows.length};}
    if(id===restoreId){const rows=migrations.has(restoreId)?[{checksum_sha256:checksums.get(restoreId),column:true}]:[];return {rows,rowCount:rows.length};}
    if(id===terminalId){
      const checksum=checksums.get(terminalId);assert.ok(checksum);
      return {rowCount:1,rows:[{snapshot:migrations.has(terminalId)?{checksum_sha256:checksum,ready:true}:null} satisfies CatalogSnapshot<TicketTerminalCatalogRow>]};
    }
    if(values?.[1]===fkId){const rows=migrations.has(fkId)?[{checksum_sha256:checksums.get(fkId),structural_match_count:fkMatchCount}]:[];return {rows,rowCount:rows.length};}
    if(values?.[2]===retId){const rows=migrations.has(retId)?[{checksum_sha256:checksums.get(retId),retention_index_count:11,local_now_ok:localNowOk,physical_epoch_ok:true,legacy_expiry_absent:true,epoch_expiry_valid:true}]:[];return {rows,rowCount:rows.length};}
    if(id===WORKBENCH_READ_INDEXES_MIGRATION_ID)return absentReadIndexes();
    if(id===tailId){const rows=migrations.has(tailId)?[{checksum_sha256:checksums.get(tailId),ready:true}]:[];return {rows,rowCount:rows.length};}
    if(typeof id==='string'&&[scheduleId,dueId].includes(id)){
      queriedIds.push(id);const rows=migrations.has(id)?[{checksum_sha256:checksums.get(id),current_table:'pilot_ticket.follow_up_schedule',revision_table:'pilot_ticket.follow_up_schedule_revision',current_time_pair:true,revision_time_pair:true}]:[];
      return {rows,rowCount:rows.length};
    }
    if(sql.includes("to_regclass('pilot_ticket.follow_up_due_signal')"))return {rows:[{ready:validCatalog}],rowCount:1};
    assert.match(sql,/FROM platform\.schema_migration/u);
    const ids=Array.isArray(id)?id:[...sql.matchAll(/'(\d{3}_[a-z0-9_]+)'/gu)].map(match=>match[1]);
    assert.ok(ids.length>0);const rows=ids.filter(value=>typeof value==='string'&&migrations.has(value)).map(migration_id=>({migration_id}));return {rows,rowCount:rows.length};
  });
  const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_PROVIDER_CALL');});
  let runtime:Awaited<ReturnType<typeof workbenchReadiness>>|undefined;
  try{
    runtime=await workbenchReadiness(database,readWorkbenchH5RuntimeOptions({...h5Env,YIXIAOXIU_H5_PRIVATE_ROOT:directory}));
    const missing=await runtime.ready();assert.equal(missing.ok,false,'H5 reminders cannot start with both 049 and 053 absent');
    assert.ok(missing.checks&&typeof missing.checks==='object'&&'workbench_follow_up_schedules_schema' in missing.checks);
    assert.equal(missing.checks.workbench_follow_up_schedules_schema,false,'health reports the failing dependency');
    migrations.add(scheduleId);assert.equal((await runtime.ready()).ok,false,'049 alone cannot satisfy the due-signal read');
    migrations.add(dueId);const ready=await runtime.ready();assert.equal(ready.ok,true);
    assert.ok(ready.checks&&typeof ready.checks==='object'&&'workbench_follow_up_schedules_schema' in ready.checks);assert.equal(ready.checks.workbench_follow_up_schedules_schema,true);
    validCatalog=false;assert.equal((await runtime.ready()).ok,false,'a receipt cannot hide a malformed due-signal table');validCatalog=true;
    checksums.set(dueId,'0'.repeat(64));assert.equal((await runtime.ready()).ok,false,'a wrong 053 checksum is not readiness');
    assert.ok(queriedIds.includes(scheduleId)&&queriedIds.includes(dueId));assert.equal(database.totalCount,0);assert.equal(fetch.mock.callCount(),0);
    await runtime.close();runtime=undefined;
    const previousQueries=queriedIds.length;
    runtime=await workbenchReadiness(database,readWorkbenchH5RuntimeOptions({}),true);
    const disabled=await runtime.ready();assert.equal(disabled.ok,true,'disabled H5 and disabled follow-up actions keep their previous schema requirements');
    assert.ok(disabled.checks&&typeof disabled.checks==='object');assert.equal('workbench_follow_up_schedules_schema' in disabled.checks,false);
    assert.equal(queriedIds.length,previousQueries);assert.equal(fetch.mock.callCount(),0);
    migrations.delete(closureId);const missingClosure=await runtime.ready();assert.equal(missingClosure.ok,false,'the workbench cannot run the new closure contract without 071');
    assert.ok(missingClosure.checks&&typeof missingClosure.checks==='object'&&'service_closure_schema' in missingClosure.checks);assert.equal(missingClosure.checks.service_closure_schema,false);
    migrations.add(closureId);assert.equal((await runtime.ready()).ok,true);
    migrations.delete(completionId);const missingCompletion=await runtime.ready();assert.equal(missingCompletion.ok,false,'the workbench cannot write the 072 completion / dismissal vocabulary without 072');
    assert.ok(missingCompletion.checks&&typeof missingCompletion.checks==='object'&&'service_closure_schema' in missingCompletion.checks);assert.equal(missingCompletion.checks.service_closure_schema,false);
    migrations.add(completionId);assert.equal((await runtime.ready()).ok,true);
    migrations.delete(restoreId);assert.equal((await runtime.ready()).ok,false,'the Web worker cannot record a system restoration without 074');
    migrations.add(restoreId);assert.equal((await runtime.ready()).ok,true);
    migrations.delete(fkId);const missingFk=await runtime.ready();assert.equal(missingFk.ok,false);assert.equal((missingFk.checks as Record<string,unknown>).fk_indexes_schema,false);
    migrations.add(fkId);assert.equal((await runtime.ready()).ok,true);
    fkMatchCount=FK_INDEX_TARGETS.length-1;assert.equal((await runtime.ready()).ok,false);
    fkMatchCount=FK_INDEX_TARGETS.length;assert.equal((await runtime.ready()).ok,true);
    migrations.delete(retId);const missingRet=await runtime.ready();assert.equal(missingRet.ok,false);assert.equal((missingRet.checks as Record<string,unknown>).retention_time_contract_schema,false);
    migrations.add(retId);assert.equal((await runtime.ready()).ok,true);
    localNowOk=false;assert.equal((await runtime.ready()).ok,false);
    localNowOk=true;assert.equal((await runtime.ready()).ok,true);
    migrations.delete(tailId);const missingTail=await runtime.ready();assert.equal(missingTail.ok,false);assert.equal((missingTail.checks as Record<string,unknown>).realtime_stream_tail_schema,false);
    migrations.add(tailId);assert.equal((await runtime.ready()).ok,true);
  }finally{await runtime?.close();fetch.mock.restore();query.mock.restore();await database.end();await rm(directory,{recursive:true,force:true});}
});

test('App composition derives SDK identity from the supplied member entry and releases only its media resources',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'yxx-h5-runtime-store-')),database=pool(),end=mock.method(database,'end');
  const key=Buffer.alloc(32,7),options={enabled:true,privateRoot:directory,key,accessTokenProvider:async()=> 'synthetic-token'};
  const runtime=createYxxH5Runtime({pool:database,scopeSecret:'runtime-test-secret'.repeat(3),publicOrigin:'https://synthetic.invalid',corpId:'current-corp',agentId:'42',options});
  try{
    assert.deepEqual(runtime.sdk,{enabled:true,corp_id:'current-corp',agent_id:'42'});
    await runtime.runOnce();assert.equal(database.totalCount,0,'App owns no media Worker pump');
    await runtime.close();await runtime.close();assert.equal(end.mock.callCount(),0);
    assert.deepEqual(runtime.media?.ownedResourceState(),{active:0,plaintext_bytes:0});assert.deepEqual(await readdir(directory),[]);
    assert.deepEqual(key,Buffer.alloc(32,7),'the caller retains ownership of its injected key');
  }finally{await runtime.close();end.mock.restore();await database.end();await rm(directory,{recursive:true,force:true});}
});

test('the existing Worker turn serializes media work, bounds cleanup cadence and cancels new work on close',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'yxx-h5-runtime-worker-')),database=pool();
  let finishCleanup:((value:{rowCount:number;rows:never[]})=>void)|undefined,cleanupCalls=0,transactions=0;
  let cleanupStarted=()=>{};const started=new Promise<void>(resolve=>{cleanupStarted=resolve;});
  const cleanup=mock.method(database,'query',async(sql:string)=>{
    if(sql.includes("migration_id='070_workbench_media_video_thumbnails'"))return {rowCount:1,rows:[{ready:true}]};
    assert.match(sql,/purged_epoch_ms/u);cleanupCalls++;cleanupStarted();return new Promise<{rowCount:number;rows:never[]}>(resolve=>{finishCleanup=resolve;});});
  const connect=mock.method(database,'connect',async()=>{transactions++;return {query:async()=>({rowCount:0,rows:[]}),release:()=>{}};});
  const end=mock.method(database,'end');
  const runtime=createYxxH5Runtime({pool:database,scopeSecret:'runtime-test-secret'.repeat(3),role:'WORKER',options:{
    enabled:true,privateRoot:directory,key:Buffer.alloc(32,2),ffmpegPath:h5Env.YIXIAOXIU_H5_FFMPEG_PATH,ffprobePath:h5Env.YIXIAOXIU_H5_FFPROBE_PATH,
  }});
  try{
    const first=runtime.runOnce();await runtime.runOnce();await started;assert.equal(cleanupCalls,1);assert.equal(transactions,0);
    assert.ok(finishCleanup);finishCleanup({rowCount:0,rows:[]});await first;
    await runtime.runOnce();assert.equal(cleanupCalls,1);assert.equal(transactions,2);
    await runtime.close();await runtime.runOnce();assert.equal(transactions,2);assert.equal(end.mock.callCount(),0);
    assert.deepEqual(runtime.sdk,{enabled:false,corp_id:null,agent_id:null});assert.deepEqual(await readdir(directory),[]);
  }finally{finishCleanup?.({rowCount:0,rows:[]});await runtime.close();cleanup.mock.restore();connect.mock.restore();end.mock.restore();await database.end();await rm(directory,{recursive:true,force:true});}
});
