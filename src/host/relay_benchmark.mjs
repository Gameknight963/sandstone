import {create_relay_transport} from './relay_transport.mjs';
import {streaming_http_session} from './http_session.mjs';

const median=values=>values.toSorted((a,b)=>a-b)[Math.floor(values.length/2)];
// Independent libcurl instances ensure a benchmark never redirects page traffic
// or reuses a TCP/TLS connection established through a different relay.
export async function benchmark_relays(profiles,createInstance,{url='https://speed.cloudflare.com/__down?bytes=1048576',bytes=1048576,samples=3,timeout=30000}={}){
  const results=[];
  for(const profile of profiles){
    let api;
    try{
      api=await createInstance();const measured=[];
      for(let sample=0;sample<samples;sample++){
        const transport=create_relay_transport(api,profile,{timeout}),abort=new AbortController();let session;
        const timer=setTimeout(()=>{abort.abort();transport.close();},timeout);
        try{
          const started=performance.now();await transport.ready();
          api.transport=transport.Socket;api.set_websocket(transport.profile.url);
          session=new (streaming_http_session(api.HTTPSession))({enable_cookies:false});
          const response=await session.fetch(url,{signal:abort.signal,headers:{'Cache-Control':'no-cache'},redirect:'follow'});
          const headersAt=performance.now();if(response.status!==200)throw new Error('Benchmark returned HTTP '+response.status+'.');
          let received=0;const reader=response.body.getReader();
          for(;;){const part=await reader.read();if(part.done)break;received+=part.value.byteLength;if(received>bytes)throw new Error('Unexpected benchmark response size.');}
          const finished=performance.now();if(received!==bytes)throw new Error('Incomplete benchmark download.');
          measured.push({connectMs:transport.connection.connectMs,firstByteMs:headersAt-started,totalMs:finished-started,bytesPerSecond:received*1000/Math.max(1,finished-headersAt)});
        }finally{clearTimeout(timer);abort.abort();session?.close();transport.close();}
      }
      results.push({id:profile.id,...Object.fromEntries(['connectMs','firstByteMs','totalMs','bytesPerSecond'].map(key=>[key,median(measured.map(sample=>sample[key]))]))});
    }catch(error){results.push({id:profile.id,error:error.message||'Benchmark failed.'});}
    finally{api?.dispose?.();}
  }
  return results;
}
