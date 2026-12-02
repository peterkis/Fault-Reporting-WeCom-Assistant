import type {PostgresTransaction} from './platform/postgres-pool.mjs';

type Append=()=>unknown;
type Permission=()=>Promise<boolean>;
const tails=new WeakMap<PostgresTransaction,{appends:Append[];permissions?:Permission[]|undefined}>();

// Only the outer staff ledger supplies a permission list. Jobs and standalone Control keep their own boundaries.
export function recheckCommandPermission(tx:PostgresTransaction,permission:Permission){
  tails.get(tx)?.permissions?.push(permission);
}

export async function appendAtRealtimeTail(tx:PostgresTransaction,append:Append){
  const tail=tails.get(tx);
  if(tail)tail.appends.push(append);else await append();
}

export async function withRealtimeTail<T>(tx:PostgresTransaction,work:()=>Promise<T>,permissions?:Permission[]):Promise<T>{
  if(tails.has(tx))return work();
  const tail:Append[]=[];tails.set(tx,{appends:tail,permissions});
  try{
    const result=await work();
    tails.delete(tx);
    for(const append of tail)await append();
    return result;
  }finally{tails.delete(tx);}
}
