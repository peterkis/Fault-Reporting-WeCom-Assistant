import {registerHooks} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=process.env.TS_MIGRATION_TEST_SOURCE_ROOT, file='tests/wbint-t38-realtime.browser.test.mts';
const ts=(await import(pathToFileURL(path.join(root,'node_modules/typescript/lib/typescript.js')).href)).default;
const old=process.env.CARD283_PROFILE_REVISION==='old',phase=process.env.CARD283_PROFILE_ORDER??'natural';
let raw=old?execFileSync('git',['-C',root,'show','9a7f3cae2d2666757275feefa94b42ed3fcda924:'+file],{encoding:'utf8'}):readFileSync(path.join(process.env.CARD283_PROFILE_ROOT??root,file),'utf8');
const change=(a,b)=>{if(!raw.includes(a))throw Error('profile observation anchor changed: '+a);raw=raw.replace(a,b);};
change('window.__profileGets=0;', 'window.__profileGets=0;window.__profileOrderLog=[];window.__profileOrderIds=[];');
const get='window.__profileGets++;';
change(get,get+`let i=window.__profileOrderIds.indexOf(url.pathname);if(i<0){i=window.__profileOrderIds.push(url.pathname)-1;}const event={i,started:Math.round(performance.now()),atBoard:!!document.querySelector('.board'),ended:false,aborted:false};window.__profileOrderLog.push(event);const signal=options?.signal??(input instanceof Request?input.signal:null);signal?.addEventListener('abort',()=>{event.aborted=true;},{once:true});
 ${phase==='delayed'?"if(i===0&&!window.__profileDelayUsed){window.__profileDelayUsed=true;await new Promise(resolve=>setTimeout(resolve,1250));}":''}
 event.ended=true;`);
const state=`(()=>({cards:document.querySelectorAll('article.ticket-card').length,columns:['pending','active','handled'].map(c=>!!document.querySelector('#cards-'+c)),rendered:[...document.querySelectorAll('article.ticket-card')].filter(c=>c.innerText.includes('合成导航报修人')).length,requests:window.__profileOrderLog.map(e=>[e.i,e.ended,e.aborted]),current:window.__currentProfileGets}))()`;
const note=label=>"console.log('T38_PROFILE_"+label+"',JSON.stringify(await browser.evaluate("+JSON.stringify(state)+")));";
const base='assert.ok(before.cards>0&&before.profiles>0);';change(base,base+note('BASELINE'));
const returned='await browser.waitFor(\'window.__heldBoard.length>0\');';change(returned,returned+note('RETURN'));
if(phase==='duplicate'){
 const trigger="await browser.evaluate('window.__holdBoard=true;document.querySelector(\"a[title=工作台]\").click()');";
 change(trigger,trigger+"await browser.evaluate('fetch(window.__profileOrderIds[0]).then(response=>response.json())');");
}
const body=ts.transpileModule(raw,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
registerHooks({load(url,context,next){return url.endsWith('/tests/wbint-t38-realtime.browser.test.mjs')?{format:'module',source:body,shortCircuit:true}:next(url,context);}});
