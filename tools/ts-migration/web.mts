import path from 'node:path';
import {writeFileSync,readFileSync,existsSync,mkdtempSync,realpathSync,rmSync,rmdirSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {brotliCompressSync,constants,gzipSync,gunzipSync} from 'node:zlib';
import {controlledBuildRoot,runNode,outputFiles,record,hash,safeFile,workspaceFiles,slash,isH5ProductionInput,h5OutputFiles,h5StartupMetrics} from './common.mjs';
type WebProject = 'app/pc-admin' | 'app/h5';
const ENV_ASSET=/^assets\/login-environment-v1-[A-Za-z0-9_-]+\.pmrem$/u;
const BRAND_ASSET=/^assets\/yixiaoxiu-(?:logo|favicon)-[A-Za-z0-9_-]+\.svg$/u;
const typecheckProjects = ['pc', 'h5', 'desktop'] as const;
type TypecheckProject = typeof typecheckProjects[number];
let activeTypecheck: {root: string; directory: string} | undefined;

// The synchronous gate checks these projects before each independent emit. Only
// TypeScript's own incremental state is shared, for the lifetime of this gate.
export function withWebTypecheckCache<T>(root: string, run: () => T): T {
  const directory = mkdtempSync(path.join(tmpdir(), 'migration-web-types-'));
  const previous = activeTypecheck;
  activeTypecheck = {root, directory};
  try { return run(); }
  finally {
    activeTypecheck = previous;
    for (const name of typecheckProjects) rmSync(path.join(directory, name + '.tsbuildinfo'), {force:true});
    rmdirSync(directory);
  }
}

function checkedFiles(root: string, project: TypecheckProject, args: string[]): Set<string> {
  const cache = activeTypecheck?.root === root ? activeTypecheck.directory : undefined;
  const incremental = cache ? ['--incremental', '--tsBuildInfoFile', path.join(cache, project + '.tsbuildinfo')] : [];
  const result = spawnSync(process.execPath, [...args, ...incremental, '--listFiles'], {
    cwd:root, encoding:'utf8', windowsHide:true, maxBuffer:16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const diagnostics = result.stdout.split(/\r?\n/u).filter(line => !path.isAbsolute(line) || /error TS\d+:/u.test(line));
    throw new Error('MIGRATION_COMMAND_FAILED: ' + result.status + '\n' + diagnostics.join('\n') + result.stderr);
  }
  return new Set(result.stdout.trimEnd().split(/\r?\n/u).map(slash));
}
function typecheckProject(root:string,relative:WebProject):void {
  const project=path.join(root,relative),code=relative==='app/h5'?'H5':'WEB01';
  const declared=record(JSON.parse(readFileSync(safeFile(project,'package.json'),'utf8')) as unknown);
  const installed=record(record(JSON.parse(readFileSync(safeFile(root,'package.json'),'utf8')) as unknown).devDependencies);
  for(const [name,version] of Object.entries({...record(declared.dependencies),...record(declared.devDependencies)})){
    const alias=name==='typescript'?'typescript-web':name;
    if(installed[alias]!== (name==='typescript'?'npm:typescript@'+String(version):version))throw new Error(code+'_DEPENDENCY_LOCK_DRIFT: '+name);
    const actual=record(JSON.parse(readFileSync(path.join(root,'node_modules',alias,'package.json'),'utf8')) as unknown);
    if(actual.version!==version)throw new Error(code+'_INSTALLED_DEPENDENCY_DRIFT: '+name);
  }
  const config=record(JSON.parse(readFileSync(safeFile(project,'tsconfig.json'),'utf8')) as unknown),options=record(config.compilerOptions);
  for(const key of ['strict','noUncheckedIndexedAccess','exactOptionalPropertyTypes','useUnknownInCatchVariables','verbatimModuleSyntax','forceConsistentCasingInFileNames','noEmit','noEmitOnError'])if(options[key]!==true)throw new Error(code+'_STRICT_FLAG_REQUIRED: '+key);
  // Preserve the prototype's vendor declaration exception. Our public .d.ts inputs
  // are also checked by the existing strict root type program with skipLibCheck=false.
  if(options.noCheck||['noImplicitAny','strictNullChecks',...(relative==='app/h5'?['strictFunctionTypes','strictBindCallApply','strictPropertyInitialization','noImplicitThis','alwaysStrict']:[])].some(k=>options[k]===false))throw new Error(code+'_TYPE_BYPASS');
  const args=[path.join(root,'node_modules/typescript-web/bin/tsc'),'-p',path.join(project,'tsconfig.json')];
  const checked=checkedFiles(root,relative==='app/h5'?'h5':'pc',args);
  const sources=workspaceFiles(root, f=>relative==='app/h5'?isH5ProductionInput(f)&&/\.(mts|ts|tsx)$/u.test(f):/^app\/pc-admin\/(?!desktop\/).+\.(mts|ts|tsx)$/u.test(f));
  if(!sources.length||relative==='app/h5'&&!sources.some(f=>f.startsWith('app/h5/src/'))||sources.some(f=>!checked.has(slash(path.join(root,f)))))throw new Error(code+'_UNCHECKED_SOURCE');
}
export function typecheckH5(root:string):void { typecheckProject(root,'app/h5'); }
export function typecheckDesktop(root:string):void {
  const sources=workspaceFiles(root, file=>/^app\/pc-admin\/desktop\/.+\.(?:mts|cts)$/u.test(file));
  if(!sources.length)return;
  const config=path.join(root,'app/pc-admin/desktop/tsconfig.json');if(!existsSync(config))throw Error('DESKTOP_TYPES_CONFIG_MISSING');
  const args=[path.join(root,'node_modules/typescript/bin/tsc'),'-p',config,'--noEmit'];
  const effective=record(record(JSON.parse(execFileSync(process.execPath,[...args,'--showConfig'],{cwd:root,encoding:'utf8',windowsHide:true}))).compilerOptions);
  for(const key of ['strict','noUncheckedIndexedAccess','exactOptionalPropertyTypes','useUnknownInCatchVariables','noEmitOnError'])if(effective[key]!==true)throw Error('DESKTOP_STRICT_FLAG_REQUIRED:'+key);
  if(effective.noCheck||effective.skipLibCheck)throw Error('DESKTOP_TYPE_BYPASS');
  const checked=checkedFiles(root,'desktop',args);
  if(sources.some(file=>!checked.has(slash(path.join(root,file)))))throw Error('DESKTOP_UNCHECKED_SOURCE');
}
export function typecheckWeb(root:string):void { typecheckProject(root,'app/pc-admin'); typecheckH5(root); typecheckDesktop(root); }
export function buildWeb(root:string):void {
  typecheckWeb(root);
  // Source layout is independent of the established runtime asset location.
  // Vite resolves the config through the physical path. Use the same project
  // spelling for its root, including Windows temp paths with 8.3 aliases.
  const project=realpathSync.native(path.join(root,'app/pc-admin')),output=path.join(controlledBuildRoot(root),'emit/web/admin-workbench');
  runNode(root,[path.join(root,'node_modules/vite/bin/vite.js'),'build',project,'--outDir',output,'--emptyOutDir']);
  const files=outputFiles(output);
  if(!files.includes('index.html')||!files.includes('.vite/manifest.json')||files.some(f=>!['index.html','.vite/manifest.json'].includes(f)&&!/^assets\/[A-Za-z0-9_-]+\.(js|css|woff2)$/u.test(f)&&!BRAND_ASSET.test(f)))throw new Error('WEB01_BUILD_OUTPUT_INVALID');
  // App starts this import on every visit, in parallel with the session check.
  // Let the HTML parser discover just this chunk, without executing optional routes or sounds.
  const manifest=record(JSON.parse(readFileSync(safeFile(output,'.vite/manifest.json'),'utf8')) as unknown);
  const workbench=manifest['src/app/Workbench.tsx'];
  if(workbench){
    const {file,css=[]}=record(workbench);
    if(typeof file!=='string'||!files.includes(file)||!file.endsWith('.js')||
      !Array.isArray(css)||!css.every(item=>typeof item==='string'&&files.includes(item)&&item.endsWith('.css')))throw Error('WEB01_PRELOAD_INVALID');
    const head=[
      '<link rel="modulepreload" crossorigin href="/workbench/app/'+file+'">',
      ...css.map(item=>'<link rel="preload" as="style" crossorigin href="/workbench/app/'+item+'">'),
    ].join('\n');
    const entry=safeFile(output,'index.html');
    writeFileSync(entry,readFileSync(entry,'utf8').replace('</head>',head+'\n</head>'));
  }
  // Only generated sidecars may extend the validated Vite asset set.
  const representations=emitRepresentations(output,files.filter(file=>/\.(?:js|css)$/u.test(file)));
  const sidecars=representations.filter(item=>item.encoding!=='identity').map(item=>item.file);
  writeFileSync(path.join(output,'asset-inventory.json'),JSON.stringify([...files,...sidecars].sort())+'\n');
  const lock=record(JSON.parse(readFileSync(safeFile(root,'package-lock.json'),'utf8')) as unknown);
  writeFileSync(path.join(output,'dependency-inventory.json'),JSON.stringify({lock_sha256:hash(readFileSync(safeFile(root,'package-lock.json'))),packages:lock.packages})+'\n');
  const loginConfig=path.join(project,'vite.login.config.ts');
  if(existsSync(loginConfig)){
    const loginOutput=path.join(controlledBuildRoot(root),'emit/web/desktop-login');
    runNode(root,[path.join(root,'node_modules/vite/bin/vite.js'),'build',project,'--config',loginConfig,'--outDir',loginOutput,'--emptyOutDir']);
    finalizeDesktopLogin(root,loginOutput);
  }
  emitH5(root);
}
/** Shared by the ordinary web build and the isolated desktop-login producer. */
export function finalizeDesktopLogin(root:string,loginOutput:string):void {
  const loginFiles=outputFiles(loginOutput);
  if(!loginFiles.includes('.vite/manifest.json')||loginFiles.some(file=>file!=='.vite/manifest.json'&&!/^assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|woff2)$/u.test(file)&&!ENV_ASSET.test(file)&&!BRAND_ASSET.test(file)))throw Error('DESKTOP_LOGIN_BUILD_OUTPUT_INVALID');
  const environments=loginFiles.filter(file=>ENV_ASSET.test(file));
  if(environments.length===0)throw Error('DESKTOP_LOGIN_ENVIRONMENT_MISSING');
  if(environments.length>1)throw Error('DESKTOP_LOGIN_ENVIRONMENT_LIMIT');
  const lock=record(JSON.parse(readFileSync(safeFile(root,'package-lock.json'),'utf8')) as unknown);
  if(environments.length===1){
    const environment=environments[0];if(!environment)throw Error('DESKTOP_LOGIN_ENVIRONMENT_MISSING');
    const metadata=record(JSON.parse(readFileSync(safeFile(root,'app/pc-admin/src/login/assets/login-environment-v1.manifest.json'),'utf8')) as unknown);
    const engine=record(metadata.engine),generator=record(metadata.generator),payload=record(metadata.payload),decoded=record(metadata.decoded),texture=record(metadata.texture);
    const lockedThree=record(record(lock.packages)['node_modules/three']);
    if(metadata.schemaVersion!==1||metadata.version!==1||engine.package!=='three'||engine.version!=='0.186.1'||engine.revision!=='186'||lockedThree.version!==engine.version||generator.commit!=='e9892ba81bf17072b4694e89a1372323e2a9e14c'||generator.buildEnvironmentBodySha256!=='bbf4d4f516f6afd54b609ebb19ecfccb9321e3d8ce0a6f9d3f383ad4298f94ea'||generator.cubeSize!==256||generator.sigma!==0.035)throw Error('DESKTOP_LOGIN_ENVIRONMENT_REBAKE_REQUIRED');
    if(payload.sourceFile!=='login-environment-v1.pmrem'||payload.bytes!==880178||payload.sha256!=='dfe29d470a36a2cb171559d79437ad2ab95478d7a94a42037188c6f0005bec3b'||payload.mime!=='application/octet-stream'||payload.representation!=='identity'||payload.httpContentEncoding!==null||payload.sidecars!==false||decoded.bytes!==6291456||decoded.sha256!=='fd1d0fbaf0ebf04caa87c7f365de90e975372ac1fa7842c79616de3fc8e657ab'||decoded.width!==768||decoded.height!==1024||decoded.channels!==4||decoded.element!=='uint16-half-float-bits'||decoded.byteOrder!=='little-endian')throw Error('DESKTOP_LOGIN_ENVIRONMENT_METADATA_INVALID');
    const expected={class:'DataTexture',format:'RGBAFormat',type:'HalfFloatType',mapping:'CubeUVReflectionMapping',colorSpace:'srgb-linear',minFilter:'LinearFilter',magFilter:'LinearFilter',wrapS:'ClampToEdgeWrapping',wrapT:'ClampToEdgeWrapping',generateMipmaps:false,mipmaps:[],flipY:false,internalFormat:null,anisotropy:1,premultiplyAlpha:false,unpackAlignment:4,needsUpdate:true,renderTargetFlagOverride:false};
    if(Object.entries(expected).some(([key,value])=>JSON.stringify(texture[key])!==JSON.stringify(value)))throw Error('DESKTOP_LOGIN_ENVIRONMENT_METADATA_INVALID');
    const bytes=readFileSync(safeFile(loginOutput,environment));
    if(bytes.length!==payload.bytes||hash(bytes)!==payload.sha256)throw Error('DESKTOP_LOGIN_ENVIRONMENT_PAYLOAD_DRIFT');
    const raw=gunzipSync(bytes,{maxOutputLength:6291456});
    if(raw.length!==decoded.bytes||hash(raw)!==decoded.sha256)throw Error('DESKTOP_LOGIN_ENVIRONMENT_RAW_DRIFT');
  }
  const manifest=record(JSON.parse(readFileSync(safeFile(loginOutput,'.vite/manifest.json'),'utf8')) as unknown);
  record(manifest['src/login/main.ts']).loginRepresentations=emitRepresentations(loginOutput,loginFiles.filter(file=>file.startsWith('assets/')));
  writeFileSync(path.join(loginOutput,'.vite/manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  writeFileSync(path.join(loginOutput,'asset-inventory.json'),JSON.stringify(outputFiles(loginOutput))+'\n');
  writeFileSync(path.join(loginOutput,'dependency-inventory.json'),JSON.stringify({lock_sha256:hash(readFileSync(safeFile(root,'package-lock.json'))),packages:lock.packages})+'\n');
}
function emitRepresentations(output:string,sources:string[]){
  const representations=[];
  for(const source of sources){
    const bytes=readFileSync(safeFile(output,source));representations.push({file:source,source,encoding:'identity',bytes:bytes.length,sha256:hash(bytes)});
    if(!/\.(?:js|css)$/u.test(source))continue;
    for(const [encoding,suffix,encoded] of [['gzip','.gz',gzipSync(bytes,{level:9})],['br','.br',brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:11}})]] as const){
      const file=source+suffix;writeFileSync(path.join(output,file),encoded);representations.push({file,source,encoding,bytes:encoded.length,sha256:hash(encoded)});
    }
  }
  return representations;
}
function emitH5(root:string):void {
  const output=path.join(controlledBuildRoot(root),'emit/h5');
  runNode(root,[path.join(root,'node_modules/vite/bin/vite.js'),'build',path.join(root,'app/h5'),'--outDir',output,'--emptyOutDir']);
  const original=h5OutputFiles(root,false),manifest=record(JSON.parse(readFileSync(safeFile(output,'.vite/manifest.json'),'utf8')) as unknown),main=record(manifest['index.html']);
  // Public files are already compared against source bytes by h5OutputFiles.
  // Register them in the reachable graph as well as the artifact inventory.
  main.assets=[...new Set([...(Array.isArray(main.assets)?main.assets:[]),...original.filter(file=>/^assets\//u.test(file)&&!file.endsWith('.js')&&!file.endsWith('.css'))])];
  main.h5Representations=emitRepresentations(output,original.filter(file=>file.startsWith('assets/')));writeFileSync(path.join(output,'.vite/manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  const startup=h5StartupMetrics(root);writeFileSync(path.join(output,'startup-metrics.json'),JSON.stringify(startup)+'\n');
  const files=h5OutputFiles(root,false);
  writeFileSync(path.join(output,'asset-inventory.json'),JSON.stringify(files)+'\n');
  const lock=record(JSON.parse(readFileSync(safeFile(root,'package-lock.json'),'utf8')) as unknown);
  writeFileSync(path.join(output,'dependency-inventory.json'),JSON.stringify({lock_sha256:hash(readFileSync(safeFile(root,'package-lock.json'))),packages:lock.packages})+'\n');
  if([startup.initial,...startup.routes].some(item=>item.gzip>startup.js_budget_gzip))throw new Error('H5_STARTUP_BUDGET_EXCEEDED');
  if(startup.assets.some(item=>/^assets\/prepaint-/u.test(item.file)&&item.gzip>startup.prepaint_budget_gzip))throw new Error('H5_PREPAINT_BUDGET_EXCEEDED');
}
export function buildH5(root:string):void { typecheckH5(root); emitH5(root); }
