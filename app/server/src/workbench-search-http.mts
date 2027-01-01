import {WorkbenchSearchLimit} from './workbench-search-admission.mjs';
import type {WorkbenchSearchRequest} from '../../../contracts/workbench_search_contracts.js';
import type {WorkbenchHttpOptions} from './p2-006-workbench-http.mjs';
import type {WorkbenchSearchPort} from './workbench-search-port.mjs';
import {parseSearchRequest,parseSearchBody,SearchInputError} from '../../../shared/workbench-search-contracts.mjs';
import {validateWorkbenchReadRequest,workbenchReadPosts} from './p2-006-workbench-http.mjs';
import {failP2016} from './p2-016-domain-contracts.mjs';
import {isNonProxyInstance} from './platform/transient-storage-failure.mjs';
type Context=Parameters<NonNullable<WorkbenchHttpOptions['authenticatedHandler']>>[0];
export function createWorkbenchSearchHttp(search:WorkbenchSearchPort,enabled=false){
 return async({request,response,url,authContext,json,readJson}:Context)=>{
  if(url.pathname!==workbenchReadPosts.search)return false;
  if(!enabled||(request.method!=='GET'&&request.method!=='POST'))failP2016('NOT_FOUND',404);
  let input:WorkbenchSearchRequest;
  if(request.method==='POST'){
   if(url.search)failP2016();validateWorkbenchReadRequest(request,authContext);
   const body=await readJson(request);
   try{input=parseSearchBody(body);}catch(error){failP2016(isNonProxyInstance(error,SearchInputError)?error.code:'INPUT_INVALID');}
  }else{
   try{decodeURIComponent(url.search.replace(/\+/gu,' '));input=parseSearchRequest(url.searchParams);}catch(error){failP2016(isNonProxyInstance(error,SearchInputError)?error.code:'INPUT_INVALID');}
  }
  const controller=new AbortController(),signal=controller.signal;
  const cancel=()=>controller.abort();
  if(request.aborted||response.destroyed||response.writableEnded)return true;
  response.once('close',cancel);request.once('aborted',cancel);
  try{
   const page=await search.search({authContext,request:input,signal,
    ...(request.headers['x-workbench-reporter-sex']==='true'?{includeReporterSex:true}:{})});
   if(!signal.aborted&&!response.destroyed)json(response,200,page);
  }catch(error){
   if(signal.aborted||response.destroyed)return true;
   if(!isNonProxyInstance(error,WorkbenchSearchLimit))throw error;
   response.setHeader('Retry-After',String(error.retrySeconds));
   json(response,429,{error:{code:error.code,retryable:true}});
  }finally{
   response.off('close',cancel);request.off('aborted',cancel);
  }
  return true;
 };
}
