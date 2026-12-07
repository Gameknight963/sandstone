import test from 'node:test';
import assert from 'node:assert/strict';
import {create_relay_transport,normalize_relay} from '../src/host/relay_transport.mjs';

const base={url:'wss://relay.example/',protocol:'auto',auth:'none',username:'',password:''};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const cont=new Uint8Array([3,0,0,0,0,16,0,0,0]);
const info=new Uint8Array([5,0,0,0,0,2,0,2,1,0,0,0,1]);
function fixture(profile=base,options={}){
  const sockets=[];
  class Socket extends EventTarget{
    constructor(url,protocol){super();this.url=url;this.protocol=protocol;this.sent=[];sockets.push(this);}
    send(bytes){this.sent.push(bytes.slice());}
    close(){this.closed=true;this.dispatchEvent(new Event('close'));}
    packet(bytes){this.dispatchEvent(new MessageEvent('message',{data:bytes.buffer}));}
  }
  class Connection extends EventTarget{
    constructor(){super();this.active_streams={};this.connect_ws();}
    on_ws_msg(event){this.max_buffer_size=new DataView(event.data).getUint32(5,true);}
    on_ws_close(){this.connected=false;this.connecting=false;for(const stream of Object.values(this.active_streams))stream.dispatchEvent(new Event('close'));}
    create_stream(host,port){
      const stream=new EventTarget();Object.assign(stream,{host,port,send_buffer:[],send(bytes){stream.last=bytes;},close(){stream.dispatchEvent(new Event('close'));}});
      this.active_streams[Object.keys(this.active_streams).length]=stream;return stream;
    }
  }
  const transport=create_relay_transport({wisp:{WispConnection:Connection}},profile,{WebSocket:Socket,...options});
  return {transport,sockets};
}

test('Relay settings normalize endpoints and reject incompatible authentication before connecting',()=>{
  assert.equal(normalize_relay({...base,url:'wss://relay.example/path'}).url,'wss://relay.example/path/');
  for(const profile of [{...base,url:'https://relay.example/'},{...base,url:'wss://user:pass@relay.example/'},{...base,auth:'password',protocol:'1'},{...base,auth:'password',username:'user'},{...base,auth:'password',username:'\u00e9'.repeat(128),password:'secret'}])assert.throws(()=>normalize_relay(profile));
});

test('Wisp v2 sends UTF-8 credentials only after advertised password support and waits for acceptance',async()=>{
  const {transport,sockets}=fixture({...base,auth:'password',username:'\u00e9',password:'secret'});
  try{
    const ready=transport.ready();assert.equal(sockets[0].protocol,'wisp-v2');assert.equal(sockets[0].sent.length,0);
    sockets[0].packet(info);const packet=sockets[0].sent[0];assert.equal(packet[12],2);
    assert.equal(new TextDecoder().decode(packet.subarray(13)),'\u00e9secret');
    assert.equal(transport.connection.connected,undefined);sockets[0].packet(cont);await ready;
    assert.equal(transport.connection.version,'2');assert.equal(transport.connection.max_buffer_size,16);
  }finally{transport.close();}
});

test('Auto accepts v1 and retries a rejected subprotocol without credentials',async()=>{
  const {transport,sockets}=fixture();
  try{
    const ready=transport.ready();sockets[0].dispatchEvent(new Event('error'));
    assert.equal(sockets.length,2);assert.equal(sockets[1].protocol,undefined);
    sockets[1].packet(cont);await ready;assert.equal(transport.connection.version,'1');
  }finally{transport.close();}
});

test('Explicit v2 and authenticated profiles never silently downgrade or send credentials to v1',async()=>{
  for(const profile of [{...base,protocol:'2'},{...base,auth:'password',username:'user',password:'secret'}]){
    const {transport,sockets}=fixture(profile);const ready=transport.ready();sockets[0].packet(cont);
    await assert.rejects(ready,/requires Wisp v2/);assert.equal(sockets.length,1);assert.equal(sockets[0].sent.length,0);transport.close();
  }
  const {transport,sockets}=fixture({...base,auth:'password',username:'user',password:'secret'});
  const ready=transport.ready();sockets[0].dispatchEvent(new Event('error'));await assert.rejects(ready,/Could not connect/);assert.equal(sockets.length,1);transport.close();
});

test('Authentication rejection is reported and required or malformed extensions prevent a connection',async()=>{
  for(const packet of [info,new Uint8Array([5,0,0,0,0,2,0,4,10,0,0,0])]){
    const {transport,sockets}=fixture();const ready=transport.ready();sockets[0].packet(packet);await assert.rejects(ready);assert.equal(sockets[0].sent.length,0);transport.close();
  }
  const {transport,sockets}=fixture({...base,auth:'password',username:'user',password:'wrong'});
  const ready=transport.ready();sockets[0].packet(info);sockets[0].packet(new Uint8Array([4,0,0,0,0,192]));
  await assert.rejects(ready,/username or password was rejected/);assert.equal(transport.connection.connected,false);transport.close();
});

test('Relay sockets share their authenticated connection, snapshot byte views and cancel pending opens',async()=>{
  const {transport,sockets}=fixture();
  const first=new transport.Socket(base.url+'[::1]:443');first.binaryType='arraybuffer';
  const cancelled=new transport.Socket(base.url+'example.com:80');let opened=false;cancelled.onopen=()=>opened=true;cancelled.close();
  sockets[0].packet(cont);await tick();assert.equal(opened,false);assert.equal(first.readyState,1);assert.equal(sockets.length,1);
  assert.equal(first.stream.host,'::1');assert.equal(first.stream.port,443);
  const source=new Uint8Array([1,2,3,4]);first.send(new DataView(source.buffer,1,2));source.fill(0);assert.deepEqual(first.stream.last,new Uint8Array([2,3]));
  let received;first.onmessage=event=>received=new Uint8Array(event.data);
  first.stream.dispatchEvent(new MessageEvent('message',{data:new Uint8Array([9,8,7]).subarray(1,2)}));assert.deepEqual(received,new Uint8Array([8]));
  transport.close();assert.equal(first.readyState,3);assert.equal(cancelled.readyState,3);assert.equal(sockets[0].closed,true);
});

test('A stalled relay handshake times out and releases waiting sockets',async()=>{
  const {transport}=fixture(base,{timeout:5});const ready=transport.ready();
  const socket=new transport.Socket(base.url+'example.com:443');await assert.rejects(ready,/timed out/);await tick();assert.equal(socket.readyState,3);transport.close();
});

test('Relay endpoint query strings stay on the native socket and do not corrupt destinations',async()=>{
  const url='wss://relay.example/path/?token=value',profile={...base,url};
  const {transport,sockets}=fixture(profile);const socket=new transport.Socket(url+'/example.com:443');
  assert.equal(sockets[0].url,url);sockets[0].packet(cont);await tick();
  assert.equal(socket.stream.host,'example.com');assert.equal(socket.stream.port,443);transport.close();
});
