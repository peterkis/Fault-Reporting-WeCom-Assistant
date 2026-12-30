import {memo} from 'react';
import {useLinkClickHandler} from 'react-router';
import {useTranslation} from "../i18n-react";
import type {ReportItem} from '../api/types';
import {reportState,reportTone} from '../lib/report';
import {formatDate,safePhone,safeMemberLink} from '../lib/utils';
import {Icon} from './Icon';
import {ButtonLink,Card,CardHeader,CardTitle,CardContent,CardFooter,Badge} from './ui/primitives';
export const ReportCard=memo(function ReportCard({item}:{item:ReportItem}){
 const navigate=useLinkClickHandler<HTMLAnchorElement>('/requests/'+encodeURIComponent(item.ref));
 const{t,i18n}=useTranslation();const state=reportState(item),tone=reportTone(state),handler=item.h5?.handler;const phone=safePhone(handler?.phone);const link=item.kind==='WEB_REQUEST'?'#/requests/'+encodeURIComponent(item.ref):safeMemberLink(item.detail_url)??'/wecom/yixiaoxiu/tickets/'+encodeURIComponent(item.ref);
 const source=item.kind==='MANUAL_TICKET'?t(item.manual_source==='PHONE'?'manualPhone':'manualOnSite'):item.service_category||t(item.kind==='BOT_TICKET'?'botSource':'reportKind');
 const title=item.kind==='MANUAL_TICKET'?t('manualTitle'):item.safe_summary||t(item.h5?.intent==='CONTACT_REQUEST'?'contactIntent':'noDescription');
 return <Card className="report-card"><CardHeader><div className="report-meta"><div className="inline-row"><Badge variant="default">{source}</Badge><time>{formatDate(item.created_epoch_ms,i18n.language)}</time></div><Badge variant={tone}>{state==='dismissed'?<span aria-hidden="true" className="status-icon-dismissed" data-h5-status-icon="dismissed"/>:<Icon name={state==='completed'?'check_circle':state==='processing'?'build':state==='notService'?'info':'schedule'}/>}{t(state)}</Badge></div><CardTitle><a href={link} onClick={item.kind==='WEB_REQUEST'?navigate:undefined}>{title}</a></CardTitle></CardHeader><CardContent>{handler?.name&&<div className="handler-strip"><div className="inline-row"><span className="avatar">{handler.name.slice(0,1)}</span><div><strong>{t('engineer',{name:handler.name})}</strong>{item.h5?.public_progress?.summary&&<p>{item.h5.public_progress.summary}</p>}</div></div>{phone&&<ButtonLink variant="outline" size="icon" href={phone} aria-label={t('callEngineer')}><Icon name="call"/></ButtonLink>}</div>}{!handler?.name&&item.h5?.public_progress?.summary&&<p className="report-summary">{item.h5.public_progress.summary}</p>}</CardContent><CardFooter><span className="selectable">{t('reportNo',{number:item.ticket?.ticket_no||item.ref.slice(0,8)})}</span><a href={link} onClick={item.kind==='WEB_REQUEST'?navigate:undefined} className={state==='completed'?'muted-link':'text-link'}>{t(item.kind==='BOT_TICKET'?'botHistory':state==='completed'?'viewReceipt':'track')}<Icon name={state==='completed'?'chevron_right':'arrow_forward'}/></a></CardFooter></Card>;
});
