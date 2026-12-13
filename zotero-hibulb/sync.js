// Loaded into the plugin bootstrap scope. All mutations use the personal library.
var FirefoxSync = (() => {
  const path = '/hibulb/sync', pref = 'extensions.hibulb.pair';
  const predicate = 'dc:relation';
  const recordURI = id => 'urn:hibulb:firefox:' + id;
  const collectionName = '사족 · Firefox';
  // The name identifies the user's existing collection. Never move their items on an update.
  const shelves = new Set([collectionName, 'HiBulb · Firefox']);
  const firefoxCollection = () => Zotero.Collections.getByLibrary(Zotero.Libraries.userLibraryID)
    .find(c => !c.parentID && !c.deleted && shelves.has(c.name));
  function canonical(url) {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw Error('Invalid article URL');
    parsed.hash = '';
    for (const name of [...parsed.searchParams.keys()]) {
      if (/^(utm_.+|fbclid|gclid)$/i.test(name)) parsed.searchParams.delete(name);
    }
    return parsed.href;
  }
  async function linked(uri) {
    return (await Zotero.Relations.getByPredicateAndObject('item', predicate, uri))
      .find(i => i.libraryID === Zotero.Libraries.userLibraryID && !i.deleted);
  }
  function documentIndex(html) {
    const win = Zotero.getMainWindow();
    const doc = new win.DOMParser().parseFromString(html, 'text/html');
    const scope = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal());
    Object.assign(scope,{document:doc,Node:win.Node,NodeFilter:win.NodeFilter,getComputedStyle:el=>el.style});
    Services.scriptloader.loadSubScript('resource://hibulb/anchors.js',scope);
    const anchors = scope.PastelAnchors, index = anchors.index();
    return {doc,anchors,index,win};
  }
  function locate(html,item) {
    const {doc,anchors,index,win}=documentIndex(html);
    let hit=anchors.locate(item,index);
    if (!hit) {
      // Snapshot serialization can change whitespace in otherwise identical text.
      const compact = index.text.replace(/\s/g,''), needle = item.exact.replace(/\s/g,'');
      const at = compact.indexOf(needle);
      if (!needle || at === -1 || compact.indexOf(needle, at + 1) !== -1) return null;
      let count = 0, start, end;
      for (let i=0;i<index.text.length;i++) {
        if (/\s/.test(index.text[i])) continue;
        if (count === at) start=i;
        if (++count === at + needle.length) { end=i+1; break; }
      }
      hit={start,end};
    }
    const first=index.parts.find(p=>p.end>hit.start), last=index.parts.find(p=>p.end>=hit.end);
    if (!first || !last) return null;
    const range=doc.createRange();
    if (first.atomic) range.setStartBefore(first.node); else range.setStart(first.node,hit.start-first.start);
    if (last.atomic) range.setEndAfter(last.node); else range.setEnd(last.node,hit.end-last.start);
    let root=range.commonAncestorContainer;
    if (root.nodeType===3) root=root.parentElement;
    const parts=[];
    for (let el=root;el!==doc.body;el=el.parentElement) {
      if (el.id && doc.querySelectorAll('#'+win.CSS.escape(el.id)).length===1) {parts.unshift('#'+win.CSS.escape(el.id));break;}
      const index=[...el.parentElement.children].filter(s=>s.localName===el.localName).indexOf(el)+1;
      parts.unshift(win.CSS.escape(el.localName)+':nth-of-type('+index+')');
    }
    const prefix=doc.createRange(); prefix.selectNodeContents(root); prefix.setEnd(range.startContainer,range.startOffset);
    const start=prefix.toString().length,end=start+range.toString().length;
    const refined={type:'TextPositionSelector',start,end};
    const position=parts.length?{type:'CssSelector',value:parts.join(' > ')}:refined;
    if(parts.length && (start!==0||end!==root.textContent.length))position.refinedBy=refined;
    return {position,sortIndex:String(Math.min(9999999,hit.start)).padStart(7,'0')};
  }
  async function article(url) {
    const existing=await linked('urn:hibulb:page:'+url);
    if(existing && existing.isAttachment() && !Zotero.Items.get(existing.parentID)?.deleted)return {att:existing,parent:Zotero.Items.get(existing.parentID)};
    const search=new Zotero.Search();search.libraryID=Zotero.Libraries.userLibraryID;
    search.addCondition('url','is',url);
    let parent;
    for(const id of await search.search()){
      const obj=Zotero.Items.get(id);
      if(obj.deleted)continue;
      const p=obj.isRegularItem()?obj:obj.parentID&&Zotero.Items.get(obj.parentID);
      if(!p||p.deleted)continue;
      parent ||= p;
      const att=p.getAttachments().map(id=>Zotero.Items.get(id)).find(a=>a.attachmentContentType==='text/html' && a.getField('url') && canonical(a.getField('url'))===url);
      if(att)return {parent:p,att};
    }
    return {parent};
  }
  function exportRange(source,position) {
    const {doc,anchors,index}=source;
    const root=position.type==='CssSelector'?doc.body.querySelector(position.value):doc.body;
    if(!root)return null;
    const range=doc.createRange();range.selectNodeContents(root);
    const offsets=position.type==='CssSelector'?position.refinedBy:position;
    if(offsets){
      if(offsets.type!=='TextPositionSelector')return null;
      const it=doc.createNodeIterator(root,4);let n,offset=0,start=false,end=false;
      while(n=it.nextNode()){
        if(!start&&offsets.start<offset+n.length){range.setStart(n,offsets.start-offset);start=true;}
        if(offsets.end<=offset+n.length){range.setEnd(n,offsets.end-offset);end=true;break;}
        offset+=n.length;
      }
      if(!start||!end)return null;
    }
    const bounds=anchors.selected(range,index);
    if(!bounds)return null;
    const {start,end}=bounds,text=index.text;
    return {start,end,exact:text.slice(start,end),prefix:text.slice(Math.max(0,start-80),start),suffix:text.slice(end,end+80)};
  }
  function* snapshots() {
    for(const parent of firefoxCollection()?.getChildItems()||[]){
      if(!parent.isRegularItem()||parent.deleted)continue;
      for(const aid of parent.getAttachments()){
        const att=Zotero.Items.get(aid);
        if(att.attachmentContentType!=='text/html')continue;
        const page=att.getRelationsByPredicate(predicate).find(v=>v.startsWith('urn:hibulb:page:'));
        if(page)yield {parent,att,page};
      }
    }
  }
  // Erasing an annotation also erases its relations. Remember the link before
  // Zotero signals deletion, and persist only confirmed deletions across restarts.
  const tracked=new Map(), removedKey=id=>'extensions.hibulb.removed.'+id;
  const wasRemoved=id=>Services.prefs.getBoolPref(removedKey(id),false);
  const recordID=a=>a.getRelationsByPredicate(predicate).find(v=>v.startsWith(recordURI('')))?.slice(recordURI('').length);
  function track(annotation,id=recordID(annotation)) {
    if(!id||annotation.deleted)return;
    tracked.set(annotation.id,{id,attachment:annotation.parentID});
    if(wasRemoved(id))Services.prefs.clearUserPref(removedKey(id));
  }
  // Watchers wait outside the mutation queue. The revision also covers the
  // interval between reading an annotation and subscribing to its changes.
  const watchers=new Set();
  let revision;
  function watch(since) {
    if(!revision||since!==revision)return 200;
    const {setTimeout,clearTimeout}=ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
    return new Promise(resolve=>{
      const finish=status=>{
        clearTimeout(timer);
        watchers.delete(finish);
        resolve(status);
      };
      const timer=setTimeout(()=>finish(204),25000);
      watchers.add(finish);
    });
  }
  function invalidate() {
    revision=null;
    for(const finish of watchers)finish(200);
  }
  function notify(event,type,ids) {
    invalidate();
    if(type!=='item'||(event!=='delete'&&event!=='trash'))return;
    for(const itemID of ids){
      const link=tracked.get(itemID);
      if(!link)continue;
      tracked.delete(itemID);
      const att=Zotero.Items.get(link.attachment);
      const parent=att?.parentID&&Zotero.Items.get(att.parentID);
      if(!parent||att.deleted||parent.deleted)continue;
      Services.prefs.setBoolPref(removedKey(link.id),true);
    }
  }
  async function pull({known:ids,includeRemoved}) {
    if(!Array.isArray(ids))return 400;
    const stamp=revision??=Services.uuid.generateUUID().toString();
    const headers={'Content-Type':'application/json','X-Sajok-Revision':stamp};
    const known=new Set(ids),updates=[];
    for(const {parent,att,page} of snapshots()){
      let source;
      for(const annotation of att.getAnnotations()){
        if(annotation.annotationType!=='highlight')continue;
        const relation=recordID(annotation);
        const id=relation||'zotero-'+annotation.key;
        if(relation)track(annotation,id);
        const record={id,note:annotation.annotationComment||'',color:annotation.annotationColor};
        if(!known.has(id)){
          try {
            source ||= documentIndex(await Zotero.File.getContentsAsync(await att.getFilePathAsync()));
            const anchor=exportRange(source,JSON.parse(annotation.annotationPosition));
            if(!anchor?.exact.trim())continue;
            const layout=readLayout(att,annotation.key);
            Object.assign(record,anchor,{url:page.slice('urn:hibulb:page:'.length),title:parent.getField('title'),
              quote:annotation.annotationText||anchor.exact,createdAt:Zotero.Date.sqlToISO8601(annotation.dateAdded),
              paper:record.color,folded:!(record.note||layout.open)});
          }catch(error){delete headers['X-Sajok-Revision'];Zotero.logError(error);continue;}
        }
        if(!relation){
          annotation.addRelation(predicate,recordURI(id));
          // A link-only save must not replace a reader's in-progress comment.
          await annotation.saveTx({skipNotifier:true});
          track(annotation,id);
        }
        updates.push(record);
      }
    }
    if(includeRemoved){
      for(const id of known){
        if(wasRemoved(id)&&!await linked(recordURI(id)))updates.push({id,removed:true});
      }
    }
    return [200,headers,JSON.stringify(updates)];
  }
  async function receive({item,removed,snapshot,fields}) {
    if(!item||!/^[-_\w]{1,128}$/.test(item.id)||typeof item.exact!=='string'||!item.exact.trim()||
      typeof item.quote!=='string'||!/^#[0-9a-f]{6}$/i.test(item.color)||typeof (item.note??'')!=='string')return 400;
    const url=canonical(item.url), identity=recordURI(item.id);
    let annotation=await linked(identity);
    if(removed){
      if(annotation){
        const {key,parentID}=annotation;
        annotation.deleted=true;
        await annotation.saveTx();
        // Trash is reversible, but only an erase refreshes Zotero's open readers.
        for(const reader of Zotero.Reader._readers.slice()){
          if(reader.itemID===parentID)await reader.unsetAnnotations([key]).catch(e=>Zotero.logError(e));
        }
      }
      return 204;
    }
    if(!annotation&&wasRemoved(item.id))return 204;
    let att=annotation && Zotero.Items.get(annotation.parentID);
    if(!annotation){
      let page=await article(url);att=page.att;
      let html;
      if(att)html=await Zotero.File.getContentsAsync(await att.getFilePathAsync());
      else if(snapshot===undefined)return 409;
      else if(snapshot===null){
        const {HiddenBrowser}=ChromeUtils.importESModule('chrome://zotero/content/HiddenBrowser.mjs');
        const b=new HiddenBrowser({docShell:{allowImages:true}});
        try{await b.load(url,{requireSuccessfulStatus:true});html=await b.snapshot();}finally{b.destroy();}
      } else if(typeof snapshot==='string')html=snapshot;
      else return 400;
      const located=locate(html,item);
      if(!located)return 422;
      const lib=Zotero.Libraries.userLibraryID;
      let col=firefoxCollection();
      if(!col){col=new Zotero.Collection();col.libraryID=lib;col.name=collectionName;await col.saveTx();}
      if(!page.parent){page.parent=new Zotero.Item('webpage');page.parent.libraryID=lib;page.parent.setField('title',item.title||url);page.parent.setField('url',url);}
      page.parent.addToCollection(col.id);await page.parent.saveTx();
      if(!att)att=await Zotero.Attachments.importFromSnapshotContent({url,title:'원문 스냅샷',parentItemID:page.parent.id,snapshotContent:html});
      if(att.addRelation(predicate,'urn:hibulb:page:'+url))await att.saveTx();
      annotation=await Zotero.Annotations.saveFromJSON(att,{key:Zotero.DataObjectUtilities.generateKey(),type:'highlight',
        text:item.quote,comment:item.note||'',color:item.color,pageLabel:'',...located,relations:{[predicate]:identity}});
    }else{
      if(!fields||fields.includes('note')||fields.includes('add'))annotation.annotationComment=item.note||'';
      if(!fields||fields.includes('color')||fields.includes('add'))annotation.annotationColor=item.color;
      await annotation.saveTx();
    }
    track(annotation,item.id);
    const layout=layoutKey(att,annotation.key);
    const previous=readLayout(att,annotation.key),p=item.placement;
    const next={...previous,open:!item.folded,...(p&&[p.x,p.y,p.w].every(Number.isFinite)?{x:p.x,dy:p.y,scale:p.w/300}:{})};
    if(Object.keys(next).some(k=>previous[k]!==next[k])){
      Zotero.Prefs.set(layout,JSON.stringify(next),true);
      layoutChanged(att.id,annotation.key);
    }
    return 204;
  }
  let pending=Promise.resolve(),observer;
  function start() {
    if(!Zotero.Prefs.get(pref,true))Zotero.Prefs.set(pref,Services.uuid.generateUUID().toString().slice(1,-1),true);
    try {
      for(const {att} of snapshots())for(const a of att.getAnnotations())track(a);
    }catch(error){Zotero.logError(error);}
    observer=Zotero.Notifier.registerObserver({notify},['item','collection','collection-item','file'],'sajok-sync');
    class Endpoint {
      supportedMethods=['POST'];supportedDataTypes=['application/json'];
      init({headers,data}){
        if(headers['x-hibulb-pair']!==Zotero.Prefs.get(pref,true))return 403;
        if(data?.action==='watch')return watch(data.revision);
        const result=pending.then(()=>data?.action==='pull'?pull(data):receive(data));
        pending=result.catch(e=>Zotero.logError(e));return result;
      }
    }
    Zotero.Server.Endpoints[path]=Endpoint;
  }
  return {start,stop(){
    delete Zotero.Server.Endpoints[path];
    if(observer)Zotero.Notifier.unregisterObserver(observer);
    invalidate();
    return pending;
  }};
})();
