// Some browsers retain Request bytes but expose no body stream. Keep the native
// request as the source of truth, including multipart boundaries, and expose a
// lazy Response-backed stream only for those requests whose body is known.
const NativeRequest=globalThis.Request,NativeResponse=globalThis.Response,NativeStream=globalThis.ReadableStream;
const views=new WeakMap();
const presence=new WeakMap();
const used=Object.getOwnPropertyDescriptor(NativeRequest.prototype,'bodyUsed').get;
const headers=Object.getOwnPropertyDescriptor(NativeRequest.prototype,'headers').get;
const responseBody=Object.getOwnPropertyDescriptor(NativeResponse.prototype,'body').get;
const responseUsed=Object.getOwnPropertyDescriptor(NativeResponse.prototype,'bodyUsed').get;
const read=NativeRequest.prototype.blob,blobStream=Blob.prototype.stream,headerGet=Headers.prototype.get,headerSet=Headers.prototype.set,headerDelete=Headers.prototype.delete;
const responseMethods=Object.fromEntries(['arrayBuffer','blob','bytes','formData','json','text'].map(name=>[name,NativeResponse.prototype[name]]));
const view_body=view=>responseBody.call(view.response);
const unusable=()=>new TypeError('Request body is already used or locked');

export const request_body_view=request=>views.get(request);
export const request_body_presence=request=>presence.get(request);
export function remember_request_body_presence(request,value){if(value!==undefined)presence.set(request,!!value);}
export function request_body_used(request){
  const view=views.get(request);
  return view?view.transferred||responseUsed.call(view.response)||used.call(request):undefined;
}
export function assert_request_body_usable(request){
  const view=views.get(request);
  if(view&&(request_body_used(request)||view_body(view).locked))throw unusable();
}
export function request_body_stream(request){const view=views.get(request);return view?view_body(view):undefined;}

export function expose_request_body(request){
  let reader,cancelled=false;
  const stream=new NativeStream({
    async pull(controller){
      if(!reader){
        const blob=await read.call(request);if(cancelled)return;
        reader=blobStream.call(blob).getReader();
      }
      const chunk=await reader.read();if(cancelled)return;
      if(chunk.done){reader.releaseLock();controller.close();}else controller.enqueue(chunk.value);
    },
    cancel(reason){cancelled=true;return reader?.cancel(reason).finally(()=>reader.releaseLock());}
  },{highWaterMark:0});
  views.set(request,{response:new NativeResponse(stream),transferred:false});
}

// The native constructor has already moved the backing body into its new
// request. Retire the old public stream without reading the moved bytes.
export function transfer_request_body(request){
  const view=views.get(request);if(!view)return;
  view.transferred=true;
  const body=view_body(view);
  if(!body.locked){body.cancel().catch(()=>{});view.reader=body.getReader();}
}

export function consume_request_body(request,method,args){
  const view=views.get(request);if(!view)return;
  if(request_body_used(request)||view_body(view).locked)return Promise.reject(unusable());
  const type=headerGet.call(headers.call(request),'content-type'),target=view.response.headers;
  if(type===null)headerDelete.call(target,'content-type');else headerSet.call(target,'content-type',type);
  return Reflect.apply(responseMethods[method],view.response,args);
}
