import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {rollup} from '@rollup/browser';
import {ModuleLoader} from '../src/frame/modules.mjs';
import {rewrite_worklet_module} from '../src/frame/worklet_modules.mjs';
import {create_worklet_context} from '../src/frame/worklet_context.mjs';
import {compile_worker_cycles} from '../src/frame/worker_module_cycles.mjs';

test('Worklet metadata retains identity and resolves virtual addresses without a URL global',async()=>{
  const context=create_worklet_context({},import.meta.resolve),info={url:'https://audio.test/code/entry.js',directory:'https://audio.test/code/',root:'https://audio.test/',protocol:'https:'};
  const meta=context.__worklet_meta__(info);
  assert.equal(meta,context.__worklet_meta__({...info}));assert.equal(Object.getPrototypeOf(meta),null);
  for(const [input,expected]of [['../tone.js?x#part','https://audio.test/tone.js?x#part'],['/root.js','https://audio.test/root.js'],['//cdn.test/a.js','https://cdn.test/a.js'],['https://cdn.test/../b.js','https://cdn.test/b.js']])assert.equal(meta.resolve(input),expected);
  assert.throws(()=>meta.resolve('unmapped'),TypeError);
  await assert.rejects(context.__worklet_dynamic_import__('https://remote.test/not-fetched.js'),TypeError);
  await assert.rejects(context.__worklet_dynamic_import__(Symbol()),TypeError);
});

test('Worklet graphs reuse the module compiler for cyclic live bindings without installing Window globals',async()=>{
  const data=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
  const intrinsics=data(await readFile(new URL('../src/frame/module_namespace.mjs',import.meta.url),'utf8'));
  const context=data('import {worker_module_intrinsics} from '+JSON.stringify(intrinsics)+';'+await readFile(new URL('../src/frame/worklet_context.mjs',import.meta.url),'utf8')+'\nexport default create_worklet_context(worker_module_intrinsics,import.meta.resolve);');
  const base='https://worklet.test/',sources={
    'entry.js':'import {amplitude} from "./gain.js";export const sample=()=>amplitude();export const meta=import.meta;export const again=import.meta;export const lazy=()=>import("https://remote.test/lazy.js");',
    'gain.js':'import {bias} from "./bias.js";export let offset=.125;export const amplitude=()=>offset+bias();export const change=value=>offset=value;',
    'bias.js':'import {offset} from "./gain.js";export const bias=()=>offset;'
  },requests=[];
  const loader=new ModuleLoader({types:['javascript'],contextModule:()=>context,
    fetch:async(url,options)=>{requests.push({url,options});return new Response(sources[url.slice(base.length)],{headers:{'content-type':'text/javascript'}});},
    rewrite:rewrite_worklet_module,createURL:data,
    register(){throw new Error('Worklet used an import map');},
    compileCycles:(...args)=>compile_worker_cycles(...args,rollup)
  });
  const original=globalThis.fetch,wasm=new URL('../node_modules/@rollup/browser/dist/es/bindings_wasm_bg.wasm',import.meta.url);
  globalThis.fetch=(url,...args)=>String(url)===wasm.href?readFile(wasm).then(bytes=>new Response(bytes,{headers:{'content-type':'application/wasm'}})):original(url,...args);
  try{
    const record=await loader.prepare_url('./entry.js',base,{credentials:'include',destination:'audioworklet'}),module=await import(record.blob);
    assert.equal(module.sample(),.25);assert.equal(module.meta,module.again);assert.equal(module.meta.url,base+'entry.js');
    assert.equal((await loader.prepare_url('./entry.js',base)).blob,record.blob);
    const gain=await loader.prepare_url('./gain.js',base);(await import(gain.blob)).change(.5);assert.equal(module.sample(),1);
    await assert.rejects(module.lazy(),TypeError);
    assert.equal(requests.length,3);assert.ok(requests.every(({options})=>options.credentials==='include'&&options.destination==='audioworklet'));
  }finally{globalThis.fetch=original;}
});
