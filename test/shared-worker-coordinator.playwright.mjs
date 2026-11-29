import assert from 'node:assert/strict';
import {wait_for} from './wait-for.mjs';

export async function verify_shared_actor_coordinator(browser,origin,fixture){
  const context=await browser.newContext(),deadline=setTimeout(()=>context.close().catch(()=>{}),60000);
  const session=browser.browserType().name()==='chromium'?await browser.newBrowserCDPSession():null;
  await context.addInitScript(()=>{
    if(parent===self||typeof SharedWorker!=='function')return;
    const Native=SharedWorker;globalThis.SharedWorker=new Proxy(Native,{construct(target,args,newTarget){const worker=Reflect.construct(target,args,newTarget);parent.coordinatorConstructed=(parent.coordinatorConstructed||0)+1;return worker;}});
  });
  const load=async()=>{
    const page=await context.newPage();await page.goto(origin+'/host-worker/page');await page.addScriptTag({url:origin+'/host-worker/bundle.js'});
    await page.evaluate(async origin=>{
      globalThis.backend=await sandstone.worker_backends.get({websocket:origin.replace(/^http/,'ws')+'/'});await sandstone.worker_backends.register_owners(backend);
      globalThis.runtime=await(await fetch('/host-worker/runtime.js')).text();globalThis.clients=new Map();
      globalThis.connect=(document,descriptor,initialization)=>{
        const channel=new MessageChannel(),messages=[],client={port:channel.port2,messages};clients.set(document,client);
        channel.port2.onmessage=event=>messages.push({data:event.data,trusted:event.isTrusted});
        client.ready=backend.request('actor-connect',{document,descriptor,initialization:{runtime,...initialization}},[channel.port1]);client.ready.catch(()=>{});return client;
      };
    },origin);return page;
  };
  try{
    const first=await load(),second=await load();
    const descriptor={storage_key:'coordinated',url:'blob:null/coordinated',secure_context:true,options:{name:'coordinated',extendedLifetime:true}};
    const initialization={context:{creator_url:'https://coordinator.test/creator'},source:{local_source:{source:'const channel=new BroadcastChannel("coordinated");let count=0;onconnect=event=>{const port=event.ports[0],id=++count;port.postMessage({id,origin,connectTrusted:event.isTrusted});port.onmessage=event=>port.postMessage({id,value:event.data});port.start();};',type:'text/javascript'}}};
    const started=await Promise.all([first,second].map((page,index)=>page.evaluate(async({document,descriptor,initialization})=>{
      const client=connect(document,descriptor,initialization);client.port.postMessage('early');return client.ready;
    },{document:'document-'+index,descriptor,initialization})));
    assert.equal(started[0].id,started[1].id);assert.equal(started[0].profile.frame_id,started[1].profile.frame_id);
    for(const [index,page] of [first,second].entries())await wait_for(async()=>await page.evaluate(document=>clients.get(document).messages.length===2,'document-'+index));
    const initial=await Promise.all([first,second].map((page,index)=>page.evaluate(document=>clients.get(document).messages,'document-'+index)));
    assert.deepEqual(initial.map(messages=>messages[0].data.id).sort(),[1,2]);
    for(const messages of initial){assert.equal(messages[0].data.origin,'https://coordinator.test');assert.equal(messages[0].data.connectTrusted,true);assert.equal(messages[1].data.value,'early');assert.ok(messages.every(message=>message.trusted));}
    await first.close();
    await second.evaluate(()=>clients.get('document-1').port.postMessage('after creator closes'));
    await wait_for(async()=>await second.evaluate(()=>clients.get('document-1').messages.length===3));
    assert.equal(await second.evaluate(()=>clients.get('document-1').messages[2].data.value),'after creator closes');
    const third=await second.evaluate(async({descriptor,initialization})=>connect('third',descriptor,initialization).ready,{descriptor,initialization});
    assert.equal(third.profile.frame_id,started[0].profile.frame_id);await wait_for(async()=>await second.evaluate(()=>clients.get('third').messages.length===1));
    assert.equal(await second.evaluate(()=>clients.get('third').messages[0].data.id),3);
    await second.evaluate(()=>backend.request('actor-release',{document:'document-1'}));
    await second.evaluate(()=>clients.get('third').port.postMessage('sibling alive'));await wait_for(async()=>await second.evaluate(()=>clients.get('third').messages.length===2));
    const survivor=await load();await second.close();
    // Native worker target inspection is available only through Chromium CDP.
    // The portable checks still exercise sharing and creator-tab retirement.
    if(session){
      await wait_for(async()=>!(await session.send('Target.getTargets')).targetInfos.some(target=>target.type==='shared_worker'&&target.url.endsWith('#sandstone-actor='+third.id)),{timeout:15000});
      const replacement=await survivor.evaluate(async({descriptor,initialization})=>connect('replacement',descriptor,initialization).ready,{descriptor,initialization});
      assert.equal(replacement.id,third.id);assert.notEqual(replacement.profile.frame_id,third.profile.frame_id);
      await wait_for(async()=>await survivor.evaluate(()=>clients.get('replacement').messages.length===1));assert.equal(await survivor.evaluate(()=>clients.get('replacement').messages[0].data.id),1);
      await survivor.evaluate(worker=>backend.request('actor-close',{worker}),replacement.id);
    }else await survivor.evaluate(worker=>backend.request('actor-close',{worker}),third.id);
    const pendingCreator=await load(),pendingPeer=await load();
    const heldDescriptor={storage_key:origin,url:origin+'/host-worker/prepare-held.js',secure_context:true,options:{name:'coordinator-held',type:'module',credentials:'omit'}};
    await pendingCreator.evaluate(({descriptor,origin})=>{connect('held-a',descriptor,{context:{creator_url:origin+'/coordinator-original'}});},{descriptor:heldDescriptor,origin});
    await wait_for(()=>fixture.heldPreparations.size===1);const requestCount=fixture.preparationRequests.filter(value=>value.path==='/host-worker/prepare-held.js').length;
    await pendingPeer.evaluate(({descriptor,origin})=>{connect('held-b',descriptor,{context:{creator_url:origin+'/coordinator-peer'}});},{descriptor:heldDescriptor,origin});
    await pendingPeer.waitForFunction(()=>globalThis.coordinatorConstructed>=1);await pendingCreator.close();fixture.releasePreparations();
    const held=await pendingPeer.evaluate(()=>clients.get('held-b').ready);assert.equal(held.profile.url,heldDescriptor.url);
    assert.equal(fixture.preparationRequests.filter(value=>value.path==='/host-worker/prepare-held.js').length,requestCount);
    await pendingPeer.evaluate(worker=>backend.request('actor-close',{worker}),held.id);
    const failed=await survivor.evaluate(async()=>{
      const descriptor={storage_key:'coordinator-fail',url:'blob:null/bad-module',options:{name:'bad',type:'module'}};
      try{await connect('failed',descriptor,{context:{creator_url:'https://coordinator.test/'},source:{local_source:{source:'0',type:'text/plain'}}}).ready;return 'resolved';}catch(error){return error.name;}
    });assert.equal(failed,'TypeError');
    const closed=await survivor.evaluate(async()=>{
      const descriptor={storage_key:'coordinator-close',url:'blob:null/close',options:{name:'close'}};
      const client=connect('closed',descriptor,{context:{creator_url:'https://coordinator.test/'},source:{local_source:{source:'onconnect=event=>{event.ports[0].postMessage("last message");close();};',type:'text/javascript'}}});
      try{await client.ready;return 'resolved';}catch(error){return error.name;}
    });assert.equal(closed,'resolved');
    await wait_for(async()=>await survivor.evaluate(()=>clients.get('closed').messages.length===1));
    assert.equal(await survivor.evaluate(()=>clients.get('closed').messages[0].data),'last message');
    const module=await survivor.evaluate(async()=>{
      const descriptor={storage_key:'coordinator-module',url:'blob:null/module',options:{name:'module',type:'module'}};
      return connect('module',descriptor,{context:{creator_url:'https://coordinator.test/'},source:{local_source:{source:'onconnect=event=>{event.ports[0].postMessage({module:true});};await new Promise(()=>{});',type:'text/javascript'}}}).ready;
    });
    await wait_for(async()=>await survivor.evaluate(()=>clients.get('module').messages.length===1));assert.equal(await survivor.evaluate(()=>clients.get('module').messages[0].data.module),true);
    await survivor.evaluate(worker=>backend.request('actor-close',{worker}),module.id);
    return ['Coordinated clients initialize one opaque scope, retain early messages and use trusted native ports','Creator UI closure and document retirement preserve other clients without restarting the scope',...(session?['Loss of every physical owner reinitializes a fresh native scope under the retained logical identity']:[]),'Source preparation survives its creating UI while another native owner waits','Module preparation failures reject coordinated constructors','A coordinated closing scope delivers its last posted message','Coordinated module clients connect while top-level await remains unresolved'];
  }finally{clearTimeout(deadline);fixture.releasePreparations();await context.close();await session?.detach();}
}
