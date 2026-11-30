import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';

// The fixtures hold receipts before dispatch and view delivery after response.
// Count the actual network fetch between those boundaries for every API GET.
function trackApiReads(send:typeof fetch,page:{baseURI:string;location:{origin:string}}){
  let started=0,settled=0;
  let awaitingColumns:Set<string>|undefined;
  const authorizationDenials:{path:string;column:string|null;status:number}[]=[];
  let roleWrite:Promise<void>|undefined,releaseRoleWrite:(()=>void)|undefined;

  const trackedFetch:typeof fetch=async(input,options)=>{
    const request=input instanceof Request?input:undefined;
    const url=new URL(request?.url??String(input),page.baseURI);
    const method=options?.method??request?.method??'GET';
    if(url.origin!==page.location.origin||!url.pathname.startsWith('/api/')||method.toUpperCase()!=='GET'){
      return send(input,options);
    }
    while(roleWrite)await roleWrite;
    const board=url.pathname==='/api/workbench/board';
    const catalog=url.pathname==='/api/workbench/service-catalog';
    const column=board?url.searchParams.get('column')??'pending':null;
    // A request already in flight at denial cannot count as its refetch.
    const columnsAtStart=awaitingColumns;
    started++;
    try{
      const response=await send(input,options);
      if((board||catalog)&&[401,403,404].includes(response.status)){
        authorizationDenials.push({path:url.pathname,column,status:response.status});
      }
      if(response.ok&&column!==null)columnsAtStart?.delete(column);
      return response;
    }finally{
      settled++;
    }
  };

  return {
    fetch:trackedFetch,
    authorizationDenials,
    markReviewDenial(){awaitingColumns??=new Set(['pending','active','handled']);},
    pauseWhenSettled(afterDenial:boolean){
      // Return a terminal result. The browser wait retries exceptions.
      if(authorizationDenials.length)return authorizationDenials;
      if(started!==settled||(afterDenial&&awaitingColumns?.size!==0))return false;
      // Fence new dispatches in the same browser turn that observed the drain.
      roleWrite??=new Promise<void>(resolve=>{releaseRoleWrite=resolve;});
      return true;
    },
    resume(){
      roleWrite=undefined;
      releaseRoleWrite?.();
      releaseRoleWrite=undefined;
    },
  };
}

export const t35ApiReadScript=`globalThis.__t35ApiReads=(${trackApiReads.toString()})(fetch,document);`;

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
export async function withSettledApiReads(browser:Pick<Browser,'waitFor'|'evaluate'>,phase:'downgrade'|'regrant',write:()=>Promise<unknown>){
  try{
    const result:unknown=await browser.waitFor(`globalThis.__t35ApiReads.pauseWhenSettled(${phase==='regrant'})`);
    if(result!==true)throw new Error('T35_BOARD_READ_DENIED before '+phase+' '+JSON.stringify(result));
    await write();
  }finally{
    await browser.evaluate('globalThis.__t35ApiReads.resume()');
  }
}
