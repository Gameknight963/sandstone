// Wisp v2 handshake: https://github.com/MercuryWorkshop/wisp-protocol/blob/v2/protocol.md
// Stream multiplexing and flow control remain in libcurl.js's Wisp client.
export function normalize_relay(profile){
  const url=new URL(profile.url);
  if(!['ws:','wss:'].includes(url.protocol)||url.username||url.password||url.hash)throw new TypeError('Enter a ws:// or wss:// relay URL without credentials or a fragment.');
  if(!url.pathname.endsWith('/'))url.pathname+='/';
  if(!['auto','1','2'].includes(profile.protocol)||!['none','password'].includes(profile.auth))throw new TypeError('Invalid relay protocol or authentication.');
  if(profile.auth==='password'&&profile.protocol==='1')throw new TypeError('Password authentication requires Wisp v2.');
  const username=String(profile.username??''),password=String(profile.password??'');
  if(profile.auth==='password'&&(!username||!password))throw new TypeError('Enter a relay username and password.');
  if(new TextEncoder().encode(username).length>255)throw new TypeError('Relay usernames must fit in 255 UTF-8 bytes.');
  return {url:url.href,protocol:profile.protocol,auth:profile.auth,username,password};
}

function client_info(profile,bytes){
  if(bytes.length<7||bytes[5]!==2)throw new Error('The relay sent an unsupported Wisp version.');
  const extensions=new Map();
  for(let offset=7;offset<bytes.length;){
    if(offset+5>bytes.length)throw new Error('Invalid relay extension metadata.');
    const id=bytes[offset],length=new DataView(bytes.buffer,bytes.byteOffset+offset+1,4).getUint32(0,true);
    offset+=5;if(offset+length>bytes.length||extensions.has(id))throw new Error('Invalid relay extension metadata.');
    extensions.set(id,bytes.subarray(offset,offset+length));offset+=length;
  }
  if(profile.auth==='password'){
    if(!extensions.has(2))throw new Error('This relay does not support password authentication.');
    const encoder=new TextEncoder(),username=encoder.encode(profile.username),password=encoder.encode(profile.password);
    const packet=new Uint8Array(13+username.length+password.length);
    packet.set([5,0,0,0,0,2,0,2]);new DataView(packet.buffer).setUint32(8,1+username.length+password.length,true);
    packet[12]=username.length;packet.set(username,13);packet.set(password,13+username.length);return packet;
  }
  if(extensions.get(2)?.[0]||extensions.get(3)?.[0])throw new Error('This relay requires authentication.');
  return new Uint8Array([5,0,0,0,0,2,0]);
}

const close_reason=reason=>reason===0xc0?'Relay username or password was rejected.':reason===0xc2?'Relay authentication is required.':reason===4?'The relay rejected the protocol or authentication settings.':'Relay closed the connection (reason '+reason+').';

export function create_relay_transport(api,input,{WebSocket:NativeWebSocket=globalThis.WebSocket,timeout=15000}={}){
  const profile=normalize_relay(input),sockets=new Set();let connection,disposed=false;
  // SOCKFS appends destinations after a slash, even when the relay endpoint
  // has a query string. Only the native WebSocket uses the actual endpoint.
  const destinationPrefix=profile.url.endsWith('/')?profile.url:profile.url+'/';
  class Connection extends api.wisp.WispConnection{
    connect_ws(){
      this.connecting=true;this.started=performance.now();
      this.ready=new Promise((resolve,reject)=>{this.resolve=resolve;this.reject=reject;});
      // A connection can fail before its first stream is attached.
      this.ready.catch(()=>{});
      this.timer=setTimeout(()=>this.fail(new Error('Relay connection timed out.')),timeout);
      this.open_socket(profile.protocol!=='1');
    }
    open_socket(v2){
      let ws;
      try{ws=v2?new NativeWebSocket(profile.url,'wisp-v2'):new NativeWebSocket(profile.url);}
      catch{this.fail(new Error('Could not open the relay WebSocket.'));return;}
      this.ws=ws;ws.binaryType='arraybuffer';let received=false,info=false,retried=false;
      const failed=()=>{
        if(ws!==this.ws||this.ended||retried)return;
        // Some v1 servers reject an offered WebSocket subprotocol outright.
        // Never downgrade a connection carrying credentials or explicit v2.
        if(v2&&!received&&profile.protocol==='auto'&&profile.auth==='none'){
          retried=true;try{ws.close();}catch{}this.open_socket(false);
        }else this.fail(new Error('Could not connect to the relay.'));
      };
      ws.addEventListener('error',failed);
      ws.addEventListener('close',()=>{
        if(ws!==this.ws||this.ended||retried)return;
        if(!this.connected){failed();return;}
        this.fail(new Error('The relay connection was closed.'));
      });
      ws.addEventListener('message',event=>{
        if(ws!==this.ws||this.ended)return;
        try{
          received=true;const bytes=new Uint8Array(event.data);
          if(bytes.length<5)throw new Error('Invalid relay packet.');
          const id=new DataView(bytes.buffer,bytes.byteOffset+1,4).getUint32(0,true);
          if(bytes[0]===4&&id===0)throw new Error(close_reason(bytes[5]));
          if(this.connected){this.on_ws_msg(event);return;}
          if(id!==0)throw new Error('The relay sent data before completing its handshake.');
          if(bytes[0]===5){
            if(info||!v2)throw new Error('Unexpected relay handshake.');
            ws.send(client_info(profile,bytes));info=true;return;
          }
          if(bytes[0]!==3||bytes.length!==9)throw new Error('Invalid relay handshake.');
          if(!info&&(profile.protocol==='2'||profile.auth==='password'))throw new Error('This connection requires Wisp v2; the relay only offered v1.');
          this.on_ws_msg(event);this.connected=true;this.connecting=false;this.version=info?'2':'1';
          this.connectMs=performance.now()-this.started;clearTimeout(this.timer);this.resolve(this);
          this.dispatchEvent(new Event('open'));
        }catch(error){this.fail(error);}
      });
    }
    fail(error){
      if(this.ended)return;this.ended=true;this.error=error;clearTimeout(this.timer);
      this.reject(error);this.on_ws_close();try{this.ws?.close();}catch{}
      this.dispatchEvent(new Event('error'));this.dispatchEvent(new Event('close'));
    }
  }
  function get_connection(){
    if(disposed)throw new Error('Relay connection is closed.');
    if(!connection||connection.ended)connection=new Connection(destinationPrefix);
    return connection;
  }
  class RelaySocket extends EventTarget{
    constructor(url){
      super();this.url=url;this.binaryType='blob';this.readyState=0;this.stream=null;
      this.CONNECTING=0;this.OPEN=1;this.CLOSING=2;this.CLOSED=3;
      if(!url.startsWith(destinationPrefix))throw new TypeError('Unexpected relay destination.');
      const destination=url.slice(destinationPrefix.length),separator=destination.lastIndexOf(':');
      const host=destination.slice(0,separator).replace(/^\[|\]$/g,''),port=Number(destination.slice(separator+1));
      if(separator<1||!host||!Number.isInteger(port)||port<1||port>65535)throw new TypeError('Invalid relay destination.');
      sockets.add(this);
      try{
        const current=get_connection();this.connection=current;
        current.ready.then(()=>{
          if(this.readyState!==0)return;
          this.stream=current.create_stream(host,port);
          this.stream.addEventListener('message',event=>{
            if(this.readyState!==1)return;
            const bytes=event.data;
            const data=this.binaryType==='arraybuffer'?(bytes.byteOffset===0&&bytes.byteLength===bytes.buffer.byteLength?bytes.buffer:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)):new Blob([bytes]);
            this.emit(new MessageEvent('message',{data}));
          });
          this.stream.addEventListener('close',()=>this.finish());
          this.readyState=1;this.emit(new Event('open'));
        }).catch(()=>{if(this.readyState===0){this.emit(new Event('error'));this.finish();}});
      }catch{queueMicrotask(()=>{if(this.readyState===0){this.emit(new Event('error'));this.finish();}});}
    }
    emit(event){this['on'+event.type]?.call(this,event);this.dispatchEvent(event);}
    finish(){if(this.readyState===3)return;this.readyState=3;sockets.delete(this);this.emit(new Event('close'));}
    send(data){
      if(this.readyState!==1)throw new DOMException('Relay socket is not open','InvalidStateError');
      if(typeof data==='string')data=new TextEncoder().encode(data);
      else if(ArrayBuffer.isView(data))data=new Uint8Array(data.buffer,data.byteOffset,data.byteLength).slice();
      else if(data instanceof ArrayBuffer)data=new Uint8Array(data.slice(0));
      else throw new TypeError('Relay sockets require strings or binary buffers.');
      this.stream.send(data);
    }
    close(){if(this.readyState===3)return;try{this.stream?.close(2);}catch{}this.finish();}
    get bufferedAmount(){return this.stream?.send_buffer.reduce((size,bytes)=>size+bytes.byteLength,0)??0;}
    get extensions(){return '';}
    get protocol(){return 'binary';}
  }
  return {profile,Socket:RelaySocket,ready:()=>get_connection().ready,
    get connection(){return connection;},
    close(){if(disposed)return;disposed=true;for(const socket of [...sockets])socket.close();connection?.fail(new Error('Relay connection closed.'));}
  };
}
