// Browser benchmarks for actual rewrite_source calls, including AST/string
// conversion, source registries and output consumption. No page code executes.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpus,platform,release} from 'node:os';
import webpack from 'webpack';
import {chromium,firefox} from 'playwright-core';
import {summarize} from './native-javascript-summary.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),out=resolve(root,'.temp/native-javascript-runtime');
await mkdir(out,{recursive:true});
const operations=(process.env.NATIVE_JS_BENCH_OPERATIONS||'rewrite,marker-assembly,source-upload').split(',');
if(!operations.length||operations.some(value=>!['rewrite','marker-assembly','source-upload'].includes(value)))throw new Error('Invalid benchmark operations');
const targetBatchMs=Number(process.env.NATIVE_JS_BENCH_BATCH_MS||200);
if(!Number.isFinite(targetBatchMs)||targetBatchMs<50||targetBatchMs>2000)throw new Error('Invalid benchmark batch duration');
const previousRevision=process.env.NATIVE_JS_BENCH_PREVIOUS||'350f517',currentRevision=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const previousFiles=['src/frame/rewrite/javascript.mjs','src/frame/rewrite/source_edits.mjs','src/frame/rewrite/worker_loaders.mjs','src/native/css.mjs','src/native/css_bridge.mjs','src/native/scope_bridge.mjs'];
const replacements=new Map(),snapshots={};
const hash=value=>createHash('sha256').update(value).digest('hex');
for(const [index,name]of previousFiles.entries()){
  const original=resolve(root,name),target=resolve(out,'previous-'+index+'.mjs');
  let bytes;
  try{bytes=execFileSync('git',['show',previousRevision+':'+name],{cwd:root,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});}
  catch(error){if(name==='src/frame/rewrite/source_edits.mjs'&&previousRevision==='345d298')continue;throw error;}
  snapshots[name]=hash(bytes);
  // Keep unchanged dependencies in the working checkout; redirect the changed
  // historical modules above through webpack's normal resolution hook.
  const source=bytes.toString().replace(/from (["'])(\.\.?\/[^"']+)\1/g,(_,quote,path)=>'from '+JSON.stringify(resolve(dirname(original),path)));
  await writeFile(target,source);replacements.set(original,target);
}
const binaries={previous:execFileSync('git',['show',previousRevision+':vendor/native/css.wasm'],{cwd:root,maxBuffer:16*1024*1024}),current:await readFile(resolve(root,'vendor/native/css.wasm'))};
const bundles={};
for(const name of ['js','previous','current']){
  const entry=`export {rewrite_source} from ${JSON.stringify(resolve(root,'src/frame/rewrite/javascript.mjs'))};
export {create_function_sources,function_source_entries} from ${JSON.stringify(resolve(root,'src/frame/rewrite/function_sources.mjs'))};
export {parse} from ${JSON.stringify(resolve(root,'src/frame/javascript_parser.mjs'))};
export {initialize_native_css,native_css_status,native_javascript_script} from ${JSON.stringify(resolve(root,'src/native/css.mjs'))};
${name==='previous'?'':`export {render_source_edits} from ${JSON.stringify(resolve(root,'src/frame/rewrite/source_edits.mjs'))};`}`;
  const path=resolve(out,name+'.mjs');await writeFile(path,entry);
  await new Promise((yes,no)=>{
    const compiler=webpack({mode:'production',target:'web',entry:path,
      output:{path:out,filename:name+'.js',library:{name:'REWRITE_'+name,type:'var'}},
      plugins:name==='previous'?[new webpack.NormalModuleReplacementPlugin(/\.mjs$/,resource=>{
        const replacement=replacements.get(resolve(resource.context,resource.request));if(replacement)resource.request=replacement;
      })]:[]});
    compiler.run((error,stats)=>compiler.close(closeError=>error||closeError||stats.hasErrors()?no(error||closeError||new Error(stats.toString({all:false,errors:true}))):yes()));
  });
  bundles[name]=await readFile(resolve(out,name+'.js'));
}
const inputs=[];
for(const [id,path,module]of [
  ['axios-min','axios/dist/axios.min.js',false],['dexie-min','dexie/dist/dexie.min.js',false],
  ['dexie-debug','dexie/dist/dexie.js',false],['acorn-module','acorn/dist/acorn.mjs',true]
])inputs.push({id,kind:'library',path,module,source:await readFile(resolve(root,'node_modules',path),'utf8')});
inputs.push({id:'small-handler',kind:'synthetic',source:'document.querySelector("#run").onclick=()=>fetch("/api").then(r=>r.json());'},
  {id:'dense-globals',kind:'synthetic',source:Array.from({length:250},(_,i)=>`function f${i}(value=location.href){return fetch(value).then(()=>document.title+window.location.href)}\n`).join('')},
  {id:'local-bindings',kind:'synthetic',source:Array.from({length:250},(_,i)=>`function f${i}(value=1){let result=value;for(let index=0;index<20;index++)result+=index;return ()=>result}\n`).join('')},
  {id:'direct-eval',kind:'synthetic',source:Array.from({length:24},(_,i)=>`function f${i}(value){return eval(eval("'value+location.href'"))}\n`).join('')},
  // Development bundles commonly wrap module source in eval(string). Keep this
  // synthetic: it measures large retained arguments, not a real webpack bundle.
  {id:'large-eval',kind:'synthetic',source:Array.from({length:16},(_,i)=>`function module${i}(){return eval(eval(${JSON.stringify('function run(value){return location.href+value}\n'.repeat(192))}))}\n`).join('')});
const payload=JSON.stringify({inputs,binaries:Object.fromEntries(Object.entries(binaries).map(([key,value])=>[key,value.toString('base64')]))}).replaceAll('<','\\u003c');
const code=String.raw`
const {inputs,binaries}=PAYLOAD,apis={js:REWRITE_js,previous:REWRITE_previous,current:REWRITE_current};
const targetBatchMs=TARGET_BATCH_MS;
const initializationMs={};
for(const name of ['previous','current']){
  const bytes=Uint8Array.from(atob(binaries[name]),value=>value.charCodeAt(0)),start=performance.now();
  if(!await apis[name].initialize_native_css(bytes))throw new Error('Initialization failed: '+name);
  initializationMs[name]=performance.now()-start;
}
if(apis.js.native_css_status().ready)throw new Error('JS baseline initialized native code');
const globals=['fetch','location','document','window','globalThis','self','navigator','XMLHttpRequest','Worker','WebSocket','URL','Request','Response','eval','Object','Reflect','Function','Promise','importScripts'];
const encoder=new TextEncoder();let sink=0;
const inputSha256=[];
for(const input of inputs)inputSha256.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(input.source))),value=>value.toString(16).padStart(2,'0')).join(''));
const results=[],median=values=>{const v=[...values].sort((a,b)=>a-b),m=v.length>>1;return v.length%2?v[m]:(v[m-1]+v[m])/2;};
for(let inputIndex=0;inputIndex<inputs.length;inputIndex++){
  const input=inputs[inputIndex],options={module:!!input.module,directEval:true,workerLoaders:true,url:'https://bench.test/'+input.id+'.js',sourceURL:'https://bench.test/'+input.id+'.js',resolve:value=>'blob:bench/'+value};
  const ast=apis.js.parse(input.source,{module:!!input.module,ranges:true,webcompat:true,next:true});
  const entries=apis.js.function_source_entries(ast,input.source);
  const edits=entries.map(({offset},index)=>[offset,offset,'/*sandstone-source:benchmark_1_'+index+'*/']);
  for(const operation of OPERATIONS){
    if(operation==='marker-assembly'&&!edits.length)continue;
    if(operation==='source-upload'&&input.kind!=='library'&&input.id!=='large-eval')continue;
    const names=operation==='rewrite'?['js','previous','current']:operation==='source-upload'?['previous','current']:['js','current'];
    const functions=names.map(name=>operation==='rewrite'?()=>apis[name].rewrite_source(input.source,globals,{...options,functionSources:apis[name].create_function_sources(new Map(),()=> 'benchmark')}):operation==='source-upload'?()=>{
      const script=apis[name].native_javascript_script(input.source);if(!script)throw new Error('Source upload fell back');script.close();return input.source;
    }:()=>apis[name].render_source_edits(input.source,edits));
    const expected=functions[0]();
    let bufferProbe,previousBufferProbe;
    for(let i=0;i<functions.length;i++){
      const before=names[i]!=='js'?apis[names[i]].native_css_status().javascript_buffers:null;
      const textBefore=names[i]==='current'?apis.current.native_css_status().text_uploads:null;
      if(functions[i]()!==expected)throw new Error('Output parity failed: '+input.id+' '+operation);
      if(before){
        const after=apis[names[i]].native_css_status().javascript_buffers;
        const probe={sourceUnits:after.source_units-before.source_units,replacementUnits:after.replacement_units-before.replacement_units,renders:after.renders-before.renders,opened:after.opened-before.opened,closed:after.closed-before.closed,generatedEvals:(after.generated_evals||0)-(before.generated_evals||0),generatedUnits:(after.generated_units||0)-(before.generated_units||0)};
        if(after.active!==0||probe.sourceUnits!==input.source.length||probe.opened!==1||probe.closed!==1)throw new Error('Source upload/lifetime regression: '+input.id+' '+operation+' '+names[i]);
        if(names[i]==='current'){
          bufferProbe=probe;
          if(textBefore){
            const textAfter=apis.current.native_css_status().text_uploads,ascii=input.source.length>=textBefore.minimum_units&&!/[^\x00-\x7f]/.test(input.source);
            probe.asciiUploads=textAfter.ascii-textBefore.ascii;probe.utf16Uploads=textAfter.utf16-textBefore.utf16;
            if(probe.asciiUploads!==+ascii||probe.utf16Uploads!==+!ascii)throw new Error('Unexpected text-upload backend '+input.id+' '+operation);
          }
          if(operation==='rewrite'&&input.id.endsWith('eval')&&!(probe.generatedEvals>0))throw new Error('Native eval generation skipped');
        }else previousBufferProbe=probe;
      }
    }
    const outputBytes=encoder.encode(expected).length;
    const batch=(run,count)=>{const start=performance.now();for(let i=0;i<count;i++){const value=run();sink=(sink+encoder.encode(value).length)|0;}return performance.now()-start;};
    const counts=[],samples=functions.map(()=>[]);
    for(let variant=0;variant<functions.length;variant++){
      for(let i=0;i<15;i++)batch(functions[variant],1);
      let count=1,elapsed;
      do{elapsed=batch(functions[variant],count);if(elapsed<targetBatchMs)count*=2;}while(elapsed<targetBatchMs&&count<4096);
      counts.push(Math.max(1,Math.min(4096,Math.round(count*targetBatchMs/Math.max(elapsed,.01)))));
    }
    for(let round=0;round<7;round++)for(let step=0;step<functions.length;step++){
      const variant=(round+step+inputIndex+TRIAL)%functions.length;
      samples[variant].push(batch(functions[variant],counts[variant])/counts[variant]);
    }
    const timing=Object.fromEntries(names.map((name,index)=>[name,{medianMs:median(samples[index]),samplesMs:samples[index],iterationsPerSample:counts[index]}]));
    results.push({id:input.id,kind:input.kind,operation,units:input.source.length,sourceEntries:entries.length,edits:operation==='marker-assembly'?edits.length:undefined,outputBytes,bufferProbe,previousBufferProbe,timing});
    const previous=timing.previous||timing.js;
    console.log(input.id+' '+operation+': '+(previous.medianMs/timing.current.medianMs).toFixed(2)+'x versus '+(timing.previous?'previous':'JS')+(timing.js?'; JS '+(timing.js.medianMs/timing.current.medianMs).toFixed(2)+'x':''));
    if(!apis.current.native_css_status().ready||!apis.previous.native_css_status().ready)throw new Error('A native backend silently fell back');
  }
}
const status=Object.fromEntries(Object.entries(apis).map(([name,api])=>[name,api.native_css_status()]));
if(OPERATIONS.includes('rewrite'))for(const operation of ['scopes','astIndex','sourceEntries','javascript','javascriptEval'])if(!(status.current.calls[operation]>0))throw new Error('Missing native operation '+operation);
globalThis.result={results,sink,status,initializationMs,inputSha256};
`;
const scripts=Object.values(bundles).map(value=>'<script src="data:text/javascript;base64,'+value.toString('base64')+'"></script>').join('');
const trials=Number(process.env.NATIVE_JS_BENCH_TRIALS||2);
if(!Number.isInteger(trials)||trials<1||trials>10)throw new Error('Invalid trial count');
const report={date:new Date().toISOString(),cpu:cpus()[0]?.model,os:platform()+' '+release(),node:process.version,
  previousRevision,currentRevision,previousSnapshots:snapshots,binarySha256:Object.fromEntries(Object.entries(binaries).map(([key,value])=>[key,hash(value)])),
  bundleSha256:Object.fromEntries(Object.entries(bundles).map(([key,value])=>[key,hash(value)])),lockfileSha256:hash(await readFile(resolve(root,'package-lock.json'))),
  method:{productionMinification:true,operations,outputParity:'full string equality before timing',outputConsumption:'UTF-8 encoding inside each timed iteration',samples:7,targetBatchMs,warmupCalls:15,order:'rotated per sample, input and trial',independentBrowserLaunches:trials,aggregation:'geometric mean of within-trial median ratios; time columns are medians of trial medians'},
  inputs:inputs.map(({source,...input})=>({...input,sha256:hash(source),units:source.length})),browsers:{}};
for(const [name,engine]of Object.entries({firefox,chromium})){
  report.browsers[name]={trials:[]};
  for(let trial=0;trial<trials;trial++){
    const pagePath=resolve(out,'benchmark.html');
    await writeFile(pagePath,'<!doctype html><meta charset="utf-8">'+scripts+'<script type="module">try{'+code.replace('TRIAL',()=>String(trial)).replace('PAYLOAD',()=>payload).replaceAll('OPERATIONS',()=>JSON.stringify(operations)).replace('TARGET_BATCH_MS',()=>String(targetBatchMs))+'}catch(error){globalThis.failure=error.stack||String(error)}</script>');
    const browser=await engine.launch({headless:true});
    try{
      const page=await browser.newPage();page.on('console',message=>console.log(name+' #'+(trial+1)+': '+message.text()));
      const pageFailure=new Promise((_,reject)=>page.once('pageerror',reject));
      await page.goto(pathToFileURL(pagePath).href,{waitUntil:'commit'});
      await Promise.race([page.waitForFunction(()=>globalThis.result||globalThis.failure,null,{timeout:300000}),pageFailure]);
      const failure=await page.evaluate(()=>globalThis.failure);if(failure)throw new Error(failure);
      const result=await page.evaluate(()=>globalThis.result);
      if(result.inputSha256.some((value,index)=>value!==report.inputs[index].sha256))throw new Error('Embedded source hash mismatch');
      report.browsers[name].version=browser.version();report.browsers[name].trials.push(result);
    }finally{await browser.close();}
    await writeFile(resolve(out,'results.json'),JSON.stringify(report,null,2)+'\n');
  }
}
report.summary=summarize(report);
await writeFile(resolve(out,'results.json'),JSON.stringify(report,null,2)+'\n');
console.log('Saved '+resolve(out,'results.json'));
