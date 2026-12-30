import {useEffect,useRef,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {BookUser,CheckCircle2,CircleAlert,Clock3,RefreshCw} from 'lucide-react';
import {ApiError,type Principal} from '../../api/client';
import {WorkbenchLink} from '../../app/WorkbenchLink';
import {Button} from '../../design/components/Button/Button';
import {DataTable} from '../../design/components/DataTable/DataTable';
import {EmptyState} from '../../design/components/EmptyState/EmptyState';
import {ErrorState} from '../../design/components/ErrorState/ErrorState';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {PageHeader} from '../../design/components/PageHeader/PageHeader';
import {BlockSkeleton} from '../../design/components/Skeleton/Skeleton';
import {Toolbar} from '../../design/components/Toolbar/Toolbar';
import {useDelayedLoading} from '../../design/hooks/useDelayedLoading';
import {readSync,requestSync,type SyncRun,type SyncLookup} from './sync-client';
import './reporter-directory.css';

const labels={QUEUED:'已受理',RUNNING:'同步中',SUCCEEDED:'同步成功',FAILED:'同步失败'};
const trackedLabels={QUEUED:'本次同步已受理',RUNNING:'正在同步通讯录',SUCCEEDED:'本次同步成功',FAILED:'本次同步失败'};
const active=(row:SyncRun|null|undefined)=>row?.status==='QUEUED'||row?.status==='RUNNING';
const denied=(error:unknown)=>error instanceof ApiError&&[401,403,404].includes(error.status);
const unavailable=<EmptyState title="当前账号无法管理通讯录" description="请联系管理员确认访问权限。"/>;

export function ReporterDirectory({principal}:{principal:Principal}){
  return <section className="workspace ds-page reporter-directory">
    <PageHeader title="报修人通讯录" icon={<BookUser/>} actions={<WorkbenchLink to="/">返回工作台</WorkbenchLink>}/>
    {principal.reporter_directory_sync_enabled&&principal.roles.includes('ADMIN')
      ?<SyncDashboard principal={principal}/>:unavailable}
  </section>;
}

function SyncDashboard({principal}:{principal:Principal}){
  const client=useQueryClient();
  const [lookup,setLookup]=useState<SyncLookup|null>(null);
  const sending=useRef<AbortController|null>(null);
  useEffect(()=>()=>sending.current?.abort(),[]);
  const key=['reporter-directory-sync',principal.principal_id,principal.authorization_revision,principal.login_ref];
  const post=useMutation({
    mutationKey:key,retry:false,gcTime:0,
    mutationFn:({command,signal}:{command:string;signal:AbortSignal})=>{
      if(!principal.csrf_token)throw new ApiError(403,'FORBIDDEN');
      return requestSync(command,principal.csrf_token,AbortSignal.any([signal,AbortSignal.timeout(15000)]));
    },
    onSuccess:(receipt,{signal})=>{if(!signal.aborted)setLookup({run_id:receipt.run_id});},
    onError:(error,{command,signal})=>{
      if(signal.aborted||denied(error))return;
      // Two consecutive lost replies have the same query key. Force a fresh
      // read even if the last check found no request.
      if(lookup&&'client_command_id' in lookup&&lookup.client_command_id===command){
        void client.invalidateQueries({queryKey:[...key,lookup],exact:true});
      }else setLookup({client_command_id:command});
    },
    onSettled:()=>{sending.current=null;},
  });
  const result=useQuery({
    queryKey:[...key,lookup],gcTime:0,retry:false,enabled:!denied(post.error),
    queryFn:({signal})=>readSync(AbortSignal.any([signal,AbortSignal.timeout(15000)]),lookup),
    placeholderData:prior=>prior?{...prior,tracked:null}:undefined,
    refetchInterval:query=>{
      const {data,error}=query.state;
      return !error&&(active(data?.tracked)||data?.history.some(active))?3000:error?false:60_000;
    },
  });
  const loading=useDelayedLoading(result.isPending);
  if(denied(result.error)||denied(post.error))return unavailable;
  const data=result.data,tracked=data?.tracked;
  const unresolved=lookup&&'client_command_id' in lookup&&!tracked?lookup.client_command_id:null;
  const running=active(tracked)||data?.history.some(active);
  const busy=post.isPending||running||result.isPlaceholderData;
  const csrf=principal.csrf_token;
  const refresh=()=>{void result.refetch({cancelRefetch:false});};
  const submit=()=>{
    if(!csrf||!data||busy||result.isError||sending.current)return;
    const controller=new AbortController();
    sending.current=controller;
    post.mutate({command:unresolved??crypto.randomUUID(),signal:controller.signal});
  };
  const current=data?.history[0];
  return <>
    <Toolbar>
      <span>每天 00:00 自动同步（服务器时间，北京时间）</span>
      <Button tone="ghost" data-action="refresh-directory" onPress={refresh} isDisabled={result.isFetching||post.isPending}>
        <RefreshCw aria-hidden="true"/>刷新状态
      </Button>
      <Button tone="primary" data-action="sync-directory" onPress={submit}
        isDisabled={busy||!csrf||!data||result.isError}>
        {post.isPending?'提交中…':unresolved?'重试原请求':'立即同步'}
      </Button>
    </Toolbar>
    {!csrf?<InlineAlert tone="neutral">当前只能查看同步记录。请重新登录后再发起同步。</InlineAlert>:null}
    {result.isError?<ErrorState title={unresolved?'尚未确认是否受理，请重试查询':lookup?'请求已受理，暂时无法读取最新结果':'暂时无法读取最新状态'} onRetry={refresh}/>:null}
    {loading.visible?<BlockSkeleton label="正在读取通讯录状态…" slow={loading.slow} onRetry={refresh}/>:null}
    {data&&!loading.visible?<div className="directory-report">
      <div role="status" aria-live="polite" className="directory-notice">
        {post.isPending?'正在提交同步请求…'
          :unresolved?'尚未确认是否受理。可刷新核对，或使用原请求重试。'
          :lookup&&!tracked?'本次同步已受理，正在核对运行结果…'
          :tracked?<RunStatus row={tracked} tracked/>:current?<RunStatus row={current}/>:'暂未同步'}
        {!data.last_success_at?<span>暂无可查目录，仍可手填报修人。</span>
          :current?.status==='FAILED'?<span>仍可检索上次成功的通讯录。</span>:null}
      </div>
      {data.delayed?<InlineAlert tone="warning">通讯录同步异常，已超过 24 小时未成功更新。仍在使用上次成功的通讯录。</InlineAlert>:null}
      <dl className="directory-summary">
        <div><dt>人员</dt><dd>{data.members} 人</dd></div>
        <div><dt>科室</dt><dd>{data.departments} 个</dd></div>
        <div><dt>上次同步成功</dt><dd>{data.last_success_at??'暂无'}</dd></div>
        <div><dt>下次定时同步</dt><dd>{data.next_scheduled_at}</dd></div>
      </dl>
      <h2>同步记录</h2>
      {data.history.length?<History rows={data.history}/>:<EmptyState size="compact" title="暂无同步记录"/>}
    </div>:null}
  </>;
}

function RunStatus({row,tracked=false}:{row:SyncRun;tracked?:boolean}){
  const Icon=row.status==='SUCCEEDED'?CheckCircle2:row.status==='FAILED'?CircleAlert:row.status==='QUEUED'?Clock3:RefreshCw;
  return <span className="directory-state" data-status={row.status}>
    <Icon aria-hidden="true"/><span>{(tracked?trackedLabels:labels)[row.status]}{row.error?<small>{row.error}</small>:null}</span>
  </span>;
}

function History({rows}:{rows:SyncRun[]}){
  const change=(row:SyncRun,n:number|null)=>n??(row.status==='SUCCEEDED'?'未记录':'—');
  return <DataTable><DataTable.ScrollContainer><DataTable.Content aria-label="同步记录">
    <DataTable.Header>
      <DataTable.Column isRowHeader>触发与操作人</DataTable.Column>
      <DataTable.Column className="ds-table-number">发起时间</DataTable.Column>
      <DataTable.Column className="ds-table-number">完成时间</DataTable.Column>
      <DataTable.Column className="ds-table-count">新增</DataTable.Column>
      <DataTable.Column className="ds-table-count">变更</DataTable.Column>
      <DataTable.Column className="ds-table-count">移除</DataTable.Column>
      <DataTable.Column>结果</DataTable.Column>
    </DataTable.Header>
    <DataTable.Body>{rows.map(row=><DataTable.Row key={row.run_id} id={row.run_id}>
      <DataTable.Cell>{row.manual?'手动同步':'定时同步'}<small>{row.manual?row.operator??'管理员':'系统'}</small></DataTable.Cell>
      <DataTable.Cell className="ds-table-number">{row.requested_at}
        {row.started_at&&row.started_at!==row.requested_at?<small>开始于 {row.started_at.slice(0,10)===row.requested_at.slice(0,10)?row.started_at.slice(11):row.started_at}</small>:null}
      </DataTable.Cell>
      <DataTable.Cell className="ds-table-number">{row.completed_at??'—'}</DataTable.Cell>
      <DataTable.Cell className="ds-table-count">{change(row,row.added)}</DataTable.Cell>
      <DataTable.Cell className="ds-table-count">{change(row,row.changed)}</DataTable.Cell>
      <DataTable.Cell className="ds-table-count">{change(row,row.removed)}</DataTable.Cell>
      <DataTable.Cell><RunStatus row={row}/></DataTable.Cell>
    </DataTable.Row>)}</DataTable.Body>
  </DataTable.Content></DataTable.ScrollContainer></DataTable>;
}
