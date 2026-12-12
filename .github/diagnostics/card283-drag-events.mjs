import {registerHooks} from 'node:module';
const install=`(()=>{const events=[];let pointer=null,frames=0;
  const begin=performance.now();
  const interactive=document.querySelector('.lanyard-interaction');
  const sample=()=>{const r=document.querySelector('.lanyard-front')?.getBoundingClientRect();const x=r?r.x+r.width/2:0,y=r?r.y+r.height/2:0;
    return {events:events.slice(-20),frames,now:Math.round(performance.now()-begin),center:[Math.round(x),Math.round(y)],capture:pointer!==null&&interactive.hasPointerCapture(pointer),cursor:interactive.style.cursor,hit:document.elementFromPoint(x,y)===interactive,view:document.body.dataset.loginView,visibility:document.visibilityState};};
  const frame=()=>{frames++;if(performance.now()-begin<15000)requestAnimationFrame(frame);};requestAnimationFrame(frame);
  for(const type of ['pointerdown','pointermove','pointerup','gotpointercapture','lostpointercapture','dragstart','dragend']){
    window.addEventListener(type,event=>{if(events.length>60)events.shift();if(type==='pointerdown')pointer=event.pointerId;
      const entry={type,trusted:event.isTrusted,at:Math.round(performance.now()-begin),x:Math.round(event.clientX??0),y:Math.round(event.clientY??0),target:event.target===interactive?'interaction':event.target?.tagName??null,defaultPrevented:event.defaultPrevented};
      events.push(entry);queueMicrotask(()=>{entry.defaultPrevented=event.defaultPrevented;entry.capture=pointer!==null&&interactive.hasPointerCapture(pointer);});},true);
  }
  window.__card283Drag=sample;
})()`;
registerHooks({load(url,context,next){const loaded=next(url,context);if(!url.endsWith('/tests/workbench-desktop-session.browser.test.mjs'))return loaded;
 let body=String(loaded.source);const change=(a,b)=>{if(!body.includes(a))throw Error('native input observation anchor missing: '+a);body=body.replace(a,b);};
 const before='const oldSlotLeft = Number(await browser.evaluate(';
 change(before,'await browser.evaluate('+JSON.stringify(install)+');'+before);
 const move="await browser.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x - 360, y: point.y, button: 'left', buttons: 1 });";
 const report=marker=>'console.log('+JSON.stringify('LOGIN_DRAG_'+marker)+',JSON.stringify(await browser.evaluate("window.__card283Drag()")));';
 change(move,'try{'+move+'}finally{'+report('AFTER_MOVE')+'}');
 return {...loaded,source:body};
}});
