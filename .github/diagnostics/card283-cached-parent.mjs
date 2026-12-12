import {registerHooks} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=process.env.TS_MIGRATION_TEST_SOURCE_ROOT;
const ts=(await import(pathToFileURL(path.join(root,'node_modules/typescript/lib/typescript.js')).href)).default;
const file='tests/wbint-t16-attachments.browser.test.mts';
let raw=process.env.CARD283_T16_PARENT_REVISION==='first'?execFileSync('git',['-C',root,'show','0cee434d07c7fb832fdd8d06ce8556eea9fac05f:'+file],{encoding:'utf8'}):readFileSync(path.join(process.env.CARD283_T16_PARENT_ROOT??root,file),'utf8');
const pendingThumbnail=process.env.CARD283_T16_PARENT_ORDER==='pending-thumbnail';
if(pendingThumbnail){
  const setup="const cookie=f.browserCookie;assert.equal(typeof cookie.url,'string');";
  const i=raw.indexOf('async function withAttachmentBrowser('),j=raw.indexOf(setup,i);
  if(j<i||i<0)throw Error('attachment server ordering anchor changed');
  raw=raw.slice(0,j)+`const native=f.runtime.server.listeners('request');f.runtime.server.removeAllListeners('request');
    let intercepted=false;f.runtime.server.on('request',(req,res)=>{
      const forward=()=>{for(const fn of native)Reflect.apply(fn,f.runtime.server,[req,res]);};
      if(intercepted||req.method!=='GET'||!(req.url??'').startsWith('/api/attachments/')){forward();return;}
      intercepted=true;let dispatched=false;
      globalThis.__t16End=new Promise(resolve=>res.once('finish',()=>{console.log('T16_INITIAL_BYTES',res.statusCode);resolve();}));
      const send=()=>{if(dispatched)return;dispatched=true;forward();};
      globalThis.__t16Admit=send;setTimeout(send,1500);
    });
  `+raw.slice(j);
}
const from=raw.indexOf("test('real parent scope loss fences"),until=raw.indexOf("test('attachment READ loss also",from);
if(from<0||until<=from)throw Error('ticket case boundaries changed');
let trial=raw.slice(from,until);
const setup="async f=>withAttachmentBrowser(f,async(browser,directory)=>{";
const stats=`(()=>{const tab=document.querySelector('#detail-tab-trigger-attachments'),card=document.querySelector('.detail-media-card'),alert=document.querySelector('[role=alert] :is(h1,h2)#detail-title'),d=alert?.closest('[role=alert]')?.querySelector('p'),text=d?.innerText;
 return {tab:tab?.getAttribute('aria-selected'),panelHidden:document.querySelector('#detail-tab-attachments')?.hidden,card:!!card,enabled:!!card&&!card.disabled,width:card?.querySelector('img')?.naturalWidth??0,modal:!!document.querySelector('.detail-media-dialog'),parentView:!!document.querySelector('.ds-detail-view'),materials:!!document.querySelector('.attachment-section'),heading:alert?.innerText==='详情没有打开',visibleDesc:d?.checkVisibility({visibilityProperty:true,opacityProperty:true})??false,description:text==='当前账号无法执行此操作。'?'forbidden':text==='找不到这条事项，或您目前无法查看。'?'missing':text?'other':'none',sessionBlocked:document.body.innerText.includes('无法查看工作台'),sessionExpired:document.body.innerText.includes('会话已失效'),clicks:globalThis.__t16ParentClicks??0};})()`;
if(!trial.includes(setup))throw Error('ticket callback changed');
const trace=`let phase='enter';const timeline=[];f.runtime.server.on('request',(req,res)=>{const route=new URL(req.url??'/',f.origin),p=route.pathname;const kind=p.startsWith('/api/attachments/')?'content':p.endsWith('/attachments')?'metadata':p.includes('/items/ticket/')?'detail':p.includes('bootstrap')?'session':null;if(kind){const e={phase,kind,status:null,finished:false};timeline.push(e);res.once('finish',()=>{e.status=res.statusCode;e.finished=true;});}});
 await browser.evaluate("(()=>{window.__t16ParentClicks=0;window.addEventListener('click',e=>{if(e.target.closest?.('.detail-media-card'))window.__t16ParentClicks++;},true);})()");
 const report=async(label)=>console.log('T16_PARENT_'+label,JSON.stringify({dom:await browser.evaluate(${JSON.stringify(stats)}),timeline,store:f.reads}));
 await report('ENTER');
`;
trial=trial.replace(setup,setup+trace);
if(process.env.CARD283_T16_PARENT_ORDER==='split-role'||pendingThumbnail){
 const needle="await f.pool.query(\"INSERT INTO pilot_ticket.pilot_principal_role";
 if(trial.includes(needle))trial=trial.replace(needle,"phase='between-role-changes';"+(pendingThumbnail?"{const deadline=performance.now()+1500;while(!globalThis.__t16Admit&&performance.now()<deadline)await new Promise(r=>setTimeout(r,5));if(!globalThis.__t16Admit)throw Error('INITIAL_THUMBNAIL_NOT_AT_SERVER');globalThis.__t16Admit();await globalThis.__t16End;}":"await new Promise(r=>setTimeout(r,500));")+needle);
}
const click='await browser.evaluate(download);await browser.waitFor(deniedDetail);';
if(trial.includes(click))trial=trial.replace(click,"phase='after-scope';await report('BEFORE_CLICK');"+'await browser.evaluate(download);'+"try{await browser.waitFor(deniedDetail);}finally{await report('AFTER_CLICK');}");
else if(trial.includes('await revokeCachedAttachmentRead(')){
  const shared='await revokeCachedAttachmentRead(f,browser);';
  trial=trial.replace(shared,"phase='cached-scope-proof';try{"+shared+"}finally{await report('AFTER_CLICK');}");
}
else throw Error('ticket click marker missing');
raw=raw.slice(0,from)+trial+raw.slice(until);
const source=ts.transpileModule(raw,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
registerHooks({load(url,context,next){return url.endsWith('/tests/wbint-t16-attachments.browser.test.mjs')?{format:'module',source,shortCircuit:true}:next(url,context);}});
