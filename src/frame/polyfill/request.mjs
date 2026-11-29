// Normalize with the browser's Request implementation, retaining generated body headers.
import {beacon_body} from '../beacon.mjs';
import {request_metadata} from '../../request_metadata.mjs';
import {request_body_view,request_body_presence,assert_request_body_usable,transfer_request_body} from '../../request_body.mjs';

export function prepare_request(resource, init, base, source_url = base, reserve,client_referrer) {
  const input = resource instanceof Request ? resource : new URL(resource, base).href;
  const options = {...init};
  const keepalive = options.keepalive ?? (resource instanceof Request && resource.keepalive);
  const no_body = options.body == null && (!(resource instanceof Request)||request_body_presence(resource)===false);
  // A Blob snapshot can cross RPC during unload without waiting for body-stream
  // reads in the departing realm. Use its own multipart boundary consistently.
  const snapshot = keepalive && options.body != null ? beacon_body(options.body) : null;
  if (snapshot) {
    const source_body = options.body;
    options.body = snapshot;
    if (!(source_body instanceof Blob || source_body instanceof ArrayBuffer || ArrayBuffer.isView(source_body) || typeof FormData !== 'undefined' && source_body instanceof FormData)) {
      const headers = new Headers(options.headers === undefined && resource instanceof Request ? resource.headers : options.headers);
      if (!headers.has('content-type')) headers.set('content-type',source_body instanceof URLSearchParams ? 'application/x-www-form-urlencoded;charset=UTF-8' : 'text/plain;charset=UTF-8');
      options.headers = headers;
    }
  }
  const trusted_referrer=options.referrer===undefined?request_metadata(resource)?.referrer:undefined;
  const initial_referrer = options.referrer !== undefined ? options.referrer : trusted_referrer??(resource instanceof Request ? resource.referrer : 'about:client');
  delete options.referrer;
  let referrer = initial_referrer;
  if (trusted_referrer===undefined&&referrer !== '' && referrer !== 'about:client') {
    const source = new URL(source_url || input.url || input), requested = new URL(referrer,base || source);
    referrer = source.origin !== 'null' && requested.origin === source.origin ? requested.href : 'about:client';
  }
  if(referrer==='about:client'&&client_referrer!==undefined)referrer=client_referrer;
  if (options.body instanceof ReadableStream) options.duplex = "half";
  const inherited=request_body_view(resource)&&options.body==null;
  if(inherited)assert_request_body_usable(resource);
  const request = new Request(input, options);
  if(inherited)transfer_request_body(resource);
  request.signal.throwIfAborted();
  const reserved = request.keepalive && (snapshot !== null || no_body);
  if (reserved) reserve?.(snapshot?.size || 0);
  const finish=body=>{
  if (request.keepalive && !reserved) reserve?.(body?.byteLength || 0);
  return {
    url: request.url,
    signal: request.signal,
    options: {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body,
      credentials: request.credentials,
      redirect: request.redirect,
      cache: request.cache,
      keepalive: request.keepalive,
      mode: options.mode===undefined?request_metadata(resource)?.mode||request.mode:request.mode,
      referrer,
      referrerPolicy: request.referrerPolicy,
      ...(request_metadata(resource)?.context?{sandstone_request_context:request_metadata(resource).context,destination:''}:{})
    }
  };
  };
  if(/^(GET|HEAD)$/.test(request.method))return finish(undefined);
  if(snapshot)return finish(snapshot);
  if(no_body)return finish(undefined);
  // Firefox may expose a null .body for FormData while arrayBuffer() still contains it.
  return request.arrayBuffer().then(finish);
}
export async function serialize_request(...args){return prepare_request(...args);}
