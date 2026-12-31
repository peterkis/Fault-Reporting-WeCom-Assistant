import {WorkbenchError} from './platform/workbench-error.mjs';
import {isNonProxyInstance} from './platform/transient-storage-failure.mjs';
import type {IncomingMessage,ServerResponse,OutgoingHttpHeaders} from 'node:http';
import type {EnabledWeComOAuth} from './p2-g2-wecom-web-oauth.mjs';
import type {OAuthHttpHandler} from './p2-g2-wecom-oauth-http.mjs';
import type {readonlyVerificationEntry} from './p2-g2-readonly-verification-entry.mjs';
import type {ReporterTimeline} from './p2-016-reporter-timeline.mjs';
import type {createYxxMemberAuthorizer} from './p2-g2-yixiaoxiu-authorizer.mjs';
import type {createBotReporterFeedback} from './bot-reporter-feedback.mjs';
import type {BotReporterFeedbackInput} from '../../../contracts/bot_reporter_feedback_contracts.js';
export interface YxxMemberHttpOptions {oauth:EnabledWeComOAuth;oauthHttp:OAuthHttpHandler;verification?:ReturnType<typeof readonlyVerificationEntry>|undefined;timeline:ReporterTimeline;authorizer:ReturnType<typeof createYxxMemberAuthorizer>;publicOrigin:string;feedback?:ReturnType<typeof createBotReporterFeedback>|null}
import {textHashP2016} from './p2-016-domain-contracts.mjs';
import {beginWeComOAuth,readWeComCookie,sessionName,logoutWeComBrowser} from './p2-g2-wecom-oauth-http.mjs';
import {WeComOAuthError} from './p2-g2-wecom-web-oauth.mjs';
import {YxxEntryError,failYxx,exactYxx} from './p2-g2-yixiaoxiu-contract.mjs';
import {BotReporterFeedbackError} from './bot-reporter-feedback.mjs';
import {parseYxxFeedbackInput} from './yxx-self-service-feedback.mjs';
import {readYxxJsonBody} from './yxx-self-service-native-http.mjs';
import {createYxxH5Static} from './yxx-h5-static.mjs';

const root='/wecom/yixiaoxiu/';
const headers=Object.freeze({'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
  'content-security-policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; connect-src 'self'"});
function json(response:ServerResponse,status:number,body:unknown,extra:OutgoingHttpHeaders={}){response.writeHead(status,{'content-type':'application/json; charset=utf-8',...extra});response.end(status===304?undefined:JSON.stringify(body));}
async function body(request:IncomingMessage):Promise<unknown>{
  if(((request.headers['content-type']??'').split(';')[0] as string).trim()!=='application/json')failYxx('INPUT_INVALID');
  const chunks:Buffer[]=[];let size=0;for await(const chunk of request as AsyncIterable<Buffer>){size+=chunk.length;if(size>2048)failYxx('INPUT_INVALID');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{failYxx('INPUT_INVALID');}
}
export function createYxxMemberHttp({oauth,oauthHttp,verification,timeline,authorizer,publicOrigin,feedback=null}:YxxMemberHttpOptions){
  const origin=new URL(publicOrigin);
  if(origin.protocol!=='https:'||origin.origin!==publicOrigin)failYxx('CONFIG_INVALID');
  const presentation=createYxxH5Static({enabled:true,reporter:{identityMode:'MEMBER_REQUIRED',feedback:feedback!==null}});
  let closed=false;
  const handler:OAuthHttpHandler=async({request,response,url:inputUrl})=>{
    if(!inputUrl.pathname.startsWith(root)&&!inputUrl.pathname.startsWith('/api/reporter')&&!inputUrl.pathname.startsWith('/reporter'))return false;
    for(const [key,value] of Object.entries(headers))response.setHeader(key,value);
    try{
      if(closed)failYxx('UNAVAILABLE');
      if(request.headers.host!==origin.host)failYxx('ORIGIN_INVALID');
      if(typeof request.url!=='string'||!request.url.startsWith('/')||request.url.startsWith('//')||Buffer.byteLength(request.url)>2048)failYxx('INPUT_INVALID');
      const url=new URL(request.url,publicOrigin),path=url.pathname;
      if(url.origin!==publicOrigin)failYxx('ORIGIN_INVALID');
      if(request.url.split('?')[0]!==path)failYxx('INPUT_INVALID');
      const api=path.startsWith('/api/reporter');
      if((request.method==='POST'||api)&&(request.headers.origin&&request.headers.origin!==publicOrigin||request.headers['sec-fetch-site']==='cross-site'))failYxx('ORIGIN_INVALID');
      if(request.method==='POST'&&request.headers.origin!==publicOrigin)failYxx('ORIGIN_INVALID');
      if(request.method==='GET'&&await presentation.asset(url,response))return true;
      const feedbackRoute=/^\/api\/reporter\/tickets\/([A-Za-z0-9_-]{32})\/feedback(?:\/commands\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}))?$/iu.exec(path);
      if(path==='/api/reporter/feedback/bootstrap'||path==='/api/reporter/feedback/recovery'||feedbackRoute){
        if(!feedback)throw new BotReporterFeedbackError('BOT_FEEDBACK_FORBIDDEN',403);
        if(url.search)failYxx('INPUT_INVALID');
        const token=readWeComCookie(request,sessionName);
        if(request.method==='GET'){
          if(request.headers['transfer-encoding']!==undefined||request.headers['content-length']!==undefined&&request.headers['content-length']!=='0')failYxx('INPUT_INVALID');
          const result=path==='/api/reporter/feedback/recovery'?feedback.recovery(token):path==='/api/reporter/feedback/bootstrap'?feedback.bootstrap(token):feedbackRoute?.[2]
            ?await feedback.receipt({sessionToken:token,publicRef:feedbackRoute[1],commandId:feedbackRoute[2]}):null;
          if(!result)failYxx('INPUT_INVALID');authorizer.authenticate(token);json(response,200,result);return true;
        }
        if(request.method!=='POST'||!feedbackRoute||feedbackRoute[2])failYxx('INPUT_INVALID');
        feedback.assertCsrf(token,request.headers['x-csrf-token']);
        let value:BotReporterFeedbackInput;try{value=parseYxxFeedbackInput(await readYxxJsonBody(request,2048));}catch{failYxx('INPUT_INVALID');}
        if(request.headers['idempotency-key']!==value.client_command_id||request.headers['if-match']!=='"'+value.expected_ticket_version+'"')failYxx('INPUT_INVALID');
        const result=await feedback.accept({sessionToken:token,publicRef:feedbackRoute[1],input:value});
        authorizer.authenticate(token);json(response,200,result);return true;
      }
      if(request.method==='POST'&&(path==='/api/reporter/logout'||path===root+'logout')){
        if(url.search)failYxx('INPUT_INVALID');exactYxx(await body(request),[]);
        const clear=logoutWeComBrowser({request,oauth});verification?.sweep();json(response,200,{logged_out:true},{'set-cookie':clear});return true;
      }
      if(path==='/api/reporter/access/exchange')failYxx('LEGACY_EXCHANGE_DISABLED');
      if(request.method==='GET'&&(path==='/api/reporter/member/session'||verification&&path==='/api/reporter/bootstrap')){
        if(url.search)failYxx('INPUT_INVALID');authorizer.authenticateReader(readWeComCookie(request,sessionName));
        json(response,200,{identity_mode:'MEMBER_REQUIRED',authenticated:true,read_only:true});return true;
      }
      if(await verification?.handle(request,response,url,body,json,presentation.page))return true;
      if(path.startsWith('/reporter/')||path.startsWith(root+'continue/'))failYxx('NOT_FOUND');
      const page=/^\/wecom\/yixiaoxiu\/tickets\/([A-Za-z0-9_-]{32})$/u.exec(path);
      if(request.method==='GET'&&page){
        if(url.search)failYxx('INPUT_INVALID');
        try{oauth.authenticate(readWeComCookie(request,sessionName));}catch(error){if(!(error instanceof WeComOAuthError))throw error;beginWeComOAuth({request,response,oauth,returnPath:path});return true;}
        await presentation.page(response);return true;
      }

      const ticket=/^\/api\/reporter\/tickets\/([A-Za-z0-9_-]{32})(\/timeline)?$/u.exec(path);
      if(request.method==='GET'&&ticket){
        const allowed=ticket[2]?['cursor','limit']:[];
        if([...url.searchParams.keys()].some(k=>!allowed.includes(k)||url.searchParams.getAll(k).length!==1))failYxx('INPUT_INVALID');
        const token=readWeComCookie(request,sessionName),input={sessionToken:token,publicRef:ticket[1]};
        const result=ticket[2]?await timeline.timeline({...input,cursor:url.searchParams.get('cursor'),limit:url.searchParams.get('limit')}):await timeline.detail(input);
        authorizer.authenticateReader(token);
        const etag='"'+textHashP2016(JSON.stringify(result))+'"';
        json(response,request.headers['if-none-match']===etag?304:200,result,{etag});return true;
      }
      if(path.startsWith(root+'tickets/')||path.startsWith('/api/reporter/tickets/'))failYxx('INPUT_INVALID');
      if(path.startsWith(root))return oauthHttp({request,response,url});
      failYxx('NOT_FOUND');
    }catch(error){
      if(error instanceof BotReporterFeedbackError){json(response,error.status,{error:{code:error.code,retryable:error.status>=500}});return true;}
      if(isNonProxyInstance(error,WorkbenchError)&&error.code==='WORKBENCH_STORAGE_FAILED'&&error.status===503){
        json(response,503,{error:{code:error.code,retryable:true}});return true;
      }
      let selected=error as YxxEntryError;
      if(!(error instanceof YxxEntryError))selected=new YxxEntryError(/^P2_016_(CURSOR|LIMIT|INPUT)_INVALID$/u.test((error as {code?:string}|null)?.code??'')?'INPUT_INVALID':'UNAVAILABLE');
      json(response,selected.status,{error:{code:selected.code,retryable:selected.status>=500}});return true;
    }
  };
  return Object.freeze({handler,close(){closed=true;verification?.close();feedback?.close();authorizer.close();}});
}
