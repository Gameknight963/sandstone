// Focused reproduction of the CI BroadcastChannel failure, without running the
// preceding runtime fixtures. Use the same bundled headless shell as Actions.
import {chromium} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {runInThisContext} from 'node:vm';
import {verifyWorkerBroadcastOrder} from './worker-broadcast-order.playwright.mjs';

const verify=runInThisContext('('+await readFile(new URL('broadcast.playwright.js',import.meta.url),'utf8')+')');
const artifact=new URL('../example/bundled.html',import.meta.url).href;
const iterations=Number(process.env.BROADCAST_ITERATIONS||1);
if(!Number.isInteger(iterations)||iterations<1||iterations>100)throw new Error('BROADCAST_ITERATIONS must be an integer from 1 to 100');
const channel=process.env.BROWSER_CHANNEL||'headless';
const browser=await chromium.launch({headless:true,channel:channel==='headless'?undefined:channel});
async function timed(label,run){
  let timer;
  try{return await Promise.race([run(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' timed out')),30000);})]);}
  finally{clearTimeout(timer);}
}
try{
  for(const denied of [false,true]){
    const context=await browser.newContext();
    try{
      if(denied)await context.addInitScript(()=>{
        for(const name of ['localStorage','indexedDB','caches'])Object.defineProperty(window,name,{configurable:true,get(){throw new DOMException('Storage denied','SecurityError');}});
      });
      const page=await context.newPage();
      await page.goto(artifact);
      await page.waitForFunction(()=>globalThis.main_frame&&sandstone.libcurl.ready&&!main_frame.is_navigating);
      for(let iteration=1;iteration<=iterations;iteration++){
        console.log(JSON.stringify({denied,iteration,passed:await timed('Broadcast channel fixture',()=>verify(page))}));
        console.log(JSON.stringify({denied,iteration,passed:await timed('Worker broadcast registration fixture',()=>verifyWorkerBroadcastOrder(page))}));
      }
    }finally{await context.close();}
  }
}finally{await browser.close();}
