// Numeric ESTree ABI, paired with native/javascript/scopes.cpp. JS object
// identity stays here; C++ sees only call-local node/name IDs and tree edges.
const types=['','Identifier','PrivateIdentifier','FunctionDeclaration','FunctionExpression','ArrowFunctionExpression','WithStatement','StaticBlock','SwitchStatement','ClassDeclaration','ClassExpression','BlockStatement','CatchClause','ForStatement','ForInStatement','ForOfStatement','VariableDeclaration','ImportDeclaration','AssignmentPattern','RestElement','ArrayPattern','ObjectPattern','IfStatement','MethodDefinition','Property','ClassBody','CallExpression','NewExpression',
  'MemberExpression','OptionalMemberExpression','PropertyDefinition','FieldDefinition','LabeledStatement','BreakStatement','ContinueStatement','MetaProperty','ImportSpecifier','ExportSpecifier','ThisExpression','ExpressionStatement','ReturnStatement','ThrowStatement','DebuggerStatement','DoWhileStatement','ExportDefaultDeclaration','ExportNamedDeclaration','ExportAllDeclaration','ImportExpression','AssignmentExpression','VariableDeclarator','TaggedTemplateExpression','UnaryExpression','Program'];
const keys=['','id','body','params','object','discriminant','cases','param','declarations','specifiers','local','left','argument','elements','properties','value','callee','property','key','tag','right','declaration','source','meta','init'];
const typeIds=new Map(types.map((value,id)=>[value,id])),keyIds=new Map(keys.map((value,id)=>[value,id]));
// Paired with RewriteAction in native/javascript/rewrite_plan.cpp.
export const rewrite_actions={container:1,function:2,legacy:4,with:8,evalCall:16,terminate:32,staticImport:64,dynamicImport:128,importMeta:256,assignmentName:512,variableName:1024,evalIdentifier:2048,this:4096,globalIdentifier:8192,shorthand:16384,unbound:32768,delete:65536,reference:131072,anchor:262144,skipAsm:524288};

export function scope_bridge(wasm,write_text){return (ast,targets,module,strict,source='',sources=false,retainedPointer)=>{
  const nodes=[null],strings=[''],nameIds=new Map(),indices=new WeakMap(),edgeNames=keys.slice(),edgeIds=new Map(keyIds);
  let capacity=64,pointer=wasm.reserve_scope_nodes(capacity);
  let rows=new Uint32Array(wasm.memory.buffer,pointer,capacity*9);
  rows.fill(0,0,9);
  function add(child,parent,key,last){
    const sub=flatten(child,parent,key);
    if(last)rows[last*9+5]=sub;else rows[parent*9+4]=sub;
    return sub;
  }
  function flatten(node,parent,key){
    const id=nodes.length;nodes.push(node);indices.set(node,id);
    const type=node.type,named=type==='Identifier'||type==='PrivateIdentifier';
    let name=0;
    if(named){
      name=nameIds.get(node.name);
      if(name===undefined){name=strings.length;strings.push(node.name);nameIds.set(node.name,name);}
    }
    let edge=edgeIds.get(key);
    if(edge===undefined){edge=edgeNames.length;edgeNames.push(key);edgeIds.set(key,edge);}
    if(id>=capacity){capacity*=2;pointer=wasm.reserve_scope_nodes(capacity);rows=new Uint32Array(wasm.memory.buffer,pointer,capacity*9);}
    const at=id*9;
    rows[at]=typeIds.get(type)||0;rows[at+1]=name;
    let syntax=0;
    switch(type){
      case 'MemberExpression':case 'OptionalMemberExpression':case 'Property':case 'MethodDefinition':case 'PropertyDefinition':case 'FieldDefinition':syntax=node.computed?8192:0;break;
      case 'AssignmentExpression':{const operator=node.operator;syntax=operator==='='||operator==='||='||operator==='&&='||operator==='??='?16384:0;break;}
      case 'UnaryExpression':syntax=node.operator==='delete'?32768:0;break;
      case 'MetaProperty':syntax=node.meta.name==='import'?65536:0;break;
    }
    rows[at+2]=(node.async?1:0)|(node.generator?2:0)|(node.kind==='var'?4:0)|(node.directive==='use strict'?8:0)|(node.directive==='use asm'?16:0)|(named&&targets.has(node.name)?32:0)|(named&&node.name==='eval'?64:0)|(node.static?128:0)|(node.method?256:0)|(node.kind==='get'||node.kind==='set'?512:0)|(node.shorthand?1024:0)|(node.optional?2048:0)|(named&&node.name==='Promise'?4096:0)|syntax;
    rows[at+3]=parent;rows[at+4]=0;rows[at+5]=0;rows[at+6]=edge;rows[at+7]=node.start||0;rows[at+8]=node.end||0;
    let last=0;
    for(const key in node){
      if(key==='parent'||key==='path'||!Object.hasOwn(node,key))continue;
      const value=node[key];
      if(Array.isArray(value)){for(const child of value)if(child?.type)last=add(child,id,key,last);}
      else if(value?.type)last=add(value,id,key,last);
    }
    return id;
  }
  flatten(ast,0,'');
  // Pack directly into the C++ vector. Resizing to the actual count retains
  // its live prefix, with no second JS table or full-table upload.
  pointer=wasm.reserve_scope_nodes(nodes.length);
  const sourcePointer=sources?(retainedPointer??wasm.reserve_input(source.length)):0;
  if(sources&&retainedPointer===undefined)write_text(sourcePointer,source);
  const result=wasm.build_scopes(nodes.length,+module,+strict,sourcePointer,sources?source.length:0,+sources);
  // Analysis and source storage may grow linear memory; refresh the node view.
  rows=new Uint32Array(wasm.memory.buffer,pointer,nodes.length*9);
  const h=new Uint32Array(wasm.memory.buffer,result,24);
  // Copy every native result before returning. A later rewrite or CSS callback
  // can reuse/grow the shared memory without invalidating a caller's result.
  const read=(pointer,length)=>new Uint32Array(wasm.memory.buffer,pointer,length).slice();
  const entries=read(h[11],h[12]*3),sourceEntries=[];
  for(let i=0;i<entries.length;i+=3)sourceEntries.push({start:entries[i],end:entries[i+1],offset:entries[i+2]});
  const edges=read(h[13],h[14]*3);
  const program=read(h[21],h[22]*4),rewriteCount=h[22]-1;
  const parents=nodes.map((_,id)=>nodes[rows[id*9+3]]);
  function entry(node){
    const id=indices.get(node);let low=1,high=program.length/4;
    while(low<high){const middle=(low+high)>>>1;if(program[middle*4]<id)low=middle+1;else high=middle;}
    return program[low*4]===id?low:0;
  }
  return {nodes,strings,parents,rewriteCount,entry,action:instruction=>program[instruction*4+1],scopes:read(h[0],h[1]*7),info:read(h[2],nodes.length*4),bindings:read(h[3],h[4]*3),legacy:read(h[5],h[6]*3),globals:read(h[7],h[8]),declarations:read(h[9],h[10]),sourceEntries,
    prepareNodes:read(h[15],h[16]),evalNodes:read(h[17],h[18]),workerNodes:read(h[19],h[20]),
    index(node){return indices.get(node);},
    parent(node){const id=indices.get(node);return id===undefined?undefined:parents[id];},
    visitChildren(node,callback){
      const instruction=typeof node==='number'?node:entry(node);
      if(!instruction)throw new Error('Node is outside its native rewrite plan');
      for(let child=program[instruction*4+2];child;child=program[child*4+3]){
        const id=program[child*4];callback(nodes[id],edgeNames[edges[id*3+2]],parents[id],child);
      }
    },
    children(node,callback){
      const id=indices.get(node);
      if(id===undefined)throw new Error('Node is outside its native AST index');
      for(let child=edges[id*3];child;child=edges[child*3+1])callback(nodes[child],edgeNames[edges[child*3+2]]);
    }
  };
};}
