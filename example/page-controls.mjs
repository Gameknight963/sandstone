import {read_page_link,make_page_link} from './page-link.mjs';

export function mount_page_controls({frame,closePanels,refreshAppearance}){
  const find=id=>document.getElementById(id),menu=find('app_menu'),menuButton=find('menu_button');
  const initial=read_page_link(location.href),preferences={};let mode=initial.ui,fadeTimer;
  const overrides={title:initial.title,favicon:initial.favicon};
  for(const key of ['title','favicon']){
    try{preferences[key]=localStorage.getItem('sandstone_site_'+key)==='true';}catch{preferences[key]=false;}
    const input=find('use_site_'+key);input.checked=preferences[key];
    input.onchange=()=>{
      preferences[key]=input.checked;overrides[key]=null;
      try{localStorage.setItem('sandstone_site_'+key,String(input.checked));}catch{}
      sync();refreshAppearance();
    };
  }
  function sync(){
    const href=make_page_link(location.href,{site:frame.url?.href||initial.site,ui:mode,...overrides});
    if(href!==location.href)try{history.replaceState(history.state,'',href);}catch{}
  }
  const show=find('show_ui_button');
  function fade(){
    clearTimeout(fadeTimer);
    fadeTimer=setTimeout(()=>{if(!show.matches(':hover,:focus'))show.dataset.faded='true';},1500);
  }
  show.onpointerenter=()=>{clearTimeout(fadeTimer);delete show.dataset.faded;};
  show.onpointerleave=fade;show.onfocus=()=>{clearTimeout(fadeTimer);delete show.dataset.faded;};show.onblur=fade;
  function setMode(value,{focus=true}={}){
    mode=value;menu.hidePopover();clearTimeout(fadeTimer);delete show.dataset.faded;
    find('address_bar').hidden=mode!=='normal';show.hidden=mode!=='hidden';
    if(mode!=='normal')closePanels();
    if(mode==='hidden')fade();
    if(mode==='normal'&&focus)find('url_box').focus();
    sync();
  }
  find('hide_ui_button').onclick=()=>setMode('hidden');show.onclick=()=>setMode('normal');
  const dialog=find('create_link_dialog'),form=find('create_link_form');
  function updateLink(){
    find('link_hidden_note').hidden=find('link_ui').value!=='none';
    const site=find('link_site_url').value.trim();
    let valid=false;try{valid=['http:','https:','sandstone:'].includes(new URL(site).protocol);}catch{}
    find('link_site_url').setCustomValidity(valid?'':'Enter an http:// or https:// site address.');
    const base=new URL(location.href);base.search='';base.hash='';
    find('generated_link').value=valid?make_page_link(base.href,{site,ui:find('link_ui').value,title:find('link_site_title').checked,favicon:find('link_site_favicon').checked}):'';
    find('link_copy_status').textContent='';
  }
  find('create_link_button').onclick=()=>{
    menu.hidePopover();closePanels();find('link_site_url').value=frame.url?.href||initial.site;
    find('link_ui').value=mode;
    for(const key of ['title','favicon'])find('link_site_'+key).checked=preferences[key];
    updateLink();dialog.showModal();
  };
  form.oninput=updateLink;form.onchange=updateLink;
  find('close_create_link').onclick=()=>dialog.close();dialog.onclose=()=>menuButton.focus();
  find('generated_link').onclick=event=>event.target.select();
  form.onsubmit=async event=>{
    event.preventDefault();if(!form.reportValidity())return;
    const output=find('generated_link');let copied=false;
    try{await navigator.clipboard.writeText(output.value);copied=true;}
    catch{output.focus();output.select();try{copied=document.execCommand('copy');}catch{}}
    find('link_copy_status').textContent=copied?'Copied.':'Select and copy the link above.';
  };
  // Apply URL choices before the first page is loaded, including file:// links.
  setMode(mode,{focus:false});
  return {initial,sync,usesSite:key=>overrides[key]??preferences[key],closeMenu:()=>menu.hidePopover()};
}
