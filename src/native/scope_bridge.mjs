// Numeric ESTree ABI, paired with native/javascript/scopes.cpp. JS object
// identity stays here; C++ sees only call-local node/name IDs and tree edges.
const types=['','Identifier','PrivateIdentifier','FunctionDeclaration','FunctionExpression','ArrowFunctionExpression','WithStatement','StaticBlock','SwitchStatement','ClassDeclaration','ClassExpression','BlockStatement','CatchClause','ForStatement','ForInStatement','ForOfStatement','VariableDeclaration','ImportDeclaration','AssignmentPattern','RestElement','ArrayPattern','ObjectPattern','IfStatement'];
const keys=['','id','body','params','object','discriminant','cases','param','declarations','specifiers','local','left','argument','elements','properties','value'];
const typeIds=new Map(types.map((value,id)=>[value,id])),keyIds=new Map(keys.map((value,id)=>[value,id]));

export function scope_bridge(wasm){return (ast,targets,module,strict)=>{
  const nodes=[null],rows=[0,0,0,0,0,0,0],strings=[''],nameIds=new Map();
  function flatten(node,parent,key){
    const id=nodes.length;nodes.push(node);
    const named=node.type==='Identifier'||node.type==='PrivateIdentifier';
    let name=0;
    if(named){
      name=nameIds.get(node.name);
      if(name===undefined){name=strings.length;strings.push(node.name);nameIds.set(node.name,name);}
    }
    rows.push(typeIds.get(node.type)||0,name,(node.async?1:0)|(node.generator?2:0)|(node.kind==='var'?4:0)|(node.directive==='use strict'?8:0)|(node.directive==='use asm'?16:0)|(named&&targets.has(node.name)?32:0)|(named&&node.name==='eval'?64:0),parent,0,0,keyIds.get(key)||0);
    let last=0;
    function add(child,key){
      const sub=flatten(child,id,key);
      if(last)rows[last*7+5]=sub;else rows[id*7+4]=sub;
      last=sub;
    }
    for(const [key,value]of Object.entries(node)){
      if(key==='parent'||key==='path')continue;
      if(Array.isArray(value)){for(const child of value)if(child?.type)add(child,key);}
      else if(value?.type)add(value,key);
    }
    return id;
  }
  flatten(ast,0,'');
  const pointer=wasm.reserve_scope_nodes(nodes.length);
  new Uint32Array(wasm.memory.buffer,pointer,rows.length).set(rows);
  const result=wasm.build_scopes(nodes.length,+module,+strict);
  const h=new Uint32Array(wasm.memory.buffer,result,11);
  // Copy every native result before returning. A later rewrite or CSS callback
  // can reuse/grow the shared memory without invalidating a caller's result.
  const read=(pointer,length)=>new Uint32Array(wasm.memory.buffer,pointer,length).slice();
  return {nodes,strings,parents:nodes.map((_,id)=>nodes[rows[id*7+3]]),scopes:read(h[0],h[1]*7),info:read(h[2],nodes.length*4),bindings:read(h[3],h[4]*3),legacy:read(h[5],h[6]*3),globals:read(h[7],h[8]),declarations:read(h[9],h[10])};
};}
