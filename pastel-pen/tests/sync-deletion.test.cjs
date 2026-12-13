// Run both sync scripts against a small, non-networked library and Firefox store.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const vm=require('node:vm');
const source=file=>readFileSync(resolve(__dirname,'../..',file),'utf8');
const url='https://example.org/book', key='pastelPen.highlights.v1', article='pastelPen.article:'+url;
const item=id=>({id,url,exact:id,quote:id,color:'#fff176',note:'memo'});

function fixture(onPull=()=>{}){
  let notify,interval,scheduled,changed,intercept,visits=0;
  const requests=[],reads=[],timers=new Set();
  const ChromeUtils={importESModule:()=>({
    setTimeout(fn){timers.add(fn);return fn},
    clearTimeout(fn){timers.delete(fn)}
  })};
  const prefs=new Map(), readers=[], errors=[];
  const annotations=['alpha','beta'].map((id,i)=>({
    id:10+i,key:id,parentID:2,libraryID:1,annotationType:'highlight',
    annotationComment:'memo',annotationColor:'#fff176',
    getRelationsByPredicate:()=>['urn:hibulb:firefox:'+id],
    async saveTx(){if(this.deleted)notify('trash','item',[this.id]);}
  }));
  const att={id:2,parentID:1,attachmentContentType:'text/html',getAnnotations(){visits++;return annotations.filter(a=>!a.deleted)},
    getRelationsByPredicate:()=>['urn:hibulb:page:'+url]};
  const parent={id:1,isRegularItem:()=>true,getAttachments:()=>[att.id]};
  const shelf={name:'사족 · Firefox',getChildItems:()=>[parent]};
  const Zotero={
    Libraries:{userLibraryID:1},Prefs:{get:k=>k==='extensions.hibulb.pair'?'pair':prefs.get(k),set:(k,v)=>prefs.set(k,v)},Server:{Endpoints:{}},Reader:{_readers:readers},
    Items:{get:id=>[null,parent,att][id]},Collections:{getByLibrary:()=>[shelf]},
    Relations:{getByPredicateAndObject:async (type,p,uri)=>annotations.filter(a=>a.getRelationsByPredicate().includes(uri))},
    Notifier:{registerObserver(o){notify=o.notify;return 'sync'},unregisterObserver(){notify=null}},
    logError:e=>errors.push(String(e))
  };
  const Services={uuid:{generateUUID:()=>crypto.randomUUID()},prefs:{getBoolPref:k=>prefs.has(k),setBoolPref:k=>prefs.set(k,true),clearUserPref:k=>prefs.delete(k)}};
  function start(){
    const context=vm.createContext({Zotero,Services,ChromeUtils,URL});
    vm.runInContext(source('zotero-hibulb/bootstrap.js'),context);
    return vm.runInContext(source('zotero-hibulb/sync.js')+';FirefoxSync.start();FirefoxSync',context);
  }
  const plugin=start();
  const send=data=>new Zotero.Server.Endpoints['/hibulb/sync']().init({headers:{'x-hibulb-pair':'pair'},data});
  const db={[key]:{items:[item('alpha'),item('beta'),{...item('local'),url:url+'/other'}]},[article]:'saved','hibulb.pairing':'pair'};
  const local={
    async get(keys){
      reads.push(keys);
      return structuredClone(keys==null?db:Object.fromEntries([keys].flat().map(k=>[k,db[k]])));
    },
    set:async update=>Object.assign(db,structuredClone(update)),
    remove:async keys=>{for(const k of [keys].flat())delete db[k]}
  };
  const context=vm.createContext({URL,AbortSignal,AbortController,crypto,
    browser:{storage:{local,onChanged:{addListener(fn){changed=fn}}}},
    setInterval(fn){interval=fn},setTimeout(fn){scheduled=fn},clearTimeout(){scheduled=null},
    fetch:async (_,opts)=>{
      opts.signal.throwIfAborted();
      const data=JSON.parse(opts.body);
      requests.push(data);
      const r=intercept?.(data)??await send(data);
      if(data.action==='pull')onPull(db);
      const status=r[0]||r;
      return {ok:status>=200&&status<300,status,headers:{get:k=>r[1]?.[k]},json:async()=>JSON.parse(r[2])};
    }});
  for(const file of ['scope','model','zotero-sync'])vm.runInContext(source('pastel-pen/extension/'+file+'.js'),context);
  vm.runInContext('let writes=Promise.resolve()',context);
  const erase=()=>notify('delete','item',[annotations.shift().id]);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  async function flush(){
    await settle();
    const next=scheduled||interval;
    scheduled=null;
    await next();
    await settle();
  }
  const edit=async note=>{
    const sync=vm.runInContext('HiBulbSync',context);
    db[key].items[0].note=note;
    const staged=await sync.stage('note',db[key].items[0]);
    Object.assign(db,staged);
    sync.schedule(Object.keys(staged)[0]);
  };
  return {db,flush,send,erase,start,plugin,readers,shelf,att,errors,edit,requests,reads,timers,settle,changed,
    intercept(fn){intercept=fn},
    visits:()=>visits,modify(note){annotations[0].annotationComment=note;notify('modify','item',[10])}};
}
test('confirmed erasure survives restart and stale retries, even before first pull',async()=>{
  const {db,flush,send,erase,start,plugin,errors}=fixture();
  erase();
  await plugin.stop();start();
  assert.equal(await send({item:item('alpha'),fields:['add','note']}),204);
  await flush();
  assert.deepEqual(db[key].items.map(i=>i.id),['beta','local']);
  assert.equal(db[article],'saved');
  erase();await flush();
  assert.deepEqual(db[key].items.map(i=>i.id),['local']);
  assert.equal(db[article],undefined);
  assert.deepEqual(errors,[]);
});
test('trash clears all matching open readers and keeps the other passage',async()=>{
  const {send,readers,att}=fixture(),calls=[];
  for(const id of [2,3,2])readers.push({itemID:id,async unsetAnnotations(keys){calls.push([id,...keys])}});
  assert.equal(await send({item:item('alpha'),removed:true}),204);
  assert.deepEqual(calls,[[2,'alpha'],[2,'alpha']]);
  assert.deepEqual(att.getAnnotations().map(a=>a.key),['beta']);
});
test('missing collection and pending changes are not deletion signals',async()=>{
  let racing=false;
  const {db,flush,erase,shelf,errors}=fixture(store=>{
    if(racing)store['hibulb.pending.alpha']={revision:'new',item:item('alpha'),fields:['note']};
  });
  shelf.deleted=true;
  await flush();
  assert.equal(db[key].items.length,3);
  erase();
  racing=true;
  await flush();
  assert.deepEqual(db[key].items.map(i=>i.id),['alpha','beta','local']);
  assert.deepEqual(errors,[]);
});
test('idle watches renew without rereading the notebook or walking the library',async()=>{
  const f=fixture();
  await f.flush();
  const visits=f.visits(),reads=f.reads.length;
  for(let i=0;i<4;i++){
    assert.equal(f.timers.size,1);
    [...f.timers][0]();
    await f.settle();
    await f.flush();
  }
  assert.equal(f.visits(),visits);
  assert.equal(f.reads.length,reads);
  assert.deepEqual(f.requests.map(r=>r.action),['pull',...Array(5).fill('watch')]);
  f.modify('updated by Zotero');
  await f.flush();
  assert.equal(f.db[key].items[0].note,'updated by Zotero');
  assert.equal(f.reads.filter(k=>k==null).length,1);
  assert.equal(f.timers.size,1);
  await f.plugin.stop();
  assert.equal(f.timers.size,0);
});
test('a change between a pull and watch registration cannot be lost',async()=>{
  const f=fixture();
  const response=await f.send({action:'pull',known:['alpha','beta']});
  f.modify('happened between requests');
  assert.equal(await f.send({action:'watch',revision:response[1]['X-Sajok-Revision']}),200);
  assert.equal(f.timers.size,0);
});
test('new local edits interrupt idle mode without dropping pending records',async()=>{
  const f=fixture();
  await f.flush();
  await f.edit('typed during watch');
  await f.flush();
  assert.equal(f.att.getAnnotations()[0].annotationComment,'typed during watch');
  assert.equal(f.db['hibulb.pending.alpha'],undefined);
  assert.equal(f.reads.filter(k=>k==null).length,1);
  assert.deepEqual(f.errors,[]);
});
test('a disconnected extension never scans article storage or contacts Zotero',async()=>{
  const f=fixture();
  delete f.db['hibulb.pairing'];
  await f.flush();
  await f.flush();
  assert.deepEqual(f.reads,['hibulb.pairing','hibulb.pairing']);
  assert.equal(f.requests.length,0);
});
test('startup finds a queued deletion even when the Firefox item is gone',async()=>{
  const f=fixture();
  const item=f.db[key].items.shift();
  f.db['hibulb.pending.alpha']={revision:'offline',fields:['remove'],removed:true,item};
  await f.flush();
  assert.equal(f.db['hibulb.pending.alpha'],undefined);
  assert.equal(f.requests[0].removed,true);
  assert.deepEqual(f.att.getAnnotations().map(a=>a.key),['beta']);
  assert.deepEqual(f.errors,[]);
});
test('a full reconciliation catches missed notifications after twelve idle renewals',async()=>{
  const f=fixture();
  await f.flush();
  f.att.getAnnotations()[0].annotationComment='silent change';
  for(let i=0;i<12;i++){
    [...f.timers][0]();
    await f.settle();
  }
  await f.flush();
  assert.equal(f.db[key].items[0].note,'silent change');
  assert.equal(f.requests.filter(r=>r.action==='pull').length,2);
  assert.equal(f.reads.filter(k=>k==null).length,1);
});
test('unpairing retires the old watcher even if it returns later',async()=>{
  const f=fixture();
  await f.flush();
  delete f.db['hibulb.pairing'];
  f.changed({'hibulb.pairing':{oldValue:'pair'}},'local');
  f.erase();
  await f.flush();
  assert.equal(f.db[key].items.length,3);
  assert.deepEqual(f.requests.map(r=>r.action),['pull','watch']);
  assert.equal(f.timers.size,0);
});
test('one unlocatable passage does not pause remote updates to other notes',async()=>{
  const f=fixture();
  const bad=item('unmatched');
  f.db['hibulb.pending.unmatched']={revision:'offline',fields:['add'],item:bad};
  f.intercept(data=>data.item?.id===bad.id?422:undefined);
  await f.flush();
  assert.equal(f.timers.size,1);
  f.modify('changed while a different passage is pending');
  await f.flush();
  assert.equal(f.db[key].items[0].note,'changed while a different passage is pending');
  assert.equal(f.db['hibulb.pending.unmatched'].revision,'offline');
});
test('disconnect during upload stops the rest of the batch and keeps unacknowledged edits',async()=>{
  const f=fixture();
  for(const item of f.db[key].items.slice(0,2)){
    f.db['hibulb.pending.'+item.id]={revision:'offline',fields:['note'],item};
  }
  f.intercept(data=>{
    if(data.item?.id==='alpha'){
      delete f.db['hibulb.pairing'];
      f.changed({'hibulb.pairing':{oldValue:'pair'}},'local');
      return 204;
    }
  });
  await f.flush();
  assert.deepEqual(f.requests.map(r=>r.item?.id),['alpha']);
  assert.equal(f.db['hibulb.pending.alpha'].revision,'offline');
  assert.equal(f.db['hibulb.pending.beta'].revision,'offline');
});
