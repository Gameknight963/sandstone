import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {rewrite_source} from '../src/frame/rewrite/javascript.mjs';
import {initialize_native_css,native_css_status,native_prepare_css} from '../src/native/css.mjs';
import {blockFunctionCases,globalBlockFunctionCases} from './javascript-block-functions-cases.mjs';
import {globalFunctionCases} from './javascript-global-functions-cases.mjs';
import {directEvalCases} from './direct-eval-cases.mjs';
import {create_function_sources,function_source_entries} from '../src/frame/rewrite/function_sources.mjs';
import {parse} from '../src/frame/javascript_parser.mjs';
import {create_css_bridge} from '../src/native/css_bridge.mjs';
import {render_source_edits} from '../src/frame/rewrite/source_edits.mjs';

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
  try{return {source:rewrite_source(source,globals,{url:'https://native.test/script.js',resolve:name=>'blob:'+name,...options,
    functionSources:options.authoredSources?create_function_sources(new Map(),()=> 'native_test'):undefined})};}
  catch(error){return {error:error.name,message:error.message};}
};

test('C++ rewriting preserves scopes, function identity ranges and full/nested source edits',async()=>{
  // Capture the existing JS backend before installing native code in this realm.
  const initial=native_css_status();assert.equal(initial.ready,false);
  const comparisons=[];
  for(const entry of cases)for(const directEval of [false,true])for(const authoredSources of [false,true]){
    const options={module:!!entry.module,directEval,evalContext:entry.evalContext,workerLoaders:true,authoredSources};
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
  assert.ok(native_css_status().calls.sourceEntries>0);assert.ok(native_css_status().calls.javascript>0);
});

test('C++ edit assembly preserves stable priorities, overlapping ranges, UTF-16 and caller-owned edits',async()=>{
  const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url)));
  let state=0x53a976;
  const next=limit=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%limit;};
  const source='\ufeffα\ud800雪\udfff😀'+ '0123456789'.repeat(25);
  for(let i=0;i<1000;i++){
    const edits=Array.from({length:next(35)},()=>{
      const start=next(source.length+1),end=start+next(source.length-start+1);
      return [start,end,['','x','\ud800','\udfff','😀','\ufeff'][next(6)],next(5)-2];
    });
    if(i%3===0)edits.push([0,0,'first'],[0,0,'priority',-1],[0,0,'last'],[source.length,source.length,'end']);
    const before=structuredClone(edits);
    let start=next(source.length+1),end=start+next(source.length-start+1);
    // A separate JS reference keeps working even when the application backend
    // was initialized by the preceding test in this process.
    const expected=(start,end)=>{
      let text='',offset=start;
      for(const [from,to,value]of edits.filter(([from,to])=>from>=start&&to<=end).sort((a,b)=>a[0]-b[0]||a[1]-b[1]||(a[3]||0)-(b[3]||0))){
        if(from<offset)continue;text+=source.slice(offset,from)+value;offset=to;
      }
      return text+source.slice(offset,end);
    };
    assert.equal(core.renderJavascript(source,edits,start,end).value,expected(start,end));
    assert.equal(core.renderJavascript(source,edits,0,source.length).value,expected(0,source.length));
    assert.equal(render_source_edits(source,edits,[start,end]),expected(start,end));
    assert.deepEqual(edits,before);
  }
  const large='x'.repeat(2_000_000),edits=[[0,large.length,'\ud800'+'z'.repeat(3_000_000)+'\udfff']];
  const result=core.renderJavascript(large,edits,0,large.length).value;
  assert.equal(result,edits[0][2]);
  core.prepare('a{background:url(image)}','test-');assert.equal(result,edits[0][2]);
  let coerced=0;
  assert.equal(render_source_edits('abc',[[0,1,{toString(){coerced++;return 'X'}}]]),'Xbc');
  assert.equal(coerced,1);
  assert.equal(core.renderJavascript('abc',[[0,4,'invalid']],0,3),null);
});

test('C++ function source discovery retains static method trivia and exact marker positions',async()=>{
  const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url)));
  const trivia=['',' ','\t\v\f\r\n','\u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff','/* one */ // two\n /* three */'];
  for(const gap of trivia){
    const source='class C {static '+gap+'get value(){return location} static '+gap+'["method"](a=()=>1){return a()} static(){return 2} #method(){} static field=()=>location} const o={get x(){return 1},set x(value){},*["x"](){yield 1},f:function(){},arrow:()=>1};';
    const ast=parse(source,{ranges:true,next:true,webcompat:true});
    assert.deepEqual(core.scopes(ast,new Set(),false,false,source,true).sourceEntries,function_source_entries(ast,source));
  }
});
