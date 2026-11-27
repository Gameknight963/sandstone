import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {rewrite_source} from '../src/frame/rewrite/javascript.mjs';
import {initialize_native_css,native_css_status,native_prepare_css} from '../src/native/css.mjs';
import {blockFunctionCases,globalBlockFunctionCases} from './javascript-block-functions-cases.mjs';
import {globalFunctionCases} from './javascript-global-functions-cases.mjs';
import {directEvalCases} from './direct-eval-cases.mjs';

const globals=['fetch','location','window','globalThis','eval','Promise','importScripts','Object'];
const cases=[
  ...blockFunctionCases.map(entry=>({...entry,source:'(function(){'+entry.body+'})()'})),
  ...globalBlockFunctionCases.map(entry=>({...entry,source:entry.body})),
  ...globalFunctionCases,...directEvalCases,
  ...[
    'function outer(fetch=()=>location){var location;return fetch()}',
    'class A extends Object {#location;static {var fetch=1;fetch} method(){return location} field=fetch}',
    'switch(location){case fetch:let location;break;default:fetch}',
    'for(let {fetch=location,...rest} of values){(()=>fetch)()}fetch',
    'for(var {fetch=location,...rest} of values){(()=>fetch)()}fetch',
    'try{fetch()}catch({location:fetch=location}){fetch()}fetch()',
    'try{fetch()}catch(fetch){var fetch;fetch()}fetch()',
    'function eval(){"use asm";function f(x){x=x|0;return x|0}return f} eval',
    'function eval(){"use asm";return eval("location")} eval',
    'const eval=function eval(){"use asm";return 1};eval',
    'const f=(fetch=()=>location)=>{var location;return fetch()};fetch',
    'const {[location]:fetch=location,...rest}=value;fetch',
    'with(location){function fetch(){return location}eval("fetch()")}',
    'if(location)function fetch(){return location}else function fetch(){return 2};fetch()',
    'function* f({fetch,...rest}={fetch:location}){yield fetch;yield location}',
    'async function f(fetch=location){await fetch;return location}',
    'var fetch;for(fetch in location)fetch;for(var location of fetch)location',
    'function f(){"";"use strict";return function fetch(){return location}}',
    'const \\u0066etch=location;fetch',
    'let 𐐀=location;function f(𐐀){return 𐐀+fetch}',
    'label:for(var fetch of location){break label}fetch'
  ].map(source=>({name:source,source})),
  {name:'module bindings',module:true,source:'import {fetch as location} from "source";export {location};export default ()=>fetch(location)'},
  {name:'module class',module:true,source:'export class A {static{let fetch;fetch()}field=location}'},
  {name:'contextual eval',source:'var fetch;return location+fetch',evalContext:{locals:['location'],global:false}},
  {name:'strict contextual eval',source:'this.#location;super.value;eval("fetch")',evalContext:{strict:true,privateNames:['location'],locals:['fetch'],global:false}},
  {name:'large bundle',source:Array.from({length:2500},(_,i)=>`function f${i}({fetch=()=>location}={}){let window;return ()=>fetch(window)}\n`).join('')}
];
for(const [name,path]of [['Axios','axios/dist/axios.min.js'],['Dexie','dexie/dist/dexie.js']])
  cases.push({name,source:await readFile(new URL('../node_modules/'+path,import.meta.url),'utf8')});
const outcome=(source,options)=>{
  try{return {source:rewrite_source(source,globals,{url:'https://native.test/script.js',resolve:name=>'blob:'+name,...options})};}
  catch(error){return {error:error.name,message:error.message};}
};

test('C++ scope construction preserves complete rewrite output across lexical, Annex B, eval and module cases',async()=>{
  // Capture the existing JS backend before installing native code in this realm.
  const initial=native_css_status();assert.equal(initial.ready,false);
  const comparisons=[];
  for(const entry of cases)for(const directEval of [false,true]){
    const options={module:!!entry.module,directEval,evalContext:entry.evalContext,workerLoaders:true};
    comparisons.push({entry,options,expected:outcome(entry.source,options)});
  }
  assert.equal(await initialize_native_css(await readFile(new URL('../vendor/native/css.wasm',import.meta.url))),true);
  const initialMemory=native_css_status().memory_bytes;
  for(const {entry,options,expected}of comparisons){
    const before=native_css_status().calls.scopes;
    assert.deepEqual(outcome(entry.source,options),expected,entry.name+' directEval='+options.directEval);
    assert.equal(native_css_status().ready,true,native_css_status().failure);
    if(!expected.error)assert.ok(native_css_status().calls.scopes>before,'Native pass was skipped: '+entry.name);
  }
  assert.ok(native_css_status().memory_bytes>initialMemory,'Large scripts must exercise native memory growth');
  const {entry,options,expected}=comparisons[0],before=native_css_status().calls.scopes;
  let callbacks=0;
  assert.ok(native_prepare_css('@import "x.css" supports(display:grid);'+'/*padding*/'.repeat(500),'scope-reentry-',()=>{
    callbacks++;
    assert.deepEqual(outcome(entry.source,options),expected);
    assert.equal(native_css_status().calls.scopes,before,'A CSS callback must use the JS scope fallback');
    return true;
  }));
  assert.equal(callbacks,1);
  assert.deepEqual(outcome(entry.source,options),expected);
  assert.ok(native_css_status().calls.scopes>before,'Native scope construction must resume after the CSS callback');
});
