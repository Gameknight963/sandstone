import {create_css_bridge} from './css_bridge.mjs';

const minimum_units=4096;
const minimum_resources=64;
let bridge,initializing,busy=false,failure,pending_closes=[];
const calls={scan:0,prepare:0,restore:0,restoreParts:0,apply:0,srcset:0,applySrcset:0,scopes:0,astIndex:0,sourceEntries:0,javascript:0,javascriptEval:0,javascriptBegin:0,javascriptUpdate:0,javascriptClose:0};
export const native_css_status=()=>({ready:!!bridge,busy,failure,memory_bytes:bridge?.memory_bytes()||0,calls:{...calls},javascript_buffers:bridge?.javascript_stats(),text_uploads:bridge?.text_stats(),minimum_units,minimum_resources});
export const native_css_ready=()=>initializing||Promise.resolve(false);
export function initialize_native_css(bytes){
  if(initializing)return initializing;
  initializing=(async()=>{
    try{bridge=await create_css_bridge(bytes);return true;}
    catch(error){failure=String(error);return false;}
  })();
  return initializing;
}
function use(operation,length,run){
  return length<minimum_units?null:use_core(operation,run);
}
function use_core(operation,run){
  if(!bridge||busy)return null;
  const current=bridge;busy=true;
  try{const result=run(current);calls[operation]++;return result;}
  catch(error){
    // A thrown supports callback must propagate once, not be retried in JS.
    // Discard an unwound native instance; all later calls retain the JS path.
    const callback=current.callback_error();bridge=null;
    if(callback){failure='CSS supports callback threw';throw callback.error;}
    failure=String(error);
    return null;
  }finally{
    busy=false;
    if(pending_closes.length){
      const closing=pending_closes;pending_closes=[];
      for(const close of closing)close();
    }
  }
}
export function native_css_references(source){
  return typeof source==='string'?use('scan',source.length,core=>core.scan(source)):null;
}
export function native_prepare_css(source,prefix,supports){
  return typeof prefix==='string'?use('prepare',source.length,core=>core.prepare(source,prefix,supports)):null;
}
function string_markers(markers){
  if(!(markers instanceof Map))return false;
  for(const [key,value]of markers)if(typeof key!=='string'||typeof value!=='string')return false;
  return true;
}
export function native_restore_css(source,markers,edits_only,prefixes){
  if(!bridge||busy||typeof source!=='string'||source.length<minimum_units||!string_markers(markers))return null;
  return use('restore',source.length,core=>core.restoreWithPrefixes(source,markers,edits_only,prefixes));
}
export function native_restore_css_parts(parts,markers,prefixes){
  if(!bridge||busy||!Array.isArray(parts)||!parts.every(part=>typeof part==='string')||!string_markers(markers))return null;
  return use('restoreParts',parts.reduce((sum,part)=>sum+part.length,0),core=>core.restoreParts(parts,markers,prefixes));
}
export function native_apply_css(source,references,values){
  if(!bridge||busy||source.length<minimum_units||references.length<minimum_resources||!values.every(value=>typeof value==='string'))return null;
  return use('apply',source.length,core=>core.apply(source,values,references.map(reference=>!!reference.supported)));
}
export function native_srcset_urls(source){return use('srcset',source.length,core=>core.srcset(source));}
function managed_script(script,owner){
  let closed=false;
  const run=(operation,callback)=>!closed&&bridge===owner?use_core(operation,()=>callback(script)):null;
  return {append:edits=>run('javascriptUpdate',script=>script.append(edits)),
    replace:(start,end,edit)=>run('javascriptUpdate',script=>script.replace(start,end,edit)),
    eval:(...args)=>run('javascriptEval',script=>script.eval(...args)),
    render:(start,end)=>run('javascript',script=>script.render(start,end)),
    close(){
      if(closed)return;closed=true;
      const dispose=()=>{if(bridge===owner)use_core('javascriptClose',()=>script.close());};
      if(busy)pending_closes.push(dispose);else dispose();
    }};
}
export function native_javascript_scopes(ast,names,module,strict,source,sources,retain=false){
  const owner=bridge,result=use_core('scopes',core=>core.scopes(ast,names,module,strict,source,sources,retain));
  if(result&&sources)calls.sourceEntries++;
  if(result?.children)calls.astIndex++;
  if(result?.script)result.script=managed_script(result.script,owner);
  return result;
}
export function native_javascript_script(source){
  const owner=bridge,script=use_core('javascriptBegin',core=>core.openJavascript(source));
  return script?managed_script(script,owner):null;
}
export function native_render_javascript(source,edits,start,end){
  return use_core('javascript',core=>core.renderJavascript(source,edits,start,end));
}
export function native_rewrite_srcset(source,values){
  if(!bridge||busy||values.length<minimum_resources||!values.every(value=>typeof value==='string'))return null;
  return use('applySrcset',source.length,core=>core.applySrcset(source,values));
}
