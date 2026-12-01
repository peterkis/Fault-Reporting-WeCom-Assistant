import {createHash,randomUUID} from 'node:crypto';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
type ScreenshotName='failure'|`new-${'board'|'list'|'detail'|'detail-page'}-1920.png`;
export async function captureWeb01Screenshot(browser:Pick<Browser,'screenshot'>,name:ScreenshotName,directory?:string,signal?:AbortSignal){
  const bytes=Buffer.from(await browser.screenshot(),'base64'),width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  signal?.throwIfAborted();
  if(name==='failure'&&![1280,1920,900].includes(width))return {status:'unsupported_width',width,height};
  const folder=directory??join(tmpdir(),'web01-ui-'+randomUUID());
  if(directory===undefined)await mkdir(folder);
  const file=join(folder,name==='failure'?`failure-${width}.png`:name);
  try{
    await writeFile(file,bytes,{signal});
    signal?.throwIfAborted();
    console.log('WEB01_BROWSER '+JSON.stringify({screenshots:[{file,width,height,sha256:createHash('sha256').update(bytes).digest('hex')}]}));
    return {status:'announced',width,height};
  }catch(error){
    if(directory===undefined)await rm(folder,{recursive:true,force:true});
    throw error;
  }
}
