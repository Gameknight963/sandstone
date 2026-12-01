import {ctx} from '../context.mjs';
import {parse_css} from './css.mjs';
import {prepare_css, restore_css, restore_css_parts, edit_css_parts, css_references} from '../css.mjs';
import {track_style_request,track_font_style} from '../style_requests.mjs';
import {document_states} from '../document_identity.mjs';

const states = document_states('style-state');
const node_markers = document_states('style-markers');
const serialized_nodes=document_states('style-serialization');
const mutators=document_states('style-mutators');
const owner=globalThis.Node&&Object.getOwnPropertyDescriptor(Node.prototype,'ownerDocument').get;
export function configure_style_mutations(){mutators.set(globalThis.document,{mutate:mutate_styles,update});}
const data = globalThis.CharacterData && Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data');
const getAttribute = globalThis.Element?.prototype.getAttribute;
const setAttribute = globalThis.Element?.prototype.setAttribute;
const removeAttribute = globalThis.Element?.prototype.removeAttribute;
let active = false, sequence = 0;
const supports = condition => CSS.supports(condition) || CSS.supports(`(${condition})`);
const text_nodes = element => [...element.childNodes].filter(node => node.nodeType === 3 || node.nodeType === 4);

function write(nodes, values) {
  for (let i = 0; i < nodes.length; i++) if (data.get.call(nodes[i]) !== values[i]) data.set.call(nodes[i], values[i]);
}

// Only declarations still containing our markers receive the resolved URLs.
function fill_rules(sheet, replacements) {
  for (const rule of [...sheet.cssRules]) {
    if (rule.style) {
      for (const name of [...rule.style]) {
        const before = rule.style.getPropertyValue(name);
        const after = restore_css(before, replacements);
        if (before !== after) rule.style.setProperty(name, after, rule.style.getPropertyPriority(name));
      }
    }
    if (rule.cssRules) fill_rules(rule, replacements);
    if (globalThis.CSSImportRule && rule instanceof CSSImportRule && replacements.has(rule.href)) {
      const index = [...sheet.cssRules].indexOf(rule);
      const css = restore_css(rule.cssText, replacements);
      sheet.deleteRule(index); sheet.insertRule(css, index);
    }
  }
}

function update(element) {
  // The operation may have adopted the style into another document after
  // mutate_styles grouped it. Use its current owner for the resulting fetches.
  const remote=mutators.get(owner.call(element));
  if(remote&&remote.update!==update)return remote.update(element);
  let state = states.get(element);
  if (!state) states.set(element, state = {generation: 0, markers: new Map()});
  const nodes = text_nodes(element);
  let parts = nodes.map(node => data.get.call(node));
  if (state.nodes?.length === nodes.length && nodes.every((node, i) => node === state.nodes[i] && parts[i] === state.safe[i])) return;
  const generation = ++state.generation;
  const markers = new Map(state.markers);
  for (const node of nodes) for (const entry of node_markers.get(node) || []) markers.set(...entry);
  parts = restore_css_parts(parts,markers,true);
  const source = parts.join('');
  const serialization_markers=new Map(state.serializationMarkers);
  const authored_parts=restore_css_parts(parts,serialization_markers,true);
  const prepared = prepare_css(source, 'sandstone-style-' + ++sequence + '-', supports);
  state.markers = prepared.markers;
  const safe = edit_css_parts(parts, prepared.edits);
  state.nodes = nodes;
  state.safe = safe;
  state.serializationParts=authored_parts;
  state.serializationRendered=safe.join('');
  state.serializationMarkers=serialization_markers;
  for(const entry of prepared.markers)state.serializationMarkers.set(...entry);
  for(let index=0;index<nodes.length;index++)serialized_nodes.set(nodes[index],{rendered:safe[index],source:authored_parts[index],markers:state.serializationMarkers});
  write(nodes, safe);
  for (const node of nodes) node_markers.set(node, state.markers);
  state.pending = undefined;
  if (!prepared.markers.size) return;
  state.pending = Promise.resolve(parse_css(source, ctx.document.baseURI, (source, edits) => edit_css_parts(parts, edits))).then(resolved => {
    if (state.generation !== generation) return;
    if (nodes.some((node, i) => node.parentNode !== element || data.get.call(node) !== safe[i])) return;
    const unchanged = state.sheetSnapshot === snapshot(element);
    if (unchanged) {
      with_disabled([element], () => write(nodes, resolved));
      state.safe = resolved;
      state.serializationRendered=resolved.join('');
      state.markers = new Map();
      const original = css_references(source), rewritten = css_references(resolved.join(''));
      for(let i=0;i<original.length;i++)if(rewritten[i]&&original[i].url!==rewritten[i].url)state.serializationMarkers.set(rewritten[i].url,serialization_markers.get(original[i].url)||original[i].url);
      for(let i=0;i<nodes.length;i++)serialized_nodes.set(nodes[i],{rendered:resolved[i],source:authored_parts[i],markers:state.serializationMarkers});
      for (let i = 0; i < original.length; i++) if (original[i].ending && rewritten[i]) state.markers.set(rewritten[i].url, original[i].url);
      for (const node of nodes) node_markers.set(node, state.markers);
    } else if (element.sheet) {
      // DOM text replacement recreates the sheet. Hydrate its current rules in
      // place instead if insertRule/declaration edits occurred during the fetch.
      const before = css_references(prepared.css), after = css_references(resolved.join(''));
      const replacements = new Map();
      for (let i = 0; i < before.length; i++) if (prepared.markers.has(before[i].url) && after[i]) replacements.set(before[i].url, after[i].url);
      fill_rules(element.sheet, replacements);
    }
  }).catch(console.error);
  track_style_request(element,state.pending);
  if([...prepared.markers.keys()].some(url=>url.startsWith('data:application/x-sandstone-pending-font,')))track_font_style(state.pending);
}

function snapshot(element) {
  return element.sheet ? [...element.sheet.cssRules].map(rule => rule.cssText).join('\n') : null;
}

function with_disabled(elements, operation) {
  const types = elements.map(element => getAttribute.call(element, 'type'));
  const disabled = elements.map(element => element.sheet?.disabled);
  for (const element of elements) setAttribute.call(element, 'type', 'text/sandstone-pending');
  try { return operation(); }
  finally {
    for (let i = 0; i < elements.length; i++) {
      if (types[i] === null) removeAttribute.call(elements[i], 'type');
      else setAttribute.call(elements[i], 'type', types[i]);
      if (disabled[i] !== undefined && elements[i].sheet) elements[i].sheet.disabled = disabled[i];
    }
  }
}

export function mutate_styles(nodes, operation) {
  if (active || !data) return operation();
  const elements = new Set();
  function collect(node, deep) {
    if (node?.nodeType === 1 && node.localName === 'style') elements.add(node);
    if (node?.parentNode?.localName === 'style') elements.add(node.parentNode);
    if (deep && node?.querySelectorAll) for (const style of node.querySelectorAll('style')) elements.add(style);
  }
  nodes.forEach((node, index) => collect(node, index > 0));
  if (!elements.size) return operation();
  const local=[],peers=new Map();
  for(const element of elements){
    const mutate=mutators.get(owner.call(element))?.mutate;
    if(!mutate||mutate===mutate_styles)local.push(element);
    else{let styles=peers.get(mutate);if(!styles)peers.set(mutate,styles=[]);styles.push(element);}
  }
  // A borrowed DOM method can touch another frame's styles. Its owner must
  // supply the base URL, request context and resource markers for the edit.
  let run=()=>mutate_local(local,operation);
  for(const [mutate,styles] of peers){const next=run;run=()=>mutate(styles,next);}
  return run();
}

function mutate_local(elements,operation){
  if(!elements.length)return operation();
  active = true;
  try {
    return with_disabled([...elements], () => {
      try { return operation(); }
      finally { for (const element of elements) update(element); }
    });
  } finally {
    active = false;
    for (const element of elements) states.get(element).sheetSnapshot = snapshot(element);
  }
}

export function rewrite_style(element) {
  mutate_styles([element], () => {});
  return states.get(element)?.pending;
}
export function clone_style(source,copy){
  const state=states.get(source);if(!state)return;
  const nodes=text_nodes(source),targets=text_nodes(copy),parts=nodes.map(node=>data.get.call(node)),markers=new Map(state.markers);
  for(const node of nodes)for(const entry of node_markers.get(node)||[])markers.set(...entry);
  const restored=restore_css_parts(parts,markers,true);
  if(targets.length===restored.length)write(targets,restored);
}
export function capture_style(source,serializing=false){
  const state=states.get(source);
  if(!state){
    const serialized=serializing&&serialized_nodes.get(source);
    if(serialized)return copy=>data.set.call(copy,data.get.call(source)===serialized.rendered?serialized.source:restore_css(data.get.call(copy),serialized.markers,undefined,true));
    const current=node_markers.get(source);if(!current?.size)return;
    const markers=new Map(current);
    return copy=>data.set.call(copy,restore_css(data.get.call(copy),markers,undefined,true));
  }
  const nodes=text_nodes(source),parts=nodes.map(node=>data.get.call(node)),markers=new Map(state.markers),type=getAttribute.call(source,'type');
  const serialized=serializing&&parts.join('')===state.serializationRendered?state.serializationParts:undefined;
  for(const node of nodes)for(const entry of node_markers.get(node)||[])markers.set(...entry);
  return (copy,partial=false)=>{
    if(getAttribute.call(copy,'type')==='text/sandstone-pending'){if(type===null)removeAttribute.call(copy,'type');else setAttribute.call(copy,'type',type);}
    const targets=text_nodes(copy),values=partial?targets.map(node=>data.get.call(node)):parts;
    const restored=serialized||restore_css_parts(values,serializing?new Map([...state.serializationMarkers||[],...markers]):markers,true);
    if(targets.length===restored.length)write(targets,restored);
  };
}
