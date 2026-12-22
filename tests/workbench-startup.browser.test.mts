import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {readFile,mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import type {T11Fixture} from './helpers/t11-completion-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';

function gate(){let release=()=>{};const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};}
async function observed(check:()=>boolean){const until=Date.now()+8000;while(!check()&&Date.now()<until)await delay(20);assert.ok(check(),'expected startup request did not arrive');}

test('cold startup delays its spinner and overlaps session validation with workbench loading',{timeout:90_000},async()=>{
  const manifest:unknown=JSON.parse(await readFile(new URL('../web/admin-workbench/.vite/manifest.json',import.meta.url),'utf8'));
  assert.ok(manifest&&typeof manifest==='object');
  const assets=Object.entries(manifest).filter((entry):entry is [string,{file:string}]=>Boolean(entry[1]&&typeof entry[1]==='object'&&typeof entry[1].file==='string'));
  const entry=assets.find(([key])=>key==='index.html')?.[1].file;
  const workbench=assets.find(([key])=>key.endsWith('/Workbench.tsx'))?.[1].file;
  assert.ok(entry&&workbench,'the session entry must be independent of the heavier workbench module');
  await withWeb01Fixture(async(f:T11Fixture)=>{
    const cookie=f.browserCookies[0];assert.ok(cookie?.url);
    const entryGate=gate(),uiGate=gate(),sessionGate=gate(),boardGate=gate();
    const original=f.runtime.server.listeners('request');let sessionRequests=0,uiRequests=0,posts=0,rejectUi=false;
    const boardColumns=new Set<string>();
    let authorized=false,earlyBoardReads=0;
    f.runtime.server.removeAllListeners('request');
    f.runtime.server.on('request',(request:IncomingMessage,response:ServerResponse)=>{
      const url=new URL(request.url??'/',f.origin);
      if(rejectUi&&url.pathname==='/workbench/app/'+workbench){response.writeHead(503);response.end();return;}
      if(request.method==='POST')posts++;
      let hold:Promise<void>|undefined;
      if(url.pathname==='/workbench/app/'+entry)hold=entryGate.promise;
      if(url.pathname==='/workbench/app/'+workbench){uiRequests++;hold=uiGate.promise;}
      if(url.pathname==='/api/lifecycle/bootstrap'){
        sessionRequests++;hold=sessionGate.promise;
        response.once('finish',()=>{authorized=response.statusCode===200;});
      }
      if(url.pathname==='/api/workbench/board'){
        if(!authorized)earlyBoardReads++;
        boardColumns.add(url.searchParams.get('column')??'');hold=boardGate.promise;
      }
      const dispatch=()=>{for(const listener of original)Reflect.apply(listener,f.runtime.server,[request,response]);};
      if(hold)void hold.then(dispatch);else dispatch();
    });
    let browser:NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>|undefined,failure:unknown;
    const directory=await mkdtemp(join(tmpdir(),'workbench-startup-'));
    try{
      browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1440,height:960,cookies:[{...cookie,url:cookie.url}]});assert.ok(browser);
      await browser.waitFor('Boolean(document.querySelector("#root"))');
      assert.equal(await browser.evaluate('Boolean(document.querySelector("[data-startup],.ds-ticket-skeleton,[aria-busy=true]"))'),false);
      assert.equal(sessionRequests,0);assert.equal(boardColumns.size,0);
      await browser.evaluate(`(()=>{
        const original=window.fetch;
        window.fetch=(url,options)=>{
          if(new URL(url,location.href).pathname==='/api/lifecycle/bootstrap'){
            window.__startupInitiallyClear=!document.querySelector('[data-startup],[aria-busy=true]');
            const start=performance.now();
            const observer=new MutationObserver(()=>{
              if(document.querySelector('[data-startup]')){
                window.__startupDelay=performance.now()-start;observer.disconnect();
              }
            });
            observer.observe(document.querySelector('#root'),{childList:true,subtree:true});
          }
          return original(url,options);
        };
      })()`);
      entryGate.release();
      await observed(()=>sessionRequests===1&&uiRequests===1);
      const threeCardsPerColumn=(container:string)=>`(()=>{
        const columns=[...document.querySelectorAll('${container} .board-column')];
        return columns.length===3&&columns.every(column=>{
          const cards=[...column.querySelectorAll('[aria-busy=true] .ds-ticket-skeleton')];
          return column.checkVisibility()&&cards.length===3&&cards.every(card=>card.checkVisibility({visibilityProperty:true,opacityProperty:true}));
        });
      })()`;
      const startupSpinner=`(()=>{
        const loader=document.querySelector('[data-startup] [role=status][aria-busy=true][aria-label="正在进入工作台"] .loader[aria-hidden=true]');
        if(!loader?.checkVisibility()||document.querySelector('[data-skeleton],.board-column'))return false;
        const rect=loader.getBoundingClientRect(),style=getComputedStyle(loader);
        return loader.offsetWidth===50&&loader.offsetHeight===50&&style.borderTopColor==='rgb(81, 75, 130)'&&style.borderTopWidth==='8px'
          &&Math.abs(rect.x+rect.width/2-innerWidth/2)<1&&Math.abs(rect.y+rect.height/2-innerHeight/2)<1;
      })()`;
      await browser.waitFor(startupSpinner);
      assert.deepEqual(await browser.evaluate(`[...document.querySelector('[data-startup] .loader').getAnimations()].map(a=>[a.animationName,a.effect.getTiming().duration,a.playState])`),[['l20-1',800,'running'],['l20-2',1600,'running']]);
      assert.equal(await browser.evaluate('window.__startupInitiallyClear'),true);
      assert.ok(Math.ceil(await browser.evaluate('window.__startupDelay'))>=150,'startup waits for the loading delay');
      const snapshot=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,'startup-delayed-spinner.png');await writeFile(file,snapshot);
      assert.equal(boardColumns.size,0,'no business read starts before the session is authorized');
      uiGate.release();
      await browser.evaluate(`import(${JSON.stringify('/workbench/app/'+workbench)}).then(()=>true)`);
      assert.equal(await browser.evaluate(startupSpinner),true);
      await browser.command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      await browser.waitFor("document.querySelector('[data-startup] .loader')?.getAnimations().length===0");
      assert.equal(await browser.evaluate(startupSpinner),true);
      assert.equal(boardColumns.size,0,'loading the workbench module alone cannot authorize a board read');
      assert.equal(sessionRequests,1,'session loading stays deduplicated across the UI boundary');
      sessionGate.release();
      await observed(()=>boardColumns.size===3);
      assert.deepEqual([...boardColumns].sort(),['active','handled','pending'],'all three independent reads start without waiting for another column');
      assert.equal(earlyBoardReads,0,'board reads follow the successful bootstrap response');
      await browser.waitFor(threeCardsPerColumn('.board'));
      assert.equal(await browser.evaluate(`(()=>{
        const blocks=[...document.querySelectorAll('.board .ds-ticket-skeleton .ds-skeleton')];
        return blocks.length>0&&blocks.every(block=>getComputedStyle(block).animationName==='none');
      })()`),true);
      boardGate.release();
      await browser.waitFor('Boolean(document.querySelector(".board .ticket-card[data-item-id] .card-open"))&&!document.querySelector("[data-startup],.board .ds-ticket-skeleton")');
      assert.equal(sessionRequests,1);
      assert.equal(posts,0,'startup performs no business mutations');
      console.log('WORKBENCH_STARTUP '+JSON.stringify({html_before_script:true,session_during_ui_download:true,session_requests:sessionRequests,parallel_columns:boardColumns.size,posts,screenshot:{file,sha256:createHash('sha256').update(snapshot).digest('hex')}}));
      rejectUi=true;
      await browser.command('Network.setCacheDisabled',{cacheDisabled:true});
      await browser.command('Page.navigate',{url:f.origin+'/workbench/app/?load-failure=1'});
      await browser.waitFor('document.querySelector("[role=alert] h1")?.innerText==="工作台没有打开"&&!document.querySelector("[data-startup]")');
      assert.equal(posts,0,'a failed UI download does not retry business commands');
    }catch(error){failure=error;}
    finally{entryGate.release();uiGate.release();sessionGate.release();boardGate.release();}
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
  });
});
