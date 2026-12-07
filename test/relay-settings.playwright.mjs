import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {create_relay_server} from '../example/http.mjs';
import {listen_browser_server} from './browser-server.mjs';
import {WebSocketServer} from '../example/node_modules/ws/wrapper.mjs';

// Local protocol fixture: no public relays, private credentials or external
// speed-test servers are needed to prove that selection changes page traffic.
export async function verify_relay_settings(browser){
  const seen=[],connections=new Set(),websockets=new WebSocketServer({noServer:true});
  const server=create_relay_server(async(request,response)=>{
    const files={'/':'../example/bundled.html','/relay-settings.mjs':'../example/relay-settings.mjs','/relay-preferences.mjs':'../example/relay-preferences.mjs'};
    const pathname=new URL(request.url,'http://fixture.test').pathname;
    if(!files[pathname]){response.writeHead(404).end();return;}
    response.writeHead(200,{'Content-Type':pathname.endsWith('.mjs')?'text/javascript':'text/html'});
    response.end(await readFile(new URL(files[pathname],import.meta.url)));
  });
  server.on('connection',socket=>{connections.add(socket);socket.on('close',()=>connections.delete(socket));});
  server.on('upgrade',(request,socket,head)=>websockets.handleUpgrade(request,socket,head,ws=>{
    const authenticated=request.url==='/authenticated/',slow=request.url==='/slow/';let ready=!authenticated;
    const send=(type,id,payload)=>{const bytes=Buffer.alloc(5+payload.length);bytes[0]=type;bytes.writeUInt32LE(id,1);Buffer.from(payload).copy(bytes,5);ws.send(bytes);};
    const proceed=()=>{if(ws.readyState===1)send(3,0,[64,0,0,0]);};
    const initial=setTimeout(()=>authenticated?send(5,0,[2,0,2,1,0,0,0,1]):proceed(),slow?200:authenticated?100:0);
    ws.on('close',()=>clearTimeout(initial));
    const requests=new Map();
    ws.on('message',buffer=>{
      const type=buffer[0],id=buffer.readUInt32LE(1),payload=buffer.subarray(5);
      if(type===5&&authenticated){
        const usernameLength=payload[7],username=payload.subarray(8,8+usernameLength).toString(),password=payload.subarray(8+usernameLength).toString();
        ready=username==='fixture-user'&&password==='fixture-password';
        if(ready)proceed();else{send(4,0,[192]);ws.close();}return;
      }
      if(!ready)return;
      if(type===1){requests.set(id,'');return;}
      if(type===4){requests.delete(id);return;}
      if(type!==2||!requests.has(id))return;
      const text=requests.get(id)+payload.toString();requests.set(id,text);send(3,id,[64,0,0,0]);
      if(!text.includes('\r\n\r\n'))return;
      requests.delete(id);seen.push(request.url);
      const body=text.startsWith('GET /download')?Buffer.alloc(1048576,65):Buffer.from(request.url);
      send(2,id,Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: '+body.length+'\r\nConnection: close\r\n\r\n'));
      for(let offset=0;offset<body.length;offset+=65536)send(2,id,body.subarray(offset,offset+65536));
      send(4,id,[2]);
    });
  }));
  await listen_browser_server(server);const origin='http://127.0.0.1:'+server.address().port,relay=origin.replace('http:','ws:');
  const context=await browser.newContext();
  try{
    const page=await context.newPage();await page.goto(origin+'/');await page.waitForFunction(()=>globalThis.main_frame&&!main_frame.is_navigating);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.locator('#menu_button').click();await page.locator('#options_button').click();await page.locator('#relays_tab').click();
    assert.equal(await page.getByText('UI draft',{exact:true}).count(),0);
    async function add(name,path,auth=false,password='fixture-password'){
      await page.locator('#relay_add').click();await page.locator('#relay_name').fill(name);await page.locator('#relay_url').fill(relay+path);
      if(auth){await page.locator('#relay_protocol').selectOption('2');await page.locator('#relay_auth').selectOption('password');await page.locator('#relay_username').fill('fixture-user');await page.locator('#relay_password').fill(password);}
      await page.locator('#relay_save').click();
    }
    const use=async name=>{await page.getByRole('radio',{name:'Select '+name,exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#relay_add').disabled);};
    const request=()=>page.evaluate(async()=>{const response=await sandstone.network.session.fetch('http://resource.test/check');return response.text();});
    await add('First','/first/');await use('First');assert.equal(await request(),'/first/');
    await add('Authenticated','/authenticated/',true);assert.equal(await request(),'/first/'); // Saving a profile does not activate it.
    await use('Authenticated');assert.equal(await request(),'/authenticated/');
    const backend=await page.evaluate(async relay=>{
      const backend=await sandstone.worker_backends.create({websocket:relay+'/authenticated/'});
      globalThis.relayTestBackend=backend;
      const store=sandstone.controller.site_data;await store.ready;
      const provider=await sandstone.create_policy_provider(sandstone.cookie_policy_handler(store),{authority:()=>store.cookiePolicyAuthority()});
      await backend.request('policy',{lease:provider.lease,authority:provider.authority},[provider.port]);
      const channel=new MessageChannel(),opened=await backend.request('open',{context:{url:'http://resource.test/worker.js'}},[channel.port1]);
      let sequence=0;const pending=new Map();
      channel.port2.onmessage=event=>{
        const reply=event.data;if(reply.type!=='reply')return;const call=pending.get(reply.id);if(!call)return;pending.delete(reply.id);
        reply.content.success?call.resolve(reply.content.value):call.reject(reply.content.value);
      };channel.port2.start();
      const call=(procedure,args)=>new Promise((resolve,reject)=>{
        const id=String(++sequence),timer=setTimeout(()=>reject(new Error('Worker relay request timed out: '+procedure)),10000);
        pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});
        channel.port2.postMessage({type:'procedure',id,procedure,arguments:args});
      });
      try{
        const id=opened.profile.frame_id,request='relay-profile-test';
        const response=await call('fetch',[id,request,'http://resource.test/check',{mode:'same-origin'}]);
        let body='';const decoder=new TextDecoder();
        for(;;){const part=await call('fetch_read',[id,request]);if(part.done)break;body+=decoder.decode(part.value,{stream:true});}
        return {status:response.items.status,body};
      }finally{channel.port2.close();await backend.request('close',{worker:opened.id});provider.close();await backend.request('shutdown');backend.close();backend.revoke();}
    },relay);
    assert.deepEqual(backend,{status:200,body:'/authenticated/'});
    await add('Rejected','/authenticated/',true,'wrong');await use('Rejected');assert.match(await page.locator('#relay_status').textContent(),/password was rejected/);assert.equal(await request(),'/authenticated/');
    assert.ok(await page.getByRole('radio',{name:'Select Authenticated',exact:true}).isChecked());
    const stored=await page.evaluate(()=>localStorage.getItem('sandstone_relays'));assert.ok(!stored.includes('fixture-password'));
    await page.reload();await page.waitForFunction(()=>globalThis.main_frame&&!main_frame.is_navigating);assert.equal(await request(),'/authenticated/');
    await page.locator('#menu_button').click();await page.locator('#options_button').click();await page.locator('#relays_tab').click();
    await page.getByRole('button',{name:'Remove Rejected',exact:true}).click();await page.getByRole('button',{name:'Remove First',exact:true}).click();await page.getByRole('button',{name:'Remove Default relay',exact:true}).click();
    // Reuse the production UI with the production benchmark against a fixed,
    // local resource. Benchmarking must never change the active radio button.
    await page.evaluate(async({origin,relay})=>{
      const {mount_relay_settings}=await import(origin+'/relay-settings.mjs');
      const original=document.querySelector('#relays_panel'),panel=original.cloneNode(true);original.replaceWith(panel);
      globalThis.testRelays=mount_relay_settings(panel,relay+'/',{
        apply:(profile,options)=>sandstone.network.configure_relay(profile,{verify:!options?.startup}),
        benchmark:profiles=>sandstone.benchmark_relays(profiles,sandstone.create_libcurl_instance,{url:'http://resource.test/download',samples:3})
      });await testRelays.ready;
    },{origin,relay});
    await add('Slow','/slow/');await add('Fast','/fast/');
    const originalRelay=await page.evaluate(()=>sandstone.libcurl.websocket_url);
    await page.locator('#relay_benchmark').click();await page.waitForFunction(()=>!document.querySelector('#relay_add').disabled);
    assert.match(await page.locator('#relay_status').textContent(),/Benchmark complete/);assert.ok(await page.getByRole('radio',{name:'Select Authenticated',exact:true}).isChecked());
    assert.equal(await page.evaluate(()=>sandstone.libcurl.websocket_url),originalRelay);assert.equal(await request(),'/authenticated/');
    await page.getByRole('button',{name:'Remove Authenticated',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#relay_add').disabled);assert.equal(await page.evaluate(()=>sandstone.libcurl.websocket_url),null);
    await page.reload();await page.waitForFunction(()=>globalThis.main_frame&&!main_frame.is_navigating);assert.equal(await page.evaluate(()=>sandstone.libcurl.websocket_url),null);
    assert.ok(seen.includes('/first/')&&seen.includes('/authenticated/')&&seen.includes('/slow/')&&seen.includes('/fast/'));
    assert.deepEqual(errors,[]);
    return ['Radio buttons switch actual requests','Wisp v1 and authenticated v2, including trusted worker backends','Rejected passwords preserve the active radio and traffic','Obfuscated passwords and active profiles survive reload','Real isolated benchmarks leave the active radio unchanged','Removing the active/default relay disconnects without fallback'];
  }finally{
    await context.close();for(const client of websockets.clients)client.terminate();websockets.close();for(const socket of connections)socket.destroy();await new Promise(resolve=>server.close(resolve));
  }
}
