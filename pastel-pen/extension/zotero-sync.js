// Each pending record is written atomically with its Firefox notebook change.
const HiBulbSync = (() => {
  const prefix = "hibulb.pending.", pairing = "hibulb.pairing";
  const storage = browser.storage.local;
  const pending = new Set();
  let index, running = false, rerun = false, timer, watcher;
  let connection = new AbortController();

  // Recover persisted edits once per background page, including deleted records
  // whose IDs no longer exist in the notebook. Retain only their storage keys.
  async function queue() {
    index ??= storage.get(null).then(store => {
      for (const key of Object.keys(store)) if (key.startsWith(prefix)) pending.add(key);
    }).catch(error => { index = null; throw error; });
    await index;
    return [...pending];
  }

  function schedule(key) {
    if (key) pending.add(key);
    clearTimeout(timer);
    timer = setTimeout(flush, 700);
  }

  async function stage(action, item) {
    if (!item || !/^https?:/.test(item.url) || !["add", "note", "color", "placement", "fold", "remove"].includes(action)) return {};
    const key = prefix + item.id;
    const stored = await storage.get([pairing, key]);
    if (!stored[pairing]) return {};
    const fields = [...new Set([...(stored[key]?.fields || []), action])];
    return { [key]: { revision: crypto.randomUUID(), removed: action === "remove", fields, item } };
  }

  function transport(token, signal) {
    return (body, timeout = 65000) => fetch("http://127.0.0.1:23119/hibulb/sync", {
      method: "POST", credentials: "omit", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      headers: { "Content-Type": "application/json", "Zotero-Allowed-Request": "1", "X-HiBulb-Pair": token },
      body: JSON.stringify(body)
    });
  }

  async function push(post, change) {
    const { context, path, notebookPlacement, ...item } = change.item;
    const send = snapshot => post({ item, removed: change.removed, fields: change.fields, snapshot });
    let response = await send();
    if (response.status === 409) {
      const tabs = await browser.tabs.query({});
      const tab = tabs.find(t => PastelPenScope.cleanPage(t.url) === item.url);
      if (tab) {
        await browser.tabs.executeScript(tab.id, {file:"vendor/snapshot.js"});
        const [html] = await browser.tabs.executeScript(tab.id, {code:
          '(async()=>{if(location.href.split("#")[0]!=='+JSON.stringify(item.url)+')return null;const page=await HiBulbSingleFile.getPageData({removeScripts:true,removeFrames:true,blockAudios:true,blockVideos:true,removeHiddenElements:false});return location.href.split("#")[0]==='+JSON.stringify(item.url)+'?page.content:null})()'
        });
        if (html) response = await send(html);
      } else response = await send(null); // Request Zotero's own web capture.
    }
    return response.ok;
  }

  // A sleeping request never holds the write queue. Renew without reading the
  // notebook, and periodically reconcile fully even if a notification was missed.
  async function watch(post, revision) {
    if (watcher?.revision === revision) return;
    const current = watcher = { revision };
    try {
      for (let i = 0; i < 12; i++) {
        const response = await post({ action: "watch", revision }, 35000);
        if (current !== watcher || !response.ok) return;
        if (response.status !== 204) break;
      }
      if (!running) schedule();
    } catch (error) {
      if (current === watcher) console.debug("Sajok sync will retry", error.message);
    } finally {
      if (watcher === current) watcher = null;
    }
  }

  async function flush() {
    if (running) { rerun = true; return; }
    running = true;
    const { signal } = connection;
    try {
      const token = (await storage.get(pairing))[pairing];
      if (!token || signal.aborted) return;
      const post = transport(token, signal);
      const keys = await queue();
      const changes = keys.length ? await storage.get(keys) : {};
      for (const key of keys) {
        if (signal.aborted) return;
        const change = changes[key];
        if (!change) { pending.delete(key); continue; }
        try {
          if (!await push(post, change)) continue;
          const ack = writes.then(async () => {
            const latest = await storage.get([pairing, key]);
            if (!signal.aborted && latest[pairing] === token && latest[key]?.revision === change.revision) {
              await storage.remove(key);
              pending.delete(key);
            }
          });
          writes = ack.catch(console.warn);
          await ack;
        } catch (error) {
          if (signal.aborted) return;
          console.debug("Sajok will retry this annotation", error.message);
          if (error instanceof TypeError) return;
        }
      }
      if (signal.aborted) return;
      const revision = await pull(post, token, signal);
      if (revision && !signal.aborted && !rerun) watch(post, revision);
    } catch (error) { if (!signal.aborted) console.debug("Sajok sync will retry", error.message); }
    finally {
      running = false;
      if (rerun) { rerun = false; schedule(); }
    }
  }

  async function pull(post, token, signal) {
    const {key,read,articleKey}=PastelPen;
    const records=read((await storage.get(key))[key]).items;
    const response=await post({action:"pull",known:records.map(i=>i.id),includeRemoved:true});
    if(!response.ok)return;
    const known=new Map(records.map(item=>[item.id,item]));
    const updates=(await response.json()).filter(update=>{
      const item=known.get(update.id);
      return update.removed || !item || (item.note||"")!==update.note || item.color!==update.color;
    });
    const apply=writes.then(async()=>{
      const stored=await storage.get(updates.length ? [pairing,key,...updates.map(i=>prefix+i.id)] : pairing);
      if(signal.aborted||stored[pairing]!==token)return;
      const revision=response.headers.get("X-Sajok-Revision");
      if(!updates.length)return revision;
      const data=read(stored[key]),local=new Map(data.items.map(i=>[i.id,i])),removedPages=new Set();
      let changed=false;
      for(const update of updates){
        if(stored[prefix+update.id])continue;
        const item=local.get(update.id);
        if(update.removed===true){
          if(item){
            local.delete(item.id);
            removedPages.add(item.url);
            changed=true;
          }
        }else if(!item){
          if(update.exact && update.url){data.items.unshift(update);local.set(update.id,update);changed=true;}
        }else if((item.note||"")!==update.note || item.color!==update.color){
          item.note=update.note;item.color=update.color;changed=true;
        }
      }
      if(removedPages.size){
        data.items=data.items.filter(item=>local.has(item.id));
        for(const item of data.items)removedPages.delete(item.url);
      }
      if(changed)await storage.set({[key]:data});
      if(removedPages.size)await storage.remove([...removedPages].map(articleKey));
      return revision;
    });
    writes=apply.catch(console.warn);
    return apply;
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[pairing]) {
      connection.abort();
      connection = new AbortController();
      watcher = null;
      schedule();
    }
  });
  setInterval(() => { if (!running && (!watcher || pending.size)) return flush(); }, 30000);
  schedule();
  return { stage, schedule, count: async () => (await queue()).length };
})();
