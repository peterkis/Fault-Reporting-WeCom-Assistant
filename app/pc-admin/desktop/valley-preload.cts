import {ipcRenderer} from 'electron';

// This document has no page script or exposed bridge. No business data enters it.
if(process.isMainFrame){
  window.addEventListener('DOMContentLoaded',()=>{
    const card=document.querySelector('article')!;
    const send=(action:string)=>ipcRenderer.send('valley:action',action);
    document.getElementById('open')!.addEventListener('click',()=>send('open'));
    document.getElementById('dismiss')!.addEventListener('click',()=>send('dismiss'));
    card.addEventListener('mouseenter',()=>send('pause'));
    card.addEventListener('mouseleave',()=>send('resume'));
    ipcRenderer.once('valley:exit',()=>{
      document.body.classList.replace('enter','exit');
      void Promise.allSettled(card.getAnimations().map(animation=>animation.finished)).then(()=>send('closed'));
    });
    ipcRenderer.once('valley:enter',(_event,reduce:boolean)=>{
      document.body.classList.toggle('reduce',reduce);
      document.body.classList.add('enter');
    });
    void Promise.all(Array.from(document.images,image=>image.decode())).then(()=>{
      send(card.offsetWidth===340&&card.offsetHeight===156?'ready':'failed');
    },()=>send('failed'));
  },{once:true});
}
