// Existing read-only verification host only. No product role installs this adapter.
import {randomBytes} from 'node:crypto';
import type {IncomingMessage,ServerResponse,OutgoingHttpHeaders} from 'node:http';
import type {EnabledWeComOAuth,BrowserToken} from './p2-g2-wecom-web-oauth.mjs';
import type {ReporterAccess} from './p2-016-reporter-access.mjs';
import type {createYxxMemberAuthorizer} from './p2-g2-yixiaoxiu-authorizer.mjs';
import {beginWeComOAuth,readWeComCookie,browserName,sessionName,joinWeComBrowserBindings} from './p2-g2-wecom-oauth-http.mjs';
import {WeComOAuthError} from './p2-g2-wecom-web-oauth.mjs';
import {failYxx,exactYxx} from './p2-g2-yixiaoxiu-contract.mjs';

const root='/wecom/yixiaoxiu/';
export function readonlyVerificationEntry(oauth:EnabledWeComOAuth,access:ReporterAccess,authorizer:ReturnType<typeof createYxxMemberAuthorizer>,now:()=>number){
  const entries=new Map<string,{locator:ReturnType<ReporterAccess['legacyLocator']>;browser:BrowserToken;expires:number}>();
  const sweep=()=>{for(const [key,entry] of entries)if(entry.expires<=now()||!oauth.browserValid(entry.browser))entries.delete(key);};
  return {
    sweep, close:()=>entries.clear(),
    async handle(request:IncomingMessage,response:ServerResponse,url:URL,
      body:(request:IncomingMessage)=>Promise<unknown>,
      json:(response:ServerResponse,status:number,body:unknown,extra?:OutgoingHttpHeaders)=>void,
      present:(response:ServerResponse)=>Promise<unknown>){
      const path=url.pathname;
      if(path==='/reporter/'||path==='/reporter/open'){
        if(request.method!=='GET'||url.search)failYxx('INPUT_INVALID');
        await present(response);return true;
      }
      if(request.method==='POST'&&path==='/api/reporter/member-entry/prepare'){
        if(url.search)failYxx('INPUT_INVALID');
        const value=exactYxx(await body(request),['grant']);
        let locator;try{locator=access.legacyLocator(value.grant);}catch{failYxx('INPUT_INVALID');}
        joinWeComBrowserBindings(request,oauth);sweep();const browser=oauth.browserBinding(readWeComCookie(request,browserName));
        if(entries.size>=1024||[...entries.values()].filter(e=>oauth.sameBrowserBinding(e.browser,browser)).length>=8)failYxx('BUSY');
        const entryRef=randomBytes(32).toString('hex');entries.set(entryRef,{locator,browser,expires:now()+300000});
        json(response,200,{entry_path:root+'continue/'+entryRef},{'set-cookie':`${browserName}=${browser}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=1200`});return true;
      }
      const continuation=/^\/wecom\/yixiaoxiu\/continue\/([a-f0-9]{64})$/u.exec(path);
      if(request.method==='GET'&&continuation){
        if(url.search)failYxx('INPUT_INVALID');sweep();const entry=entries.get(continuation[1] as string);
        joinWeComBrowserBindings(request,oauth);
        if(!entry||!oauth.sameBrowserBinding(entry.browser,readWeComCookie(request,browserName))){
          response.writeHead(404,{'content-type':'text/html; charset=utf-8'});
          response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>入口已失效</title><body><main><h1>入口已失效</h1><p>请重新点击原工单卡片，重新认证后查看进度。</p></main></body></html>');return true;
        }
        const token=readWeComCookie(request,sessionName);
        try{oauth.authenticate(token);}catch(error){if(!(error instanceof WeComOAuthError))throw error;beginWeComOAuth({request,response,oauth,returnPath:path});return true;}
        const ref=await authorizer.locate({sessionToken:token,locator:entry.locator,access});
        authorizer.authenticate(token);entries.delete(continuation[1] as string);
        response.writeHead(303,{location:root+'tickets/'+ref});response.end();return true;
      }
      return false;
    },
  };
}
