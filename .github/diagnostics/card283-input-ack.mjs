import {registerHooks} from 'node:module';
registerHooks({load(url,context,next){
  const result=next(url,context);
  if(!url.endsWith('/tests/helpers/p2-006-browser-harness.mjs'))return result;
  const raw=String(result.source);
  const open="function command(method,params={},sessionId=null){";
  if(!raw.includes(open))throw Error('browser transport observation unavailable');
  const start=raw.indexOf(open);
  const end=raw.indexOf('// Observe native prompts',start);
  if(end<=start)throw Error('transport bounds unavailable');
  let body=raw.slice(start,end);
  const at="const id=++sequence;";
  const tail="});\n  }";
  body=body.replaceAll('\r\n','\n');
  if(!body.includes(at)||!body.includes(tail))throw Error('unexpected transport body');
  body=body.replace(at, at+`
    const mouse=method==='Input.dispatchMouseEvent';
    const at=performance.now();
    const where=mouse?(/workbench-desktop-session\\.browser\\.test\\.mjs:(\\d+)/.exec(new Error().stack??'')?.[1]??null):null;
    const record=(phase)=>{if(mouse)console.log('LOGIN_INPUT_ACK',JSON.stringify({phase,id,type:params.type,line:where,elapsed:Math.round(performance.now()-at)}));};
    record('sent');
  `);
  body=body.replace('return new Promise((resolveCommand,reject)=>{','const request=new Promise((resolveCommand,reject)=>{');
  body=body.replace(tail,"});\n    return mouse?request.then(result=>{record('ack');return result;},error=>{record('rejected');throw error;}):request;\n  }");
  return {...result,source:raw.slice(0,start)+body+raw.slice(end)};
}});
