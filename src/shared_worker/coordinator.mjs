import {ActorInbox} from './inbox.mjs';
import {create_bootstrap_nonce} from '../bootstrap.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});return {promise,resolve,reject};};
const aborted=()=>new DOMException('Shared worker client is unavailable','AbortError');

// A native constructor document belongs to a UI, but its initialization and
// communication belong here. Never tie the scope to its first requesting UI.
export class SharedActorCoordinator{
  constructor({owners,prepare,onError=()=>{}}){
    if(typeof owners?.acquire!=='function'||typeof prepare!=='function')throw new TypeError('Shared worker ownership and preparation are required');
    Object.assign(this,{owners,prepare,onError});this.instances=new Map();this.calls=new Map();
  }
  cancel(call,reason=aborted()){
    if(call.closed)return;call.closed=true;this.calls.delete(call.id);call.ended.reject(reason);
    call.relay?.close();call.peer.close();
    if(call.inbox!==call.record?.inbox)call.inbox?.close(reason);
    call.record?.clients.delete(call);
  }
  closeRecord(record,reason=aborted(),{logical=false,drain=false}={}){
    if(record.closed)return;record.closed=true;record.reason=reason;
    if(this.instances.get(record.id)===record)this.instances.delete(record.id);
    record.scope.removeEventListener('abort',record.abort);record.controller.abort(reason);record.inbox.close(reason);record.prepared?.close();record.prepared?.port.close();record.ready.reject(reason);
    if(!drain)for(const call of [...record.clients])this.cancel(call,reason);
    if(logical)this.owners.closeWorker(record.id);
  }
  start(acquired,inbox,entry,initialization){
    const record={id:acquired.id,instance:inbox.hello.instance,nonce:acquired.profile.nonce,inbox,scope:entry.controller.signal,controller:new AbortController(),ready:deferred(),clients:new Set(),tasks:new Map(),completed:new Set()};
    record.abort=()=>this.closeRecord(record,record.scope.reason);record.scope.addEventListener('abort',record.abort,{once:true});
    this.instances.set(record.id,record);
    const check=()=>{if(record.nativeReady&&!record.tasks.size&&!record.closed)record.ready.resolve(record);};
    const done=(kind,id)=>{
      const key=kind+':'+id;let found=false;if(record.completed.delete(key))return;
      for(const [task,resource] of record.tasks)if(resource===key){record.tasks.delete(task);found=true;}
      if(!found)record.completed.add(key);check();
    };
    inbox.listen(event=>{
      for(const port of event.ports)port.close();if(record.closed)return;
      const message=event.data;
      if(event.type==='messageerror'){this.closeRecord(record,new DOMException('Shared worker control could not be decoded','DataCloneError'),{logical:true});return;}
      const bootstrap=message?.sandstone_actor===record.nonce&&message.instance===record.instance;
      const runtime=message?.sandstone_worker===record.instance;if(!bootstrap&&!runtime)return;
      if(bootstrap&&message.type==='ready'){record.nativeReady=true;check();}
      else if(runtime&&message.type==='task-pending'){
        const resource=message.resource,key=resource?.kind==='broadcast'&&typeof resource.id==='string'?resource.kind+':'+resource.id:null;
        if(!key||!record.completed.delete(key))record.tasks.set(message.id,key);check();
      }else if(runtime&&message.type==='task-settled'){
        const key=record.tasks.get(message.id);if(message.failed&&key){record.tasks.delete(message.id);record.completed.add(key);}else if(!key)record.tasks.delete(message.id);check();
      }else if(message.type==='scope-error'||message.type==='error'||message.type==='invalid-initialization'){
        const error=new Error(String(message.message||'Shared worker initialization failed'));error.name=String(message.name||'Error');
        for(const call of record.clients)try{this.onError(call,error);}catch{}
        this.closeRecord(record,error,{logical:true});
      }else if(message.type==='closed')this.closeRecord(record,aborted(),{logical:true,drain:true});
    });
    (async()=>{
      try{
        const prepared=await this.prepare(entry.descriptor,initialization,{signal:record.controller.signal});
        if(record.closed){prepared.close();prepared.port.close();return;}record.prepared=prepared;
        if(typeof prepared.runtime!=='string'||!(prepared.port instanceof MessagePort))throw new TypeError('A trusted runtime and worker service port are required');
        prepared.resources?.addEventListener('complete',event=>done(event.data.kind,event.data.id),{signal:record.controller.signal});
        inbox.port.postMessage({sandstone_actor:record.nonce,instance:record.instance,type:'initialize',runtime:prepared.runtime,options:prepared.options},[prepared.port]);
      }catch(error){this.closeRecord(record,error,{logical:true});}
    })();
    if(record.scope.aborted)record.abort();return record;
  }
  async connect(ui,document,descriptor,initialization,peer){
    if(this.closed||!(peer instanceof MessagePort))throw new TypeError('A live shared worker coordinator and client port are required');
    const call={id:create_bootstrap_nonce(),ui,document,peer,ended:deferred(),pending:true};this.calls.set(call.id,call);
    const wait=promise=>Promise.race([promise,call.ended.promise]);
    const acquire=async()=>{
      const pending=this.owners.acquire(ui,document,descriptor);pending.then(value=>{if(call.closed)value.port.close();},()=>{});
      const value=await wait(pending);call.client=value.client;
      const entry=this.owners.registry.ids.get(value.id);if(call.closed||!entry){value.port.close();throw aborted();}
      call.inbox=new ActorInbox(value.port,value.profile.nonce,{signal:entry.controller.signal});await wait(call.inbox.ready);return value;
    };
    try{
      let acquired=await acquire();
      for(;;){
        const inbox=call.inbox,entry=this.owners.registry.ids.get(acquired.id);if(!entry||call.closed)throw aborted();
        let record=this.instances.get(acquired.id);
        if(record?.instance!==inbox.hello.instance){
          if(record)this.closeRecord(record);
          if(inbox.hello.phase!=='bootstrap')throw new DOMException('Unknown initialized native worker','InvalidStateError');
          record=this.start(acquired,inbox,entry,initialization);
        }
        call.record=record;
        if(inbox!==record.inbox&&inbox.hello.phase!=='ready'){inbox.close();call.inbox=null;}
        await wait(record.ready.promise);if(call.closed||record.closed)throw record.reason||aborted();
        if(inbox!==record.inbox&&inbox.hello.phase==='ready'){
          call.relay=inbox.bridge(peer,{onError:error=>{try{this.onError(call,error);}catch{}}});record.clients.add(call);call.pending=false;
          const closed=()=>this.cancel(call);inbox.port.addEventListener('close',closed,{once:true});peer.addEventListener('close',closed,{once:true});
          return {id:record.id,connection:call.id,client:call.client,profile:record.prepared.profile};
        }
        acquired=await acquire();
      }
    }catch(error){this.cancel(call,error);throw error;}
  }
  release(ui,document){for(const call of [...this.calls.values()])if(call.ui===ui&&call.document===document)this.cancel(call);return this.owners.release(ui,document);}
  closeUI(ui){for(const call of [...this.calls.values()])if(call.ui===ui)this.cancel(call);}
  close(){if(this.closed)return;this.closed=true;for(const call of [...this.calls.values()])this.cancel(call);for(const record of [...this.instances.values()])this.closeRecord(record);}
}
