// Cold-process comparisons for bundles too large for the browser benchmark's
// repeated warmup batches. Pass a local source file; this tool never downloads it.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {cpus,platform,release} from 'node:os';
import {create_function_sources} from '../src/frame/rewrite/function_sources.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const out=resolve(root,'.temp/large-javascript-runtime');
const files=['src/frame/rewrite/javascript.mjs','src/frame/rewrite/source_edits.mjs','src/frame/rewrite/worker_loaders.mjs','src/native/css.mjs','src/native/css_bridge.mjs','src/native/scope_bridge.mjs'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});
const globals=['fetch','location','document','window','globalThis','self','navigator','XMLHttpRequest','Worker','WebSocket','URL','Request','Response','eval','Object','Reflect','Function','Promise','importScripts'];

if(process.argv[2]==='--worker'){
  const [variant,path]=process.argv.slice(3);
  const module=index=>pathToFileURL(variant==='previous'?resolve(out,'previous-'+index+'.mjs'):resolve(root,files[index])).href;
  const {rewrite_source}=await import(module(0));
  const {initialize_native_css,native_css_status}=await import(module(3));
  const source=await readFile(path,'utf8');
  assert.equal(await initialize_native_css(await readFile(resolve(out,variant+'.wasm'))),true);
  const start=performance.now();
  const output=rewrite_source(source,globals,{directEval:true,workerLoaders:true,url:'https://benchmark.test/large.js',functionSources:create_function_sources(new Map(),()=> 'benchmark')});
  const outputSha256=hash(output); // Include UTF-8 consumption in the timed work.
  const ms=performance.now()-start,status=native_css_status();
  assert.ok(status.ready&&status.calls.scopes>0&&status.calls.astIndex>0&&status.calls.javascript>0);
  assert.equal(status.javascript_buffers.active,0);
  console.log(JSON.stringify({variant,ms,sourceUnits:source.length,outputUnits:output.length,sourceSha256:hash(source),outputSha256,memory:process.memoryUsage(),status}));
}else{
  if(!process.argv[2])throw new Error('Usage: node bench/large-javascript-runtime.mjs <source-file> [previous-revision]');
  const path=resolve(process.argv[2]),previousRevision=process.argv[3]||'73468bf';
  const source=await readFile(path);await mkdir(out,{recursive:true});
  const targets=new Map(files.map((file,index)=>[resolve(root,file),resolve(out,'previous-'+index+'.mjs')]));
  const snapshots={previous:{},current:{}};
  for(const file of files){
    const original=resolve(root,file),old=git(['show',previousRevision+':'+file]);
    snapshots.previous[file]=hash(old);snapshots.current[file]=hash(await readFile(original));
    const staged=old.replace(/from (["'])(\.\.?\/[^"']+)\1/g,(_,quote,path)=>'from '+JSON.stringify(pathToFileURL(targets.get(resolve(dirname(original),path))||resolve(dirname(original),path)).href));
    await writeFile(targets.get(original),staged);
  }
  const binaries={previous:execFileSync('git',['show',previousRevision+':vendor/native/css.wasm'],{cwd:root,windowsHide:true,maxBuffer:16*1024*1024}),current:await readFile(resolve(root,'vendor/native/css.wasm'))};
  for(const [variant,bytes]of Object.entries(binaries))await writeFile(resolve(out,variant+'.wasm'),bytes);
  const report={date:new Date().toISOString(),node:process.version,cpu:cpus()[0]?.model,os:platform()+' '+release(),previousRevision,currentRevision:git(['rev-parse','HEAD']).trim(),source:{file:path,sha256:hash(source),bytes:source.length},snapshots,binarySha256:Object.fromEntries(Object.entries(binaries).map(([name,bytes])=>[name,hash(bytes)])),method:{freshProcessesPerVariant:2,warmups:0,rewritesPerProcess:1,order:'previous/current then current/previous',timing:'complete rewrite and UTF-8 output hashing; excludes imports, file reads and native initialization',memory:'process and WASM snapshots after rewriting; not peak memory'},results:[]};
  for(const order of [['previous','current'],['current','previous']])for(const variant of order){
    const result=JSON.parse(execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--worker',variant,path],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024}));
    assert.equal(result.sourceSha256,report.source.sha256);
    if(report.results.length){assert.equal(result.outputSha256,report.results[0].outputSha256);assert.equal(result.sourceSha256,report.results[0].sourceSha256);}
    report.results.push(result);await writeFile(resolve(out,'results.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({variant,ms:result.ms,outputSha256:result.outputSha256}));
  }
  console.log('Saved '+resolve(out,'results.json'));
}
