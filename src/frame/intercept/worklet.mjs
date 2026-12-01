import {ctx,convert_url} from '../context.mjs';
import * as network from '../network.mjs';
import {ModuleLoader,validate_module_response} from '../modules.mjs';
import {compile_worker_cycles} from '../worker_module_compiler.mjs';
import {rewrite_worklet_module} from '../worklet_modules.mjs';
import {document_referrer_policy} from './document.mjs';
import {document_states} from '../document_identity.mjs';
import namespace_source from '../module_namespace.mjs?worklet-source';
import context_source from '../worklet_context.mjs?worklet-source';

const worklets=document_states('worklet-loaders');
const add=globalThis.Worklet?.prototype.addModule;
let context_url;
const blob=(source,type,original)=>network.create_blob_url(new Blob([source],{type}),original);
function context_module(){
  if(context_url)return context_url;
  const intrinsics=blob(namespace_source,'text/javascript','sandstone:worklet-intrinsics');
  return context_url=blob('import {worker_module_intrinsics} from '+JSON.stringify(intrinsics)+';\n'+context_source+'\nexport default create_worklet_context(worker_module_intrinsics,import.meta.resolve);','text/javascript','sandstone:worklet-context');
}
function register(worklet,destination){
  if(!worklets.has(worklet)){
    const modules=new ModuleLoader({
      types:['javascript'],contextModule:context_module,compileCycles:compile_worker_cycles,
      context:()=>({referrer:ctx.location.href,referrerPolicy:document_referrer_policy(),destination}),
      fetch:async(url,options)=>{
        try{
          const response=await network.fetch(url,{...options,mode:'cors'});
          // Worklet fetch/MIME failures use AbortError; parse failures retain
          // their original exception when the module graph is prepared.
          if(!response.ok)throw new TypeError('Worklet module request failed');
          validate_module_response(response,'javascript',url);return response;
        }catch{throw new DOMException('Unable to load worklet module','AbortError');}
      },
      rewrite:rewrite_worklet_module,createURL:blob,
      register(){throw new TypeError('Worklets cannot use document import maps');}
    });
    worklets.set(worklet,{modules,add:(url,options)=>Reflect.apply(add,worklet,[url,options])});
  }
  return worklet;
}
async function add_module(receiver,args){
  const state=worklets.get(receiver);
  if(!state||!args.length)throw new TypeError('Invalid Worklet.addModule invocation');
  const suppliedURL=`${args[0]}`,options=args[1];
  if(options!=null&&!['object','function'].includes(typeof options))throw new TypeError('Invalid WorkletOptions');
  const supplied=options?.credentials,credentials=supplied===undefined?'same-origin':`${supplied}`;
  if(!['omit','same-origin','include'].includes(credentials))throw new TypeError('Invalid worklet credentials');
  let url;try{url=convert_url(suppliedURL,ctx.document.baseURI);}catch{throw new DOMException('Invalid worklet module URL','SyntaxError');}
  const record=await state.modules.prepare_url(url,ctx.document.baseURI,{credentials});
  await state.add(record.blob,{credentials});
}
if(add){
  const audio=globalThis.BaseAudioContext&&Object.getOwnPropertyDescriptor(BaseAudioContext.prototype,'audioWorklet');
  if(audio?.get)Object.defineProperty(BaseAudioContext.prototype,'audioWorklet',{...audio,get:new Proxy(audio.get,{apply(target,receiver,args){return register(Reflect.apply(target,receiver,args),'audioworklet');}})});
  if(globalThis.CSS){
    const paint=Object.getOwnPropertyDescriptor(CSS,'paintWorklet');
    if(paint?.get)Object.defineProperty(CSS,'paintWorklet',{...paint,get:new Proxy(paint.get,{apply(target,receiver,args){return register(Reflect.apply(target,receiver,args),'paintworklet');}})});
  }
  Worklet.prototype.addModule=new Proxy(add,{apply(target,receiver,args){return add_module(receiver,args);}});
}
