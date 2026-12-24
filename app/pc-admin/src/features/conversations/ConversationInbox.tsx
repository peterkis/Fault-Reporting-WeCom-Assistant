import {BlockSkeleton} from '../../design/components/Skeleton/Skeleton';
import {ErrorState,StaleRetry} from '../../design/components/ErrorState/ErrorState';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {useDelayedLoading} from '../../design/hooks/useDelayedLoading';
import {DiagnosticCopy} from '../../app/DiagnosticCopy';
import {copiedReadDiagnostics} from '../../app/read-state-diagnostics';
import {ConversationRowsLoading} from './ConversationLoading';
import './conversations.css';
import {SegmentedControl} from '../../design/components/SegmentedControl/SegmentedControl';
import {Split} from '../../design/components/Split/Split';
import {AssociatedItem} from './ConversationAssociatedItem';
import {Avatar} from '../../design/components/Avatar/Avatar';
import {Tag} from '../../design/components/Tag/Tag';
import {StatusBadge} from '../../design/components/StatusBadge/StatusBadge';
import {DrawerMoreActions} from '../../design/components/Drawer/Drawer';
import {ConversationListItem} from '../../design/components/ConversationListItem/ConversationListItem';
import {MessageBubble} from '../../design/components/MessageBubble/MessageBubble';
import {TimelineEvent} from '../../design/components/Timeline/Timeline';
import {PageHeader} from '../../design/components/PageHeader/PageHeader';
import {Toolbar} from '../../design/components/Toolbar/Toolbar';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {Button as HButton} from '../../design/components/Button/Button';
import {Form as HForm,Header,ListBox} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {FilterChip} from '../../design/components/FilterChip/FilterChip';
import {SearchField} from '../../design/components/SearchField/SearchField';
import {EmptyState} from '../../design/components/EmptyState/EmptyState';
import {WorkbenchDisclosure} from "../../app/WorkbenchDisclosure";
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useNavigate,useParams,useSearchParams} from 'react-router';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {MessageSquare,ArrowLeft,Paperclip,LockKeyhole,CheckCheck,Clock,TriangleAlert,CircleHelp,Scissors} from 'lucide-react';
import {formatListTime,formatWaitingTime,observeVisibleMinute,shanghaiDays} from '../../design/format-time';
import {ApiError,errorMessage} from '../../api/client';
import type {Principal} from '../../api/client';
import {clearItemAuthorization,conversationAnchorOnly} from '../../app/authorization';
import {ConversationControl} from './ConversationControl';
import {ConversationComposer} from './ConversationComposer';
import {ConversationReadTimeline} from './ConversationReadTimeline';
import {conversationInbox,conversationSummaryQuery} from './inbox-client';
import {conversations,publicChannelLabel} from './client';
import type {ConversationChatEntry} from './inbox-client';
import type {ContactChatItem,ContactTopic} from '../../../../../contracts/workbench_conversation_inbox_contracts';
import type {ConversationWorkspaceDelivery,ConversationMessageResult} from '../../../../../contracts/workbench_conversation_workspace_contracts';

const states=[['open','进行中'],['unassigned','待接待'],['mine','我接待的'],['failed_delivery','投递异常'],['waiting_user','等待用户'],['waiting_human','请求人工'],['ended','历史主题']] as const;
const sourceNames={all:'全部来源',group:'企微群来源',direct:'医小修私聊'};
function messageChannel(source:string){
  if(['群内原始消息','群内规则回复'].includes(source))return '群内原始消息';
  if(['Bot 私聊','Bot 私聊回复','Bot 私聊规则回复'].includes(source))return '医小修私聊';
  return null;
}
export function deliveryLabel(d:ConversationWorkspaceDelivery){
  if(d.side_effect_state==='UNKNOWN'||['UNKNOWN','RECONCILIATION_REQUIRED'].includes(d.status))return '结果待核实';
  if(d.status==='SENT')return '渠道已确认发送';if(d.status==='CANCELLED')return '已取消';
  if(d.status==='DEAD_LETTER')return '发送失败';if(d.status==='SENDING')return '发送中';return '排队中';
}
function topicLabel(topic:ContactTopic){return [topic.preview?.trim()||'新主题',topic.occurred_at.slice(5)].join(' · ');}
interface TopicView {topics:ContactTopic[];topic:string|null;selectTopic:(value:string|null)=>void}
function TopicPicker({entry,principal,blocked,navigationTarget,topics,topic,selectTopic}:TopicView&{entry:ConversationChatEntry;principal:Principal;blocked:boolean;navigationTarget:HTMLElement|null}){
  const navigate=useNavigate(),[params]=useSearchParams(),[cursor,setCursor]=useState<string|null>(null);
  const related=useQuery({queryKey:['conversation-related',principal.principal_id,entry.session.session_id,cursor],queryFn:({signal})=>conversationInbox.related(entry.session.session_id,cursor,signal),gcTime:0});
  const client=useQueryClient();
  const invalidCursor=cursor!==null&&related.error instanceof ApiError&&related.error.code==='WORKBENCH_CURSOR_INVALID';
  const effectiveCursor=invalidCursor?null:cursor;
  const page=invalidCursor?undefined:related.data;
  const showError=related.isError&&!invalidCursor;
  useEffect(()=>{
    if(invalidCursor)setCursor(null);
    if(related.error instanceof ApiError&&[403,404].includes(related.error.status))void clearItemAuthorization(client,principal.principal_id,'conversation',entry.session.session_id,related.error);
  },[client,invalidCursor,entry.session.session_id,principal.principal_id,related.error]);
  const windows=page?.items??[];
  const selected=entry.session.session_id;
  const options=windows.some(row=>row.session.session_id===selected)?windows:[entry,...windows];
  const direct=(page?.items??[]).find(row=>row.topic_ref===entry.topic_ref&&row.session.session_id!==entry.session.session_id&&row.current_contact_channel==='direct'&&row.session.status!=='ENDED');
  const change=(id:string)=>{if(!blocked)navigate('/conversations/'+id+'?'+params.toString());};
  return <div className="inbox-topic-picker"><MessageSquare className="inbox-topic-icon" aria-hidden="true"/>
    <WorkbenchSelect label={<>查看消息</>} aria-label="查看消息" value={topic??selected} onChange={value=>selectTopic(value===selected?null:value)}>
      <ListBox.Section id="contact"><Header>会话记录</Header>
        <ListBox.Item id={selected} textValue="全部消息">全部消息<ListBox.ItemIndicator/></ListBox.Item>
        {topics.length?<ListBox.Item id="first" textValue="最初的主题">最初的主题<ListBox.ItemIndicator/></ListBox.Item>:null}
        {topics.map(mark=><ListBox.Item key={mark.item_id} id={mark.item_id} textValue={topicLabel(mark)}>{topicLabel(mark)}<ListBox.ItemIndicator/></ListBox.Item>)}
      </ListBox.Section>
    </WorkbenchSelect>
    {navigationTarget?createPortal(<div className="inbox-topic-navigation">
      <WorkbenchSelect label={<>接待与回复窗口</>} aria-label="服务主题与沟通窗口" value={selected} isDisabled={blocked||related.isPending} onChange={change}>
        {options.map(row=>{
          const label=[row.current_contact_channel==='group'?'群来源':'医小修私聊',row.canonical_item?.number,row.topic,row.session.status==='ENDED'?'历史':null].filter(Boolean).join(' · ');
          return <ListBox.Item key={row.session.session_id} id={row.session.session_id} textValue={label}>{label}<ListBox.ItemIndicator/></ListBox.Item>;
        })}
      </WorkbenchSelect>
      <div className="inbox-topic-pages">{effectiveCursor?<HButton isDisabled={blocked} onClick={()=>setCursor(null)} tone="secondary">返回最新主题</HButton>:null}{page?.next_cursor?<HButton isDisabled={blocked||related.isFetching} onClick={()=>setCursor(page?.next_cursor??null)} tone="secondary">更多主题与窗口</HButton>:null}</div>
    {direct?<HButton className="inbox-new-direct" isDisabled={blocked} onClick={()=>change(direct.session.session_id)} tone="secondary">本主题有私聊补充，查看并继续接待</HButton>:null}
    {showError?<p role="alert">{errorMessage(related.error)}</p>:null}</div>,navigationTarget):null}
  </div>;
}
function ChatConversation({principal,id,now,onBlockedChange,onContactChange}:{principal:Principal;id:string;now:number;onBlockedChange:(value:boolean)=>void;onContactChange:(value:string|null)=>void}){
  const client=useQueryClient(),[pages,setPages]=useState(1),[tab,setTab]=useState<'messages'|'internal-notes'>('messages'),[receptionTarget,setReceptionTarget]=useState<HTMLDivElement|null>(null),[navigationTarget,setNavigationTarget]=useState<HTMLDivElement|null>(null);
  const [replyBlocked,setReplyBlocked]=useState(false),[noteBlocked,setNoteBlocked]=useState(false),[controlBlocked,setControlBlocked]=useState(false),[receipts,setReceipts]=useState<ConversationMessageResult[]>([]),[newMessages,setNewMessages]=useState(false);
  const scroller=useRef<HTMLDivElement|null>(null),atBottom=useRef(true),anchor=useRef<{id:string;offset:number}|null>(null),initial=useRef(true);
  const latestItem=useRef<string|null>(null);
  const [topic,setTopic]=useState<string|null>(null);
  const [split,setSplit]=useState<{item:ContactChatItem;nonce:string}|null>(null);
  const [splitting,setSplitting]=useState(false),[splitError,setSplitError]=useState('');
  const splitRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>splitRequest.current?.abort(),[]);
  const selectTopic=(value:string|null)=>{
    if(splitRequest.current)return;
    setSplit(null);setSplitError('');setPages(1);setTopic(value);setNewMessages(false);
    initial.current=true;anchor.current=null;latestItem.current=null;
  };
  const blocked=replyBlocked||noteBlocked||controlBlocked||splitting;
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  const recheckingSession=useRef<string|null>(null);
  const result=useQuery({queryKey:['conversation-chat',principal.principal_id,id,pages,topic],queryFn:async({signal})=>{
    const [entry,first]=await Promise.all([conversationInbox.detail(id,signal),conversationInbox.contactItems(id,topic,null,signal)]);
    const all=[...first.items];let cursor=first.next_cursor;
    for(let page=1;page<pages&&cursor;page++){
      const older=await conversationInbox.contactItems(id,topic,cursor,signal);
      all.unshift(...older.items);cursor=older.next_cursor;
    }
    const items=[...new Map(all.map(item=>[item.item_id,item])).values()];
    const bySession=new Map<string,string[]>();
    for(const item of items){
      if(!item.communication_message_id||!['HUMAN','AUTOMATED_RULE'].includes(item.sender_category))continue;
      const ids=bySession.get(item.session_id)??[];
      ids.push(item.communication_message_id);bySession.set(item.session_id,ids);
    }
    const deliveries:ConversationWorkspaceDelivery[]=[];let deliveryLimited=false;
    for(const [session,ids] of bySession)for(let offset=0;offset<ids.length;offset+=50){
      let token:string|null=null;
      for(let page=0;page<4;page++){
        let delivery;
        try{
          delivery=await conversationInbox.deliveries(session,ids.slice(offset,offset+50),token,signal);
        }catch(error){
          if(session===id||!(error instanceof ApiError)||![403,404].includes(error.status))throw error;
          // The contact snapshot predates the denial. Keep only the authorized anchor
          // so its editors stay mounted while we obtain a new contact scope.
          return {...conversationAnchorOnly(entry,topic),deniedSession:session,denial:error};
        }
        deliveries.push(...delivery.items);token=delivery.next_cursor;
        if(!token)break;if(page===3)deliveryLimited=true;
      }
    }
    return {entry,items,hasMore:Boolean(cursor),deliveries,deliveryLimited,topics:first.topics,topicsEnabled:first.topics_enabled,topic,
      deniedSession:null,denial:null};
  },gcTime:0,refetchInterval:query=>query.state.data?.topicsEnabled?30000:false,
    placeholderData:previous=>previous?.entry.session.session_id===id?previous:undefined});
  useEffect(()=>{
    if(!result.data||result.isPlaceholderData)return;
    const {deniedSession,denial}=result.data;
    if(!deniedSession){recheckingSession.current=null;return;}
    // Clearing B also invalidates active contact queries, including A. Bound that
    // automatic reread if the server keeps denying the same delivery window.
    if(recheckingSession.current===deniedSession)return;
    recheckingSession.current=deniedSession;
    setSplit(null);
    void clearItemAuthorization(client,principal.principal_id,'conversation',deniedSession,denial);
  },[client,principal.principal_id,result.data,result.isPlaceholderData]);
  useEffect(()=>{
    if(result.error instanceof ApiError&&result.error.code==='WORKBENCH_CURSOR_INVALID'&&(pages>1||topic))selectTopic(null);
  },[result.error,pages,topic]);
  async function confirmSplit(){
    if(!split||splitRequest.current)return;
    const {item,nonce}=split,controller=new AbortController();
    splitRequest.current=controller;setSplitting(true);setSplitError('');
    try{
      await conversations.splitTopic(item.session_id,{item_id:item.item_id,expected_row_version:item.session_version,client_command_id:nonce},principal.csrf_token,controller.signal);
      if(controller.signal.aborted)return;
      setSplit(null);
      await client.invalidateQueries({queryKey:['conversation-chat',principal.principal_id,id]});
    }catch(error){
      if(controller.signal.aborted)return;
      if(error instanceof ApiError&&[401,403,404,409].includes(error.status)){
        setSplit(null);setSplitError('消息或接待权限已变化，请刷新后重新选择。');
        // Split permission and message retention are narrower than session READ.
        // The normal refresh checks the anchor. A related window needs its own GET.
        if(item.session_id!==id&&(error.status===403||error.status===404)){
          try{await conversationInbox.detail(item.session_id,controller.signal);}
          catch(readError){
            if(controller.signal.aborted)return;
            if(readError instanceof ApiError&&[403,404].includes(readError.status)){
              await clearItemAuthorization(client,principal.principal_id,'conversation',item.session_id,readError);
              return; // This also invalidates the active contact timeline.
            }
          }
          if(controller.signal.aborted)return;
        }
        await result.refetch();
      }else setSplitError('拆分结果尚未确认，请核对分隔线或使用原操作重试。');
    }finally{splitRequest.current=null;if(!controller.signal.aborted)setSplitting(false);}
  }
  useEffect(()=>{onContactChange(result.data?.entry.contact_ref??null);return()=>onContactChange(null);},[onContactChange,result.data?.entry.contact_ref]);
  useEffect(()=>{if(result.error instanceof ApiError&&[403,404].includes(result.error.status))void clearItemAuthorization(client,principal.principal_id,'conversation',id,result.error);},[client,id,principal.principal_id,result.error]);
  const signature=result.data?.items.map(item=>item.item_id+':'+item.starts_topic+':'+item.text).join('|')??'';
  const deliverySignature=result.data?.deliveries.map(item=>[item.delivery_id,item.status,item.side_effect_state,item.last_error_code].join(':')).join('|')??'';
  const loading=useDelayedLoading(result.isPending&&!result.data);
  useLayoutEffect(()=>{
    const node=scroller.current;if(!node||!signature||result.isPlaceholderData)return;
    if(initial.current||atBottom.current){node.scrollTop=node.scrollHeight;initial.current=false;setNewMessages(false);}
    else if(anchor.current){const saved=anchor.current,item=node.querySelector<HTMLElement>('[data-conversation-item="'+saved.id+'"]');if(item)node.scrollTop+=item.getBoundingClientRect().top-node.getBoundingClientRect().top-saved.offset;
      const next=result.data?.items.at(-1)?.item_id;if(next&&latestItem.current&&next!==latestItem.current)setNewMessages(true);}
    latestItem.current=result.data?.items.at(-1)?.item_id??null;
  },[signature,deliverySignature,loading.visible,result.isPlaceholderData,topic]);
  function rememberScroll(){const node=scroller.current;if(!node)return;atBottom.current=node.scrollHeight-node.scrollTop-node.clientHeight<48;if(atBottom.current){anchor.current=null;setNewMessages(false);return;}const top=node.getBoundingClientRect().top,first=[...node.querySelectorAll<HTMLElement>('[data-conversation-item]')].find(item=>item.getBoundingClientRect().bottom>top);if(first)anchor.current={id:first.dataset.conversationItem??'',offset:first.getBoundingClientRect().top-top};}
  if(loading.visible||!result.data||result.error instanceof ApiError&&[403,404].includes(result.error.status))return <section className="inbox-empty">{loading.visible?<BlockSkeleton label="正在加载会话…" slow={loading.slow} onRetry={()=>{void result.refetch();}}/>:result.isError?result.error instanceof ApiError&&[401,403,404].includes(result.error.status)?<EmptyState size="page" title="无法查看这段会话" description="选择其他会话继续处理。"/>:<ErrorState title="会话没有打开" onRetry={()=>{void result.refetch();}}/>:null}</section>;
  const {entry,items,deliveries,hasMore}=result.data;
  const topics=[...result.data.topics];
  if(topic&&topic!=='first'&&!topics.some(mark=>mark.item_id===topic)){
    const start=items.find(item=>item.item_id===topic);
    if(start)topics.push({item_id:topic,occurred_at:start.occurred_at,preview:null});
  }
  const selectedSplit=split&&items.find(row=>row.item_id===split.item.item_id&&row.can_split&&!row.starts_topic);
  const messageContext=(item:ContactChatItem)=>[item.source_label==='群内原始消息'&&item.group_label?item.group_label:messageChannel(item.source_label),item.ticket_number].filter(Boolean).join(' · ');
  const beforeItem=(item:ContactChatItem,index:number)=>{
    const day=item.occurred_at.slice(0,10),newDay=firstDayIndex.get(day)===index,channel=channelChanges.get(index);
    return <>
      {newDay||channel?<li className={'inbox-message-divider'+(newDay?' inbox-date-divider':'')+(channel?' inbox-channel-divider':'')}>
        {newDay?<time dateTime={day}>{day===today?'今天':day===yesterday?'昨天':day.slice(5)}</time>:null}
        {newDay&&channel?<span aria-hidden="true"> · </span>:null}{channel?<span>切换到 {channel}</span>:null}
      </li>:null}
      {item.starts_topic?<li className="inbox-message-divider inbox-topic-start" data-topic-start={item.item_id}>
        <HButton tone="ghost" onClick={()=>selectTopic(topic?null:item.item_id)}>{topic?'查看全部消息':'新主题 · 单独查看'}</HButton>
      </li>:null}
    </>;
  };
  const firstDayIndex=new Map<string,number>(),channelChanges=new Map<number,string>();let previousChannel:string|null=null;
  items.forEach((item,index)=>{const day=item.occurred_at.slice(0,10);if(!firstDayIndex.has(day))firstDayIndex.set(day,index);const channel=messageChannel(item.source_label);if(channel){if(previousChannel&&channel!==previousChannel)channelChanges.set(index,channel);previousChannel=channel;}});
  const {today,yesterday}=shanghaiDays(now),waitTime=formatWaitingTime(entry.waiting_since,now);
  const waiting=entry.assignment.status!=='ASSIGNED'&&entry.session.status!=='ENDED';
  const committed=(r:ConversationMessageResult)=>{setReceipts(rows=>[r,...rows.filter(row=>row.message_id!==r.message_id)].slice(0,100));void result.refetch();void client.invalidateQueries({queryKey:['conversation-inbox',principal.principal_id]});};
  const visibleIds=new Set(items.map(item=>item.communication_message_id));
  const mergedWithPrevious=(item:ContactChatItem)=>{
    const index=items.indexOf(item),previous=items[index-1];
    // USER is the one Session participant. Staff display names do not prove author identity.
    if(!previous||item.starts_topic||previous.session_id!==item.session_id||item.sender_category!=='USER'||previous.sender_category!==item.sender_category||previous.visibility!==item.visibility||previous.source_label!==item.source_label||previous.occurred_at.slice(0,10)!==item.occurred_at.slice(0,10))return false;
    const gap=Date.parse(item.occurred_at.replace(' ','T')+'+08:00')-Date.parse(previous.occurred_at.replace(' ','T')+'+08:00');
    return gap>=0&&gap<=300_000;
  };
  const renderItem=(item:ContactChatItem)=>{
    const values=item.communication_message_id?deliveries.filter(delivery=>delivery.message_id===item.communication_message_id):[];
    const priority=(d:ConversationWorkspaceDelivery)=>{const label=deliveryLabel(d);return label==='发送失败'?4:label==='结果待核实'?3:['排队中','发送中'].includes(label)?2:label==='已取消'?1:0;};
    const primary=values.reduce<ConversationWorkspaceDelivery|undefined>((best,d)=>!best||priority(d)>priority(best)?d:best,undefined);
    const label=primary?deliveryLabel(primary):'正在确认发送状态',below=label==='发送失败'||label==='结果待核实';
    const outgoing=['HUMAN','AUTOMATED_RULE','INTERNAL_NOTE'].includes(item.sender_category),system=item.sender_category==='SYSTEM',merged=mergedWithPrevious(item);
    const internal=!system&&item.visibility!=='EXTERNAL',time=<time dateTime={item.occurred_at.replace(' ','T')+'+08:00'}>{item.occurred_at.slice(11,16)}</time>;
    const delivery=['HUMAN','AUTOMATED_RULE'].includes(item.sender_category)?<span className="inbox-delivery" data-message-delivery={item.communication_message_id??undefined} data-delivery-label={label} data-tip={values.map(d=>deliveryLabel(d)).join('；')||label}>
      <span data-delivery-id={primary?.delivery_id}>{label==='渠道已确认发送'?<CheckCheck aria-label="渠道已确认发送"/>:<>{label==='发送失败'?<TriangleAlert aria-hidden="true"/>:label==='结果待核实'?<CircleHelp aria-hidden="true"/>:label==='已取消'?null:<Clock aria-hidden="true"/>}<span>{label}{below&&primary?.last_error_code?<> · 前往通知异常核对结果。</>:null}</span></>}</span>
      {values.filter(d=>d!==primary).map(d=><span key={d.delivery_id} data-delivery-id={d.delivery_id} className="sr-only" aria-hidden="true">{deliveryLabel(d)}</span>)}
      {values.some(d=>d.last_error_code)?<DiagnosticCopy data={{...copiedReadDiagnostics(null),deliveries:values.filter(d=>d.last_error_code).map(d=>({delivery_id:d.delivery_id,error_code:d.last_error_code}))}}/>:null}
    </span>:null;
    const source=merged?null:messageContext(item);
    const meta=!system&&(!merged||delivery&&!below)?<header data-message-meta>
      {!merged?<><strong>{item.sender_label}</strong><span aria-hidden="true">·</span>{time}</>:null}
      {delivery&&!below?<>{!merged&&label!=='渠道已确认发送'?<span aria-hidden="true">·</span>:null}{delivery}</>:null}
      {source?<span className="inbox-item-source" data-tip={source}>{source}</span>:null}
    </header>:null;
    const content=<MessageBubble side={system?'system':outgoing?'outgoing':'incoming'} groupPosition={merged?'rest':'first'} internal={internal} {...(!system?{avatar:merged?null:<Avatar name={item.sender_label} size={28}/>,meta,footer:below?<footer>{delivery}</footer>:null}:{})}>
      {internal?<LockKeyhole className="inbox-internal-lock inbox-internal-label" aria-hidden="true"/>:null}<p data-session-read-sequence={item.text?.trim()?item.sequence_no:undefined}>{system?(item.text??'本条消息暂无可展示的文本。').replace(/[。.\s]+$/u,''):item.text??'本条消息暂无可展示的文本。'}{system?<> · {time}</>:null}</p>{item.media_availability!=='NOT_MEDIA'?<p className="inbox-media"><Paperclip size={14}/> 媒体暂不可用；已保存附件请从关联事项受控下载。</p>:null}
    </MessageBubble>;
    return <>
      {system?<TimelineEvent>{content}</TimelineEvent>:content}
      {item.can_split&&!item.starts_topic?<HButton className="inbox-split-action" tone="ghost" isIconOnly
        aria-label="从这条消息拆分主题" title="从这条消息拆分主题" isDisabled={splitting||result.isPlaceholderData}
        onClick={()=>{setSplitError('');setSplit({item,nonce:crypto.randomUUID()});}}><Scissors aria-hidden="true" size={14}/></HButton>:null}
      {selectedSplit?.item_id===item.item_id?<div className="inbox-split-confirm" role="group" aria-label="确认拆分主题">
        <span>从这条消息起划为新主题，直到下一条分隔线。团队可见，工单和接待人不变。</span>
        <HButton tone="ghost" isDisabled={splitting} onClick={()=>{setSplit(null);setSplitError('');}}>取消</HButton>
        <HButton tone="primary" isDisabled={splitting} onClick={()=>void confirmSplit()}>{splitting?'正在拆分…':'确认拆分'}</HButton>
      </div>:null}
    </>;
  };
  return <><article className="inbox-chat ds-state-region" data-toast-host data-refreshing={result.isFetching?'true':undefined} data-stale={result.isError?'true':undefined} data-conversation-ready><header className="inbox-chat-header" data-toast-avoid="top"><div className="inbox-chat-person"><Avatar name={entry.participant_label} personId={entry.contact_ref} size={32}/><div className="inbox-chat-identity"><div className="inbox-chat-name"><h2>{entry.participant_label.replace(/（资料未提供）$/u,'')||'报修人'}</h2><Tag data-chat-assignment tone={entry.session.status==='ENDED'?'neutral':waiting?'warning':'brand'}>{entry.session.status==='ENDED'?'已结束':waiting?'待接待':entry.assignment.assigned_to_me?'接待中 · 我':'接待中 · '+(entry.assignment.assigned_display_name?.replace(/\s*[（(][^（）()]*[）)]\s*$/u,'').trim()||'工作人员')}</Tag></div><p data-tip={[entry.department_label,publicChannelLabel(entry.channel_label)].filter(Boolean).join(' · ')}>{entry.department_label?<><span className="inbox-chat-department">{entry.department_label}</span>{entry.channel_label?<span className="ds-conversation-separator" aria-hidden="true"> · </span>:null}</>:null}<span className="inbox-chat-channel">{publicChannelLabel(entry.channel_label)}</span></p></div></div>
      <div className="inbox-chat-tools"><TopicPicker topics={topics} topic={topic} selectTopic={selectTopic} entry={entry} principal={principal} blocked={blocked} navigationTarget={navigationTarget}/><div className="inbox-more-actions"><DrawerMoreActions label="更多会话操作"><div className="inbox-topic-navigation-host" ref={setNavigationTarget}/><WorkbenchDisclosure title={<>查看关联事项与来源</>} className="inbox-business-compact"><AssociatedItem entry={entry} principal={principal} blocked={blocked}/></WorkbenchDisclosure><div className="inbox-control-panel"><ConversationControl entry={entry} principal={principal} onBlockedChange={setControlBlocked} chat receptionTarget={waiting?receptionTarget:null}/></div></DrawerMoreActions></div></div>
    </header>{result.isError||result.data.deniedSession?<StaleRetry onRetry={()=>result.refetch()}/>:null}
    {splitError?<InlineAlert tone="warning" role="alert" className="inbox-split-alert">{splitError}</InlineAlert>:null}
    <div className="inbox-timeline ds-state-content" ref={scroller} onScroll={rememberScroll} data-conversation-timeline aria-label={topic?"当前主题消息":"联系人全部消息"}>
      {hasMore?<HButton className="inbox-history" isDisabled={result.isFetching} onClick={()=>{rememberScroll();setPages(value=>value+1);}} tone="secondary">加载更早消息</HButton>:null}
      <ConversationReadTimeline principal={principal} id={id} sessionOf={item=>item.session_id} items={items} renderItem={renderItem} renderBeforeItem={beforeItem} itemClassName={item=>'inbox-message inbox-message-'+item.sender_category.toLowerCase()+(mergedWithPrevious(item)?' inbox-message-merged':'')}/>
      {!items.length?<p className="inbox-empty-copy">当前主题暂无可展示消息。可以先核对来源与接待责任。</p>:null}
      {!topic&&receipts.filter(r=>!visibleIds.has(r.message_id)).map(r=><p className="inbox-committed" key={r.message_id} data-pending-message={r.message_id}>已提交，正在确认发送状态</p>)}
    </div>
    {newMessages?<HButton className="inbox-new-messages" onClick={()=>{if(scroller.current)scroller.current.scrollTop=scroller.current.scrollHeight;atBottom.current=true;setNewMessages(false);}} tone="secondary">查看最新消息</HButton>:null}
    <div className="inbox-reception" hidden={!waiting}><p><Clock aria-hidden="true"/><span className="inbox-reception-copy"><strong className="inbox-reception-main"><span className="inbox-reception-name" data-tip={entry.participant_label.replace(/（资料未提供）$/u,'').trim()||'报修人'}>{entry.participant_label.replace(/（资料未提供）$/u,'').trim()||'报修人'}</span><span className="inbox-reception-status">{waitTime?<>已等待 <span className="inbox-wait-duration" data-wait-tone={waitTime.tone}>{waitTime.label}</span>，尚无人接待</>:<>尚无人接待</>}</span></strong><span className="inbox-reception-hint"> · 接待后即可回复</span></span></p><div className="inbox-reception-actions" ref={setReceptionTarget}/></div>
    <div className="inbox-composer" data-toast-avoid="bottom" data-purpose={tab}>{/* Keep selected state on the native root: the shared Button filters aria-selected. */}<SegmentedControl role="tablist" aria-label="消息用途"><HButton role="tab" ref={element=>{element?.setAttribute('aria-selected',String(tab==='messages'));}} id="conversation-reply-tab" aria-controls="conversation-reply-panel" aria-selected={tab==='messages'} onClick={()=>setTab('messages')} tone="secondary">回复报修人</HButton><HButton role="tab" ref={element=>{element?.setAttribute('aria-selected',String(tab==='internal-notes'));}} id="conversation-note-tab" aria-controls="conversation-note-panel" aria-selected={tab==='internal-notes'} onClick={()=>setTab('internal-notes')} tone="secondary"><LockKeyhole className="inbox-composer-lock" aria-hidden="true"/>内部备注</HButton></SegmentedControl>
      {entry.session.status==='ENDED'?<p className="inbox-ended">历史主题只读；新沟通请明确续接后继续接待。</p>:null}
      <div role="tabpanel" id="conversation-reply-panel" aria-labelledby="conversation-reply-tab" hidden={tab!=='messages'}><ConversationComposer compact receptionVisible={waiting} entry={entry} principal={principal} purpose="messages" onBlockedChange={setReplyBlocked} onCommitted={committed}/></div>
      <div role="tabpanel" id="conversation-note-panel" aria-labelledby="conversation-note-tab" hidden={tab!=='internal-notes'}><ConversationComposer compact receptionVisible={waiting} entry={entry} principal={principal} purpose="internal-notes" onBlockedChange={setNoteBlocked} onCommitted={()=>void result.refetch()}/></div>
      {result.data.deliveryLimited?<p>部分历史消息的发送状态暂未显示，请前往通知异常核对。</p>:null}
    </div></article><aside className="inbox-business"><AssociatedItem entry={entry} principal={principal} blocked={blocked}/></aside></>;
}
export function ConversationInbox({principal,onBlockedChange}:{principal:Principal;onBlockedChange:(blocked:boolean)=>void}){
  const [now,setNow]=useState(Date.now);useEffect(()=>observeVisibleMinute(setNow),[]);
  const summaryOptions=conversationSummaryQuery(principal),summary=useQuery(summaryOptions),waitingCount=summaryOptions.enabled&&summary.isSuccess?summary.data?.unassigned_contact_count??0:0;
  const {sessionId}=useParams(),[params,setParams]=useSearchParams(),[blocked,setBlocked]=useState(false),[search,setSearch]=useState(params.get('q')??'');
  const [selectedContact,setSelectedContact]=useState<string|null>(null);
  const state=states.some(([key])=>key===params.get('state'))?params.get('state')??'open':'open',source=(params.get('source')??'all')in sourceNames?params.get('source')??'all':'all',q=params.get('q')??'',group=params.get('source_group_ref')??undefined;
  const scope=JSON.stringify([state,source,q,group]),[page,setPage]=useState<{scope:string;cursor:string|null}>({scope,cursor:null}),cursor=page.scope===scope?page.cursor:null;
  const list=useQuery({queryKey:['conversation-inbox',principal.principal_id,state,source,q,group??null,cursor],queryFn:({signal})=>conversationInbox.list({state,source,q,...(group?{source_group_ref:group}:{})},cursor,signal),gcTime:0});
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  useEffect(()=>{if(cursor&&list.error instanceof ApiError&&list.error.code==='WORKBENCH_CURSOR_INVALID')setPage({scope,cursor:null});},[cursor,list.error,scope]);
  const loading=useDelayedLoading(list.isPending&&!list.data);
  const change=(name:string,value:string)=>{const next=new URLSearchParams(params);if(value)next.set(name,value);else next.delete(name);if(name==='source')next.delete('source_group_ref');setParams(next);};
  const clearSource=()=>{const next=new URLSearchParams(params);next.delete('source');setParams(next);};
  return <section className="workspace ds-page conversation-inbox-workspace" aria-label="会话"><PageHeader title={<>会话{waitingCount>0?<span className="inbox-waiting-count" data-unassigned-contact-count={waitingCount}>{waitingCount} 位报修人等待回复</span>:null}</>} icon={<MessageSquare/>}/><Toolbar><HForm className="inbox-search" onSubmit={e=>{e.preventDefault();change('q',search.trim());}}><SearchField id="conversation-inbox-search" aria-label="搜索联系人、主题或工单号" placeholder="搜索联系人、主题或工单号" value={search} maxLength={128} disabled={blocked} onChange={e=>setSearch(e.target.value)} onClear={()=>setSearch('')}/></HForm>
      <div className="inbox-filters"><FilterChip label="队列" aria-label="收件箱队列" active={state!=='open'} title={state==='open'?'当前：进行中':undefined} onClear={()=>change('state','open')} value={state} isDisabled={blocked} onChange={e=>change('state',e)}>{states.map(([key,label])=><ListBox.Item key={key} id={key} textValue={String(label)}>{label}<ListBox.ItemIndicator/></ListBox.Item>)}</FilterChip><FilterChip label="来源" aria-label="收件箱来源" active={source!=='all'} onClear={clearSource} value={source} isDisabled={blocked} onChange={e=>change('source',e)}>{Object.entries(sourceNames).map(([key,label])=><ListBox.Item key={key} id={key} textValue={String(label)}>{label}<ListBox.ItemIndicator/></ListBox.Item>)}</FilterChip></div>
      {group||list.data?.items.some(contact=>contact.source_badges.some(badge=>badge.kind==='group'&&badge.ref))?<FilterChip className="inbox-source-filter" label="来源群" aria-label="具体来源群" active={Boolean(group)} onClear={()=>change('source_group_ref','')} value={group??'all'} isDisabled={blocked} onChange={value=>change('source_group_ref',value==='all'?'':value)}><ListBox.Item id="all" textValue="全部来源群">全部来源群<ListBox.ItemIndicator/></ListBox.Item>{[...new Map((list.data?.items??[]).flatMap(contact=>contact.source_badges.filter(badge=>badge.kind==='group'&&badge.ref)).map(badge=>[badge.ref,badge])).values()].map(badge=><ListBox.Item key={badge.ref} id={badge.ref??''} textValue={badge.label}>{badge.label}<ListBox.ItemIndicator/></ListBox.Item>)}</FilterChip>:null}
      {group?<HButton isDisabled={blocked} className="inbox-filter-clear sr-only" onClick={()=>change('source_group_ref','')} tone="ghost">清除具体来源群筛选</HButton>:null}
      </Toolbar><Split className={'inbox-layout'+(sessionId?' inbox-has-selection':'')}><aside className="inbox-contacts ds-state-region" data-refreshing={list.data&&list.isFetching?'true':undefined} data-stale={list.data&&list.isError?'true':undefined} aria-label="联系人收件箱">
      {loading.visible?<ConversationRowsLoading label="正在加载联系人…" slow={loading.slow} onRetry={()=>{void list.refetch();}}/>:null}{list.isError?<div className="inbox-list-state">{list.data?<StaleRetry onRetry={()=>{setPage({scope,cursor:null});return list.refetch();}}/>:<ErrorState title="联系人没有读出来" onRetry={()=>{setPage({scope,cursor:null});void list.refetch();}}/>}</div>:null}
      <div className="inbox-contact-rows ds-state-content">{!loading.visible&&list.data?.items.map(contact=>{const waitTime=formatWaitingTime(contact.waiting_since,now),groupCount=contact.source_badges.filter(badge=>badge.kind==='group').length,counts=[contact.source_badges.some(badge=>badge.kind==='direct')?'医小修私聊':null,groupCount>0?(contact.additional_source_count?'至少 ':'')+groupCount+' 个群':null].filter(Boolean).join(' · ');return <ConversationListItem name={contact.participant_label} personId={contact.contact_ref} key={contact.contact_ref} data-contact-ref={contact.contact_ref} className={contact.contact_ref===selectedContact?'is-selected':''}>
        <Link to={'/conversations/'+(selectedContact===contact.contact_ref&&sessionId?sessionId:contact.anchor_session_id)+'?'+params.toString()} onClick={e=>{if(blocked)e.preventDefault();}} aria-current={contact.contact_ref===selectedContact?'page':undefined}><div className="inbox-contact-title"><span className="inbox-contact-identity"><strong>{contact.participant_label.replace(/（资料未提供）$/u,'')}</strong>{contact.department_label?<span className="inbox-contact-department" data-tip={contact.department_label}>{contact.department_label}</span>:null}</span><time className={waitTime?'inbox-wait-time':undefined} data-wait-tone={waitTime?.tone} dateTime={(waitTime&&contact.waiting_since?contact.waiting_since:contact.latest_activity_at).replace(' ','T')+'+08:00'} data-tip={waitTime?'已等待 '+waitTime.label+' · 最近活动 '+contact.latest_activity_at.slice(0,16)+'（北京时间）':contact.latest_activity_at.slice(0,16)+'（北京时间）'}>{waitTime?.label??formatListTime(contact.latest_activity_at,now)}</time></div>
          <p className="inbox-contact-preview">{contact.last_item_preview?.visibility!=='EXTERNAL'&&contact.last_item_preview?'[内部] ':''}{contact.last_item_preview?.text??'暂无可展示的文字消息'}</p>
          <div className="inbox-contact-bottom"><StatusBadge tone={state==='ended'?'neutral':contact.assignment_summary.kind==='UNASSIGNED'?'warning':'brand'} data-tip={contact.assignment_summary.label}>{state==='ended'?contact.assignment_summary.label:contact.assignment_summary.kind==='UNASSIGNED'?'待接待':contact.assignment_summary.kind==='MINE'?'接待中 · 我':'接待中'}</StatusBadge><span className="inbox-status-separator" aria-hidden="true" hidden={!counts}>·</span><span className="inbox-source-badges" data-tip="群数来自本次可见来源；截断时显示下界">{counts}</span>{contact.has_delivery_exception?<span className="inbox-delivery-exception" data-tip="有投递待处理" aria-label="有投递待处理"><TriangleAlert aria-hidden="true"/></span>:null}{contact.unread_count?<span className="inbox-unread" aria-label={contact.unread_count+'条本人未读'}>{contact.unread_count>99?'99+':contact.unread_count}</span>:null}</div></Link>
        </ConversationListItem>;})}</div>
      {list.data&&!list.data.items.length?<EmptyState className="inbox-list-state" title="当前筛选没有可见的联系人" description="可调整队列或搜索条件。" icon={<MessageSquare/>}/>:null}
      {list.data?.items.length&&(cursor||list.data.next_cursor)?<div className="inbox-pagination">{cursor?<HButton isDisabled={blocked} onClick={()=>setPage({scope,cursor:null})} tone="ghost">返回最新</HButton>:null}{list.data.next_cursor?<HButton isDisabled={list.isFetching||blocked} onClick={()=>setPage({scope,cursor:list.data?.next_cursor??null})} tone="ghost">下一页</HButton>:null}</div>:null}
    </aside>
    {sessionId?<><Link className="inbox-back" to={'/conversations?'+params.toString()} onClick={e=>{if(blocked)e.preventDefault();}}><ArrowLeft size={15}/>联系人</Link><ChatConversation key={principal.principal_id+':'+sessionId} principal={principal} id={sessionId} now={now} onBlockedChange={setBlocked} onContactChange={setSelectedContact}/></>:list.data?.items.length?<EmptyState className="inbox-empty" icon={<MessageSquare/>} title="选择一位报修人" description={state==='ended'?'查看已结束的服务主题和历史沟通记录。':'查看具体问题和沟通窗口，领取后可回复。'}/>:null}
  </Split></section>;
}
