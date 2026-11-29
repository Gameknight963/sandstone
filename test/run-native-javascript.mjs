import assert from 'node:assert/strict';
import {chromium,firefox} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {runInThisContext} from 'node:vm';
import {blockFunctionCases,globalBlockFunctionCases} from './javascript-block-functions-cases.mjs';
import {globalFunctionCases} from './javascript-global-functions-cases.mjs';
import {verifyDirectEval} from './direct-eval.playwright.mjs';
import {verifyWorkerLoaders} from './worker-loaders.playwright.mjs';
import {verifyPromiseWorkerLoaders} from './worker-promise-loaders.playwright.mjs';

const root=new URL('../',import.meta.url),artifact=new URL('example/bundled.html',root).href;
const bytes=await readFile(new URL('vendor/native/css.wasm',root));
const load=async name=>runInThisContext('('+await readFile(new URL(name,import.meta.url),'utf8')+')');
const [blocks,functions,constructors,sources,workers]=await Promise.all([
  'javascript-block-functions.playwright.js','javascript-global-functions.playwright.js',
  'function-constructor.playwright.js','function-sources.playwright.js','worker-scopes.playwright.js'
].map(load));
const engines={firefox,chromium};
if(process.env.NATIVE_JS_BROWSER&&!engines[process.env.NATIVE_JS_BROWSER])throw new Error('Unknown NATIVE_JS_BROWSER');
for(const [name,engine]of Object.entries(engines).filter(([name])=>!process.env.NATIVE_JS_BROWSER||process.env.NATIVE_JS_BROWSER===name))for(const blocked of [false,true]){
  const browser=await engine.launch({headless:true});
  try{
    const context=await browser.newContext();
    if(blocked)await context.addInitScript(size=>{
      const instantiate=WebAssembly.instantiate;
      WebAssembly.instantiate=function(source,...args){
        if(source?.byteLength===size)return Promise.reject(new WebAssembly.CompileError('Native scope module deliberately blocked'));
        return instantiate.call(this,source,...args);
      };
    },bytes.length);
    const page=await context.newPage();await page.goto(artifact);
    await page.waitForFunction(()=>globalThis.main_frame&&sandstone.libcurl.ready&&!main_frame.is_navigating);
    const passed=[];
    async function check(fixture,run){
      console.log(JSON.stringify({browser:name,blocked,fixture,phase:'starting'}));
      let timer;
      try{passed.push(...await Promise.race([run(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(fixture+' timed out')),180000);})]));}
      finally{clearTimeout(timer);}
      console.log(JSON.stringify({browser:name,blocked,fixture,phase:'passed'}));
    }
    await check('Annex B',()=>blocks(page,blockFunctionCases,globalBlockFunctionCases));
    // This existing fixture uses CDP to query a native page after it replaces
    // window.eval. Block/global Annex B and direct eval still run in Firefox.
    if(name==='chromium')await check('global functions',()=>functions(page,globalFunctionCases,progress=>console.log(JSON.stringify({browser:name,blocked,fixture:'global functions',...progress}))));
    // Its import-attribute getter-order assertion also currently targets
    // Chromium semantics. The Annex B matrix exercises Function on both engines.
    if(name==='chromium')await check('constructors',()=>constructors(page));
    await check('function sources',()=>sources(page));
    await check('source text uploads',async()=>{
      const ascii='source-'.repeat(16384),unicode='世界😀\ud800\0\ufeff';
      const scripts=[`window.uploadResult={ascii:${JSON.stringify(ascii)}};`,`window.uploadResult.unicode=${JSON.stringify(unicode)};/*${'世界😀'.repeat(2048)}*/`];
      const result=await page.evaluate(async scripts=>{
        const address='https://native-text.test/';
        main_frame.special_pages[address]='<!doctype html>'+scripts.map(source=>'<script>'+source+'<\/script>').join('');
        await main_frame.navigate_to(address);
        return JSON.parse(await main_frame.eval_js('JSON.stringify({value:window.uploadResult,status:sandstone_frame.native_css_status()})'));
      },scripts);
      assert.deepEqual(result.value,{ascii,unicode});
      assert.equal(result.status.ready,!blocked);
      if(!blocked){assert.ok(result.status.text_uploads.ascii_units>=scripts[0].length);assert.ok(result.status.text_uploads.utf16_units>=scripts[1].length);}
      return ['Large ASCII source uses C++ widening; Unicode, astral and lone-surrogate values retain exact text'];
    });
    await check('worker scopes',()=>workers(page));
    await check('worker callback loaders',()=>verifyWorkerLoaders(page));
    await check('worker Promise loaders',()=>verifyPromiseWorkerLoaders(page));
    await check('worker lexical Promise loaders',()=>verifyPromiseWorkerLoaders(page,{lexical:true}));
    await check('direct eval',()=>verifyDirectEval(page));
    const status=await page.evaluate(()=>main_frame.eval_js('JSON.stringify(sandstone_frame.native_css_status())')).then(JSON.parse);
    assert.equal(status.ready,!blocked,status.failure);
    assert.equal(status.calls.scopes>0,!blocked,'Expected actual C++ scope construction, or explicit JS fallback');
    for(const operation of ['astIndex','sourceEntries','javascript','javascriptEval'])assert.equal(status.calls[operation]>0,!blocked,'Expected C++ '+operation+' or explicit JS fallback');
    if(!blocked){assert.equal(status.javascript_buffers.active,0);assert.equal(status.javascript_buffers.opened,status.javascript_buffers.closed);}
    console.log(JSON.stringify({browser:name,blocked,calls:status.calls,buffers:status.javascript_buffers,passed}));
  }finally{await browser.close();}
}
