import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {SharedActorCoordinator} from '../src/shared_worker/coordinator.mjs';

const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check){const limit=Date.now()+3000;while(!check()){if(Date.now()>limit)throw new Error('Coordinator condition timed out');await tick();}}
function fixture(prepare){
  const peers=new Set(),services=[],state={instance:'11111111111111111111111111111111',phase:'bootstrap',initializations:0,clients:0,preparations:0,closed:0};
  const owners={registry:{ids:new Map()},async acquire(ui,document,descriptor){
    if(!this.registry.ids.has('actor'))this.registry.ids.set('actor',{descriptor,controller:new AbortController()});
    const pair=new MessageChannel(),client=++state.clients;peers.add(pair.port2);
    pair.port2.postMessage({sandstone_actor:'private',type:'hello',instance:state.instance,phase:state.phase});
    if(state.phase==='ready'){pair.port2.postMessage({initial:client});pair.port2.onmessage=event=>pair.port2.postMessage(event.data);}
    else pair.port2.onmessage=event=>{
      if(event.data.type!=='initialize')return;state.initializations++;state.phase='ready';state.control=pair.port2;for(const port of event.ports)port.close();
      pair.port2.postMessage({sandstone_actor:'private',instance:state.instance,type:'ready'});
    };
    return {id:'actor',client,port:pair.port1,profile:{nonce:'private'}};
  },release(){return 1;},closeWorker(id){const entry=this.registry.ids.get(id);if(!entry)return false;this.registry.ids.delete(id);entry.controller.abort();return true;}};
  const manager=new SharedActorCoordinator({owners,prepare:async(...args)=>{
    state.preparations++;if(prepare)await prepare(...args);
    const pair=new MessageChannel();services.push(pair.port1);return {port:pair.port2,runtime:'trusted runtime',options:{},profile:{url:'https://coordinator.test/entry.js'},close(){state.closed++;pair.port1.close();}};
  }});
  const clients=[];
  const connect=(ui,document)=>{const channel=new MessageChannel();clients.push(channel.port2);return {port:channel.port2,ready:manager.connect(ui,document,{url:'https://coordinator.test/entry.js'}, {},channel.port1)};};
  return {manager,owners,state,connect,close(){manager.close();for(const peer of peers)peer.close();for(const service of services)service.close();for(const client of clients)client.close();}};
}

test('Shared actor clients coalesce initialization while preserving immediate messages and bidirectional ports',async()=>{
  const held=deferred(),value=fixture(()=>held.promise);
  try{
    const first=value.connect('a','first'),second=value.connect('b','second');
    await until(()=>value.state.preparations===1&&value.state.clients===2);held.resolve();
    const initialA=once(first.port,'message'),initialB=once(second.port,'message');
    const [a,b]=await Promise.all([first.ready,second.ready]);assert.equal(a.id,b.id);assert.notEqual(a.connection,b.connection);
    assert.equal(value.state.preparations,1);assert.equal(value.state.initializations,1);
    assert.ok((await initialA)[0].initial);assert.ok((await initialB)[0].initial);
    const echoed=once(first.port,'message');first.port.postMessage({value:'client'});assert.deepEqual((await echoed)[0],{value:'client'});
  }finally{value.close();}
});

test('Retiring the creating document does not cancel initialization owned by another waiting UI',async()=>{
  const held=deferred(),value=fixture(()=>held.promise);
  try{
    const first=value.connect('a','old'),second=value.connect('b','live');first.ready.catch(()=>{});
    await until(()=>value.state.preparations===1&&value.state.clients===2);value.manager.release('a','old');await assert.rejects(first.ready,{name:'AbortError'});
    held.resolve();await second.ready;assert.equal(value.state.initializations,1);assert.equal(value.state.closed,0);
  }finally{value.close();}
});

test('Failed scope preparation rejects all waiting clients and forgets the native scope',async()=>{
  const held=deferred(),error=new Error('Preparation failed'),value=fixture(async()=>{await held.promise;throw error;});
  try{
    const first=value.connect('a','first'),second=value.connect('b','second');first.ready.catch(()=>{});second.ready.catch(()=>{});
    await until(()=>value.state.preparations===1&&value.state.clients===2);held.resolve();
    await assert.rejects(first.ready,value=>value===error);await assert.rejects(second.ready,value=>value===error);
    assert.equal(value.manager.instances.size,0);assert.equal(value.owners.registry.ids.size,0);
  }finally{value.close();}
});

test('A replacement native instance reinitializes within the same logical actor and closes its old service',async()=>{
  const value=fixture();
  try{
    const first=value.connect('a','first');await first.ready;
    value.state.phase='bootstrap';value.state.instance='22222222222222222222222222222222';
    const second=value.connect('b','second');const result=await second.ready;
    assert.equal(result.id,'actor');assert.equal(value.state.preparations,2);assert.equal(value.state.initializations,2);assert.equal(value.state.closed,1);
  }finally{value.close();}
});

test('Closing a logical scope aborts preparation and disposes a late result without initializing it',async()=>{
  const held=deferred();let signal;
  const value=fixture(async(_,__,options)=>{signal=options.signal;await held.promise;});
  try{
    const first=value.connect('a','first'),second=value.connect('b','second');first.ready.catch(()=>{});second.ready.catch(()=>{});
    await until(()=>value.state.preparations===1&&value.state.clients===2);
    value.owners.closeWorker('actor');
    await assert.rejects(first.ready,{name:'AbortError'});await assert.rejects(second.ready,{name:'AbortError'});
    assert.equal(signal.aborted,true);assert.equal(value.manager.instances.size,0);assert.equal(value.manager.calls.size,0);
    held.resolve();await until(()=>value.state.closed===1);
    assert.equal(value.state.initializations,0);assert.equal(value.state.closed,1);
  }finally{held.resolve();value.close();}
});

test('Runtime scope errors retire every connected client and release its service',async()=>{
  const value=fixture();
  try{
    await Promise.all([value.connect('a','first').ready,value.connect('b','second').ready]);
    assert.equal(value.manager.calls.size,2);
    value.state.control.postMessage({sandstone_worker:value.state.instance,type:'error',name:'Error',message:'runtime failed'});
    await until(()=>value.manager.instances.size===0);
    assert.equal(value.manager.calls.size,0);assert.equal(value.owners.registry.ids.size,0);assert.equal(value.state.closed,1);
  }finally{value.close();}
});
