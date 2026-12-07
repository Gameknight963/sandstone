import test from 'node:test';
import assert from 'node:assert/strict';
import {create_relay_preferences,obscure_relay_password,reveal_relay_password} from '../example/relay-preferences.mjs';

test('Saved relay passwords are salted, reversible and preserve Unicode and binary code units',()=>{
  for(const password of ['', 'unique-relay-password-2379', '\u4e16\u754c\ud83d\ude00\ud800\0\udfff']){
    const encoded=obscure_relay_password(password);assert.equal(reveal_relay_password(encoded),password);
    if(password){assert.ok(!encoded.includes(password));assert.notEqual(obscure_relay_password(password),encoded);}
  }
  assert.throws(()=>reveal_relay_password('plaintext'));
  assert.throws(()=>reveal_relay_password('o1:AA=='));
  const encoded=obscure_relay_password('corruption');const binary=atob(encoded.slice(3));
  assert.throws(()=>reveal_relay_password('o1:'+btoa(binary.slice(0,-1)+String.fromCharCode(binary.charCodeAt(binary.length-1)^1))));
});

test('Relay preferences restore profiles, selections and passwords without plaintext at rest',()=>{
  let raw=null;const storage={getItem(){return raw;},setItem(key,value){assert.equal(key,'sandstone_relays');raw=value;}};
  const store=create_relay_preferences('wss://default.example/',()=>storage),state=store.load();
  state.profiles.push({id:2,name:'Private',url:'wss://private.example/',protocol:'2',auth:'password',username:'user',password:'password-not-plaintext-785'});
  state.selected=2;state.active=1;assert.equal(store.save(state),true);
  assert.ok(!raw.includes(state.profiles[1].password));assert.equal(JSON.parse(raw).profiles[1].password,undefined);
  assert.deepEqual(store.load(),state);
  assert.equal(create_relay_preferences('wss://other-default.example/',()=>storage).load().profiles[1].password,state.profiles[1].password);
  state.profiles=[];state.selected=null;state.active=null;assert.equal(store.save(state),true);assert.deepEqual(store.load(),state);
});

test('Denied storage stays usable and damaged credentials do not erase a relay profile',()=>{
  const denied=create_relay_preferences('wss://default.example/',()=>{throw new Error('denied');});
  const state=denied.load();assert.equal(state.profiles.length,1);assert.equal(denied.save(state),false);
  const saved={version:1,profiles:[{...state.profiles[0],passwordObfuscated:'broken',password:undefined}],selected:1,active:1};
  const store=create_relay_preferences('wss://default.example/',()=>({getItem:()=>JSON.stringify(saved)}));
  assert.equal(store.load().profiles.length,1);assert.equal(store.load().profiles[0].password,'');
});

test('Malformed relay entries do not discard other saved profiles',()=>{
  const valid={id:7,name:'Saved relay',url:'wss://saved.example',protocol:'auto',auth:'none',username:'',passwordObfuscated:''};
  const record={version:1,profiles:[null,{...valid,id:3,url:'invalid'},valid,{...valid}],selected:3,active:7};
  const store=create_relay_preferences('wss://default.example/',()=>({getItem:()=>JSON.stringify(record)}));
  const restored=store.load();
  assert.equal(restored.profiles.length,1);assert.equal(restored.profiles[0].url,'wss://saved.example/');
  assert.equal(restored.selected,7);assert.equal(restored.active,7);
});
