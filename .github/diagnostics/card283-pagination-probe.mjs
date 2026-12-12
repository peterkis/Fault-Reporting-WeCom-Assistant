import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const root=process.env.TS_MIGRATION_TEST_SOURCE_ROOT;
const ordering=process.env.CARD283_T13_ORDER??'natural';
const variant=process.env.CARD283_T13_REVISION??'old';
const ts=(await import(pathToFileURL(path.join(root,'node_modules/typescript/lib/typescript.js')).href)).default;
const helper='tests/helpers/heroui-workbench-controls.mts';
const oldHead='18613b8ff027712cf35737fb1b44cdae3f8ae757';
const source=variant==='old'?execFileSync('git',['-C',root,'show',oldHead+':'+helper],{encoding:'utf8'}):readFileSync(path.join(process.env.CARD283_T13_CANDIDATE_ROOT??root,helper),'utf8');
const stats=`(()=>{const e=document.querySelector('[data-action=view-earlier-records]'),r=e?.getBoundingClientRect(),x=r?r.x+r.width/2:-1,y=r?r.y+r.height/2:-1,hit=document.elementFromPoint(x,y);let scroll=e?.parentElement;while(scroll&&!(scroll.scrollHeight>scroll.clientHeight&&/auto|scroll/.test(getComputedStyle(scroll).overflowY)))scroll=scroll.parentElement;
 return {x,y,enabled:!!e&&!e.disabled,hit:!!hit&&!!e&&(hit===e||e.contains(hit)),cover:hit?.tagName??null,scrollTop:scroll?.scrollTop,scrollHeight:scroll?.scrollHeight,height:scroll?.clientHeight,records:document.querySelectorAll('.activity-list [data-record-id]').length,enriched:document.querySelectorAll('.activity-list [data-assignment-history-row]').length,history:globalThis.__t13Probe?.reads??null};})()`;
const client=`(()=>{const native=globalThis.fetch; let resume;const gate=new Promise(resolve=>{resume=resolve;});globalThis.__t13Probe={resume,reads:0,probed:false};
  globalThis.fetch=async function(...args){const response=await native.apply(this,args);if(response.ok&&new URL(response.url).pathname.endsWith('/assignment-history')){globalThis.__t13Probe.reads++;if(${ordering==='enrichment'})await gate;}return response;};})()`;
const instrument=`if(selector==='[data-action=view-earlier-records]'){
    const first=await browser.evaluate('!globalThis.__t13Probe.probed');
    if(first){
      console.log('T13_AFTER_SCROLL',JSON.stringify(await browser.evaluate(${JSON.stringify(stats)})));
      await browser.evaluate('globalThis.__t13Probe.probed=true;globalThis.__t13Probe.resume();true');
      ${ordering==='enrichment'?"await browser.waitFor(\"document.querySelectorAll('.activity-list [data-assignment-history-row]').length>0\");":''}
      ${ordering==='viewport'?"await browser.evaluate(\"(()=>{const btn=document.querySelector('[data-action=view-earlier-records]');let s=btn.parentElement;while(s&&!(s.scrollHeight>s.clientHeight&&/auto|scroll/.test(getComputedStyle(s).overflowY)))s=s.parentElement;if(!s)throw Error('no scroll owner');s.scrollTo({top:0,behavior:'instant'});return true;})()\");":''}
      ${ordering==='covered'?"await browser.evaluate(\"(()=>{const cover=document.createElement('dialog');cover.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;box-sizing:border-box;margin:0;padding:0;border:0;pointer-events:auto;background:#fff';document.body.append(cover);cover.showModal();if(document.elementFromPoint(innerWidth/2,innerHeight/2)!==cover)throw Error('T13_OCCLUSION_PRECONDITION_NOT_ESTABLISHED');return true;})()\");":''}
      console.log('T13_BEFORE_HIT',JSON.stringify(await browser.evaluate(${JSON.stringify(stats)})));
    }
  }
  `;
const boundary=source.indexOf('const target=`(()=>{const root=document.querySelector(');
const stage=source.indexOf('await browser.waitFor(`(async()=>{const node=',boundary);
const newStage=source.indexOf('const point:unknown=await browser.waitFor(',boundary);
const anchor=stage>=0?stage:newStage;
if(boundary<0||anchor<boundary)throw Error('click check seam changed');
const trial=source.slice(0,anchor)+instrument+source.slice(anchor);
const body=ts.transpileModule(trial,{fileName:helper,compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
registerHooks({load(url,context,next){
  if(url.endsWith('/tests/helpers/heroui-workbench-controls.mjs'))return {format:'module',source:body,shortCircuit:true};
  const loaded=next(url,context);
  if(!url.endsWith('/tests/t13-history-window.browser.test.mjs'))return loaded;
  let s=String(loaded.source);
  const change=(a,b)=>{if(!s.includes(a))throw Error('test sensor anchor missing: '+a);s=s.replace(a,b);};
  const nav="f.origin + '/workbench/app/items/ticket/' + s.first.ticket.id";
  change('url: '+nav,"url: f.origin + '/api/lifecycle/bootstrap'");
  const marker='// Card 34B: the chain enriches';
  change(marker,"await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:"+JSON.stringify(client)+"});await browser.command('Page.navigate',{url:"+nav+"});"+marker);
  const click='await clickWorkbenchControl(browser, earlier);';
  change(click,"try{"+click+"}catch(error){console.log('T13_AT_FAILURE',JSON.stringify(await browser.evaluate("+JSON.stringify(stats)+")));throw error;}");
  return {...loaded,source:s};
}});
