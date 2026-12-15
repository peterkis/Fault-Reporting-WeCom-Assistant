import './design/fonts.css';
import './design/foundation.css';
import {I18nProvider} from 'react-aria-components/I18nProvider';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router';
import {MutationCache,QueryCache,QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {ApiError,ConfirmedClaimRejection,registerLoginCheck} from './api/client';
import type {Principal} from './api/client';
import {clearSessionView,clearSessionAuthorization,clearItemAuthorization,clearReviewAuthorization,clearTicketUnassignView} from './app/authorization';
import {attachmentParentDenied} from './features/attachments/client';
import {clearSourceGroupAuthorization} from './features/source-groups/authority';
import {App} from './app/App';
import {installNavigationGuard} from './app/navigation-guard.mjs';
import {WorkbenchToasts} from './app/ToastFeedback';
import './style.css';
import './app/heroui-workbench.css';
import {initMotionPreferences} from './design/motion/tokens';
import './design/motion/controls.css';
import './design/components/Popover/details-popover.css';
initMotionPreferences();
if(import.meta.env.DEV)void import('./design/motion/debug').then(module=>module.installMotionDebug());
const scopeReadFamilies=new Set(['board','detail','workbench-service-catalog']);
const scopeRereadMeta=Object.freeze({});
let client:QueryClient;
const sessionPrincipal=()=>client.getQueryData<Principal>(['session'])?.principal_id;
client=new QueryClient({queryCache:new QueryCache({onError(error,query){
  if(query.queryKey[0]!=='session'&&typeof query.queryKey[1]==='string'&&query.queryKey[1]!==sessionPrincipal())return;
  if(scopeReadFamilies.has(String(query.queryKey[0]))&&error instanceof ApiError&&
    error.status===403&&error.code==='P2_016_SCOPE_SNAPSHOT_CHANGED'){
    // ADR-0063 and admin-workbench-architecture §4: keep retry:false. Start a fresh first
    // page, without a rejected cursor or cached cards, once per rejected read.
    query.setState({data:undefined,dataUpdatedAt:0});
    if(query.state.fetchMeta!==scopeRereadMeta){
      void query.fetch(undefined,{meta:scopeRereadMeta}).catch(()=>{/* QueryCache handles the result. */});
    }
    return;
  }
  if(error instanceof ApiError&&error.status===401)void clearSessionAuthorization(client,sessionPrincipal(),401,'revoked');
  else if(error instanceof ApiError&&error.status===403&&['session','board','conversations','workbench-service-catalog'].includes(String(query.queryKey[0])))void clearSessionAuthorization(client,sessionPrincipal(),403,'revoked');
  else if(error instanceof ApiError&&[403,404].includes(error.status)){
    if(query.queryKey[0]==='source-groups')void clearSourceGroupAuthorization(client,query.queryKey[1],error);
    else if(query.queryKey[0]==='ticket-unassign-targets')void clearTicketUnassignView(client,query.queryKey[1],query.queryKey[2],error);
    else if(['conversation-view','conversation-eligible'].includes(String(query.queryKey[0])))void clearItemAuthorization(client,query.queryKey[1],'conversation',query.queryKey[2],error);
    else if(query.queryKey[0]==='item-conversations')void clearItemAuthorization(client,query.queryKey[1],query.queryKey[2],query.queryKey[3],error);
    else if(['ticket-assignment-history','ticket-command-context','ticket-related-conversations'].includes(String(query.queryKey[0])))void clearItemAuthorization(client,query.queryKey[1],'ticket',query.queryKey[2],error);
    else if(query.queryKey[0]==='manual-review'&&typeof query.queryKey[1]==='string'&&typeof query.queryKey[3]==='string'&&typeof query.queryKey[4]==='string'&&(query.queryKey[2]==='ticket'||query.queryKey[2]==='review'||query.queryKey[2]==='intake'))void clearReviewAuthorization(client,query.queryKey[1],query.queryKey[4],{kind:query.queryKey[2],id:query.queryKey[3]},error);
    else if(query.queryKey[0]==='actor-avatar'||query.queryKey[0]==='reporter-profile'||query.queryKey[0]==='reporter-contact'||query.queryKey[0]==='web-report'||query.queryKey[0]==='detail'||(query.queryKey[0]==='attachments'&&attachmentParentDenied(error)))void clearItemAuthorization(client,query.queryKey[1],query.queryKey[2],query.queryKey[3],error);
    else {void client.cancelQueries({queryKey:query.queryKey,exact:true});query.setState({data:undefined,dataUpdatedAt:0});if(query.queryKey[0]==='detail')void client.invalidateQueries({queryKey:['board',query.queryKey[1]],refetchType:'active'});}
  }
}}),mutationCache:new MutationCache({onError(error,_variables,_context,mutation){
  if(mutation.options.mutationKey?.[0]==='session-logout')return; // The mutation captures the initiating login.
  const principal=mutation.options.mutationKey?.[1];if(typeof principal==='string'&&principal!==sessionPrincipal())return;
  if(error instanceof ApiError&&error.status===401)return clearSessionAuthorization(client,sessionPrincipal(),401,'revoked');
  else if(error instanceof ApiError&&!(error instanceof ConfirmedClaimRejection)&&[403,404].includes(error.status)&&mutation.options.mutationKey&&['ticket-internal-note','ticket-self-handling','ticket-completion'].includes(String(mutation.options.mutationKey[0])))return clearItemAuthorization(client,mutation.options.mutationKey[1],'ticket',mutation.options.mutationKey[2],error);
  else if(error instanceof ApiError&&[403,404].includes(error.status)&&mutation.options.mutationKey?.[0]==='manual-review-command'){
    const key=mutation.options.mutationKey;if(typeof key[1]==='string'&&typeof key[3]==='string'&&typeof key[4]==='string'&&(key[2]==='ticket'||key[2]==='review'||key[2]==='intake'))return clearReviewAuthorization(client,key[1],key[4],{kind:key[2],id:key[3]},error);
  }
  else if(attachmentParentDenied(error)&&mutation.options.mutationKey?.[0]==='attachment-download')return clearItemAuthorization(client,mutation.options.mutationKey[1],mutation.options.mutationKey[2],mutation.options.mutationKey[3],error);
  else if(error instanceof ApiError&&[403,404].includes(error.status)&&mutation.options.mutationKey?.[0]==='source-group-name')return clearSourceGroupAuthorization(client,mutation.options.mutationKey[1],error);
}}),defaultOptions:{queries:{networkMode:'always',retry:false,staleTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false},mutations:{networkMode:'always',retry:false}}});
registerLoginCheck(fresh=>{
  const current=client.getQueryData<Principal>(['session']);
  if(current?.login_ref&&current.principal_id===fresh.principal_id&&current.login_ref!==fresh.login_ref){
    // Never replay the previous login's pending actions under a replacement Cookie.
    clearSessionView(client,undefined,'登录已切换，请重新进入工作台。');
    throw new DOMException('LOGIN_CHANGED','AbortError');
  }
});
const root=document.getElementById('root');if(!root)throw new Error('WORKBENCH_ROOT_MISSING');
installNavigationGuard(window);
createRoot(root).render(<StrictMode><I18nProvider locale="zh-CN"><QueryClientProvider client={client}><BrowserRouter basename="/workbench/app"><WorkbenchToasts/><App/></BrowserRouter></QueryClientProvider></I18nProvider></StrictMode>);
