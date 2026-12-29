import {readFileSync} from 'node:fs';
import path from 'node:path';
import {hash,record,safeFile} from './common.mjs';
import {execution,type Entry} from './routing.mjs';
import {counts,fileReportPrefix} from './run-tests.mjs';
import {verifyArtifact} from './verify-artifact.mjs';

// Only reuse completed individual files. A failed batch can contain valid
// predecessors. A later failed attempt overrides any earlier pass.
export function reusable(root:string,entries:Entry[],directories:string[]){
  if(!directories.length)return new Map<string,string>();
  return verifiedFiles(root,entries,directories,verifyArtifact(root));
}

export function verifiedFiles(root:string,entries:Entry[],directories:string[],manifest:string){
  const passed=new Map<string,string>();
  const selected=new Map(entries.map(e=>[e.path,e]));
  for(const dir of directories){
    const report=record(JSON.parse(readFileSync(safeFile(dir,'summary.json'),'utf8')));
    if(report.manifest_sha256!==manifest||report.representation!=='EXPLICIT_ROUTED_HOSTS'||!Array.isArray(report.files))
      throw Error('RESUME_ARTIFACT_MISMATCH: '+dir);
    for(const [index,raw] of report.files.entries()){
      const row=record(raw),entry=selected.get(String(row.path));
      if(!entry)continue;
      passed.delete(entry.path);
      if(row.status!=='PASS'||row.exit_code!==0||row.signal!==null||row.mode!==entry.mode)continue;
      const target=execution(root,entry);
      if(row.source_sha256!==hash(readFileSync(safeFile(root,entry.path)))||
        row.executed_sha256!==hash(readFileSync(target.file))||row.executable!==process.execPath)continue;
      const prefix=fileReportPrefix(index,entry.path);
      function evidence(key:string,suffix=key){
        const file=row[key+'_path'];
        if(typeof file!=='string'||path.basename(file)!==file||file!==prefix+'.'+suffix)throw Error('RESUME_INVALID_FILE');
        const bytes=readFileSync(safeFile(dir,file));
        if(hash(bytes)!==row[key+'_sha256'])throw Error('RESUME_EVIDENCE_DRIFT: '+file);
        return bytes.toString('utf8');
      }
      const c=counts(evidence('tap'));
      evidence('stderr');evidence('case_trace','cases.jsonl');
      if(c.tests>0&&c.tests===c.pass&&row.case_count===c.tests&&!c.fail&&!c.skipped&&!c.cancelled&&!c.todo)
        passed.set(entry.path,dir);
    }
  }
  return passed;
}
