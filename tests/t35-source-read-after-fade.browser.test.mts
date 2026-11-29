import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {closeBrowserTestResources,launchSystemBrowser} from './helpers/p2-006-browser-harness.mjs';
import {withT22Fixture} from './helpers/wbint-t22-fixture.mjs';

const recordSelector='.activity-list .record-text[data-personal-read-ref]';

async function checkSourceRecovery(blocker:'fade'|'transport',loseFirstTwoGets=false){
  await withT22Fixture(async f=>{
    const ticket=f.tickets[1];assert.ok(ticket);
    const path='/api/workbench/items/ticket/'+ticket.ticket.id+'/read-position';
    const checkPosition=async(cookie:string,expected:string)=>{
      const response=await fetch(f.origin+path,{headers:{cookie}});
      assert.equal(response.status,200);
      const page:unknown=await response.json();
      assert.ok(page&&typeof page==='object'&&'sources' in page&&Array.isArray(page.sources));
      assert.equal(page.sources.length,1);
      assert.partialDeepStrictEqual(page.sources[0],{last_read_position:expected});
    };
    await checkPosition(f.cookie,'0');
    await checkPosition(f.handlerCookie,'0');
    const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:1000,cookies:[{...f.browserCookie,url:f.origin+'/'}]});
    assert.ok(browser);
    let failure:unknown;
    try{
      await browser.command('Emulation.setFocusEmulationEnabled',{enabled:true});
      if(blocker==='fade'){
        await browser.command('Animation.enable');
        await browser.command('Animation.setPlaybackRate',{playbackRate:0});
      }
      await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
        Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false});
        window.__reads=[];
        const original=window.fetch;
        window.fetch=async(input,options)=>{
          if(String(input)!==${JSON.stringify(path)})return original(input,options);
          const read={method:options?.method??'GET',status:null};
          if(window.__fade&&read.method==='GET')window.__fadeStateAtGet=window.__fade.playState;
          const attempt=window.__reads.push(read);
          const response=await original(input,options);
          read.status=response.status;
          if(${loseFirstTwoGets}&&read.method==='GET'&&attempt<=2){
            if(attempt===1)await new Promise(resolve=>{window.__releaseFirstGet=resolve;});
            read.delivery='lost';
            throw new TypeError('T35 read-position GET response lost');
          }
          return response;
        };
      })()`});
      await browser.command('Page.navigate',{url:f.origin+'/workbench/app/items/ticket/'+ticket.ticket.id+'?detail=page'});
      await browser.waitFor(`Boolean(document.querySelector(${JSON.stringify(recordSelector)}))`);
      await browser.evaluate(`window.__record=document.querySelector(${JSON.stringify(recordSelector)});window.__view=window.__record.closest('.ds-detail-view');document.fonts.ready.then(()=>true)`);
      if(blocker==='fade'){
        // Sample the real GET at settlement, before any subsequent layout observation.
        await browser.evaluate(`(()=>{
          const fade=window.__view.getAnimations().find(animation=>animation.effect.getKeyframes().some(frame=>Number(frame.opacity)===0));
          if(!fade||getComputedStyle(window.__view).opacity!=='0')throw Error('T35_FRAME_ZERO_REQUIRED');
          window.__fade=fade;
          fade.finished.then(()=>{window.__readsAtRecovery=window.__reads.map(read=>read.method);});
        })()`);
      }else{
        await browser.waitFor("getComputedStyle(window.__view).opacity==='1'&&window.__view.getAnimations().length===0");
        await browser.evaluate("Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.dispatchEvent(new Event('offline'))");
        await browser.waitFor("Boolean(document.querySelector('.app[data-realtime-status=offline] [data-connection=offline]'))");
      }
      // Drain the setup scroll and verify the actual record fits through its clipping ancestors.
      await browser.evaluate(`(()=>{
        window.__record.scrollIntoView({block:'center'});
        const coverage=new IntersectionObserver(([entry])=>{
          if(entry.intersectionRatio===1){window.__covered=true;coverage.disconnect();}
        },{threshold:1});
        coverage.observe(window.__record);
      })()`);
      await browser.waitFor('window.__covered===true');
      assert.equal(await browser.evaluate(`(()=>{
        delete document.hasFocus;
        if(!document.hasFocus()||document.visibilityState!=='visible')throw Error('T35_FOREGROUND_REQUIRED');
        window.dispatchEvent(new Event('focus'));
        return getComputedStyle(window.__view).opacity;
      })()`),blocker==='fade'?'0':'1');
      await delay(300);
      assert.deepEqual(await browser.evaluate('window.__reads'),[],'focus while blocked must issue neither GET nor POST');

      if(blocker==='fade'){
        assert.equal(await browser.evaluate('getComputedStyle(window.__view).opacity'),'0');
        if(loseFirstTwoGets){
          // Start a real GET on a readable frame, then keep it outstanding across focus and fade settlement.
          await browser.evaluate(`(()=>{
            window.__fade.currentTime=window.__fade.effect.getTiming().duration/2;
            const opacity=Number(getComputedStyle(window.__view).opacity);
            if(!(opacity>0&&opacity<1))throw Error('T35_PARTIAL_FADE_REQUIRED');
            window.dispatchEvent(new Event('focus'));
          })()`);
          await browser.waitFor("typeof window.__releaseFirstGet==='function'");
          await browser.evaluate("window.dispatchEvent(new Event('focus'))");
        }
        await browser.command('Animation.setPlaybackRate',{playbackRate:1});
      }else{
        // The banner stays offline or stale through retries until a successful refresh clears disconnectedAt.
        // Capture its first exit from that state before layout, then confirm the recovered banner.
        await browser.evaluate(`(()=>{
          const app=document.querySelector('.app');
          if(app.dataset.realtimeStatus!=='offline')throw Error('T35_OFFLINE_REQUIRED');
          const banner=app.querySelector('[data-connection]');
          let readsAfterRefresh;
          const recovery=new MutationObserver(()=>{
            const state=banner.dataset.connection;
            if(state==='offline'||state==='stale')return;
            readsAfterRefresh??=window.__reads.map(read=>read.method);
            if(state!=='recovered')return;
            recovery.disconnect();
            window.__readsAtRecovery=readsAfterRefresh;
          });
          recovery.observe(banner,{attributes:true,attributeFilter:['data-connection']});
          delete navigator.onLine;
          if(!navigator.onLine)throw Error('T35_ONLINE_REQUIRED');
          window.dispatchEvent(new Event('online'));
        })()`);
      }
      await browser.waitFor('Array.isArray(window.__readsAtRecovery)');
      assert.equal(await browser.evaluate("window.__readsAtRecovery.filter(method=>method==='GET').length"),1,'recovery must start the authorized read without another focus or geometry change');
      const lostGet={method:'GET',status:200,delivery:'lost'};
      if(loseFirstTwoGets){
        await browser.evaluate('window.__releaseFirstGet()');
        await browser.waitFor("window.__reads[1]?.delivery==='lost'");
        await delay(300);
        assert.deepEqual(await browser.evaluate('window.__reads'),[lostGet,lostGet],'queued notifications get one recheck, even when that recheck fails');
        await browser.evaluate("window.dispatchEvent(new Event('focus'))");
      }
      if(blocker==='fade')assert.equal(await browser.evaluate('window.__fadeStateAtGet'),'finished');
      await browser.waitFor("window.__reads.some(read=>read.method==='POST'&&read.status===200)");
      await checkPosition(f.cookie,'1');
      await checkPosition(f.handlerCookie,'0');
      await delay(300);
      assert.equal(await browser.evaluate(`window.__record===document.querySelector(${JSON.stringify(recordSelector)})`),true,'the same reader stayed mounted');
      if(loseFirstTwoGets)assert.deepEqual(await browser.evaluate('window.__reads'),[lostGet,lostGet,{method:'GET',status:200},{method:'POST',status:200}]);
      else assert.deepEqual(await browser.evaluate('window.__reads'),[{method:'GET',status:200},{method:'POST',status:200}]);
    }catch(error){failure=error;}
    await closeBrowserTestResources([async()=>{
      await browser.close();
      assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});
    }],failure);
  },{personalRead:true,realtime:blocker==='transport'});
}

test('T35 SOURCE at opacity zero reads once when the full-page entrance finishes',{timeout:120_000},()=>checkSourceRecovery('fade'));
test('T35 foreground SOURCE reads once when realtime restores writes',{timeout:120_000},()=>checkSourceRecovery('transport'));
test('T35 SOURCE coalesces notifications during a failed GET and waits for new input after one failed recheck',{timeout:120_000},()=>checkSourceRecovery('fade',true));
