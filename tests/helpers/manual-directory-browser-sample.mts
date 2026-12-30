import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {launchSystemBrowser,closeBrowserTestResources} from './p2-006-browser-harness.mjs';
import {clickWorkbenchControl} from './heroui-workbench-controls.mjs';
import type {T43Fixture} from './t43-full-service-fixture.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
export type Outcome='visible'|'refused'|'cancelled'|'timeout'|'incorrect'|'failure';
export interface Measurement {
  scenario:string;delay:number;round:number;ms:number;outcome:Outcome;
  requests:number;http?:number;wait?:number;render?:number;kb?:number;rows?:number;
  prepare?:number;query?:number;recheck?:number;
  cancellations?:number;rejections?:number;responses?:number[];
}
export type RecordMeasurement=(row:Measurement)=>void;

const input='[data-manual-reporter-name][role=combobox]';
// The 250 ms reference changes one query timer in this test page only. Verify
// the timer by its callback and count every substitution. On the 80 ms pass
// the real delay is used, including when composition events are received.
const observe=`(()=>{
 const field=()=>document.querySelector('[data-manual-reporter-name][role=combobox]');
 const previous=window.fetch;
 const timer=window.setTimeout.bind(window);
 const measure=()=>performance.now();
 let run=null;
 const counters={empty:0,select:0,writes:0};
 window.setTimeout=(fn,ms,...args)=>{
   if(run&&run.kind==='search'&&ms>=0&&ms<=80&&typeof fn==='function'&&Function.prototype.toString.call(fn).includes('CURSOR_INVALID')){
     run.timers++;
     return timer(fn,ms+(run.delay-80),...args);
   }
   return timer(fn,ms,...args);
 };
 for(const event of ['input','compositionupdate','keydown','pointerdown','click']){
   document.addEventListener(event,e=>{
     if(!run)return;
     if(run.kind==='search'&&(event==='input'||event==='compositionupdate')&&e.target===field())run.start=measure();
     if(run.kind==='page'&&event==='keydown'&&e.key==='PageDown')run.start=measure();
     if(run.kind==='select'&&event==='pointerdown'&&e.target.closest('[role=option]'))run.start=measure();
     if(run.kind==='open'&&event==='click'&&e.target.closest('[data-action=new-report]'))run.start=measure();
   },true);
 }
 window.fetch=async function(resource,init){
   const path=new URL(resource instanceof Request?resource.url:String(resource),location.href).pathname;
   const kind=path.endsWith('/reporter-directory/suggestions')?'search':path.endsWith('/reporter-directory/selection')?'select':null;
   const active=run;
   if(!kind){
     if((path.endsWith('/reports')||path.endsWith('/take-and-start'))&&init?.method==='POST')counters.writes++;
     return previous.call(window,resource,init);
   }
   if(kind==='select')counters.select++;
   if(!active){counters.empty++;return previous.call(window,resource,init);}
   const r={begin:measure(),kind,status:0,valid:false,
     term:kind==='search'?JSON.parse(init.body).q:null};
   active.calls.push(r);
   try{
     const response=await previous.call(window,resource,init);
     r.status=response.status;
     r.end=measure();
     // A successful selection aborts its controller as soon as the app has
     // consumed the response. Do not retain or race a second copy of its PII.
     if(kind==='select'){
       r.valid=response.ok&&active.kind==='select';r.ready=true;
     }else if(response.ok)response.clone().json().then(body=>{
         r.ids=body.groups.flatMap(g=>g.people.map(p=>p.relationship_ref));
         r.next=!!body.next_cursor;
         r.labels=body.groups.flatMap(g=>g.people.map(p=>p.display_name));
         r.valid=body.groups.every(g=>/^合成科室[0-9]+$/.test(g.department_name)&&g.people.every(p=>
           !('phone' in p)&&!('contact' in p)&&!('employee' in p)&&!('member_id' in p)))&&
           new Set(body.groups.flatMap(g=>g.people.map(p=>p.person_ref))).size<=10;
       r.ready=true;
     }).catch(()=>{r.ready=true;});
     return response;
   }catch(e){r.status=e.name==='AbortError'?-1:-2;throw e;}
 };
 function painted(node){
   if(!node||!node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
   const r=node.getBoundingClientRect();
   return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.left<innerWidth;
 }
 function inspect(x){
   if(x.kind==='open'){
     const f=field();return !!(f&&painted(f)&&!f.disabled);
   }
   const r=x.calls.at(-1);
   if(!r?.ready||!r.valid||x.term&&x.term!==r.term)return false;
   if(x.kind==='select'){
     const v=document.querySelector('[data-reporter-state=verified]');
     return painted(v)&&v.innerText.includes(x.expect)&&field()?.value===x.expect;
   }
   const pop=document.querySelector('.reporter-suggestions:not([data-exiting])');
   if(!pop)return false;
   if(!r.ids.length)return !x.expect&&painted(pop)&&pop.innerText.includes('没找到');
   const items=Array.from(pop.querySelectorAll('[role=option][data-relationship]'));
   if(!painted(items[0])||items.length!==r.ids.length||!items.every((el,i)=>el.dataset.relationship===r.ids[i]&&el.textContent.includes(r.labels[i])))return false;
   if(r.labels[0]!==x.expect)return false;
   if(x.expect==='张同名'&&!r.labels.every(name=>name==='张同名'))return false;
   return true;
 }
 window.mrdMeasure={
   counters,
   arm(kind,expect,delay,term){
     if(run)throw Error('overlapping input');
     if(kind==='search'){const node=field();node.focus();node.select();}
     run={kind,expect,delay,term,start:0,timers:0,calls:[],deadline:measure()+8000};
   },
   async finish(){
     const x=run;
     let outcome='timeout',frames=0;
     while(measure()<x.deadline){
       await new Promise(requestAnimationFrame);
       const last=x.calls.at(-1);
       if(last?.status>=400){outcome='refused';break;}
       if(last?.status<0){outcome=last.status===-1?'cancelled':'failure';break;}
       if(last?.ready&&!last.valid){outcome='incorrect';break;}
       if(!x.start||!inspect(x)){frames=0;continue;}
       // The first frame with geometry can precede paint. Require the same
       // correct, visible option in the following animation frame too.
       if(++frames===2){outcome='visible';break;}
     }
     const end=measure(),r=x.calls.at(-1),responses=x.calls.map(c=>c.status);
     run=null;
     if(x.kind==='search'&&!x.timers)throw Error('unexpected production debounce');
     if(x.term&&x.calls.filter(c=>c.term===x.term).length!==1)outcome='incorrect';
     return {outcome,ms:x.start?end-x.start:null,requests:x.calls.length,
       wait:r?.begin-x.start,http:r?.end-r?.begin,render:end-r?.end,
       rows:r?.ids?.length,next:!!r?.next,responses,
       rejections:responses.filter(s=>s>=400).length,cancellations:responses.filter(s=>s===-1).length,
       ids:r?.ids};
   },
 };
})()`;

interface Visible extends Measurement {next:boolean;ids?:string[]}
async function arm(b:Browser,kind:string,expected:string,delay:number,term?:string){
  await b.evaluate('window.mrdMeasure.arm(...'+JSON.stringify([kind,expected,delay,term])+')');
}
async function finish(b:Browser,record:RecordMeasurement,scenario:string,round:number,delay:number){
  const result:Visible=await b.evaluate('window.mrdMeasure.finish()');
  const {next,ids,...metrics}=result;
  record({...metrics,scenario,round,delay});
  assert.equal(result.outcome,'visible',scenario+' did not paint correct results');
  assert.ok(Number.isFinite(result.ms)&&result.ms>0);
  if(scenario==='rapid')assert.ok(result.requests===1||result.requests===2);
  else assert.equal(result.requests,scenario==='open'?0:1,scenario+' request count');
  return {next,ids};
}
async function key(b:Browser,key:string,windowsVirtualKeyCode:number){
  for(const type of ['rawKeyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode});
}
async function enter(b:Browser,word:string){
  await b.command('Input.insertText',{text:word});
}
async function search(b:Browser,record:RecordMeasurement,scenario:string,word:string,expect:string,round:number,delay:number){
  await arm(b,'search',expect,delay,word);
  if(scenario==='preedit'){
    await b.command('Input.imeSetComposition',{text:'zt',selectionStart:2,selectionEnd:2});
  }else if(scenario==='rapid'){
    await enter(b,'z');await enter(b,'t');await enter(b,'m');
  }else await enter(b,word);
  const result=await finish(b,record,scenario,round,delay);
  if(scenario==='preedit'){
    await b.command('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
    await key(b,'Escape',27);
  }
  return result;
}

async function launch(f:T43Fixture,index:number){
  const staff=f.staff[index];assert.ok(staff);
  const cookies=Array.from(staff.cookies,([name,value])=>({name,value,url:f.origin+'/'})).filter(c=>c.value);
  const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:900,height:650,cookies,certificateSpki:f.certificateSpki});
  assert.ok(browser);
  try{
    await browser.waitFor("document.querySelector('[data-action=new-report]')?.disabled===false");
    await browser.evaluate(observe);
    await browser.command('Performance.enable');
    return browser;
  }catch(error){await browser.close();throw error;}
}

export async function measureInputs(f:T43Fixture,count:number,folder:string,record:RecordMeasurement){
  assert.ok(f.directory);const directory=f.directory;
  const owned:Browser[]=[];
  let failure:unknown;
  const image=async(b:Browser,file:string)=>writeFile(join(folder,file+'.png'),Buffer.from(await b.screenshot(),'base64'));
  const open=async(b:Browser,n:number)=>{
    await arm(b,'open','',0);
    await clickWorkbenchControl(b,'[data-action=new-report]');
    await finish(b,record,'open',n,0);
  };
  const actors=async(index:number)=>{
    const b=await launch(f,index);owned.push(b);await open(b,-1);return b;
  };
  try{
    const primary=await actors(0);
    // An empty page and a single Latin letter cause no provider or search call.
    const field='document.querySelector('+JSON.stringify(input)+')';
    await primary.evaluate(field+'.focus()');await enter(primary,'z');await sleep(310);
    assert.equal(await primary.evaluate('window.mrdMeasure.counters.empty'),0);
    assert.equal(directory.state.detailCalls,0);
    await primary.evaluate(field+'.select()');await key(primary,'Backspace',8);
    await image(primary,'first-open');
    const pages=await actors(1),selection=await actors(2);
    let next=false,depth=0,walks=0,starts=0,switched=0,lastSwitch=0,lastPage=0;
    const seen=new Set<string>();
    const scenario=[
      ['initials','ztm','张同名'],['mixed','张tm','张同名'],['empty','liux',''],
      ['pinyin','zhangtongming','张同名'],['rapid','ztm','张同名'],['preedit','zt','张同名'],
    ] as const;
    let lastHan=0;
    for(let n=0;n<count*2;n++){
      const delay=[80,250,250,80][n%4]??80;
      if(n>0){
        await primary.evaluate(field+'.focus();'+field+'.select()');await key(primary,'Backspace',8);
        await clickWorkbenchControl(primary,'[data-action=return-workbench]');
        await primary.waitFor("document.querySelector('[data-action=new-report]')?.disabled===false");
        await open(primary,n);
      }
      await sleep(Math.max(0,lastHan+3030-performance.now()));lastHan=performance.now();
      await search(primary,record,'han','张','张同名',n,delay);
      for(let k=0;k<scenario.length;k++){
        const query=scenario[(k+n)%scenario.length];assert.ok(query);
        await search(primary,record,query[0],query[1],query[2],n,delay);
        if(!n&&query[0]==='mixed')await image(primary,'grouped');
      }
      if(walks<3){
        if(count>=10)await sleep(Math.max(0,lastPage+3030-performance.now()));
        // Identical input on the final page is still the same query. End
        // it explicitly, then begin a new traversal at the first page.
        // Short probes also exercise a restart, without claiming a full walk.
        if(!next||count===2&&n===2){
          if(starts){
            await pages.evaluate(field+'.focus();'+field+'.select()');
            await key(pages,'Backspace',8);
            await pages.waitFor(field+'.value===""&&!document.querySelector(".reporter-suggestions [role=option]")');
            assert.equal(await pages.evaluate('window.mrdMeasure.counters.empty'),0);
          }
          starts++;
          next=(await search(pages,record,'page-start','ztm','张同名',n,80)).next;
          assert.ok(next);depth=1;seen.clear();
          const first=await pages.evaluate("Array.from(document.querySelectorAll('.reporter-suggestions [data-relationship]'),e=>e.dataset.relationship)");
          for(const ref of first)seen.add(ref);
        }
        await arm(pages,'page','张同名',0);await key(pages,'PageDown',34);
        const page=await finish(pages,record,'continuation',++depth,0);
        lastPage=performance.now();next=page.next;
        for(const id of page.ids??[]){assert.ok(!seen.has(id),'a page repeated a membership');seen.add(id);}
        if(depth===24&&walks===0)await image(pages,'deep-page');
        if(!next){assert.equal(seen.size,467);walks++;}
      }
      if(n%2===0){
        if(count>=10)await sleep(Math.max(0,lastSwitch+6100-performance.now()));
        const person=directory.people[switched%2];assert.ok(person);
        await search(selection,record,'replace-name',person.name,person.name,switched,80);
        await arm(selection,'select',person.name,0);
        await clickWorkbenchControl(selection,'.reporter-suggestions [role=option]');
        await finish(selection,record,'selection',switched,0);
        assert.equal(await selection.evaluate("document.querySelector('[aria-label=联系方式]').value"),person.phone);
        assert.equal(await selection.evaluate("document.querySelector('[aria-label=报修人科室]').value"),'合成科室'+(80+switched%2));
        if(switched===1)await image(selection,'reselected');
        lastSwitch=performance.now();switched++;
      }
      assert.equal(directory.state.treeCalls,1);assert.equal(directory.state.detailCalls,switched);
      if(n%10===0)console.log('MRD_INPUT_PROGRESS',n,walks,switched);
    }
    assert.equal(starts,count>=100?3:2);
    if(count>=100){assert.equal(walks,3);assert.equal(switched,count);}
    const browsers=[];
    for(const b of owned){
      const counters=await b.evaluate('window.mrdMeasure.counters');
      assert.equal(counters.writes,0);assert.equal(counters.empty,0);
      const metrics=await b.command('Performance.getMetrics');
      const metricsList:{name:string;value:number}[]=metrics.metrics;
      const {product}=await b.command('Browser.getVersion');
      browsers.push({product,counters,metrics:metricsList.filter(r=>['JSHeapUsedSize','Nodes','LayoutCount','TaskDuration'].includes(r.name))});
    }
    return {walks,starts,switched,browsers};
  }catch(error){
    failure=error;
    for(const [i,b] of owned.entries())await image(b,'failed-'+i).catch(()=>{});
    throw error;
  }finally{
    await closeBrowserTestResources(owned.map(b=>async()=>{await b.close();assert.deepEqual(b.ownedResourceState(),{processes:0,profiles:0,sockets:0,commandTimers:0});}),failure);
  }
}

export async function checkStalePage(f:T43Fixture,folder:string,stamp:string,recover:()=>Promise<void>){
  const browser=await launch(f,0);
  let failure:unknown;
  try{
    await clickWorkbenchControl(browser,'[data-action=new-report]');
    await browser.waitFor("document.querySelector('[data-manual-reporter-name]')?.getAttribute('role')==='combobox'");
    const field='document.querySelector('+JSON.stringify(input)+')';
    await clickWorkbenchControl(browser,input);
    await browser.waitFor('document.activeElement==='+field);
    await enter(browser,'ztm');
    const pop="document.querySelector('.reporter-suggestions:not([data-exiting])')";
    await browser.waitFor(pop+"?.querySelector('small')?.innerText.includes("+JSON.stringify(stamp)+")");
    assert.equal(await browser.evaluate(pop+".innerText.includes('更新科室1')"),true);
    await writeFile(join(folder,'stale.png'),Buffer.from(await browser.screenshot(),'base64'));
    await recover();
    await browser.evaluate(field+'.select()');await enter(browser,'张tm');
    await browser.waitFor(pop+"?.innerText.includes('合成科室1')");
    assert.equal(await browser.evaluate("!!"+pop+".querySelector('small')"),false);
    assert.equal(await browser.evaluate('window.mrdMeasure.counters.empty'),2);
    await writeFile(join(folder,'recovered.png'),Buffer.from(await browser.screenshot(),'base64'));
  }catch(error){
    failure=error;
    await browser.screenshot().then(data=>writeFile(join(folder,'failed-stale.png'),Buffer.from(data,'base64'))).catch(()=>{});
  }
  await closeBrowserTestResources([()=>browser.close()],failure);
}
