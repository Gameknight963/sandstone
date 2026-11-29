import {scope_bridge} from './scope_bridge.mjs';
// UTF-16 preserves JS offsets, BOMs and lone surrogates without URL re-encoding.
export async function create_css_bridge(bytes) {
  let wasm, supports, callback_error;
  const encoder=typeof TextEncoder==='function'?new TextEncoder():null,nonAscii=/[^\x00-\x7f]/;
  const minimum_ascii_units=65536;
  const uploads={ascii:0,utf16:0,ascii_units:0,utf16_units:0};
  function write_text(pointer,source){
    if(source.length>=minimum_ascii_units&&encoder?.encodeInto&&!nonAscii.test(source)){
      const input=wasm.reserve_text_bytes(source.length);
      const encoded=encoder.encodeInto(source,new Uint8Array(wasm.memory.buffer,input,source.length));
      if(encoded.read===source.length&&encoded.written===source.length&&wasm.widen_ascii(pointer,source.length)){
        uploads.ascii++;uploads.ascii_units+=source.length;return;
      }
    }
    const units=new Uint16Array(wasm.memory.buffer,pointer,source.length);
    for(let i=0;i<source.length;i++)units[i]=source.charCodeAt(i);
    uploads.utf16++;uploads.utf16_units+=source.length;
  }
  const decoder=new TextDecoder('utf-16le',{fatal:true,ignoreBOM:true});
  function text(pointer,length){
    if(length>=128){try{return decoder.decode(new Uint8Array(wasm.memory.buffer,pointer,length*2));}catch{}}
    const units=new Uint16Array(wasm.memory.buffer,pointer,length);let value='';
    for(let i=0;i<length;i+=8192)value+=String.fromCharCode(...units.subarray(i,Math.min(i+8192,length)));
    return value;
  }
  const {instance}=await WebAssembly.instantiate(bytes,{
    wasi_snapshot_preview1:{proc_exit(code){throw new Error('Native CSS exit '+code);}},
    env:{emscripten_notify_memory_growth(){},css_supports(pointer,length){
      try{return +!!supports(text(pointer,length));}catch(error){callback_error={error};throw error;}
    }}
  });
  wasm=instance.exports;wasm._initialize?.();
  function write(source,strings=[],supported=[]){
    const size=source.length+strings.reduce((sum,value)=>sum+value.length,0);
    const pointer=wasm.reserve_input(size),metadata=wasm.reserve_edits(strings.length);
    write_text(pointer,source);
    const units=new Uint16Array(wasm.memory.buffer,pointer,size),view=new DataView(wasm.memory.buffer);
    let offset=source.length;
    for(let i=0;i<strings.length;i++){
      const at=metadata+i*24,value=strings[i];
      view.setUint32(at,0,true);view.setUint32(at+4,0,true);
      view.setUint32(at+8,offset,true);view.setUint32(at+12,value.length,true);view.setFloat64(at+16,+!!supported[i],true);
      for(let j=0;j<value.length;j++)units[offset++]=value.charCodeAt(j);
    }
  }
  function unpack(pointer,source,want_edits=true,want_markers=false){
    const h=new Uint32Array(wasm.memory.buffer,pointer,10),strings=want_edits||want_markers?text(h[2],h[3]):'';
    const rows=new Uint32Array(wasm.memory.buffer,h[4],h[5]*4),edits=[],markers=new Map();
    if(want_edits)for(let i=0;i<rows.length;i+=4)edits.push({start:rows[i],end:rows[i+1],value:strings.slice(rows[i+2],rows[i+2]+rows[i+3])});
    const pairs=new Uint32Array(wasm.memory.buffer,h[8],h[9]*4);
    if(want_markers)for(let i=0;i<pairs.length;i+=4)markers.set(strings.slice(pairs[i],pairs[i]+pairs[i+1]),strings.slice(pairs[i+2],pairs[i+2]+pairs[i+3]));
    return {css:h[5]?text(h[6],h[7]):source,markers,edits};
  }
  function write_markers(source,markers){
    const strings=[];for(const [key,value]of markers)strings.push(key,value);write(source,strings);
  }
  const javascript={opened:0,closed:0,active:0,source_units:0,replacement_units:0,renders:0,generated_evals:0,generated_units:0};
  const valid_edits=(length,edits)=>edits.every(([from,to,value,priority])=>Number.isInteger(from)&&Number.isInteger(to)&&from>=0&&to>=from&&to<=length&&typeof value==='string'&&Number.isFinite(priority||0));
  function openJavascript(source){
    if(typeof source!=='string')return null;
    const result=wasm.open_javascript(source.length),header=new Uint32Array(wasm.memory.buffer,result,2);
    const handle=header[0],pointer=header[1];write_text(pointer,source);
    javascript.opened++;javascript.active++;javascript.source_units+=source.length;
    let closed=false;
    function update(edits,replace=false,start=0,end=0){
      if(closed||!valid_edits(source.length,edits))return false;
      if(replace&&(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>source.length))return false;
      const size=edits.reduce((sum,edit)=>sum+edit[2].length,0);
      const result=wasm.reserve_javascript_update(handle,edits.length,size);
      if(!result)return false;
      const header=new Uint32Array(wasm.memory.buffer,result,2),pointer=header[0],metadata=header[1];
      const units=new Uint16Array(wasm.memory.buffer,pointer,size),view=new DataView(wasm.memory.buffer);
      let offset=0;
      for(let i=0;i<edits.length;i++){
        const [from,to,value,priority]=edits[i],at=metadata+i*24;
        view.setUint32(at,from,true);view.setUint32(at+4,to,true);
        view.setUint32(at+8,offset,true);view.setUint32(at+12,value.length,true);view.setFloat64(at+16,priority||0,true);
        for(let j=0;j<value.length;j++)units[offset++]=value.charCodeAt(j);
      }
      if(!wasm.update_javascript(handle,edits.length,+replace,start,end))return false;
      javascript.replacement_units+=size;return true;
    }
    return {pointer,
      append:edits=>update(edits),
      replace:(start,end,edit)=>update([edit],true,start,end),
      eval(start,end,range,runtime,callee,metadata,spread){
        if(closed||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>source.length||![runtime,callee,metadata].every(value=>typeof value==='string'))return false;
        if(range&&(!Number.isInteger(range[0])||!Number.isInteger(range[1])||range[0]<start||range[1]<range[0]||range[1]>end))return false;
        const size=runtime.length+callee.length+metadata.length,result=wasm.reserve_javascript_update(handle,0,size);
        if(!result)return false;
        const pointer=new Uint32Array(wasm.memory.buffer,result,2)[0],units=new Uint16Array(wasm.memory.buffer,pointer,size);
        let offset=0;for(const value of [runtime,callee,metadata])for(let i=0;i<value.length;i++)units[offset++]=value.charCodeAt(i);
        const length=wasm.rewrite_javascript_eval(handle,start,end,range?.[0]??0,range?.[1]??0,(range?1:0)|(spread?2:0),runtime.length,callee.length);
        if(!length)return false;
        javascript.replacement_units+=size;javascript.generated_evals++;javascript.generated_units+=length;
        if(range)javascript.renders++;
        return true;
      },
      render(start=0,end=source.length){
        if(closed||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>source.length)return null;
        const result=wasm.render_javascript_plan(handle,start,end);if(!result)return null;
        const header=new Uint32Array(wasm.memory.buffer,result,3);
        javascript.renders++;return {value:header[0]?source.slice(header[1],header[2]):text(header[1],header[2])};
      },
      close(){if(!closed){wasm.close_javascript(handle);closed=true;javascript.closed++;javascript.active--;}}
    };
  }
  const readScopes=scope_bridge(wasm,write_text);
  return {
    javascript_stats:()=>({...javascript}),
    text_stats:()=>({...uploads,minimum_units:minimum_ascii_units}),
    openJavascript,
    scopes(ast,targets,module,strict,source,sources,retain=false){
      const script=retain&&sources?openJavascript(source):null;
      const result=readScopes(ast,targets,module,strict,source,sources,script?.pointer);
      if(script)result.script=script;return result;
    },
    renderJavascript(source,edits,start,end){
      // Internal edits normally satisfy this contract. Preserve the JS path for
      // custom callers supplying coercible replacements or unusual priorities.
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>source.length)return null;
      if(!valid_edits(source.length,edits))return null;
      const script=openJavascript(source);if(!script)return null;
      try{return script.append(edits)?script.render(start,end):null;}finally{script.close();}
    },
    memory_bytes:()=>wasm.memory.buffer.byteLength,
    callback_error:()=>callback_error,
    scan(source){
      write(source);const pointer=wasm.scan_css(source.length);
      const h=new Uint32Array(wasm.memory.buffer,pointer,10);
      const strings=text(h[2],h[3]),rows=new Uint32Array(wasm.memory.buffer,h[0],h[1]*11),refs=[];
      const value=(offset,length)=>strings.slice(offset,offset+length);
      for(let i=0;i<rows.length;i+=11){
        const flags=rows[i+4],ending=flags>>3&7;
        const ref={start:rows[i],end:rows[i+1],url:value(rows[i+2],rows[i+3]),imported:!!(flags&1),quoted:!!(flags&2)};
        if(flags&4)ref.font=true;
        if(ending){ref.ending=['','quote','parenthesis','string','unquoted'][ending];if(!(flags&2))ref.trailing=value(rows[i+9],rows[i+10]);}
        if(flags&64){ref.condition=value(rows[i+7],rows[i+8]);ref.condition_start=rows[i+5];ref.condition_end=rows[i+6];}
        refs.push(ref);
      }
      return refs;
    },
    prepare(source,prefix,predicate){
      supports=predicate;callback_error=null;write(source,[prefix]);
      try{return unpack(wasm.prepare_css(source.length,prefix.length,+!!predicate),source,true,true);}finally{supports=null;}
    },
    restore(source,markers,edits_only){
      write_markers(source,markers);
      return unpack(wasm.restore_stylesheet(source.length,markers.size,0,+edits_only),source,edits_only);
    },
    restoreWithPrefixes(source,markers,edits_only,prefixes){
      write_markers(source,markers);
      return unpack(wasm.restore_stylesheet(source.length,markers.size,+prefixes,+edits_only),source,edits_only);
    },
    restoreParts(parts,markers,prefixes){
      const pointer=wasm.reserve_parts(parts.length),source=parts.join('');write_markers(source,markers);
      const sizes=new Uint32Array(wasm.memory.buffer,pointer,parts.length);
      for(let i=0;i<parts.length;i++)sizes[i]=parts[i].length;
      const result=wasm.restore_css_nodes(source.length,markers.size,+prefixes,parts.length);
      const h=new Uint32Array(wasm.memory.buffer,result,10);
      const strings=text(h[2],h[3]),rows=new Uint32Array(wasm.memory.buffer,h[0],h[1]*2),output=[];
      for(let i=0;i<rows.length;i+=2)output.push(strings.slice(rows[i],rows[i]+rows[i+1]));
      return output;
    },
    apply(source,values,supported){
      write(source,values,supported);const pointer=wasm.apply_css_values(source.length,values.length);
      if(!pointer)return null;
      const h=new Uint32Array(wasm.memory.buffer,pointer,10);return {css:text(h[6],h[7])};
    },
    srcset(source){
      write(source);const pointer=wasm.scan_srcset(source.length);
      const h=new Uint32Array(wasm.memory.buffer,pointer,10);
      const strings=text(h[2],h[3]),rows=new Uint32Array(wasm.memory.buffer,h[0],h[1]*4),output=[];
      for(let i=0;i<rows.length;i+=4)output.push({start:rows[i],end:rows[i+1],url:strings.slice(rows[i+2],rows[i+2]+rows[i+3])});
      return output;
    },
    applySrcset(source,values){
      write(source,values);const pointer=wasm.apply_srcset_urls(source.length,values.length);
      if(!pointer)return null;const h=new Uint32Array(wasm.memory.buffer,pointer,10);return {value:text(h[6],h[7])};
    }
  };
}
