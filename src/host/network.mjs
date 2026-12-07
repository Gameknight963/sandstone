import { iframes } from "./frames.mjs";
import { rpc_handlers } from "../rpc.mjs";
import { libcurl } from "libcurl.js";
import { site_data } from "./site_data.mjs";
import { fetch_with_cookies,snapshot_request_context } from "./request.mjs";
import { requests, request_key, cancel_requests } from "./streams.mjs";
import { streaming_http_session } from "./http_session.mjs";
import { relay_websocket_class, websocket_options,WebSocketOutbound,CookieWebSocket } from "./websocket.mjs";
import { BeaconQueue } from './beacon.mjs';
import {KeepaliveRequests} from './keepalive.mjs';
import {http_cache} from './http_cache.mjs';
import {Downloads} from './download.mjs';
import {frame_cross_site,navigation_request_context,worker_script_frame} from './frame_context.mjs';
import {NavigationMetadata} from './navigation_metadata.mjs';
import {broadcast_channels} from './broadcast.mjs';
import {lock_service} from './locks.mjs';
import {disconnect_storage} from './storage.mjs';
import {cache_storage} from './cache.mjs';
import {file_system} from './filesystem.mjs';
import {disconnect_worker_sync} from './worker_sync.mjs';
import {create_relay_transport} from './relay_transport.mjs';
export {http_cache} from './http_cache.mjs';
export {broadcast_channels};

export const ws_connections = {};
let service_worker_fetch,service_worker_disconnect,service_worker_bind,service_worker_navigation={};
let service_worker_request_context;
let worker_entries={};
export function set_worker_entries(callbacks){worker_entries=callbacks;}
export function commit_worker_client(frame,token){return worker_entries.commit?.(frame,token);}
export function reserved_worker_client(token){return worker_entries.reserved?.(token);}
export function set_service_worker_request_context(callback){service_worker_request_context=callback;}
export function set_service_worker_fetch(fetch,disconnect,bind,navigation={}){service_worker_fetch=fetch;service_worker_disconnect=disconnect;service_worker_bind=bind;service_worker_navigation=navigation;}
export function bind_service_worker_client(frame,signal){return service_worker_bind?.(frame,signal);}
export function navigation_client(response){return service_worker_navigation.response?.(response);}
export function commit_navigation_client(frame,lease){return service_worker_navigation.commit?.(frame,lease);}
export function cancel_navigation_client(target,owner,document){return service_worker_navigation.cancel?.(target,owner,document);}
export function reserved_navigation_client(id){return service_worker_navigation.reserved?.(id);}
export let session = null;
let relay_transport=null;
export let relay_profile=null;

function retire_transport(){
  for(const request of requests.values()){
    request.controller.abort();request.reader?.cancel().catch(()=>{});
  }
  requests.clear();
  for(const frame of Object.keys(ws_connections))clean_ws_connections(frame);
  const previous=session;session=null;if(previous)previous.close();
  relay_transport?.close();relay_transport=null;
  for(const connection of Object.values(libcurl.wisp.wisp_connections)){
    connection.ws?.close();connection.on_ws_close();
  }
  for(const key of Object.keys(libcurl.wisp.wisp_connections))delete libcurl.wisp.wisp_connections[key];
}

// Validate a candidate before disturbing the active transport. Startup installs
// saved settings lazily so the local home page also works without a network.
export async function configure_relay(profile,{verify=true}={}){
  const candidate=profile?create_relay_transport(libcurl,profile):null;
  try{if(candidate&&verify)await candidate.ready();}
  catch(error){candidate?.close();throw error;}
  retire_transport();relay_transport=candidate;relay_profile=candidate?.profile??null;
  libcurl.relay_profile=relay_profile;
  libcurl.transport=candidate?.Socket??class {constructor(){throw new Error('No relay is active.');}};
  libcurl.set_websocket(candidate?.profile.url??null);libcurl.reset_session?.();initialize_session();
}
export const navigation_metadata=new NavigationMetadata(parent=>iframes[parent]?.document_context);
const request_cookie_store=context=>iframes[context?.frame_id]?.cookie_policy||site_data;
const context_cookies=(url,context)=>request_cookie_store(context)===site_data?site_data.documentCookies(url,{crossSite:!!context?.cross_site}):undefined;
export const beacons = new BeaconQueue({fetch: (...args) => fetch(...args), cookies: context_cookies,capture_context:context=>snapshot_request_context(request_cookie_store(context),context)});
export const keepalives = new KeepaliveRequests({queue:beacons,fetch:(...args)=>fetch(...args),cookies:context_cookies});
export const downloads=new Downloads({fetch:(...args)=>fetch(...args),contexts:beacons.contexts,cookies:context_cookies});
rpc_handlers.download_request=(...args)=>downloads.request(...args);
rpc_handlers.download_blob=(...args)=>downloads.blob(...args);
rpc_handlers.beacon = (context, url, body, options) => beacons.send(context, url, body, options);
rpc_handlers.fetch_keepalive = (...args) => keepalives.open(...args);
rpc_handlers.fetch_keepalive_read = (...args) => keepalives.read(...args);
rpc_handlers.fetch_keepalive_abort = (...args) => keepalives.abort(...args);
rpc_handlers.fetch_keepalive_done = (...args) => keepalives.completed(...args);

export async function fetch(url, options, context) {
  const data=request_cookie_store(context);
  await data.ready;
  // Consumers may configure the exposed libcurl API directly after WASM loads.
  initialize_session();
  if(!session)throw new TypeError('No relay is active. Add or select a relay in Options.');
  context=snapshot_request_context(data,context);
  const transport=(url,options,context,worker)=>fetch_with_cookies((url,init)=>http_cache.fetch((url,init)=>session.fetch(url,init),url,init,context),data,url,options,context,worker);
  return service_worker_fetch?service_worker_fetch(url,options,context,transport):transport(url,options,context);
}

export function set_websocket(url) {
  retire_transport();relay_profile=null;libcurl.relay_profile=null;libcurl.transport='wisp';
  libcurl.set_websocket(url);
  libcurl.reset_session?.();
  initialize_session();
}

function get_ws(frame_id, ws_id) {
  let frame_websockets = ws_connections[frame_id];
  if (!frame_websockets) return;
  return frame_websockets[ws_id];
}

rpc_handlers.fetch_worker_script=(parent_id,worker_id,request_id,url,options)=>{
  const worker=worker_script_frame(iframes,parent_id,worker_id);
  if(!/^https?:$/.test(new URL(url).protocol))throw new TypeError('Invalid worker script URL');
  return rpc_handlers.fetch(worker_id,request_id,url,{method:'GET',mode:'no-cors',credentials:'include',destination:'script',referrer:worker.url.href,referrerPolicy:options?.referrerPolicy});
};
rpc_handlers.fetch_worker_request=(parent_id,worker_id,request_id,url,options)=>{
  worker_script_frame(iframes,parent_id,worker_id);
  if(options?.mode==='navigate'||options?.keepalive)throw new TypeError('Invalid synchronous worker request');
  return rpc_handlers.fetch(worker_id,request_id,url,{...options,destination:'',mode:'cors',sandstone_request_context:undefined});
};
rpc_handlers.worker_entry_cancel=(parent,target)=>worker_entries.cancel?.(parent,target,iframes[parent]?.document_context);

//handle fetch api requests
rpc_handlers["fetch"] = async function(frame_id, request_id, url, options, navigation_source) {
  const frame = iframes[frame_id];
  if (!frame) throw new TypeError("Unknown frame");
  if(navigation_source&&options?.mode!=='navigate')throw new TypeError('Navigation source requires navigation mode');
  const source_context=navigation_source?{...navigation_request_context(beacons.contexts,navigation_source,frame.root_id),user_activation:!!options?.sandstone_navigation_activation}:{
    url: options?.mode === 'navigate' && frame.pending_navigation?.source_url || frame.request_url || (frame.url.origin === "null" && frame.origin && frame.origin !== "null" ? frame.origin + "/" : frame.url.href),
    top_url: iframes[frame.root_id]?.url?.href || frame.url.href,
    referrer_url:frame.referrer_url,
    broadcast_origin:frame.broadcast_origin,
    cookieAuthority:frame.cookie_authority,
    navigation: options?.mode === 'navigate',request_metadata:options?.mode==='navigate'&&frame.pending_navigation?.traversed?frame.history.current?.request_metadata:undefined,
    history_user_activation:options?.mode==='navigate'&&frame.pending_navigation?.traversed&&iframes[frame.root_id]?.history.current?.request_metadata?.user,
    user_activation:!!options?.sandstone_navigation_activation,nested:true,cross_site:frame_cross_site(frame,iframes),frame_id:frame.id,service_worker_client:frame.document_context
  };
  const key = request_key(frame_id, request_id);
  if(options?.sandstone_request_context){
    if(!service_worker_request_context)throw new DOMException('Unknown service worker request context','SecurityError');
    const snapshot=service_worker_request_context(frame_id,options.sandstone_request_context,url);
    Object.assign(source_context,snapshot,{navigation:snapshot.navigation&&options.mode==='navigate',frame_id:frame.id,service_worker_client:frame.document_context});
    if(options.referrer==='about:client')source_context.referrer_url=frame.referrer_url??frame.request_url??frame.url.href;
  }
  const metadataTarget=options?.sandstone_navigation_target,metadataFrame=iframes[metadataTarget];
  const metadataParent=metadataFrame
    ?(!metadataFrame.worker&&(metadataFrame.id===frame_id||metadataFrame.parent_id===frame_id)?metadataFrame.parent_id:undefined)
    :frame_id;
  const metadataScope=source_context.navigation&&metadataTarget&&metadataParent?navigation_metadata.capture(metadataParent,metadataTarget):undefined;
  if(metadataScope)Object.assign(source_context,{navigation_target:metadataTarget,navigation_owner:metadataParent,navigation_previous:metadataFrame?.document_context||frame.document_context,navigation_opaque:!!options?.sandstone_navigation_opaque});
  const request = {frame_id, controller: new AbortController(), reader: null};
  if(options?.sandstone_worker_entry){
    if(options.keepalive||options.mode!=='same-origin'||options.destination!=='worker'||options.method&&options.method!=='GET')throw new TypeError('Invalid worker entry request');
    source_context.worker_entry_target=options.sandstone_worker_entry;
  }
  requests.set(key, request);
  let response;
  try {
    const {sandstone_navigation_activation,sandstone_navigation_target,sandstone_navigation_opaque,sandstone_request_context,sandstone_worker_entry,...request_options}=options||{};
    response = await fetch(url, {...request_options, signal: request.controller.signal},source_context);
    request.reader = response.body?.getReader();
  } catch (error) {
    requests.delete(key);
    throw error;
  }
  var keys = ["ok", "redirected", "status", "statusText", "type", "url", "cors_exposed"];
  var payload = {
    request_referrer: response.request_referrer,
    request_cross_origin:response.request_cross_origin,
    worker_context:worker_entries.response?.(response),
    navigation_metadata:navigation_metadata.issue(metadataScope,response.url,response.request_metadata,navigation_client(response)),
    has_body: !!request.reader,
    headers: [],
    items: {},
    cookies: frame.cookie_policy?undefined:site_data.documentCookies(frame.cookie_url||frame.url.href,{crossSite:frame_cross_site(frame,iframes)})
  };  
  for (let key of keys) {
    payload.items[key] = response[key];
  }
  for (let pair of response.headers.entries()) {
    if (["set-cookie", "set-cookie2"].includes(pair[0].toLowerCase())) continue;
    payload.headers.push(pair);
  }

  return payload
}

rpc_handlers["fetch_read"] = async function(frame_id, request_id) {
  const key = request_key(frame_id, request_id);
  const request = requests.get(key);
  if (!request?.reader) return {done: true};
  try {
    const chunk = await request.reader.read();
    if (chunk.done) requests.delete(key);
    return chunk;
  } catch (error) {
    requests.delete(key);
    throw error;
  }
};

rpc_handlers["fetch_abort"] = function(frame_id, request_id) {
  const key = request_key(frame_id, request_id);
  const request = requests.get(key);
  if (!request) return;
  request.controller.abort();
  request.reader?.cancel().catch(() => {});
  requests.delete(key);
};

//handle websocket creation 
rpc_handlers["ws_new"] = function (frame_id, url, protocols) {
  let ws_id = Math.random() + "";
  const frame = iframes[frame_id];
  if (!frame) throw new TypeError('Unknown frame');
  const source = frame.request_url || (frame.url.origin === 'null' && frame.origin && frame.origin !== 'null' ? frame.origin + '/' : frame.url.href);
  const context = {
    url: source, top_url: iframes[frame.root_id]?.url.href || source, userAgent: navigator.userAgent,cross_site:frame_cross_site(frame,iframes),broadcast_origin:frame.broadcast_origin,cookieAuthority:frame.cookie_authority
  };
  const RelayWebSocket = relay_websocket_class(libcurl.CurlWebSocket);
  let ws = frame.cookie_policy?new CookieWebSocket(RelayWebSocket,frame.cookie_policy,url,protocols,context):new RelayWebSocket(url,protocols,websocket_options(site_data,url,context));
  let ws_events = [];

  if (!ws_connections[frame_id]) ws_connections[frame_id] = {};
  ws_connections[frame_id][ws_id] = {
    ws: ws,
    outbound:new WebSocketOutbound(ws),
    events: ws_events,
    callback: null
  };
  let ws_info = ws_connections[frame_id][ws_id];
  
  //set up event listeners to forward to the frame
  for (let event_name of ["open", "message", "close", "error"]) {
    ws["on" + event_name] = (data) => {
      if(ws_info.retired)return;
      if (event_name === 'open') data = {protocol: ws.protocol || '', cookies: frame.cookie_policy?undefined:site_data.documentCookies(source,{crossSite:frame_cross_site(frame,iframes)})};
      if (event_name === 'error') data = {cookies: frame.cookie_policy?undefined:site_data.documentCookies(source,{crossSite:frame_cross_site(frame,iframes)})};
      if (event_name === 'close' || event_name === 'error') ws_info.ended = true;
      ws_info.events.push([event_name, data]);
      ws_info.callback?.();
    }
  }

  return ws_id;
}

//the frame will call this repeatedly to poll for new events
rpc_handlers["ws_event"] = function (frame_id, ws_id) {
  let ws_info = get_ws(frame_id, ws_id);
  if (!ws_info) return null;
  if (ws_info.events.length > 0) {
    let ws_events = ws_info.events;
    ws_info.events = [];
    if (ws_info.ended) delete ws_connections[frame_id][ws_id];
    return ws_events;
  }
    
  return new Promise((resolve) => {
    ws_info.callback = () => {
      resolve(ws_info.events);
      ws_info.events = [];
      ws_info.callback = null;
      if (ws_info.ended) delete ws_connections[frame_id][ws_id];
    }
  })
}

rpc_handlers["ws_send"] = function (frame_id, ws_id, data) {
  let ws_info = get_ws(frame_id, ws_id);
  if (!ws_info) return;
  return ws_info.outbound.send(data);
}

rpc_handlers["ws_close"] = function (frame_id, ws_id, code, reason='', abort=false) {
  let ws_info = get_ws(frame_id, ws_id);
  if (!ws_info) return;
  if(abort){
    delete ws_connections[frame_id][ws_id];
    ws_info.outbound.abort();
    ws_info.callback?.();
  }else return ws_info.outbound.close(code,reason);
}

//when navigating to a new page we need to close unused connections
export function clean_ws_connections(id_to_clean,options={}) {
  service_worker_disconnect?.(id_to_clean,options);
  cache_storage.disconnect(id_to_clean);
  disconnect_storage(id_to_clean);
  broadcast_channels.disconnect(id_to_clean);
  lock_service.disconnect(id_to_clean);
  for(const [token,entry] of beacons.contexts)if(entry.frame===id_to_clean){disconnect_worker_sync(token);file_system.release(token);}
  beacons.retire(id_to_clean);
  keepalives.retire(id_to_clean);
  cancel_requests(id_to_clean);
  let frame_ids = Object.keys(iframes);
  
  for (let [frame_id, frame_websockets] of Object.entries(ws_connections)) {
    if (frame_ids.includes(frame_id) && frame_id !== id_to_clean) continue;
    
    for (let [ws_id, ws_info] of Object.entries(frame_websockets)) {
      delete ws_connections[frame_id][ws_id];
      ws_info.retired=true;ws_info.events=[];
      ws_info.outbound.retire();
      ws_info.callback?.();
    }
    
    delete ws_connections[frame_id];
  }
}

function initialize_session() {
  if(session||!libcurl.ready||!libcurl.websocket_url)return;
  console.log(`libcurl.js v${libcurl.version.lib} loaded`);
  const HTTPSession = streaming_http_session(libcurl.HTTPSession);
  session = new HTTPSession({enable_cookies: false})
}
libcurl.events.addEventListener("libcurl_load", initialize_session);
// WASM and relay configuration can arrive in either order. Bundled WASM can
// also initialize before this module registers its event listener.
if(libcurl.ready)initialize_session();
