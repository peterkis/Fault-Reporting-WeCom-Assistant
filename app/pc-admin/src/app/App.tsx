import {EmptyState} from '../design/components/EmptyState/EmptyState';
import {Component,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {Route,Routes,useLocation} from 'react-router';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button} from '../design/components/Button/Button';
import {Link as HLink} from '@heroui/react/link';
import {WorkbenchLink as Link} from './WorkbenchLink';
import {api} from '../api/client';
import {clearSessionAuthorization,enterScopeReadRoute,subscribeWorkbenchInvalidation} from './authorization';
import {useUiStore} from './ui-store';
import {desktopHost} from '../desktop/host';
import {useWorkbenchRealtime} from '../realtime/useRealtime';
import {useManualReportAuthority} from '../features/manual-report/use-manual-report-draft';
import {WorkbenchLoading} from './WorkbenchLoading';
import {useDelayedLoading} from '../design/hooks/useDelayedLoading';
import {ErrorState,readDiagnostics} from '../design/components/ErrorState/ErrorState';

// Preload in parallel with identity, but retain a shown startup skeleton until its own minimum settles.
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
function ExpiredDesktopSession(){
  const client=useQueryClient(),requested=useRef(false);
  useEffect(()=>{
    let active=true;
    // Mount after the old business view unmounts, so its beforeunload guards are released.
    void clearSessionAuthorization(client,undefined,401,'revoked').then(async()=>{
      if(!active||!desktopHost||useUiStore.getState().sessionError!==401)return;
      await desktopHost.updateContext({epoch:null,blocked:false,live:false,remindersAvailable:false});
      if(!active||requested.current||useUiStore.getState().sessionError!==401)return;
      requested.current=true;await desktopHost.requestLogin();
    }).catch(()=>{if(active)useUiStore.getState().closeSession('自动打开扫码登录未完成，请重新进入企业微信登录。');});
    return()=>{active=false;};
  },[client]);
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
// Run after the verified workbench and its query observers have committed.
function ScopePresentation({presented,children}:{presented:(()=>void)|undefined;children:ReactNode}){
  useEffect(()=>{presented?.();},[presented]);
  return children;
}
function Session(){const failure=useUiStore(s=>s.sessionError),closedNotice=useUiStore(s=>s.sessionClosedNotice),loginAfterLogout=useUiStore(s=>s.loginAfterLogout),reset=useUiStore(s=>s.reset);
  const client=useQueryClient();
  const route=useLocation();
  useLayoutEffect(()=>enterScopeReadRoute(client),[client,route.key]);
  useEffect(()=>subscribeWorkbenchInvalidation(client),[client]);
  const recovery=useUiStore(s=>s.scopeRecovery),generation=useUiStore(s=>s.projectionGeneration);
  const shielded=recovery?.phase==='checking'||recovery?.phase==='unavailable';
  const [navigationBlocked,setNavigationBlocked]=useState(false);
  const bootstrap=useQuery({queryKey:['session'],queryFn:({signal})=>api.bootstrap(signal),enabled:failure===null&&closedNotice===null});
  useEffect(()=>()=>{const state=useUiStore.getState().scopeRecovery;if(state?.phase==='verified')state.presented();},[]);
  const workbench=useWorkbenchModule();
  const startup=useDelayedLoading(bootstrap.isPending||!workbench.module&&!workbench.failed);
  const realtime=useWorkbenchRealtime(!shielded&&failure===null&&closedNotice===null?bootstrap.data:undefined);
  useManualReportAuthority(!shielded&&failure===null&&closedNotice===null?bootstrap.data:undefined);
  if(closedNotice&&loginAfterLogout)return <LoggedOutLogin/>;
  if(closedNotice)return <div className="entry-state"><h1>医小修工作台</h1><Message title="当前登录已结束" text={closedNotice} retry={reset}/><HLink href="/workbench/desktop">重新扫码登录</HLink></div>;
  if(desktopHost&&failure===401)return <ExpiredDesktopSession/>;
  if(failure)return <div className="entry-state"><h1>医小修工作台</h1><Message title={failure===401?'登录已过期':'无法查看工作台'} text={failure===401?'会话已失效，请重新进入工作台。':'当前账号无法查看工作台。'} retry={reset}/><HLink href="/workbench/desktop">重新扫码登录</HLink></div>;
  if(recovery?.phase==='unavailable')return <Message title="暂时无法核验工作台权限" text="连接恢复后可重新读取，已保存的草稿和待核对操作会保留。" retry={recovery.retry}/>;
  if(shielded)return <WorkbenchLoading/>;
  if(bootstrap.isPending||!workbench.module&&!workbench.failed||startup.visible)return startup.visible?<WorkbenchLoading slow={startup.slow} onRetry={()=>{void bootstrap.refetch();}}/>:null;
  if(bootstrap.isError&&!bootstrap.data||workbench.failed)return <div className="entry-state"><ErrorState size="page" heading="h1" title="工作台没有打开" onRetry={()=>{if(workbench.failed)location.reload();else void bootstrap.refetch();}} diagnostics={readDiagnostics(bootstrap.error,bootstrap.errorUpdatedAt)}/><HLink href="/workbench/desktop">重新扫码登录</HLink></div>;
  const WorkbenchPage=workbench.module?.WorkbenchPage;
  return WorkbenchPage?<ScopePresentation key={generation} presented={recovery?.phase==='verified'?recovery.presented:undefined}><WorkbenchLoadBoundary><WorkbenchPage principal={bootstrap.data} realtime={realtime} navigationBlocked={navigationBlocked} setNavigationBlocked={setNavigationBlocked}/></WorkbenchLoadBoundary></ScopePresentation>:null;
}
export function App(){return <Routes><Route path="/" element={<Session/>}/><Route path="items/:kind/:id" element={<Session/>}/><Route path="settings/source-groups" element={<Session/>}/><Route path="reports/new" element={<Session/>}/><Route path="notification-exceptions" element={<Session/>}/><Route path="conversations" element={<Session/>}/><Route path="conversations/:sessionId" element={<Session/>}/><Route path="incidents/candidates" element={<Session/>}/><Route path="incidents/candidates/:id" element={<Session/>}/><Route path="incidents/:id" element={<Session/>}/><Route path="*" element={<div className="entry-state"><Message title="这个页面不存在" text="返回工作台继续处理。"/><Link to="/">返回工作台</Link></div>}/></Routes>;}
