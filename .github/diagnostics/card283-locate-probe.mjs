import {registerHooks} from 'node:module';

const sample = `(() => {
  const own = globalThis.__t40Locate;
  if (!own) return null;
  return {sequence:own.sequence, itemReads:own.itemReads, failures:own.transportFailures,
    posts:own.posts, reminderReads:own.reminderReads, locate:new URL(location.href).searchParams.get('locate'),
    manual:!!own.failureBeforeRetry};
})()`;
registerHooks({load(url, context, nextLoad) {
  const loaded = nextLoad(url, context);
  if (!url.endsWith('/tests/wbint-t40-reminder-locate.browser.test.mjs')) return loaded;
  let source = String(loaded.source);
  const change = (before, after) => {
    if (!source.includes(before)) throw new Error('T40 observation anchor missing: '+before);
    source=source.replace(before, after);
  };
  change('  let fail=', `  const own=globalThis.__t40Locate;own.sequence=[];
  const mark=(kind,extra)=>{if(own.sequence.length<95)own.sequence.push([Math.round(performance.now()),kind,extra]);};
  let previous='',openRefresh;
  const untilFailure=new Promise(resolve=>{openRefresh=resolve;});
  let initialSession=true;
  new MutationObserver(()=>{
    const section=document.querySelector('[aria-label="已定位事项"]');
    const button=section?.querySelector('.state-message button');
    const bits=[!!section,!!button,button?.disabled??false,section?.innerText.includes('本次定位未完成，原定位目标已保留。')??false,!!section?.querySelector('[data-reminder-located="true"]'),document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus??''].join(',');
    if(bits!==previous){previous=bits;mark('dom',bits);}
    if(button&&!button.disabled)openRefresh();
  }).observe(document,{childList:true,subtree:true,attributes:true,characterData:true});
  let fail=`);
  change("if(url.origin===location.origin&&url.pathname.startsWith('/api/')", `const category=url.pathname==='/api/lifecycle/bootstrap'?'bootstrap':url.pathname.startsWith('/api/workbench/items/ticket/')?'item':url.pathname==='/api/workbench/reminders'?'reminders':url.pathname.includes('/board')?'board':null;
    if(category)mark('start',category);
    if(url.origin===location.origin&&url.pathname.startsWith('/api/')`);
  change("fail=false;globalThis.__t40Locate.transportFailures++;", "mark('reject','item');fail=false;globalThis.__t40Locate.transportFailures++;");
  const order=process.env.T40_DIAG_ORDER==='after-failure';
  change('const response=await original(input,options);', "const response=await original(input,options);if(category)mark('return',category+' '+response.status);"+(order?"if(category==='bootstrap'&&new URL(location.href).searchParams.get('locate')==='1'){if(initialSession){initialSession=false;}else{mark('hold','bootstrap');await untilFailure;mark('release','bootstrap');}}":""));
  change("await browser.command('Page.reload');","await browser.command('Page.reload');"+(process.env.T40_DIAG_LATE_OBSERVER==='1'?"await new Promise(resolve=>setTimeout(resolve,1200));":""));
  const report = name => 'console.log('+JSON.stringify(name)+',JSON.stringify(await browser.evaluate('+JSON.stringify(sample)+')));';
  change('await fixture.revokeTargetRead();',report('T40_LOCATE_BEFORE_REVOKE')+'await fixture.revokeTargetRead();');
  change("await snapshot('failure');",report('T40_LOCATE_AT_FAILURE')+"await snapshot('failure');");
  return {...loaded,source};
}});
