// Compile the parsed tree into a sparse rewrite program. Syntax that cannot
// produce an edit is removed here, before the browser-facing callbacks run.
// The original parent/key remain authoritative even when an inert ancestor is
// omitted: object keys, labels, bindings and receivers depend on that context.
namespace javascript_scopes {
enum RewriteAction : ID {
  ContainerAction=1, FunctionAction=2, LegacyAction=4, WithAction=8,
  EvalCallAction=16, TerminateAction=32, StaticImportAction=64,
  DynamicImportAction=128, ImportMetaAction=256, AssignmentNameAction=512,
  VariableNameAction=1024, EvalIdentifierAction=2048, ThisAction=4096,
  GlobalIdentifierAction=8192, ShorthandAction=16384, UnboundAction=32768,
  DeleteAction=65536, ReferenceAction=131072, AnchorAction=262144,
  SkipAsmAction=524288
};
struct RewriteInstruction { ID node,action,first,next; };
static std::vector<RewriteInstruction> rewrite_program;

static bool function_type(ID type) {
  return type==FunctionDeclaration || type==FunctionExpression || type==ArrowFunctionExpression;
}
static bool reference_position(const Node &node) {
  const auto &parent=nodes[node.parent];
  switch(parent.type) {
    case MemberExpression: case OptionalMemberExpression:
      return node.key!=PropertyKey || (parent.flags & Computed);
    case Property: case MethodDefinition: case PropertyDefinition: case FieldDefinition:
      return node.key!=KeyName || (parent.flags & Computed);
    case LabeledStatement: case BreakStatement: case ContinueStatement:
    case MetaProperty: case ImportSpecifier: case ExportSpecifier:
      return false;
    default: return true;
  }
}
static bool for_declaration(const Node &node) {
  if(node.type!=VariableDeclaration)return false;
  const auto &parent=nodes[node.parent];
  return (parent.type==ForStatement && node.key==Init) ||
    ((parent.type==ForInStatement || parent.type==ForOfStatement) && node.key==Left);
}
static bool terminating_type(ID type) {
  switch(type) {
    case ExpressionStatement: case VariableDeclaration: case ReturnStatement:
    case ThrowStatement: case BreakStatement: case ContinueStatement:
    case DebuggerStatement: case DoWhileStatement:
    case PropertyDefinition: case FieldDefinition: return true;
    default: return false;
  }
}
static bool named_target(ID node) {
  return nodes[node].type==Identifier && (nodes[node].flags & (Target|Eval));
}
static ID classify_rewrite(ID id, bool eval, std::u16string_view source) {
  const auto &node=nodes[id],&parent=nodes[node.parent];
  ID action=0;
  // These containers can receive eval initialization or alias publications.
  // Their descendants need not be visited just to retain that insertion site.
  if(eval && (node.type==Program || node.type==BlockStatement ||
      node.type==SwitchStatement || node.type==FunctionDeclaration))action|=ContainerAction;
  if(function_type(node.type) && eval)action|=FunctionAction;
  if(node.type==FunctionDeclaration && named_target(child(id,Id)))action|=LegacyAction;
  if(node.type==FunctionExpression && child(id,Id) && (nodes[child(id,Id)].flags & Eval))action|=FunctionAction;
  if(node.type==WithStatement)action|=WithAction;
  if(node.type==CallExpression && !(node.flags & Optional) &&
      (nodes[child(id,Callee)].flags & Eval))action|=EvalCallAction;

  const ID declaration=child(id,Declaration);
  const bool default_expression=node.type==ExportDefaultDeclaration &&
    nodes[declaration].type!=FunctionDeclaration && nodes[declaration].type!=ClassDeclaration;
  const bool semicolon=node.end && node.end<=source.size() && source[node.end-1]==u';';
  if(!semicolon && !for_declaration(node) &&
      (terminating_type(node.type) || default_expression))action|=TerminateAction;
  if((node.type==ImportDeclaration || node.type==ExportNamedDeclaration ||
      node.type==ExportAllDeclaration) && child(id,Source))action|=StaticImportAction;
  if(node.type==ImportExpression)action|=DynamicImportAction;
  if(node.type==MetaProperty && (node.flags & ImportMeta))action|=ImportMetaAction;

  if((node.type==AssignmentExpression && (node.flags & NamingAssignment) ||
      node.type==AssignmentPattern) && named_target(child(id,Left)))action|=AssignmentNameAction;
  if(node.type==VariableDeclarator && named_target(child(id,Id)) && child(id,Init))action|=VariableNameAction;
  if(node.type==ThisExpression)action|=ThisAction;
  if(node.type==Identifier && (node.flags & (Target|Eval)) && reference_position(node)) {
    action|=ReferenceAction;
    if(node.flags & Eval)action|=EvalIdentifierAction;
    if(node.flags & Target)action|=GlobalIdentifierAction;
    if(parent.type==Property && (parent.flags & Shorthand) && node.key==Value)action|=ShorthandAction;
    if((parent.type==CallExpression && node.key==Callee) ||
       (parent.type==TaggedTemplateExpression && node.key==Tag))action|=UnboundAction;
    if(parent.type==UnaryExpression && (parent.flags & Delete))action|=DeleteAction;
  }
  // With rewrites explicitly visit object and body with different environments.
  // Keep these entry points even if the node itself cannot produce an edit.
  if(id==1 || parent.type==WithStatement && (node.key==Object || node.key==Body))action|=AnchorAction;
  return action;
}
static void plan_rewrites(std::u16string_view source) {
  const ID count=nodes.size();
  rewrite_program.clear();rewrite_program.push_back({});
  std::vector<ID> owners(count,0),last(1,0);
  std::vector<uint8_t> blocked(count,0);
  const bool eval=contains_eval[1];
  // Preorder IDs let us link each live instruction to its nearest live ancestor
  // in one linear pass. No recursive JS traversal or per-node closure is needed.
  for(ID id=1;id<count;++id) {
    const auto &node=nodes[id];
    const bool asm_body=node.type==BlockStatement && node.first &&
      (nodes[node.first].flags & UseAsm) && !contains_eval[id];
    blocked[id]=blocked[node.parent] || asm_body;
    if(blocked[node.parent])continue;
    const ID action=asm_body ? SkipAsmAction : classify_rewrite(id,eval,source);
    const ID owner=owners[node.parent];
    const ID instruction=rewrite_program.size();
    owners[id]=action ? instruction : owner;
    if(!action)continue;
    rewrite_program.push_back({id,action,0,0});last.push_back(0);
    if(owner) {
      if(last[owner])rewrite_program[last[owner]].next=instruction;
      else rewrite_program[owner].first=instruction;
      last[owner]=instruction;
    }
  }
}
}
