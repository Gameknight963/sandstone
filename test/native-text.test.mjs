import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {create_css_bridge} from '../src/native/css_bridge.mjs';
const bytes=await readFile(new URL('../vendor/native/css.wasm',import.meta.url));

test('Native text uploads preserve ASCII, BOM, NUL, astral and lone-surrogate source through memory growth',async()=>{
  const core=await create_css_bridge(bytes);
  for(const source of ['abc','a'.repeat(65535),'a'.repeat(65536),'\ufeff'+('世界\0😀\n'.repeat(20000)),'x'.repeat(65536)+'\ud800','\udfff'+'y'.repeat(65536),'z'.repeat(1_000_000)]){
    const before=core.text_stats(),script=core.openJavascript(source),after=core.text_stats();
    assert.equal(script.append([[source.length,source.length,';']]),true);
    assert.equal(script.render().value,source+';');script.close();
    const ascii=source.length>=65536&&!/[^\x00-\x7f]/.test(source);
    assert.equal(after.ascii-before.ascii,+ascii);
    assert.equal(after.utf16-before.utf16,+!ascii);
    assert.equal(core.javascript_stats().active,0);
  }
});

test('C++ ASCII widening preserves every byte and rejects non-ASCII or oversized input',async()=>{
  const {instance}=await WebAssembly.instantiate(bytes,{wasi_snapshot_preview1:{proc_exit(){throw new Error('exit')}},env:{emscripten_notify_memory_growth(){},css_supports(){return 0}}});
  const wasm=instance.exports;wasm._initialize?.();
  const input=Array.from({length:128},(_,i)=>i),expected=String.fromCharCode(...input);
  {
    const output=wasm.reserve_input(expected.length),pointer=wasm.reserve_text_bytes(input.length);
    new Uint8Array(wasm.memory.buffer,pointer,input.length).set(input);
    assert.equal(wasm.widen_ascii(output,input.length),1);
    assert.equal(String.fromCharCode(...new Uint16Array(wasm.memory.buffer,output,expected.length)),expected);
    assert.equal(wasm.widen_ascii(output,input.length+1),0);
  }
  for(const value of [0x80,0xbf,0xc0,0xed,0xff]){
    const output=wasm.reserve_input(1),pointer=wasm.reserve_text_bytes(1);
    new Uint8Array(wasm.memory.buffer,pointer,1)[0]=value;
    assert.equal(wasm.widen_ascii(output,1),0);
  }
  for(let length=0;length<=48;length++){
    const output=wasm.reserve_input(length+2),pointer=wasm.reserve_text_bytes(length);
    const input=new Uint8Array(wasm.memory.buffer,pointer,length),units=new Uint16Array(wasm.memory.buffer,output,length+2);
    input.fill(65);units.fill(0xbeef);assert.equal(wasm.widen_ascii(output,length),1);
    assert.deepEqual([...units.subarray(0,length)],new Array(length).fill(65));
    assert.deepEqual([...units.subarray(length)],[0xbeef,0xbeef]);
    for(let invalid=0;invalid<length;invalid++){
      input[invalid]=0xff;units.fill(0xbeef);assert.equal(wasm.widen_ascii(output,length),0);
      assert.deepEqual([...units.subarray(length)],[0xbeef,0xbeef]);input[invalid]=65;
    }
  }
});

test('Source uploads retain the UTF-16 path when TextEncoder is unavailable',async()=>{
  const original=globalThis.TextEncoder;let core;
  try{globalThis.TextEncoder=undefined;core=await create_css_bridge(bytes);}finally{globalThis.TextEncoder=original;}
  const source='x'.repeat(131072),script=core.openJavascript(source);
  assert.equal(script.append([[source.length,source.length,';']]),true);
  assert.equal(script.render().value,source+';');script.close();
  assert.equal(core.text_stats().ascii,0);assert.equal(core.text_stats().utf16,1);
});
