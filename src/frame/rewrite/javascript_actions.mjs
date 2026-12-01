import {rewrite_actions as R} from '../../native/scope_bridge.mjs';

// JS recovery backend for native/javascript/rewrite_plan.cpp. Keep syntax
// classification outside the visitor; runtime scopes and callbacks stay there.
const terminated=new Set(['ExpressionStatement','VariableDeclaration','ReturnStatement','ThrowStatement','BreakStatement','ContinueStatement','DebuggerStatement','DoWhileStatement','PropertyDefinition','FieldDefinition']);
const assignments=new Set(['=','||=','&&=','??=']);
export function javascript_rewrite_actions(node,parent,key,names){
  const type=node.type;let action=0;
  if(type==='FunctionExpression')action|=R.function;
  if(type==='WithStatement')action|=R.with;
  const forBinding=type==='VariableDeclaration'&&(parent?.type==='ForStatement'&&key==='init'||['ForInStatement','ForOfStatement'].includes(parent?.type)&&key==='left');
  const defaultExpression=type==='ExportDefaultDeclaration'&&!['FunctionDeclaration','ClassDeclaration'].includes(node.declaration.type);
  if(!forBinding&&(terminated.has(type)||defaultExpression))action|=R.terminate;
  if(['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(type)&&node.source)action|=R.staticImport;
  if(type==='ImportExpression')action|=R.dynamicImport;
  if(type==='MetaProperty'&&node.meta.name==='import')action|=R.importMeta;
  if((type==='AssignmentExpression'&&assignments.has(node.operator)||type==='AssignmentPattern')&&node.left.type==='Identifier')action|=R.assignmentName;
  if(type==='VariableDeclarator'&&node.id.type==='Identifier'&&node.init)action|=R.variableName;
  if(type==='ThisExpression')action|=R.this;
  if(type==='Identifier'){
    let reference=true;
    if((parent?.type==='MemberExpression'||parent?.type==='OptionalMemberExpression')&&key==='property'&&!parent.computed)reference=false;
    if(['Property','MethodDefinition','PropertyDefinition','FieldDefinition'].includes(parent?.type)&&key==='key'&&!parent.computed)reference=false;
    if(['LabeledStatement','BreakStatement','ContinueStatement','MetaProperty','ImportSpecifier','ExportSpecifier'].includes(parent?.type))reference=false;
    if(reference){
      action|=R.reference;
      if(node.name==='eval')action|=R.evalIdentifier;
      if(names.has(node.name))action|=R.globalIdentifier;
      if(parent?.type==='Property'&&parent.shorthand&&key==='value')action|=R.shorthand;
      if(parent?.type==='CallExpression'&&key==='callee'||parent?.type==='TaggedTemplateExpression'&&key==='tag')action|=R.unbound;
      if(parent?.type==='UnaryExpression'&&parent.operator==='delete')action|=R.delete;
    }
  }
  return action;
}
