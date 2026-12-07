const modes=new Set(['normal','hidden','none']);
const appearance=value=>value==='site'?true:value==='sandstone'?false:null;
export function read_page_link(href){
  const url=new URL(href),params=url.searchParams;
  let legacy=url.hash.slice(1);
  if(!/^[a-z][\w+.-]*:/i.test(legacy))try{legacy=decodeURIComponent(legacy);}catch{}
  return {site:params.get('url')||legacy||'sandstone://home',ui:modes.has(params.get('ui'))?params.get('ui'):'normal',title:appearance(params.get('title')),favicon:appearance(params.get('favicon'))};
}
export function make_page_link(href,{site,ui='normal',title=null,favicon=null}){
  const url=new URL(href);url.hash='';
  url.searchParams.set('url',site);
  if(ui==='normal')url.searchParams.delete('ui');else if(modes.has(ui))url.searchParams.set('ui',ui);
  for(const [key,value]of Object.entries({title,favicon})){
    if(value===null)url.searchParams.delete(key);else url.searchParams.set(key,value?'site':'sandstone');
  }
  return url.href;
}
