import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {withT43Fixture,rows,object} from './t43-full-service-fixture.mjs';
import {get,close,start,type Browser} from './t43-service-actions.mjs';
import {launchSystemBrowser} from './p2-006-browser-harness.mjs';
import {clickWorkbenchControl} from './heroui-workbench-controls.mjs';
import {setup} from './manual-member-supplement.mjs';

async function capture(browser:Browser,step:string){
  const evidence=process.env.MRD17_EVIDENCE;
  if(evidence)await writeFile(join(evidence,step+'-'+randomUUID()+'.png'),Buffer.from(await browser.screenshot(),'base64'));
}
export async function testManualSupplementBrowser(){
  await withT43Fixture(async f=>{
    const {ref,admin,id,ticket}=await setup(f);
    const cookies=[...f.member.cookies].map(([name,value])=>({name,value,secure:true,url:f.origin+'/'}));
    const browser=await launchSystemBrowser({url:f.origin+'/wecom/yixiaoxiu/tickets/'+ref,cookies,
      width:390,height:844,certificateSpki:f.certificateSpki,language:'zh-CN'});
    assert.ok(browser);
    let failure:unknown;
    try{
      await browser.command('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 Android wxwork/4.1 Language/zh_CN ColorScheme/Light'});
      await browser.command('Page.reload',{ignoreCache:true});
      await browser.waitFor("document.querySelector('#manual-supplement-text')?.checkVisibility()===true");
      assert.equal(await browser.evaluate("document.querySelector('#manual-supplement-submit').disabled"),true);
      await clickWorkbenchControl(browser,'#manual-supplement-text');
      await browser.command('Input.insertText',{text:'合成图片，打印机卡纸。'});
      await browser.pressTab();
      assert.equal(await browser.evaluate('document.activeElement.id'),'manual-supplement-attach');
      await browser.evaluate(`(()=>{
        const files=new DataTransfer(),input=document.querySelector('#manual-supplement-files');
        const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg=='),char=>char.charCodeAt(0));
        files.items.add(new File([bytes],'合成附件.png',{type:'image/png'}));
        input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await browser.waitFor("document.querySelector('.manual-supplement li small')?.innerText==='上传完成'&&!document.querySelector('#manual-supplement-submit').disabled");
      assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
      await capture(browser,'h5-uploaded');
      // The processing team takes the ticket while the reporter is composing.
      await start(f,ticket);
      await clickWorkbenchControl(browser,'#refresh');
      await browser.waitFor("document.querySelector('#manual-supplement-reupload')?.disabled===false");
      assert.equal(await browser.evaluate("document.querySelector('#manual-supplement-text').value"),'合成图片，打印机卡纸。');
      assert.equal(await browser.evaluate("document.querySelector('#manual-supplement-submit').disabled"),true);
      await clickWorkbenchControl(browser,'#manual-supplement-reupload');
      await browser.waitFor("document.querySelector('.manual-supplement li small')?.innerText==='上传完成'&&!document.querySelector('#manual-supplement-submit').disabled");
      // Suppress only the first committed response. The recovery button must
      // read the original UUID and never silently resubmit the form.
      await browser.evaluate(`(()=>{
        const original=window.fetch;window.postCount=0;
        window.fetch=async(...args)=>{
          const result=await original(...args);
          if(String(args[0]).endsWith('/supplements')&&args[1]?.method==='POST'&&++window.postCount===1&&result.status===202){
            await result.arrayBuffer();throw new TypeError('lost acknowledgement');
          }
          return result;
        };
      })()`);
      await clickWorkbenchControl(browser,'#manual-supplement-submit');
      await browser.waitFor("document.querySelector('.manual-supplement [role=status]')?.innerText==='提交结果暂未确认'");
      assert.equal(await browser.evaluate("document.querySelector('#manual-supplement-text').disabled"),true);
      await capture(browser,'h5-unknown');
      // A mobile file picker or app switch can hide the document. Simulate the
      // event on the real H5 controller, then require a fresh successful read.
      await browser.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))`);
      assert.equal(await browser.evaluate("document.querySelector('#ticket').hidden"),true);
      await browser.evaluate(`delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))`);
      await browser.waitFor("document.querySelector('#ticket:not([hidden])')&&document.querySelector('.manual-supplement [role=status]')?.innerText==='提交结果暂未确认'");
      await clickWorkbenchControl(browser,'.manual-supplement-actions button[type=button]');
      await browser.waitFor("document.querySelector('.manual-supplement [role=status]')?.innerText==='补充信息已收到'&&!document.querySelector('#manual-supplement-text').value");
      assert.equal(await browser.evaluate('window.postCount'),1);
      await capture(browser,'h5-recovered');

      // Repeat with a fresh ticket, this time changing version after dispatch.
      const second=await setup(f,false);
      await browser.command('Page.navigate',{url:f.origin+'/wecom/yixiaoxiu/tickets/'+second.ref});
      await browser.waitFor("location.pathname.endsWith('/"+second.ref+"')&&document.querySelector('#manual-supplement-text')?.checkVisibility()===true");
      await clickWorkbenchControl(browser,'#manual-supplement-text');
      await browser.command('Input.insertText',{text:'合成补充，等待核对。'});
      await browser.evaluate(`(()=>{
        const original=window.fetch;window.postCount=0;
        window.fetch=async(...args)=>{
          const result=await original(...args);
          if(String(args[0]).endsWith('/supplements')&&args[1]?.method==='POST'){
            window.postCount++;
            window.originalId=JSON.parse(args[1].body).client_command_id;
            if(result.status===202){await result.arrayBuffer();throw new TypeError('lost acknowledgement');}
          }
          if(String(args[0]).endsWith('/supplements/'+window.originalId))window.checkedOriginal=true;
          return result;
        };
      })()`);
      await clickWorkbenchControl(browser,'#manual-supplement-submit');
      await browser.waitFor("document.querySelector('.manual-supplement [role=status]')?.innerText==='提交结果暂未确认'");
      await start(f,second.ticket);
      await clickWorkbenchControl(browser,'#refresh');
      await browser.waitFor("document.querySelector('#manual-supplement-submit')?.disabled===true&&document.querySelector('.manual-supplement [role=status]')?.innerText==='提交结果暂未确认'");
      await clickWorkbenchControl(browser,'.manual-supplement-actions button[type=button]');
      await browser.waitFor("window.checkedOriginal===true&&document.querySelector('.manual-supplement [role=status]')?.innerText==='补充信息已收到'");
      assert.equal(await browser.evaluate('window.postCount'),1);
      const other=f.members[1];assert.ok(other);
      await browser.command('Network.setCookies',{cookies:[...other.cookies].map(([name,value])=>({name,value,url:f.origin+'/',secure:true}))});
      await clickWorkbenchControl(browser,'#refresh');
      await browser.waitFor("document.querySelector('#ticket').hidden&&!document.querySelector('#manual-supplement-text')");
    }catch(error){failure=error;await capture(browser,'h5-failed');}
    await close(browser,failure);
    const list=rows((await get(admin,'/api/tickets/'+id+'/supplement-follow-up')).items);
    assert.equal(list.length,1);
    const pc=await launchSystemBrowser({url:f.origin+'/workbench/app/items/ticket/'+id+'?detail=page',
      cookies:f.browserCookies,width:1280,height:900,certificateSpki:f.certificateSpki,language:'zh-CN'});
    assert.ok(pc);
    try{
      await pc.waitFor("document.querySelector('.supplement-source')?.innerText.includes('合成图片，打印机卡纸。')");
      assert.equal(await pc.evaluate("document.querySelectorAll('.supplement-source .supplement-download').length"),1);
      assert.equal(await pc.evaluate("document.querySelector('.supplement-follow-up-list [data-supplement-source-ref]')?.dataset.supplementSourceRef"),list[0]?.source_ref);
      await clickWorkbenchControl(pc,'.supplement-follow-up-list textarea');
      await pc.command('Input.insertText',{text:'INTERNAL_MRD17 已查看图片'});
      await capture(pc,'pc-material');
      await clickWorkbenchControl(pc,'[data-action=record-supplement-disposition]');
      await pc.waitFor("document.querySelector('[data-follow-up-state=FOLLOWED_UP]')!==null");
      await capture(pc,'pc-followed');
      const result=rows((await get(admin,'/api/tickets/'+id+'/supplement-follow-up')).items);
      assert.equal(result.length,1);assert.equal(object(result[0]?.resolution).basis,'RECORDED_DISPOSITION');
      assert.equal(f.senderCalls.length,0);
    }catch(error){failure=error;await capture(pc,'pc-failed');}
    await close(pc,failure);
  },{reporterDirectory:true,manualMemberH5:true,manualSupplement:true});
}
