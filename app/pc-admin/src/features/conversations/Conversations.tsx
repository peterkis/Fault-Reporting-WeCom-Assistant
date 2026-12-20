import {BlockSkeleton} from '../../design/components/Skeleton/Skeleton';
import {ErrorState,StaleRetry} from '../../design/components/ErrorState/ErrorState';
import {useDelayedLoading} from '../../design/hooks/useDelayedLoading';
import {DiagnosticCopy} from '../../app/DiagnosticCopy';
import {copiedReadDiagnostics} from '../../app/read-state-diagnostics';
import {ConversationRowsLoading} from './ConversationLoading';
import {Split} from '../../design/components/Split/Split';
import {ConversationListItem} from '../../design/components/ConversationListItem/ConversationListItem';
import {ArrowLeft} from 'lucide-react';
import {Headset} from 'lucide-react';
import {FilterChip} from '../../design/components/FilterChip/FilterChip';
import {EmptyState} from '../../design/components/EmptyState/EmptyState';
import {PageHeader} from '../../design/components/PageHeader/PageHeader';
import {Toolbar} from '../../design/components/Toolbar/Toolbar';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {Button as HButton} from '../../design/components/Button/Button';
import {ListBox} from "@heroui/react";
import {ConversationControl} from './ConversationControl';
import {ConversationInbox} from './ConversationInbox';
import {useEffect,useState} from 'react';
import {useParams,useSearchParams} from 'react-router';
import {useInfiniteQuery,useQuery,useQueryClient} from '@tanstack/react-query';
import {TicketHoverCard} from '../hover-cards/TicketHoverCard';
import {ApiError,errorMessage} from '../../api/client';
import type {Principal} from '../../api/client';
import {ConversationComposer} from './ConversationComposer';
import {ConversationReadTimeline} from './ConversationReadTimeline';
import {conversations,publicChannelLabel} from './client';
import type {ConversationWorkspaceEntry,ConversationWorkspaceItem,ConversationMessageResult} from './client';
const states=[['open','进行中'],['mine','我负责沟通'],['unassigned','待接管'],['waiting_human','待人工'],['waiting_user','待补充'],['failed_delivery','投递异常'],['ended','已结束']] as const;
export function ItemConversations({principal,kind,id,onCountChange}:{principal:Principal;kind:string;id:string;onCountChange?:((count:number|null)=>void)|undefined}){
  const query=useQuery({queryKey:['item-conversations',principal.principal_id,kind,id],queryFn:({signal})=>conversations.links(kind,id,signal),enabled:principal.conversation_workspace_enabled});
  const loading=useDelayedLoading(principal.conversation_workspace_enabled&&query.isPending&&!query.data);
  useEffect(()=>{onCountChange?.(principal.conversation_workspace_enabled&&query.isSuccess&&!query.isError?query.data.items.length:null);},[onCountChange,principal.conversation_workspace_enabled,query.isSuccess,query.isError,query.data?.items.length]);
  if(!principal.conversation_workspace_enabled||query.isSuccess&&!query.data.items.length&&!loading.visible)return null;
  return <section className="item-conversations" aria-label="关联服务会话"><h3>关联会话</h3>{loading.visible?<BlockSkeleton label="正在加载关联会话…" slow={loading.slow} onRetry={()=>{void query.refetch();}}/>:query.isPending?null:query.isError?<p role="alert">{errorMessage(query.error)}</p>:query.data.items.length?<ul>{query.data.items.map(v=><li key={v.session.session_id}><Link to={'/conversations/'+v.session.session_id}>{v.participant_label} · {v.topic} · {v.session.status==='ENDED'?'已结束':'进行中'}</Link></li>)}</ul>:null}</section>;
}
function SelectedConversation({principal,id,onBlockedChange}:{principal:Principal;id:string;onBlockedChange:(blocked:boolean)=>void}){
  const [pages,setPages]=useState(1),[replyBlocked,setReplyBlocked]=useState(false),[noteBlocked,setNoteBlocked]=useState(false),[controlBlocked,setControlBlocked]=useState(false),[receipts,setReceipts]=useState<ConversationMessageResult[]>([]);
  const result=useQuery({queryKey:['conversation-view',principal.principal_id,id,pages],queryFn:async({signal})=>{
    const [entry,first,delivery]=await Promise.all([conversations.detail(id,signal),conversations.items(id,signal),conversations.deliveries(id,signal)]);const items:ConversationWorkspaceItem[]=[...first.items];let cursor=first.before_sequence,hasMore=first.has_more;
    for(let page=1;page<pages&&hasMore&&cursor;page++){const older=await conversations.items(id,signal,{before_sequence:cursor});items.push(...older.items);cursor=older.before_sequence;hasMore=older.has_more;}
    return {entry,items:[...new Map(items.map(v=>[v.item_id,v])).values()].sort((a,b)=>BigInt(a.sequence_no)<BigInt(b.sequence_no)?-1:1).slice(-400),delivery,hasMore};
  },refetchInterval:principal.realtime_sse_enabled?false:5000,placeholderData:previous=>previous});
  const loading=useDelayedLoading(result.isPending&&!result.data);
  const blocked=replyBlocked||noteBlocked||controlBlocked;
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  if(loading.visible||!result.data)return <section className="conversation-content">{loading.visible?<BlockSkeleton label="正在加载会话…" slow={loading.slow} onRetry={()=>{void result.refetch();}}/>:result.isError?result.error instanceof ApiError&&[401,403,404].includes(result.error.status)?<EmptyState size="page" title="无法查看这段会话" description="选择其他会话继续处理。"/>:<ErrorState title="会话没有打开" onRetry={()=>{void result.refetch();}}/>:null}</section>;
  const {entry,items,delivery,hasMore}=result.data;
  const committed=(r:ConversationMessageResult)=>{setReceipts(value=>[r,...value.filter(v=>v.message_id!==r.message_id)].slice(0,100));void result.refetch();};
  return <><article className="conversation-content ds-state-region" data-refreshing={result.isFetching?'true':undefined} data-stale={result.isError?'true':undefined} data-conversation-ready><header><p>{entry.participant_label} · {publicChannelLabel(entry.channel_label)}</p><h2>{entry.topic}</h2><p>{entry.session.status==='ENDED'?'会话已结束':'会话进行中'} · 最近活动 {entry.session.last_activity_at}（北京时间）</p>{entry.canonical_item?<TicketHoverCard itemKind={entry.canonical_item.kind} itemId={entry.canonical_item.id} number={entry.canonical_item.number}><Link to={'/items/'+entry.canonical_item.kind+'/'+entry.canonical_item.id+'?detail=page'} onClick={e=>{if(blocked)e.preventDefault();}}>查看关联事项 {entry.canonical_item.number}</Link></TicketHoverCard>:<p>当前没有可见的关联事项。</p>}</header>
    {result.isError?<StaleRetry onRetry={()=>{void result.refetch();}}/>:null}
    <ConversationControl principal={principal} entry={entry} onBlockedChange={setControlBlocked}/>
    <section className="conversation-timeline ds-state-content" aria-label="本服务主题材料" data-conversation-timeline><h3>本服务主题材料 <small>{items.length} 条已加载</small></h3>{hasMore?<HButton isDisabled={pages>=4||result.isFetching} onClick={()=>setPages(v=>Math.min(4,v+1))} tone="secondary">加载更早材料</HButton>:null}{pages>=4&&hasMore?<p>已显示最近 400 条记录，请按主题继续查看。</p>:null}<ConversationReadTimeline principal={principal} id={id} items={items}/></section>
    <section aria-label="回复投递" data-conversation-deliveries><h3>回复投递</h3>{[...new Map([...delivery.items.map(d=>d.message_id),...receipts.map(r=>r.message_id)].map(v=>[v,v])).values()].map(messageId=>{const values=delivery.items.filter(d=>d.message_id===messageId);return <div key={messageId} data-delivery-message={messageId}><strong>本条回复</strong>{values.length?values.map(d=><p key={d.delivery_id} data-delivery-id={d.delivery_id}>{d.side_effect_state==='UNKNOWN'||d.status==='UNKNOWN'?'发送结果待核对':d.status==='SENT'?'已发送':d.status==='DEAD_LETTER'?'发送失败':d.status==='SENDING'?'正在发送':'等待发送'}{d.last_error_code?<DiagnosticCopy data={copiedReadDiagnostics({code:d.last_error_code})}/>:null}</p>):<p>已提交，正在确认发送状态</p>}</div>;})}{!delivery.items.length&&!receipts.length?<p>暂无本服务主题的回复投递记录。</p>:null}</section>
    <div className="conversation-editors"><ConversationComposer entry={entry} principal={principal} purpose="messages" onBlockedChange={setReplyBlocked} onCommitted={committed}/><ConversationComposer entry={entry} principal={principal} purpose="internal-notes" onBlockedChange={setNoteBlocked} onCommitted={()=>void result.refetch()}/></div>
  </article><aside className="inbox-business" aria-label="关联事项摘要"><h3>关联事项</h3>{entry.canonical_item?<><p>{entry.canonical_item.number}</p><TicketHoverCard itemKind={entry.canonical_item.kind} itemId={entry.canonical_item.id} number={entry.canonical_item.number}><Link to={'/items/'+entry.canonical_item.kind+'/'+entry.canonical_item.id+'?detail=page'} onClick={e=>{if(blocked)e.preventDefault();}}>查看关联事项 {entry.canonical_item.number}</Link></TicketHoverCard></>:<p>当前没有可见的关联事项。</p>}<p>沟通接待与工单处理分别管理。</p></aside></>;
}
function SessionConversations({principal,onBlockedChange}:{principal:Principal;onBlockedChange:(blocked:boolean)=>void}){
  const {sessionId}=useParams(),[params,setParams]=useSearchParams(),[blocked,setBlocked]=useState(false),[refreshing,setRefreshing]=useState(false),state=states.some(([key])=>key===params.get('state'))?params.get('state')??'open':'open';
  const list=useInfiniteQuery({queryKey:['conversations',principal.principal_id,state],initialPageParam:null as string|null,queryFn:({pageParam,signal})=>conversations.list(state,pageParam,signal),getNextPageParam:p=>p.next_cursor??undefined,enabled:principal.conversation_workspace_enabled});
  const refresh=()=>{if(refreshing)return;setRefreshing(true);void list.refetch().catch(()=>{/* The query owns its failure state. */}).finally(()=>setRefreshing(false));};
  const loading=useDelayedLoading(principal.conversation_workspace_enabled&&list.isPending&&!list.data);
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  if(!principal.conversation_workspace_enabled)return <section className="workspace ds-page conversation-workspace" aria-label="会话"><PageHeader title="会话" icon={<Headset/>}/><Toolbar/><EmptyState size="page" title="会话尚未开放" description="返回工作台继续处理。" action={<Link to="/">返回工作台</Link>}/></section>;
  const items=list.data?.pages.flatMap(page=>page.items).slice(0,200)??[];
  return <section className="workspace ds-page conversation-workspace" aria-label="会话"><PageHeader title="会话" icon={<Headset/>}/><Toolbar><FilterChip label="队列" active={state!=='open'} title={state==='open'?'当前：进行中':undefined} onClear={()=>setParams({state:'open'})} aria-label="会话范围" isDisabled={blocked} value={state} onChange={e=>setParams({state:e})}>{states.map(([key,label])=><ListBox.Item id={key} key={key} textValue={String(label)}>{label}<ListBox.ItemIndicator/></ListBox.Item>)}</FilterChip><HButton data-action="refresh-conversation-list" isPending={refreshing} onClick={refresh} tone="ghost">刷新列表</HButton></Toolbar>
    <Split className="conversation-layout"><aside className="conversation-list ds-state-region" data-refreshing={list.data&&list.isFetching&&!list.isFetchingNextPage?'true':undefined} data-stale={list.data&&list.isError?'true':undefined} aria-label="可见的服务会话">{list.isError?list.data?<StaleRetry onRetry={()=>{void list.refetch();}}/>:<ErrorState title="会话没有读出来" onRetry={()=>{void list.refetch();}}/>:null}{loading.visible?<ConversationRowsLoading label="正在加载会话…" slow={loading.slow} onRetry={()=>{void list.refetch();}}/>:null}<div className="ds-state-content">{!loading.visible&&items.map(item=><ConversationListItem name={item.participant_label} key={item.session.session_id} data-conversation-id={item.session.session_id} className={sessionId===item.session.session_id?'is-selected':''}><Link to={'/conversations/'+item.session.session_id+'?state='+state} onClick={e=>{if(blocked)e.preventDefault();}} aria-current={sessionId===item.session.session_id?'page':undefined}><strong>{item.participant_label}</strong><p>{item.topic}</p><small>{publicChannelLabel(item.channel_label)} · {item.assignment.assigned_display_name??'待分配沟通人'}</small></Link></ConversationListItem>)}</div>{!list.isPending&&!list.isError&&!items.length?<EmptyState title="这里暂时没有会话。" icon={<Headset/>}/>:null}{list.hasNextPage?<HButton isDisabled={list.isFetchingNextPage||items.length>=200} onClick={()=>void list.fetchNextPage()} tone="secondary">加载下一页</HButton>:null}</aside>
      {sessionId?<><Link className="inbox-back" to={'/conversations?state='+state} onClick={e=>{if(blocked)e.preventDefault();}}><ArrowLeft size={16}/>服务主题</Link><SelectedConversation key={principal.principal_id+':'+sessionId} principal={principal} id={sessionId} onBlockedChange={setBlocked}/></>:items.length?<EmptyState className="empty" title="选择一个服务主题" description="查看材料与沟通操作。" icon={<Headset/>}/>:null}
    </Split></section>;
}


export function Conversations(props:{principal:Principal;onBlockedChange:(blocked:boolean)=>void}){return props.principal.conversation_inbox_enabled?<ConversationInbox {...props}/>:<SessionConversations {...props}/>;}
