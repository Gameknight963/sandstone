// Keep native body, header, signal and validation behavior while resolving URLs
// against the virtual document or worker rather than its sandbox blob URL.
import {request_metadata,remember_request} from '../request_metadata.mjs';
import {request_body_view,request_body_stream,request_body_used,request_body_presence,remember_request_body_presence,assert_request_body_usable,expose_request_body,transfer_request_body,consume_request_body} from '../request_body.mjs';
export function create_request_class(base,source=base) {
  const NativeRequest=globalThis.Request,referrers=new WeakMap();
  class Request extends NativeRequest {
    constructor(input,init=undefined) {
      if(!arguments.length){super();return;}
      if(init!=null&&!['object','function'].includes(typeof init))throw new TypeError('Request options must be an object');
      const explicit_referrer=init?.referrer;
      let referrer=explicit_referrer!==undefined?String(explicit_referrer):input instanceof NativeRequest?input.referrer:'about:client';
      if(referrer!==''&&referrer!=='about:client'){
        const url=new URL(referrer,base());
        const origin=new URL(source()).origin;
        if(origin==='null'||url.origin!==origin)referrer='about:client';
        else referrer=url.href;
      }
      // The native realm has an opaque origin and would discard a valid
      // virtual referrer. Preserve it alongside the otherwise native request.
      let explicit_mode,explicit_body,body_seen=false;
      const inherited=request_body_view(input);
      const options=new Proxy(init||{},{get(target,key){
        if(key==='referrer')return undefined;
        const value=Reflect.get(target,key,target);
        if(key==='mode')explicit_mode=value;
        if(key==='body'){explicit_body=value;body_seen=true;}
        if(inherited&&body_seen&&explicit_body==null)assert_request_body_usable(input);
        return value;
      }});
      super(input instanceof NativeRequest?input:new URL(input,base()).href,options);
      remember_request_body_presence(this,/^(GET|HEAD)$/.test(super.method)?false:explicit_body!=null||super.body!=null?true:input instanceof NativeRequest?request_body_presence(input):false);
      if(inherited&&explicit_body==null)transfer_request_body(input);
      if(super.body==null&&(inherited&&explicit_body==null||explicit_body!=null&&!(explicit_body instanceof ReadableStream)))expose_request_body(this);
      referrers.set(this,referrer);
      if(input instanceof NativeRequest&&request_metadata(input)){
        const metadata={...request_metadata(input)};
        delete metadata.destination;
        if(explicit_referrer!==undefined)delete metadata.referrer;
        if(explicit_mode!==undefined)delete metadata.mode;
        remember_request(this,metadata);
      }
    }
    get referrer(){return request_metadata(this)?.referrer??(referrers.has(this)?referrers.get(this):super.referrer);}
    get destination(){return request_metadata(this)?.destination??super.destination;}
    get mode(){return request_metadata(this)?.mode??super.mode;}
    get body(){const body=request_body_stream(this)??super.body;if(body===undefined){void super.bodyUsed;return null;}return body;}
    get bodyUsed(){return request_body_used(this)??super.bodyUsed;}
    clone(){
      assert_request_body_usable(this);
      const copy=super.clone();
      Object.setPrototypeOf(copy,Request.prototype);
      remember_request_body_presence(copy,request_body_presence(this));
      if(request_body_view(this))expose_request_body(copy);
      referrers.set(copy,this.referrer);
      if(request_metadata(this))remember_request(copy,request_metadata(this));
      return copy;
    }
  };
  for(const name of ['body','bodyUsed'])Object.defineProperty(Request.prototype,name,{enumerable:true});
  for(const name of ['arrayBuffer','blob','bytes','formData','json','text']){
    const native=NativeRequest.prototype[name];if(typeof native!=='function')continue;
    const method={[name](...args){return consume_request_body(this,name,args)??Reflect.apply(native,this,args);}}[name];
    Object.defineProperty(Request.prototype,name,{value:method,writable:true,configurable:true,enumerable:true});
  }
  return Request;
}
