import {native_render_javascript} from '../../native/css.mjs';

// Used both for the final script and for inner eval/Annex B initializer ranges.
// Rendering a range must not mutate edits that an enclosing rewrite still needs.
export function render_source_edits(source,edits,range){
  const start=range?.[0]??0,end=range?.[1]??source.length;
  if(!edits.length)return source.slice(start,end);
  const native=native_render_javascript(source,edits,start,end);
  if(native)return native.value;
  const selected=range?edits.filter(([from,to])=>from>=start&&to<=end):edits.slice();
  selected.sort((a,b)=>a[0]-b[0]||a[1]-b[1]||(a[3]||0)-(b[3]||0));
  let output='',offset=start;
  for(const [from,to,text]of selected){
    if(from<offset)continue;output+=source.slice(offset,from)+text;offset=to;
  }
  return output+source.slice(offset,end);
}
