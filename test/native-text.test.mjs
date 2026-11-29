import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {create_css_bridge} from '../src/native/css_bridge.mjs';
const bytes=await readFile(new URL('../vendor/native/css.wasm',import.meta.url));

test('Native text uploads preserve ASCII, BOM, NUL, astral and lone-surrogate source through memory growth',async()=>{
  const core=await create_css_bridge(bytes);
  for(const source of ['abc','a'.repeat(4096),'\ufeff'+('世界\0😀\n'.repeat(2048)),'x'.repeat(4096)+'\ud800','\udfff'+'y'.repeat(4096),'z'.repeat(1_000_000)]){
    const before=core.text_stats(),script=core.openJavascript(source),after=core.text_stats();
    assert.equal(script.append([[source.length,source.length,';']]),true);
    assert.equal(script.render().value,source+';');script.close();
    const ascii=source.length>=4096&&!/[^\x00-\x7f]/.test(source);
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
});

test('Source uploads retain the UTF-16 path when TextEncoder is unavailable',async()=>{
  const original=globalThis.TextEncoder;let core;
  try{globalThis.TextEncoder=undefined;core=await create_css_bridge(bytes);}finally{globalThis.TextEncoder=original;}
  const source='x'.repeat(8192),script=core.openJavascript(source);
  assert.equal(script.append([[source.length,source.length,';']]),true);
  assert.equal(script.render().value,source+';');script.close();
  assert.equal(core.text_stats().ascii,0);assert.equal(core.text_stats().utf16,1);
});
