import {lazy,memo,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useParams} from '../navigation';
import {skipToken,useInfiniteQuery,useQuery,useQueryClient} from '@tanstack/react-query';
import {useTranslation} from "../i18n-react";
import {api,ApiError} from '../api/client';
import {detailOptions,timelineOptions,supplementsOptions,queryKeys,firstPage,refreshRequest} from '../api/query';
import type {RequestDetail,H5SupplementPage} from '../api/types';
import {useIdentity,useSession,useSessionStatus} from '../session';
import {useCommand,useCommandActions,useCommandSnapshot} from '../hooks/useCommand';
import {detailReceipt} from '../hooks/detail-command-receipt';
import {copyText,formatDate,safePhone,safeAvatarURL,safeMemberLink} from '../lib/utils';
import {reportState,reportTone} from '../lib/report';
import {latestFirst,reporterClosureNote,timelineRows} from '../lib/timeline';
import {Icon} from '../components/Icon';
import {Material,MaterialsProvider} from '../components/Materials';
import {ErrorPanel,Loading,RecoveryNotice} from '../components/Common';
import {LazyPanelBoundary} from '../components/LazyPanelBoundary';
import type {DetailActionKind} from '../components/DetailDialogs';
import {Button,ButtonLink,Avatar,Card,CardHeader,CardTitle,CardContent,CardDescription,Badge} from '../components/ui/primitives';
const loadDetailDialogs=()=>import('../components/DetailDialogs');
const DetailDialogs=lazy(loadDetailDialogs);

const Overview=memo(function Overview({value}:{value:RequestDetail}){
 const {t,i18n}=useTranslation(),status=reportState(value),h5=value.h5,number=value.ticket?.ticket_no||value.intake_no,closureNote=reporterClosureNote(value.closure_text);
 const [copyStatus,setCopyStatus]=useState<'copy'|'copied'|'copyFailed'>('copy'),copyTimer=useRef<ReturnType<typeof setTimeout>|null>(null),copyAttempt=useRef(0);
 useEffect(()=>()=>{copyAttempt.current++;if(copyTimer.current!==null)clearTimeout(copyTimer.current);},[]);
 const copy=async()=>{const attempt=++copyAttempt.current;if(copyTimer.current!==null)clearTimeout(copyTimer.current);const copied=await copyText(number);if(attempt!==copyAttempt.current)return;setCopyStatus(copied?'copied':'copyFailed');if(copied)copyTimer.current=setTimeout(()=>{setCopyStatus('copy');copyTimer.current=null;},2000);};
 return <Card className="detail-overview"><CardHeader><div className="detail-number"><div className="detail-number-copy"><span className="selectable">{t('reportNo',{number})}</span><Button variant="outline" size="sm" onClick={()=>void copy()}>{t(copyStatus)}</Button><span className="sr-only" aria-live="polite">{copyStatus==='copy'?'':t(copyStatus)}</span></div><Badge variant={reportTone(status)}>{status==='dismissed'&&<span aria-hidden="true" className="status-icon-dismissed" data-h5-status-icon="dismissed"/>}{t(status)}</Badge></div><CardTitle className="selectable">{value.safe_description||t(h5.intent==='CONTACT_REQUEST'?'contactIntent':'noDescription')}</CardTitle><CardDescription>{t('created')} · {formatDate(value.created_epoch_ms,i18n.language)}</CardDescription></CardHeader><CardContent>{value.safe_location&&<p className="location-line selectable"><Icon name="location_on"/>{value.safe_location}</p>}{h5.intent==='CONTACT_REQUEST'&&<Badge variant="warning">{t('intentContact')}</Badge>}{closureNote&&<p className="detail-closure-note selectable" data-h5-closure-text>{closureNote}</p>}</CardContent></Card>;
});
const Handler=memo(function Handler({handler}:{handler:RequestDetail['h5']['handler']}){
 const {t}=useTranslation(),phone=safePhone(handler?.phone),chat=safeMemberLink(handler?.chat_url);
 return <Card className="handler-card"><CardHeader><CardTitle>{t('team')}</CardTitle></CardHeader><CardContent><div className="handler-profile"><Avatar src={safeAvatarURL(handler?.avatar_url)} fallback={handler?.name?.slice(0,1)||'修'} alt={handler?.name||t('team')}/><div><strong>{handler?.name?t('engineer',{name:handler.name}):handler?.team_name||t('handlerUnknown')}</strong>{handler?.name&&handler.team_name&&<p>{handler.team_name}</p>}</div></div>{(phone||chat)&&<div className="handler-contact-actions">{phone&&<ButtonLink variant="outline" href={phone}><Icon name="call" data-icon="inline-start"/>{t('callEngineer')}</ButtonLink>}{chat&&<ButtonLink variant="secondary" href={chat}><Icon name="chat" data-icon="inline-start"/>{t('contactEngineer')}</ButtonLink>}</div>}</CardContent></Card>;
});
const Materials=memo(function Materials({media,requestRef}:{media:RequestDetail['h5']['media'];requestRef:string}){
 const {t}=useTranslation();if(!media.length)return null;
 return <MaterialsProvider requestRef={requestRef}><Card className="materials-card"><CardHeader><CardTitle>{t('media')}</CardTitle><CardDescription>{t('attachmentCount',{count:media.length})}</CardDescription></CardHeader><CardContent><div className="materials-grid">{media.map(item=><Material key={item.media_ref} media={item} requestRef={requestRef}/>)}</div></CardContent></Card></MaterialsProvider>;
});
const DetailTimeline=memo(function DetailTimeline({requestRef,progress,state,closureNote=null}:{requestRef:string;progress:RequestDetail['h5']['public_progress'];state:ReturnType<typeof reportState>;closureNote?:string|null}){
 const {t,i18n}=useTranslation(),session=useIdentity(),client=useQueryClient();
 const retry=useCallback(()=>void refreshRequest(client,session.recovery_scope,requestRef).catch(()=>undefined),[client,session.recovery_scope,requestRef]);
 // Explicit retries replace history with a fresh entry first page.
 const timeline=useInfiniteQuery(timelineOptions(session.recovery_scope,requestRef));
 const section=useQuery({queryKey:queryKeys.timelineSection(session.recovery_scope,requestRef),queryFn:skipToken});
 const events=useMemo(()=>latestFirst(timeline.data?.pages.flatMap(page=>page.items)??[]),[timeline.data]);
 const rows=useMemo(()=>timelineRows(events,state==='dismissed'?closureNote:null,!timeline.hasNextPage),[events,state,closureNote,timeline.hasNextPage]);
 const unavailable=section.data==='UNAVAILABLE'&&!timeline.data;
 return <Card className="progress-card">
  <CardHeader>
   <CardTitle>{t('progress')}</CardTitle>
   {progress?.estimated_epoch_ms&&['queued','processing','reopened'].includes(state)
    ?<Badge variant="blue">{t('estimated',{time:formatDate(progress.estimated_epoch_ms,i18n.language)})}</Badge>
    :rows.length>1&&<CardDescription>{t('ticketLatestFirst')}</CardDescription>}
  </CardHeader>
  <CardContent>
   {unavailable?<ErrorPanel error={new ApiError(503,'YXX_UNAVAILABLE')} retry={retry}/>
    :timeline.isPending?<Loading/>
    :timeline.isError?<ErrorPanel error={timeline.error} retry={retry}/>
    :rows.length||progress?<ol className="timeline">
     {progress&&<li className="timeline-public-progress"><span className="timeline-icon"><Icon name="build"/></span>
      <div><div className="timeline-top"><strong className="selectable">{t('publicProgress')}</strong><time>{formatDate(progress.updated_epoch_ms,i18n.language)}</time></div>
       <div className="public-progress"><p className="selectable">{progress.summary}</p></div>
      </div>
     </li>}
     {rows.map(({event,titleKey,summary,summaryKey,icon,round,supplement},index)=>{
      const title=supplement?t('eventSupplementNumber',{count:supplement}):round?t('eventRoundCompleted',{count:round}):titleKey?t(titleKey):summary;
      const narrative=summaryKey?t(summaryKey):summary;
      const sameDay=rows[index-1]?.event.occurred_at.slice(0,10)===event.occurred_at.slice(0,10);
      return <li key={event.event_type+event.occurred_epoch_ms+index} data-stage={titleKey}>
       {titleKey==='eventDismissed'
        ?<span className="timeline-icon timeline-icon-dismissed"><span aria-hidden="true" className="status-icon-dismissed" data-h5-status-icon="dismissed"/></span>
        :<span className="timeline-icon"><Icon name={icon}/></span>}
       <div>
        <div className="timeline-top"><strong className="selectable">{title}</strong><time dateTime={event.occurred_at.replace(' ','T')+'+08:00'}>{formatDate(event.occurred_epoch_ms,i18n.language,sameDay)}</time></div>
        {narrative&&narrative!==title&&<p className="timeline-narrative selectable">{narrative}</p>}
       </div>
      </li>;
     })}
    </ol>:<p className="muted">{t('noProgress')}</p>}
   {timeline.hasNextPage&&<Button variant="link" disabled={timeline.isFetchingNextPage} onClick={()=>void timeline.fetchNextPage()}>{t('more')}</Button>}
  </CardContent>
 </Card>;
});
const Supplements=memo(function Supplements({value,requestRef}:{value:RequestDetail;requestRef:string}){
 const {t}=useTranslation(),session=useIdentity();
 const supplements=useInfiniteQuery({...supplementsOptions(session.recovery_scope,requestRef),initialData:()=>firstPage<H5SupplementPage>({items:value.supplements,next_cursor:value.supplements_cursor??null})});
 const items=useMemo(()=>supplements.data.pages.flatMap(page=>page.items).filter(item=>item.text),[supplements.data]);
 if(!items.length&&!supplements.hasNextPage)return null;
 return <Card className="supplements-card"><CardHeader><CardTitle>{t('supplement')}</CardTitle></CardHeader>
  <CardContent>
   <ol className="supplement-history">{items.map(item=><li key={item.input_revision}>
    <strong>{/^[1-9][0-9]{0,18}$/u.test(item.input_revision)&&item.input_revision!=='1'
     ?t('supplementNumber',{count:String(BigInt(item.input_revision)-1n)}):t('supplement')}</strong>
    <p className="selectable">{item.text}</p>
   </li>)}</ol>
   {supplements.isError&&<ErrorPanel error={supplements.error} retry={()=>void supplements.fetchNextPage()}/>}
   {supplements.hasNextPage&&<Button variant="link" disabled={supplements.isFetchingNextPage} onClick={()=>void supplements.fetchNextPage()}>{t('more')}</Button>}
  </CardContent>
 </Card>;
});
const Evaluation=memo(function Evaluation({evaluation}:{evaluation:RequestDetail['h5']['evaluation']}){const {t}=useTranslation();return evaluation.rating!==null?<div className="evaluation-done"><Icon name="verified"/><strong>{t('alreadyEvaluated')}</strong><span role="img" aria-label={t('rating',{count:evaluation.rating})}><span aria-hidden="true">{'★'.repeat(evaluation.rating)}</span></span>{evaluation.comment&&<p>{evaluation.comment}</p>}</div>:null;});
function detailActionVisibility(value:RequestDetail,canUrge:boolean){
 const state=reportState(value),active=!['completed','dismissed','notService'].includes(state),unrated=state==='completed'&&value.h5.evaluation.rating===null;
 return {supplement:active&&value.can_supplement,urge:active&&canUrge&&value.h5.ticket_version!==null,evaluation:unrated&&value.h5.evaluation.can_evaluate,feedback:unrated&&!!value.feedback_context?.can_feedback};
}
function DetailActions({value,requestRef,visible}:{value:RequestDetail;requestRef:string;visible:ReturnType<typeof detailActionVisibility>}){
 const {t,i18n}=useTranslation(),session=useSession(),status=useSessionStatus(),client=useQueryClient(),command=useCommand();
 const [dialog,setDialog]=useState<DetailActionKind|null>(null);
 const disabled=command.blocked||command.syncingRequests.includes(requestRef)||!status.writeReady;
 const refresh=useCallback(async()=>{await refreshRequest(client,session.recovery_scope,requestRef);command.acknowledgeSync(requestRef);},[client,session.recovery_scope,requestRef,command.acknowledgeSync]);
 const refreshAfterCommit=useCallback(async()=>{await refreshRequest(client,session.recovery_scope,requestRef,{afterCommit:true});command.acknowledgeSync(requestRef);},[client,session.recovery_scope,requestRef,command.acknowledgeSync]);
 const urge=()=>{
  const version=value.h5.ticket_version;if(version===null||disabled||!session.h5.can_urge||!value.h5.urge.can_urge)return;
  const id=crypto.randomUUID();void command.run({id,requestRef,execute:()=>api.urge(requestRef,{schema_version:1,client_command_id:id,expected_ticket_version:version},session.csrf_token),recover:()=>api.memberCommand(requestRef,id,'URGE'),confirm:detailReceipt(id,requestRef,'URGE'),success:refreshAfterCommit});
 };
 const hasActionBar=Object.values(visible).some(Boolean),urgeLabel=value.h5.urge.can_urge?t('urgeShort'):value.h5.urge.next_allowed_epoch_ms?t('urgeAvailableAt',{time:formatDate(value.h5.urge.next_allowed_epoch_ms,i18n.language,true)}):t('urged');
 return <><Evaluation evaluation={value.h5.evaluation}/>{reportState(value)==='completed'&&value.h5.evaluation.rating!==null&&value.feedback_context?.can_feedback&&<Button variant="outline" disabled={disabled} onPointerEnter={()=>void loadDetailDialogs().catch(()=>undefined)} onFocus={()=>void loadDetailDialogs().catch(()=>undefined)} onClick={()=>setDialog('feedback')}>{t('unresolved')}</Button>}<RecoveryNotice command={command} onRefresh={refresh}/>{hasActionBar&&<div className="detail-action-bar">{visible.supplement&&<Button variant="outline" disabled={disabled||!session.can_supplement} onPointerEnter={()=>void loadDetailDialogs().catch(()=>undefined)} onFocus={()=>void loadDetailDialogs().catch(()=>undefined)} data-h5-action="supplement" onClick={()=>setDialog('supplement')}><Icon name="edit_note" data-icon="inline-start"/>{t('supplement')}</Button>}{visible.feedback&&<Button variant="outline" disabled={disabled} onPointerEnter={()=>void loadDetailDialogs().catch(()=>undefined)} onFocus={()=>void loadDetailDialogs().catch(()=>undefined)} onClick={()=>setDialog('feedback')}>{t('notFixed')}</Button>}{visible.urge&&<Button variant="warm" disabled={disabled||!session.h5.can_urge||!value.h5.urge.can_urge||value.h5.ticket_version===null} data-h5-action="urge" onClick={urge}><Icon name="notifications_active" data-icon="inline-start"/>{urgeLabel}</Button>}{visible.evaluation&&<Button disabled={disabled||!session.h5.can_evaluate||!value.h5.evaluation.can_evaluate} onPointerEnter={()=>void loadDetailDialogs().catch(()=>undefined)} onFocus={()=>void loadDetailDialogs().catch(()=>undefined)} onClick={()=>setDialog('evaluation')}><Icon name="verified" data-icon="inline-start"/>{t('rateResolved')}</Button>}</div>}{dialog&&<LazyPanelBoundary key={dialog} onClose={()=>setDialog(null)}><Suspense fallback={<span className="sr-only" role="status">{t('loading')}</span>}><DetailDialogs kind={dialog} value={value} requestRef={requestRef} onClose={()=>setDialog(null)} onCommitted={refreshAfterCommit} onRefresh={refresh}/></Suspense></LazyPanelBoundary>}</>;
}
function ManualRefresh({requestRef}:{requestRef:string}){
 const {t}=useTranslation(),session=useSession(),client=useQueryClient(),actions=useCommandActions(),command=useCommandSnapshot();
 if(!command.syncingRequests.includes(requestRef)||command.synchronizing&&command.requestRef===requestRef)return null;
 return <Button variant="link" onClick={()=>void refreshRequest(client,session.recovery_scope,requestRef).then(()=>actions.acknowledgeSync(requestRef)).catch(()=>undefined)}>{t('refresh')}</Button>;
}
export default function Detail(){
 const session=useIdentity(),client=useQueryClient(),{requestRef=''}=useParams();
 const detail=useQuery(detailOptions(session.recovery_scope,requestRef));
 if(detail.isPending)return <Loading/>;
 if(detail.isError)return <div className="detail-page"><ErrorPanel error={detail.error} retry={()=>void refreshRequest(client,session.recovery_scope,requestRef).catch(()=>undefined)}/></div>;
 const value=detail.data,state=reportState(value),visible=detailActionVisibility(value,session.h5.can_urge),hasActionBar=Object.values(visible).some(Boolean);
 const showHandler=value.h5.handler?.name||(state!=='dismissed'&&value.h5.handler?.team_name)||state==='queued'||state==='reopened';
 return <div className={'detail-page'+(hasActionBar?' has-action-bar':'')}><Overview key={value.ticket?.ticket_no||value.intake_no} value={value}/>{showHandler&&<Handler handler={value.h5.handler}/>}<Materials media={value.h5.media} requestRef={requestRef}/><DetailTimeline requestRef={requestRef} progress={value.h5.public_progress} state={state} closureNote={reporterClosureNote(value.closure_text)}/>{value.safe_clarification&&<Card><CardContent><p className="selectable">{value.safe_clarification}</p></CardContent></Card>}<Supplements value={value} requestRef={requestRef}/><DetailActions value={value} requestRef={requestRef} visible={visible}/><ManualRefresh requestRef={requestRef}/></div>;
}
