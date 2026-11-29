import {chromium,firefox} from 'playwright-core';
import {create_relay_server} from '../example/http.mjs';
import {server as wisp} from '../example/node_modules/@mercuryworkshop/wisp-js/src/entrypoints/server.mjs';
import {listen_browser_server} from './browser-server.mjs';
import {host_worker_fixture} from './host-worker-fixture.mjs';
import {verify_shared_actor_coordinator} from './shared-worker-coordinator.playwright.mjs';
import {verify_shared_worker_file} from './shared-worker-file.playwright.mjs';

// The real transport is restricted to this fixture's loopback HTTP port.
const fixture=await host_worker_fixture(),sockets=new Set();
const server=create_relay_server((request,response)=>{
  if(!fixture.handle(request,response)){response.writeHead(404);response.end();}
});
server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
server.on('upgrade',(request,socket,head)=>{
  if(!fixture.upgrade(request,socket,head))wisp.routeRequest(request,socket,head);
});
await listen_browser_server(server);
wisp.options.allow_loopback_ips=true;wisp.options.port_whitelist=[server.address().port];
try{
  for(const [name,engine] of Object.entries({firefox,chromium})){
    const browser=await engine.launch({headless:true});
    try{
      console.log(JSON.stringify({browser:name,mode:'file',passed:await verify_shared_worker_file(browser)}));
      console.log(JSON.stringify({browser:name,mode:'hosted',passed:await verify_shared_actor_coordinator(browser,'http://127.0.0.1:'+server.address().port,fixture)}));
    }
    finally{await browser.close();}
  }
}finally{
  fixture.releasePreparations();for(const socket of sockets)socket.destroy();
  await new Promise(resolve=>server.close(resolve));
}
