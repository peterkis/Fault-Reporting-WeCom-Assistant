export type VerificationRead=(path:string,options?:RequestInit)=>Promise<{body:unknown}|null>;
export interface CapturedReporterAccess {
 readonly member:boolean;
 readonly verification?:(read:VerificationRead,active:()=>boolean,first:boolean)=>Promise<string|null>;
}
export interface ReporterEntry extends CapturedReporterAccess {readonly publicRef:string|null;readonly feedback:boolean}

/** Current card URLs carry only a public reference. Never interpret an
 * arbitrary fragment on a member card as an authentication credential. */
export function captureReporterEntry():CapturedReporterAccess|null {
 const mode=document.documentElement.dataset.reporterIdentity;
 if(!mode)return null;
 const member=mode==='MEMBER_REQUIRED';
 if(location.pathname==='/reporter/'||location.pathname==='/reporter/open'){
  // These documents can only be served by the independent verification hosts.
  let fragment=location.hash;
  history.replaceState(null,'',member?location.pathname:'/reporter/');
  return {member,async verification(read,active,first){
   const raw=first?fragment:'';fragment='';
   const {openVerificationPage}=await import('./verification-entry');
   return active()?openVerificationPage(member,raw,read,active):null;
  }};
 }
 if(!member)return null;
 history.replaceState(null,'',location.pathname);
 return {member:true};
}
