import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import type {ChildProcess} from 'node:child_process';

// Never enumerate previous runs. Each test claims its own new directories before
// launching Electron and records the exact input files before handing them off.
function identity(dir:string){
 const stat=lstatSync(dir,{bigint:true});
 if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync.native(dir)!==dir)throw Error('DESKTOP_FIXTURE_LINK');
 return String(stat.dev)+'/'+String(stat.ino);
}
function filesIn(dir:string){
 const files:string[]=[],directories:string[]=[];
 function walk(current:string){
  for(const entry of readdirSync(current,{withFileTypes:true})){
   const file=path.join(current,entry.name);
   if(entry.isSymbolicLink())throw Error('DESKTOP_FIXTURE_LINK');
   if(entry.isDirectory()){identity(file);walk(file);}
   else if(entry.isFile()&&lstatSync(file).nlink===1)files.push(file);
   else throw Error('DESKTOP_FIXTURE_ENTRY');
  }
  directories.push(current);
 }
 walk(dir);return {files,directories};
}
const hash=(file:string)=>createHash('sha256').update(readFileSync(file)).digest('hex');
const cacheNames=new Set(['Cache','Code Cache','GPUCache','GrShaderCache','ShaderCache','GPUPersistentCache','DawnGraphiteCache','DawnWebGPUCache']);
export function desktopFixtures(root:string){
 const owned=new Map<string,string>(),snapshots=new Map<string,Map<string,string>>(),children=new Set<ChildProcess>();
 const local=path.join(root,'.local/electron'),temp=path.join(local,'temp'),profiles=path.join(local,'profiles');
 function create(dir:string){
  const parent=path.dirname(dir);
  if((parent!==temp&&parent!==profiles)||!/^(?:startup|navigation|valley|updater|process-stage|integration)-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:-[a-z0-9-]+)?$/u.test(path.basename(dir)))throw Error('DESKTOP_FIXTURE_PATH');
  identity(parent);
  if(owned.has(dir)){
   if(owned.get(dir)!==identity(dir)||parent!==profiles)throw Error('DESKTOP_FIXTURE_CHANGED');
   return;
  }
  mkdirSync(dir,{mode:0o700});owned.set(dir,identity(dir));
 }
 function seal(dir:string){
  if(path.dirname(dir)!==temp||owned.get(dir)!==identity(dir))throw Error('DESKTOP_FIXTURE_UNKNOWN');
  snapshots.set(dir,new Map(filesIn(dir).files.map(file=>[file,hash(file)])));
 }
 function finish(){
  if([...children].some(child=>child.exitCode!==0||child.signalCode!==null))return false;
  let clean=true;
  for(const [dir,id] of owned){
   try{
    if(identity(dir)!==id)throw Error('DESKTOP_FIXTURE_CHANGED');
    const {files,directories}=filesIn(dir),proof=snapshots.get(dir);
    if(proof){
     // A fault test may deliberately remove an input. Unknown or modified files stay.
     if(files.some(file=>!proof.has(file)||hash(file)!==proof.get(file)))throw Error('DESKTOP_FIXTURE_DRIFT');
     files.forEach(file=>unlinkSync(file));
     directories.forEach(d=>rmdirSync(d));
    }else if(path.dirname(dir)===profiles){
     // Preserve screenshots, diagnostics, databases, and any non-cache state.
     const disposable=(file:string)=>{
      const rel=path.relative(dir,file).split(path.sep);
      return rel[0]==='sessionData'&&(cacheNames.has(rel[1]??'')||rel[1]==='Partitions'&&cacheNames.has(rel[3]??''));
     };
     files.filter(disposable).forEach(file=>unlinkSync(file));
     directories.filter(disposable).forEach(d=>rmdirSync(d));
    }else clean=false;
   }catch{clean=false;}
  }
  if(!clean)process.stderr.write('DESKTOP_FIXTURE_RETAINED\n');
  return clean;
 }
 return {create,seal,track:(child:ChildProcess)=>{children.add(child);},finish};
}
