import {MessageBubble} from '../../design/components/MessageBubble/MessageBubble';
import {Timeline} from '../../design/components/Timeline/Timeline';
import type {ReactNode} from 'react';
import {Fragment,useEffect,useRef} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import type {Principal} from '../../api/client';
import {ApiError,captureWorkbenchRead,readWorkbench,subscribeWorkbenchTransport,workbenchTransportWritable,rejectAuthorization} from '../../api/client';
import {clearItemAuthorization,clearSessionAuthorization} from '../../app/authorization';
import {foregroundTextReader,hasForegroundText,observeForegroundOverlays} from '../personal-read/foreground-text';
import type {ConversationWorkspaceItem} from './client';
function object(value:unknown):Record<string,unknown>{if(value===null||typeof value!=='object'||Array.isArray(value))throw new ApiError(502,'INVALID_RESPONSE');return value as Record<string,unknown>;}
function cursor(value:unknown){const v=object(object(value).read_cursor);if(typeof v.last_read_sequence!=='string'||!/^(0|[1-9][0-9]{0,15})$/u.test(v.last_read_sequence)||!Number.isSafeInteger(Number(v.last_read_sequence))||typeof v.row_version!=='number'||!Number.isSafeInteger(v.row_version)||v.row_version<0)throw new ApiError(502,'INVALID_RESPONSE');return {last:Number(v.last_read_sequence),version:v.row_version};}
export function ConversationReadTimeline<T extends ConversationWorkspaceItem>({principal,id,items,renderItem,renderBeforeItem,itemClassName,sessionOf}:{principal:Principal;id:string;items:T[];sessionOf?:(item:T)=>string;renderItem?:(item:T)=>ReactNode;renderBeforeItem?:(item:T,index:number)=>ReactNode;itemClassName?:(item:T)=>string}){
  const root=useRef<HTMLOListElement|null>(null),client=useQueryClient(),signature=JSON.stringify(items.map(item=>[item.item_id,sessionOf?.(item)??id,item.sequence_no,item.text]));
  const uncertain=useRef(new Map<string,number>());
  useEffect(()=>{
    if(!principal.personal_read_enabled||!root.current)return;
    const elements=[...root.current.querySelectorAll<HTMLParagraphElement>('p[data-session-read-sequence]')].filter(node=>node.textContent?.trim());
    const readers=elements.map(node=>({node,read:foregroundTextReader(node),sequence:Number(node.dataset.sessionReadSequence),
      session:node.closest<HTMLElement>('[data-conversation-item]')?.dataset.readSession??id
    })).filter(value=>Number.isSafeInteger(value.sequence)&&value.sequence>0);
    const controller=new AbortController(),current=captureWorkbenchRead(controller.signal);let disposed=false;
    // Sequence numbers and uncertain cursor writes have meaning only in their own Session.
    const sessions=new Map<string,{busy:boolean;blocked:boolean;confirmed:number;observed:number}>();
    const advance=async(target:typeof readers[number])=>{
      const id=target.session,key=principal.principal_id+':'+id;
      const state=sessions.get(id)??{busy:false,blocked:false,confirmed:0,observed:0};
      if(state.blocked||target.sequence<=state.confirmed)return;
      if(state.busy){state.observed=Math.max(state.observed,target.sequence);return;}
      sessions.set(id,state);
      state.observed=target.sequence;
      state.busy=true;
      let writing:number|null=null;
      try{
        const fresh=await readWorkbench('/api/conversations/'+id,controller.signal,cursor);current();
        if(disposed||!workbenchTransportWritable()||!hasForegroundText(target.node))return;
        state.confirmed=Math.max(state.confirmed,fresh.last);
        const pending=uncertain.current.get(key);
        if(pending!==undefined){
          // An uncertain cursor write is confirmed by its own current facts.
          // Until that coordinate is confirmed, another observation is GET-only.
          if(fresh.last<pending)return;uncertain.current.delete(key);
        }
        if(target.sequence<=state.confirmed)return;
        const command={client_command_id:crypto.randomUUID(),expected_cursor_row_version:fresh.version,last_read_sequence:target.sequence};
        writing=target.sequence;
        const response=await fetch('/api/conversations/'+id+'/read-cursor',{method:'POST',signal:controller.signal,credentials:'same-origin',redirect:'error',cache:'no-store',headers:{accept:'application/json','content-type':'application/json','idempotency-key':command.client_command_id,...(principal.csrf_token?{'x-csrf-token':principal.csrf_token}:{})},body:JSON.stringify(command)});current();
        if([401,403,404].includes(response.status))await rejectAuthorization(response);if(!response.ok)throw new ApiError(response.status,'SESSION_READ_REJECTED');
        const result=object(await response.json());current();const ack=object(result.cursor);
        if(result.ok!==true||typeof ack.last_read_sequence!=='number'||!Number.isSafeInteger(ack.last_read_sequence)||ack.last_read_sequence<target.sequence)throw new ApiError(502,'INVALID_RESPONSE');
        uncertain.current.delete(key);state.confirmed=Math.max(state.confirmed,ack.last_read_sequence);void client.invalidateQueries({queryKey:['conversations',principal.principal_id]});void client.invalidateQueries({queryKey:['conversation-inbox',principal.principal_id]});
      }catch(error){
        if(disposed||controller.signal.aborted)return;
        if(error instanceof ApiError&&[401,403,404].includes(error.status)){if(error.status===401||error.status===403&&error.code==='WORKBENCH_CSRF_INVALID')await clearSessionAuthorization(client,principal.principal_id,error.status===401?401:403,'revoked');else await clearItemAuthorization(client,principal.principal_id,'conversation',id,error);}
        if(writing!==null&&!(error instanceof ApiError&&error.status<500))uncertain.current.set(key,writing);
        // A transient GET/ACK delivery fault may be checked on the next genuine
        // foreground observation; permission and other definite denials stop it.
        if(error instanceof ApiError&&error.status<500&&error.status!==409)state.blocked=true;
      }finally{
        state.busy=false;
        // The initial scroll or another message may have advanced the viewport
        // while this session was reading its cursor. Recheck actual visibility.
        if(!disposed&&!state.blocked&&state.observed>Math.max(target.sequence,state.confirmed))changed();
      }
    };
    const changed=()=>{
      if(disposed||!workbenchTransportWritable())return;
      const seen=new Map<string,typeof readers[number]>();
      for(const reader of readers)if(reader.sequence>(seen.get(reader.session)?.sequence??0)&&reader.read())seen.set(reader.session,reader);
      for(const reader of seen.values())void advance(reader);
    };
    const observer=new IntersectionObserver(changed,{threshold:[0,1]});for(const {node}of readers)observer.observe(node);
    const stopOverlays=observeForegroundOverlays(changed);
    const stopTransport=subscribeWorkbenchTransport(changed);
    document.addEventListener('visibilitychange',changed);window.addEventListener('focus',changed);window.addEventListener('scroll',changed,true);window.addEventListener('resize',changed);changed();
    return()=>{disposed=true;controller.abort();observer.disconnect();stopOverlays();stopTransport();document.removeEventListener('visibilitychange',changed);window.removeEventListener('focus',changed);window.removeEventListener('scroll',changed,true);window.removeEventListener('resize',changed);};
  },[client,principal.principal_id,principal.authorization_revision,principal.expires_epoch_ms,principal.csrf_token,principal.personal_read_enabled,id,signature]);
  return <Timeline><ol ref={root}>{items.map((item,index)=><Fragment key={item.item_id}>{renderBeforeItem?.(item,index)}<li className={itemClassName?.(item)} data-conversation-item={item.item_id} data-read-session={sessionOf?.(item)}>{renderItem?renderItem(item):<><header><strong>{item.visibility==='INTERNAL'?'内部协作':item.sender_kind==='USER'?'报修人':'工作人员'}</strong><time>{item.occurred_at}</time><span>{item.visibility==='INTERNAL'?'内部备注':'服务材料'}</span></header><MessageBubble side={item.sender_kind==='USER'?'incoming':'outgoing'} internal={item.visibility==='INTERNAL'}><p data-session-read-sequence={item.text?.trim()?item.sequence_no:undefined}>{item.text??'本条材料没有可展示的文本。'}</p></MessageBubble></>}</li></Fragment>)}</ol></Timeline>;
}
