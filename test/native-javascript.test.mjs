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
import {render_source_edits,create_source_renderer} from '../src/frame/rewrite/source_edits.mjs';
import {worker_loader_imports} from '../src/frame/rewrite/worker_loaders.mjs';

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
    'label:for(var fetch of location){break label}fetch',
    'const o={location,fetch:location,[location]:fetch};o.location;o[location];fetch?.();fetch`tag`;new fetch(location)',
    'class C extends Object {location=location;[location]=fetch;static fetch=location;get location(){return this}method(){return super.location+location}}',
    'var \\u0066etch=()=>location;({fetch=()=>location}=value);fetch ||= ()=>this;location ??= class {};delete location;typeof fetch',
    'label:do{if(location)break label;continue label}while(fetch)\nlocation\n(function(){return this})()',
    'with(location){const o={fetch};with(window)fetch();this;delete location}fetch()',
    'function outer(eval){let {eval:other=()=>eval}=value;return {eval,other}}',
    'function outer(){"use asm";function f(value){value=value|0;return value|0}return f}location',
    'if(location){function eval(){return this}eval()}else{function fetch(){return this}}fetch()'
  ].map(source=>({name:source,source})),
  {name:'module bindings',module:true,source:'import {fetch as location} from "source";export {location};export default ()=>fetch(location)'},
  {name:'module class',module:true,source:'export class A {static{let fetch;fetch()}field=location}'},
  {name:'module syntax and ASI',module:true,source:'import * as ns from "a";export {fetch} from "b";export * as rest from "c";export default location\nimport("d");import.meta.url',resolveNamespace:name=>name==='a'?'blob:namespace-a':null},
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
    const options={module:!!entry.module,directEval,evalContext:entry.evalContext,resolveNamespace:entry.resolveNamespace,workerLoaders:true,authoredSources};
    comparisons.push({entry,options,expected:outcome(entry.source,options)});
  }
  // These switches alter what counts as a reference without changing the AST.
  // Compare their complete output against the JS visitor before installing WASM.
  for(const entry of cases.filter(entry=>entry.source.length<1500))for(const variation of [
    {preserveWith:true},{preserveDirectEval:true},{preserveGlobalScope:true},
    {rewriteThis:false},{dynamicImport:true},{contextName:'runtime',globalName:'virtual',thisName:'mapThis'}
  ]){
    const options={module:!!entry.module,directEval:true,evalContext:entry.evalContext,resolveNamespace:entry.resolveNamespace,...variation};
    comparisons.push({entry,options,expected:outcome(entry.source,options)});
  }
  assert.equal(await initialize_native_css(await readFile(new URL('../vendor/native/css.wasm',import.meta.url))),true);
  const initialMemory=native_css_status().memory_bytes;
  for(const {entry,options,expected}of comparisons){
    const before=native_css_status().calls.scopes;
    const buffers=native_css_status().javascript_buffers;
    assert.deepEqual(outcome(entry.source,options),expected,entry.name+' directEval='+options.directEval);
    assert.equal(native_css_status().ready,true,native_css_status().failure);
    if(!expected.error)assert.ok(native_css_status().calls.scopes>before,'Native pass was skipped: '+entry.name);
    const after=native_css_status().javascript_buffers;
    assert.equal(after.active,0,'Rewrite leaked its source buffer: '+entry.name);
    if(!expected.error&&options.authoredSources){
      assert.equal(after.source_units-buffers.source_units,entry.source.length,'Source was not uploaded exactly once: '+entry.name);
      assert.equal(after.opened-buffers.opened,1,'Scope and renderer must share one source: '+entry.name);
    }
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

test('Retained edit sessions transfer only updates and survive interleaved work and memory growth',async()=>{
  const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url)));
  const source='\ufeffa\ud800bcdefghijklmnopqrstuvwxyz\udfff',script=core.openJavascript(source),edits=[[0,0,'first'],[4,8,'changed'],[source.length,source.length,'last']];
  let uploaded=edits.reduce((sum,edit)=>sum+edit[2].length,0);
  assert.equal(script.append(edits),true);
  const expected=(start=0,end=source.length)=>{
    let output='',offset=start;
    for(const [from,to,text]of edits.filter(([from,to])=>from>=start&&to<=end).sort((a,b)=>a[0]-b[0]||a[1]-b[1]||(a[3]||0)-(b[3]||0))){
      if(from<offset)continue;output+=source.slice(offset,from)+text;offset=to;
    }
    return output+source.slice(offset,end);
  };
  for(let index=0;index<50;index++){
    assert.equal(script.render(0,source.length).value,expected());
    assert.equal(script.render(2,12).value,expected(2,12));
    const edit=[9,9,'insert'+index,index%3-1];edits.push(edit);uploaded+=edit[2].length;
    assert.equal(script.append([edit]),true);
    if(index%4===0){
      const start=4,end=12,text='replacement'+index;
      for(let i=edits.length-1;i>=0;i--)if(edits[i][0]>=start&&edits[i][1]<=end&&edits[i][0]<end&&!(edits[i][0]===start&&edits[i][1]===start))edits.splice(i,1);
      edits.push([start,end,text]);uploaded+=text.length;
      assert.equal(script.replace(start,end,[start,end,text]),true);
    }
    if(index===20){
      // A second plan and CSS may grow/reuse WASM storage while the first
      // plan's source and prior edits remain owned and addressable.
      const other=core.openJavascript('x'.repeat(2_000_000));
      assert.equal(other.append([[0,1,'y'.repeat(3_000_000)]]),true);
      assert.ok(other.render().value.startsWith('y'.repeat(10)));other.close();
      core.prepare('@import "x.css" supports(display:grid);'+'.x{background:url(icon)}'.repeat(1000),'held-',()=>true);
      assert.equal(script.render().value,expected());
    }
  }
  assert.equal(script.replace(0,1,[0,source.length+1,'invalid']),false);
  assert.equal(script.render().value,expected());
  const stats=core.javascript_stats();
  assert.equal(stats.source_units,source.length+2_000_000);
  assert.equal(stats.replacement_units,uploaded+3_000_000);
  assert.equal(stats.active,1);script.close();script.close();
  assert.equal(script.render(),null);assert.equal(script.append([]),false);
  assert.equal(core.javascript_stats().active,0);assert.equal(core.javascript_stats().opened,core.javascript_stats().closed);
});

test('Retained rewrite buffers close on early exceptions and unsupported update fallback',()=>{
  const before=native_css_status().javascript_buffers,error=new Error('registration failed');
  assert.throws(()=>rewrite_source('function example(){return location}',globals,{functionSources:{register(){throw error}}}),value=>value===error);
  const after=native_css_status().javascript_buffers;
  assert.equal(after.active,0);assert.equal(after.opened,before.opened+1);assert.equal(after.closed,before.closed+1);
  const edits=[[0,1,'A']],renderer=create_source_renderer('abc',edits);
  assert.equal(renderer.render(),'Abc');
  let coerced=0;renderer.push([1,2,{toString(){coerced++;return 'B'}}]);
  assert.equal(native_css_status().javascript_buffers.active,0);
  assert.equal(renderer.render(),'ABc');assert.equal(coerced,1);
  renderer.close();renderer.close();assert.throws(()=>renderer.render(),/closed/);
});

test('A resolver can rewrite another script while the outer source remains retained',()=>{
  const source='import {value} from "dependency";export const read=()=>location.href+value;',inner='(function nested(){return location.href})';
  const registry=()=>create_function_sources(new Map(),()=> 'nested_test');
  const before=native_css_status().javascript_buffers;
  const result=rewrite_source(source,globals,{module:true,functionSources:registry(),resolve(){
    assert.equal(native_css_status().javascript_buffers.active,1);
    assert.ok(rewrite_source(inner,globals,{functionSources:registry()}).includes('__ctx__.location'));
    assert.equal(native_css_status().javascript_buffers.active,1);
    return 'blob:nested';
  }});
  assert.ok(result.includes('"blob:nested"'));
  const after=native_css_status().javascript_buffers;
  assert.equal(after.source_units-before.source_units,source.length+inner.length);
  assert.equal(after.opened-before.opened,2);assert.equal(after.active,0);
});

test('Closing a retained renderer from a native callback defers disposal until the call returns',()=>{
  const renderer=create_source_renderer('abc',[[0,1,'A']]);assert.equal(renderer.render(),'Abc');
  assert.equal(native_css_status().javascript_buffers.active,1);
  native_prepare_css('@import "x.css" supports(display:grid);'+'/*padding*/'.repeat(500),'close-',()=>{
    renderer.close();renderer.close();
    assert.equal(native_css_status().javascript_buffers.active,1);return true;
  });
  assert.equal(native_css_status().javascript_buffers.active,0);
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

test('Native rewrite programs prune inert syntax while retaining original reference parents after reentry',async()=>{
  const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url)));
  const source='function local(a){const b=a+1;return b;}const values=[1,2,3].map(x=>x*2);window.location;({fetch,[location]:fetch});with(window){fetch()}';
  const ast=parse(source,{ranges:true,next:true,webcompat:true});
  const tree=core.scopes(ast,new Set(globals),false,false,source,true);
  assert.ok(tree.rewriteCount<tree.nodes.length/2,'Inert expressions should not become JS visitor instructions');
  const collect=()=>{
    const result=[];
    const walk=node=>tree.visitChildren(node,(child,key,parent)=>{
      const siblings=[];tree.children(parent,(value,name)=>siblings.push([value,name]));
      assert.ok(siblings.some(([value,name])=>value===child&&name===key),'Promotion lost the original parent or key');
      result.push([child.start,child.end,key]);walk(child);
    });
    walk(ast);return result;
  };
  const expected=collect();
  assert.equal(expected.length,tree.rewriteCount-1);
  assert.ok(!expected.some(([start,end])=>source.slice(start,end)==='a+1'));
  // Native storage is shared; nested work must not mutate an active program.
  const other='function f(){return location;}\n'.repeat(10000);
  core.scopes(parse(other,{ranges:true}),new Set(globals),false,false,other,true);
  core.prepare('.x{background:url(icon)}'.repeat(10000),'program-reentry-');
  assert.deepEqual(collect(),expected);
});

test('Native AST indexing preserves exact child keys/order and conservative eval candidates',async()=>{
  const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url)));
  const sources=[
    {source:'function eval(){return 1} function f({eval=()=>1}={}){eval("x");eval?.("x");eval.call(null,"x");object.eval("x");(0,eval)("x")}const {eval:other}=object;'},
    {source:'class C {#field;static{let local} get [location](){return this.#field} method(x=()=>location){return x()}}'},
    {source:'import {value as local} from "module" with {type:"json"};export {local as value};export default ()=>local;',module:true},
    {source:'const o={fetch,fetch:location,[location]:fetch,method(){return this},get value(){return location}};label:for(const value of items){if(value)continue label;break label}'},
    {source:'function \\u0065val(){return 1} with(object){eval("x")} try{throw 1}catch({eval}){eval("x")}'},
    {source:'class Loader {load(manager,url,loaded,failed){const options=manager.getConfig().getOptionsLiteral();try{options.policy&&(url=options.policy(url)),importScripts(url),loaded()}catch(error){failed(error)}}}function load(url){return new Promise(loaded=>{if("document" in self){throw new Error("Wrong transport")}else self.moduleURL=url,importScripts(url),loaded()});}'},
    {source:await readFile(new URL('../node_modules/axios/dist/axios.min.js',import.meta.url),'utf8')}
  ];
  for(const {source,module=false}of sources){
    const ast=parse(source,{module,ranges:true,next:true,webcompat:true});
    Object.setPrototypeOf(ast,{inheritedChild:{type:'Identifier',name:'eval',start:0,end:0}});
    const tree=core.scopes(ast,new Set(globals),module,false,source,true);
    const prepared=[],calls=[],workers=[];
    for(const node of tree.nodes.slice(1)){
      assert.equal(tree.nodes[tree.index(node)],node);
      const expected=[];
      for(const [key,value]of Object.entries(node)){
        if(key==='parent'||key==='path')continue;
        if(Array.isArray(value)){for(const child of value)if(child?.type)expected.push([child,key]);}
        else if(value?.type)expected.push([value,key]);
      }
      const actual=[];tree.children(node,(child,key)=>actual.push([child,key]));
      assert.equal(actual.length,expected.length);
      for(let i=0;i<expected.length;i++){assert.equal(actual[i][0],expected[i][0]);assert.equal(actual[i][1],expected[i][1]);}
      if(node.type==='FunctionDeclaration'&&node.id?.name==='eval'||node.type==='Property'&&node.shorthand&&node.value.type==='AssignmentPattern'&&node.value.left.type==='Identifier'&&node.value.left.name==='eval')prepared.push(node);
      if(node.type==='CallExpression'&&!node.optional&&node.callee.type==='Identifier'&&node.callee.name==='eval')calls.push(node);
      if(node.type==='MethodDefinition'||node.type==='NewExpression'&&node.callee.type==='Identifier'&&node.callee.name==='Promise')workers.push(node);
    }
    assert.deepEqual([...tree.prepareNodes].map(id=>tree.nodes[id]),prepared);
    assert.deepEqual([...tree.evalNodes].map(id=>tree.nodes[id]),calls);
    assert.deepEqual([...tree.workerNodes].map(id=>tree.nodes[id]),workers);
    assert.deepEqual(worker_loader_imports(ast,tree),worker_loader_imports(ast));
    const first=[];tree.children(ast,(child,key)=>first.push([child,key]));
    // Other native operations may grow and overwrite the WASM scratch arrays.
    core.prepare('.x{background:url(icon)}'.repeat(10000),'indexed-');
    const after=[];tree.children(ast,(child,key)=>after.push([child,key]));
    assert.deepEqual(after,first);
    assert.equal(tree.nodes[tree.index(ast)],ast);
    assert.equal(tree.index({type:'Identifier',name:'eval'}),undefined);
  }
});

const expected_eval=(runtime,callee,args,metadata,spread=false)=>'('+runtime+'.__eval_select__('+callee+',()=>eval)?eval('+(spread?'...':'')+runtime+'.__eval_prepare__(['+args+'],'+metadata+')):'+runtime+'.__eval_custom__()('+args+'))';
test('C++ eval generation borrows argument spans, preserves UTF-16/spread and grows owned storage safely',async()=>{
  const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url))),initial=core.memory_bytes();
  for(const [source,spread]of [['eval()',false],['eval(...values)',true],['eval("😀\ud800")',false],['eval("'+'x'.repeat(1_000_000)+'")',false]]){
    const node=parse(source,{ranges:true,next:true}).body[0].expression;
    const range=node.arguments.length?[node.arguments[0].start,node.arguments.at(-1).end]:undefined;
    const runtime='世界',callee='[世界.eval,undefined]',metadata=JSON.stringify({value:'雪😀\udfff',spread});
    const script=core.openJavascript(source),before=core.javascript_stats();
    assert.equal(script.eval(node.start,node.end,range,runtime,callee,metadata,spread),true);
    assert.equal(script.render().value,expected_eval(runtime,callee,range?source.slice(...range):'',metadata,spread));
    const after=core.javascript_stats();
    assert.equal(after.replacement_units-before.replacement_units,runtime.length+callee.length+metadata.length);
    assert.equal(after.generated_evals-before.generated_evals,1);
    script.close();assert.equal(core.javascript_stats().active,0);
  }
  assert.ok(core.memory_bytes()>initial);
});

test('Native eval recipes recover nested and sibling edits after losing native results',async()=>{
  for(const mode of ['render-failure','unsupported-update']){
    const core=await create_css_bridge(await readFile(new URL('../vendor/native/css.wasm',import.meta.url)));
    const source='eval(eval(location.href)) + eval("other")',expression=parse(source,{ranges:true,next:true}).body[0].expression;
    const outer=expression.left,inner=outer.arguments[0],other=expression.right;
    const initial=[inner.arguments[0].object.start,inner.arguments[0].object.end,'ctx.location'];
    const edits=[initial],expected=[initial],raw=core.openJavascript(source);
    const renderer=create_source_renderer(source,edits,{append:raw.append,replace:raw.replace,eval:raw.eval,
      render(){return null},close(){raw.close();const overwrite=core.openJavascript('Z'.repeat(500_000));overwrite.close();}},true);
    const replace=(edits,start,end,text)=>{for(let i=edits.length-1;i>=0;i--)if(edits[i][0]>=start&&edits[i][1]<=end&&edits[i][0]<end&&!(edits[i][0]===start&&edits[i][1]===start))edits.splice(i,1);edits.push([start,end,text]);};
    const render=(edits,start=0,end=source.length)=>{
      let text='',offset=start;
      for(const [from,to,value]of edits.filter(([from,to])=>from>=start&&to<=end).sort((a,b)=>a[0]-b[0]||a[1]-b[1]||(a[3]||0)-(b[3]||0))){if(from<offset)continue;text+=source.slice(offset,from)+value;offset=to;}
      return text+source.slice(offset,end);
    };
    let reads=0;
    for(const node of [other,inner,outer]){
      const range=[node.arguments[0].start,node.arguments.at(-1).end],metadata=JSON.stringify({start:node.start});
      replace(expected,node.start,node.end,expected_eval('ctx','[ctx.eval,undefined]',render(expected,...range),metadata));
      const args=renderer.argument(range);
      renderer.replaceEval(node.start,node.end,args,'ctx','[ctx.eval,undefined]',()=>{reads++;return metadata},false);
    }
    assert.equal(core.javascript_stats().generated_evals,3);
    assert.ok(edits.some(edit=>typeof edit[2]==='object'),'Native replacements should not be materialized in JS');
    let coerced=0;renderer.push([source.length,source.length,mode==='unsupported-update'?{toString(){coerced++;return ';'}}:';']);
    assert.equal(renderer.render(),render(expected)+';');assert.equal(reads,3);
    if(mode==='unsupported-update')assert.equal(coerced,1);
    assert.equal(core.javascript_stats().active,0);renderer.close();
  }
});

test('JS eval fallback preserves argument, callee and metadata coercion order',()=>{
  const source='eval(value)',trace=[],node=parse(source,{ranges:true}).body[0].expression,argument=node.arguments[0];
  const renderer=create_source_renderer(source,[[argument.start,argument.end,{toString(){trace.push('args');return 'value'}}]],{append:()=>false,close(){}},true);
  const args=renderer.argument([argument.start,argument.end]);trace.push('callee');
  renderer.replaceEval(node.start,node.end,args,'ctx','[ctx.eval,undefined]',()=>{trace.push('metadata');return '{}'},false);
  assert.deepEqual(trace,['args','callee','metadata']);
  assert.equal(renderer.render(),expected_eval('ctx','[ctx.eval,undefined]','value','{}'));renderer.close();
});
