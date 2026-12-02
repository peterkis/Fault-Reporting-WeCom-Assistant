import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
type Subtest='production'|'cleanup'|'context'|'targets';
type Summary={subtest:Subtest;page:unknown;responses:{endpoint:string;status:number;code:string|null;allowed_actions:(string|null)[]|null}[];screenshot:string|null};
const failures:Partial<Record<Subtest,Summary>>={};

function isRecord(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function record(value:unknown):Record<string,unknown>{
 return isRecord(value)?value:{};
}
function loggedText(value:string){
 return value.replace(/\s+/gu,' ').trim().replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|[a-z0-9_-]{33,}|\b[a-f\d]{8,}\b|[a-z_-]*\d{5,}[a-z\d_-]*/giu,token=>'<value:'+token.length+'>').slice(0,192);
}
function token(value:unknown){
 return typeof value!=='string'?null:/^[a-z\d_-]{1,32}$/iu.test(value)?loggedText(value):'<value:'+value.length+'>';
}

export function productionFormDiagnostics(ticketId:string){
 const ticket='/api/tickets/'+ticketId;
 const routes=new Map([['/api/workbench/items/ticket/'+ticketId,'detail'],[ticket,'context'],[ticket+'/takeover-completion-targets','targets']]);
 const seen:{endpoint:string;status:number;json:string}[]=[];
 function observe(request:IncomingMessage,response:ServerResponse){
  if(request.method!=='GET'||request.headers['sec-fetch-dest']!=='empty')return;
  const endpoint=routes.get(request.url?.split('?')[0]??'');if(!endpoint)return;
  response.end=new Proxy(response.end,{apply(end,receiver,args){
   const result=Reflect.apply(end,receiver,args);
   if(seen.length===24)seen.shift();
   seen.push({endpoint,status:response.statusCode,json:typeof args[0]==='string'?args[0]:Buffer.isBuffer(args[0])?args[0].toString('utf8'):''});
   return result;
  }});
 }
 async function capture(subtest:Subtest,browser:Browser|undefined){
  const summary:Summary={subtest,page:null,responses:seen.map(({endpoint,status,json})=>{
   let data:Record<string,unknown>={};
   try{data=record(JSON.parse(json) as unknown);}catch{}
   return {endpoint,status,code:token(record(data.error).code??data.code),allowed_actions:Array.isArray(data.allowed_actions)?data.allowed_actions.slice(0,32).map(token):null};
  }),screenshot:null};
  try{
   const configured=process.env.T12_PRODUCTION_FORM_DIAG_DIR;
   const directory=configured?mkdir(configured,{recursive:true}).then(()=>configured):mkdtemp(join(tmpdir(),'t12-form-diag-'));
   // Read the page first, then mask free-form text before the screenshot (internal notes and ticket text stay out of the artifact).
   await Promise.allSettled([
    browser?.evaluate(`(()=>{
     const clean=(${loggedText.toString()}),title=document.querySelector('#detail-title'),state=title?.closest('.ds-error-state');
     const read=node=>node?clean(node.innerText??node.textContent??''):null;
     const visible=selector=>[...document.querySelectorAll(selector)].filter(node=>node.checkVisibility()).slice(0,12);
     const codes='[data-error-code],.error-code,code',code=node=>clean(node.dataset.errorCode||node.innerText||'');
     const textCodes=node=>(node?.innerText??'').match(/\\b(?:P\\d+_\\d+|WORKBENCH|HTTP|READ|REQUEST|STORAGE|INVALID)_[A-Z0-9_]+\\b/g)??[];
     const stateCode=state?.matches(codes)?state:state?.querySelector(codes);
     const path=location.pathname.split('/').map((part,index,parts)=>parts[index-2]==='items'||part&&!/^[a-z][a-z-]{0,31}$/.test(part)?'<id>':part).join('/');
     return {path,
      detail_title:state?read(title):title?'<ticket-title:'+(title.innerText??'').length+'>':null,in_error_state:Boolean(state),error_state:state?{title:read(state.querySelector('.ds-error-heading')),code:stateCode?code(stateCode):textCodes(state).map(clean)[0]??null,
       alert:read(state.matches('[role=alert]')?state:state.querySelector('[role=alert]'))}:null,
      alerts:visible('[role=alert]').map(node=>node.closest('.ds-error-state')?read(node):'<alert:'+(node.innerText??'').length+'>'),error_codes:[...new Set([...visible(codes).map(code),...textCodes(document.body).map(clean)])].slice(0,12)};
    })()`).then((page:unknown)=>{summary.page=page;}),
   ]);
   await Promise.allSettled([
    directory.then(async folder=>{if(!browser)return;
     await browser.evaluate(`(()=>{const style=document.createElement('style');style.textContent='textarea,input,[contenteditable]{color:transparent!important;caret-color:transparent!important;text-shadow:none!important}.ticket-takeover-completion :is(p,li,dd,dt,pre,blockquote,span:not([role=alert] *)){filter:blur(6px)!important}';document.head.append(style);})()`);
     const name='failure-'+subtest+'.png';await writeFile(join(folder,name),Buffer.from(await browser.screenshot(),'base64'));summary.screenshot=name;}),
   ]);
   failures[subtest]=summary;await writeFile(join(await directory,'summary.json'),JSON.stringify(failures,null,2)+'\n');
  }finally{console.log('T12_PRODUCTION_FORM_DIAG_B64 '+Buffer.from(JSON.stringify(summary)).toString('base64url'));}
 }
 return {observe,capture};
}
