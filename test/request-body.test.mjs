import test from 'node:test';
import assert from 'node:assert/strict';
import {create_request_class} from '../src/frame/request.mjs';
import {serialize_request} from '../src/frame/polyfill/request.mjs';
const NativeRequest=globalThis.Request,nativeUsed=Object.getOwnPropertyDescriptor(NativeRequest.prototype,'bodyUsed').get;
function legacy_request_class(){
  class HiddenBodyRequest extends NativeRequest{get body(){return null;}}
  try{globalThis.Request=HiddenBodyRequest;return create_request_class(()=> 'https://body.test/',()=> 'https://body.test/');}
  finally{globalThis.Request=NativeRequest;}
}

test('Hidden Request bodies expose lazy streams with native locking, disturbance and independent clones',async()=>{
  const Request=legacy_request_class(),request=new Request('/post',{method:'POST',body:'posted 😀'}),clone=request.clone();
  assert.ok(request.body instanceof ReadableStream);assert.equal(request.bodyUsed,false);assert.equal(nativeUsed.call(request),false);
  assert.equal(await clone.text(),'posted 😀');assert.equal(request.bodyUsed,false);
  const reader=request.body.getReader();assert.equal(request.body.locked,true);assert.equal(request.bodyUsed,false);
  assert.throws(()=>request.clone(),TypeError);await assert.rejects(request.text(),TypeError);
  const pending=reader.read();assert.equal(request.bodyUsed,true);
  const first=await pending;assert.equal(new TextDecoder().decode(first.value),'posted 😀');assert.equal(first.done,false);
  assert.equal((await reader.read()).done,true);reader.releaseLock();
  assert.equal(nativeUsed.call(request),true);await assert.rejects(request.arrayBuffer(),TypeError);
});

test('Request copies transfer the hidden body while explicit replacements leave it alone',async()=>{
  const Request=legacy_request_class(),request=new Request('/post',{method:'POST',body:'original',referrer:'/source'});
  const copy=new Request(request);assert.equal(request.bodyUsed,true);assert.equal(request.body.locked,true);
  assert.equal(copy.referrer,'https://body.test/source');assert.equal(await copy.text(),'original');
  await assert.rejects(request.text(),TypeError);assert.throws(()=>request.clone(),TypeError);
  const replacement=new Request(request,{body:'replacement'});assert.equal(await replacement.text(),'replacement');
  const fresh=new Request('/post',{method:'POST',body:'fresh'}),reader=fresh.body.getReader();
  const override=new Request(fresh,{body:'new'});assert.equal(await override.text(),'new');assert.equal(fresh.bodyUsed,false);
  reader.releaseLock();assert.equal(await fresh.text(),'fresh');
});

test('Cancelled or locked hidden bodies cannot be reused by constructors, clones or fetch serialization',async()=>{
  const Request=legacy_request_class(),cancelled=new Request('/post',{method:'POST',body:'cancelled'});
  await cancelled.body.cancel();assert.equal(cancelled.bodyUsed,true);assert.equal(nativeUsed.call(cancelled),false);
  assert.throws(()=>new Request(cancelled),TypeError);assert.throws(()=>cancelled.clone(),TypeError);
  await assert.rejects(serialize_request(cancelled,{},'https://body.test/'),TypeError);
  const locked=new Request('/post',{method:'POST',body:'locked'}),reader=locked.body.getReader();
  await assert.rejects(serialize_request(locked,{},'https://body.test/'),TypeError);
  assert.throws(()=>new Request(locked),TypeError);reader.releaseLock();assert.equal(await locked.text(),'locked');
});

test('Fetch serialization transfers hidden bytes once and retains explicit empty replacements',async()=>{
  const Request=legacy_request_class(),request=new Request('/post',{method:'POST',body:'pass through',credentials:'omit'});
  const serialized=await serialize_request(request,{},'https://body.test/');
  assert.equal(new TextDecoder().decode(serialized.options.body),'pass through');assert.equal(serialized.options.credentials,'omit');
  assert.equal(request.bodyUsed,true);assert.equal(request.body.locked,true);await assert.rejects(request.text(),TypeError);
  const fresh=new Request('/post',{method:'POST',body:'original'});
  const empty=await serialize_request(fresh,{body:''},'https://body.test/');assert.equal(empty.options.body.byteLength,0);
  assert.equal(fresh.bodyUsed,false);assert.equal(await fresh.text(),'original');
});

test('Hidden multipart bodies keep their original boundary, binary data and current MIME headers',async()=>{
  const Request=legacy_request_class(),data=new FormData();data.append('field','value');data.append('file',new Blob([new Uint8Array([0,2,255])]),'bytes.bin');
  const request=new Request('/post',{method:'POST',body:data}),copy=request.clone(),parsed=await copy.formData();
  assert.equal(parsed.get('field'),'value');assert.equal(parsed.get('file').name,'bytes.bin');
  assert.deepEqual([...new Uint8Array(await parsed.get('file').arrayBuffer())],[0,2,255]);
  const boundary=request.headers.get('content-type').split('boundary=')[1],raw=await request.text();assert.ok(raw.includes('--'+boundary));
  const blobRequest=new Request('/post',{method:'POST',body:'value'});blobRequest.headers.set('content-type','APPLICATION/JSON');
  assert.equal((await blobRequest.blob()).type,'application/json');
  const invalid=new Request('/post',{method:'POST',body:'value'});invalid.headers.delete('content-type');await assert.rejects(invalid.formData(),TypeError);
});

test('Hidden byte bodies are snapshotted, empty bodies remain distinct, and inherited body getters run once',async()=>{
  const Request=legacy_request_class(),bytes=new Uint8Array([0,1,2,3]);let reads=0;
  const request=new Request('/post',Object.create({method:'POST',get body(){reads++;return bytes.subarray(1,3);}}));bytes.fill(9);
  assert.equal(reads,1);assert.deepEqual([...new Uint8Array(await request.arrayBuffer())],[1,2]);
  assert.equal(new Request('/post',{method:'POST'}).body,null);assert.equal(new Request('/post',{method:'POST',body:null}).body,null);
  const empty=new Request('/post',{method:'POST',body:''});assert.ok(empty.body);assert.equal((await empty.arrayBuffer()).byteLength,0);
});

test('Constructor option getters cannot move a body they lock during dictionary conversion',async()=>{
  const Request=legacy_request_class(),source=new Request('/post',{method:'POST',body:'preserved'});let reader;
  assert.throws(()=>new Request(source,{get headers(){reader=source.body.getReader();return undefined;}}),TypeError);
  assert.equal(source.bodyUsed,false);assert.equal(nativeUsed.call(source),false);
  assert.equal(new TextDecoder().decode((await reader.read()).value),'preserved');reader.releaseLock();
});

test('Hidden Blob streams can be cancelled after reading while an independent clone remains usable',async()=>{
  const Request=legacy_request_class(),bytes=Uint8Array.from({length:200000},(_,i)=>i%251);
  const request=new Request('/post',{method:'POST',body:new Blob([bytes])}),copy=request.clone(),reader=request.body.getReader();
  const first=await reader.read();assert.equal(first.done,false);assert.ok(first.value.length>0);
  await reader.cancel('stop');reader.releaseLock();assert.equal(request.bodyUsed,true);
  await assert.rejects(request.text(),TypeError);
  assert.deepEqual(new Uint8Array(await copy.arrayBuffer()),bytes);
});

test('Serialization distinguishes absent POST bodies from explicit empty bodies, including copies and keepalive',async()=>{
  const Request=legacy_request_class();
  for(const keepalive of [false,true]){
    const reservations=[],args=['https://body.test/',undefined,size=>reservations.push(size)];
    const direct=await serialize_request('/post',{method:'POST',keepalive},...args);assert.equal(direct.options.body,undefined);
    const request=new Request('/post',{method:'POST',keepalive}),copy=new Request(request.clone());
    const serialized=await serialize_request(copy,{},...args);assert.equal(serialized.options.body,undefined);assert.equal(copy.bodyUsed,false);
    const empty=await serialize_request('/post',{method:'POST',keepalive,body:''},...args);
    assert.equal(empty.options.body.size??empty.options.body.byteLength,0);
    assert.deepEqual(reservations,keepalive?[0,0,0]:[]);
  }
});
