import * as sandstone from "../dist/sandstone.mjs";
import resources from "./resources/index.mjs";
import {mount_relay_settings} from './relay-settings.mjs';

const from_id = (id) => document.getElementById(id);

const favicon_img = from_id("favicon_img");
const favicon_text = from_id("favicon_text");
const navigate_button = from_id("navigate_button");
const back_button = from_id('back_button');
const forward_button = from_id('forward_button');
const reload_button = from_id('reload_button');
const url_box = from_id("url_box");
const frame_container = from_id("frame_container");
const version_text = from_id("version_text");
const options_button = from_id("options_button");
const options_div = from_id("options_div");
const console_button = from_id('console_button');
const console_div = from_id('console_div');
const close_options_button = from_id("close_options_button");
const eval_js_input = from_id("eval_js_input");
const eval_js_button = from_id("eval_js_button");
const theme_select = from_id("theme_select");
const allow_webrtc_input = from_id('allow_webrtc_input');
const site_data = sandstone.controller.site_data;
const indexed_db = sandstone.controller.indexed_db;
const cache_storage=sandstone.controller.cache_storage;
const file_system=sandstone.controller.file_system;
const service_workers=sandstone.service_workers;
let favicon_blob_url;
let data_render_id = 0;

function apply_theme(value) {
  theme_select.value = value;
  if (value === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
  try { localStorage.setItem("sandstone_theme", value); } catch {}
}

function apply_webrtc(allowed){
  main_frame.default_settings.allow_webrtc=allowed===true;
  allow_webrtc_input.checked=allowed===true;
  try{localStorage.setItem('sandstone_allow_webrtc',allowed===true?'true':'false');}catch{}
}

function set_ui_hidden(hidden) {
  from_id("address_bar").hidden = hidden;
  from_id("show_ui_button").hidden = !hidden;
  if (hidden && options_div.style.display !== "none") toggle_options();
  if (hidden) set_console_open(false);
  if (!hidden) url_box.focus();
}

async function render_site_data() {
  const render_id = ++data_render_id;
  await Promise.all([indexed_db.catalog(),cache_storage.catalog(),service_workers.registrations.catalog(),file_system.storage.catalog()]);
  if (render_id !== data_render_id) return;
  const list = from_id("site_data_list");
  const expanded = new Set([...list.querySelectorAll('details[open]')].map(row => row.dataset.hostname));
  const scroll = list.scrollTop;
  list.replaceChildren();
  const sites = site_data.list();
  for (const site of sites) {
    const row = document.createElement("details");
    row.className = "site_data_row";
    row.dataset.hostname = site.hostname;
    row.open = expanded.has(site.hostname);
    const summary = document.createElement('summary');
    const label = document.createElement("span");
    label.textContent = site.hostname;
    const clear_all = document.createElement('button');
    clear_all.textContent = 'Clear all';
    clear_all.onclick = event => {
      event.preventDefault();event.stopPropagation();
      clear_site_data(site.hostname,{cookies:true,localStorage:true,indexedDB:true,cacheStorage:true,serviceWorkers:true,fileSystems:true});
    };
    summary.append(label,clear_all);
    const table = document.createElement('table');
    table.setAttribute('aria-label','Stored data for '+site.hostname);
    for (const [name, count, action, selection] of [
      ['Cookies',site.cookies,'Clear cookies',{cookies:true,localStorage:false,indexedDB:false}],
      ['Local storage',site.localStorage,'Clear local storage',{cookies:false,localStorage:true,indexedDB:false}],
      ['Databases',site.indexedDB,'Clear IndexedDB',{cookies:false,localStorage:false,indexedDB:true}],
      ['Caches',site.cacheStorage,'Clear caches',{cookies:false,localStorage:false,indexedDB:false,cacheStorage:true}],
      ['Service workers',site.serviceWorkers,'Clear service workers',{cookies:false,localStorage:false,indexedDB:false,serviceWorkers:true}],
      ['Files',site.files,'Clear files',{cookies:false,localStorage:false,indexedDB:false,fileSystems:true}]
    ]) {
      const entry = document.createElement('tr');
      const heading = document.createElement('th');heading.scope='row';heading.textContent=name;
      const total = document.createElement('td');total.className='site_data_count';total.textContent=String(count||0);
      const control = document.createElement('td');control.className='site_data_action';
      if (count) {
        const button = document.createElement('button');button.textContent='Clear';button.setAttribute('aria-label',action);
        button.onclick=()=>clear_site_data(site.hostname,selection);control.append(button);
      } else control.textContent='—';
      entry.append(heading,total,control);table.append(entry);
    }
    row.append(summary,table);
    list.append(row);
  }
  filter_site_data();
  list.scrollTop = scroll;
}

function filter_site_data() {
  const list=from_id('site_data_list'),query=from_id('site_data_search').value.trim().toLowerCase();
  let visible=0;
  for(const row of list.children){row.hidden=!row.dataset.hostname.toLowerCase().includes(query);if(!row.hidden)visible++;}
  const empty=from_id('site_data_empty');empty.hidden=visible>0;
  empty.textContent=list.children.length?'No matching sites.':'No stored site data.';
}

async function clear_site_data(hostname,selection) {
  // Retire the current runtime first so it cannot restore the deleted data.
  const current=main_frame.url;
  const affects_current=current&&sandstone.controller.prepare_site_data_clear(hostname,selection,main_frame.id);
  if(affects_current)main_frame.iframe.src='about:blank';
  if(selection.serviceWorkers)await service_workers.clear_registrations(hostname);
  if(selection.indexedDB)await indexed_db.clear(hostname);
  if(selection.cacheStorage)await cache_storage.clear(hostname);
  if(selection.fileSystems)await file_system.clear(hostname);
  site_data.clear(hostname,selection);
  await render_site_data();
  if(affects_current)await main_frame.navigate_to(current.href,null,{history_mode:'reload'});
}

const main_frame = new sandstone.controller.ProxyFrame();
globalThis.sandstone = sandstone;
globalThis.main_frame = main_frame;

main_frame.special_pages = {
  "sandstone://home": null,
};

function update_navigation_buttons() {
  const {index, entries} = main_frame.history;
  back_button.disabled = main_frame.is_navigating || index <= 0;
  forward_button.disabled = main_frame.is_navigating || index < 0 || index >= entries.length - 1;
  reload_button.disabled = main_frame.is_navigating || !main_frame.url;
}

async function traverse_history(delta) {
  if (main_frame.is_navigating) return;
  await main_frame.eval_js(`history.go(${delta})`);
}

main_frame.on_navigate = () => {
  update_navigation_buttons();
  url_box.value = main_frame.url.href;
  favicon_img.style.display = "none";
  favicon_text.style.display = "initial";
}

main_frame.on_load = async () => {
  update_navigation_buttons();
  url_box.value = main_frame.url.href;
  let favicon_url = await main_frame.get_favicon();
  if (!favicon_url.startsWith("data:")) {
    let response = await sandstone.network.fetch(favicon_url,{mode:'no-cors',destination:'image',referrerPolicy:main_frame.referrer_policy},
      {url:main_frame.url.href,top_url:main_frame.url.href,broadcast_origin:main_frame.broadcast_origin});
    if (!response.ok) return;
    let favicon = await response.blob();
    if (favicon_blob_url) URL.revokeObjectURL(favicon_blob_url);
    favicon_url = favicon_blob_url = URL.createObjectURL(favicon);
  }
  favicon_img.src = favicon_url;
  favicon_img.style.display = "initial";
  favicon_text.style.display = "none";  
}

main_frame.on_url_change = () => {
  update_navigation_buttons();
  url_box.value = main_frame.url.href;
}

async function navigate_clicked() {
  let url = url_box.value;
  if (!url.startsWith("http:") && !url.startsWith("https:") && !url.startsWith("sandstone:")) 
    url_box.value = "https://" + url;
  await main_frame.navigate_to(url_box.value);
}

function toggle_options() {
  options_div.style.display = options_div.style.display === "none" ? "flex" : "none";
  frame_container.style.filter = frame_container.style.filter ? "" : "brightness(50%)";
  
  if (options_div.style.display !== "none") {
    set_console_open(false);
    if (!from_id('site_data_panel').hidden) render_site_data();
  }
}

function set_console_open(open) {
  console_div.hidden = !open;
  console_button.setAttribute('aria-expanded', String(open));
  if (open) {
    if (options_div.style.display !== 'none') toggle_options();
    eval_js_input.focus();
  }
}

function select_options_tab(tab) {
  for (const button of document.querySelectorAll('.options_tabs [role="tab"]')) {
    const selected = button === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    from_id(button.getAttribute('aria-controls')).hidden = !selected;
  }
  if (tab.id === 'site_data_tab') render_site_data();
}

async function create_homepage() {
  let parser = new DOMParser();
  let html = parser.parseFromString(resources["home.html"], "text/html");

  let icon_element = document.querySelector("link[rel='icon']");
  let icon_url = icon_element.href;

  if (!icon_url.startsWith("data:")) {
    let response = await fetch(icon_url);
    let icon_blob = await response.blob();
    icon_url = await new Promise((resolve) => {
      var reader = new FileReader();
      reader.onload = (event) => {resolve(event.target.result)}
      reader.readAsDataURL(icon_blob);
    });
  }

  html.querySelector("link[rel='icon']").href = icon_url;
  html.getElementById("main_img").src = icon_url;
  html.getElementById("sandstone_version").textContent = version_text.textContent;

  let homepage_html = "<!DOCTYPE html>" + html.documentElement.outerHTML;
  main_frame.special_pages["sandstone://home"] = homepage_html;
}

async function main() {
  let theme = "system";
  try { theme = localStorage.getItem("sandstone_theme") || theme; } catch {}
  apply_theme(["system", "light", "dark"].includes(theme) ? theme : "system");
  theme_select.onchange = () => apply_theme(theme_select.value);
  let allow_webrtc=false;
  try{allow_webrtc=localStorage.getItem('sandstone_allow_webrtc')==='true';}catch{}
  apply_webrtc(allow_webrtc);
  allow_webrtc_input.onchange=async()=>{
    apply_webrtc(allow_webrtc_input.checked);
    const status=from_id('webrtc_status');status.textContent='';
    if(main_frame.url)try{await main_frame.navigate_to(main_frame.url.href,null,{history_mode:'reload'});}
    catch(error){status.textContent='Could not reload the site: '+error.message;}
  };
  from_id("hide_ui_button").onclick = () => set_ui_hidden(true);
  from_id("show_ui_button").onclick = () => set_ui_hidden(false);
  from_id('site_data_search').oninput = filter_site_data;
  for (const tab of document.querySelectorAll('.options_tabs [role="tab"]')) {
    tab.onclick = () => select_options_tab(tab);
    tab.onkeydown = event => {
      const tabs = [...document.querySelectorAll('.options_tabs [role="tab"]')];
      let index = tabs.indexOf(tab);
      if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = tabs.length - 1;
      else return;
      event.preventDefault();select_options_tab(tabs[index]);tabs[index].focus();
    };
  }
  if (location.hash)
    url_box.value = location.hash.substring(1);

  let wisp_url = "wss://wisp.mercurywork.shop/";
  if (!location.hostname.endsWith(".pages.dev") && (location.protocol === "http:" || location.protocol === "https:")) {
    wisp_url = location.origin.replace("http", "ws");
  }

  version_text.textContent = `v${sandstone.version.ver} (${sandstone.version.hash})`;
  const relays=mount_relay_settings(from_id('relays_panel'),wisp_url,{
    apply:async(profile,{startup=false}={})=>{
      await sandstone.network.configure_relay(profile,{verify:!startup});
      if(!startup&&main_frame.url)await main_frame.navigate_to(main_frame.url.href,null,{history_mode:'reload'});
    },
    benchmark:profiles=>sandstone.benchmark_relays(profiles,sandstone.create_libcurl_instance)
  });
  await relays.ready;
  options_button.onclick = toggle_options;
  close_options_button.onclick = toggle_options;
  console_button.onclick = () => set_console_open(console_div.hidden);
  from_id('close_console_button').onclick = () => {set_console_open(false);console_button.focus();};
  document.body.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    if (options_div.style.display !== "none") toggle_options();
    else if (!console_div.hidden) {set_console_open(false);console_button.focus();}
  }

  eval_js_button.onclick = () => {
    main_frame.eval_js(eval_js_input.value);
  }

  await create_homepage();
  
  navigate_button.onclick = navigate_clicked;
  back_button.onclick = () => traverse_history(-1);
  forward_button.onclick = () => traverse_history(1);
  reload_button.onclick = () => {
    if (main_frame.url && !main_frame.is_navigating)
      main_frame.navigate_to(main_frame.url.href, null, {history_mode:'reload'});
  };
  from_id('home_button').onclick = () => main_frame.navigate_to('sandstone://home');
  url_box.onkeydown = (event) => {
    if (event.code === "Enter") {
      navigate_clicked();
    }
  }
  frame_container.append(main_frame.iframe);
  await navigate_clicked();

  frame_container.style.backgroundColor = "unset";
}

main();
