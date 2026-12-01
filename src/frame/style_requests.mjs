const pending=new WeakMap();
const fonts=new Set();let font_generation=0;
export function track_font_style(promise){
  if(fonts.has(promise))return;
  fonts.add(promise);font_generation++;
  const clear=()=>fonts.delete(promise);promise.then(clear,clear);
}
export const font_style_state=()=>({generation:font_generation,pending:fonts.size>0});
export async function wait_font_styles(){while(fonts.size)await Promise.allSettled([...fonts]);}
export function track_style_request(element,promise){
  pending.set(element,promise);
  const clear=()=>{if(pending.get(element)===promise)pending.delete(element);};
  promise.then(clear,clear);
}
export const pending_style_request=element=>pending.get(element);
