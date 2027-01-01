import type {createWorkbenchReminders} from './workbench-reminders.mjs';
import type {createWorkbenchFollow} from './workbench-follow.mjs';
import {followCommand} from './workbench-follow.mjs';
import type { WorkbenchHttpOptions } from './p2-006-workbench-http.mjs';
import type { createWeb01WorkbenchQuery } from './web01-workbench-query.mjs';
import { failP2016 } from './p2-016-domain-contracts.mjs';
import type {createWorkbenchSourceGroups} from './workbench-source-groups.mjs';
import {sourceGroupNameCommand} from './workbench-source-groups.mjs';
type Context=Parameters<NonNullable<WorkbenchHttpOptions['authenticatedHandler']>>[0];
export function createWeb01WorkbenchHttp(query: ReturnType<typeof createWeb01WorkbenchQuery>,sourceGroups:ReturnType<typeof createWorkbenchSourceGroups>|null=null,workbenchFollowEnabled=false,follow:ReturnType<typeof createWorkbenchFollow>|null=null,reminders:ReturnType<typeof createWorkbenchReminders>|null=null,
  registeredMedia?:ReturnType<typeof import('./workbench-attachments.mjs').createWorkbenchAttachments>['forDetail']) {
  return async({request,response,url,authContext,json,readJson,validateWriteRequest}: Context)=>{
    if(url.pathname==='/api/workbench/service-catalog'){
      if(request.method!=='GET')failP2016('NOT_FOUND',404);
      if(url.searchParams.size||request.headers['transfer-encoding']||Number(request.headers['content-length']??0)>0)failP2016();
      json(response,200,await query.serviceCatalog(authContext));return true;
    }
    if(url.pathname==='/api/workbench/reminders'){
      if(!reminders)failP2016('DISABLED',503);
      if(request.method!=='GET')failP2016('NOT_FOUND',404);
      json(response,200,await reminders.page({authContext,parameters:url.searchParams}));return true;
    }
    if(url.pathname==='/api/workbench/source-groups'||url.pathname.startsWith('/api/workbench/source-groups/')){
      if(!sourceGroups)failP2016('DISABLED',503);
      if(request.method==='GET'&&url.pathname==='/api/workbench/source-groups'){
        if([...url.searchParams.keys()].some(k=>!['cursor','limit','q'].includes(k))||['cursor','limit','q'].some(k=>url.searchParams.getAll(k).length>1))failP2016();
        json(response,200,await sourceGroups.list({authContext,cursor:url.searchParams.get('cursor'),limit:url.searchParams.get('limit'),q:url.searchParams.get('q')}));return true;
      }
      const name=/^\/api\/workbench\/source-groups\/([a-f0-9]{64})\/name$/u.exec(url.pathname);
      if(request.method==='POST'&&name){
        if(url.searchParams.size)failP2016();
        const body=await readJson(request),command=sourceGroupNameCommand(body);
        validateWriteRequest(request,authContext,body,{sessionMutation:false});
        if(request.headers['if-match']!=='"'+command.expected_row_version+'"')failP2016('VERSION_CONFLICT',409);
        json(response,200,await sourceGroups.save({authContext,ref:name[1],body:command}));return true;
      }
      failP2016('NOT_FOUND',404);
    }
    if(!url.pathname.startsWith('/api/workbench/board')&&!url.pathname.startsWith('/api/workbench/items/'))return false;
    const followRoute=/^\/api\/workbench\/items\/(ticket|review|intake)\/([0-9a-f-]{36})\/follow(?:\/commands\/([0-9a-f-]{36}))?$/iu.exec(url.pathname);
    if(followRoute){
      if(!workbenchFollowEnabled||!follow)failP2016('NOT_FOUND',404);if(url.searchParams.size)failP2016();
      const kind=followRoute[1],id=followRoute[2];if(!kind||!id)failP2016();
      if(request.method==='GET'&&followRoute[3]){json(response,200,await follow.receipt({authContext,kind,id,commandId:followRoute[3]}));return true;}
      if(request.method!=='POST'||followRoute[3])failP2016('NOT_FOUND',404);
      const raw=await readJson(request),body=followCommand(raw);validateWriteRequest(request,authContext,raw,{sessionMutation:false});
      if(request.headers['if-match']!=='"'+body.expected_follow_version+'"')failP2016('VERSION_CONFLICT',409);
      json(response,200,await follow.save({authContext,kind,id,body}));return true;
    }
    if(request.method!=='GET')failP2016('NOT_FOUND',404);
    const allowed=url.pathname==='/api/workbench/board'?['column','range','handled_from','handled_to','cursor','limit',...(workbenchFollowEnabled?['scope']:[])]:['cursor','limit','include_reporter_sex'];
    if([...url.searchParams.keys()].some(k=>!allowed.includes(k))||allowed.some(k=>url.searchParams.getAll(k).length>1))failP2016();
    const cursor=url.searchParams.get('cursor'),limit=url.searchParams.get('limit');
    const displaySex=request.headers['x-workbench-reporter-sex']==='true';
    if(url.pathname==='/api/workbench/board'){
      const scope=url.searchParams.get('scope');
      if(scope!==null&&scope!=='team'&&scope!=='related')failP2016();
      json(response,200,await query.list({authContext,column:url.searchParams.get('column'),range:url.searchParams.get('range'),handledFrom:url.searchParams.get('handled_from'),handledTo:url.searchParams.get('handled_to'),...(workbenchFollowEnabled?{scope}:{}),cursor,limit,...(displaySex?{includeReporterSex:true}:{})}));return true;
    }
    const match=/^\/api\/workbench\/items\/(ticket|review|intake)\/([0-9a-f-]{36})$/iu.exec(url.pathname);
    if(!match||!match[1])failP2016('NOT_FOUND',404);
    const sex=url.searchParams.get('include_reporter_sex');
    if(sex!==null&&(match[1]!=='ticket'||!['true','false'].includes(sex)))failP2016();
    const detail=await query.detail({authContext,kind:match[1],id:match[2],cursor,limit,...(sex==='true'||(sex===null&&displaySex)?{includeReporterSex:true}:{})});
    if(!cursor&&registeredMedia&&request.headers['x-workbench-materials']==='inline'){
      if(request.headers['sec-fetch-site']==='cross-site'||request.headers.origin&&request.headers.origin!==url.origin)failP2016('FORBIDDEN',403);
      const page=await registeredMedia(authContext,detail.item.kind,detail.item.id);
      if(page){
        // A manifest read may outlive a routing or authorization change.
        const current=await query.authorizedIdentity(authContext,match[1],match[2]);
        if(current.kind!==detail.item.kind||current.id!==detail.item.id||current.intake_id!==detail.item.intake_id)failP2016('NOT_FOUND',404);
        json(response,200,{...detail,registered_media:page});return true;
      }
    }
    json(response,200,detail);return true;
  };
}
