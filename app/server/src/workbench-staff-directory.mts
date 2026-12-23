import {createHash} from 'node:crypto';
import type {PostgresPool} from './platform/postgres-pool.mjs';
import type {DirectorySnapshot} from './p2-007-staff-directory-contracts.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import {createThirdPartyStaffDirectoryStore} from './p2-007-staff-directory-store.mjs';

export function staffScope(rootRef:string,corpId:string,agentId:string){
  return 'workbench-staff:'+createHash('sha256').update(JSON.stringify([rootRef,corpId,agentId])).digest('hex');
}

// Keep the parent links for department selection, but publish neither the hospital
// hierarchy above the centre nor any phone numbers to this independent scope.
export function computerCentre(tree:DirectorySnapshot):DirectorySnapshot{
  const roots=tree.departments.filter(d=>d.name.trim()==='计算机中心');
  const root=roots[0];
  if(!root||roots.length!==1)throw Error('STAFF_DEPARTMENT_AMBIGUOUS');
  const ids=new Set([root.provider_department_id]);
  const departments=[...tree.departments].sort((a,b)=>a.depth-b.depth).filter(d=>{
    if(d===root)return true;
    if(!d.parent_provider_department_id||!ids.has(d.parent_provider_department_id))return false;
    ids.add(d.provider_department_id);
    return true;
  }).map(d=>({...d,depth:d.depth-root.depth,parent_provider_department_id:d===root?null:d.parent_provider_department_id}));
  const memberships=tree.memberships.filter(m=>ids.has(m.provider_department_id));
  const users=new Set(memberships.map(m=>m.provider_user_id));
  const members=tree.members.filter(m=>users.has(m.provider_user_id)).map(m=>({...m,phone:null}));
  if(!members.length)throw Error('STAFF_EMPTY');
  const snapshot_version=createHash('sha256').update(JSON.stringify([departments,members,memberships])).digest('hex');
  return {departments,members,memberships,snapshot_version,protocol_warnings:[],counts:{
    departments:departments.length,members:members.length,memberships:memberships.length,max_depth:Math.max(...departments.map(d=>d.depth)),
  }};
}

export function createStaffSync(pool:PostgresPool,source_scope:string,root_ref:string,fetchImpl:typeof fetch){
  const adapter=createThirdPartyStaffDirectoryAdapter({keyProvider:()=>process.env.THIRD_STAFF_INFO_SYNC_KEY,fetchImpl});
  const store=createThirdPartyStaffDirectoryStore({pool});
  const stop=new AbortController();
  let next=0,running:Promise<void>|null=null;
  async function sync(){
    try{
      const tree=await adapter.syncOrganizationTree({root_ref,signal:stop.signal});
      stop.signal.throwIfAborted();
      await store.publishSnapshot({source_scope,root_ref,snapshot:computerCentre(tree)});
      next=Date.now()+300_000;
    }catch{
      next=Date.now()+60_000;
      if(!stop.signal.aborted)console.warn('WORKBENCH_STAFF_DIRECTORY_SYNC_FAILED');
    }
  }
  return {
    tick(){if(!running&&!stop.signal.aborted&&Date.now()>=next)running=sync().finally(()=>{running=null;});},
    async close(){stop.abort();await running;adapter.close();},
  };
}
