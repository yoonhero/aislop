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
  let notify,flush;
  const prefs=new Map(), readers=[], errors=[];
  const annotations=['alpha','beta'].map((id,i)=>({
    id:10+i,key:id,parentID:2,libraryID:1,annotationType:'highlight',
    annotationComment:'memo',annotationColor:'#fff176',
    getRelationsByPredicate:()=>['urn:hibulb:firefox:'+id],
    async saveTx(){if(this.deleted)notify('trash','item',[this.id]);}
  }));
  const att={id:2,parentID:1,attachmentContentType:'text/html',getAnnotations:()=>annotations.filter(a=>!a.deleted),
    getRelationsByPredicate:()=>['urn:hibulb:page:'+url]};
  const parent={id:1,isRegularItem:()=>true,getAttachments:()=>[att.id]};
  const shelf={name:'사족 · Firefox',getChildItems:()=>[parent]};
  const Zotero={
    Libraries:{userLibraryID:1},Prefs:{get:()=>'pair'},Server:{Endpoints:{}},Reader:{_readers:readers},
    Items:{get:id=>[null,parent,att][id]},Collections:{getByLibrary:()=>[shelf]},
    Relations:{getByPredicateAndObject:async (type,p,uri)=>annotations.filter(a=>a.getRelationsByPredicate().includes(uri))},
    Notifier:{registerObserver(o){notify=o.notify;return 'sync'},unregisterObserver(){notify=null}},
    logError:e=>errors.push(String(e))
  };
  const Services={prefs:{getBoolPref:k=>prefs.has(k),setBoolPref:k=>prefs.set(k,true),clearUserPref:k=>prefs.delete(k)}};
  function start(){return vm.runInNewContext(source('zotero-hibulb/sync.js')+';FirefoxSync.start();FirefoxSync',{Zotero,Services,URL})}
  const plugin=start();
  const send=data=>new Zotero.Server.Endpoints['/hibulb/sync']().init({headers:{'x-hibulb-pair':'pair'},data});
  const db={[key]:{items:[item('alpha'),item('beta'),{...item('local'),url:url+'/other'}]},[article]:'saved','hibulb.pairing':'pair'};
  const local={
    get:async keys=>structuredClone(keys==null?db:Object.fromEntries([keys].flat().map(k=>[k,db[k]]))),
    set:async update=>Object.assign(db,structuredClone(update)),
    remove:async keys=>{for(const k of [keys].flat())delete db[k]}
  };
  const context=vm.createContext({URL,AbortSignal,browser:{storage:{local}},setInterval(fn){flush=fn},setTimeout(){},clearTimeout(){},
    fetch:async (_,opts)=>{const r=await send(JSON.parse(opts.body));onPull(db);return {ok:true,json:async()=>JSON.parse(r[2])}}});
  for(const file of ['scope','model','zotero-sync'])vm.runInContext(source('pastel-pen/extension/'+file+'.js'),context);
  vm.runInContext('let writes=Promise.resolve()',context);
  const erase=()=>notify('delete','item',[annotations.shift().id]);
  return {db,flush,send,erase,start,plugin,readers,shelf,att,errors};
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
