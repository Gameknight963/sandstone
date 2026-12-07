// Keep one copy of libcurl's JS/WASM in the standalone HTML while allowing
// isolated benchmark instances with independent socket pools and sessions.
module.exports=function(source){
  const start='export const libcurl = (function() {';
  if(!source.includes(start)||!source.trimEnd().endsWith('})()'))throw new Error('Unexpected libcurl.js module wrapper');
  return source.replace(start,'export function create_libcurl() {').replace(/\}\)\(\)\s*$/,
    '}\nexport const libcurl = create_libcurl();\n').replace('return api;',
    'api.reset_session = () => { if (main_session) main_session.close(); main_session = null; if (wasm_ready && websocket_url) setup_main_session(); };\n'+
    'api.dispose = () => { if (main_session) main_session.close(); main_session = null; };\nreturn api;');
};
