import type { ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { failP2016 } from './p2-016-domain-contracts.mjs';
import {negotiateStaticEncoding,type StaticEncoding} from './static-encoding.mjs';
const UI=/^\/workbench\/app(?:\/(?:items\/(?:ticket|review|intake)\/[0-9a-f-]{36}\/?|settings\/(?:staff|source-groups|reporter-directory)\/?|reports\/new\/?|incidents\/candidates(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})?\/?|incidents\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/?|))?$/iu;
export function createWeb01WorkbenchStatic({enabled=false,embeddedLogin=false,conversationsEnabled=false,notificationExceptionsEnabled=false,webReportsEnabled=false,attachmentsEnabled=false,employeeMediaEnabled=false,actorAvatarsEnabled=false}: {enabled?:boolean;embeddedLogin?:boolean;conversationsEnabled?:boolean;notificationExceptionsEnabled?:boolean;webReportsEnabled?:boolean;attachmentsEnabled?:boolean;employeeMediaEnabled?:boolean;actorAvatarsEnabled?:boolean}={}) {
  return async(pathname: string,response: ServerResponse)=>{
    if(pathname!=='/workbench/app'&&!pathname.startsWith('/workbench/app/'))return false;
    if(!enabled)failP2016('DISABLED',503);
    let file: string,type: string;
    if((notificationExceptionsEnabled&&/^\/workbench\/app\/notification-exceptions\/?$/u.test(pathname))||UI.test(pathname)||(conversationsEnabled&&/^\/workbench\/app\/conversations(?:\/[0-9a-f-]{36})?\/?$/iu.test(pathname))){file='index.html';type='text/html';}
    else if(/^\/workbench\/app\/assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2)$/u.test(pathname)||/^\/workbench\/app\/assets\/yixiaoxiu-(?:logo|favicon)-[A-Za-z0-9_-]+\.svg$/u.test(pathname)){
      file=pathname.slice('/workbench/app/'.length);type=file.endsWith('.woff2')?'font/woff2':file.endsWith('.svg')?'image/svg+xml':file.endsWith('.css')?'text/css':'text/javascript';
    }else failP2016('NOT_FOUND',404);
    const root=new URL('../../../web/admin-workbench/',import.meta.url);
    // Asset membership is pinned by the build's inventory, never an arbitrary file path.
    const inventory: unknown=JSON.parse(await readFile(new URL('asset-inventory.json',root),'utf8'));
    if(!Array.isArray(inventory)||!inventory.every(v=>typeof v==='string')||!inventory.includes(file))failP2016('NOT_FOUND',404);
    // The HTTP layer has authenticated the original URL. Sidecars are never routable.
    if(type==='text/javascript'||type==='text/css'){
      const available=new Map<StaticEncoding,string>([['identity',file]]);
      if(inventory.includes(file+'.br'))available.set('br',file+'.br');
      if(inventory.includes(file+'.gz'))available.set('gzip',file+'.gz');
      const accept=response.req.headers['accept-encoding'];
      const selected=negotiateStaticEncoding(Array.isArray(accept)?accept.join(','):accept,available);
      const headers={'cache-control':'no-store','vary':'Accept-Encoding'};
      if(!selected){response.writeHead(406,headers);response.end();return true;}
      const bytes=await readFile(new URL(selected,root));
      response.writeHead(200,{...headers,'content-type':type+'; charset=utf-8','content-length':bytes.length,
        ...(selected===file?{}:{'content-encoding':selected.endsWith('.br')?'br':'gzip'})});
      response.end(bytes);return true;
    }
    const asset=await readFile(new URL(file,root));
    // Only font bytes can be reused. The HTTP layer has already authenticated
    // this request, and no-cache requires the same check on every subsequent use.
    if(type==='font/woff2'){
      const etag='"'+createHash('sha256').update(asset).digest('hex')+'"';
      const headers={'cache-control':'private, no-cache',etag};
      if(response.req.method==='GET'&&response.req.headers['if-none-match']===etag){
        response.writeHead(304,headers);response.end();return true;
      }
      response.writeHead(200,{...headers,'content-type':type});response.end(asset);return true;
    }
    // Available even if the very first bootstrap fails. Other auth ports have no QR route.
    const body=embeddedLogin&&file==='index.html'
      ?asset.toString('utf8').replace('</head>','<meta name="workbench-login" content="embedded"></head>'):asset;
    response.writeHead(200,{'content-type':type+(type==='image/svg+xml'?'':'; charset=utf-8'),'cache-control':'no-store',...((webReportsEnabled||attachmentsEnabled||actorAvatarsEnabled)&&type==='text/html'?{'content-security-policy':"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; "+(webReportsEnabled?(employeeMediaEnabled?"media-src 'self' blob:; ":"media-src blob:; "):"media-src 'none'; ")+"font-src 'self'"}:{})});response.end(body);return true;
  };
}
