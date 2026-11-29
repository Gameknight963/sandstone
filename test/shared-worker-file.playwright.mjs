import assert from 'node:assert/strict';

// Hosted worker support must not start native workers or require a helper
// server when the user double-clicks the standalone HTML.
export async function verify_shared_worker_file(browser){
  const context=await browser.newContext(),errors=[],direct=[];
  try{
    await context.addInitScript(()=>{
      globalThis.sharedWorkerConstructions=0;
      if(typeof SharedWorker==='function')globalThis.SharedWorker=new Proxy(SharedWorker,{
        construct(target,args,newTarget){sharedWorkerConstructions++;return Reflect.construct(target,args,newTarget);}
      });
    });
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{if(/^https?:/.test(request.url()))direct.push(request.url());});
    await page.goto(new URL('../example/bundled.html',import.meta.url).href);
    await page.waitForFunction(()=>globalThis.main_frame&&sandstone.libcurl.ready&&!main_frame.is_navigating);
    const rejected=await page.evaluate(async()=>{
      const api=sandstone.worker_backends,results=[];
      for(const operation of [()=>api.create(),()=>api.get(),()=>api.connect('blob:null/unavailable',{name:'file-test'})]){
        try{await operation();results.push('resolved');}catch(error){results.push(error.name);}
      }
      return {results,constructed:sharedWorkerConstructions};
    });
    assert.deepEqual(rejected,{results:['NotSupportedError','NotSupportedError','NotSupportedError'],constructed:0});
    await page.evaluate(()=>{
      main_frame.special_pages['https://file-worker.test/']='<!doctype html><title>Standalone worker fallback</title>';
      return main_frame.navigate_to('https://file-worker.test/');
    });
    const fallback=JSON.parse(await page.evaluate(()=>main_frame.eval_js(`(async()=>{
      const url=URL.createObjectURL(new Blob(['onmessage=event=>postMessage(event.data+1)'],{type:'text/javascript'}));
      const worker=new Worker(url);
      try{
        const value=await new Promise((resolve,reject)=>{worker.onmessage=event=>resolve(event.data);worker.onerror=event=>reject(new Error(event.message));worker.postMessage(41);});
        return JSON.stringify({shared:typeof SharedWorker,present:'SharedWorker' in globalThis,value});
      }finally{worker.terminate();URL.revokeObjectURL(url);}
    })()`)));
    assert.deepEqual(fallback,{shared:'undefined',present:false,value:42});
    assert.deepEqual(errors,[]);assert.deepEqual(direct,[]);
    return ['Standalone file rejects hosted-only worker backends before constructing native workers','Sites retain their dedicated-worker fallback without direct HTTP requests'];
  }finally{await context.close();}
}
