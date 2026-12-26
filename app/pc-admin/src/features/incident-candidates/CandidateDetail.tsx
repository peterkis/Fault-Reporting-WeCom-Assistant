import {WorkbenchDisclosure} from '../../app/WorkbenchDisclosure';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {BlockSkeleton} from '../../design/components/Skeleton/Skeleton';
import {ErrorState} from '../../design/components/ErrorState/ErrorState';
import {useDelayedLoading} from '../../design/hooks/useDelayedLoading';
import {copiedReadDiagnostics} from '../../app/read-state-diagnostics';
import {EmptyState} from '../../design/components/EmptyState/EmptyState';
import {DiagnosticCopy} from '../../app/DiagnosticCopy';
import {incidentServiceLabel,incidentSymptomLabel,incidentWindowLabel,label,manualReviewStatusLabels} from './labels';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {Button as HButton} from '../../design/components/Button/Button';
import {Link as HLink} from "@heroui/react";
import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useParams} from 'react-router';
import type {Principal} from '../../api/client';
import {api,ApiError,errorMessage,advanceWorkbenchAuthorizationEpoch} from '../../api/client';
import {clearSessionAuthorization} from '../../app/authorization';
import {purgeDrafts} from '../drafts/encrypted-drafts';
import {candidateApi} from './client';
import {CandidateDecisionForm} from './CandidateDecisionForm';

export const candidateLabels={CANDIDATE:'待复核',UNDER_REVIEW:'复核中',CONFIRMED:'已确认',REJECTED:'已拒绝',EXPIRED:'已过期'};
export const actionLabels={START_REVIEW:'开始复核',REJECT_CANDIDATE:'拒绝候选',CONFIRM_INCIDENT:'人工确认公共故障'};
const scopeLabels:Record<string,string>={UNKNOWN:'未知',ROOM:'房间',DEPARTMENT:'科室',LOCAL:'局部',BUILDING:'楼宇',CAMPUS:'院区',HOSPITAL_WIDE:'全院'};
const unavailable='不可用（来源未提供或当前权限不可见）';
export function CandidateDetailPage({principal,onBlockedChange}:{principal:Principal;onBlockedChange:(blocked:boolean)=>void}){
  const {id=''}=useParams();
  if(!principal.incident_candidate_workspace_enabled)return <div className="workspace"><h1>公共故障候选</h1><EmptyState size="page" title="公共故障页面尚未开放" description="返回工作台继续处理。"/><HLink href="/workbench">返回现有工作台</HLink></div>;
  return <CandidateDetail key={principal.principal_id+':'+id} principal={principal} candidateId={id} onBlockedChange={onBlockedChange}/>;
}
export function CandidateDetail({principal,candidateId,onBlockedChange}:{principal:Principal;candidateId:string;onBlockedChange:(blocked:boolean)=>void}){
  const client=useQueryClient(),heading=useRef<HTMLHeadingElement|null>(null),query=useQuery({queryKey:['incident-candidate-detail',principal.principal_id,candidateId],queryFn:({signal})=>candidateApi.detail(candidateId,signal)}),detail=query.data;
  const loading=useDelayedLoading(query.isPending&&!detail);
  const [refreshError,setRefreshError]=useState('');
  const [cleanupError,setCleanupError]=useState('');
  const refresh=async()=>{try{setRefreshError('');const fresh=await client.fetchQuery({queryKey:['session'],queryFn:({signal})=>api.bootstrap(signal),staleTime:0});const identity=(actor:Principal)=>JSON.stringify([actor.principal_id,actor.csrf_token,actor.authorization_revision,[...actor.roles].sort(),actor.incident_candidate_workspace_enabled,actor.incident_candidate_draft_recovery_enabled]);if(identity(fresh)!==identity(principal))advanceWorkbenchAuthorizationEpoch();await query.refetch();}catch(error){setRefreshError(errorMessage(error));if(error instanceof ApiError&&(error.status===401||error.status===403))await clearSessionAuthorization(client,principal.principal_id,error.status,'revoked');}};
  const [blocked,setBlocked]=useState(false),purposeRevoked=Boolean(detail&&detail.allowed_scopes.length===0);
  useEffect(()=>{const error=query.error,readRejected=error instanceof ApiError&&[401,403,404].includes(error.status);if(!readRejected&&!purposeRevoked)return;let mounted=true;advanceWorkbenchAuthorizationEpoch();if(readRejected){const key=['incident-candidate-detail',principal.principal_id,candidateId];client.getQueryCache().find({queryKey:key,exact:true})?.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});}for(const mutation of client.getMutationCache().findAll({predicate:entry=>entry.options.mutationKey?.[1]===principal.principal_id&&entry.options.mutationKey[2]===candidateId&&['incident-candidate-command','incident-candidate-receipt'].includes(String(entry.options.mutationKey[0]))}))client.getMutationCache().remove(mutation);if(principal.incident_candidate_draft_recovery_enabled)void purgeDrafts({principal:principal.principal_id,kind:'incident-candidate',id:candidateId,purpose:'incident-review',reason:'revoked'}).catch(()=>{if(mounted)setCleanupError('已不能处理：你已没有处理权限，本机草稿还没清除完。请关闭此页面；退出登录可清除本机草稿。');});return()=>{mounted=false;};},[client,principal.principal_id,principal.incident_candidate_draft_recovery_enabled,candidateId,query.error,purposeRevoked]);
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  useEffect(()=>{if(detail&&!loading.visible)heading.current?.focus();},[Boolean(detail),loading.visible]);
  return <article className="detail-page candidate-page" data-candidate-id={candidateId} aria-labelledby={'candidate-heading-'+candidateId}>
    <div className="detail-navigation"><Link to="/incidents/candidates" aria-label="返回候选队列" aria-disabled={blocked} onClick={event=>{if(blocked)event.preventDefault();}}>返回候选队列</Link><span>候选详情</span><HButton type="button" data-action="refresh-candidate" onClick={()=>{void refresh();}} tone="secondary">刷新当前事实</HButton></div>
    {refreshError?<InlineAlert tone="danger">未更新。{refreshError}</InlineAlert>:null}
    {cleanupError?<p role="alert">{cleanupError}</p>:null}
    {loading.visible?<BlockSkeleton label="正在加载候选详情…" slow={loading.slow} onRetry={()=>{void refresh();}}/>:query.isPending?null:query.isError?<ErrorState size="page" title="候选详情没有打开" description="点击重试加载候选详情。" onRetry={()=>{void refresh();}} diagnostics={copiedReadDiagnostics(query.error,query.errorUpdatedAt)}/>:detail?<div className="detail-body">
      <header className="detail-heading"><p className="context-line">人工公共故障候选 · {candidateLabels[detail.status]}</p><h1 id={'candidate-heading-'+candidateId} ref={heading} tabIndex={-1}>{incidentServiceLabel(detail.service_family)} · {incidentSymptomLabel(detail.symptom_family)}</h1>{detail.status==='CANDIDATE'||detail.status==='UNDER_REVIEW'?<p>尚未确认公共故障，请先核对下方材料。</p>:null}<p hidden data-candidate-version>{detail.row_version}</p></header>
      <section aria-label="候选来源与数量">
        <dl className="candidate-observations">
          <div><dt>来源观察人数</dt><dd>{detail.distinct_reporters??unavailable}</dd></div>
          <div><dt>来源观察科室</dt><dd>{detail.distinct_departments??unavailable}</dd></div>
          <div><dt>来源观察位置</dt><dd>{detail.distinct_locations??unavailable}</dd></div>
          <div><dt>原观察窗口</dt><dd>{incidentWindowLabel(detail.correlation_window_ms)}</dd></div>
          <div><dt>来源建议范围</dt><dd>{Object.hasOwn(scopeLabels,detail.scope_candidate)?scopeLabels[detail.scope_candidate]:'范围待识别（详见候选诊断）'}（尚未确认）</dd></div>
          <div><dt>候选到期</dt><dd>{detail.expires_at}（北京时间）</dd></div>
          <div className="candidate-window"><dt>原观察时间</dt><dd>{detail.first_seen_at??unavailable} 至 {detail.last_seen_at??unavailable}</dd></div>
        </dl>
        <p className="candidate-caption">获权来源总数：{detail.visible_report_source_count}；已提供选项：{detail.report_sources.length}。{detail.report_sources_truncated?'选项已裁剪。':'当前获权选项已全部提供。'}以上来源观察不代表确认后的关联数或受影响全量。</p>
      </section>
      <section className="candidate-evidence" aria-label="原候选证据">
        <h2>原候选证据</h2>
        <dl>
          <dt>原决定</dt><dd>规则发现了可能的公共故障</dd>
          <dt>人工复核来源</dt><dd>{detail.manual_review?label(manualReviewStatusLabels,detail.manual_review.status):'没有关联的人工复核事项'}</dd>
        </dl>
        <WorkbenchDisclosure className="candidate-refs" title={<>安全来源引用 {detail.source_decision.source_refs.length} 项 · 原事实引用 {detail.evidence_fact_ids.length} 项</>}>
          <h3>安全来源引用</h3>
          {detail.source_decision.source_refs.length?<ul>{detail.source_decision.source_refs.map(ref=><li key={ref}><code>{ref}</code></li>)}</ul>:<p>来源未提供可展示的引用。</p>}
          <p>原事实引用 {detail.evidence_fact_ids.length} 项，当前展示前 {Math.min(50,detail.evidence_fact_ids.length)} 项。</p>
          <ul>{detail.evidence_fact_ids.slice(0,50).map(fact=><li key={fact}><code>{fact}</code></li>)}</ul>
        </WorkbenchDisclosure>
        <h2>当前材料</h2>
        <ul className="candidate-materials">{detail.materials.map((material,index)=><li key={material.source_decision_id} data-current={material.status==='CURRENT'}>
          {index+1}. {material.source_kind==='WEB'?'医小修材料':'医小修收集的材料'} · {material.status==='CURRENT'?'与原依据一致':material.status==='CHANGED'?'已有新材料':'材料已过期或不可用'}
        </li>)}</ul>
        <p className="candidate-caption">材料变化或过期时需要重新核对，原决定和依据保持不变。</p>
        <h2>当前获权动作</h2>
        <p>{detail.allowed_actions.map(action=>actionLabels[action]).join('、')||'当前没有可执行动作。'}</p>
        {detail.allowed_actions.includes('CONFIRM_INCIDENT')?<p className="candidate-caption">确认后会新建一个公共故障，不会合并或关闭原来的工单。</p>:null}
      </section>
      <CandidateDecisionForm key={principal.principal_id+':'+candidateId} principal={principal} detail={detail} onBlockedChange={setBlocked} onRefresh={()=>{void refresh();}}/>
      <div data-candidate-evidence-diagnostics><DiagnosticCopy data={{
        catalog_version:detail.source_decision.catalog_version,
        rule_set_version:detail.source_decision.rule_set_version,
        source_result_hash:detail.source_result_hash,
        reason_code:detail.source_decision.reason_code,
        service_family:detail.service_family,
        symptom_family:detail.symptom_family,
        correlation_window_ms:detail.correlation_window_ms,
        scope_candidate:detail.scope_candidate,
        ...(detail.manual_review?{manual_review_row_version:detail.manual_review.row_version}:{}),
        materials:detail.materials.map(material=>({
          source_decision_id:material.source_decision_id,
          original_revision:material.original_revision,
          original_source_hash:material.original_source_hash,
          ...(material.status!=='EXPIRED'&&material.current_revision?{current_revision:material.current_revision}:{}),
          ...(material.status!=='EXPIRED'&&material.current_source_hash?{current_source_hash:material.current_source_hash}:{}),
        })),
      }}/></div>
    </div>:null}
  </article>;
}
