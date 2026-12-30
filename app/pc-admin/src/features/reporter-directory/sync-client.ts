import {ApiError,decodeWorkbenchDateTime,decodeWorkbenchId,decodeWorkbenchObject,readWorkbench} from '../../api/client';

const endpoint='/api/workbench/reporter-directory/sync';
const failures={
  ACCESS_REVOKED:'发起人的管理权限已失效',
  LEASE_EXPIRED:'任务超时中断',
  STOPPED:'任务已停止',
  REPORTER_SYNC_FAILED:'通讯录更新失败',
};
function invalid():never{throw new ApiError(502,'INVALID_RESPONSE');}
function fields(value:unknown,names:string[]){
  const row=decodeWorkbenchObject(value);
  if(Object.keys(row).length!==names.length||!names.every(name=>Object.hasOwn(row,name)))invalid();
  return row;
}
function count(value:unknown,max=20000){
  if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>max)invalid();
  return value;
}
function state(value:unknown):'QUEUED'|'RUNNING'|'SUCCEEDED'|'FAILED'{
  if(value!=='QUEUED'&&value!=='RUNNING'&&value!=='SUCCEEDED'&&value!=='FAILED')invalid();
  return value;
}
function failure(value:unknown){
  if(typeof value!=='string'||!Object.hasOwn(failures,value))invalid();
  return failures[value as keyof typeof failures];
}
function run(value:unknown){
  const v=fields(value,['run_id','status','trigger','operator','requested_at','started_at','completed_at','added','changed','removed','error_code']);
  const status=state(v.status),done=status==='SUCCEEDED',failed=status==='FAILED';
  const trigger=v.trigger,operator=v.operator;
  if(trigger!=='MANUAL'&&trigger!=='SCHEDULED')invalid();
  if(operator!==null&&(typeof operator!=='string'||!operator.trim()||operator.length>128||/[\p{Cc}\p{Cf}]|\d{5}/u.test(operator)))invalid();
  if((done||failed)!==(v.completed_at!==null)||failed!==(v.error_code!==null)
    ||(status==='RUNNING'||done)&&v.started_at===null||status==='QUEUED'&&v.started_at!==null)invalid();
  // Earlier successful runs predate change counts. An unrecorded change is not a zero.
  const hasChanges=done&&v.added!==null;
  const delta=(n:unknown)=>hasChanges?count(n):n===null?null:invalid();
  return {
    run_id:decodeWorkbenchId(v.run_id),status,manual:trigger==='MANUAL',operator,
    requested_at:decodeWorkbenchDateTime(v.requested_at),
    started_at:v.started_at===null?null:decodeWorkbenchDateTime(v.started_at),
    completed_at:v.completed_at===null?null:decodeWorkbenchDateTime(v.completed_at),
    added:delta(v.added),changed:delta(v.changed),removed:delta(v.removed),
    error:v.error_code===null?null:failure(v.error_code),
  };
}
export type SyncRun=ReturnType<typeof run>;
export type SyncLookup={run_id:string}|{client_command_id:string};

export function readSync(signal:AbortSignal,lookup:SyncLookup|null){
  const path=lookup?endpoint+'?'+new URLSearchParams(lookup):endpoint;
  return readWorkbench(path,signal,(value,response)=>{
    const extra=value&&typeof value==='object'&&'sync_delayed' in value?['sync_delayed']:[];
    const v=fields(value,[...extra,'last_success_at','members','departments','next_scheduled_at','history','tracked']);
    if(extra.length&&v.sync_delayed!==true)invalid();
    if(response.status!==200||!Array.isArray(v.history)||v.history.length>10)invalid();
    const history=v.history.map(run),tracked=v.tracked===null?null:run(v.tracked);
    if(new Set(history.map(row=>row.run_id)).size!==history.length
      ||(!lookup&&tracked)||(lookup&&'run_id' in lookup&&lookup.run_id!==tracked?.run_id))invalid();
    const members=count(v.members),departments=count(v.departments,5000);
    if(v.last_success_at===null?members!==0||departments!==0:!members||!departments)invalid();
    return {members,departments,history,tracked,delayed:v.sync_delayed===true,
      last_success_at:v.last_success_at===null?null:decodeWorkbenchDateTime(v.last_success_at),
      next_scheduled_at:decodeWorkbenchDateTime(v.next_scheduled_at)};
  });
}

export function requestSync(commandId:string,csrf:string,signal:AbortSignal){
  return readWorkbench(endpoint,signal,(value,response)=>{
    if(response.status!==202)invalid();
    const v=fields(value,['run_id','status']);
    return {run_id:decodeWorkbenchId(v.run_id),status:state(v.status)};
  },{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':commandId},
    body:JSON.stringify({client_command_id:commandId})});
}
