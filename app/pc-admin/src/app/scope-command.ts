import {wasCommandDispatched} from '../api/client';
import {useLayoutEffect,useRef} from 'react';
import {useQueryClient,type QueryClient} from '@tanstack/react-query';

// Capture only unresolved operations when the scope shield disposes the presentation.
// The cache retains these in this session's memory until the authorized controller returns.
const writers=new WeakMap<QueryClient,Set<()=>void>>();
export const scopeCommandKey=(principal:string,kind:string,id:string,purpose:string)=>['scope-command',principal,kind,id,purpose] as const;
type CommandKey=ReturnType<typeof scopeCommandKey>;
export function pendingSubmission<T>(intent:T|null,idOf:(intent:T)=>string,receiptId:string|null,retainPayload:boolean){
  if(intent!==null&&wasCommandDispatched(intent))return {id:idOf(intent),command:retainPayload?intent:null};
  return receiptId?{id:receiptId,command:null}:null;
}
export function captureScopeCommands(client:QueryClient){
  for(const write of writers.get(client)??[])write();
}
export function attachScopeCommand<T>(client:QueryClient,key:CommandKey,read:()=>T|null,restore:(value:T)=>void){
  const session=()=>client.getQueryCache().find({queryKey:['session'],exact:true});
  const owner=session();
  const saved=client.getQueryData<T>(key);
  if(saved!=null){
    restore(saved);
    client.removeQueries({queryKey:key,exact:true});
  }
  let group=writers.get(client);
  if(!group){group=new Set();writers.set(client,group);}
  const write=()=>{
    if(!owner||session()!==owner||client.getQueryData<{principal_id:string}>(['session'])?.principal_id!==key[1])return;
    const value=read();
    if(value!==null)client.setQueryData(key,value);
  };
  group.add(write);
  return ()=>{group.delete(write);};
}
export function useScopeCommand<T>(principal:string,kind:string,id:string,purpose:string,read:()=>T|null,restore:(value:T)=>void){
  const client=useQueryClient(),callbacks=useRef({read,restore});callbacks.current={read,restore};
  useLayoutEffect(()=>attachScopeCommand(client,scopeCommandKey(principal,kind,id,purpose),
    ()=>callbacks.current.read(),value=>callbacks.current.restore(value)),[client,principal,kind,id,purpose]);
}
