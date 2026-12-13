var sessions = new Map();
var resource;
var FirefoxSync;
var assets;
var active = false;
const pluginID = 'hibulb@aislop.local';
function install() {}
function uninstall() {}

async function startup({ rootURI }) {
  await Zotero.initializationPromise;
  active = true;
  resource = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
  resource.setSubstitution('hibulb', Services.io.newURI(rootURI));
  assets = Promise.all(['reader.css', 'note.css', 'reader.js'].map(async name =>
    (await Zotero.HTTP.request('GET', 'resource://hibulb/' + name)).responseText));
  Services.scriptloader.loadSubScript(rootURI + 'sync.js', this);
  FirefoxSync.start();
  await Zotero.PreferencePanes.register({ pluginID, src: 'preferences.xhtml' });
  Zotero.Reader.registerEventListener('renderToolbar', mount, pluginID);
  Zotero.Reader.registerEventListener('renderSidebarAnnotationHeader', sidebar, pluginID);
  for (const reader of Zotero.Reader._readers) mount({ reader });
}

async function mount({ reader }) {
  if (sessions.has(reader)) return;
  sessions.set(reader, null);
  try {
    const [css, noteCSS, source] = await assets;
    await reader._initPromise;
    if (!active || !reader._iframeWindow) { sessions.delete(reader); return; }
    const item = Zotero.Items.get(reader.itemID);
    const prefix = 'extensions.hibulb.layout.' + item.libraryID + '.' + item.key + '.';
    const host = {
      getLayout(id) {
        try { return JSON.parse(Zotero.Prefs.get(prefix + id, true) || '{}') || {}; }
        catch { return {}; }
      },
      setLayout(id, changes) {
        Zotero.Prefs.set(prefix + id, JSON.stringify({ ...this.getLayout(id), ...changes }), true);
        for (const [other, session] of sessions) {
          if (other.itemID === reader.itemID) session?.schedule();
        }
      },
      async render(source) {
        const markdown = ChromeUtils.importESModule('resource://hibulb/vendor/markdown.mjs');
        const { html, equations } = markdown.renderMarkdown(source);
        if (!equations.length) return html;
        const math = ChromeUtils.importESModule('resource://hibulb/vendor/math.mjs');
        return html.replace(/<span data-pastel-equation="(\d+)"><\/span>/g,
          (_, index) => math.renderMath(equations[Number(index)]));
      },
      error(error) { Zotero.logError(error); },
      closed() { sessions.delete(reader); }
    };
    const content = reader._iframeWindow.wrappedJSObject;
    content.eval(source);
    const bridge = Cu.cloneInto({
      css, noteCSS,
      openLink: url => { if (/^https?:\/\//i.test(url)) Zotero.launchURL(url); },
      getLayout: id => Cu.cloneInto(host.getLayout(id), content),
      setLayout: (id, changes) => host.setLayout(id, changes),
      render: source => new content.Promise((resolve, reject) => {
        host.render(source).then(resolve, error => reject(String(error)));
      }),
      error: error => Zotero.logError(String(error)),
      closed: host.closed
    }, content, { cloneFunctions: true });
    const session = new content.SajokReader(reader._internalReader, bridge);
    sessions.set(reader, session);
    // Zotero does not replay header events for rows already on screen during an update.
    const doc = reader._iframeWindow.document;
    for (const header of doc.querySelectorAll('[data-sidebar-annotation-id] header .custom-sections')) {
      if (header.querySelector('.hibulb-sidebar-note')) continue;
      const id = header.closest('[data-sidebar-annotation-id]').dataset.sidebarAnnotationId;
      header.append(sidebarButton(doc, reader, id));
    }
  } catch (error) {
    sessions.delete(reader);
    Zotero.logError(error);
  }
}

function sidebar({ reader, doc, params, append }) {
  if (active && params.annotation) append(sidebarButton(doc, reader, params.annotation.id));
}

function sidebarButton(doc, reader, id) {
  const button = doc.createElement('button');
  button.className = 'hibulb-sidebar-note';
  button.title = button.ariaLabel = '여백 메모 열기';
  button.setAttribute('type', 'button');
  button.onpointerdown = event => { event.stopPropagation(); event.preventDefault(); };
  button.onclick = event => { event.stopPropagation(); sessions.get(reader)?.openNote(id, true); };
  return button;
}

async function shutdown() {
  active = false;
  Zotero.Reader.unregisterEventListener('renderToolbar', mount);
  Zotero.Reader.unregisterEventListener('renderSidebarAnnotationHeader', sidebar);
  for (const session of sessions.values()) {
    try { session?.destroy(); } catch (error) { Zotero.logError(error); }
  }
  sessions.clear();
  await FirefoxSync?.stop();
  resource?.setSubstitution('hibulb', null);
}
