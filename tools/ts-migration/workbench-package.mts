import {isBuiltin} from 'node:module';
import path from 'node:path';
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {hash,record,safeFile,sourceRoot} from './common.mjs';
import {verifyArtifact} from './verify-artifact.mjs';

const entry='app/server/scripts/human-workbench.mjs';
const roles='app/server/scripts/human-workbench-role.mjs';
const services='app/server/scripts/workbench-role-services.mjs';
const catalogFiles=['alias-dictionary','service-catalog','deterministic-rules'].map(n=>'config_examples/p2-007-'+n+'.example.json');
const production=['@wecom/aibot-node-sdk','pg','pinyin-pro','sharp'];
const verificationImports=new Map([
  ['app/server/src/verification-probes.mjs','../scripts/verification-catalog.mjs'],
  ['app/server/src/p2-016-runtime.mjs','./yxx-limited-write-catalog.mjs'],
]);
function requireCondition(test:unknown,code:string):asserts test{
 if(!test)throw Error('WORKBENCH_RELEASE_'+code);
}

/** Derive only the two role roots and their runtime imports. Reject any new unreviewed external or computed load. */
export function workbenchModules(read:(name:string)=>Buffer){
 const seen=new Set<string>(),queue=[entry,roles],external=new Set<string>();
 while(queue.length){
  const file=queue.pop();if(!file||seen.has(file))continue;
  requireCondition([entry,roles,services,'shared/workbench-search-contracts.mjs','shared/workbench-web-report-browser-contracts.mjs'].includes(file)||/^app\/server\/src\/[a-zA-Z0-9._/-]+\.mjs$/u.test(file),'MODULE_LOCATION');
  requireCondition(!/(?:-test-authentication|readonly-verification-entry|isolated-role|live-e2e|sdk-lifecycle|synthetic-e2e|limited-write-catalog)\.mjs$/u.test(file),'VERIFICATION_MODULE');
  seen.add(file);
  const source=ts.createSourceFile(file,read(file).toString('utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  function visit(n:ts.Node){
   let specifier:ts.Expression|undefined;
   const dynamic=ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword;
   if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n))specifier=n.moduleSpecifier;
   if(ts.isCallExpression(n)&&(dynamic||ts.isIdentifier(n.expression)&&n.expression.text==='require')){
    specifier=n.arguments[0];requireCondition(specifier,'COMPUTED_IMPORT');
   }
   if(specifier){
    requireCondition(ts.isStringLiteralLike(specifier),'COMPUTED_IMPORT');
    const name=specifier.text;
    if(dynamic&&verificationImports.get(source.fileName)===name)return;
    if(name.startsWith('.'))queue.push(path.posix.join(path.posix.dirname(source.fileName),name));
    else if(!isBuiltin(name)){requireCondition(production.includes(name),'EXTERNAL');external.add(name);}
   }
   ts.forEachChild(n,visit);
  }
  visit(source);
 }
 requireCondition(seen.has(services)&&production.every(dep=>external.has(dep)),'INCOMPLETE');
 return [...seen].sort();
}

// npm lock v3 already pins each install location. Follow nested dependencies
// before falling back to a hoisted package. Optional native packages remain
// subject to npm's platform filters and the integrity of the original lock.
export function runtimeLock(lock:Record<string,unknown>){
 const packages=record(lock.packages),root=record(packages['']),all=record(root.dependencies);
 requireCondition(lock.lockfileVersion===3,'LOCK_FORMAT');
 const dependencies=Object.fromEntries(production.map(name=>[name,all[name]]));
 const identity={name:'yixiaoxiu-human',version:'1.0.0'};
 const result:Record<string,unknown>={'':{...identity,dependencies}};
 function include(from:string,name:string,optional:boolean){
  requireCondition(/^(?:@[\w.-]+\/)?[\w.-]+$/u.test(name)&&name!=='.'&&name!=='..','PACKAGE_NAME');
  let parent=from;
  for(;;){
   const location=(parent?parent+'/':'')+'node_modules/'+name;
   if(Object.hasOwn(packages,location)){
    if(Object.hasOwn(result,location))return;
    const item=record(packages[location]);
    requireCondition(!item.link&&!item.dev&&typeof item.integrity==='string'&&typeof item.resolved==='string'&&item.resolved.startsWith('https://'),'UNPINNED');
    result[location]=item;
    for(const [key,opt] of [['dependencies',false],['optionalDependencies',true],['peerDependencies',false]] as const){
     const metadata=record(item.peerDependenciesMeta??{});
     for(const dependency of Object.keys(record(item[key]??{}))){
      include(location,dependency,opt||key==='peerDependencies'&&record(metadata[dependency]??{}).optional===true);
     }
    }
    return;
   }
   if(!parent)break;
   const at=parent.lastIndexOf('/node_modules/');parent=at<0?'':parent.slice(0,at);
  }
  requireCondition(optional,'DEPENDENCY_MISSING');
 }
 for(const name of production){
  const info=record(packages['node_modules/'+name]);
  requireCondition(info.version===dependencies[name],'DIRECT_PIN');
  include('',name,false);
 }
 return {pkg:{...identity,private:true,type:'module',engines:{node:'24.x'},scripts:{
  check:'node '+entry+' --check',start:'node '+entry+' --start'},dependencies},
  lock:{...identity,lockfileVersion:3,requires:true,packages:result}};
}

export function packageWorkbench(root:string,destination:string){
 const target=path.resolve(destination),parent=path.dirname(target);
 requireCondition(path.isAbsolute(destination)&&!existsSync(target)&&realpathSync.native(parent)===parent&&
   !lstatSync(parent).isSymbolicLink()&&!target.startsWith(root+path.sep)&&target!==root,'NEW_EXTERNAL_DIRECTORY_REQUIRED');
 const expected=verifyArtifact(root);
 const runtime=path.join(root,'.build/runtime');
 const manifest=readFileSync(safeFile(runtime,'build-manifest.json'));
 requireCondition(hash(manifest)===expected,'MANIFEST_CHANGED');
 const build=record(JSON.parse(manifest.toString('utf8')) as unknown),source=record(build.source);
 requireCondition(source.dirty===false&&typeof source.head==='string'&&Array.isArray(build.outputs),'COMMITTED_BUILD_REQUIRED');
 const index=new Map<string,string>();
 for(const raw of build.outputs){
  const item=record(raw);
  requireCondition(typeof item.path==='string'&&typeof item.sha256==='string','MANIFEST');
  index.set(item.path,item.sha256);
 }
 const read=(name:string)=>{
  const bytes=readFileSync(safeFile(runtime,name));requireCondition(hash(bytes)===index.get(name),'DRIFT');return bytes;
 };
 const modules=workbenchModules(read);
 const {pkg,lock}=runtimeLock(record(JSON.parse(read('package-lock.json').toString('utf8')) as unknown));
 const assets=[...index.keys()].filter(n=>/^(?:web\/(?:admin-workbench|desktop-login)|h5|database\/formal)\//u.test(n)&&!n.endsWith('.map'));
 for(const name of ['web/admin-workbench/index.html','web/desktop-login/.vite/manifest.json','web/desktop-login/asset-inventory.json','h5/index.html','database/formal/manifest.json','database/formal/B0001.sql'])requireCondition(assets.includes(name),'ASSET_MISSING');
 mkdirSync(target,{mode:0o700});
 const files:Record<string,string>={};
 const put=(name:string,bytes:Buffer)=>{
  const file=path.join(target,name);
  requireCondition(file.startsWith(target+path.sep)&&!name.split('/').includes('..'),'UNSAFE_OUTPUT');
  mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,bytes,{flag:'wx'});files[name]=hash(bytes);
 };
 const json=(data:unknown)=>Buffer.from(JSON.stringify(data,null,2)+'\n');
 for(const file of [...modules,...catalogFiles,...assets])put(file,read(file));
 put('package.json',json(pkg));put('package-lock.json',json(lock));
 const report={host:'human-v1',head:source.head,build:expected,modules:modules.length,dependencies:Object.keys(lock.packages).length-1};
 put('release.json',json({...report,files}));
 return {...report,files:Object.keys(files).length};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [flag,out,...extra]=process.argv.slice(2);
 requireCondition(flag==='--out'&&out&&!extra.length,'ARGUMENTS');
 console.log(JSON.stringify(packageWorkbench(sourceRoot(),out)));
}
