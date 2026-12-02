import type {PostgresTransaction} from './platform/postgres-pool.mjs';

type Append=()=>unknown;
const tails=new WeakMap<PostgresTransaction,Append[]>();

export async function appendAtRealtimeTail(tx:PostgresTransaction,append:Append){
  const tail=tails.get(tx);
  if(tail)tail.push(append);else await append();
}

export async function withRealtimeTail<T>(tx:PostgresTransaction,work:()=>Promise<T>):Promise<T>{
  if(tails.has(tx))return work();
  const tail:Append[]=[];tails.set(tx,tail);
  try{
    const result=await work();
    tails.delete(tx);
    for(const append of tail)await append();
    return result;
  }finally{tails.delete(tx);}
}
