import {createServer} from 'node:http';
import type {G1RoleCommand} from '../../app/server/scripts/p2-g1-process-role.mjs';

type Probe = G1RoleCommand
  | {type:'g2-probe-send';request_id:string;token:string;deliveryId:string;key:string}
  | {type:'g2-probe-release'|'g2-probe-state';request_id:string};
const role=process.env.P2_G1_PROCESS_ROLE;
const send=(message:Record<string,unknown>)=>process.send?.(message);
const result=(request:{request_id:string},value:unknown)=>send({type:'control-response',role,request_id:request.request_id,ok:true,result:value});
const server=role==='APP'?createServer((_request,response)=>{
  response.setHeader('Content-Type','application/json');response.end('{"ok":true}');
}):null;
const held:{id:string;delivery:string;key:string}[]=[];
const replies:{id:string;receipt:string|null}[]=[];
let received=0;
process.once('disconnect',()=>process.exit(0));
process.on('message',(message:Probe)=>{
  switch(message.type){
    case 'stop':
      if(server)server.close(()=>process.exit(0));else process.exit(0);
      return;
    case 'g2-probe-send':
      send({type:'provider-send-request',role,request_id:message.token,request:{
        provider:'WECOM_AIBOT',channel_account_id:'synthetic',target_type:'PERSON',target_id:'synthetic-member',
        delivery_id:message.deliveryId,idempotency_key:message.key,message:{message_type:'text',content:{text:'合成通知'}},
      }});
      result(message,true);return;
    case 'provider-send-request':
      received++;
      held.push({id:message.request_id,delivery:message.request.delivery_id,key:message.request.idempotency_key});return;
    case 'g2-probe-release': {
      const entry=held.shift();if(!entry)throw Error('EXPECTED_HELD_PROVIDER_REQUEST');
      send({type:'provider-send-response',role,request_id:entry.id,ok:true,
        result:{outcome:'ACKNOWLEDGED',provider_message_id:entry.delivery,error_code:null,retryable:false}});
      result(message,entry.key);return;
    }
    case 'provider-send-response':
      replies.push({id:message.request_id,receipt:message.ok?message.result.provider_message_id:null});return;
    case 'g2-probe-state':
      result(message,{received,held:held.length,replies});return;
  }
});
const ready=()=>send({type:'role-ready',role,authenticated:role==='GATEWAY',worker_ready:role==='WORKER'});
if(server)server.listen(Number(process.env.P2_G1_LISTEN_PORT),'127.0.0.1',ready);else ready();
