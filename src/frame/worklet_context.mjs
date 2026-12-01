// Runs in the native worklet, before author modules. No Window/Worker runtime
// or network functions are installed in the audio/rendering global scope.
export function create_worklet_context(intrinsics,nativeResolve){
  const NativePromise=Promise,NativeTypeError=TypeError;
  const metadata=new Map();
  return {
    __globals__:globalThis,__module_intrinsics__:intrinsics,
    __worklet_meta__(info){
      if(metadata.has(info.url))return metadata.get(info.url);
      const value={__proto__:null,url:info.url};
      if(typeof nativeResolve==='function')value.resolve=specifier=>{
        const name=`${specifier}`;
        if(name.startsWith('//')&&info.directory)return nativeResolve(info.protocol+name);
        if(name.startsWith('/')&&info.root)return nativeResolve(info.root+name.slice(1));
        if(/^\.{1,2}\//.test(name)&&info.directory)return nativeResolve(info.directory+name);
        if(/^[\u0000-\u0020]*[a-z][a-z\d+.-]*:/i.test(name))return nativeResolve(name);
        throw new NativeTypeError('Unmapped worklet module specifier');
      };
      metadata.set(info.url,value);return value;
    },
    __worklet_dynamic_import__(specifier){
      try{`${specifier}`;}catch(error){return NativePromise.reject(error);}
      return NativePromise.reject(new NativeTypeError('Dynamic import is unavailable in worklets'));
    }
  };
}
