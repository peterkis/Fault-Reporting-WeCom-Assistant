import {preparePhoto} from '../../app/server/src/yxx-h5-visual-image.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {request as send} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {migrateManualSupplement} from '../../app/server/scripts/manual-supplement-migrate.mjs';
import {migrateManualReporterFeedback} from '../../app/server/scripts/manual-reporter-feedback-migrate.mjs';
import {withT43Fixture,rows,text,version,object,type T43Fixture,type HttpClient} from './t43-full-service-fixture.mjs';
import {chooseReporter} from './t43-manual-directory.mjs';
import {get,start,complete} from './t43-service-actions.mjs';

const base='/api/yixiaoxiu/manual-tickets/',reports='/api/yixiaoxiu/my-reports?source=MANUAL';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==','base64');
export async function setup(f:T43Fixture,migrate=true,enabled=true){
  if(migrate){
    const migration={databaseUrl:f.databaseUrl,expectedDatabase:new URL(f.databaseUrl).pathname.slice(1)};
    assert.equal((await migrateManualSupplement(migration)).status,'PENDING');
    assert.equal((await migrateManualSupplement({...migration,mode:'apply'})).status,'APPLIED');
    assert.equal((await migrateManualSupplement(migration)).status,'NOOP_ALREADY_APPLIED');
  }
  const admin=f.staff[0];assert.ok(admin);
  const choice=await chooseReporter(admin);
  const response=await admin.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),
    source:'PHONE',description:'合成打印机无法打印，请协助处理。',location:{text:'合成科室',unknown:false},reporter:choice.reporter});
  assert.equal(response.status,202,response.raw);
  const ticket=await f.intake(text(response.body.intake_id));assert.ok(ticket.ticketId);
  const no=(await get(admin,'/api/tickets/'+ticket.ticketId)).ticket_no;
  const ref=text(rows((await get(f.member,reports)).items).find(row=>object(row.ticket).ticket_no===no)?.ref);
  const target=await get(f.member,base+ref+'/supplements');
  assert.equal(target.can_supplement,enabled);
  return {ticket,ref,admin,id:ticket.ticketId,path:base+ref+'/supplements',v:version(target.ticket_version)};
}
export type Setup=Awaited<ReturnType<typeof setup>>;
const command=(v:number,media_refs:string[]=[],content='合成追加故障描述')=>({
  schema_version:1,client_command_id:randomUUID(),expected_ticket_version:v,text:content,media_refs,
});
async function binary(f:T43Fixture,http:HttpClient,path:string,upload?:{id:string;csrf:string;body?:Buffer}){
  const body=upload?.body??png;
  return new Promise<{status:number;bytes:Buffer}>((resolve,reject)=>{
    const req=send(f.backendOrigin+path,{method:upload?.body?'POST':upload?'PUT':'GET',headers:{
      host:new URL(f.origin).host,origin:f.origin,connection:'close',cookie:[...http.cookies].map(([k,v])=>k+'='+v).join('; '),
      ...(upload?{accept:'application/vnd.yixiaoxiu.v2+json','content-type':upload.body?'application/json':'image/png','content-length':body.length,'idempotency-key':upload.id,'x-csrf-token':upload.csrf}:{})}},res=>{
        const chunks:Buffer[]=[];res.on('error',reject);res.on('data',(b:Buffer)=>chunks.push(b));
        res.on('end',()=>resolve({status:res.statusCode??0,bytes:Buffer.concat(chunks)}));
      });
    req.on('error',reject);req.setTimeout(10000,()=>req.destroy(Error('MRD17_MEDIA_TIMEOUT')));req.end(upload?body:undefined);
  });
}
async function upload(f:T43Fixture,ref:string,v:number,client=f.member,manual=true){
  const client_command_id=randomUUID(),response=await client.post(manual?base+ref+'/media/uploads':'/api/yixiaoxiu/media/uploads',
    {schema_version:1,client_command_id,...(manual?{expected_ticket_version:v}:{}),kind:'IMAGE',mime_type:'image/png',byte_size:png.length,duration_ms:null});
  assert.equal(response.status,201,response.raw);
  const id=text(response.body.media_ref),boot=await get(client,'/api/yixiaoxiu/bootstrap');
  const result=await binary(f,client,'/api/yixiaoxiu/media/uploads/'+id+'/content',{id:client_command_id,csrf:text(boot.csrf_token)});
  assert.equal(result.status,200,result.bytes.toString());return id;
}
async function webMedia(f:T43Fixture,media:string){
  const id=randomUUID(),boot=await get(f.member,'/api/yixiaoxiu/bootstrap');
  return binary(f,f.member,'/api/yixiaoxiu/requests',{id,csrf:text(boot.csrf_token),
    body:Buffer.from(JSON.stringify({schema_version:2,client_command_id:id,intent:'FAULT',description:null,
      location:{text:null,unknown:true},media_refs:[media]}))});
}
export async function testManualSupplementDisabled(){
  await withT43Fixture(async f=>{
    const {ref,path,v}=await setup(f,true,false);
    assert.equal((await get(f.member,'/api/reporter/tickets/'+ref)).manual_source,'PHONE');
    assert.equal((await f.member.post(path,command(v))).status,404);
    assert.equal((await f.member.post(base+ref+'/media/uploads',{client_command_id:randomUUID(),expected_ticket_version:v})).status,404);
    assert.equal((await f.pool.query('SELECT 1 FROM workbench_reporter.manual_supplement')).rowCount,0);
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_media_upload')).rowCount,0);
    const media=await upload(f,'',1,f.member,false);
    assert.equal((await webMedia(f,media)).status,202);
    assert.equal((await f.pool.query("SELECT 1 FROM intake.web_media_upload WHERE media_ref=$1 AND state='BOUND' AND intake_id IS NOT NULL AND manual_ticket_id IS NULL",[media])).rowCount,1);
    const web=await f.webReport('合成网页报修，打印机无法打印。');
    assert.ok(web.requestRef);
    assert.equal((await f.member.post('/api/yixiaoxiu/requests/'+web.requestRef+'/supplements',
      {schema_version:1,client_command_id:randomUUID(),expected_input_revision:'1',text:'网页补充仍可用'})).status,202);
  },{reporterDirectory:true,manualMemberH5:true});
}
export async function testManualSupplement(){
  await withT43Fixture(async f=>{
    const {ticket,ref,admin,id,path,v}=await setup(f),other=f.members[1];assert.ok(other&&f.directory);
    assert.equal((await migrateManualReporterFeedback({databaseUrl:f.databaseUrl,
      expectedDatabase:new URL(f.databaseUrl).pathname.slice(1),mode:'apply'})).status,'APPLIED');
    const feedbackPath=base+ref+'/feedback';
    const feedbackContext=async()=>object((await get(f.member,feedbackPath)).feedback_context);
    assert.equal((await feedbackContext()).can_feedback,false);
    const media=await upload(f,ref,v);
    assert.equal((await webMedia(f,media)).status,404);
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_request_binding')).rowCount,0);
    const body=command(v,[media]),before=await get(admin,'/api/tickets/'+id);
    assert.equal((await other.post(path,body)).status,404);
    const results=await Promise.all([f.member.post(path,body),f.member.post(path,body)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,202],JSON.stringify(results.map(r=>r.body)));
    assert.deepEqual(results.map(r=>r.body.replayed).sort(),[false,true]);
    assert.equal((await f.member.post(path,{...body,text:'替换正文'})).status,409);
    assert.equal((await get(f.member,path+'/'+body.client_command_id)).state,'COMMITTED');
    assert.equal((await other.get(path+'/'+body.client_command_id)).status,404);
    assert.equal((await f.member.post(path,command(v,[media]))).status,409);
    assert.deepEqual(await get(admin,'/api/tickets/'+id),before);
    const item='/api/workbench/items/ticket/'+id,follow='/api/tickets/'+id+'/supplement-follow-up';
    const detail=await get(admin,item);
    const materials=rows(detail.records).filter(r=>r.text===body.text);
    assert.equal(materials.length,1);
    const material=materials[0];assert.ok(material);
    assert.deepEqual(material.manual_media,[{kind:'IMAGE',media_ref:media}]);
    const index=await get(admin,item+'/web-report');
    assert.equal(index.manual_media,true);
    assert.deepEqual(rows(index.media).map(m=>m.media_ref),[media]);
    assert.equal(index.can_publish_progress,false);
    assert.equal((await binary(f,admin,item+'/web-report/media/'+media+'?variant=ORIGINAL')).status,404);
    const link=item+'/manual-supplements/media/'+media+'?variant=ORIGINAL';
    const download=await binary(f,admin,link);
    assert.equal(download.status,200,download.bytes.toString());assert.notDeepEqual(download.bytes,png);
    assert.deepEqual(download.bytes,(await preparePhoto(png,'image/png',new AbortController().signal)).bytes);
    assert.ok([401,403,404].includes((await binary(f,other,link)).status));
    const target=object(material.read_material);
    assert.equal(target.revision,'2');
    assert.equal((await get(admin,follow)).has_pending_supplements,true);
    const found=rows((await get(admin,'/api/workbench/search?supplement=pending')).items);
    assert.deepEqual(found.map(row=>row.id),[id]);
    const pending=rows((await get(admin,follow)).items);
    assert.equal(pending.length,1);assert.equal(pending[0]?.source_ref,target.source_ref);
    assert.equal((await admin.post(item+'/read-position',{client_command_id:randomUUID(),...target})).status,200);
    const response=await admin.post(follow,{client_command_id:randomUUID(),action:'RECORD_DISPOSITION',...target,
      disposition_note:'INTERNAL_MRD17 仅供内部核对',mark_followed_up:true});
    assert.equal(response.status,200,response.raw);
    assert.equal((await get(admin,follow)).has_pending_supplements,false);
    assert.deepEqual(rows((await get(admin,'/api/workbench/search?supplement=followed')).items).map(row=>row.id),[id]);
    assert.equal(JSON.stringify(await get(f.member,'/api/reporter/tickets/'+ref+'/timeline')).includes('INTERNAL_MRD17'),false);
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_request_binding WHERE intake_id=$1',[ticket.intakeId])).rowCount,0);
    assert.equal((await f.pool.query('SELECT 1 FROM communication.outbox')).rowCount,0);
    assert.equal(f.senderCalls.length,0);
    await f.pool.query('UPDATE intake.web_media_upload SET expires_epoch_ms=created_epoch_ms+1 WHERE media_ref=$1',[media]);
    assert.equal((await binary(f,admin,link)).status,404);
    assert.equal((await f.member.post(path,body)).status,409);
    const extension=f.runtime.selfService;
    assert.ok(extension&&'h5' in extension);
    const store=object(object(extension.h5).media);
    assert.ok(typeof store.cleanupExpired==='function');assert.equal(await store.cleanupExpired(),1);
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_media_upload WHERE media_ref=$1 AND purged_epoch_ms IS NOT NULL',[media])).rowCount,1);
    const started=await start(f,ticket);await complete(admin,started,'INTERNAL_MRD17');
    assert.equal((await f.member.post(path,command(v))).status,409);
    assert.equal((await get(f.member,path)).can_supplement,false);
    const context=await feedbackContext();
    assert.equal(context.can_feedback,true);
    const unresolved={schema_version:1,client_command_id:randomUUID(),feedback:'STILL_UNRESOLVED',
      completed_round_ref:text(context.completed_round_ref),expected_ticket_version:version(context.ticket_version)};
    const result=await f.member.post(feedbackPath,unresolved);
    assert.equal(result.status,200,result.raw);
    assert.equal(object(result.body.ticket).status,'REOPENED');
    assert.deepEqual((await f.member.post(feedbackPath,unresolved)).body,{...result.body,replayed:true});
    assert.equal((await feedbackContext()).can_feedback,false);
    const next=await get(f.member,path);
    assert.equal(next.can_supplement,true);
    assert.equal(next.ticket_version,unresolved.expected_ticket_version+1);
    assert.equal((await f.member.post(path,command(v))).status,409);
    assert.equal(rows((await get(admin,item)).records).filter(r=>r.text===body.text).length,1);
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_request_binding WHERE intake_id=$1',[ticket.intakeId])).rowCount,0);
    assert.doesNotMatch(JSON.stringify(await get(f.member,'/api/reporter/tickets/'+ref+'/timeline')),/INTERNAL_MRD17/u);
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,manualMemberH5:true,manualSupplement:true,manualFeedbackEnabled:true,appOnly:true});
}

async function duringMediaWait(f:T43Fixture,target:Setup,media:string,change:()=>Promise<void>){
  const blocker=await f.pool.connect();
  let response:ReturnType<typeof f.member.post>|undefined,observed=false;
  try{
    await blocker.query('BEGIN');
    await blocker.query('SELECT media_ref FROM intake.web_media_upload WHERE media_ref=$1 FOR UPDATE',[media]);
    response=f.member.post(target.path,command(target.v,[media]));
    void response.catch(()=>undefined);
    const end=Date.now()+2200;
    do{
      const locks=await blocker.query(`SELECT 1 FROM pg_locks held WHERE held.locktype='transactionid' AND NOT held.granted
        AND pg_backend_pid()=ANY(pg_blocking_pids(held.pid))
        AND EXISTS(SELECT 1 FROM pg_locks acquired WHERE acquired.pid=held.pid AND acquired.granted
          AND acquired.relation='intake.web_media_upload'::regclass AND acquired.mode='RowShareLock')`);
      if(locks.rowCount){observed=true;break;}
      await delay(10);
    }while(Date.now()<end);
    if(observed)await change();
  }finally{await blocker.query('ROLLBACK');blocker.release();}
  const result=await response;
  assert.ok(observed,'append must reach media ownership and row lock before changing the source');
  assert.ok(result);return result.status;
}

export async function testManualSupplementDenials(){
  await withT43Fixture(async f=>{
    const first=await setup(f),second=await setup(f,false);
    const other=f.members[1],person=f.directory?.people[0];assert.ok(other&&person&&f.directory);
    const media=await upload(f,first.ref,first.v),different=await upload(f,second.ref,second.v);
    const expired=await upload(f,first.ref,first.v),foreign=await upload(f,'',1,other,false);
    await f.pool.query('UPDATE intake.web_media_upload SET expires_epoch_ms=created_epoch_ms+1 WHERE media_ref=$1',[expired]);
    for(const [bad,expected] of [[different,404],[foreign,404],[expired,409]] as const){
      const denied=await f.member.post(first.path,command(first.v,[media,bad]));
      assert.equal(denied.status,expected,denied.raw);
    }
    assert.equal((await f.member.post(first.path,command(first.v,[media,media]))).status,400);
    assert.equal((await f.member.post(first.path,{...command(first.v),feedback:'STILL_UNRESOLVED'})).status,400);
    assert.equal((await f.member.post(first.path,command(first.v+1))).status,409);
    assert.equal(await duringMediaWait(f,second,different,async()=>{await start(f,second.ticket);}),409);
    const body=command(first.v,[],'请帮忙查看诊室打印机');
    assert.equal((await f.member.post(first.path,body)).status,202);
    assert.equal((await f.member.post(first.path,body)).status,200);
    const denied=await duringMediaWait(f,first,media,async()=>{
      person.active=false;await f.directory?.replaceBindings();
    });
    assert.ok([403,404].includes(denied),'revoked while waiting: '+denied);
    for(const response of [await f.member.post(first.path,body),await f.member.get(first.path+'/'+body.client_command_id)]){
      assert.ok([403,404].includes(response.status),response.raw);
    }
    const supplements=(await f.pool.query<{content:string;media_refs:string[]}>('SELECT content,media_refs FROM workbench_reporter.manual_supplement')).rows;
    assert.deepEqual(supplements,[{content:body.text,media_refs:[]}]);
    assert.equal((await f.pool.query("SELECT 1 FROM intake.web_media_upload WHERE state='READY' AND manual_supplement_id IS NULL")).rowCount,4);
    assert.equal((await f.pool.query('SELECT 1 FROM communication.outbox')).rowCount,0);
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,manualMemberH5:true,manualSupplement:true});
}
