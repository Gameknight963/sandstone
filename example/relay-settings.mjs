import {create_relay_preferences} from './relay-preferences.mjs';
export function mount_relay_settings(panel,currentURL,{apply,benchmark}){
  const find=id=>panel.querySelector('#'+id);
  const preferences=create_relay_preferences(currentURL),stored=preferences.load(),profiles=stored.profiles;
  let nextId=profiles.reduce((maximum,profile)=>Math.max(maximum,profile.id+1),1),selected=stored.selected;
  const restored=profiles.find(profile=>profile.id===stored.active);
  let active=null,editing=null,busy=true,returnFocus;
  const results=new Map();
  const form=find('relay_editor'),list=find('relay_profiles'),status=find('relay_status');
  const fields=Object.fromEntries(['name','url','protocol','auth','username','password'].map(name=>[name,find('relay_'+name)]));
  const add=find('relay_add'),save=find('relay_save'),use=find('relay_use'),runBenchmark=find('relay_benchmark');
  const values=()=>Object.fromEntries(Object.entries(fields).map(([name,input])=>[name,input.value]));
  const connection=profile=>JSON.stringify([profile.url,profile.protocol,profile.auth,profile.username,profile.password]);
  const selectedProfile=()=>profiles.find(profile=>profile.id===selected);
  const dirty=()=>!!editing&&JSON.stringify(values())!==editing.baseline;
  const persist=()=>preferences.save({profiles,selected,active:active?.id??null});

  function update_controls(){
    save.disabled=busy||!dirty();add.disabled=busy;
    const profile=selectedProfile();
    use.disabled=busy||!profile||active?.id===profile.id&&connection(active)===connection(profile);
    runBenchmark.disabled=busy||!profiles.length||typeof benchmark!=='function';
    runBenchmark.title='Three fresh connections and 1 MiB downloads per relay. Selects the fastest median completion time without changing the active relay.';
    find('relay_cancel').disabled=busy;
    for(const control of list.querySelectorAll('input,button'))control.disabled=busy;
  }
  function update_auth(){
    const authenticated=fields.auth.value==='password';
    for(const field of panel.querySelectorAll('[data-relay-credentials]'))field.hidden=!authenticated;
    fields.protocol.setCustomValidity(authenticated&&fields.protocol.value==='1'?'Password authentication requires Auto or Wisp v2.':'');
  }
  function update_selection(){
    for(const row of list.querySelectorAll('[data-profile-id]')){
      const chosen=Number(row.dataset.profileId)===selected;
      row.setAttribute('aria-selected',String(chosen));row.querySelector('input').checked=chosen;
    }
    update_controls();
  }
  function render(){
    list.replaceChildren();
    for(const profile of profiles){
      const row=document.createElement('tr');row.dataset.profileId=profile.id;row.dataset.active=String(active?.id===profile.id);
      const selection=document.createElement('td'),radio=document.createElement('input');
      radio.type='radio';radio.name='relay_choice';radio.value=profile.id;radio.setAttribute('aria-label','Select '+profile.name);
      radio.onchange=()=>{selected=profile.id;persist();update_selection();};selection.append(radio);row.append(selection);
      const label=document.createElement('td'),name=document.createElement('span');
      name.className='relay_profile_name';name.textContent=profile.name;label.append(name);
      if(active?.id===profile.id){
        const badge=document.createElement('span');badge.className='relay_current';badge.textContent='(Active)';label.append(badge);
        if(connection(active)!==connection(profile))badge.title='Saved connection settings have not been applied yet';
      }
      row.append(label);
      const result=results.get(profile.id);
      const metric=(value,unit)=>Number.isFinite(value)?value.toFixed(value>=100?0:1)+' '+unit:'\u2014';
      const cells=[metric(result?.connectMs,'ms'),metric(result?.firstByteMs,'ms'),metric(result?.bytesPerSecond/1000000,'MB/s')];
      if(result?.error)cells[0]='Failed';
      for(const text of cells){const cell=document.createElement('td');cell.textContent=text;cell.title=result?.error||(!result?'Not benchmarked':'');row.append(cell);}
      const actions=document.createElement('td'),buttons=document.createElement('div');buttons.className='relay_row_actions';
      for(const [text,handler]of [['Edit',()=>open(profile)],['Remove',()=>remove(profile)]]){
        const button=document.createElement('button');button.type='button';button.textContent=text;button.setAttribute('aria-label',text+' '+profile.name);
        button.onclick=handler;buttons.append(button);
      }
      actions.append(buttons);row.append(actions);list.append(row);
    }
    if(!profiles.length){
      const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=6;
      cell.textContent='No relay configured. Add a relay to get started.';row.append(cell);list.append(row);
    }
    update_selection();
  }
  function open(profile){
    returnFocus=document.activeElement;
    for(const [name,input]of Object.entries(fields)){
      input.value=profile?.[name]??(name==='protocol'?'auto':name==='auth'?'none':'');input.setCustomValidity('');
    }
    editing={id:profile?.id??null,baseline:JSON.stringify(values())};
    find('relay_editor_title').textContent=profile?'Edit '+profile.name:'Add relay';
    form.hidden=false;status.textContent='';update_auth();update_controls();fields.name.focus();
  }
  function close_editor(){
    form.hidden=true;editing=null;form.reset();
    for(const input of Object.values(fields))input.setCustomValidity('');
    update_auth();update_controls();
    if(returnFocus?.isConnected)returnFocus.focus();else add.focus();
  }
  async function remove(profile){
    if(busy)return;
    if(active?.id===profile.id){
      busy=true;update_controls();
      try{await apply(null);active=null;}
      catch(error){status.textContent='Could not disconnect relay: '+error.message;return;}
      finally{busy=false;update_controls();}
    }
    profiles.splice(profiles.indexOf(profile),1);results.delete(profile.id);
    if(editing?.id===profile.id)close_editor();
    if(selected===profile.id)selected=profiles[0]?.id??null;
    status.textContent=active?'Profile removed.':'Profile removed. No relay is active.';
    if(!persist())status.textContent='Could not save relay preferences in this browser.';
    render();(list.querySelector('button')||add).focus();
  }
  add.onclick=()=>open(null);
  find('relay_cancel').onclick=close_editor;
  form.oninput=()=>{
    for(const input of Object.values(fields))input.setCustomValidity('');
    update_auth();update_controls();
  };
  form.onchange=()=>{update_auth();update_controls();};
  form.onsubmit=event=>{
    event.preventDefault();if(busy||!dirty())return;update_auth();
    const name=fields.name.value.trim();fields.name.setCustomValidity(name?'':'Enter a relay name.');
    let url;
    try{
      url=new URL(fields.url.value.trim());
      if(!['ws:','wss:'].includes(url.protocol)||url.username||url.password||url.hash)throw new Error();
      if(!url.pathname.endsWith('/'))url.pathname+='/';fields.url.setCustomValidity('');
    }catch{fields.url.setCustomValidity('Enter a ws:// or wss:// URL without credentials or a fragment.');}
    if(!form.reportValidity())return;
    const previous=profiles.find(profile=>profile.id===editing.id);
    const profile={...values(),id:previous?.id??nextId++,name,url:url.href};
    if(previous)profiles.splice(profiles.indexOf(previous),1,profile);else profiles.push(profile);
    results.delete(profile.id);if(selected===null)selected=profile.id;
    close_editor();render();status.textContent=persist()?'Profile saved.':'Could not save relay preferences in this browser.';
  };
  use.onclick=async()=>{
    const profile=selectedProfile();if(busy||!profile)return;
    busy=true;status.textContent='Connecting to '+profile.name+'...';update_controls();
    try{
      await apply({...profile});active={...profile};
      status.textContent=persist()?profile.name+' is active.':'Relay activated, but preferences could not be saved.';
      render();
    }catch(error){status.textContent='Could not activate relay: '+error.message;}
    finally{busy=false;update_controls();}
  };
  runBenchmark.onclick=async()=>{
    if(busy||typeof benchmark!=='function'||!profiles.length)return;
    busy=true;runBenchmark.textContent='Benchmarking...';status.textContent='Benchmarking relays...';update_controls();
    try{
      // Results contain median totalMs for the same fixed-size resource, plus
      // optional connectMs, firstByteMs, bytesPerSecond and per-relay errors.
      const measured=await benchmark(profiles.map(profile=>({...profile})));
      for(const result of measured)if(profiles.some(profile=>profile.id===result.id))results.set(result.id,result);
      const winner=measured.filter(result=>!result.error&&Number.isFinite(result.totalMs)&&result.totalMs>=0&&profiles.some(profile=>profile.id===result.id))
        .sort((a,b)=>a.totalMs-b.totalMs)[0];
      if(winner){selected=winner.id;persist();status.textContent=profiles.find(profile=>profile.id===selected).name+' selected. Use selected to activate it.';}
      else status.textContent='No successful measurements. The active relay is unchanged.';
      render();
    }catch(error){status.textContent='Benchmark failed: '+error.message;}
    finally{busy=false;runBenchmark.textContent='Benchmark relays';update_controls();}
  };
  render();
  const ready=(async()=>{
    try{await apply(restored?{...restored}:null,{startup:true});active=restored?{...restored}:null;}
    catch(error){status.textContent='Could not restore relay: '+error.message;}
    finally{busy=false;render();}
  })();
  return {ready};
}
