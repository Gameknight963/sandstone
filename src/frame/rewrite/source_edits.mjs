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

// Post-visitor edits are appended or replaced through this object. Retain both
// source and existing replacements across eval/initializer fragment renders.
export function create_source_renderer(source,edits,retained){
  let script=retained,initialized=false,closed=false;
  const abandon=()=>{script?.close();script=null;};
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
      edits.push(...added);if(initialized&&script&&!script.append(added))abandon();
    },
    replace(start,end,text){
      if(closed)throw new Error('Source renderer is closed');
      for(let i=edits.length-1;i>=0;i--)if(edits[i][0]>=start&&edits[i][1]<=end&&edits[i][0]<end&&!(edits[i][0]===start&&edits[i][1]===start))edits.splice(i,1);
      const edit=[start,end,text];edits.push(edit);
      if(initialized&&script&&!script.replace(start,end,edit))abandon();
    },
    close(){if(!closed){closed=true;abandon();}}
  };
}
