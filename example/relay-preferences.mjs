const storageKey='sandstone_relays';
const fields=['name','url','protocol','auth','username'];

// Reversible obfuscation for casual inspection, not a security boundary. The
// per-record seed and decoder are deliberately available to the application.
function advance(state){state^=state<<13;state^=state>>>17;return (state^state<<5)>>>0;}
function checksum(bytes){let value=2166136261;for(const byte of bytes)value=Math.imul(value^byte,16777619);return value>>>0;}
export function obscure_relay_password(password){
  if(!password)return '';
  const bytes=new Uint8Array(8+password.length*2),view=new DataView(bytes.buffer);
  const seed=crypto.getRandomValues(new Uint32Array(1))[0];view.setUint32(0,seed,true);
  const plain=new Uint8Array(password.length*2),plainView=new DataView(plain.buffer);
  for(let index=0;index<password.length;index++)plainView.setUint16(index*2,password.charCodeAt(index),true);
  view.setUint32(4,checksum(plain),true);let state=((seed^0x53414e44)>>>0)||1;
  for(let index=0;index<plain.length;index++){state=advance(state);bytes[index+8]=plain[index]^(state&255);}
  let encoded='';for(const byte of bytes)encoded+=String.fromCharCode(byte);
  return 'o1:'+btoa(encoded);
}
export function reveal_relay_password(encoded){
  if(encoded==='')return '';
  if(typeof encoded!=='string'||!encoded.startsWith('o1:'))throw new Error('Unknown password encoding');
  const bytes=Uint8Array.from(atob(encoded.slice(3)),char=>char.charCodeAt(0));
  if(bytes.length<10||bytes.length%2)throw new Error('Invalid password record');
  const view=new DataView(bytes.buffer),plain=new Uint8Array(bytes.length-8);
  let state=((view.getUint32(0,true)^0x53414e44)>>>0)||1;
  for(let index=0;index<plain.length;index++){state=advance(state);plain[index]=bytes[index+8]^(state&255);}
  if(checksum(plain)!==view.getUint32(4,true))throw new Error('Damaged password record');
  const plainView=new DataView(plain.buffer);let password='';
  for(let index=0;index<plain.length;index+=2)password+=String.fromCharCode(plainView.getUint16(index,true));
  return password;
}

export function create_relay_preferences(currentURL,getStorage=()=>globalThis.localStorage){
  const fallback=()=>({profiles:[{id:1,name:'Default relay',url:currentURL,protocol:'auto',auth:'none',username:'',password:''}],selected:1,active:1});
  return {
    load(){
      try{
        const raw=getStorage().getItem(storageKey);if(raw===null)return fallback();
        const record=JSON.parse(raw);if(record.version!==1||!Array.isArray(record.profiles))return fallback();
        const ids=new Set(),profiles=[];
        for(const entry of record.profiles){
          if(!entry||typeof entry!=='object')continue;
          if(!Number.isSafeInteger(entry.id)||entry.id<=0||ids.has(entry.id)||fields.some(field=>typeof entry[field]!=='string')||!entry.name.trim())continue;
          let url;try{url=new URL(entry.url);}catch{continue;}
          if(!['ws:','wss:'].includes(url.protocol)||url.username||url.password||url.hash||!['auto','1','2'].includes(entry.protocol)||!['none','password'].includes(entry.auth)||entry.auth==='password'&&entry.protocol==='1')continue;
          if(!url.pathname.endsWith('/'))url.pathname+='/';
          let password='';try{password=reveal_relay_password(entry.passwordObfuscated??'');}catch{}
          profiles.push({id:entry.id,...Object.fromEntries(fields.map(field=>[field,entry[field]])),url:url.href,password});ids.add(entry.id);
        }
        return {profiles,selected:ids.has(record.selected)?record.selected:profiles[0]?.id??null,active:ids.has(record.active)?record.active:null};
      }catch{return fallback();}
    },
    save({profiles,selected,active}){
      try{
        const record={version:1,profiles:profiles.map(profile=>({id:profile.id,...Object.fromEntries(fields.map(field=>[field,profile[field]])),passwordObfuscated:obscure_relay_password(profile.password)})),selected,active};
        getStorage().setItem(storageKey,JSON.stringify(record));return true;
      }catch{return false;}
    }
  };
}
