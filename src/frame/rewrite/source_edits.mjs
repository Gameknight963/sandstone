import {native_render_javascript,native_javascript_script} from '../../native/css.mjs';

// Used both for the final script and for inner eval/Annex B initializer ranges.
// Rendering a range must not mutate edits that an enclosing rewrite still needs.
export function render_source_edits(source,edits,range){
  const start=range?.[0]??0,end=range?.[1]??source.length;
  if(!edits.length)return source.slice(start,end);
  const native=native_render_javascript(source,edits,start,end);
  if(native)return native.value;
  return render_js(source,edits,range);
}
function render_js(source,edits,range){
  const start=range?.[0]??0,end=range?.[1]??source.length;
  const selected=range?edits.filter(([from,to])=>from>=start&&to<=end):edits.slice();
  selected.sort((a,b)=>a[0]-b[0]||a[1]-b[1]||(a[3]||0)-(b[3]||0));
  let output='',offset=start;
  for(const [from,to,text]of selected){
    if(from<offset)continue;output+=source.slice(offset,from)+text;offset=to;
  }
  return output+source.slice(offset,end);
}
function remove_range(edits,start,end){
  for(let i=edits.length-1;i>=0;i--)if(edits[i][0]>=start&&edits[i][1]<=end&&edits[i][0]<end&&!(edits[i][0]===start&&edits[i][1]===start))edits.splice(i,1);
}
function eval_text(runtime,callee,args,metadata,spread){
  return '('+runtime+'.__eval_select__('+callee+',()=>eval)?eval('+(spread?'...':'')+runtime+'.__eval_prepare__(['+args+'],'+metadata()+')):'+runtime+'.__eval_custom__()('+args+'))';
}
const native_argument=Symbol('retained eval argument');

// Post-visitor edits are appended or replaced through this object. Retain both
// source and existing replacements across eval/initializer fragment renders.
export function create_source_renderer(source,edits,retained,nativeEval=false){
  // Keep the recovery closures out of the ordinary renderer's compiled body.
  if(nativeEval)return /*@__NOINLINE__*/create_eval_renderer(source,edits,retained);
  let script=retained,initialized=false,closed=false;
  const abandon=()=>{script?.close();script=null;};
  function ensure(){
    if(closed)throw new Error('Source renderer is closed');
    if(!initialized){initialized=true;script??=native_javascript_script(source);if(script&&!script.append(edits))abandon();}
  }
  return {
    render(range){
      if(closed)throw new Error('Source renderer is closed');
      if(!edits.length)return source.slice(range?.[0]??0,range?.[1]??source.length);
      ensure();const result=script?.render(range?.[0]??0,range?.[1]??source.length);
      if(result)return result.value;if(script)abandon();return render_js(source,edits,range);
    },
    push(...added){if(closed)throw new Error('Source renderer is closed');edits.push(...added);if(initialized&&script&&!script.append(added))abandon();},
    replace(start,end,text){
      if(closed)throw new Error('Source renderer is closed');remove_range(edits,start,end);
      const edit=[start,end,text];edits.push(edit);if(initialized&&script&&!script.replace(start,end,edit))abandon();
    },
    close(){if(!closed){closed=true;abandon();}}
  };
}
function create_eval_renderer(source,edits,retained){
  let script=retained,initialized=false,closed=false;
  let baseline,history;
  const abandon=()=>{script?.close();script=null;};
  const remember=(range,added)=>{if(baseline)history={previous:history,range,added};};
  function replay(version){
    const result=baseline.slice(),operations=[];
    for(let current=version;current;current=current.previous)operations.push(current);
    for(let i=operations.length-1;i>=0;i--){
      const operation=operations[i];
      if(operation.range)remove_range(result,...operation.range);
      result.push(...operation.added);
    }
    return result;
  }
  function ensure(){
    if(closed)throw new Error('Source renderer is closed');
    if(!initialized){
      initialized=true;script??=native_javascript_script(source);
      if(script&&!script.append(edits))abandon();
    }
  }
  return {
    render(range){
      if(closed)throw new Error('Source renderer is closed');
      if(!edits.length)return source.slice(range?.[0]??0,range?.[1]??source.length);
      ensure();
      const result=script?.render(range?.[0]??0,range?.[1]??source.length);
      if(result)return result.value;
      if(script)abandon();
      return render_js(source,edits,range);
    },
    push(...added){
      if(closed)throw new Error('Source renderer is closed');
      edits.push(...added);if(baseline)remember(null,added);
      if(initialized&&script&&!script.append(added))abandon();
    },
    replace(start,end,text){
      if(closed)throw new Error('Source renderer is closed');
      remove_range(edits,start,end);
      const edit=[start,end,text];edits.push(edit);
      if(baseline)remember([start,end],[edit]);
      if(initialized&&script&&!script.replace(start,end,edit))abandon();
    },
    argument(range){
      ensure();
      if(!script)return render_js(source,edits,range);
      baseline??=edits.slice();
      const version=history;let cached;
      return {__proto__:null,[native_argument]:range,toString(){
        if(cached===undefined)cached=render_js(source,replay(version),range);
        return cached;
      }};
    },
    replaceEval(start,end,args,runtime,callee,metadata,spread){
      ensure();
      const range=args?.[native_argument];
      if(!script||typeof runtime!=='string'||typeof callee!=='string'||args!==''&&!range){
        const rendered=String(args),edit=[start,end,eval_text(runtime,callee,rendered,metadata,spread)];
        remove_range(edits,start,end);edits.push(edit);remember([start,end],[edit]);
        if(script&&!script.replace(start,end,edit))abandon();return;
      }
      baseline??=edits.slice();
      const serialized=metadata();let cached;
      // Keep a pure-JS recovery recipe, rather than pulling the native result
      // back across the bridge. It is materialized only if native work fails.
      const deferred={__proto__:null,toString(){
        if(cached===undefined)cached=eval_text(runtime,callee,String(args),()=>serialized,spread);
        return cached;
      }};
      const success=script.eval(start,end,range,runtime,callee,serialized,spread);
      const edit=[start,end,deferred];remove_range(edits,start,end);edits.push(edit);remember([start,end],[edit]);
      if(!success)abandon();
    },
    close(){if(!closed){closed=true;abandon();}}
  };
}
