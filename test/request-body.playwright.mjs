import assert from 'node:assert/strict';

export async function verifyRequestBodies(page){
  const origin='https://request-bodies.test';
  await page.evaluate(async origin=>{main_frame.special_pages[origin+'/page']='<!doctype html><body>Request bodies';await main_frame.navigate_to(origin+'/page');},origin);
  const result=JSON.parse(await page.evaluate(()=>main_frame.eval_js(`(async()=>{
    const error=async run=>{try{await run();return null;}catch(error){return error.name;}};
    const request=new Request('/post',{method:'POST',body:'posted 😀'}),clone=request.clone();
    const initial={stream:request.body instanceof ReadableStream,used:request.bodyUsed};
    const cloneText=await clone.text(),reader=request.body.getReader();
    const locked={locked:request.body.locked,used:request.bodyUsed,clone:await error(()=>request.clone()),text:await error(()=>request.text())};
    const reading=reader.read(),disturbed=request.bodyUsed,first=await reading,done=(await reader.read()).done;reader.releaseLock();
    const source=new Request('/post',{method:'POST',body:'transferred'}),copy=new Request(source);
    const transferred={used:source.bodyUsed,locked:source.body.locked,text:await copy.text(),again:await error(()=>source.text())};
    const cancelled=new Request('/post',{method:'POST',body:'cancel'});await cancelled.body.cancel();
    const cancellation={used:cancelled.bodyUsed,copy:await error(()=>new Request(cancelled)),clone:await error(()=>cancelled.clone())};
    const data=new FormData();data.append('field','value');data.append('file',new Blob([new Uint8Array([0,2,255])]),'bytes.bin');
    const multipart=new Request('/post',{method:'POST',body:data}),parsed=await multipart.clone().formData(),raw=await multipart.text();
    const empty=new Request('/post',{method:'POST',body:''});
    return JSON.stringify({initial,cloneText,locked,disturbed,first:new TextDecoder().decode(first.value),done,transferred,cancellation,
      multipart:{field:parsed.get('field'),name:parsed.get('file').name,bytes:[...new Uint8Array(await parsed.get('file').arrayBuffer())],boundary:raw.includes('--'+multipart.headers.get('content-type').split('boundary=')[1])},
      empty:{stream:!!empty.body,length:(await empty.arrayBuffer()).byteLength,used:empty.bodyUsed},
      absent:new Request('/post',{method:'POST'}).body,enumerable:Object.getOwnPropertyDescriptor(Request.prototype,'body').enumerable});
  })()`)));
  assert.deepEqual(result,{initial:{stream:true,used:false},cloneText:'posted 😀',locked:{locked:true,used:false,clone:'TypeError',text:'TypeError'},disturbed:true,first:'posted 😀',done:true,
    transferred:{used:true,locked:true,text:'transferred',again:'TypeError'},cancellation:{used:true,copy:'TypeError',clone:'TypeError'},
    multipart:{field:'value',name:'bytes.bin',bytes:[0,2,255],boundary:true},empty:{stream:true,length:0,used:true},absent:null,enumerable:true});
  return ['Request body streams preserve locking, clones, transfers, cancellation, empty bodies and multipart boundaries'];
}
