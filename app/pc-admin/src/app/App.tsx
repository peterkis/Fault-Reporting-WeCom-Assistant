import {useWorkbenchTextTips} from '../design/components/Tooltip/Tooltip';
import {EmptyState} from '../design/components/EmptyState/EmptyState';
import {Component,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {Route,Routes} from 'react-router';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button} from '../design/components/Button/Button';
import {Link as HLink} from '@heroui/react/link';
import {WorkbenchLink as Link} from './WorkbenchLink';
import {api} from '../api/client';
import {listenForSessionEnd,waitForExpiredSessionCleanup} from './authorization';
import {useUiStore} from './ui-store';
import {desktopHost} from '../desktop/host';
import {useWorkbenchRealtime} from '../realtime/useRealtime';
import {useManualReceiptRecovery} from '../features/manual-report/manual-receipt-checks';
import {useManualReportAuthority} from '../features/manual-report/use-manual-report-draft';
import {WorkbenchLoading} from './WorkbenchLoading';
import {useDelayedLoading} from '../design/hooks/useDelayedLoading';
import {ErrorState,readDiagnostics} from '../design/components/ErrorState/ErrorState';

// Preload in parallel with identity, but retain a visible startup spinner until its own minimum settles.
let loadedWorkbench:typeof import('./Workbench')|undefined;
const workbenchModule=import('./Workbench').then(module=>{loadedWorkbench=module;return module;});
void workbenchModule.catch(()=>{});
function useWorkbenchModule(){
  const [module,setModule]=useState(()=>loadedWorkbench),[failed,setFailed]=useState(false);
  useEffect(()=>{let active=true;void workbenchModule.then(ready=>{if(active)setModule(ready);},()=>{if(active)setFailed(true);});return()=>{active=false;};},[]);
  return {module,failed};
}
function Message({title,text,retry}:{title:string;text:string;retry?:()=>void}){
  return <EmptyState size="page" title={title} description={text} {...(retry?{action:<Button tone="secondary" onPress={retry}>重新读取</Button>}:{})}/>;
}
class WorkbenchLoadBoundary extends Component<{children:ReactNode},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<div className="entry-state"><ErrorState size="page" heading="h1" title="工作台没有打开" onRetry={()=>location.reload()} diagnostics={readDiagnostics(null,Date.now())}/></div>:this.props.children;}
}
function ExpiredSession(){
  const requested=useRef(false);
  useEffect(()=>{
    let active=true;
    // Mount after the old business view unmounts, so its beforeunload guards are released.
    const openLogin=()=>{
      // Background tabs share one login-intent cookie. Don't replace the visible QR.
      if(!desktopHost&&document.hidden)return;
      if(!active||requested.current||useUiStore.getState().sessionError!==401)return;
      requested.current=true;
      if(desktopHost)return desktopHost.requestLogin();
      location.replace('/workbench/desktop/embedded');
    };
    void waitForExpiredSessionCleanup().then(async()=>{
      if(!active||useUiStore.getState().sessionError!==401)return;
      if(desktopHost)await desktopHost.updateContext({epoch:null,blocked:false,live:false,remindersAvailable:false});
      if(!active)return;
      if(!desktopHost)document.addEventListener('visibilitychange',openLogin);
      await openLogin();
    }).catch(()=>{if(active)useUiStore.getState().closeSession('自动打开扫码登录未完成，请重新进入企业微信登录。');});
    return()=>{active=false;document.removeEventListener('visibilitychange',openLogin);};
  },[]);
  return <div className="entry-state" role="status">正在打开企业微信扫码登录…</div>;
}
function LoggedOutLogin(){
  const requested=useRef(false);
  useEffect(()=>{
    let active=true;
    void (async()=>{
      if(desktopHost)await desktopHost.updateContext({epoch:null,blocked:false,live:false,remindersAvailable:false});
      if(!active||requested.current||!useUiStore.getState().loginAfterLogout)return;
      requested.current=true;
      if(desktopHost)await desktopHost.requestLogin();else location.replace('/workbench/desktop');
    })().catch(()=>{if(active)useUiStore.getState().closeSession('扫码登录暂未打开，请重新进入。');});
    return()=>{active=false;};
  },[]);
  return <div className="entry-state" role="status">正在打开企业微信扫码登录…</div>;
}
function Session(){const failure=useUiStore(s=>s.sessionError),closedNotice=useUiStore(s=>s.sessionClosedNotice),loginAfterLogout=useUiStore(s=>s.loginAfterLogout),reset=useUiStore(s=>s.reset);
  const [navigationBlocked,setNavigationBlocked]=useState(false);
  const clockOffset=useRef(0);
  const bootstrap=useQuery({queryKey:['session'],queryFn:({signal})=>api.bootstrap(signal,at=>{clockOffset.current=at-Date.now();}),enabled:failure===null&&closedNotice===null});
  const ref=bootstrap.data?.login_ref,client=useQueryClient();
  useEffect(()=>listenForSessionEnd(client,ref),[client,ref]);
  const expires=bootstrap.data?.expires_epoch_ms;
  useEffect(()=>{
    if(!ref||!expires||failure||closedNotice)return;
    // Even without SSE or user activity, check once at the server deadline.
    // Only the server can reject the login. A clock change must never purge drafts.
    const due=Number(expires)-clockOffset.current;
    const delay=Math.min(86_400_000,Math.max(1000,due-Date.now()));
    let checking=false;
    const check=()=>{
      if(checking)return;
      checking=true;
      // A transient outage at the deadline can be retried on reconnect or resume.
      void client.refetchQueries({queryKey:['session'],exact:true,type:'active'},{cancelRefetch:false}).finally(()=>{checking=false;});
    };
    const resume=()=>{if(!document.hidden&&Date.now()>=due)check();};
    const timer=window.setTimeout(check,delay);
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('pageshow',resume);
    window.addEventListener('online',resume);
    return()=>{
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('pageshow',resume);
      window.removeEventListener('online',resume);
    };
  },[client,ref,expires,bootstrap.dataUpdatedAt,failure,closedNotice]);
  const workbench=useWorkbenchModule();
  const startup=useDelayedLoading(bootstrap.isPending||!workbench.module&&!workbench.failed);
  const realtime=useWorkbenchRealtime(failure===null&&closedNotice===null?bootstrap.data:undefined);
  useManualReceiptRecovery(failure===null&&closedNotice===null?bootstrap.data:undefined);
  useManualReportAuthority(failure===null&&closedNotice===null?bootstrap.data:undefined);
  if(closedNotice&&loginAfterLogout)return <LoggedOutLogin/>;
  if(closedNotice)return <div className="entry-state"><h1>医小修工作台</h1><Message title="当前登录已结束" text={closedNotice} retry={reset}/><HLink href="/workbench/desktop">重新扫码登录</HLink></div>;
  if(failure===401&&(desktopHost||document.querySelector('meta[name="workbench-login"][content="embedded"]')))return <ExpiredSession/>;
  if(failure)return <div className="entry-state"><h1>医小修工作台</h1><Message title={failure===401?'登录已过期':'无法查看工作台'} text={failure===401?'会话已失效，请重新进入工作台。':'当前账号无法查看工作台。'} retry={reset}/><HLink href="/workbench/desktop">重新扫码登录</HLink></div>;
  if(bootstrap.isPending||!workbench.module&&!workbench.failed||startup.visible)return startup.visible?<WorkbenchLoading slow={startup.slow} onRetry={()=>{void bootstrap.refetch();}}/>:null;
  if(bootstrap.isError&&!bootstrap.data||workbench.failed)return <div className="entry-state"><ErrorState size="page" heading="h1" title="工作台没有打开" onRetry={()=>{if(workbench.failed)location.reload();else void bootstrap.refetch();}} diagnostics={readDiagnostics(bootstrap.error,bootstrap.errorUpdatedAt)}/><HLink href="/workbench/desktop">重新扫码登录</HLink></div>;
  const WorkbenchPage=workbench.module?.WorkbenchPage;
  return WorkbenchPage?<WorkbenchLoadBoundary><WorkbenchPage principal={bootstrap.data} realtime={realtime} navigationBlocked={navigationBlocked} setNavigationBlocked={setNavigationBlocked}/></WorkbenchLoadBoundary>:null;
}
export function App(){
  useWorkbenchTextTips();
  return <Routes><Route path="/" element={<Session/>}/><Route path="items/:kind/:id" element={<Session/>}/><Route path="settings/reporter-directory" element={<Session/>}/><Route path="settings/staff" element={<Session/>}/><Route path="settings/source-groups" element={<Session/>}/><Route path="reports/new" element={<Session/>}/><Route path="notification-exceptions" element={<Session/>}/><Route path="conversations" element={<Session/>}/><Route path="conversations/:sessionId" element={<Session/>}/><Route path="incidents/candidates" element={<Session/>}/><Route path="incidents/candidates/:id" element={<Session/>}/><Route path="incidents/:id" element={<Session/>}/><Route path="*" element={<div className="entry-state"><Message title="这个页面不存在" text="返回工作台继续处理。"/><Link to="/">返回工作台</Link></div>}/></Routes>;}
