import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {createYxxH5Runtime} from '../app/server/src/yxx-h5-runtime.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {mkdir,readdir,readFile,writeFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import sharp from 'sharp';
import {withDetailRestructureFixture} from './helpers/detail-restructure-fixture.mjs';
import {seedEmployeeMedia,paddedEmployeePng,observeEmployeeMediaHttp} from './helpers/employee-media-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {clickWorkbenchControl,openWorkbenchAttachmentTab,assertWorkbenchMediaPreviewGeometry} from './helpers/heroui-workbench-controls.mjs';
import {createYxxH5MediaFFmpegTranscoder} from '../app/server/src/yxx-h5-media-transcode.mjs';
import {migrateWorkbenchDisplayMedia} from '../app/server/scripts/workbench-display-media-migrate.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Sample {first_ms:number;all_ms:number;frame_ms:number;preview_bytes:number;preview_sql:number;preview_requests:number}
const percentile=(values:number[],fraction:number)=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*fraction)-1]??0;
const skip=!process.env.PILOT_DATABASE_URL||!process.env.H5_MEDIA_FFMPEG||!process.env.H5_MEDIA_FFPROBE?'NOT_RUN: own PG18 and controlled FFmpeg required':false;

test('voice action buttons preserve complete icons at v2 control sizes',{timeout:60000},()=>withDetailRestructureFixture(async f=>{
 const bytes=Buffer.alloc(8044,128);bytes.write('RIFF',0);bytes.writeUInt32LE(8036,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(8000,24);bytes.writeUInt32LE(8000,28);bytes.writeUInt16LE(1,32);bytes.writeUInt16LE(8,34);bytes.write('data',36);bytes.writeUInt32LE(8000,40);
 const seeded=await seedEmployeeMedia(f,[{bytes,kind:'VOICE',mime:'audio/wav',duration:1000}]);let browser:Browser|undefined,failure:unknown;
 try{const cookie=f.browserCookies[0];assert.ok(cookie);browser=await launchSystemBrowser({url:f.origin+'/workbench/app/items/ticket/'+seeded.ticketId,width:1280,height:900,cookies:[{...cookie,url:f.origin}]});assert.ok(browser);await openWorkbenchAttachmentTab(browser);await browser.waitFor('document.querySelectorAll(".voice-controls button svg").length===2');
  for(const width of [1280,600,390]){await browser.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');assert.equal(await browser.evaluate(`(()=>{const root=document.querySelector('.voice-controls'),columns=getComputedStyle(root).gridTemplateColumns.split(' '),buttons=[...root.querySelectorAll('button')];return columns[0]==='32px'&&columns.at(-1)==='32px'&&buttons.length===2&&buttons.every(n=>{const label=n.querySelector('.ds-button-label'),icon=label?.querySelector('svg');return n.dataset.iconOnly==='true'&&n.getBoundingClientRect().width===32&&getComputedStyle(n).padding==='0px'&&label&&icon&&label.getBoundingClientRect().width>=icon.getBoundingClientRect().width;});})()`),true,'voice icons remain fully visible at '+width);}
 }catch(error){failure=error;}finally{await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});},async()=>{await seeded.media.close();}],failure);}
}));

test('PC item-scoped server previews, native playback and progressive image zoom use only the requested bytes',{skip,timeout:240000},async()=>{
 const ffmpeg=process.env.H5_MEDIA_FFMPEG,ffprobe=process.env.H5_MEDIA_FFPROBE;assert.ok(ffmpeg&&ffprobe);
 const directory=join(tmpdir(),'pc-media-preview-'+randomUUID());await mkdir(directory);const videoFile=join(directory,'synthetic.mp4');
 const generated=spawnSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=960x540:rate=24:duration=4','-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-movflags','+faststart','-threads','1',videoFile],{windowsHide:true,timeout:20000});assert.equal(generated.status,0);
 const video=await readFile(videoFile),base=await sharp({create:{width:1280,height:720,channels:3,background:'#3c789c'}}).png().toBuffer(),picture=paddedEmployeePng(1024*1024,base);
 const materials=[...Array.from({length:6},()=>({bytes:picture,kind:'IMAGE' as const,mime:'image/png'})),{bytes:video,kind:'VIDEO' as const,mime:'video/mp4',duration:4000}];
 const results:{samples:Sample[];first_p50:number;first_p95:number;all_p50:number;all_p95:number;frame_p50:number;frame_p95:number;screenshot:string}[]=[];
 try{await withDetailRestructureFixture(async f=>{
  await migrateWorkbenchDisplayMedia({databaseUrl:f.databaseUrl,expectedDatabase:new URL(f.databaseUrl).pathname.slice(1),target:'previews',mode:'apply'});
  const converter=createYxxH5MediaFFmpegTranscoder({ffmpegPath:ffmpeg,ffprobePath:ffprobe,temporaryRoot:f.privateRoot}),seeded=await seedEmployeeMedia(f,materials,{transcoder:converter});
  let browser:Browser|undefined,failure:unknown;const observation=observeEmployeeMediaHttp(f),samples:Sample[]=[];
  try{
   for(let attempt=0;attempt<12;attempt++){if(!(await seeded.media.processNextTranscode()).processed)break;}
   const ready=await seeded.media.listForIntake({intakeId:seeded.intakeId,verifyCurrentRead:async()=>{}});assert.equal(ready.length,7);assert.ok(ready.every(item=>item.thumbnail?.status==='READY'));assert.equal(ready.at(-1)?.playback_status,'READY');
   const cookie=f.browserCookies[0];assert.ok(cookie?.url);browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:900,cookies:[{...cookie,url:cookie.url}]});assert.ok(browser);const active=browser;
   await active.command('Page.enable');
   await active.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{globalThis.__pcMediaTiming={start:performance.now(),first:null,all:null,frame:null};document.addEventListener('load',event=>{if(event.target?.matches?.('.detail-media-card img')){const t=globalThis.__pcMediaTiming;if(t.first===null)t.first=performance.now()-t.start;}},true);const check=()=>{const cards=[...document.querySelectorAll('.detail-media-card')];if(cards.length===7&&cards.every(card=>{const img=card.querySelector('img');return img?.complete&&img.naturalWidth>0;})){globalThis.__pcMediaTiming.all=performance.now()-globalThis.__pcMediaTiming.start;}else requestAnimationFrame(check);};requestAnimationFrame(check);})()`});
   for(let round=0;round<11;round++){
    const offset=observation.records.length;
    const previousDocument=await active.evaluate('performance.timeOrigin');
    await active.command('Page.navigate',{url:f.origin+'/workbench/app/items/ticket/'+seeded.ticketId+'?detail=page'});
    await active.waitFor(`performance.timeOrigin!==${JSON.stringify(previousDocument)}&&typeof globalThis.__pcMediaTiming?.start==='number'`);
    await openWorkbenchAttachmentTab(active);
    await active.waitFor('document.querySelector("#detail-tab-attachments .detail-media-grid")?.checkVisibility()===true');await active.evaluate('document.querySelector(".detail-media-grid").scrollIntoView({block:"center"})');
    await active.waitFor('typeof globalThis.__pcMediaTiming?.all==="number"&&document.querySelectorAll(".detail-media-card img").length===7');
    if(round===0)await assertWorkbenchMediaPreviewGeometry(active,1280);
    const preview=observation.records.slice(offset).filter(record=>record.path.includes('/media/'));
    assert.equal(preview.length,7);assert.ok(preview.every(record=>record.status===200));
    {assert.ok(preview.every(record=>record.path.includes('variant=THUMBNAIL')&&record.bytes<=160*1024));assert.ok(preview.every(record=>record.sqlAfterHeaders===0));}
    if(round===0){
     // Hold the full response. The existing small preview must already be visible.
     await active.evaluate(`(()=>{const original=window.fetch;
      window.fetch=async (url,init)=>{
       if(String(url).includes('variant=PLAYABLE')){
        window.fetch=original;
        await new Promise(resolve=>{window.__allowFullImage=resolve;});
       }
       return original(url,init);
      };})()`);
     await clickWorkbenchControl(active,'.detail-media-card:not(:has(.media-video-play))');
     await active.waitFor("typeof window.__allowFullImage==='function'&&document.querySelector('.detail-media-dialog img[aria-busy=true]')?.naturalWidth>0");
     assert.equal(await active.evaluate("document.querySelector('.detail-media-dialog img').src===document.querySelector('.detail-media-card img').src"),true);
     await active.evaluate('window.__allowFullImage()');
     await active.waitFor("document.querySelector('.detail-media-dialog img[aria-busy=false]')?.naturalWidth>0");
     assert.equal(await active.evaluate("document.querySelector('.detail-media-dialog img').src!==document.querySelector('.detail-media-card img').src"),true);
     const beforeZoom=observation.records.filter(record=>record.path.includes('/media/')).length;
     await clickWorkbenchControl(active,'.detail-media-dialog .media-zoom');
     await active.waitFor("document.querySelector('.media-photo-viewport[data-zoomed=true] img')?.clientWidth===1280");
     await clickWorkbenchControl(active,'.detail-media-dialog .media-zoom');
     await active.waitFor("document.querySelector('.media-photo-viewport[data-zoomed=false] img')?.clientWidth<1280");
     assert.equal(observation.records.filter(record=>record.path.includes('/media/')).length,beforeZoom);
     await clickWorkbenchControl(active,'button[aria-label="关闭附件预览"]');
     await active.waitFor("!document.querySelector('.detail-media-dialog')");
     assert.equal(await active.evaluate("document.querySelector('.detail-media-card img').naturalWidth>0"),true);
    }
    const beforeVideo=observation.records.length;
    // Measure the existing click-to-frame contract; scroll/hit-test preconditions belong to the driver.
    await active.evaluate(`globalThis.__pcMediaClick=null;document.addEventListener('click',event=>{if(event.target instanceof Element&&event.target.closest('.detail-media-card:has(.media-video-play)')){globalThis.__pcMediaClick=performance.now();globalThis.__pcMediaTiming.trusted_click=event.isTrusted;}},{once:true,capture:true});document.addEventListener('playing',event=>{if(event.target?.tagName==='VIDEO')event.target.requestVideoFrameCallback(()=>{if(typeof globalThis.__pcMediaClick==='number')globalThis.__pcMediaTiming.frame=performance.now()-globalThis.__pcMediaClick;});},{once:true,capture:true});`);
    await clickWorkbenchControl(active,'.detail-media-card:has(.media-video-play)');
    await active.waitFor('typeof globalThis.__pcMediaTiming?.frame==="number"');
    assert.equal(await active.evaluate('globalThis.__pcMediaTiming.trusted_click===true'),true,'first-frame timing starts at the trusted video-card click');
    {assert.equal(await active.evaluate('document.querySelector("video").preload'),'none');assert.equal(await active.evaluate('new URL(document.querySelector("video").src).pathname.includes("/web-report/media/")'),true);assert.ok(observation.records.slice(beforeVideo).some(record=>record.path.includes('variant=PLAYABLE')&&record.range!==null));}
    const timing:unknown=await active.evaluate('globalThis.__pcMediaTiming');assert.ok(timing&&typeof timing==='object'&&'first' in timing&&typeof timing.first==='number'&&'all' in timing&&typeof timing.all==='number'&&'frame' in timing&&typeof timing.frame==='number');
    if(round>0)samples.push({first_ms:timing.first,all_ms:timing.all,frame_ms:timing.frame,preview_bytes:preview.reduce((sum,row)=>sum+row.bytes,0),preview_sql:preview.reduce((sum,row)=>sum+row.sql.length,0),preview_requests:preview.length});
    await clickWorkbenchControl(active,'button[aria-label="关闭附件预览"]');await active.waitFor('!document.querySelector("video")');
   }
   const screenshot=join(directory,'ticket-read.png');await writeFile(screenshot,Buffer.from(await active.screenshot(),'base64'));
   results.push({samples,first_p50:percentile(samples.map(s=>s.first_ms),.5),first_p95:percentile(samples.map(s=>s.first_ms),.95),all_p50:percentile(samples.map(s=>s.all_ms),.5),all_p95:percentile(samples.map(s=>s.all_ms),.95),frame_p50:percentile(samples.map(s=>s.frame_ms),.5),frame_p95:percentile(samples.map(s=>s.frame_ms),.95),screenshot});
  }catch(error){failure=error;if(browser){await writeFile(join(directory,'ticket-media-failure.png'),Buffer.from(await browser.screenshot(),'base64')).catch(()=>{});await writeFile(join(directory,'browser-failure.json'),JSON.stringify(await browser.evaluate('({text:document.body.innerText,timing:globalThis.__pcMediaTiming,media:[...document.querySelectorAll("video,audio")].map(v=>({ready:v.readyState,error:v.error?.code,src:v.getAttribute("src")}))})').catch(()=>null))).catch(()=>{});}}
  finally{observation.close();await closeBrowserTestResources([async()=>{await browser?.close();},()=>seeded.media.close()],failure);}
 });
 const after=results[0];assert.ok(after);await writeFile(join(directory,'comparison.json'),JSON.stringify({samples_per_mode:10,material_sha256:materials.map(item=>createHash('sha256').update(item.bytes).digest('hex')),results},null,2));
 console.log('PC_MEDIA_PREVIEWS '+JSON.stringify({directory,samples_per_mode:10,results}));
 // No unscoped production reader remains to benchmark. Keep the same dataset,
 // ten cold pages and timings. Enforce the actual traffic and interaction contract.
 assert.equal(after.samples.length,10);
 const sourceBytes=materials.reduce((n,m)=>n+m.bytes.length,0);
 assert.ok(after.samples.every(sample=>sample.preview_requests===7&&sample.preview_bytes<sourceBytes/10));
 assert.ok(after.samples.every(sample=>sample.first_ms>0&&sample.all_ms>=sample.first_ms&&sample.frame_ms>0));
 }finally{await unlink(videoFile).catch(()=>{});}
});

test('compact H5 and worker retain a single playable 30fps master and poster that the ticket endpoint can stream',{skip,timeout:120000},()=>withDetailRestructureFixture(async f=>{
 const ffmpegPath=process.env.H5_MEDIA_FFMPEG,ffprobePath=process.env.H5_MEDIA_FFPROBE;assert.ok(ffmpegPath&&ffprobePath);
 await migrateWorkbenchDisplayMedia({databaseUrl:f.databaseUrl,expectedDatabase:new URL(f.databaseUrl).pathname.slice(1),target:'previews',mode:'apply'});
 const opts={enabled:true,privateRoot:f.privateRoot,key:f.key};
 const scopeSecret='synthetic-private-media-scope-secret';
 const app=createYxxH5Runtime({pool:f.pool,scopeSecret,role:'APP',options:opts,publicOrigin:f.origin,corpId:'test',agentId:'1'});
 const worker=createYxxH5Runtime({pool:f.pool,scopeSecret,role:'WORKER',options:{...opts,ffmpegPath,ffprobePath}});
 const seeded=await seedEmployeeMedia(f,[]);
 const path=join(tmpdir(),'visual-test-'+randomUUID()+'.mp4');
 const observation=observeEmployeeMediaHttp(f);
 let browser:Browser|undefined,failure:unknown;
 try{
  assert.equal(await worker.ready(),true);assert.equal(await app.ready(),true);
  const service=app.media;assert.ok(service);
  const source=spawnSync(ffmpegPath,['-v','error','-f','lavfi','-i','testsrc2=size=640x360:rate=60:duration=2',
    '-threads','1','-c:v','libx264','-pix_fmt','yuv420p','-n',path],{windowsHide:true,timeout:20000});
  assert.equal(source.status,0);
  const bytes=await readFile(path),scope=seeded.scope,verifyCurrentWrite=async()=>{};
  const {media_ref:ref}=await service.reserve({scope,verifyCurrentWrite,input:{schema_version:1,client_command_id:randomUUID(),kind:'VIDEO',mime_type:'video/mp4',byte_size:bytes.length,duration_ms:2000}});
  const receipt=await service.upload({scope,ref,verifyCurrentWrite,body:Readable.from([bytes])});
  assert.equal(receipt.playback_status,'READY');assert.equal(receipt.duration_ms,2000);
  const owner=(await f.pool.query<{submission:string;retention:string}>(`SELECT i.primary_web_submission_id::text AS submission,b.retention_until_epoch_ms::text AS retention
    FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id WHERE b.intake_id=$1::uuid`,[seeded.intakeId])).rows[0];assert.ok(owner);
  await transactionP2016(f.pool,transaction=>service.claimInTransaction({transaction,scope,refs:[ref],intakeId:seeded.intakeId,requestRef:seeded.requestRef,submissionId:owner.submission,retentionUntilEpochMs:owner.retention}));
  await worker.runOnce();
  const files=(await readdir(f.privateRoot)).filter(name=>name.startsWith(ref)).sort();
  assert.deepEqual(files,[ref+'.original.asset',ref+'.thumbnail.asset']);
  const metadata=await service.listForIntake({intakeId:seeded.intakeId,verifyCurrentRead:async()=>{}});
  assert.equal(metadata[0]?.thumbnail?.status,'READY');
  const cookie=f.browserCookies[0];assert.ok(cookie);
  browser=await launchSystemBrowser({url:f.origin+'/workbench/app/items/ticket/'+seeded.ticketId+'?detail=page',width:1280,height:900,cookies:[{...cookie,url:f.origin}]});assert.ok(browser);
  await openWorkbenchAttachmentTab(browser);
  await browser.waitFor('document.querySelector(".detail-media-card img")?.naturalWidth>0');
  assert.ok(observation.records.filter(r=>r.path.includes(ref)).every(r=>r.path.includes('THUMBNAIL')));
  await clickWorkbenchControl(browser,'.detail-media-card:has(.media-video-play)');
  await browser.waitFor('document.querySelector(".detail-media-dialog video")?.readyState>=2');
  assert.equal(await browser.evaluate('document.querySelector(".detail-media-dialog video").videoWidth'),640);
  assert.ok(observation.records.some(r=>r.path.includes(ref)&&r.range&&r.status===206));
  // Replay the same URLs while switching accounts. A previous authorized byte range
  // must not grant the next range, metadata, poster or download to the new viewer.
  const allowed=f.cookies[0],other=f.cookies[1],principal=f.principals[0],outsider=f.principals[1];
  assert.ok(allowed&&other&&principal&&outsider);
  const asset=(variant:string)=>f.origin+'/api/workbench/items/ticket/'+seeded.ticketId+'/web-report/media/'+ref+'?variant='+variant;
  const probe=(cookie:string,variant:string,method='GET')=>fetch(asset(variant),{method,headers:{cookie,range:'bytes=32-63'}});
  const first=await probe(allowed,'PLAYABLE');assert.equal(first.status,206);assert.equal((await first.arrayBuffer()).byteLength,32);
  await f.pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[outsider.id]);
  await f.pool.query('DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1',[outsider.id]);
  await f.pool.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES($1,'HANDLER')",[outsider.id]);
  const denied=async(user:string)=>{
   for(const variant of ['THUMBNAIL','PLAYABLE','ORIGINAL'])for(const method of ['HEAD','GET']){
    const response=await probe(user,variant,method);
    assert.ok([401,403,404].includes(response.status),variant+' '+method+' '+response.status);
    for(const h of ['accept-ranges','content-range','content-disposition'])assert.equal(response.headers.has(h),false);
    await response.arrayBuffer();
   }
  };
  await denied(other);
  const poster=await probe(allowed,'THUMBNAIL');assert.equal(poster.status,206);await poster.arrayBuffer();
  await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[principal.id]);
  await denied(allowed);
 }catch(error){failure=error;}finally{
  observation.close();
  await closeBrowserTestResources([async()=>{await browser?.close();},()=>app.close(),()=>worker.close(),()=>seeded.media.close(),()=>unlink(path)],failure);
 }
}));
