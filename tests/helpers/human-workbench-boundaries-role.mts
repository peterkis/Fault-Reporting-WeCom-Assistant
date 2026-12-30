import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {appendFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {main} from '../../app/server/scripts/human-workbench-role.mjs';
import type {WeComGatewayClient} from '../../app/server/src/p2-g1-wecom-gateway.mjs';
import type {SendMsgBody} from '@wecom/aibot-node-sdk';
const settings=JSON.parse(process.env.WORKBENCH_ROLE_SETTINGS??'') as {notificationBindingsFile?:string;role:string;groupRoutes?:{groupId:string;url:string}[]};
const file=settings.notificationBindingsFile?join(dirname(settings.notificationBindingsFile),'boundaries.jsonl'):join(tmpdir(),new URL(process.env.PILOT_DATABASE_URL??'').pathname.slice(1)+'-worker-boundaries.jsonl');
const record=(value:object)=>appendFileSync(file,JSON.stringify(value)+'\n');
record({role:settings.role,pid:process.pid,event:'environment',has_app_secret:!!process.env.APP_SECRET,has_bot_secret:!!process.env.WECOM_BOT_SECRET,has_identity_key:!!process.env.PILOT_LOG_IDENTITY_HASH_KEY,has_reporter_secret:!!process.env.P2_016_REPORTER_HMAC_SECRET,has_unrelated_secret:!!process.env.UNRELATED_MODEL_API_KEY});
const fetchImpl:typeof fetch=async(input,init)=>{
 const url=new URL(input instanceof Request?input.url:String(input));
 if(url.origin==='https://rd-api.mobimedical.cn'){
  const params=new URLSearchParams(String(init?.body));
  if(settings.role==='APP'){
   assert.equal(process.env.THIRD_STAFF_INFO_SYNC_KEY,undefined);
   if(url.pathname==='/8024/token/getToken'){
    assert.equal(params.get('key'),'synthetic-selection-key');
    return Response.json({result:'TRUE',data:{token:'selected-detail'}});
   }
   assert.equal(url.pathname,'/8024/token/getUserInfo');assert.equal(params.get('token'),'selected-detail');
   assert.equal(params.get('uid'),'staff-01');record({role:settings.role,event:'selected-detail'});
   return Response.json({result:'TRUE',data:{user_id:'synthetic-a',employee_id:'staff-01',nickname:'合成报修人',phoneno:'13800001111',sex:'F'}});
  }
  assert.equal(settings.role,'WORKER');
  if(url.pathname==='/8024/token/getToken'){
   assert.equal(params.get('key'),'synthetic-directory-key');
   return Response.json({result:'TRUE',data:{token:'directory-test'}});
  }
  assert.equal(url.pathname,'/8024/token/getOrganizationTree');
  assert.equal(params.get('parent_id'),'synthetic-approved');
  const member={user_id:'synthetic-a',nickname:'合成报修人',tuishiben_id:'staff-01'};
  return Response.json({result:'TRUE',data:[{id:'a',name:'门诊',users:[member],children:[
   {id:'b',name:'综合科',users:[member],children:[]}
  ]}]});
 }
 assert.equal(url.origin,'https://qyapi.weixin.qq.com');
 let body:unknown;
 if(url.pathname==='/cgi-bin/gettoken')body={errcode:0,access_token:'isolated-token',expires_in:7200};
 else if(url.pathname==='/cgi-bin/batch/userid_to_openuserid'){const payload=JSON.parse(String(init?.body)) as {userid_list:string[]};body={errcode:0,open_userid_list:payload.userid_list.map(userid=>({userid,open_userid:'open-'+userid}))};}
 else if(url.pathname==='/cgi-bin/user/get'){
  const id=url.searchParams.get('userid');
  if(id==='open-synthetic-A'&&settings.role==='APP'&&process.env.THIRD_STAFF_SELECTION_KEY){
   record({role:settings.role,event:'selected-member'});
   return Response.json({errcode:0,userid:id,status:1,enable:1,name:'合成报修人'});
  }
  const allowed=['open-new-visible-member','open-new-visible-group-member','open-runtime-staff','open-runtime-handler'].includes(id??'');
  record({role:settings.role,event:'member-read',allowed});
  body=allowed?{errcode:0,userid:id,status:1,enable:1,name:id==='open-new-visible-group-member'?'自动采集群报修人':'自动采集私聊报修人',department:[7],main_department:7}:{errcode:60011};
 }
 else if(url.pathname==='/cgi-bin/department/get'){assert.equal(url.searchParams.get('id'),'7');record({role:settings.role,event:'department-read'});body={errcode:0,department:{id:7,name:'自动采集合成科室'}};}
 else if(url.pathname==='/cgi-bin/auth/getuserinfo'){
  const identities:Record<string,string>={staff:'runtime-staff',handler:'runtime-handler',member:'synthetic-A','member-b':'synthetic-B'};
  const identity=identities[url.searchParams.get('code')??''];assert.ok(identity,'ISOLATED_OAUTH_CODE_REQUIRED');
  body={errcode:0,userid:'open-'+identity};
 }
 else if(url.pathname==='/cgi-bin/message/send'){record({role:settings.role,event:'app-send',payload:JSON.parse(String(init?.body))});body={errcode:0,msgid:'isolated-app-ack'};}
 else if(url.pathname==='/cgi-bin/webhook/send'){const route=settings.groupRoutes?.find(route=>route.url===url.href);assert.ok(route,'ISOLATED_GROUP_ROUTE_REQUIRED');record({role:settings.role,event:'group-send',target:route.groupId,payload:JSON.parse(String(init?.body))});body={errcode:0};}
 else throw Error('ISOLATED_EXTERNAL_PATH_FORBIDDEN');
 return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
};
class Sdk extends EventEmitter implements WeComGatewayClient{
 // An isolated SDK leaf, not a production ingress or a replacement business service.
 private readonly input=createServer((req,res)=>{
  if(req.method!=='POST'||req.url!=='/message'){res.writeHead(404).end();return;}
  const chunks:Buffer[]=[];let size=0;
  req.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>16384){req.destroy();return;}chunks.push(chunk);});
  req.on('end',()=>{
   try{const frame:unknown=JSON.parse(Buffer.concat(chunks).toString());this.emit('message.text',frame);res.writeHead(202).end();}
   catch{res.writeHead(400).end();}
  });
 });
 connect(){
  this.input.once('error',error=>this.emit('error',error));
  this.input.listen(0,'127.0.0.1',()=>{const address=this.input.address();assert.ok(address&&typeof address==='object');record({role:settings.role,event:'gateway-input-boundary',port:address.port});this.emit('authenticated');});
 }
 disconnect(){this.input.closeAllConnections();this.input.close();this.emit('disconnected');}
 async sendMessage(target:string,body:SendMsgBody){record({role:settings.role,event:'bot-send',target,body});return {errcode:0,headers:{req_id:'isolated-bot-ack'}};}
}
await main(process.argv.slice(2),{fetchImpl,clientFactory:()=>new Sdk()}).catch(error=>{
 const code=error instanceof Error&&/^[A-Za-z0-9_: .,-]+$/u.test(error.message)?error.message:'UNAVAILABLE';
 record({role:settings.role,event:'failed',code});process.send?.({type:'role-failed',error_code:code});process.exit(1);
});
