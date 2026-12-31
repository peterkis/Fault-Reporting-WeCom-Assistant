// Only the retired-link verification host supplies this document.
import type {VerificationRead} from './entry';

export async function openVerificationPage(member:boolean,fragment:string,read:VerificationRead,active:()=>boolean){
 const grant=new URLSearchParams(fragment.slice(1)).get('grant');
 if(grant){
  const response=await read(member?'/api/reporter/member-entry/prepare':'/api/reporter/access/exchange',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grant}),
  });
  if(!active())return null;
  if(member){
   const body=response?.body;
   if(body&&typeof body==='object'&&'entry_path'in body&&typeof body.entry_path==='string'&&
      /^\/wecom\/yixiaoxiu\/continue\/[a-f0-9]{64}$/u.test(body.entry_path))location.assign(body.entry_path);
   return null;
  }
 }
 if(member)return null;
 const body=(await read('/api/reporter/bootstrap'))?.body;
 return body&&typeof body==='object'&&'public_ref'in body&&typeof body.public_ref==='string'&&
   /^[A-Za-z0-9_-]{32}$/u.test(body.public_ref)?body.public_ref:null;
}
