import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {migrateTicketReporterSex} from '../../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {migrateBotReporterSex} from '../../app/server/scripts/bot-reporter-sex-migrate.mjs';
import {migrateReporterHistory} from '../../app/server/scripts/ticket-reporter-history-migrate.mjs';
import {migrateReporterSync} from '../../app/server/scripts/manual-reporter-sync-migrate.mjs';
import {migrateReporterSearch} from '../../app/server/scripts/manual-reporter-search-migrate.mjs';
import {migrateManualReporterContact} from '../../app/server/scripts/manual-reporter-contact-migrate.mjs';
import {migrateManualSupplement} from '../../app/server/scripts/manual-supplement-migrate.mjs';
import {migrateManualReporterFeedback} from '../../app/server/scripts/manual-reporter-feedback-migrate.mjs';

function object(value:unknown){
  assert.ok(value&&typeof value==='object'&&!Array.isArray(value));
  return value as Record<string,unknown>;
}

interface Original {
  pool:PostgresPool;
  databaseUrl:string;
  origin:string;
  cookie:string;
  other:string;
  csrf:string;
  commandId:string;
  result:Record<string,unknown>;
}

// Run only on the v1 fixture's own ephemeral database. The original App has
// already committed a v1 admission and remains online with all new flags off.
export async function exerciseManualUpgrade({pool,databaseUrl,origin,cookie,other,csrf,commandId,result}:Original){
  const target={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1)};
  const get=(route:string,credential=cookie)=>fetch(origin+route,{headers:{cookie:credential}});
  const reports='/api/workbench/reports',receipt=reports+'/commands/'+commandId;
  const protectedState=async()=>{
    const facts=await pool.query<{proof:string;stored:string;schema:string}>(`
      SELECT i.manual_reporter_verification->>'schema_version' AS schema,
        jsonb_build_array(i.manual_reporter_verification,i.manual_report_snapshot,
          i.manual_actor_principal_id,j.reporter_identity_hash,j.linked_ticket_id,t.ticket_no,t.status,t.version)::text AS proof,
        jsonb_build_array(r.command_hash,r.command_type,r.state,r.result_snapshot)::text AS stored
      FROM intake.service_intake i
      JOIN intake.contact_journey j ON j.origin_intake_id=i.id
      JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id AND j.linked_ticket_id=t.id
      JOIN pilot_ticket.ticket_command_receipt r ON r.actor_principal_id=i.manual_actor_principal_id
        AND r.client_command_id=$2 AND r.command_type='WORKBENCH_MANUAL_REPORT' AND r.state='COMMITTED'
      WHERE i.id=$1 AND i.source_channel='MANUAL'`,[result.intake_id,commandId]);
    assert.equal(facts.rowCount,1);
    const row=facts.rows[0];assert.ok(row);assert.equal(row.schema,'1');
    const response=await get(receipt);assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{client_command_id:commandId,state:'COMMITTED',result:{...result,replayed:true}});
    // Never print the original proof, recipient, raw callback or cookie.
    return createHash('sha256').update(row.proof).update(row.stored).digest('hex');
  };
  const original=await protectedState();
  const extensions=[migrateTicketReporterSex,migrateBotReporterSex,migrateReporterHistory,migrateReporterSync,
    migrateReporterSearch,migrateManualReporterContact,migrateManualSupplement,migrateManualReporterFeedback];
  for(const migrate of extensions){
    assert.equal((await migrate(target)).status,'PENDING',migrate.name);
    assert.equal((await migrate({...target,mode:'apply'})).status,'APPLIED',migrate.name);
    assert.equal((await migrate({...target,mode:'apply'})).status,'NOOP_ALREADY_APPLIED',migrate.name);
    assert.equal(await protectedState(),original,migrate.name);
  }
  for(const migrate of extensions)assert.equal((await migrate(target)).status,'NOOP_ALREADY_APPLIED',migrate.name);
  const caps=await get(reports+'/capabilities');assert.equal(caps.status,200);
  const capabilities=object(await caps.json());
  assert.equal(capabilities.can_create,true);assert.notEqual(capabilities.reporter_directory_admission_enabled,true);
  assert.notEqual(capabilities.reporter_directory_suggestions_enabled,true);
  const unrelated=await get(receipt,other);
  if(unrelated.status===200){
    const body=object(await unrelated.json());
    assert.equal(body.state,'UNKNOWN');assert.equal('result' in body,false);
  }else assert.ok(unrelated.status===403||unrelated.status===404);
  const id=randomUUID();
  const register=()=>fetch(origin+reports,{method:'POST',headers:{cookie,origin,'content-type':'application/json',
    'idempotency-key':id,'x-csrf-token':csrf},body:JSON.stringify({schema_version:1,client_command_id:id,source:'ON_SITE',
      reporter:{verification:'UNVERIFIED',name:'合成手填人员',contact:'8100',department:'合成门诊'},
      location:{text:'诊室',unknown:false},description:'合成现场打印机无法打印。'})});
  const manual=await register();assert.equal(manual.status,202);
  const accepted=object(await manual.json());assert.ok(accepted.ticket);assert.equal(accepted.reporter_verification,'UNVERIFIED');
  assert.equal(accepted.external_notification,false);
  const replay=await register();assert.equal(replay.status,200);
  assert.deepEqual(await replay.json(),{...accepted,replayed:true});
  assert.equal((await pool.query('SELECT 1 FROM pilot_ticket.ticket WHERE source_intake_id=$1',[accepted.intake_id])).rowCount,1);
  assert.equal((await pool.query('SELECT 1 FROM workbench_reporter.manual_report_contact')).rowCount,0);
  assert.equal((await pool.query("SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1 AND state='COMMITTED'",[id])).rowCount,1);
  assert.equal((await migrateManualReporterFeedback({...target,mode:'rollback'})).status,'ROLLED_BACK');
  assert.equal(await protectedState(),original);
  const after=await get(reports+'/commands/'+id);
  assert.equal(after.status,200);
  assert.deepEqual(await after.json(),{client_command_id:id,state:'COMMITTED',result:{...accepted,replayed:true}});
  assert.equal((await migrateManualReporterFeedback({...target,mode:'apply'})).status,'APPLIED');
  assert.equal(await protectedState(),original);
  console.log('MRD39_UPGRADE',JSON.stringify({extensions:extensions.length,oldProof:true,oldReceipt:true,
    unrelatedReaderDenied:true,legacyManual:1,duplicateIntakes:0,unusedFeedbackRollback:true}));
}
