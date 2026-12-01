// Scope construction for ESTree. The parser and browser-facing callbacks stay
// in JS; native passes own environments, binding patterns and rewrite planning.
// IDs are local to a call. Optional UTF-16 source locates original method text;
// JS object identity and callbacks stay outside the ABI.
#include <cstdint>
#include <vector>
#include <string_view>

namespace javascript_scopes {
using ID = uint32_t;
enum Type : ID {
  Other, Identifier, PrivateIdentifier, FunctionDeclaration, FunctionExpression,
  ArrowFunctionExpression, WithStatement, StaticBlock, SwitchStatement,
  ClassDeclaration, ClassExpression, BlockStatement, CatchClause, ForStatement,
  ForInStatement, ForOfStatement, VariableDeclaration, ImportDeclaration,
  AssignmentPattern, RestElement, ArrayPattern, ObjectPattern, IfStatement,
  MethodDefinition, Property, ClassBody, CallExpression, NewExpression,
  MemberExpression, OptionalMemberExpression, PropertyDefinition, FieldDefinition,
  LabeledStatement, BreakStatement, ContinueStatement, MetaProperty,
  ImportSpecifier, ExportSpecifier, ThisExpression, ExpressionStatement,
  ReturnStatement, ThrowStatement, DebuggerStatement, DoWhileStatement,
  ExportDefaultDeclaration, ExportNamedDeclaration, ExportAllDeclaration,
  ImportExpression, AssignmentExpression, VariableDeclarator, TaggedTemplateExpression,
  UnaryExpression, Program
};
enum Key : ID { Generic, Id, Body, Params, Object, Discriminant, Cases, Param,
  Declarations, Specifiers, Local, Left, Argument, Elements, Properties, Value, Callee,
  PropertyKey, KeyName, Tag, Right, Declaration, Source, Meta, Init };
enum NodeFlag : ID { Async=1, Generator=2, Var=4, UseStrict=8, UseAsm=16, Target=32, Eval=64, Static=128, Method=256, Accessor=512, Shorthand=1024, Optional=2048, PromiseName=4096,
  Computed=8192, NamingAssignment=16384, Delete=32768, ImportMeta=65536 };
enum ScopeFlag : ID { Strict=1, FunctionBody=2, Parameters=4, PreserveEval=8 };
enum Kind : ID { Function, Block, With };
struct Node { ID type, name, flags, parent, first, next, key, start, end; };
struct Scope { ID parent, kind, flags, container, body, function, parameters; };
struct Info { ID scope=0, binding=0, function=0, with=0; };
struct Binding { ID scope, node, lexical; };
struct Legacy { ID node, scope, implicit; };
static std::vector<Node> nodes;
static std::vector<Scope> scopes;
static std::vector<Info> info;
static std::vector<Binding> bindings;
static std::vector<Legacy> legacy;
static std::vector<ID> globals, declarations;
static std::vector<uint8_t> contains_eval, function_bodies;
struct SourceEntry { ID start, end, offset; };
static std::vector<SourceEntry> source_entries;
struct Edges { ID first,next,key; };
static_assert(sizeof(Edges)==12);
static std::vector<Edges> edges;
static std::vector<ID> prepare_nodes,eval_nodes,worker_nodes;
static ID scope_header[24];
static_assert(sizeof(Node)==36 && sizeof(Scope)==28 && sizeof(Info)==16 && sizeof(SourceEntry)==12);

static ID child(ID node, ID key) {
  for (ID id=nodes[node].first; id; id=nodes[id].next) if(nodes[id].key==key) return id;
  return 0;
}
static ID create(ID parent, ID kind) {
  scopes.push_back({parent,kind,parent ? scopes[parent].flags & Strict : 0,0,0,0,0});
  return scopes.size()-1;
}
static ID variable(ID scope) {
  while(scopes[scope].parent && scopes[scope].kind!=Function) scope=scopes[scope].parent;
  return scope;
}
static bool strict_body(ID node) {
  for(ID id=nodes[node].first; id; id=nodes[id].next)
    if(nodes[id].key==Body && (nodes[id].flags & UseStrict)) return true;
  return false;
}
static void bind(ID node, ID scope, bool lexical=false) {
  if(!node) return;
  switch(nodes[node].type) {
    case Identifier:
      bindings.push_back({scope,node,ID(lexical)}); info[node].binding=scope; break;
    case AssignmentPattern: bind(child(node,Left),scope,lexical); break;
    case RestElement: bind(child(node,Argument),scope,lexical); break;
    case ArrayPattern:
      for(ID id=nodes[node].first; id; id=nodes[id].next)
        if(nodes[id].key==Elements) bind(id,scope,lexical);
      break;
    case ObjectPattern:
      for(ID id=nodes[node].first; id; id=nodes[id].next)
        if(nodes[id].key==Properties) bind(child(id,nodes[id].type==RestElement ? Argument : Value),scope,lexical);
      break;
    default: break;
  }
}
static void build(ID node, ID scope, bool module) {
  const auto n=nodes[node];
  const ID id=child(node,Id), body=child(node,Body);
  if(n.type==FunctionDeclaration) {
    const bool implicit=nodes[n.parent].type==IfStatement;
    if(implicit) { scope=create(scope,Block); scopes[scope].container=node; }
    const bool block=scopes[scope].kind!=Function && !(scopes[scope].flags & FunctionBody);
    bind(id,block ? scope : variable(scope),block && (n.flags & (Async|Generator)));
    if(!module && !block && id && variable(scope)==1 && (nodes[id].flags & Target)) globals.push_back(nodes[id].name);
    if(block && !(scopes[scope].flags & Strict) && !(n.flags & (Async|Generator)) && id && (nodes[id].flags & Target))
      legacy.push_back({node,scope,ID(implicit)});
  }
  switch(n.type) {
    case FunctionDeclaration: case FunctionExpression: case ArrowFunctionExpression: {
      scope=create(scope,Block); scopes[scope].flags|=Parameters;
      if(strict_body(body)) scopes[scope].flags|=Strict;
      if(n.type==FunctionExpression) bind(id,scope);
      for(ID param=n.first; param; param=nodes[param].next) if(nodes[param].key==Params) bind(param,scope);
      info[node].scope=scope;
      const ID body_scope=create(scope,Function);
      scopes[body_scope].body=body; scopes[body_scope].container=body;
      scopes[body_scope].function=node; scopes[body_scope].parameters=scope;
      info[node].function=body_scope;
      const ID first=child(body,Body);
      if(nodes[body].type==BlockStatement && first && (nodes[first].flags & UseAsm) && !contains_eval[body]) {
        scopes[scope].flags|=PreserveEval; scopes[body_scope].flags|=PreserveEval;
        if(id && (nodes[id].flags & Eval)) scopes[info[id].binding].flags|=PreserveEval;
      }
      if(nodes[body].type==BlockStatement) function_bodies[body]=true;
      for(ID sub=n.first; sub; sub=nodes[sub].next) build(sub,nodes[sub].key==Body ? body_scope : scope,module);
      return;
    }
    case WithStatement: {
      info[node].scope=scope; build(child(node,Object),scope,module);
      const ID environment=create(scope,With); info[node].with=environment;
      build(body,environment,module); return;
    }
    case StaticBlock: scope=create(scope,Function); break;
    case SwitchStatement: {
      info[node].scope=scope; build(child(node,Discriminant),scope,module);
      const ID cases=create(scope,Block); scopes[cases].container=node;
      for(ID sub=n.first; sub; sub=nodes[sub].next) if(nodes[sub].key==Cases) build(sub,cases,module);
      return;
    }
    case ClassDeclaration: case ClassExpression:
      if(n.type==ClassDeclaration) bind(id,scope,true);
      scope=create(scope,Block); scopes[scope].container=node; scopes[scope].flags|=Strict; bind(id,scope,true); break;
    case BlockStatement: case CatchClause: case ForStatement: case ForInStatement: case ForOfStatement:
      scope=create(scope,Block); scopes[scope].container=node;
      if(function_bodies[node]) scopes[scope].flags|=FunctionBody;
      if(n.type==CatchClause) { const ID param=child(node,Param); bind(param,scope,nodes[param].type!=Identifier); }
      break;
    default: break;
  }
  info[node].scope=scope;
  if(n.type==VariableDeclaration) {
    const bool var=n.flags & Var;
    for(ID sub=n.first; sub; sub=nodes[sub].next)
      if(nodes[sub].key==Declarations) bind(child(sub,Id),var ? variable(scope) : scope,!var);
    if(var && variable(scope)==1) declarations.push_back(node);
  }
  if(n.type==ImportDeclaration)
    for(ID sub=n.first; sub; sub=nodes[sub].next) if(nodes[sub].key==Specifiers) bind(child(sub,Local),scope,true);
  for(ID sub=n.first; sub; sub=nodes[sub].next) build(sub,scope,module);
}
template<class T> static ID pointer(const std::vector<T> &v) { return reinterpret_cast<uintptr_t>(v.data()); }

static bool js_space(char16_t c) {
  return (c>=9 && c<=13) || c==32 || c==0xa0 || c==0x1680 ||
    (c>=0x2000 && c<=0x200a) || c==0x2028 || c==0x2029 ||
    c==0x202f || c==0x205f || c==0x3000 || c==0xfeff;
}
static ID skip_trivia(std::u16string_view source, ID start) {
  while(start<source.size()) {
    if(js_space(source[start])) { ++start; continue; }
    if(source.substr(start,2)==u"/*") {
      auto end=source.find(u"*/",start+2);
      if(end==source.npos) break; // An unfinished comment is not a complete regex match.
      start=end+2; continue;
    }
    if(source.substr(start,2)==u"//") {
      start+=2;
      while(start<source.size() && source[start]!=u'\r' && source[start]!=u'\n' && source[start]!=0x2028 && source[start]!=0x2029) ++start;
      continue;
    }
    break;
  }
  return start;
}
static void analyze_nodes(std::u16string_view source,bool sources) {
  edges.assign(nodes.size(),{});prepare_nodes.clear();eval_nodes.clear();worker_nodes.clear();
  for(ID id=1;id<nodes.size();++id) {
    const auto &node=nodes[id];
    edges[id]={node.first,node.next,node.key};
    // These conservative candidates still pass through the JS scope/option
    // checks. All AST-shape filtering is performed once on the packed tree.
    if(node.type==FunctionDeclaration) {
      const auto &name=nodes[child(id,Id)];
      if(name.type==Identifier && (name.flags & Eval))prepare_nodes.push_back(id);
    }else if(node.type==Property && (node.flags & Shorthand)) {
      const ID value=child(id,Value),left=child(value,Left);
      if(nodes[value].type==AssignmentPattern && nodes[left].type==Identifier && (nodes[left].flags & Eval))prepare_nodes.push_back(id);
    }
    if(node.type==CallExpression && !(node.flags & Optional)) {
      const auto &callee=nodes[child(id,Callee)];
      if(callee.type==Identifier && (callee.flags & Eval))eval_nodes.push_back(id);
    }
    if(node.type==MethodDefinition)worker_nodes.push_back(id);
    else if(node.type==NewExpression) {
      const auto &callee=nodes[child(id,Callee)];
      if(callee.type==Identifier && (callee.flags & PromiseName))worker_nodes.push_back(id);
    }
    if(!sources)continue;
    if(node.type!=FunctionDeclaration && node.type!=FunctionExpression && node.type!=ArrowFunctionExpression && node.type!=ClassDeclaration && node.type!=ClassExpression) continue;
    ID start=node.start,end=node.end;
    const auto &parent=nodes[node.parent];
    if(node.key==Value && (parent.type==MethodDefinition || (parent.type==Property && (parent.flags & (Method|Accessor))))) {
      start=parent.start;end=parent.end;
      // Native Function#toString excludes a class method's `static` modifier,
      // including all ECMAScript whitespace and comments following that token.
      if(parent.flags & Static) start=skip_trivia(source,start+6);
    }
    const auto &body=nodes[child(id,Body)];
    source_entries.push_back({start,end,body.start+ID(body.type==BlockStatement || body.type==ClassBody)});
  }
}
}

#include "rewrite_plan.cpp"

extern "C" {
uint32_t reserve_scope_nodes(uint32_t count) {
  javascript_scopes::nodes.resize(count); return javascript_scopes::pointer(javascript_scopes::nodes);
}
uint32_t *build_scopes(uint32_t count, uint32_t module, uint32_t strict, uint32_t source, uint32_t length, uint32_t sources) {
  using namespace javascript_scopes;
  scopes.clear(); scopes.push_back({}); info.assign(count,{}); bindings.clear(); legacy.clear(); globals.clear(); declarations.clear();
  contains_eval.assign(count,0); function_bodies.assign(count,0);
  // The bridge emits preorder nodes: child IDs are always greater than parents.
  for(ID id=count-1; id; --id) {
    contains_eval[id]|=nodes[id].type==Identifier && (nodes[id].flags & Eval);
    contains_eval[nodes[id].parent]|=contains_eval[id];
  }
  const ID root=create(0,Function); scopes[root].container=1;
  if(module || strict || strict_body(1)) scopes[root].flags|=Strict;
  build(1,root,module);
  source_entries.clear();
  analyze_nodes(std::u16string_view(reinterpret_cast<const char16_t*>(source),length),sources);
  plan_rewrites(std::u16string_view(reinterpret_cast<const char16_t*>(source),length));
  scope_header[0]=pointer(scopes); scope_header[1]=scopes.size(); scope_header[2]=pointer(info);
  scope_header[3]=pointer(bindings); scope_header[4]=bindings.size(); scope_header[5]=pointer(legacy); scope_header[6]=legacy.size();
  scope_header[7]=pointer(globals); scope_header[8]=globals.size(); scope_header[9]=pointer(declarations); scope_header[10]=declarations.size();
  scope_header[11]=pointer(source_entries);scope_header[12]=source_entries.size();
  scope_header[13]=pointer(edges);scope_header[14]=edges.size();
  scope_header[15]=pointer(prepare_nodes);scope_header[16]=prepare_nodes.size();
  scope_header[17]=pointer(eval_nodes);scope_header[18]=eval_nodes.size();
  scope_header[19]=pointer(worker_nodes);scope_header[20]=worker_nodes.size();
  scope_header[21]=pointer(rewrite_program);scope_header[22]=rewrite_program.size();scope_header[23]=0;
  return scope_header;
}
}
