import {GenderIcon} from '../../design/components/GenderIcon/GenderIcon';
import {BlockSkeleton,LoadingStatus,Skeleton} from '../../design/components/Skeleton/Skeleton';
import {useDelayedLoading} from '../../design/hooks/useDelayedLoading';
import {useCallback,useEffect,useState} from 'react';
import {X,ArrowUpRight} from 'lucide-react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {clearItemAuthorization} from '../../app/authorization';
import {conversationInbox} from './inbox-client';
import {ApiError,errorMessage,statusLabels} from '../../api/client';
import type {Principal} from '../../api/client';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {TicketCard,TicketCardBody,TicketCategoryTile} from '../../design/components/TicketCard/TicketCard';
import {StageGlyph} from '../../design/components/StageGlyph/StageGlyph';
import {Tag} from '../../design/components/Tag/Tag';
import {cardHeat,cardHeatStart} from '../../design/heat';
import {Drawer} from '../../design/components/Drawer/Drawer';
import {Button} from '../../design/components/Button/Button';
import {Avatar} from '../../design/components/Avatar/Avatar';
import type {MouseEvent} from 'react';
import {Section} from '../../design/components/Section/Section';
import {StatusBadge} from '../../design/components/StatusBadge/StatusBadge';
import {statusTones,stagePresentation} from '../../design/status-map';
import {useItemSummary} from '../hover-cards/use-item-summary';
import type {ConversationChatEntry} from './inbox-client';
import {publicChannelLabel,sourceLabel} from './client';

interface AssociatedProps {entry:ConversationChatEntry;principal:Principal;blocked:boolean}

function RelatedItems({entry,principal,blocked}:AssociatedProps){
  const client=useQueryClient(),[cursor,setCursor]=useState<string|null>(null);
  const id=entry.session.session_id;
  const related=useQuery({queryKey:['conversation-related',principal.principal_id,id,cursor],
    queryFn:({signal})=>conversationInbox.related(id,cursor,signal),gcTime:0});
  const invalid=cursor!==null&&related.error instanceof ApiError&&related.error.code==='WORKBENCH_CURSOR_INVALID';
  useEffect(()=>{
    if(invalid)setCursor(null);
    if(related.error instanceof ApiError&&[403,404].includes(related.error.status))
      void clearItemAuthorization(client,principal.principal_id,'conversation',id,related.error);
  },[client,invalid,id,principal.principal_id,related.error]);
  const page=invalid||related.isError?undefined:related.data;
  const seen=new Set([entry.canonical_item?.id]);
  const others=page?.items.flatMap(row=>{
    const item=row.canonical_item;
    if(!item||seen.has(item.id))return [];
    seen.add(item.id);
    return [<Link key={item.id} className="inbox-other-item" to={'/items/'+item.kind+'/'+item.id+'?detail=page'}
      onClick={event=>{if(blocked)event.preventDefault();}}>
      <span>{item.number} · {sourceLabel(row.original_source)}</span>
      <strong>{item.title}</strong>
    </Link>];
  });
  if(related.isError&&!invalid)return <p role="alert">{errorMessage(related.error)}</p>;
  if(!page||!others?.length&&!cursor&&!page.next_cursor)return null;
  return <section className="inbox-other-items">
    <h3>其他关联事项</h3>
    <div className="inbox-item-pages">
      {cursor?<Button tone="ghost" onClick={()=>setCursor(null)}>返回最新事项</Button>:null}
      {page.next_cursor?<Button tone="ghost" isDisabled={related.isFetching} onClick={()=>setCursor(page.next_cursor)}>查看更多事项</Button>:null}
    </div>
    {others}
  </section>;
}

export function AssociatedItem({entry,principal,blocked,participantSex}:AssociatedProps&{participantSex:ConversationChatEntry['participant_sex']}){
  const item=entry.canonical_item,[open,setOpen]=useState(false);
  const closeDrawer=useCallback(()=>setOpen(false),[]);
  const {query:detail,denied}=useItemSummary({principalId:principal.principal_id,item,onRevoked:closeDrawer});
  const loading=useDelayedLoading(detail.isPending&&Boolean(item));
  const current=denied?undefined:detail.data?.item;
  const heatStart=current?cardHeatStart(current):null,heat=current?cardHeat(current,Date.now()):null;
  const openSummary=(event:MouseEvent<HTMLAnchorElement>)=>{event.preventDefault();if(!blocked)setOpen(true);};
  const full=item?'/items/'+item.kind+'/'+item.id+'?detail=page':'/';
  return <section className="inbox-associated" aria-label="关联事项"><h3>关联事项</h3>{item&&!denied?<>
    <TicketCard className="inbox-mini-ticket"><Link className="card-open" to={full} aria-label={'查看关联事项 '+item.number} onClick={openSummary}>
      <TicketCardBody number={item.number} title={item.title} category={<TicketCategoryTile service={current?.service}/>} heat={heat} heatStart={heatStart??null} metadata={current?<Tag className="inbox-mini-stage" tone={stagePresentation[current.column].tone} data-tip={'当前状态 · '+(statusLabels[current.status]??current.status)}><StageGlyph stage={current.column}/>{stagePresentation[current.column].label}<span className="sr-only"> · 当前状态 · {statusLabels[current.status]??current.status}</span></Tag>:detail.isError?<span className="inbox-meta">事项摘要暂不可用</span>:loading.visible?<LoadingStatus label="正在加载事项摘要…" slow={loading.slow}><Skeleton w="4em" h="var(--lh-sm)"/></LoadingStatus>:null} tags={[]} owner={null} activity={null}/>
    </Link></TicketCard><Link className="inbox-open-summary" to={full} onClick={openSummary}>在抽屉中打开<ArrowUpRight aria-hidden="true"/></Link>
  </>:<p>暂无可展示的关联事项</p>}
    <section className="inbox-reporter"><h3>报修人</h3><div className="inbox-reporter-person"><Avatar name={entry.participant_label} size={32}/><div><strong className="inbox-reporter-name"><span>{entry.participant_label}</span>{!denied?<GenderIcon gender={participantSex}/>:null}</strong>{entry.department_label?<p data-tip={entry.department_label}>{entry.department_label}</p>:null}</div></div></section>
    <div className="inbox-origin"><h3>来源</h3><p><span>原始来源：</span><span>{sourceLabel(entry.original_source)}</span></p><p><span>消息来源：</span><span>{entry.current_contact_channel==='group'?'企业群聊':'医小修私聊'}</span></p><p className="inbox-reply-target"><span>回复方式：</span><span>{publicChannelLabel(entry.reply_channel_label)}</span></p></div>
    <RelatedItems entry={entry} principal={principal} blocked={blocked}/>
    {item&&!denied?<Drawer isOpen={open} dismissBlocked={false} onClose={()=>setOpen(false)}><div className="detail-navigation" data-toast-avoid="top"><div className="detail-breadcrumb">关联事项 / {item.number}</div><Button tone="ghost" isIconOnly aria-label="关闭详情" onPress={()=>setOpen(false)}><X/></Button></div><div className="detail-body inbox-associated-detail">
      <h2 id="detail-title">{item.title}</h2>{current?<><StatusBadge tone={statusTones[current.status]??'neutral'}>{statusLabels[current.status]??current.status}</StatusBadge><Section title="事项信息"><dl className="properties"><dt>处理人</dt><dd>{current.assignee_name??'待安排'}</dd>{current.location?<><dt>位置</dt><dd>{current.location}</dd></>:null}{current.reporter_name?<><dt>报修人</dt><dd>{current.reporter_name}</dd></>:null}</dl></Section>{detail.data?.description?<Section title="报修描述"><p>{detail.data.description}</p></Section>:null}</>:detail.isError?<p role="alert">{errorMessage(detail.error)}</p>:loading.visible?<BlockSkeleton label="正在加载事项摘要…" slow={loading.slow}/>:null}
      <Link className="inbox-full-item" to={full} onClick={event=>{if(blocked)event.preventDefault();}}>打开完整事项 <ArrowUpRight size={16}/></Link>
    </div></Drawer>:null}
  </section>;
}
