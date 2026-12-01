import {parse} from './javascript_parser.mjs';
import {static_module_type} from './module_attributes.mjs';

// Worklets keep their native audio/rendering globals. Only module addresses
// need virtualization; installing the Window/Worker runtime would break them.
export function rewrite_worklet_module(source,{url,resolve,contextName}){
  let named=false;
  const ast=parse(source,{module:true,ranges:true,next:true,onComment(type,text){if(type==='SingleLine'&&/^[#@]\s+sourceURL=\s*\S+\s*$/.test(text))named=true;}}),edits=[];
  const info={url,protocol:new URL(url).protocol,root:null,directory:null};
  try{info.directory=new URL('.',url).href;info.root=new URL('/',url).href;}catch{}
  const visit=node=>{
    if(['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(node.type)&&node.source)
      edits.push([node.source.start,node.source.end,JSON.stringify(resolve(node.source.value,static_module_type(node)))]);
    if(node.type==='MetaProperty'&&node.meta.name==='import')
      edits.push([node.start,node.end,contextName+'.__worklet_meta__('+JSON.stringify(info)+')']);
    if(node.type==='ImportExpression')edits.push([node.start,node.start+6,contextName+'.__worklet_dynamic_import__']);
    for(const [key,value]of Object.entries(node)){
      if(key==='parent'||key==='path')continue;
      if(Array.isArray(value)){for(const child of value)if(child?.type)visit(child);}
      else if(value?.type)visit(value);
    }
  };
  visit(ast);
  for(const [start,end,value]of edits.sort((a,b)=>b[0]-a[0]))source=source.slice(0,start)+value+source.slice(end);
  return named?source:source+'\n//# sourceURL='+url.replace(/[\r\n\u2028\u2029]/g,'')+'\n';
}

