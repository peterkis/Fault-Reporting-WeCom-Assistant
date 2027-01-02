import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {transpileModule,ModuleKind,JsxEmit,createSourceFile,forEachChild,isCallExpression,isFunctionDeclaration,isIdentifier,isJsxSelfClosingElement,ScriptKind,ScriptTarget,type Node} from 'typescript';
import {h5ModuleUrl as moduleUrl,createH5PureModuleLoader} from './helpers/h5-pure-module-loader.mjs';
import type {H5EntryBootstrap} from '../contracts/yxx_h5_entry_contracts.js';
const sourceRoot=process.env.TS_MIGRATION_TEST_SOURCE_ROOT??process.cwd();

let actionImportProbeId=0;
const actionProbeId='11111111-1111-4111-8111-111111111111';
const actionProbeReceipt={client_command_id:actionProbeId,status:'ACCEPTED',request_ref:'r'.repeat(32),intake_no:'SYNTHETIC',accepted_revision:'1',accepted_at:'2026-10-22 12:00:00',accepted_epoch_ms:'1792641600000'};
const actionProbeInput={schema_version:2 as const,client_command_id:actionProbeId,intent:'FAULT' as const,description:'SYNTHETIC',location:{text:null,unknown:true},media_refs:[]};
async function pendingActionImport(t:TestContext){
 let release:()=>void=()=>{throw new Error('Action import gate is not ready');},reject:(reason:Error)=>void=()=>{throw new Error('Action import gate is not ready');},entered:()=>void=()=>{throw new Error('Action import observation is not ready');};
 const gate=new Promise<void>((resolve,fail)=>{release=resolve;reject=fail;}),started=new Promise<void>(resolve=>{entered=resolve;}),key='__h5ActionImportProbe'+String(++actionImportProbeId);void gate.catch(()=>undefined);
 Object.defineProperty(globalThis,key,{configurable:true,value:{wait:()=>{entered();return gate;}}});t.after(()=>{release();Reflect.deleteProperty(globalThis,key);});
 const actual=await readFile(resolve(sourceRoot,'app/h5/src/api/action-client.ts'),'utf8'),loader=createH5PureModuleLoader({overrides:{'api/action-client.ts':`await globalThis[${JSON.stringify(key)}].wait();\n`+actual}}),client=await import(await loader.moduleUrl('api/client.ts')),calls:{url:string;options:RequestInit}[]=[];
 t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],options:RequestInit={})=>{calls.push({url:String(input),options});return Response.json(actionProbeReceipt);});
 const loading=async(pending:Promise<unknown>)=>{await Promise.race([started,pending.then(()=>{throw new Error('Action completed before its actual module gate');},()=>{throw new Error('Action failed before its actual module gate');})]);assert.equal(calls.length,0);};
 return{client,calls,release,reject,loading};
}

test('H5 optional display query decodes only the current scope and has its own bounded cache',async t=>{
 const loader=createH5PureModuleLoader(),{displayProfileOptions}=await import(await loader.moduleUrl('api/display-profile.ts'));
 const calls:{url:string;options:RequestInit}[]=[];
 t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],options:RequestInit={})=>{calls.push({url:String(input),options});return Response.json({schema_version:1,recovery_scope:'scope-a',profile:{name:'合成成员',department:'合成科室'}});});
 const options=displayProfileOptions('scope-a','revision-a'),controller=new AbortController();
 assert.deepEqual(options.queryKey,['display-profile','scope-a','revision-a']);assert.equal(options.staleTime,30000);assert.equal(options.gcTime,120000);assert.equal(options.retry,false);
 assert.equal(options.refetchOnWindowFocus,false);assert.equal(options.refetchOnReconnect,false);assert.equal(options.refetchOnMount,true);
 assert.deepEqual(await options.queryFn({signal:controller.signal}),{name:'合成成员',department:'合成科室'});
 assert.equal(calls.length,1);assert.equal(calls[0]?.url,'/api/yixiaoxiu/h5/profile');assert.equal(calls[0]?.options.signal,controller.signal);assert.equal(calls[0]?.options.credentials,'same-origin');assert.equal(calls[0]?.options.cache,'no-store');
 assert.notDeepEqual(options.queryKey,displayProfileOptions('scope-b','revision-a').queryKey);assert.notDeepEqual(options.queryKey,displayProfileOptions('scope-a','revision-b').queryKey);
});

test('H5 optional display query rejects a foreign scope and malformed profile without returning personal data',async t=>{
 const loader=createH5PureModuleLoader(),{displayProfileOptions}=await import(await loader.moduleUrl('api/display-profile.ts')),transport=await import(await loader.moduleUrl('api/client.ts'));
 let rechecks=0;const cleanup=transport.registerSessionRecheck(async()=>{rechecks++;});
 let body:unknown={schema_version:1,recovery_scope:'scope-b',profile:{name:'FOREIGN_SYNTHETIC',department:'FOREIGN_DEPARTMENT'}};
 t.mock.method(globalThis,'fetch',async()=>Response.json(body));
 try{
  await assert.rejects(displayProfileOptions('scope-a','r').queryFn({signal:new AbortController().signal}),{code:'MEMBER_SCOPE_CHANGED'});assert.equal(rechecks,1);
  for(const profile of [{name:'Synthetic'},{name:8,department:null},{name:null,department:8},{name:'x'.repeat(81),department:null}]){body={schema_version:1,recovery_scope:'scope-a',profile};await assert.rejects(displayProfileOptions('scope-a','r').queryFn({signal:new AbortController().signal}),{code:'INVALID_RESPONSE'});}
 }finally{cleanup();}
});

test('H5 optional display query discards a late response after cancellation or an auth-generation change',async t=>{
 const loader=createH5PureModuleLoader(),{displayProfileOptions}=await import(await loader.moduleUrl('api/display-profile.ts')),transport=await import(await loader.moduleUrl('api/client.ts'));
 let release:(value:Response)=>void=()=>{throw Error('PROFILE_NOT_PENDING');};
 t.mock.method(globalThis,'fetch',()=>new Promise<Response>(resolve=>{release=resolve;}));
 for(const reason of ['dismiss','generation']){
  const controller=new AbortController(),pending=displayProfileOptions('scope-a','r').queryFn({signal:controller.signal});
  if(reason==='dismiss')controller.abort();else transport.advanceAuthGeneration();
  release(Response.json({schema_version:1,recovery_scope:'scope-a',profile:{name:'OLD_SYNTHETIC',department:'OLD_DEPARTMENT'}}));await assert.rejects(pending,{name:'AbortError'});
 }
});

test('H5 frozen Stitch HTML and PNG remain byte identical to their recorded source hashes',async()=>{
 const baseline=resolve(sourceRoot,'app/h5/design-baseline');
 const manifest=JSON.parse(await readFile(resolve(baseline,'sha256.json'),'utf8'));
 assert.equal(manifest.project_id,'1016264531564507497');assert.equal(manifest.files.length,16);
 for(const entry of manifest.files){assert.match(entry.file,/^[a-z0-9]+\.(html|png)$/);assert.equal(createHash('sha256').update(await readFile(resolve(baseline,entry.file))).digest('hex'),entry.sha256,entry.file);}
});
test('H5 maps WeCom Chinese variants to Simplified Chinese and honors explicit client theme',async()=>{
 const preferences=await import(await moduleUrl('lib/preferences.ts'));
 assert.equal(preferences.clientLanguage('wxwork Language/zh_TW','en-US'),'zh-CN');
 assert.equal(preferences.clientLanguage('wxwork Language/zh-Hant','en-US'),'zh-CN');
 assert.equal(preferences.clientLanguage('wxwork Language/en','zh-CN'),'en');
 assert.equal(preferences.clientLanguage('wxwork Language/ja','zh-CN'),'en');
 assert.equal(preferences.clientLanguage('Mozilla/5.0','zh-HK'),'zh-CN');
 assert.equal(preferences.clientLanguage('Mozilla/5.0','fr-FR'),'en');
 assert.equal(preferences.clientTheme('wxwork ColorScheme/Dark',false),'dark');
 assert.equal(preferences.clientTheme('wxwork ColorScheme/Light',true),'light');
 assert.equal(preferences.clientTheme('wxwork',true),'dark');
 assert.equal(preferences.clientTheme('wxwork',false),'light');
});

test('H5 dates use Shanghai today, yesterday, same-year and cross-year forms',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2026-11-06T00:01:00+08:00'));
 const {formatDate}=await import(await moduleUrl('lib/utils.ts'));
 const cases=[['2026-11-06T14:32:00+08:00','今天 14:32','Today, 2:32 PM'],['2026-11-05T16:45:00+08:00','昨天 16:45','Yesterday, 4:45 PM'],['2026-10-20T14:32:00+08:00','10/20 14:32','Oct 20, 2:32 PM'],['2025-10-20T14:32:00+08:00','2025/10/20 14:32','Oct 20, 2025, 2:32 PM']]as const;
 for(const[instant,zh,en]of cases){const epoch=String(Date.parse(instant));assert.equal(formatDate(epoch,'zh-CN'),zh);assert.equal(formatDate(epoch,'en'),en);}
});

test('H5 English dates use every short month followed by the local clock',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2026-11-06T00:01:00+08:00'));
 const {formatDate}=await import(await moduleUrl('lib/utils.ts')),months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
 for(const[index,month]of months.entries())assert.equal(formatDate(String(Date.parse(`2026-${String(index+1).padStart(2,'0')}-03T09:05:00+08:00`)),'en-GB'),`${month} 3, 9:05 AM`);
});

test('H5 both languages time-only output retains its original format',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2026-11-06T00:01:00+08:00'));
 const {formatDate}=await import(await moduleUrl('lib/utils.ts'));
 for(const language of ['zh-CN','zh-HK','zh-TW','en'])for(const instant of ['2026-10-22T00:05:00+08:00','2026-12-31T23:59:00+08:00']){
  const value=Date.parse(instant),locale=language.startsWith('zh')?'zh-CN':'en';
  assert.equal(formatDate(String(value),language,true),new Intl.DateTimeFormat(locale,{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'}).format(value));
 }
});

test('H5 dates preserve Shanghai day and year rollover and reject unsafe epochs',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2027-01-01T00:01:00+08:00'));
 const {formatDate}=await import(await moduleUrl('lib/utils.ts'));
 assert.equal(formatDate(String(Date.parse('2026-12-31T16:05:00Z')),'en'),'Today, 12:05 AM');
 assert.equal(formatDate(String(Date.parse('2026-12-31T15:59:00Z')),'en'),'Yesterday, 11:59 PM');assert.notEqual(formatDate('0','en'),'');
 for(const invalid of [null,undefined,'','-1','1.2','not-a-date',' 1','Infinity','9007199254740992','8640000000000001'])for(const language of ['en','zh-CN'])assert.equal(formatDate(invalid,language),'');
});

test('H5 support phone formatting follows the supplied number and preserves other input',async()=>{
 const {formatPhone,safePhone}=await import(await moduleUrl('lib/utils.ts'));
 for(const[input,expected]of [['61318500','6131 8500'],['8765 4321','8765 4321'],['18117887318','181 1788 7318'],['13912345678','139 1234 5678'],['12345','12345'],['invalid phone','invalid phone']]as const)assert.equal(formatPhone(input),expected);
 assert.equal(safePhone('invalid phone'),null);assert.equal(safePhone('87654321'),'tel:87654321');
});

test('H5 empty home renders current phone fixtures and a department entry without a department name',async()=>{
 const compile=async(file:string)=>transpileModule(await readFile(resolve(sourceRoot,'app/h5/src',file),'utf8'),{fileName:file,compilerOptions:{module:ModuleKind.ESNext,target:ScriptTarget.ES2022,jsx:JsxEmit.ReactJSX,verbatimModuleSyntax:true}}).outputText;
 const loader=createH5PureModuleLoader({overrides:{'pages/Home.tsx':await compile('pages/Home.tsx'),'components/ui/primitives.ts':await compile('components/ui/primitives.tsx'),
  'session.ts':"export const state={session:{recovery_scope:'synthetic',can_submit:true,h5:{can_view_department:true,support:{emergency_phone:'13912345678',service_phone:'87654321'}}}};export function useIdentity(){return state.session;}export function useSessionStatus(){return{membershipRevision:'synthetic',refresh:async()=>{}};}",
  'navigation.ts':"export{Link}from'react-router';",'routing.ts':'export function preloadNavigation(){}',
  'api/query.ts':"export function homeOptions(scope){return{queryKey:['home',scope],queryFn:async()=>[]};}export function departmentSummaryOptions(scope){return{queryKey:['department',scope],queryFn:async()=>({total:4,active_count:1})};}",
  'hooks/useDisplayProfile.ts':'export function useDisplayProfile(){return{name:null,department:null};}',
  'hooks/useGreeting.ts':"export function useGreeting(){return'greetingMorning';}",'components/ReportCard.ts':'export function ReportCard(){return null;}',
  'components/Icon.ts':'export function Icon(){return null;}',
  'components/Common.ts':'export function EmptyReports(){return null;}export function ErrorPanel(){return null;}export function Loading(){return null;}export function SelfCheck(){return null;}',
  'home-render-test.ts':[
   "import{createElement as h}from'react';import{renderToStaticMarkup}from'react-dom/server';import{MemoryRouter}from'react-router';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';",
   "import Home from './pages/Home.tsx';import{I18nProvider}from'./i18n-react.ts';import i18n from'./i18n.ts';import{state}from'./session.ts';",
   "const client=new QueryClient();client.setQueryData(['home','synthetic'],[]);client.setQueryData(['department','synthetic'],{total:4,active_count:1});",
   "export async function renderHome(phone='87654321'){await i18n.changeLanguage('zh-CN');state.session.h5.support.service_phone=phone;return renderToStaticMarkup(h(QueryClientProvider,{client},h(I18nProvider,null,h(MemoryRouter,null,h(Home)))));}export function close(){client.clear();}"
  ].join('\n')
 }});
 const {renderHome,close}=await import(await loader.moduleUrl('home-render-test.ts'));
 try{const html=await renderHome();assert.match(html,/139 1234 5678/);assert.match(html,/8765 4321/);assert.match(html,/href="tel:87654321"/);assert.match(html,/home-page home-empty/);assert.match(html,/<strong>科室工单<\/strong>/);assert.doesNotMatch(html,/null ·|ui-badge/);
  const invalid=await renderHome('invalid phone');assert.match(invalid,/invalid phone/);assert.equal((invalid.match(/href="tel:/g)??[]).length,1);
 }finally{close();}
});

test('H5 copies a full ticket number with clipboard and always cleans up fallback textareas',async t=>{
 const {copyText}=await import(await moduleUrl('lib/utils.ts')),number='YXX-20261106-000001',originalNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator'),originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
 t.after(()=>{for(const[key,descriptor]of [['navigator',originalNavigator],['document',originalDocument]]as const){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}});
 let copied='',created=0,removed=0,selected=0,range:number[]=[],result=true,throws=false;
 const textarea={value:'',readOnly:false,style:{cssText:''},select(){selected++;},setSelectionRange(start:number,end:number){range=[start,end];},remove(){removed++;}};
 Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement(tag:string){assert.equal(tag,'textarea');created++;return textarea;},body:{appendChild(value:unknown){assert.equal(value,textarea);}},execCommand(command:string){assert.equal(command,'copy');if(throws)throw Error('COPY_REJECTED');return result;}}});
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{async writeText(text:string){copied=text;}}}});
 assert.equal(await copyText(number),true);assert.equal(copied,number);assert.equal(created,0);
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{async writeText(){throw Error('CLIPBOARD_REJECTED');}}}});
 assert.equal(await copyText(number),true);assert.equal(textarea.value,number);assert.equal(textarea.readOnly,true);assert.match(textarea.style.cssText,/font-size:16px/);assert.deepEqual(range,[0,number.length]);assert.equal(selected,1);assert.equal(removed,1);
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});result=false;assert.equal(await copyText(number),false);throws=true;assert.equal(await copyText(number),false);assert.equal(created,3);assert.equal(removed,created);
});

test('H5 ticket collection labels stay consistent without changing Chinese reporting or original-source wording',async()=>{
 const {en,zh}=await import(await moduleUrl('i18n.ts'));
 assert.equal(en.records,'My tickets');assert.equal(en.recent,'Recent tickets');
 for(const key of ['records','departmentStats','recent','emptyDescription','queryEmpty','readonly','viewReceipt','noDescription','webSource','emptyHistory','readFailure'])assert.doesNotMatch(en[key],/\breports\b/i,key);
 const chinese={records:'我的工单',departmentStats:'上报 {{total}} 件 · {{active}} 件处理中',recent:'最近报修工单',emptyDescription:'提交报修后，可在这里查看处理进度。',queryEmpty:'没有符合条件的工单',readonly:'当前报修入口为只读，可继续查看本人记录。',viewReceipt:'查看回执',noDescription:'现场材料报修',webSource:'网页报修',emptyHistory:'当前无进行中或待处理工单',readFailure:'暂时无法读取工单'};
 for(const[key,value]of Object.entries(chinese))assert.equal(zh[key],value,key);
 for(const [key,cn,english] of [
  ['manualSource','工作人员代录','Staff reports'],['manualPhone','电话代录','Reported by phone'],
  ['manualOnSite','现场代录','Reported in person'],['manualTitle','工作人员为您登记的报修','Recorded for you by support staff'],
 ] as const){
  assert.equal(zh[key],cn,key);assert.equal(en[key],english,key);
 }
 assert.equal(en.botHistory,'Open original report');assert.equal(zh.botHistory,'查看原报修记录');assert.equal(en.heroCta,'Report an IT fault');assert.equal(zh.heroCta,'立即上报 IT 故障');
});

test('H5 greeting transitions at 05 12 and 18 in hospital time with exact boundary delays',async()=>{
 const {greetingAt}=await import(await moduleUrl('hooks/useGreeting.ts'));
 const cases=[['04:59:59.999','greetingEvening',1],['05:00:00.000','greetingMorning',7*3600000],['11:59:59.999','greetingMorning',1],['12:00:00.000','greetingAfternoon',6*3600000],['17:59:59.999','greetingAfternoon',1],['18:00:00.000','greetingEvening',11*3600000],['23:59:59.999','greetingEvening',5*3600000+1],['00:00:00.000','greetingEvening',5*3600000]]as const;
 for(const[time,key,delay]of cases)assert.deepEqual(greetingAt(Date.parse('2026-10-22T'+time+'+08:00')),{key,delay});
});

test('H5 greeting periods translate with a member name in Simplified Chinese and English',async()=>{
 const {default:i18n}=await import(await moduleUrl('i18n.ts'));
 for(const[lng,name,expected]of [['zh-CN','合成同事',['早上好，合成同事','下午好，合成同事','晚上好，合成同事']],['en','Synthetic Colleague',['Good morning, Synthetic Colleague','Good afternoon, Synthetic Colleague','Good evening, Synthetic Colleague']]]as const){
  for(const[index,key]of ['greetingMorning','greetingAfternoon','greetingEvening'].entries())assert.equal(i18n.t(key,{lng,name}),expected[index]);
 }
});

test('H5 official compiled catalogs preserve all 536 bilingual messages and their interpolation',async t=>{
 const loader=createH5PureModuleLoader(),{compileH5Catalog}=await import(await loader.moduleUrl('../compile-i18n.ts')),{default:i18n}=await import(await loader.moduleUrl('i18n.ts')),language=i18n.language;
 const sources={translation:'i18n.ts',auth:'components/auth-messages.ts',command:'components/command-messages.ts',help:'components/help-messages.ts',voice:'components/voice-messages.ts'};let count=0;
 for(const[namespace,path]of Object.entries(sources)){
  const raw=await readFile(resolve(sourceRoot,'app/h5/src',path),'utf8'),compiled=compileH5Catalog(raw,namespace),values=await import(await loader.moduleUrl(path));assert.deepEqual(Object.keys(values.en).sort(),Object.keys(values.zh).sort());
  for(const[lng,source,catalog]of [['en',values.en,compiled.en],['zh-CN',values.zh,compiled.zh]])for(const[key,message]of Object.entries(source)){
   assert.equal(typeof message,'string');if(typeof message!=='string')assert.fail('Catalog must remain string literals');const parameters:Record<string,string>={};for(const match of message.matchAll(/\{\{\s*([\w]+)\s*\}\}/gu)){const name=match[1];assert.ok(name);parameters[name]='SYNTHETIC <'+name+'&>';}
   const expected=message.replace(/\{\{\s*([\w]+)\s*\}\}/gu,(_token:string,name:string)=>{const value=parameters[name];assert.notEqual(value,undefined);return value??'';}),id=namespace+':'+key;assert.ok(Array.isArray(catalog[id]),'Browser catalog must be official precompiled data');assert.equal(i18n.t(id,{...parameters,lng}),expected,id+' '+lng);count++;
  }
 }
 assert.equal(i18n.t('voice:supplementFileChanged',{lng:'zh-CN'}),'工单已更新，请重新上传已选附件。');
 assert.equal(i18n.t('voice:supplementFileChanged',{lng:'en'}),'Ticket updated. Upload the selected files again.');
 assert.match(i18n.t('voice:videoTooLong',{lng:'zh-CN'}),/15 秒/u);
 assert.match(i18n.t('voice:videoTooBig',{lng:'en'}),/100 MB/u);
 assert.equal(i18n.t('translation:reportsExpired',{lng:'zh-CN'}),'报修列表已失效');
 assert.equal(i18n.t('translation:reportsExpired',{lng:'en'}),'This list has expired');
 assert.equal(i18n.t('translation:reportsRefreshHint',{lng:'zh-CN'}),'请刷新列表，按当前筛选条件从第一页查看。');
 assert.equal(i18n.t('translation:reportsRefreshHint',{lng:'en'}),'Refresh to start at the first page with your current filters.');
 assert.equal(count,536);assert.equal(i18n.language,language,'Explicit translation reads must not activate another page language');t.diagnostic('OFFICIAL_LINGUI_COMPILED_MESSAGE_CONTROLS: 268 keys in two languages, full literal text and interpolation; no browser/runtime compiler is invoked.');
});

test('H5 catalog compiler fails closed on executable sources duplicate keys and malformed interpolation',async()=>{
 const loader=createH5PureModuleLoader(),{compileH5Catalog,catalogModuleCode}=await import(await loader.moduleUrl('../compile-i18n.ts'));
 const valid="export const en={hello:'Hello {{name}}'};export const zh={hello:'你好，{{name}}'};",catalog=compileH5Catalog(valid,'translation');assert.deepEqual(catalog.en['translation:hello'],['Hello ',['name']]);assert.match(catalogModuleCode(valid,'translation'),/export const en=/);
 for(const[source,code]of [["const en=load();const zh={};",'H5_CATALOG_LITERAL_REQUIRED'],["const en={...remote};const zh={};",'H5_CATALOG_STRING_REQUIRED'],["const en={value:42};const zh={};",'H5_CATALOG_STRING_REQUIRED'],["const en={same:'first',same:'second'};const zh={};",'H5_CATALOG_DUPLICATE_ID'],["const en={value:'{{ user.name }}'};const zh={};",'H5_CATALOG_INTERPOLATION_INVALID']])assert.throws(()=>compileH5Catalog(source,'translation'),{message:code});
});

test('H5 catalog compiler rejects missing bilingual entries before emitting a browser module',async()=>{
 const loader=createH5PureModuleLoader(),{catalogModuleCode}=await import(await loader.moduleUrl('../compile-i18n.ts'));
 for(const source of ["const en={hello:'Hello'};const zh={};","const en={};const zh={hello:'你好'};","const en={hello:'Hello'};const zh={other:'你好'};","const en={};const zh={};"])assert.throws(()=>catalogModuleCode(source,'help'),{message:'H5_CATALOG_KEYS_MISMATCH'});
});

test('H5 catalog compiler validates actual compiled parameters while permitting translation order and repetition',async()=>{
 const loader=createH5PureModuleLoader(),{compileH5Catalog}=await import(await loader.moduleUrl('../compile-i18n.ts'));
 for(const [english,chinese]of [['Hello {{name}}','你好'],['Hello','你好，{{name}}'],['Hello {{name}}','你好，{{user}}'],['Hello {name}','你好，{user}'],['Hello {{name}}',"你好，'{name}'"]]){
  const source='const en={hello:'+JSON.stringify(english)+'};const zh={hello:'+JSON.stringify(chinese)+'};';assert.throws(()=>compileH5Catalog(source,'translation'),{message:'H5_CATALOG_PARAMETERS_MISMATCH'});
 }
 const catalog=compileH5Catalog("const en={hello:'{{first}} {{last}} {{first}}'};const zh={hello:'{{last}}，{{first}}'};",'translation');assert.deepEqual(catalog.zh['translation:hello'],[['last'],'，',['first']]);
});

test('H5 Lingui facade keeps English fallback unknown-key behavior and isolated explicit-language reads',async()=>{
 const loader=createH5PureModuleLoader(),{compileH5Catalog}=await import(await loader.moduleUrl('../compile-i18n.ts')),{createI18nAdapter}=await import(await loader.moduleUrl('i18n-adapter.ts'));
 const catalog=compileH5Catalog("const en={hello:'Hello {{name}}',fallback:'Fallback {{count}}'};const zh={hello:'你好，{{name}}',fallback:'回退 {{count}}'};",'translation');delete catalog.zh['translation:fallback'];const{i18n}=createI18nAdapter({en:catalog.en,'zh-CN':catalog.zh},'zh-CN');
 assert.equal(i18n.t('hello',{name:'Synthetic'}),'你好，Synthetic');assert.equal(i18n.t('fallback',{count:0}),'Fallback 0');assert.equal(i18n.t('future:absent'),'absent');assert.equal(i18n.t('absent'),'absent');
 assert.equal(i18n.t('hello',{lng:'en',name:'Synthetic'}),'Hello Synthetic');assert.equal(i18n.language,'zh-CN');await i18n.changeLanguage('fr');assert.equal(i18n.language,'en');assert.equal(i18n.t('hello',{lng:'zh-TW',name:'合成'}),'你好，合成');assert.equal(i18n.language,'en');
 const late=compileH5Catalog("const en={late:'Late {{name}}'};const zh={late:'延后 {{name}}'};",'voice');i18n.addResourceBundle('en','voice',late.en);i18n.addResourceBundle('zh-CN','voice',late.zh);assert.equal(i18n.t('voice:late',{lng:'zh-CN',name:'合成'}),'延后 合成');assert.equal(i18n.t('voice:late',{name:'Synthetic'}),'Late Synthetic');
 await i18n.changeLanguage('zh-Hant');assert.equal(i18n.language,'zh-CN');assert.equal(i18n.t('fallback',{count:2}),'Fallback 2');
});

test('H5 official language subscription observes complete lazy fallback state and releases its listener',async()=>{
 const loader=createH5PureModuleLoader(),{compileH5Catalog}=await import(await loader.moduleUrl('../compile-i18n.ts')),{createI18nAdapter}=await import(await loader.moduleUrl('i18n-adapter.ts'));
 const catalog=compileH5Catalog("const en={label:'English'};const zh={label:'中文'};",'translation'),{instance,i18n}=createI18nAdapter({en:catalog.en,'zh-CN':catalog.zh},'zh-CN'),observed:string[]=[];
 const unsubscribe=instance.on('change',()=>observed.push(i18n.language+'|'+i18n.t('label')+'|'+i18n.t('help:late')));
 try{const late=compileH5Catalog("const en={late:'Available'};const zh={late:'可用'};",'help');i18n.addResourceBundle('en','help',late.en);assert.deepEqual(observed,['zh-CN|中文|Available']);await i18n.changeLanguage('en');assert.equal(observed.at(-1),'en|English|Available');unsubscribe();const count=observed.length;await i18n.changeLanguage('zh-CN');assert.equal(observed.length,count);}finally{unsubscribe();}
});

test('H5 official React Provider renders lazy namespaces locale changes fallback and escaped interpolation',async t=>{
 const loader=createH5PureModuleLoader(),{default:i18n}=await import(await loader.moduleUrl('i18n.ts')),{I18nProvider,useTranslation}=await import(await loader.moduleUrl('i18n-react.ts')),{compileH5Catalog}=await import(await loader.moduleUrl('../compile-i18n.ts')),{createElement}=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
 const render=()=>renderToStaticMarkup(createElement(I18nProvider,null,createElement(function Label(){const{t:base,i18n:state}=useTranslation(),{t:help}=useTranslation('help');return createElement('div',{'data-language':state.language},base('greetingMorning',{name:'<SYN &>'}),'|',help('checksPrinter'),'|',help('englishOnly',{count:3}));})));
 await i18n.changeLanguage('en');assert.equal(i18n.t('help:checksPrinter'),'checksPrinter','A lazy namespace must not be installed by base startup');const initial=render();assert.match(initial,/Good morning, &lt;SYN &amp;&gt;/);assert.doesNotMatch(initial,/<SYN/);assert.match(initial,/checksPrinter/);
 const late=compileH5Catalog("const en={englishOnly:'Fallback {{count}}'};const zh={englishOnly:'回退 {{count}}'};",'help');i18n.addResourceBundle('en','help',late.en);await import(await loader.moduleUrl('components/help-messages.ts'));const english=render();assert.match(english,/Printer paper jam/);assert.match(english,/Fallback 3/);
 await i18n.changeLanguage('zh-CN');const chinese=render();assert.match(chinese,/data-language="zh-CN"/);assert.match(chinese,/早上好，&lt;SYN &amp;&gt;/);assert.match(chinese,/打印机卡纸/);assert.match(chinese,/Fallback 3/);t.diagnostic('ACTUAL_REACT19_SSR_PROVIDER_ONLY: official context/hook rendering is exercised; client commits and browser effects remain outside this Node test.');
});

test('H5 actual greeting subscription owns one boundary timer and releases hidden and unmounted resources',async t=>{
 const {subscribeGreeting}=await import(await moduleUrl('hooks/useGreeting.ts')),names=['document','window','setTimeout','clearTimeout'],descriptors=new Map(names.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
 const tracked=()=>{const events=new EventTarget(),listeners=new Map<string,Set<(event:Event)=>void>>();return{addEventListener(type:string,callback:(event:Event)=>void){events.addEventListener(type,callback);const values=listeners.get(type)??new Set();values.add(callback);listeners.set(type,values);},removeEventListener(type:string,callback:(event:Event)=>void){events.removeEventListener(type,callback);listeners.get(type)?.delete(callback);},dispatchEvent:(event:Event)=>events.dispatchEvent(event),count:()=>[...listeners.values()].reduce((sum,values)=>sum+values.size,0)};};
 const document=Object.assign(tracked(),{visibilityState:'visible'}),window=tracked(),timers=new Map<number,{callback:()=>void;delay:number}>(),values:string[]=[];let next=0,now=Date.parse('2026-10-22T11:59:59.750+08:00'),cleanup:(()=>void)|undefined;
 Object.defineProperties(globalThis,{document:{configurable:true,value:document},window:{configurable:true,value:window},setTimeout:{configurable:true,value:(callback:()=>void,delay:number)=>{const id=++next;timers.set(id,{callback,delay});return id;}},clearTimeout:{configurable:true,value:(id:number)=>timers.delete(id)}});t.mock.method(Date,'now',()=>now);
 const onlyTimer=()=>{assert.equal(timers.size,1);const entry=timers.entries().next().value;assert.ok(entry);return entry;};
 try{
  cleanup=subscribeGreeting((value:string)=>values.push(value));assert.ok(cleanup);assert.deepEqual(values,['greetingMorning']);const[id,first]=onlyTimer();assert.equal(first.delay,250);timers.delete(id);now+=250;first.callback();assert.equal(values.at(-1),'greetingAfternoon');assert.equal(onlyTimer()[1].delay,6*3600000);
  document.visibilityState='hidden';document.dispatchEvent(new Event('visibilitychange'));assert.equal(timers.size,0);const count=values.length;now=Date.parse('2026-10-22T20:30:00+08:00');window.dispatchEvent(new Event('pageshow'));assert.equal(values.length,count);
  document.visibilityState='visible';document.dispatchEvent(new Event('visibilitychange'));assert.equal(values.at(-1),'greetingEvening');assert.equal(onlyTimer()[1].delay,8.5*3600000);window.dispatchEvent(new Event('pageshow'));window.dispatchEvent(new Event('focus'));const late=onlyTimer()[1].callback;
  cleanup();assert.equal(timers.size,0);assert.equal(document.count(),0);assert.equal(window.count(),0);const after=values.length;late();assert.equal(values.length,after);assert.equal(timers.size,0);cleanup();
  t.diagnostic('ACTUAL_GREETING_SUBSCRIPTION_CLOSURE_ONLY: timer/listener execution and cleanup are real; React commits and browser lifecycle are not measured.');
 }finally{cleanup?.();for(const[name,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else Reflect.deleteProperty(globalThis,name);}}
});

test('H5 greeting state and its actual effect stay within the current Home heading leaf',async t=>{
 const actual=await readFile(resolve(sourceRoot,'app/h5/src/hooks/useGreeting.ts'),'utf8'),home=createSourceFile('Home.tsx',await readFile(resolve(sourceRoot,'app/h5/src/pages/Home.tsx'),'utf8'),ScriptTarget.Latest,true,ScriptKind.TSX);
 const functions=home.statements.filter(isFunctionDeclaration),heading=functions.find(node=>node.name?.text==='GreetingHeading'),page=functions.find(node=>node.name?.text==='Home');assert.ok(heading?.body);assert.ok(page?.body);
 const count=(node:Node,match:(value:Node)=>boolean)=>{let total=0;const visit=(value:Node)=>{if(match(value))total++;forEachChild(value,visit);};visit(node);return total;};
 const callsGreeting=(node:Node)=>isCallExpression(node)&&isIdentifier(node.expression)&&node.expression.text==='useGreeting';
 assert.equal(count(heading.body,callsGreeting),1);assert.equal(count(page.body,callsGreeting),0);assert.equal(count(page.body,node=>isJsxSelfClosingElement(node)&&isIdentifier(node.tagName)&&node.tagName.text==='GreetingHeading'),1);
 const reactURL='data:text/javascript;base64,'+Buffer.from("let effect,deps,initial;const changes=[];export function useState(value){initial=typeof value==='function'?value():value;return[initial,value=>changes.push(value)];}export function useEffect(value,dependencies){effect=value;deps=dependencies;}export function take(){if(!effect)throw new Error('Greeting effect was not registered');const value=effect;effect=undefined;return value;}export function snapshot(){return{initial,changes:[...changes],deps};}").toString('base64');
 const effects:{take:()=>()=>void|(()=>void);snapshot:()=>{initial:string;changes:string[];deps:unknown[]}}=await import(reactURL),loader=createH5PureModuleLoader({overrides:{'hooks/useGreeting.ts':actual.replace("'react'",JSON.stringify(reactURL))}}),hook=await import(await loader.moduleUrl('hooks/useGreeting.ts'));
 const descriptors=new Map(['document','window'].map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)])),document=Object.assign(new EventTarget(),{visibilityState:'visible'}),window=new EventTarget();let now=Date.parse('2026-10-22T06:00:00+08:00'),cleanup:(()=>void)|undefined;
 Object.defineProperties(globalThis,{document:{configurable:true,value:document},window:{configurable:true,value:window}});t.mock.method(Date,'now',()=>now);
 try{
  assert.equal(hook.useGreeting(),'greetingMorning');assert.deepEqual(effects.snapshot(),{initial:'greetingMorning',changes:[],deps:[]});const mounted=effects.take()();assert.equal(typeof mounted,'function');if(!mounted)assert.fail('Greeting effect must return its subscription cleanup');cleanup=mounted;assert.deepEqual(effects.snapshot().changes,['greetingMorning']);
  cleanup();cleanup=undefined;now=Date.parse('2026-10-22T13:00:00+08:00');document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));assert.deepEqual(effects.snapshot().changes,['greetingMorning']);
  t.diagnostic('ACTUAL_USE_GREETING_EFFECT_CLOSURE_AND_AST_OWNERSHIP_ONLY: no React commit count or browser rendering claim.');
 }finally{cleanup?.();for(const[name,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else Reflect.deleteProperty(globalThis,name);}}
});
test('H5 media admission applies per-kind counts, bounded duration, MIME and aggregate size',async()=>{
 const media=await import(await moduleUrl('lib/media.ts'));
 const image={kind:'IMAGE',byteSize:10*1024*1024,mimeType:'image/jpeg',durationMs:null};
 const voice={kind:'VOICE',byteSize:null,mimeType:'audio/amr',durationMs:60_000};
 assert.equal(media.validateMedia(image,[]),null);
 assert.equal(media.validateMedia(voice,[]),null);
 assert.equal(media.validateMedia(voice,[voice]),'mediaLimit');
 assert.equal(media.validateMedia({...voice,durationMs:60_001},[]),'mediaLimit');
 assert.equal(media.validateMedia({...voice,durationMs:null},[]),'mediaLimit');
 assert.equal(media.validateMedia({...image,mimeType:'image/svg+xml'},[]),'mediaInvalid');
 assert.equal(media.validateMedia({...image,mimeType:'image/heic'},[]),'mediaInvalid');
 assert.equal(media.validateMedia({...image,byteSize:10*1024*1024+1},[]),'mediaLimit');
 assert.equal(media.validateMedia({...image,byteSize:1},[image,image,image,image]),'mediaLimit');
 assert.equal(media.validateMedia({...image,byteSize:0},[]),'mediaLimit');
 assert.equal(media.hasFaultMaterial('  ',[]),false);
 assert.equal(media.hasFaultMaterial('', ['uploaded-ref']),true);
 assert.equal(media.hasFaultMaterial('显示错误代码',[]),true);
});
test('H5 timeline keeps external safe summaries and orders loaded facts by their actual epoch',async()=>{
 const timeline=await import(await moduleUrl('lib/timeline.ts'));
 const accepted={event_type:'REQUEST_ACCEPTED',summary:'报修已收到',occurred_epoch_ms:'100',occurred_at:'2026-10-20 14:32:00',ticket:null};
 const updated={...accepted,event_type:'TICKET_UPDATED',summary:'工作人员已完成本轮处理：已测试打印',occurred_epoch_ms:'200'};
 const input=[accepted,updated];const rows=timeline.latestFirst(input);
 assert.equal(rows[0],updated);assert.equal(input[0],accepted,'presentation must not mutate the cached API page');
 assert.deepEqual(timeline.timelinePresentation(updated),{titleKey:'eventUpdated',summary:updated.summary});
 assert.deepEqual(timeline.timelinePresentation({...updated,event_type:'FUTURE_SAFE_EVENT'}),{titleKey:null,summary:updated.summary});
});
test('H5 detail distinguishes milestones, same-state supplements and two completion results without inventing partial round numbers',async()=>{
 const {timelineRows,latestFirst}=await import(await moduleUrl('lib/timeline.ts'));
 const at=(minute:number,status:string,summary='工单状态已更新',event_type='TICKET_UPDATED')=>Object.freeze({
  event_type,summary,occurred_at:'2026-12-18 10:'+String(minute).padStart(2,'0')+':00',
  occurred_epoch_ms:String(Date.UTC(2026,11,18,2,minute)),ticket:status?{ticket_no:'SYNTHETIC',status}:null
 });
 const input=Object.freeze([
  at(33,'COMPLETED','工作人员已完成本轮处理：已更换模拟纸盒'),at(33,'IN_PROGRESS'),at(33,'ACCEPTED'),
  at(31,'REOPENED'),at(24,'COMPLETED','工作人员已完成本轮处理：已清理进纸口'),
  at(20,'IN_PROGRESS','工单资料已更新'),at(20,'','补充说明已收到','SUPPLEMENT_ACCEPTED'),
  at(19,'IN_PROGRESS','已恢复处理'),at(19,'','补充说明已收到','SUPPLEMENT_ACCEPTED'),
  at(15,'WAITING_REQUESTER'),at(14,'IN_PROGRESS'),at(14,'ACCEPTED'),
  at(9,'','报修已收到','REQUEST_ACCEPTED'),at(9,'QUEUED','工单已创建','TICKET_CREATED'),at(9,'','报修正在处理中','PROCESSING')
 ]);
 const ordered=latestFirst(input);
 const rows=timelineRows(ordered,null,true);
 type Row={event:unknown;titleKey:string|null;summary:string;icon:string;round:number};
 assert.deepEqual(rows.map((row:Row)=>row.event),ordered);
 assert.deepEqual(rows.map((row:Row)=>row.titleKey),[
  'eventCompleted','eventStarted','eventAssigned','eventReopened','eventCompleted','eventInformation','eventSupplement',
  'eventResumed','eventSupplement','eventWaiting','eventStarted','eventAssigned','eventRegistered','eventCreated','eventSubmitted'
 ]);
 assert.deepEqual(rows.filter((row:Row)=>row.summary).map((row:Row)=>[row.round,row.summary,row.icon]),
  [[2,'已更换模拟纸盒','check_circle'],[1,'已清理进纸口','check_circle']]);
 assert.deepEqual([rows[6].supplement,rows[8].supplement],[2,1]);
 assert.ok(timelineRows(ordered.slice(0,10),null,false).every((row:{supplement:number})=>row.supplement===0));
 assert.equal(rows[3].icon,'replay');assert.equal(rows[9].icon,'chat');
 assert.ok(timelineRows(ordered.slice(0,10),null,false).every((row:Row)=>row.round===0));
 const [future,unknown,closed]=timelineRows([at(25,'UNRECOGNIZED','安全摘要'),at(24,'','保留摘要','FUTURE_SAFE_EVENT'),at(23,'DISMISSED')],null,true);
 assert.equal(future.summary,'安全摘要');assert.equal(unknown.titleKey,null);assert.equal(unknown.summary,'保留摘要');assert.equal(closed.titleKey,'eventDismissed');
});
test('H5 timeline presents closed-out Ticket updates as report closed and the next active update as accepted again',async()=>{
 const timeline=await import(await moduleUrl('lib/timeline.ts'));
 const at=(event_type:string,status:string|null,epoch:string,summary='工单状态已更新')=>({event_type,summary,occurred_epoch_ms:epoch,occurred_at:'2026-10-20 14:32:00',ticket:status===null?null:{ticket_no:'SYNTHETIC',status}});
 const created=at('TICKET_CREATED','QUEUED','100','工单已创建'),firstClose=at('TICKET_UPDATED','DISMISSED','200'),restored=at('TICKET_UPDATED','IN_PROGRESS','300'),duplicate=at('TICKET_UPDATED','DISMISSED','400');
 const input=[duplicate,restored,firstClose,created],snapshot=structuredClone(input);
 assert.deepEqual(timeline.timelinePresentations(input,'公开重复说明（合成）',true),[{titleKey:'eventDismissed',summary:'公开重复说明（合成）'},{titleKey:'eventRestored',summary:''},{titleKey:'eventDismissed',summary:'',summaryKey:'eventDismissedDefault'},{titleKey:'eventCreated',summary:'工单已创建'}]);
 assert.deepEqual(input,snapshot,'presentation must not mutate the cached API page');
 // Partial history: the current note is never attached to an older loaded closure.
 assert.deepEqual(timeline.timelinePresentations([firstClose,created],'公开重复说明（合成）',false)[0],{titleKey:'eventDismissed',summary:'',summaryKey:'eventDismissedDefault'});
 assert.deepEqual(timeline.timelinePresentations([restored,firstClose,created],'公开重复说明（合成）',true)[1],{titleKey:'eventDismissed',summary:'',summaryKey:'eventDismissedDefault'},'a closure followed by a newer Ticket fact is not the current closure');
 assert.deepEqual(timeline.timelinePresentations(input,'公开重复说明（合成）',false)[0],{titleKey:'eventDismissed',summary:'',summaryKey:'eventDismissedDefault'},'unloaded newer pages keep the neutral text');
 assert.deepEqual(timeline.timelinePresentations([duplicate,created],null)[0],{titleKey:'eventDismissed',summary:'',summaryKey:'eventDismissedDefault'});
 // A completion or an intake fact after a closure is not a restore; unrelated Ticket updates keep their safe summary.
 const completed=at('TICKET_UPDATED','COMPLETED','500','工作人员已完成本轮处理：（合成）'),processing=at('PROCESSING',null,'250','报修正在处理中'),started=at('TICKET_UPDATED','IN_PROGRESS','260');
 assert.deepEqual(timeline.timelinePresentations([completed,firstClose]).map((view:{titleKey:string|null})=>view.titleKey),['eventUpdated','eventDismissed']);
 assert.deepEqual(timeline.timelinePresentations([started,processing,firstClose]).map((view:{titleKey:string|null})=>view.titleKey),['eventUpdated','processing','eventDismissed']);
 assert.deepEqual(timeline.timelinePresentations([started,created]),[{titleKey:'eventUpdated',summary:'工单状态已更新'},{titleKey:'eventCreated',summary:'工单已创建'}]);
 for(const absent of [null,undefined,'','已关闭'])assert.equal(timeline.reporterClosureNote(absent),null);
 assert.equal(timeline.reporterClosureNote('您反映的问题不属于信息科受理范围，建议联系相关部门处理。'),'您反映的问题不属于信息科受理范围，建议联系相关部门处理。');
});

test('H5 same-epoch initial stages read Received, Ticket created, In progress from bottom to top',async()=>{
 const {latestFirst}=await import(await moduleUrl('lib/timeline.ts'));
 const event=(event_type:string,suffix='')=>({event_type,summary:'SYNTHETIC_'+event_type+suffix,occurred_at:'2026-10-22 10:00:00',occurred_epoch_ms:'1792634400000',ticket:null});
 const received=event('REQUEST_ACCEPTED'),created=event('TICKET_CREATED'),processing=event('PROCESSING');
 for(const input of [[received,processing,created],[received,created,processing],[processing,received,created],[processing,created,received],[created,received,processing],[created,processing,received]]){
  const snapshot=[...input];assert.deepEqual(latestFirst(input),[processing,created,received]);assert.deepEqual(input,snapshot);
 }
 const laterProcessing=event('PROCESSING','-second');assert.deepEqual(latestFirst([received,processing,created,laterProcessing]),[processing,laterProcessing,created,received]);
});

test('H5 semantic ties preserve different epochs and unrelated safe event slots',async()=>{
 const {latestFirst}=await import(await moduleUrl('lib/timeline.ts'));
 const event=(event_type:string,epoch='1792634400000')=>({event_type,summary:'SYNTHETIC_'+event_type,occurred_at:'2026-10-22 10:00:00',occurred_epoch_ms:epoch,ticket:null});
 const received=event('REQUEST_ACCEPTED'),created=event('TICKET_CREATED'),processing=event('PROCESSING'),future=event('FUTURE_SAFE_EVENT'),supplement=event('SUPPLEMENT_ACCEPTED'),updated=event('TICKET_UPDATED');
 assert.deepEqual(latestFirst([received,future,processing,supplement,created,updated]),[processing,future,created,supplement,received,updated]);
 const newer=event('REQUEST_ACCEPTED','1792634400001'),older=event('PROCESSING','1792634399999');assert.deepEqual(latestFirst([older,created,newer]),[newer,created,older]);
});

test('H5 flattened timeline pages reorder only same-epoch display stages without mutating cursors or late facts',async()=>{
 const {latestFirst}=await import(await moduleUrl('lib/timeline.ts'));
 const event=(event_type:string,epoch='1792634400000')=>Object.freeze({event_type,summary:'SYNTHETIC_'+event_type,occurred_at:'2026-10-22 10:00:00',occurred_epoch_ms:epoch,ticket:null});
 const received=event('REQUEST_ACCEPTED'),created=event('TICKET_CREATED'),processing=event('PROCESSING'),older=event('TICKET_UPDATED','1792634399999');
 const pages=Object.freeze([Object.freeze({items:Object.freeze([received,created]),next_cursor:'synthetic.cursor'}),Object.freeze({items:Object.freeze([older,processing]),next_cursor:null})]);
 const before=JSON.stringify(pages);assert.deepEqual(latestFirst(pages.flatMap(page=>page.items)),[processing,created,received,older]);assert.equal(JSON.stringify(pages),before);
});
test('H5 recovery requires the same original UUID and never treats UNKNOWN or an unrelated result as committed',async()=>{
 const receipts=await import(await moduleUrl('lib/command.ts'));
 const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const receipt={status:'ACCEPTED',client_command_id:id,request_ref:'x'.repeat(32)};
 assert.equal(receipts.acceptedReceipt(receipt,id),true);
 assert.equal(receipts.acceptedReceipt({ok:true,receipt},id),true);
 assert.equal(receipts.acceptedReceipt(receipt,other),false);
 assert.equal(receipts.confirmedReceipt({state:'UNKNOWN',client_command_id:id},id),false);
 assert.equal(receipts.confirmedReceipt({state:'COMMITTED',client_command_id:id,result:{ok:true}},id),true);
 assert.equal(receipts.confirmedReceipt({state:'COMMITTED',client_command_id:other,result:{ok:true}},id),false);
 assert.equal(receipts.confirmedReceipt({state:'COMMITTED',client_command_id:id,result:{ok:true,client_command_id:other}},id),false);
 assert.equal(receipts.confirmedReceipt({state:'COMMITTED',result:{ok:true}},id),false);
 assert.equal(receipts.confirmedReceipt({ok:true,receipt},id),true);
});
// Replaces the retired V1 fixture feedback cases (Issue 179): the current H5 Web feedback
// sends one guarded POST, and a lost response recovers only by GET on the original UUID.
test('H5 Web reporter feedback posts once with its original UUID and a lost response recovers only by GET on the same purpose receipt',async t=>{
 const loader=createH5PureModuleLoader(),client=await import(await loader.moduleUrl('api/client.ts')),{detailReceipt}=await import(await loader.moduleUrl('hooks/detail-command-receipt.ts'));
 const id='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444',ref='f'.repeat(32),round='c'.repeat(32);
 const input={schema_version:1 as const,client_command_id:id,feedback:'STILL_UNRESOLVED' as const,expected_ticket_version:7,completed_round_ref:round};
 const result={ok:true,replayed:false,request_ref:ref,completed_round_ref:round,reopened_round_no:2,ticket:{ticket_no:'T-SYNTHETIC',status:'REOPENED',version:8}};
 const calls:{url:string;options:RequestInit}[]=[];let respond:(url:string)=>Promise<Response>=async()=>{throw new TypeError('SIMULATED_COMMITTED_RESPONSE_LOSS');};
 t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],options:RequestInit={})=>{calls.push({url:String(input),options});return respond(String(input));});
 const lost=await client.api.feedback(ref,input,'csrf-feedback').then(()=>null,(error:unknown)=>error);
 assert.ok(lost,'a lost response must not resolve as a result');assert.equal(client.isUnknownResult(lost),true,'a lost committed response stays UNKNOWN rather than rejected');
 assert.equal(calls.length,1);const post=calls[0];assert.ok(post);
 assert.equal(post.url,'/api/yixiaoxiu/requests/'+ref+'/feedback');assert.equal(post.options.method,'POST');
 const headers=new Headers(post.options.headers);assert.equal(headers.get('x-csrf-token'),'csrf-feedback');assert.equal(headers.get('idempotency-key'),id);assert.equal(headers.get('if-match'),'"7"');
 assert.deepEqual(JSON.parse(String(post.options.body)),input);
 respond=async()=>Response.json({client_command_id:id,request_ref:ref,state:'COMMITTED',result:{...result,replayed:true}});
 const recovered=await client.api.feedbackCommand(ref,id);
 assert.equal(calls.length,2);const get=calls[1];assert.ok(get);
 assert.equal(get.url,'/api/yixiaoxiu/requests/'+ref+'/feedback/commands/'+id);assert.equal(get.options.method??'GET','GET');assert.equal(get.options.body??null,null);
 assert.equal(calls.filter(call=>call.options.method==='POST').length,1,'recovery never sends the feedback again');
 const confirm=detailReceipt(id,ref,'FEEDBACK',round);
 assert.equal(confirm(recovered,'recover'),true);
 assert.equal(confirm(result,'execute'),true);
 assert.equal(confirm({client_command_id:id,request_ref:ref,state:'UNKNOWN'},'recover'),false,'UNKNOWN is never committed');
 assert.equal(confirm({...(recovered as object),client_command_id:other},'recover'),false,'another UUID is never this command');
 assert.equal(confirm({...(recovered as object),request_ref:'g'.repeat(32)},'recover'),false,'another request is never this command');
 assert.equal(confirm({client_command_id:id,request_ref:ref,state:'COMMITTED',result:{...result,completed_round_ref:'d'.repeat(32)}},'recover'),false,'another completed round is never this feedback');
 assert.equal(detailReceipt(id,ref,'FEEDBACK',round)({...result,completed_round_ref:'d'.repeat(32)},'execute'),false);
});
test('H5 V2 transport uses current routes, source filters, CSRF and the original command UUID',async()=>{
 const client=await import(await moduleUrl('api/client.ts'));
 const originalFetch=globalThis.fetch;
 const calls:{url:string;options:RequestInit}[]=[];
 const id='11111111-1111-4111-8111-111111111111';
 Object.defineProperty(globalThis,'fetch',{configurable:true,value:async(url:string,options:RequestInit={})=>{
  calls.push({url:String(url),options});
  if(String(url).endsWith('/requests'))return new Response(JSON.stringify({ok:true,replayed:false,receipt:{client_command_id:id,status:'ACCEPTED',request_ref:'r'.repeat(32),intake_no:'SYNTHETIC-1',accepted_revision:'1',accepted_at:'2026-10-20 12:00:00',accepted_epoch_ms:'1792468800000'}}),{status:202});
  return new Response(JSON.stringify({items:[],next_cursor:null}),{status:200});
 }});
 try{
  await client.api.reports({q:'打印',status:'ACTIVE',source:'WEB'},null);
  const first=calls[0];assert.ok(first);
  const url=new URL(first.url,'http://localhost');
  assert.equal(url.searchParams.get('search'),'打印');
  assert.equal(url.searchParams.has('q'),false);
  assert.equal(url.searchParams.get('source'),'WEB');
  assert.equal(new Headers(first.options.headers).get('accept'),'application/vnd.yixiaoxiu.v2+json');
  assert.equal(first.options.credentials,'same-origin');
  await client.api.submit({schema_version:2,client_command_id:id,intent:'CONTACT_REQUEST',description:null,location:{text:null,unknown:true},media_refs:[]},'csrf');
  const second=calls[1];assert.ok(second);
  assert.equal(second.options.method,'POST');
  const headers=new Headers(second.options.headers);
  assert.equal(headers.get('x-csrf-token'),'csrf');
  assert.equal(headers.get('idempotency-key'),id);
  assert.deepEqual(JSON.parse(String(second.options.body)),{schema_version:2,client_command_id:id,intent:'CONTACT_REQUEST',description:null,location:{text:null,unknown:true},media_refs:[]});
 }finally{globalThis.fetch=originalFetch;}
});
test('H5 invalidates protected state for 401/403 and preserves recoverability for 503/network failures',async()=>{
 const client=await import(await moduleUrl('api/client.ts'));
 const originalFetch=globalThis.fetch;let lost=0;
 const listener=()=>{lost+=1;};client.authLost.addEventListener('lost',listener);
 try{
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async()=>new Response(JSON.stringify({error:{code:'YXX_ENTRY_UNAVAILABLE',retryable:true}}),{status:503})});
  await assert.rejects(()=>client.api.bootstrap(),error=>{assert.ok(error!==null&&typeof error==='object'&&'status'in error&&'code'in error);assert.equal(error.status,503);assert.equal(error.code,'YXX_ENTRY_UNAVAILABLE');return true;});
  assert.equal(lost,0);assert.equal(client.isUnknownResult(new client.ApiError(503,'YXX_ENTRY_UNAVAILABLE')),true);
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async()=>new Response(JSON.stringify({error:{code:'YXX_MEMBER_FORBIDDEN'}}),{status:403})});
  await assert.rejects(()=>client.api.bootstrap());assert.equal(lost,1);
  assert.equal(client.isUnknownResult(new TypeError('network unavailable')),true);
  assert.equal(client.isUnknownResult(new client.ApiError(409,'CONFLICT')),false);
  assert.equal(client.isConflict(new client.ApiError(409,'CONFLICT')),true);
 }finally{client.authLost.removeEventListener('lost',listener);globalThis.fetch=originalFetch;}
});

test('H5 decodes actual command receipts and never fabricates media success from an empty response',async()=>{
 const {actionDecoders:decoders}=await import(await moduleUrl('api/action-decode.ts'));
 const {InvalidResponse}=await import(await moduleUrl('api/guards.ts'));
 const client=await import(await moduleUrl('api/client.ts')),originalFetch=globalThis.fetch;
 const id='11111111-1111-4111-8111-111111111111';
 const receipt={client_command_id:id,status:'ACCEPTED',request_ref:'r'.repeat(32),intake_no:'SYNTHETIC-1',accepted_revision:'1',accepted_at:'2026-10-20 12:00:00',accepted_epoch_ms:'1792468800000'};
 assert.equal(decoders.receipt({ok:true,replayed:false,receipt}),receipt);
 assert.throws(()=>decoders.receipt({client_command_id:id,status:'ACCEPTED',request_ref:'r'.repeat(32)}),InvalidResponse);
 assert.throws(()=>decoders.command({state:'COMMITTED',client_command_id:id,result:{ok:true}}),InvalidResponse);
 assert.throws(()=>decoders.upload(undefined),InvalidResponse);
 assert.throws(()=>decoders.upload({media_ref:'synthetic',kind:'FUTURE'}),InvalidResponse);
 const input={schema_version:1,client_command_id:id,kind:'IMAGE',mime_type:'image/png',byte_size:1,duration_ms:null};
 try{
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async()=>new Response(null,{status:204})});
  await assert.rejects(()=>client.api.reserve(input,'csrf'),{code:'INVALID_RESPONSE'});
  assert.equal(await client.api.cancelUpload('synthetic','csrf',id),undefined,'a documented no-content cancellation is successful');
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async()=>Response.json({ok:true})});
  assert.equal(await client.api.cancelUpload('synthetic','csrf',id),undefined);
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async()=>Response.json({ok:true,replayed:false,receipt:{...receipt,client_command_id:'22222222-2222-4222-8222-222222222222'}})});
  await assert.rejects(()=>client.api.submit({schema_version:2,client_command_id:id,intent:'CONTACT_REQUEST',description:null,location:{text:null,unknown:true},media_refs:[]},'csrf'),{code:'INVALID_RECEIPT'});
 }finally{globalThis.fetch=originalFetch;}
});

for(const change of ['generation','signal']as const)test('H5 '+change+' change during a pending actual action import prevents any POST',async t=>{
 const value=await pendingActionImport(t),controller=new AbortController(),pending=change==='generation'?value.client.api.submit(actionProbeInput,'synthetic-csrf'):value.client.api.reserve({schema_version:1,client_command_id:actionProbeId,kind:'VOICE',mime_type:'audio/webm',byte_size:100,duration_ms:2000},'synthetic-csrf',controller.signal);void pending.catch(()=>undefined);
 try{await value.loading(pending);if(change==='generation')value.client.advanceAuthGeneration();else controller.abort();value.release();await assert.rejects(pending,{name:'AbortError'});assert.equal(value.calls.length,0);}finally{value.release();await pending.catch(()=>undefined);}
});

test('H5 a late failed action import reports cancellation after scope change rather than a new-scope load error',async t=>{
 const value=await pendingActionImport(t),pending=value.client.api.submit(actionProbeInput,'synthetic-csrf');void pending.catch(()=>undefined);
 try{await value.loading(pending);value.client.advanceAuthGeneration();value.reject(new TypeError('SYNTHETIC_CHUNK_UNAVAILABLE'));await assert.rejects(pending,{name:'AbortError'});assert.equal(value.calls.length,0);}finally{value.release();await pending.catch(()=>undefined);}
});

test('H5 pending action imports preserve the original serialized body UUID and version',async t=>{
 const value=await pendingActionImport(t),input={...actionProbeInput,location:{text:'SYNTHETIC_ORIGINAL',unknown:false},media_refs:['synthetic-original']},urge={schema_version:1,client_command_id:actionProbeId,expected_ticket_version:7},originalBody=JSON.stringify(input),originalUrge=JSON.stringify(urge);
 t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],options:RequestInit={})=>{value.calls.push({url:String(input),options});return Response.json(String(input).endsWith('/urge')?{ok:true,replayed:false,client_command_id:actionProbeId,request_ref:actionProbeReceipt.request_ref,purpose:'URGE',accepted_at:actionProbeReceipt.accepted_at,accepted_epoch_ms:actionProbeReceipt.accepted_epoch_ms}:actionProbeReceipt);});
 const submitted=value.client.api.submit(input,'synthetic-csrf'),urged=value.client.api.urge(actionProbeReceipt.request_ref,urge,'synthetic-csrf');void submitted.catch(()=>undefined);void urged.catch(()=>undefined);
 try{
  await value.loading(submitted);input.client_command_id='22222222-2222-4222-8222-222222222222';input.description='SYNTHETIC_CHANGED';input.location.text='SYNTHETIC_CHANGED';input.media_refs.push('synthetic-changed');urge.expected_ticket_version=99;value.release();
  assert.deepEqual(await submitted,actionProbeReceipt);await urged;assert.equal(value.calls.length,2);const submittedCall=value.calls.find(call=>call.url.endsWith('/requests')),urgedCall=value.calls.find(call=>call.url.endsWith('/urge'));assert.ok(submittedCall);assert.ok(urgedCall);
  assert.equal(submittedCall.options.body,originalBody);assert.equal(new Headers(submittedCall.options.headers).get('idempotency-key'),actionProbeId);assert.equal(urgedCall.options.body,originalUrge);assert.equal(new Headers(urgedCall.options.headers).get('if-match'),'"7"');
 }finally{value.release();await Promise.allSettled([submitted,urged]);}
});

test('H5 only a local action-load error is safely retryable while same-code 503 and actual fetch rejection stay UNKNOWN',async t=>{
 const local=await pendingActionImport(t),pending=local.client.api.submit(actionProbeInput,'synthetic-csrf');void pending.catch(()=>undefined);
 try{await local.loading(pending);local.reject(new TypeError('SYNTHETIC_CHUNK_UNAVAILABLE'));await assert.rejects(pending,(error:unknown)=>{assert.ok(error instanceof local.client.ActionLoadError);assert.ok(error instanceof local.client.ApiError);assert.equal(local.client.isUnknownResult(error),false);return true;});assert.equal(local.calls.length,0);}finally{local.release();await pending.catch(()=>undefined);}
 const loader=createH5PureModuleLoader(),client=await import(await loader.moduleUrl('api/client.ts'));let sent=0;
 t.mock.method(globalThis,'fetch',async()=>{sent++;return Response.json({error:{code:'ACTION_LOAD_FAILED'}},{status:503});});
 await assert.rejects(client.api.submit(actionProbeInput,'synthetic-csrf'),(error:unknown)=>{assert.ok(error instanceof client.ApiError);assert.equal(error instanceof client.ActionLoadError,false);assert.equal(client.isUnknownResult(error),true);return true;});assert.equal(sent,1);
 t.mock.method(globalThis,'fetch',async()=>{sent++;throw new TypeError('SYNTHETIC_FETCH_FAILURE');});await assert.rejects(client.api.submit(actionProbeInput,'synthetic-csrf'),(error:unknown)=>client.isUnknownResult(error));assert.equal(sent,2,'neither real request failure is automatically retried');
});

test('H5 lazy action transport accepts only the original UUID receipt and preserves CSRF and input',async t=>{
 const loader=createH5PureModuleLoader(),client=await import(await loader.moduleUrl('api/client.ts')),calls:{url:string;options:RequestInit}[]=[];let body:unknown=actionProbeReceipt;
 t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],options:RequestInit={})=>{calls.push({url:String(input),options});return Response.json(body);});
 assert.deepEqual(await client.api.submit(actionProbeInput,'synthetic-csrf'),actionProbeReceipt);assert.equal(calls.length,1);const first=calls[0];assert.ok(first);assert.equal(first.url,'/api/yixiaoxiu/requests');assert.equal(first.options.method,'POST');const headers=new Headers(first.options.headers);assert.equal(headers.get('idempotency-key'),actionProbeId);assert.equal(headers.get('x-csrf-token'),'synthetic-csrf');assert.equal(typeof first.options.body,'string');assert.deepEqual(JSON.parse(String(first.options.body)),actionProbeInput);
 body={...actionProbeReceipt,client_command_id:'22222222-2222-4222-8222-222222222222'};await assert.rejects(client.api.submit(actionProbeInput,'synthetic-csrf'),{status:502,code:'INVALID_RECEIPT'});assert.equal(calls.length,2);
});

test('H5 detail has one aggregate shape, missing cursors and omitted thumbnail fields fail closed',async()=>{
 const {readDecoders}=await import(await moduleUrl('api/read-decode.ts'));
 const ref='r'.repeat(32);
 const body={request_ref:ref,intake_no:'SYNTHETIC',source_kind:'WEB_REQUEST',input_revision:'1',processed_revision:'1',display_status:'TICKET_CREATED',needs_action:null,safe_description:'Synthetic',supplements:[],safe_location:null,created_at:'2026-10-20 12:00:00',created_epoch_ms:'1792468800000',updated_at:'2026-10-20 12:00:00',updated_epoch_ms:'1792468800000',ticket:{ticket_no:'SYNTHETIC-1',status:'IN_PROGRESS'},safe_clarification:null,can_supplement:true,h5:{ticket_version:1,media:[],handler:null,public_progress:null,urge:{active:false,count:0,last_urged_at:null,last_urged_epoch_ms:null,next_allowed_at:null,next_allowed_epoch_ms:null,can_urge:true},evaluation:{can_evaluate:false,completed_round_ref:null,completed_round_no:null,ticket_version:1,rating:null,comment:null,evaluated_at:null,evaluated_epoch_ms:null},intent:'FAULT'}};
 const voice={media_ref:ref,kind:'VOICE',mime_type:'audio/mpeg',byte_size:200,duration_ms:1000,url:'/media',playback_status:'READY',playback_mime_type:'audio/mpeg'};
 const detail={...body,supplements_cursor:null,h5:{...body.h5,media:[{...voice,thumbnail:null}]}};
 assert.equal(readDecoders.detail(detail),detail);
 const timed=(kind:string,duration_ms:number)=>({...detail,h5:{...detail.h5,media:[{...voice,kind,duration_ms,thumbnail:null,mime_type:kind==='VIDEO'?'video/mp4':voice.mime_type}]}});
 for(const [kind,limit] of [['VOICE',60_000],['VIDEO',15_000]] as const){
  assert.doesNotThrow(()=>readDecoders.detail(timed(kind,limit)));
  assert.throws(()=>readDecoders.detail(timed(kind,limit+1)));
 }
 assert.throws(()=>readDecoders.detail({...detail,supplements_cursor:undefined}));
 assert.throws(()=>readDecoders.detail({...detail,h5:{...detail.h5,media:[voice]}}));
});

test('H5 manual chunk recovery rechecks newly created drafts and UNKNOWN fences at the click',async()=>{
 const reload=await import(await moduleUrl('lib/reload.ts')),oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),oldLocation=Object.getOwnPropertyDescriptor(globalThis,'location');
 const dataset:{h5Draft?:string;h5DetailDraft?:string;h5CommandPending?:string}={};let calls=0;
 Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:{dataset}}});Object.defineProperty(globalThis,'location',{configurable:true,value:{reload:()=>{calls++;}}});
 try{
  assert.equal(calls,0);assert.equal(reload.hasProtectedInput(),false);
  dataset.h5Draft='true';reload.reloadIfSafe();assert.equal(calls,0,'a draft created after rendering still blocks reload');
  delete dataset.h5Draft;dataset.h5CommandPending='true';reload.reloadIfSafe();assert.equal(calls,0,'a pending or UNKNOWN UUID remains protected');
  delete dataset.h5CommandPending;dataset.h5DetailDraft='true';reload.reloadIfSafe();assert.equal(calls,0,'a detail dialog draft blocks reload independently of a report draft');
  delete dataset.h5DetailDraft;reload.reloadIfSafe();assert.equal(calls,1);
 }finally{if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document');if(oldLocation)Object.defineProperty(globalThis,'location',oldLocation);else Reflect.deleteProperty(globalThis,'location');}
});


test('H5 silent OAuth reconnect is one-shot, same-origin and respects draft/UNKNOWN and return-loop guards',async()=>{
 const descriptors=new Map(['document','location','navigator'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 const redirects:string[]=[],dataset:Record<string,string>={};
 const current={search:'',replace:(url:string)=>redirects.push(url)};
 Object.defineProperties(globalThis,{document:{configurable:true,value:{documentElement:{dataset}}},location:{configurable:true,value:current},navigator:{configurable:true,value:{userAgent:'Android MicroMessenger wxwork Language/zh_CN'}}});
 try{
  const loader=createH5PureModuleLoader(),auth=await import(await loader.moduleUrl('lib/reauth.ts'));
  assert.equal(auth.isWeComClient(),true);assert.equal(auth.canReconnectAutomatically(),true);
  dataset.h5Draft='true';assert.equal(auth.reconnect('/report',{automatic:true}),false);delete dataset.h5Draft;
  dataset.h5CommandPending='true';assert.equal(auth.reconnect('/reports',{automatic:true}),false);delete dataset.h5CommandPending;
  dataset.h5DetailDraft='true';assert.equal(auth.reconnect('/requests/'+'r'.repeat(32),{automatic:true}),false);delete dataset.h5DetailDraft;
  assert.equal(auth.reconnect('/reports',{automatic:true,blocked:true}),false,'captured guard must survive component cleanup');
  current.search='?auth_return=1';assert.equal(auth.canReconnectAutomatically(),false);assert.equal(auth.reconnect('/reports',{automatic:true}),false,'failed fresh OAuth must not loop');current.search='';
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Mozilla/5.0 Chrome/132.0'}});assert.equal(auth.isWeComClient(),false);assert.equal(auth.canReconnectAutomatically(),false);assert.equal(auth.reconnect('/reports',{automatic:true}),false);
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'MicroMessenger wxwork/4.1'}});
  for(const path of ['https://attacker.invalid/','//attacker.invalid','/requests/short','/reports#foreign'])assert.equal(auth.reconnect(path),false,path);
  assert.equal(redirects.length,0);
  const route='/reports?status=ACTIVE&search='+encodeURIComponent('打印');
  assert.equal(auth.reconnect(route,{automatic:true}),true);
  assert.equal(redirects.length,1);const target=new URL(redirects[0]??'', 'https://hospital.example');
  assert.equal(target.origin,'https://hospital.example');assert.equal(target.pathname,'/wecom/yixiaoxiu/login');assert.equal(target.searchParams.get('return_to'),route);
  assert.equal(auth.reconnect('/report',{automatic:true}),false);assert.equal(redirects.length,1);
 }finally{for(const [key,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}}
});

test('H5 detail draft guard layout-effect closure protects dirty input and cleans only its own marker and listener',async t=>{
 const descriptors=new Map(['document','window'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)])),dataset:Record<string,string>={},events=new EventTarget();
 Object.defineProperties(globalThis,{document:{configurable:true,value:{documentElement:{dataset,removeAttribute(name:string){assert.equal(name,'data-h5-detail-draft');delete dataset.h5DetailDraft;}}}},window:{configurable:true,value:events}});
 const effectURL='data:text/javascript;base64,'+Buffer.from("let pending;export function useLayoutEffect(effect){pending=effect;}export function take(){const effect=pending;pending=undefined;if(!effect)throw new Error('Layout effect was not registered');return effect;}").toString('base64');
 const actual=await readFile(resolve(sourceRoot,'app/h5/src/hooks/useDetailDraftGuard.ts'),'utf8'),loader=createH5PureModuleLoader({overrides:{'hooks/useDetailDraftGuard.ts':actual.replace("'react'",JSON.stringify(effectURL))}});
 type LayoutEffect=()=>void|(()=>void);
 const effects:{take:()=>LayoutEffect}=await import(effectURL),guard=await import(await loader.moduleUrl('hooks/useDetailDraftGuard.ts')),reload=await import(await loader.moduleUrl('lib/reload.ts'));
 let cleanup:(()=>void)|undefined;
 try{
  guard.useDetailDraftGuard(false);assert.equal(effects.take()(),undefined);assert.equal(reload.hasProtectedInput(),false);
  guard.useDetailDraftGuard(true);assert.equal(dataset.h5DetailDraft,undefined,'the marker is a layout-effect side effect, not a render mutation');const mounted=effects.take()();assert.equal(typeof mounted,'function');if(!mounted)assert.fail('dirty effect must provide cleanup');cleanup=mounted;
  assert.equal(dataset.h5DetailDraft,'true');assert.equal(reload.hasProtectedInput(),true);
  const before=new Event('beforeunload',{cancelable:true});Object.defineProperty(before,'returnValue',{configurable:true,writable:true,value:'unchanged'});assert.equal(events.dispatchEvent(before),false);assert.equal(before.defaultPrevented,true);assert.equal(Object.getOwnPropertyDescriptor(before,'returnValue')?.value,'');
  dataset.h5Draft='true';dataset.h5CommandPending='true';cleanup();cleanup=undefined;assert.equal(dataset.h5DetailDraft,undefined);assert.equal(dataset.h5Draft,'true');assert.equal(dataset.h5CommandPending,'true');assert.equal(reload.hasProtectedInput(),true);
  const after=new Event('beforeunload',{cancelable:true});assert.equal(events.dispatchEvent(after),true,'unmount removes this dialog listener');assert.equal(after.defaultPrevented,false);
  delete dataset.h5Draft;delete dataset.h5CommandPending;guard.useDetailDraftGuard(false);assert.equal(effects.take()(),undefined);assert.equal(reload.hasProtectedInput(),false);
  t.diagnostic('ACTUAL_LAYOUT_EFFECT_CLOSURE_CONTRACT_ONLY: closure execution/cleanup is real; React commit and browser lifecycle are not measured here.');
 }finally{cleanup?.();for(const[key,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}}
});

test('H5 transport preserves expired/forbidden distinction without retrying a write',async()=>{
 const loader=createH5PureModuleLoader(),client=await import(await loader.moduleUrl('api/client.ts'));
 const originalFetch=globalThis.fetch,events:number[]=[],calls:{method:string;status:number}[]=[];
 let status=401;
 client.authLost.addEventListener('lost',(event:Event)=>{assert.ok(event instanceof client.AuthFailureEvent);events.push((event as Event&{status:number}).status);});
 globalThis.fetch=async(_input,options)=>{calls.push({method:options?.method??'GET',status});return new Response(JSON.stringify({error:{code:status===401?'YXX_AUTH_REQUIRED':'YXX_FORBIDDEN'}}),{status});};
 try{
  await assert.rejects(client.api.submit({schema_version:2,client_command_id:'11111111-1111-4111-8111-111111111111',intent:'CONTACT_REQUEST',description:null,location:{text:null,unknown:true},media_refs:[]},'csrf'),{status:401});
  status=403;await assert.rejects(client.api.bootstrap(),{status:403});
  status=503;await assert.rejects(client.api.bootstrap(),{status:503});
  assert.deepEqual(events,[401,403]);assert.equal(calls.filter(item=>item.method==='POST').length,1);assert.equal(calls.length,3);
 }finally{globalThis.fetch=originalFetch;}
});

interface NativeVoiceItem {id:string;status:string;localId:string|null}
interface NativeVoiceController {start:()=>Promise<void>;release:(cancel?:boolean)=>void;dispose:()=>void;mount:()=>void;clear:()=>void;getBusy:()=>boolean;getNative:()=>boolean;getError:()=>string|null;getItems:()=>NativeVoiceItem[];remove:(id:string)=>void;playNative:(item:NativeVoiceItem)=>Promise<void>;getRecording:()=>{recording:boolean};choosePhotos:(fallback:()=>void)=>Promise<void>}
let nativeVoiceFixtureId=0;
async function nativeVoiceFixture(t:TestContext,corporateAvailable:boolean,clientVersion='5.0.4',holdTransfers=false,holdVoiceStop=false,clearCapability=false,holdRecordStop=false,holdRecordStart=false){
 const descriptors=new Map(['window','document','navigator','location','performance','MediaRecorder'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)])),calls:string[]=[],subscriptions:string[]=[],listeners=new Map<string,(value:unknown)=>void>(),pendingBridge=new Map<string,(value:unknown)=>void>(),capture={permissions:0,constructions:0,activeTracks:0};let clock=1000.25,recordIndex=0;
 const bridge={invoke(name:string,_params:unknown,complete:(value:unknown)=>void){calls.push(name);if(name==='startRecord')recordIndex+=1;if(holdVoiceStop&&name==='stopVoice'||holdRecordStop&&name==='stopRecord'||holdRecordStart&&name==='startRecord'||holdTransfers&&(name==='uploadVoice'||name==='translateVoice')){pendingBridge.set(name,complete);return;}complete({err_msg:name+':ok',localId:'synthetic-voice-'+String(recordIndex),serverId:'synthetic-server-voice',translateResult:'synthetic transcript'});},on(name:string,callback:(value:unknown)=>void){subscriptions.push(name);listeners.set(name,callback);}};
 const window=Object.assign(new EventTarget(),{WeixinJSBridge:bridge,setInterval,clearInterval,setTimeout,clearTimeout});
 const document=Object.assign(new EventTarget(),{visibilityState:'visible',title:'Synthetic voice diagnostic'});
 Object.defineProperties(globalThis,{window:{configurable:true,value:window},document:{configurable:true,value:document},navigator:{configurable:true,value:{userAgent:'Mozilla/5.0 (Linux; Android 16) MicroMessenger/8.0.65 wxwork/'+clientVersion+' Language/zh_CN',platform:'Linux armv8l',...(clearCapability?{mediaDevices:{getUserMedia:async()=>{capture.permissions+=1;capture.activeTracks=1;return{getTracks:()=>[{stop:()=>{capture.activeTracks=0;}}]};}}}:{})}},location:{configurable:true,value:{href:'https://synthetic.invalid/wecom/yixiaoxiu/#/report'}},performance:{configurable:true,value:{now:()=>clock}}});
 const installCapture=(available:boolean)=>{
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:available?{getUserMedia:async()=>{capture.permissions+=1;capture.activeTracks=1;return{getTracks:()=>[{stop:()=>{capture.activeTracks=0;}}]};}}:undefined});
  if(available)Object.defineProperty(globalThis,'MediaRecorder',{configurable:true,value:class {static isTypeSupported(){return true;}state='inactive';onstop:(()=>void)|null=null;ondataavailable:((event:{data:Blob})=>void)|null=null;mimeType='audio/webm';constructor(){capture.constructions+=1;}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['synthetic clear audio'],{type:this.mimeType})});this.onstop?.();}}});else Reflect.deleteProperty(globalThis,'MediaRecorder');
 };installCapture(clearCapability);
 t.mock.method(globalThis,'fetch',async()=>{throw new Error('No network is authorized by this synthetic SDK test');});
 const installed=await readFile(resolve(sourceRoot,'node_modules/@wecom/jssdk/dist/wecom.prod.js'),'utf8'),sdkURL='data:text/javascript;base64,'+Buffer.from(installed+'\n// native voice fixture '+String(corporateAvailable)+' '+clientVersion+' '+String(++nativeVoiceFixtureId)).toString('base64');
 const client="export const authLost=new EventTarget();export const stats={kinds:[],reserves:0,imports:0,binaries:0};export const api={reserve:async()=>{stats.reserves+=1;return{media_ref:'11111111-1111-4111-8111-111111111111'};},upload:async()=>{stats.binaries+=1;},importWecom:async()=>{stats.imports+=1;},cancelUpload:async()=>{},signature:async(url,kind)=>{stats.kinds.push(kind);if(kind==='CORP'&&!"+String(corporateAvailable)+")throw new Error('SYNTHETIC_CORPORATE_SIGNING_UNAVAILABLE');return{timestamp:1,nonceStr:'synthetic',signature:'synthetic'};}};";
 const loader=createH5PureModuleLoader({overrides:{'lib/wecom.ts':'export * from '+JSON.stringify(sdkURL)+';','api/client.ts':client}}),module:{createMediaController:(get:()=>H5EntryBootstrap,transcript:(value:string)=>void,message:(key:string)=>string)=>NativeVoiceController}=await import(await loader.moduleUrl('hooks/useMedia.ts'));
 const bootstrap:H5EntryBootstrap={authenticated:true,identity_mode:'MEMBER_SELF_SERVICE',read_only:false,can_submit:true,can_supplement:true,csrf_token:'synthetic',recovery_scope:'synthetic-member',h5:{profile:{name:null,department:null,phone:null,avatar_url:null},can_upload:true,can_urge:true,can_evaluate:true,can_view_department:false,sdk:{enabled:true,corp_id:'synthetic-corp',agent_id:'synthetic-agent'},support:{emergency_phone:'18117887318',service_phone:'61318500'},limits:{voice_count:1,voice_duration_seconds:60,voice_bytes:5*1024*1024,image_count:6,image_bytes:10*1024*1024,video_count:1,video_duration_seconds:15,video_bytes:20*1024*1024,total_bytes:40*1024*1024}}};
 const controller=module.createMediaController(()=>bootstrap,()=>{},key=>key),sdk:{startRecord:()=>Promise<unknown>;stopRecord:()=>Promise<unknown>;ensureAgentConfigReady:()=>Promise<unknown>}=await import(sdkURL),transport:{authLost:EventTarget;stats:{kinds:string[];reserves:number;imports:number}}=await import(await loader.moduleUrl('api/client.ts'));controller.mount();
 const otherControllers:NativeVoiceController[]=[];
 t.after(()=>{controller.dispose();for(const next of otherControllers)next.dispose();for(const[key,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}});
 return{controller,sdk,calls,subscriptions,listeners,pendingBridge,document,capture,authLost:transport.authLost,setClock:(value:number)=>{clock=value;},makeController:(scope=bootstrap.recovery_scope,clear=clearCapability)=>{installCapture(clear);const next=module.createMediaController(()=>({...bootstrap,recovery_scope:scope}),()=>{},key=>key);next.mount();otherControllers.push(next);return next;},stats:transport.stats,sdkSHA256:createHash('sha256').update(installed).digest('hex')};
}

test('H5 native Android voice reaches the installed SDK bridge when its registration is ready',async t=>{
 const value=await nativeVoiceFixture(t,true);await value.controller.start();
 t.diagnostic(JSON.stringify({kind:'INSTALLED_SDK_SYNTHETIC_BRIDGE_CONTROL',sdkSHA256:value.sdkSHA256,native:value.controller.getNative(),signatures:value.stats.kinds,bridge_calls:value.calls,error:value.controller.getError()}));
 assert.equal(value.controller.getNative(),true);assert.equal(value.controller.getError(),null);assert.equal(value.controller.getRecording().recording,true);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);assert.ok(value.listeners.has('onVoiceRecordEnd'),'installed SDK accepts the actual callback API used by the controller');value.controller.release(true);
 for(let attempt=0;attempt<20&&value.controller.getBusy();attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.controller.getBusy(),false);
});

test('H5 modern WeCom voice must not require corporate configuration after its installed SDK agent configuration succeeds',async t=>{
 const value=await nativeVoiceFixture(t,false);await value.controller.start();await value.sdk.ensureAgentConfigReady();
 t.diagnostic(JSON.stringify({kind:'CURRENT_AGENT_REGISTRATION_WITH_CORPORATE_SIGNER_UNAVAILABLE',sdkSHA256:value.sdkSHA256,native:value.controller.getNative(),signatures:value.stats.kinds,controller_recording:value.controller.getRecording().recording,controller_error:value.controller.getError(),bridge_calls:value.calls,real_device:false}));
 assert.equal(value.controller.getRecording().recording,true,'the existing AGENT registration delegates readiness to the installed SDK');assert.equal(value.controller.getError(),null);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);assert.deepEqual(value.stats.kinds,['AGENT'],'current clients must not require the unused corporate signing path');assert.equal(value.calls.includes('preVerifyJSAPI'),false);
 value.controller.release(true);for(let attempt=0;attempt<20&&value.controller.getBusy();attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.controller.getBusy(),false);
});

test('H5 existing AGENT registration lets the installed SDK request corporate readiness first on an old WeCom client',async t=>{
 const value=await nativeVoiceFixture(t,true,'3.0.23');await value.controller.start();
 assert.equal(value.controller.getError(),null);assert.equal(value.controller.getRecording().recording,true);assert.deepEqual(value.stats.kinds,['CORP','AGENT']);assert.deepEqual(value.calls.slice(0,3),['preVerifyJSAPI','agentConfig','startRecord']);
 value.controller.release(true);for(let attempt=0;attempt<20&&value.controller.getBusy();attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.controller.getBusy(),false);
});

test('H5 installed SDK local preview is independent of unfinished upload and ASR, and removal stops it',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',true);await value.controller.start();value.setClock(5000.65);value.controller.release();
 for(let attempt=0;attempt<20&&(!value.pendingBridge.has('uploadVoice')||!value.pendingBridge.has('translateVoice'));attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));
 assert.ok(value.pendingBridge.has('uploadVoice'));assert.ok(value.pendingBridge.has('translateVoice'));const item=value.controller.getItems()[0];assert.ok(item);assert.equal(item.status,'UPLOADING');assert.equal(value.stats.imports,0);
 await Promise.all([value.controller.playNative(item),value.controller.playNative(item)]);assert.equal(value.calls.filter(name=>name==='playVoice').length,1,'Repeated pending preview dispatches one actual installed-SDK bridge command');assert.equal(value.stats.imports,0,'Preview has not passed through server import or transcoding');
 value.controller.remove(item.id);for(let attempt=0;attempt<20&&!value.calls.includes('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.calls.includes('stopVoice'));assert.equal(value.controller.getItems().length,0);
 value.pendingBridge.get('uploadVoice')?.({err_msg:'uploadVoice:ok',serverId:'synthetic-server-voice'});value.pendingBridge.get('translateVoice')?.({err_msg:'translateVoice:ok',translateResult:'late synthetic transcript'});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.stats.imports,0);assert.equal(value.controller.getError(),null);
 t.diagnostic(JSON.stringify({kind:'INSTALLED_SDK_SYNTHETIC_LOCAL_PREVIEW_WITH_PENDING_TRANSFERS',sdkSHA256:value.sdkSHA256,bridge_calls:value.calls,server_imports:value.stats.imports,real_audio_quality:'NOT_RUN',real_device:false}));
});

test('H5 installed SDK completes old preview stop before a new native recording starts',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();for(let attempt=0;attempt<20&&value.controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=value.controller.getItems()[0];assert.ok(item);await value.controller.playNative(item);value.controller.remove(item.id);const next=value.controller.start();
 try{for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopVoice'));await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='startRecord').length,1,'An old native preview must finish its stop ACK before the next startRecord bridge command');}
 finally{value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await next;value.controller.release(true);for(let attempt=0;attempt<20&&value.controller.getBusy();attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));}
 assert.equal(value.calls.filter(name=>name==='startRecord').length,2);t.diagnostic(JSON.stringify({kind:'INSTALLED_SDK_PREVIEW_STOP_TO_NEW_RECORD_BARRIER',bridge_calls:value.calls,real_audio_quality:'NOT_RUN',real_device:false}));
});

async function pendingPreviewStop(t:TestContext){
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();for(let attempt=0;attempt<20&&value.controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=value.controller.getItems()[0];assert.ok(item);await value.controller.playNative(item);value.controller.remove(item.id);return value;
}

async function disposedPreviewStop(t:TestContext){
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();for(let attempt=0;attempt<20&&value.controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=value.controller.getItems()[0];assert.ok(item);await value.controller.playNative(item);value.controller.dispose();for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopVoice'));return value;
}
for(const mode of ['WECOM','CLEAR']as const)test('H5 installed SDK carries pending preview stop across controller disposal before '+mode+' capture',async t=>{
 const value=await disposedPreviewStop(t),next=value.makeController(undefined,mode==='CLEAR');const starting=next.start();
 try{await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='startRecord').length,1,'A different controller must retain the real prior native cleanup');assert.equal(value.capture.permissions,0);assert.equal(value.capture.constructions,0);assert.equal(next.getRecording().recording,false);assert.equal(next.getBusy(),true);}
 finally{value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await starting;await new Promise<void>(resolve=>setImmediate(resolve));next.release(true);}
 assert.equal(value.calls.filter(name=>name==='stopVoice').length,1);assert.equal(value.calls.filter(name=>name==='startRecord').length,2);assert.equal(value.capture.permissions,mode==='CLEAR'?1:0);assert.equal(value.capture.activeTracks,0);
});

test('H5 repeated controller navigation cancels only the waiter and keeps one real pending native stop',async t=>{
 const value=await disposedPreviewStop(t);
 for(let index=0;index<4;index++){
  const next=value.makeController(undefined,Boolean(index%2));const starting=next.start();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(next.getBusy(),true);assert.equal(value.calls.filter(name=>name==='stopVoice').length,1);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);assert.equal(value.capture.permissions,0);next.release(true);await starting;next.dispose();assert.equal(next.getBusy(),false);
 }
 const last=value.makeController(undefined,true);const starting=last.start();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='stopVoice').length,1);assert.equal(value.capture.permissions,0);value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await starting;assert.equal(value.capture.permissions,1);last.release(true);assert.equal(value.capture.activeTracks,0);assert.equal(value.subscriptions.filter(name=>name==='onVoicePlayEnd').length,1);
});

for(const mode of ['WECOM','CLEAR']as const)test('H5 member-scope change retains the dispatched native stop before a new '+mode+' controller captures',async t=>{
 const value=await disposedPreviewStop(t);value.authLost.dispatchEvent(new Event('scope-change'));const next=value.makeController('synthetic-new-member',mode==='CLEAR');const starting=next.start();
 await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='startRecord').length,1);assert.equal(value.capture.permissions,0);assert.equal(value.calls.filter(name=>name==='stopVoice').length,1);
 value.listeners.get('onVoicePlayEnd')?.({localId:'synthetic-voice-1'});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(next.getRecording().recording,false,'Natural completion must not discard a native stop command whose ACK is still unknown');
 value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await starting;await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='startRecord').length,2);assert.equal(value.capture.permissions,mode==='CLEAR'?1:0);next.release(true);assert.equal(value.subscriptions.filter(name=>name==='onVoicePlayEnd').length,1);
});

test('H5 a timed-out old controller does not discard native work for its successor',async t=>{
 const value=await disposedPreviewStop(t),next=value.makeController();t.mock.timers.enable({apis:['setTimeout']});const first=next.start();for(let index=0;index<8;index++)await new Promise<void>(resolve=>setImmediate(resolve));t.mock.timers.tick(5000);await first;assert.equal(next.getError(),'voice:previewStopFailed');assert.equal(next.getBusy(),false);next.dispose();t.mock.timers.reset();
 const last=value.makeController(),starting=last.start();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(last.getRecording().recording,false);assert.equal(value.calls.filter(name=>name==='stopVoice').length,1,'A consumer deadline cannot resend or erase a still-pending device operation');assert.equal(value.calls.filter(name=>name==='startRecord').length,1);value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await starting;assert.equal(value.calls.filter(name=>name==='startRecord').length,2);last.release(true);
});

test('H5 a native stop refusal survives controller disposal and only a new user attempt retries the same cleanup',async t=>{
 const value=await disposedPreviewStop(t),next=value.makeController(),first=next.start();for(let index=0;index<8;index++)await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:fail unsafe private response'});await first;assert.equal(next.getError(),'voice:previewStopFailed');next.dispose();assert.equal(value.calls.filter(name=>name==='stopVoice').length,1);
 const last=value.makeController(),starting=last.start();for(let attempt=0;attempt<20&&value.calls.filter(name=>name==='stopVoice').length<2;attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='stopVoice').length,2);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await starting;assert.equal(value.calls.filter(name=>name==='startRecord').length,2);last.release(true);
});

test('H5 natural preview completion leaves no device stop requirement for a successor controller',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();for(let attempt=0;attempt<20&&value.controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=value.controller.getItems()[0];assert.ok(item);await value.controller.playNative(item);value.listeners.get('onVoicePlayEnd')?.({localId:item.localId});value.controller.dispose();
 const next=value.makeController();await next.start();assert.equal(value.calls.includes('stopVoice'),false);assert.equal(value.calls.filter(name=>name==='startRecord').length,2);assert.equal(next.getRecording().recording,true);next.release(true);
});

test('H5 old native preview stop also fences a successor clear canonical recorder',async t=>{
 const value=await pendingPreviewStop(t),successor=value.makeController(undefined,true),next=successor.start();
 try{for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopVoice'));await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.capture.permissions,0,'An old native preview must stop before a browser microphone is requested');assert.equal(value.capture.constructions,0);}
 finally{value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await next;await new Promise<void>(resolve=>setImmediate(resolve));successor.release(true);}
 assert.equal(value.capture.permissions,1);assert.equal(value.capture.constructions,1);assert.equal(value.capture.activeTracks,0);assert.equal(value.calls.filter(name=>name==='startRecord').length,2);
});

test('H5 removing an unplayed native recording does not issue stopVoice or block the next recording',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();for(let attempt=0;attempt<20&&value.controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=value.controller.getItems()[0];assert.ok(item);value.controller.remove(item.id);const next=value.controller.start();await new Promise<void>(resolve=>setImmediate(resolve));
 try{assert.equal(value.calls.includes('stopVoice'),false,'No preview command was dispatched, so there is no native playback to stop');await next;assert.equal(value.calls.filter(name=>name==='startRecord').length,2);}
 finally{value.controller.release(true);value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await next;}
});

test('H5 installed SDK natural play completion clears only its matching preview and native subscriptions do not accumulate',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,true);const record=async(controller:NativeVoiceController,end:number)=>{await controller.start();value.setClock(end);controller.release();for(let attempt=0;attempt<20&&controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=controller.getItems()[0];assert.ok(item);return item;};
 const one=await record(value.controller,5000.65);await value.controller.playNative(one);assert.equal(value.subscriptions.filter(name=>name==='onVoicePlayEnd').length,1);const ended=value.listeners.get('onVoicePlayEnd');assert.ok(ended);ended({localId:one.localId});value.controller.remove(one.id);await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.includes('stopVoice'),false,'A confirmed natural end needs no stop ACK');
 value.controller.dispose();const next=value.makeController(),two=await record(next,10000.75);await next.playNative(two);assert.notEqual(one.localId,two.localId);assert.equal(value.subscriptions.filter(name=>name==='onVoicePlayEnd').length,1,'SDK has no off API: controller lifetimes share one native event subscription');ended({localId:one.localId});next.remove(two.id);for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopVoice'),'An old localId end must not clear a new preview');value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(next.getBusy(),false);
 next.dispose();const count=value.calls.length;ended({localId:two.localId});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.length,count,'Disposed controller subscriptions cannot issue new native work');
});
for(const action of ['release','dismiss','hide','dispose','lost','clear']as const)test('H5 '+action+' cancels a native preview-stop wait and a late ACK cannot start recording',async t=>{
 const value=await pendingPreviewStop(t),next=value.controller.start();for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopVoice'));
 if(action==='release')value.controller.release();else if(action==='dismiss')value.controller.release(true);else if(action==='hide'){value.document.visibilityState='hidden';value.document.dispatchEvent(new Event('visibilitychange'));}else if(action==='dispose')value.controller.dispose();else if(action==='lost')value.authLost.dispatchEvent(new Event('lost'));else value.controller.clear();
 await next;assert.equal(value.calls.filter(name=>name==='startRecord').length,1);assert.equal(value.controller.getBusy(),false);assert.equal(value.controller.getRecording().recording,false);assert.equal(value.controller.getError(),action==='release'?'voice:tooShort':null);
 value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='startRecord').length,1,'Late native cleanup ACK cannot revive a canceled capture');
});

test('H5 a failed preview-stop ACK is safely classified and only an explicit new attempt retries cleanup',async t=>{
 const value=await pendingPreviewStop(t),next=value.controller.start();for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopVoice');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:fail unsafe private device detail'});await next;
 assert.equal(value.controller.getError(),'voice:previewStopFailed');assert.equal(value.controller.getBusy(),false);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);assert.equal(value.calls.filter(name=>name==='stopVoice').length,1);
 const retry=value.controller.start();for(let attempt=0;attempt<20&&value.calls.filter(name=>name==='stopVoice').length<2;attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='stopVoice').length,2);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await retry;assert.equal(value.calls.filter(name=>name==='startRecord').length,2);value.controller.release(true);
});

test('H5 a missing preview-stop ACK reaches its local five-second deadline without leaking busy state',async t=>{
 const value=await pendingPreviewStop(t);t.mock.timers.enable({apis:['setTimeout']});const next=value.controller.start();assert.equal(value.controller.getBusy(),true);for(let index=0;index<8;index++)await new Promise<void>(resolve=>setImmediate(resolve));t.mock.timers.tick(5000);await next;
 assert.equal(value.controller.getError(),'voice:previewStopFailed');assert.equal(value.controller.getBusy(),false);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);value.pendingBridge.get('stopVoice')?.({err_msg:'stopVoice:ok'});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.calls.filter(name=>name==='startRecord').length,1);
});

test('H5 unified natural record end cannot discard a dispatched pending stopRecord ACK across controllers',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,false,false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();
 for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopRecord');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopRecord'));
 value.listeners.get('onVoiceRecordEnd')?.({localId:'synthetic-voice-1'});value.controller.dispose();const next=value.makeController(undefined,true),starting=next.start();
 try{await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.capture.permissions,0,'A natural end is not the ACK of an already dispatched stopRecord');assert.equal(value.capture.constructions,0);assert.equal(next.getRecording().recording,false);}
 finally{value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-1'});await starting;next.release(true);await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-2'});}
});

test('H5 unified a disposed pending native start must ACK and stop before a successor gets its microphone',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,false,false,true,true),first=value.controller.start();for(let attempt=0;attempt<20&&!value.pendingBridge.has('startRecord');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('startRecord'));value.controller.dispose();await first;
 const next=value.makeController(undefined,true),starting=next.start();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.capture.permissions,0);value.pendingBridge.get('startRecord')?.({err_msg:'startRecord:ok'});for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopRecord');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(value.pendingBridge.has('stopRecord'));assert.equal(value.capture.permissions,0);assert.equal(value.calls.filter(name=>name==='startRecord').length,1);
 value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-1'});await starting;assert.equal(value.capture.permissions,1);next.release(true);await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('startRecord')?.({err_msg:'startRecord:ok'});await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-2'});assert.equal(value.capture.activeTracks,0);
});

test('H5 unified canceled successor waiters and scope changes retain one real pending native stop',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,false,false,true);await value.controller.start();value.setClock(5000.65);value.controller.release();for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopRecord');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));value.controller.dispose();value.authLost.dispatchEvent(new Event('scope-change'));
 for(let index=0;index<3;index++){const next=value.makeController('next-scope',true),starting=next.start();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.capture.permissions,0);assert.equal(value.calls.filter(name=>name==='stopRecord').length,1);next.release(true);await starting;next.dispose();assert.equal(next.getBusy(),false);}
 const last=value.makeController('next-scope',true),starting=last.start();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.capture.permissions,0);value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-1'});await starting;assert.equal(value.capture.permissions,1);last.release(true);await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-2'});assert.equal(value.capture.activeTracks,0);
});

test('H5 unified a confirmed native natural end needs no redundant stop and old localId cannot end the next session',async t=>{
 const value=await nativeVoiceFixture(t,true);await value.controller.start();value.setClock(61000.25);const end=value.listeners.get('onVoiceRecordEnd');assert.ok(end);end({localId:'synthetic-voice-1'});for(let attempt=0;attempt<20&&value.controller.getItems()[0]?.status!=='READY';attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const item=value.controller.getItems()[0];assert.ok(item);value.controller.remove(item.id);await value.controller.start();end({localId:'synthetic-voice-1'});assert.equal(value.controller.getRecording().recording,true);assert.equal(value.calls.includes('stopRecord'),false);assert.equal(value.subscriptions.filter(name=>name==='onVoiceRecordEnd').length,1);value.controller.release(true);
});

for(const order of ['reject-then-end','end-then-reject']as const)test('H5 unified natural end plus a settled rejected stop releases the device in '+order+' order',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,false,false,true);await value.controller.start();value.setClock(61000.25);value.controller.release();for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopRecord');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));const end=value.listeners.get('onVoiceRecordEnd'),stop=value.pendingBridge.get('stopRecord');assert.ok(end);assert.ok(stop);
 if(order==='end-then-reject')end({localId:'synthetic-voice-1'});stop({err_msg:'stopRecord:fail not recording'});for(let attempt=0;attempt<8;attempt++)await new Promise<void>(resolve=>setImmediate(resolve));if(order==='reject-then-end')end({localId:'synthetic-voice-1'});value.controller.dispose();
 const next=value.makeController(undefined,true),starting=next.start();for(let attempt=0;attempt<8;attempt++)await new Promise<void>(resolve=>setImmediate(resolve));if(value.calls.filter(name=>name==='stopRecord').length>1)value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:fail not recording'});await starting;
 try{assert.equal(value.capture.permissions,1,'A settled device operation and a confirmed natural end must not require another successful stop ACK');assert.equal(value.calls.filter(name=>name==='stopRecord').length,1);assert.equal(next.getRecording().recording,true);}
 finally{next.release(true);await new Promise<void>(resolve=>setImmediate(resolve));value.listeners.get('onVoiceRecordEnd')?.({localId:'synthetic-voice-2'});value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:fail not recording'});}
});

test('H5 unified a rejected native stop without a natural end still requires explicit acknowledged cleanup',async t=>{
 const value=await nativeVoiceFixture(t,true,'5.0.4',false,false,false,true);await value.controller.start();value.setClock(5000.5);value.controller.release();for(let attempt=0;attempt<20&&!value.pendingBridge.has('stopRecord');attempt+=1)await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:fail private device issue'});for(let attempt=0;attempt<8;attempt++)await new Promise<void>(resolve=>setImmediate(resolve));value.controller.dispose();
 const next=value.makeController(undefined,true),starting=next.start();for(let attempt=0;attempt<8;attempt++)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(value.capture.permissions,0);assert.equal(value.calls.filter(name=>name==='stopRecord').length,2);value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-1'});await starting;assert.equal(value.capture.permissions,1);next.release(true);await new Promise<void>(resolve=>setImmediate(resolve));value.pendingBridge.get('stopRecord')?.({err_msg:'stopRecord:ok',localId:'synthetic-voice-2'});
});

test('H5 voice failures have feature-localized safe messages for both supported languages',async()=>{
 const loader=createH5PureModuleLoader();await import(await loader.moduleUrl('components/voice-messages.ts'));const {default:i18n}=await import(await loader.moduleUrl('i18n.ts'));
 for(const lng of ['zh-CN','en'])for(const key of ['captureHint','transcriptUnavailable','interrupted','preparing','previewStopFailed','tooShort','setupFailed','nativeStartFailed','browserUnavailable','browserDenied','browserFailed','finishFailed','uploadInvalid','uploadSignIn','uploadForbidden','uploadExpired','uploadBusy','uploadUnavailable','uploadNetwork','nativeUploadFailed','uploadFailed']){const value=i18n.t('voice:'+key,{lng});assert.notEqual(value,key);assert.notEqual(value,'voice:'+key);assert.doesNotMatch(value,/audio file|音频文件/u);if(lng==='zh-CN')assert.match(value,/\p{Script=Han}/u);}
});

async function routerPurityControls(){
 const loader=createH5PureModuleLoader({overrides:{'router-purity-controls.ts':[
  "import{rolldown}from'rolldown';import{createRequire}from'node:module';import{pathToFileURL}from'node:url';import{resolve}from'node:path';import{createElement as h}from'react';import{renderToStaticMarkup}from'react-dom/server';",
  "import{annotateRouterComponents,routerComponentPurity}from'./tooling/router-component-purity.ts';export{annotateRouterComponents};",
  `const root=${JSON.stringify(sourceRoot)},require=createRequire(pathToFileURL(resolve(root,'package.json'))),official=resolve(root,'node_modules/react-router/dist/production/index.mjs');`,
  "export async function bundle(entry,transform){const build=await rolldown({cwd:root,input:'h5-router-purity-control',plugins:[{name:'h5-router-purity-control',resolveId(id){if(id==='h5-router-purity-control')return'\\0h5-router-purity-control';if(id==='react-router')return official;if(/^react(?:\\/|$)/.test(id))return{id:pathToFileURL(require.resolve(id)).href,external:true};},load(id){if(id==='\\0h5-router-purity-control')return entry;}},...(transform?[routerComponentPurity()]:[])]});try{const{output}=await build.generate({format:'esm'}),chunks=output.filter(item=>item.type==='chunk');if(chunks.length!==1)throw Error('H5_ROUTER_CONTROL_SINGLE_CHUNK_REQUIRED');return chunks[0].code;}finally{await build.close();}}",
  "export async function render(code){const url='data:text/javascript;base64,'+Buffer.from(code).toString('base64'),bindings=await import(url),metadata={},markup={};for(const name of ['Link','NavLink','Form']){const component=bindings[name];metadata[name]={displayName:component.displayName,renderName:component.render.name,kind:String(component.$$typeof)};const element=name==='Form'?h(component,{method:'post',action:'/submit'},h('button',null,'Synthetic')):h(component,{to:name==='NavLink'?'/current':'/next'},'Synthetic'),router=bindings.createMemoryRouter([{path:'*',element}],{initialEntries:['/current']});try{markup[name]=renderToStaticMarkup(h(bindings.RouterProvider,{router}));}finally{router.dispose();}}return{metadata,markup};}"
 ].join('\n')}});return import(await loader.moduleUrl('router-purity-controls.ts'));
}

test('H5 production router purity drops unused components and rejects changed or missing targets',async()=>{
 const control=await routerPurityControls(),entry="import{HashRouter,useNavigationType}from'react-router';export{HashRouter,useNavigationType};",plain=await control.bundle(entry,false),optimized=await control.bundle(entry,true);
 for(const name of ['Link','NavLink','Form']){const assignment=new RegExp('\\b'+name+'\\.displayName\\s*=\\s*["\\x27]'+name+'["\\x27]');assert.match(plain,assignment);assert.doesNotMatch(optimized,assignment);}
 assert.match(plain,/function LinkWithRef/);assert.doesNotMatch(optimized,/function LinkWithRef/);assert.ok(optimized.length<plain.length);
 const actual=await readFile(resolve(sourceRoot,'node_modules/react-router/dist/production/chunk-Q34X6AWR.mjs'),'utf8');assert.throws(()=>control.annotateRouterComponents(actual+'\n'),/H5_ROUTER_PURITY_INPUT_CHANGED/);
 await assert.rejects(control.bundle('export const preserved=true;',true),/H5_ROUTER_PURITY_CHUNK_MISSING/);
});

test('H5 production router purity preserves used component metadata and real Link NavLink Form rendering',async()=>{
 const control=await routerPurityControls(),entry="export{Link,NavLink,Form,createMemoryRouter,RouterProvider}from'react-router';",plain=await control.render(await control.bundle(entry,false)),optimized=await control.render(await control.bundle(entry,true));
 assert.deepEqual(optimized,plain);for(const name of ['Link','NavLink','Form']){assert.equal(optimized.metadata[name].displayName,name);assert.equal(optimized.metadata[name].kind,'Symbol(react.forward_ref)');}assert.equal(optimized.metadata.Link.renderName,'LinkWithRef');assert.equal(optimized.metadata.NavLink.renderName,'NavLinkWithRef');
 assert.match(optimized.markup.Link,/<a\b[^>]*href="\/next"/);assert.match(optimized.markup.NavLink,/aria-current="page"/);assert.match(optimized.markup.NavLink,/class="active"/);assert.match(optimized.markup.Form,/<form\b[^>]*method="post"/);assert.match(optimized.markup.Form,/<form\b[^>]*action="\/submit"/);
});


test('H5 detail ETA follows the canonical queued DTO and excludes terminal states',async()=>{
 const compile=async(file:string)=>transpileModule(await readFile(resolve(sourceRoot,'app/h5/src',file),'utf8'),{fileName:file,compilerOptions:{module:ModuleKind.ESNext,target:ScriptTarget.ES2022,jsx:JsxEmit.ReactJSX,verbatimModuleSyntax:true}}).outputText;
 const loader=createH5PureModuleLoader({overrides:{'pages/Detail.tsx':await compile('pages/Detail.tsx')+'\nexport{DetailTimeline,Overview,Supplements,detailActionVisibility};','components/ui/primitives.ts':await compile('components/ui/primitives.tsx'),
  'navigation.ts':'export function useParams(){return{};}',
  'api/client.ts':'export const api={};export class ApiError extends Error{}',
  'api/query.ts':"export function detailOptions(){}export function supplementsOptions(){return{queryKey:['supplements'],queryFn:async()=>({items:[],next_cursor:null}),initialPageParam:null,getNextPageParam:()=>undefined};}export function firstPage(page){return{pages:[page],pageParams:[null]};}export async function refreshRequest(){}export const queryKeys={timelineSection:()=>['timeline-section']};export function timelineOptions(){return{queryKey:['timeline'],queryFn:async()=>({items:[],next_cursor:null}),initialPageParam:null,getNextPageParam:()=>undefined,initialData:{pages:[{items:[],next_cursor:null}],pageParams:[null]}};}",
  'session.ts':"export function useIdentity(){return{recovery_scope:'synthetic'};}export function useSession(){}export function useSessionStatus(){}",
  'hooks/useCommand.ts':'export function useCommand(){}export function useCommandActions(){}export function useCommandSnapshot(){}',
  'hooks/detail-command-receipt.ts':'export function detailReceipt(){}',
  'components/Materials.ts':'export function Material(){return null;}export function MaterialsProvider({children}){return children;}',
  'components/Common.ts':'export function ErrorPanel(){return null;}export function Loading(){return null;}export function RecoveryNotice(){return null;}',
  'components/LazyPanelBoundary.ts':'export function LazyPanelBoundary({children}){return children;}',
  'components/DetailDialogs.ts':'export default function DetailDialogs(){return null;}',
  'components/Icon.ts':'export function Icon(){return null;}',
  'eta-render-test.ts':[
   "import{createElement as h}from'react';import{renderToStaticMarkup}from'react-dom/server';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{DetailTimeline,Overview,Supplements,detailActionVisibility}from'./pages/Detail.tsx';import{reportState}from'./lib/report.ts';import{I18nProvider}from'./i18n-react.ts';import i18n from'./i18n.ts';",
   "export async function renderHistory(language,items,supplements,older){await i18n.changeLanguage(language);const client=new QueryClient();client.setQueryData(['timeline'],{pages:[{items,next_cursor:null}],pageParams:[null]});if(older)client.setQueryData(['supplements'],{pages:[{items:supplements,next_cursor:'older'},{items:older,next_cursor:null}],pageParams:[null,'older']});try{return renderToStaticMarkup(h(QueryClientProvider,{client},h(I18nProvider,null,h(DetailTimeline,{requestRef:'SYNTHETIC',progress:null,state:'completed'}),h(Supplements,{value:{supplements},requestRef:'SYNTHETIC'}))));}finally{client.clear();}}",
   "export async function renderClosure(status,language,text){await i18n.changeLanguage(language);const value={display_status:status===null?'NOT_SERVICE':'TICKET_CREATED',ticket:status===null?null:{ticket_no:'SYNTHETIC',status},intake_no:'SYNTHETIC-INTAKE',safe_description:'报修（合成）',created_epoch_ms:'1792641600000',closure_text:text,note:'INTERNAL_NOTE（合成）',can_supplement:true,h5:{intent:'FAULT',ticket_version:1,evaluation:{rating:null,can_evaluate:false}}};return{html:renderToStaticMarkup(h(I18nProvider,null,h(Overview,{value}))),actions:detailActionVisibility(value,true)};}export async function render(status){await i18n.changeLanguage('zh-CN');const client=new QueryClient(),value={display_status:'TICKET_CREATED',ticket:{ticket_no:'SYNTHETIC',status}},state=reportState(value),progress={summary:'Synthetic public progress',updated_epoch_ms:'1792641600000',estimated_epoch_ms:'1792642500000'};try{return{state,html:renderToStaticMarkup(h(QueryClientProvider,{client},h(I18nProvider,null,h(DetailTimeline,{requestRef:'11111111111111111111111111111111',progress,state}))))};}finally{client.clear();}}"
  ].join('\n')
 }}),{render,renderClosure,renderHistory}=await import(await loader.moduleUrl('eta-render-test.ts'));
 const event=(status:string,minute:number,summary:string,event_type='TICKET_UPDATED')=>({event_type,summary,occurred_epoch_ms:String(Date.UTC(2026,11,18,2,minute)),occurred_at:'2026-12-18 10:'+minute+':00',ticket:{ticket_no:'SYNTHETIC',status},internal_note:'INTERNAL_ONLY'});
 const history=[
  event('COMPLETED',33,'工作人员已完成本轮处理：已更换 <模拟纸盒>'),event('REOPENED',31,'工单状态已更新'),
  event('COMPLETED',24,'工作人员已完成本轮处理：已清理进纸口'),event('IN_PROGRESS',19,'已恢复处理'),
  event('WAITING_REQUESTER',15,'工单状态已更新'),event('QUEUED',10,'工单已创建','TICKET_CREATED')
 ];
 for(const language of ['zh-CN','en']){
  const markup=await renderHistory(language,history,[{input_revision:'2',text:'纸盒入口'},{input_revision:'3',text:'第二次仅作补充'}]);
  assert.equal((markup.match(/data-stage=/gu)??[]).length,6);
  assert.equal((markup.match(/class="timeline-narrative selectable"/gu)??[]).length,2);
  assert.equal((markup.match(/<time /gu)??[]).length,6);
  for(const text of (language==='en'?['Round 2 completed','Round 1 completed','Work resumed','Waiting for your information','Update 1','Update 2']:['第 2 轮已完工','第 1 轮已完工','已恢复处理','等待您补充资料','补充 1','补充 2']))assert.ok(markup.includes(text),text);
  assert.match(markup,/已更换 &lt;模拟纸盒&gt;.*已清理进纸口.*纸盒入口.*第二次仅作补充/u);
  // The newest page arrives first, in ascending order. Loading older pages must not renumber it.
  const label=language==='en'?'Update':'补充';
  const newest=Array.from({length:20},(_,i)=>({input_revision:String(i+3),text:'material-'+(i+2)}));
  const oldest={input_revision:'2',text:'material-1'};
  for(const older of [undefined,[oldest]]){
   const html:string=await renderHistory(language,[],newest,older);
   const pairs=Array.from(html.matchAll(/<strong>([^<]+)<\/strong><p class="selectable">(material-\d+)<\/p>/gu),m=>[m[1],m[2]]);
   assert.deepEqual(pairs,[...newest,...(older??[])].map(({text})=>[label+' '+text.slice('material-'.length),text]));
  }
  const sparse:string=await renderHistory(language,[],[{input_revision:'2',text:null},{input_revision:'9007199254740994',text:'kept'}]);
  assert.ok(sparse.includes(label+' 9007199254740993</strong>'));
  assert.doesNotMatch(markup,/INTERNAL_ONLY|工单状态已更新|工单进度已更新|工作人员已完成本轮处理|Ticket progress updated/);
 }
 for(const[status,visible]of [['QUEUED',true],['NEW',true],['OPEN',true],['ACCEPTED',true],['IN_PROGRESS',true],['REOPENED',true],['RESOLVED',false],['COMPLETED',false],['DISMISSED',false]]as const){const view=await render(status);assert.equal(view.html.includes('预计修复时间'),visible,status);if(status==='QUEUED')assert.equal(view.state,'queued');}
 for(const status of ['DISMISSED',null])for(const language of ['zh-CN','en']){
  const view=await renderClosure(status,language,'已按您的要求撤销本次报修。');assert.match(view.html,/data-h5-closure-text/);
  const order=['data-h5-closure-text','报修（合成）'].map(marker=>view.html.indexOf(marker));assert.ok(order[1]>=0&&order[0]>order[1],'closure note follows the title at the bottom of the header card');assert.match(view.html,/class="detail-closure-note selectable"/);
  assert.match(view.html,/data-h5-status-icon="dismissed"/,'closed badge carries the CircleX mark');assert.ok(view.html.includes(language==='en'?'Closed':'已关闭'));assert.ok(view.html.includes('已按您的要求撤销本次报修。'));assert.doesNotMatch(view.html,/INTERNAL_NOTE/);assert.deepEqual(view.actions,{supplement:false,urge:false,evaluation:false,feedback:false});
  const generic=await renderClosure(status,language,'已关闭');assert.doesNotMatch(generic.html,/data-h5-closure-text/);assert.ok(generic.html.includes(language==='en'?'Closed':'已关闭'));
  for(const absent of [null,undefined])assert.doesNotMatch((await renderClosure(status,language,absent)).html,/data-h5-closure-text|INTERNAL_NOTE/);
  const escaped=await renderClosure(status,language,'<img src=x onerror=alert(1)>');assert.match(escaped.html,/&lt;img/);assert.doesNotMatch(escaped.html,/<img src=x/);
 }
 const {reportState,reportTone}=await import(await moduleUrl('lib/report.ts'));
 for(const status of ['DISMISSED']){assert.equal(reportState({ticket:{status},display_status:'TICKET_CREATED'}),'dismissed');assert.equal(reportTone('dismissed'),'neutral');}
 assert.equal(reportState({ticket:null,display_status:'NOT_SERVICE',closure_text:null}),'notService');
 for(const status of ['COMPLETED','RESOLVED'])assert.equal(reportState({ticket:{status},display_status:'TICKET_CREATED'}),'completed');
});
