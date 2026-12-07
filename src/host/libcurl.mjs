import {libcurl,create_libcurl} from 'libcurl.js';
import {libcurl_binary} from './libcurl_wasm.mjs';
const native_load=libcurl.load_wasm;
libcurl.load_wasm=()=>native_load(libcurl_binary());
export async function create_libcurl_instance(){
  const instance=create_libcurl();
  await instance.load_wasm(libcurl_binary());return instance;
}
export {libcurl};
