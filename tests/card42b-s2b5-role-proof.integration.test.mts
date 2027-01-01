import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {migrationConnection} from '../app/server/scripts/migration-database.mjs';
import {listenConversationWorkbenchServer} from '../app/server/src/p2-006-workbench-http.mjs';
import {createP2016Runtime} from './helpers/isolated-workbench-runtime.mjs';
import {createPostgresPool,type PostgresPool,type PostgresPoolClient} from '../app/server/src/platform/postgres-pool.mjs';
import {observeWorkbenchRequest} from './helpers/card42a-sql-observer.mjs';
import {observeBlockedQuery} from './helpers/card42b-parent-prelock-timeout.mjs';
import {assertNoP2015Residual} from './helpers/p2-015-postgres-harness.mjs';
import {t11Http,type T11Fixture} from './helpers/t11-completion-fixture.mjs';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';

const prefix='ticket_card42b_s2b5_';
const canonical={error:{code:'WORKBENCH_STORAGE_FAILED',retryable:true}};
const settingsSql=`SELECT session_user AS role,current_database() AS db,
  current_setting('statement_timeout') AS statement,current_setting('lock_timeout') AS lock,
  current_setting('idle_in_transaction_session_timeout') AS idle`;

async function withRole(f:T11Fixture,run:(pool:PostgresPool,role:string)=>Promise<void>){
  const db=new URL(f.databaseUrl).pathname.slice(1);
  assert.match(db,/^ticket_card42b_s2b5_[a-z0-9_]+$/u);
  const role=prefix+'role_'+randomUUID().slice(0,8),password=randomBytes(24).toString('hex');
  const login={...f.databaseConnection,user:role,password};
  await f.pool.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
  try {
    // Derived schema identifiers are quoted by this fixture database. Grants are local to it.
    const schemas=await f.pool.query<{schema:string}>("SELECT quote_ident(nspname) AS schema FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'");
    for(const {schema} of schemas.rows){
      await f.pool.query(`GRANT USAGE ON SCHEMA ${schema} TO "${role}"`);
      await f.pool.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${schema} TO "${role}"`);
      await f.pool.query(`GRANT USAGE,SELECT,UPDATE ON ALL SEQUENCES IN SCHEMA ${schema} TO "${role}"`);
    }
    const script=fileURLToPath(new URL('../app/server/scripts/db-role-timeouts.mjs',import.meta.url));
    for(const mode of ['apply','check']){
      const result=spawnSync(process.execPath,[script,'--role',role,'--'+mode],{
        encoding:'utf8',env:{...process.env,PILOT_DATABASE_URL:f.databaseUrl,WORKBENCH_EXPECTED_DATABASE:db},
      });
      assert.equal(result.status,0,result.stderr);
      assert.deepEqual(JSON.parse(result.stdout),{mode,role,database:db,ok:true,settings:[
        {name:'statement_timeout',current:'5s',target:'5s',matches:true},
        {name:'lock_timeout',current:'3s',target:'3s',matches:true},
        {name:'idle_in_transaction_session_timeout',current:'30s',target:'30s',matches:true},
      ]});
    }
    const maintenance=createPostgresPool({...migrationConnection(login),max:1});
    try{assert.deepEqual((await maintenance.query(settingsSql)).rows,[{role,db,statement:'0',lock:'30s',idle:'30s'}]);}
    finally{await maintenance.end();}
    const pool=createPostgresPool({...login,max:1,connectionTimeoutMillis:5000,application_name:'s2b5_role_proof'});
    try{
      assert.deepEqual((await pool.query(settingsSql)).rows,[{role,db,statement:'5s',lock:'3s',idle:'30s'}]);
      await run(pool,role);
    }finally{await pool.end();}
  }finally{
    try{await f.pool.query(`DROP OWNED BY "${role}"`);}
    finally{await f.pool.query(`DROP ROLE "${role}"`);}
    assert.equal((await f.pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).rowCount,0);
  }
}

async function blockedRequest(admin:PostgresPool,pool:PostgresPool,role:string,state:'55P03'|'57014',
                              operation:'read'|'command',request:()=>Promise<Response>){
  const gate=await admin.connect();
  let pending:ReturnType<typeof observeWorkbenchRequest<Response>>|undefined;
  const match=operation==='read'?/FROM pilot_ticket\.ticket_command_receipt/u:/INSERT INTO pilot_ticket\.ticket_event/u;
  try{
    await gate.query('BEGIN');
    await gate.query(operation==='read'?'LOCK TABLE pilot_ticket.ticket_command_receipt IN ACCESS EXCLUSIVE MODE':'LOCK TABLE pilot_ticket.ticket_event IN SHARE MODE');
    let armed=0,receiptStarted=false,businessSavepoint=false;
    pending=observeWorkbenchRequest(pool,request,async(sql,owner)=>{
      if(sql.includes('INSERT INTO pilot_ticket.ticket_command_receipt'))receiptStarted=true;
      if(sql==='SAVEPOINT p2016_business')businessSavepoint=true;
      if(!match.test(sql))return;
      if(operation==='command')assert.ok(receiptStarted&&businessSavepoint,'wait must be inside the ledger business savepoint');
      armed++;
      if(state==='57014')await owner.query("SET LOCAL statement_timeout='1s'");
    });
    void pending.catch(()=>{});
    const blocked=await observeBlockedQuery(gate,match);
    const blockedRole=await gate.query<{usename:string}>('SELECT usename FROM pg_stat_activity WHERE pid=$1',[blocked]);
    assert.equal(blockedRole.rows[0]?.usename,role);
    const response=(await pending).value;
    assert.equal(armed,1);
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),canonical);
  }finally{
    try{await gate.query('ROLLBACK');}finally{gate.release();await pending?.catch(()=>{});}
  }
}

test('fixture role defaults produce real lock, statement and idle SQLSTATEs with HTTP recovery', {timeout:120_000},async()=>{
  const dbUrl=process.env.PILOT_DATABASE_URL;
  assert.ok(dbUrl,'PILOT_DATABASE_URL is required');
  await withWeb01Fixture(async(f:T11Fixture)=>{
    assert.equal((await f.pool.query("SELECT current_setting('server_version_num')::int/10000 AS major")).rows[0]?.major,18);
    await f.runtime.stop();
    await withRole(f,async(pool,role)=>{
      const states:string[]=[];
      // The wire ErrorResponse identifies the database cause even when the public mapper replaces it.
      const record=(error:{code:string})=>states.push(error.code);
      const attach=(client:PostgresPoolClient)=>{
        if(client&&!client.connection.listeners('errorMessage').includes(record))client.connection.on('errorMessage',record);
      };
      pool.on('acquire',attach);
      const runtime=createP2016Runtime({pool,flags:{TICKET_LIFECYCLE_WORKBENCH_ENABLED:true},
        publicOrigin:f.origin,listenPort:Number(new URL(f.origin).port),principalId:f.principals[0]?.id??'',
        workbenchInternalNotesEnabled:true,workbenchDraftRecoveryEnabled:true,externalSendEnabled:false});
      try{
        // Start the actual HTTP host without the independent projection timer competing for the observed connection.
        await listenConversationWorkbenchServer(runtime.server,{port:Number(new URL(f.origin).port)});
        const cookie=runtime.authenticate.browserCookies?.()[0];
        assert.ok(cookie);
        const http=await t11Http({...f,runtime,cookies:[cookie.name+'='+cookie.value]});
        const id=f.tickets[0]?.ticket.id;
        assert.ok(id);
        const receiptPath='/api/tickets/'+id+'/internal-notes/commands/';
        const beforeRead=states.length;
        await blockedRequest(f.pool,pool,role,'57014','read',()=>http.get(receiptPath+randomUUID()));
        assert.deepEqual(states.slice(beforeRead),['57014']);
        assert.equal((await http.get(receiptPath+randomUUID())).status,200);

        for(const state of ['55P03','57014'] as const){
          const before=await http.detail(id);
          const command={client_command_id:randomUUID(),expected_version:before.version,reason_code:'WORKBENCH_INTERNAL_NOTE',
            note:'回执回滚（合成）',external_visible:false};
          const send=():Promise<Response>=>http.post(id,'internal-notes',command);
          const index=states.length;
          await blockedRequest(f.pool,pool,role,state,'command',send);
          assert.deepEqual(states.slice(index),[state]);
          assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[command.client_command_id])).rowCount,0);
          assert.equal((await http.detail(id)).version,before.version);
          const retried=await send();
          assert.equal(retried.status,200);
          const result=await retried.json() as {ok:boolean;replayed:boolean;ticket_version:number};
          assert.equal(result.ok,true);assert.equal(result.replayed,false);assert.equal(result.ticket_version,before.version+1);
          const replay=await send();
          assert.equal(replay.status,200);
          assert.deepEqual(await replay.json(),{...result,replayed:true});
          assert.deepEqual((await f.pool.query('SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[command.client_command_id])).rows,[{state:'COMMITTED'}]);
          assert.equal((await http.detail(id)).version,result.ticket_version);
        }

        const idle=await pool.connect();
        let pid:number|undefined;
        const atIdle=states.length;
        const removed=once(pool,'remove');
        try{
          pid=(await idle.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(pid);
          const ended=once(idle,'error');
          await idle.query('BEGIN');
          const [error]=await ended;
          assert.equal(error.code,'25P03');
        }finally{idle.release();}
        assert.equal((await removed)[0],idle);
        assert.deepEqual(states.slice(atIdle),['25P03']);
        assert.equal((await http.get('/api/tickets/'+id)).status,200);
        assert.equal((await f.pool.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1',[pid])).rowCount,0);
        assert.notEqual((await pool.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid,pid);
      }finally{await runtime.stop();}
    });
  },{namePrefix:prefix,manualProjection:true});
  await assertNoP2015Residual({databaseUrl:dbUrl});
});
