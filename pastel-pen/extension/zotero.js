// Only the extension's reading room talks to Zotero. No page scripts or remote API.
const ZoteroPanel = (() => {
  const { element: el, key, read } = PastelPen;
  const items = "users/0/items";
  const dialog = document.getElementById("zotero");
  const body = document.getElementById("zBody");
  const status = document.getElementById("zStatus");
  const conflict = "Zotero의 메모나 서재가 변경됐습니다. 원본을 확인한 뒤 다시 연결하세요.";
  const errors = {
    401: "권한이 만료됐습니다. 다시 저장하면 권한을 요청합니다.",
    403: "Zotero 설정의 고급 탭에서 다른 앱의 접근을 허용하세요.",
    404: "연결한 문헌이 없습니다. 연결을 해제하고 다른 문헌을 선택하세요.",
    412: conflict, 429: "잠시 후 다시 시도하세요."
  };

  async function request(path, server, payload, headers = {}) {
    headers["Zotero-Allowed-Request"] = "1";
    if (server) headers["Zotero-Server-ID"] = server;
    if (payload) headers["Content-Type"] = "application/json";
    const response = await fetch("http://localhost:23119/api/" + path, {
      method: payload ? "POST" : "GET", headers, body: JSON.stringify(payload),
      redirect: "error", credentials: "omit", cache: "no-store",
      signal: AbortSignal.timeout(path === "local/authorize" ? 120000 : 10000)
    }).catch(() => { throw Error("이 컴퓨터에서 Zotero 10을 열고 다시 시도하세요."); });
    if (!response.ok) throw Error(errors[response.status] || "Zotero 오류 " + response.status);
    const id = response.headers.get("Zotero-Server-ID");
    if (!id || (server && id !== server)) throw Error(conflict);
    return { server: id, data: await response.json() };
  }

  function noteHTML(book, passages) {
    const note = el("div");
    const source = el("a", "", book.title);
    source.href = book.id;
    note.append(el("h2", "", "사족"), source);
    for (const item of passages) {
      note.append(el("blockquote", "", item.quote || item.exact));
      for (const line of (item.note || "").split("\n")) if (line) note.append(el("p", "", line));
    }
    return note.innerHTML;
  }

  async function publish(link, note) {
    const { server, parent, child, version, token } = link;
    const auth = "scholia.auth:" + server;
    const { data } = await request(items + "/" + (child || parent), server);
    if (data.data.deleted || (child && (data.version !== version || data.data.parentItem !== parent))) throw Error(conflict);
    let secret = (await browser.storage.local.get(auth))[auth];
    if (!secret) {
      const grant = await request("local/authorize", server, { appName: "사족" });
      secret = grant.data.key;
      if (grant.data.remember) await browser.storage.local.set({ [auth]: secret });
    }
    const headers = { "Zotero-API-Key": secret };
    if (!child) headers["Zotero-Write-Token"] = token;
    const entry = child ? { key: child, version, note } : { itemType: "note", parentItem: parent, note };
    const result = await request(items, server, [entry], headers).catch(async error => {
      if (error.message === errors[401]) await browser.storage.local.remove(auth);
      throw error;
    });
    if (result.data.unchanged?.[0]) return link;
    const saved = result.data.successful?.[0];
    if (!saved?.key || !Number.isInteger(saved.version)) throw Error(errors[result.data.failed?.[0]?.code] || "Zotero에 메모를 저장하지 못했습니다.");
    return { ...link, child: saved.key, version: saved.version };
  }

  function control(book, flush) {
    const storageKey = "scholia.link:" + book.id;
    const trigger = el("button", "", "Zotero");
    const load = async () => (await browser.storage.local.get(storageKey))[storageKey];
    const label = link => { trigger.textContent = link ? "Zotero 연결됨" : "Zotero"; };
    load().then(label);
    trigger.onclick = async () => {
      const current = await load();
      status.textContent = "";
      body.replaceChildren();
      dialog.showModal();
      let busy = false;
      dialog.oncancel = event => { if (busy) event.preventDefault(); };
      async function run(action) {
        if (busy) return;
        busy = true;
        dialog.querySelectorAll("button").forEach(b => b.disabled = true);
        try { await action(); }
        catch (error) { status.textContent = error.message; }
        finally {
          busy = false;
          dialog.querySelectorAll("button").forEach(b => b.disabled = false);
        }
      }
      function action(text, fn, style) {
        const b = el("button", style, text);
        b.type = "button";
        b.onclick = () => run(fn);
        return b;
      }
      function linked(link) {
        label(link);
        document.getElementById("zTitle").textContent = "연결한 문헌";
        const open = el("a", "", link.title + " ↗");
        open.href = "zotero://select/library/items/" + link.parent;
        const save = action(link.child ? "Zotero 메모 갱신" : "Zotero에 메모 만들기", async () => {
          status.textContent = "저장 중입니다. Zotero에서 권한 요청을 확인하세요.";
          if ((await flush()).includes(false)) throw Error("수정 중인 내용을 먼저 저장하세요.");
          const db = read((await browser.storage.local.get(key))[key]);
          const passages = db.items.filter(item => PastelPenScope.cleanPage(item.url) === book.id).sort((a,b) => a.start - b.start);
          if (!passages.length) throw Error("저장할 구절이 없습니다.");
          if ((await load())?.token !== link.token) throw Error(conflict);
          const saved = await publish(link, noteHTML(book, passages));
          await browser.storage.local.set({ [storageKey]: saved });
          linked(saved);
          status.textContent = "Zotero에 저장했습니다.";
        }, "primary");
        const unlink = action("연결 해제", async () => {
          await browser.storage.local.remove(storageKey);
          label(null);
          search();
        });
        const notes = el("div", "library-notes");
        const show = action("문헌 메모 읽기", async () => {
          status.textContent = "메모를 불러오는 중…";
          const { data } = await request(items + "/" + link.parent + "/children?itemType=note", link.server);
          const children = data.filter(item => item.data.itemType === "note" && !item.data.deleted);
          status.textContent = children.length ? "" : "이 문헌에 메모가 없습니다.";
          notes.replaceChildren(...children.map(item => {
            const template = el("template");
            template.innerHTML = item.data.note;
            // Keep library HTML inert. Display only plain text in the reader.
            for (const node of template.content.querySelectorAll("br,p,li,blockquote,h1,h2,h3,h4")) node.after("\n");
            const row = el("details");
            const text = template.content.textContent.trim();
            const heading = item.key === link.child ? "사족" : text.split("\n")[0].slice(0,80);
            const go = el("a", "", "Zotero에서 열기 ↗");
            go.href = "zotero://select/library/items/" + item.key;
            row.append(el("summary", "", heading || "제목 없는 메모"));
            const rest = text.startsWith(heading + "\n") ? text.slice(heading.length).trim() : text;
            if (rest && rest !== heading) row.append(el("p", "", rest));
            row.append(go);
            return row;
          }));
        });
        body.replaceChildren(open, el("p", "", "표시한 구절과 메모를 문헌 아래에 하나의 노트로 저장합니다."), save, show, unlink, notes);
      }
      function search() {
        document.getElementById("zTitle").textContent = book.title;
        status.textContent = "";
        const form = el("form");
        const input = el("input");
        input.type = "search";
        input.ariaLabel = "제목이나 저자로 검색";
        input.value = book.title;
        const results = el("div");
        form.append(input, el("button", "", "검색"));
        form.onsubmit = event => {
          event.preventDefault();
          run(async () => {
            const query = input.value.trim();
            if (!query) return;
            results.replaceChildren();
            status.textContent = "검색 중…";
            const params = new URLSearchParams({ q: query, limit: 12, itemType: "-attachment || note" });
            const { server, data } = await request(items + "/top?" + params);
            status.textContent = data.length ? "" : "검색 결과가 없습니다. 제목 일부나 저자 이름으로 찾아보세요.";
            for (const item of data) {
              const title = [item.data.title, item.meta?.creatorSummary, item.meta?.parsedDate?.slice(0,4)].filter(Boolean).join(" · ");
              results.append(action(title, async () => {
                const link = { server, parent: item.key, title, token: crypto.randomUUID().replaceAll("-", "") };
                await browser.storage.local.set({ [storageKey]: link });
                linked(link);
              }, "result"));
            }
          });
        };
        body.replaceChildren(el("p", "", "이 글과 연결할 문헌을 선택하세요."), form, results);
        input.focus();
        input.select();
      }
      if (current) linked(current);
      else search();
    };
    return trigger;
  }
  return { control };
})();
