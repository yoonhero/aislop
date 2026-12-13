const { key, articleKey, read, colors, colorIndex, element: el } = PastelPen;
const $ = (id) => document.getElementById(id);
const reader = $("reader");
reader.tabIndex = -1;
const entries = $("entries");
const search = $("search");
const url = new URL(location.href);
let active = url.searchParams.get("id") || "";
let source = url.searchParams.get("source") || "";
let mobileOpen = Boolean(active || source);
let data = read();
let current;
let snapshot;
let snapshotSource;
let snapshotRevision = 0;
let requested = active;
const sections = new Map();
const pairs = new WeakMap();
const guide = document.createElementNS("http://www.w3.org/2000/svg", "svg");
const stroke = document.createElementNS(guide.namespaceURI, "path");
guide.classList.add("join");
guide.setAttribute("aria-hidden", "true");
guide.append(stroke);
let paired;
const reflow = new ResizeObserver(trace);

// Follow the baseline to the gutter, then turn the pen into the margin.
function trace() {
  if (!paired || !guide.clientWidth) return;
  const { canvas, marks } = paired;
  const box = guide.getBoundingClientRect();
  const note = canvas.querySelector(".ref").getBoundingClientRect();
  const start = marks[0].getClientRects()[0];
  if (!start) return stroke.removeAttribute("d");
  const x = start.right - box.left, y = start.bottom - box.top - 2;
  const end = note.left - box.left - 6, top = note.top - box.top + note.height / 2;
  const bend = end - 20;
  if (x > bend) return stroke.removeAttribute("d");
  stroke.setAttribute("d", `M${x} ${y} H${bend - 9}
    C${bend + 12} ${y} ${end - 21} ${top} ${end} ${top}`);
}

function pair(section) {
  if (section === paired) return;
  if (paired) {
    reflow.disconnect();
    guide.remove();
    for (const element of [paired.canvas, ...paired.marks]) element.classList.remove("paired");
  }
  paired = section;
  if (!paired) return;
  const { canvas, marks } = paired;
  for (const element of [canvas, ...marks]) element.classList.add("paired");
  const row = canvas.closest(".reader-row");
  row.append(guide);
  reflow.observe(row);
  reflow.observe(canvas);
  trace();
}

for (const event of ["pointerover", "focusin"]) reader.addEventListener(event, ({ target }) => {
  pair(pairs.get(target.closest("mark,.reading-canvas")));
});
reader.addEventListener("pointerleave", () => pair());
reader.addEventListener("focusout", event => { if (!reader.contains(event.relatedTarget)) pair(); });
let listState;
const write = (action, value, id) => browser.runtime.sendMessage({ type: "pastel-write", action, value, id });

function button(label, action, className) {
  const b = el("button", className, label);
  b.type = "button";
  b.onclick = action;
  return b;
}

function notebooks() {
  const query = search.value.trim().toLocaleLowerCase();
  const groups = new Map();
  for (const item of data.items) {
    const id = PastelPenScope.cleanPage(item.url);
    if (!groups.has(id)) groups.set(id, { id, title: item.title || new URL(item.url).hostname, items: [] });
    groups.get(id).items.push(item);
  }
  return [...groups.values()].filter((book) => !query || book.items.some((item) =>
    [item.note, item.quote, item.exact, item.title, item.url].join(" ").toLocaleLowerCase().includes(query)))
    .map((book) => ({
      ...book,
      items: book.items.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) ||
        String(a.createdAt).localeCompare(String(b.createdAt)))
    }));
}

function label(item) {
  return String(item.quote || item.exact).replace(/\s+/g, " ").trim();
}

function renderList(books) {
  const state = JSON.stringify([source, active, search.value, books.map((book) => [book.id, book.title, book.items.map(({ id }) => id)])]);
  if (state === listState) return;
  listState = state;
  $("count").textContent = books.length;
  entries.replaceChildren(...books.map((book, i) => {
    const group = el("details", "book");
    group.open = book.id === source;
    const heading = el("summary", "entry", book.title || "제목 없는 글");
    heading.prepend(el("span", "folio", String(i + 1).padStart(2, "0")));
    heading.onclick = event => {
      if (book.id === source && !matchMedia("(max-width:680px)").matches) return;
      event.preventDefault();
      source = book.id;
      active = book.items[0].id;
      requested = null;
      mobileOpen = true;
      render();
      reader.scrollTop = 0;
      reader.focus({ preventScroll: true });
    };
    group.append(heading);
    const list = el("ol", "contents");
    for (const item of book.items) {
      const link = button(label(item), () => select(book, item.id), "contents-link");
      link.title = label(item);
      link.style.setProperty("--tint", colors[colorIndex(item.color)][1]);
      if (item.id === active) link.setAttribute("aria-current", "location");
      const row = el("li");
      row.append(link);
      list.append(row);
    }
    group.append(list);
    return group;
  }));
  if (!books.length) entries.append(el("p", "empty-list", search.value ? "검색 결과가 없습니다." : "저장한 글이 여기에 모입니다."));
}

function select(book, id) {
  source = book.id;
  document.body.classList.remove("focus");
  active = id;
  requested = id;
  mobileOpen = true;
  render();
  requestAnimationFrame(() => reveal(id, true));
}

function reveal(id, focus = false) {
  const section = sections.get(id);
  if (!section) return;
  if (focus) section.heading.focus({ preventScroll: true });
  section.heading.scrollIntoView({ block: "center" });
}

function render() {
  const books = notebooks();
  const book = books.find((entry) => entry.id === source) ||
    books.find((entry) => entry.items.some((item) => item.id === active)) || books[0];
  source = book?.id;
  if (!book?.items.some((item) => item.id === active)) active = book?.items[0]?.id;
  renderList(books);
  document.body.classList.toggle("reading", mobileOpen);
  if (source !== snapshotSource) {
    snapshotSource = source;
    snapshot = undefined;
    if (source) {
      const request = source;
      const storageKey = articleKey(request);
      browser.storage.local.get(storageKey).then((result) => {
        if (source !== request) return;
        snapshot = result[storageKey] || null;
        snapshotRevision++;
        render();
      });
    }
  }
  if (!book) document.body.classList.remove("focus");
  const view = book ? JSON.stringify([book.id, book.items.map(({ id }) => id), snapshotRevision]) : "";
  if (current !== view || !reader.firstChild) {
    pair();
    current = view;
    flush();
    for (const section of sections.values()) section.note?.dispose();
    sections.clear();
    reader.replaceChildren(book ? detail(book) : empty());
    reader.scrollTop = 0;
    if (requested === active) requestAnimationFrame(() => reveal(active));
  }
  for (const item of book?.items || []) syncPassage(sections.get(item.id), item);
}

function empty() {
  const box = el("section", "empty-reader");
  if (!search.value) {
    const plate = el("img", "plate specimen");
    plate.src = "icons/specimen.png";
    plate.alt = "두 발로 걷는 뱀";
    box.append(plate);
  }
  box.append(
    el("h1", "", search.value ? "검색 결과가 없습니다" : "첫 주석을 남겨 보세요"),
    el("p", "", search.value ? "제목이나 메모에 쓴 다른 단어로 찾아보세요." : "사족에서 형광펜을 켜고 문장을 선택하세요. ‘메모’를 누르면 원문과 주석이 이곳에 함께 저장됩니다."));
  return box;
}

function detail(book) {
  const article = el("article", "detail");
  const bar = el("div", "detail-bar");
  bar.append(button("‹ 목차", () => {
    document.body.classList.remove("focus");
    syncFocus();
    mobileOpen = false;
    render();
    entries.querySelector(".book[open] summary")?.focus();
  }, "back"));
  const link = el("a", "source", "원문 ↗");
  link.href = book.id;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const tools = el("div", "tools");
  function keepPlace(change) {
    const y = bar.getBoundingClientRect().bottom + 12;
    const anchor = reader.scrollTop && [...article.querySelectorAll(".reader-row")]
      .find(row => row.getBoundingClientRect().bottom > y);
    const top = anchor && anchor.getBoundingClientRect().top;
    change();
    if (anchor) reader.scrollTop += anchor.getBoundingClientRect().top - top;
  }
  const focus = button("집중 읽기", () => keepPlace(() => {
    document.body.classList.toggle("focus");
    syncFocus();
  }));
  function syncFocus() {
    const on = document.body.classList.contains("focus");
    focus.textContent = on ? "메모 보기" : "집중 읽기";
    focus.ariaPressed = String(on);
  }
  syncFocus();
  const smaller = button("가−", () => keepPlace(() => resizeText(-1)));
  const larger = button("가+", () => keepPlace(() => resizeText(1)));
  smaller.ariaLabel = "글자 작게";
  larger.ariaLabel = "글자 크게";
  function resizeText(step) {
    const size = Math.max(16, Math.min(28, (Number(localStorage.getItem("typeSize")) || 20) + step));
    document.body.style.setProperty("--type", size + "px");
    smaller.disabled = size === 16;
    larger.disabled = size === 28;
    if (step) localStorage.setItem("typeSize", size);
  }
  resizeText(0);
  tools.append(smaller, larger, focus, ZoteroPanel.control(book, flush));
  bar.append(link, tools);
  const meta = el("div", "eyebrow imprint");
  meta.append(el("span", "", new URL(book.id).hostname || "로컬 파일"),
    el("span", "", "표시한 구절 " + book.items.length + "개"));
  article.append(bar, meta, el("h1", "", book.title || "제목 없는 글"));
  const flow = el("div", "reader-flow");
  if (snapshot === undefined) {
    flow.append(el("p", "reader-hint", "글을 불러오는 중…"));
  } else if (Array.isArray(snapshot?.blocks) && snapshot.blocks.length && typeof snapshot.text === "string") {
    renderArticle(flow, book);
  } else {
    flow.append(el("p", "reader-hint", "발췌만 저장된 글입니다. 원문에서 사족 서재 버튼을 누르면 본문도 저장됩니다."));
    for (const item of book.items) {
      const row = el("section", "reader-row");
      const excerpt = preview(item);
      excerpt.classList.add("reader-copy");
      excerpt.tabIndex = -1;
      row.append(excerpt);
      attachAnnotations(row, [{ item, heading: excerpt, marks: [...excerpt.querySelectorAll("mark")] }]);
      flow.append(row);
    }
  }
  for (const section of sections.values()) {
    pairs.set(section.canvas, section);
    for (const mark of section.marks) pairs.set(mark, section);
  }
  article.append(flow);
  return article;
}

const blockTags = new Set("h1 h2 h3 h4 h5 h6 p li blockquote pre figcaption td d-math".split(" "));
const inlineTags = new Set("sup sub em strong b i code".split(" "));

function renderArticle(flow, book) {
  const offset = Number.isFinite(snapshot.offset) ? snapshot.offset : 0;
  const anchors = book.items.flatMap((item) => {
    const range = PastelAnchors.locate({ ...item, start: item.start - offset, end: item.end - offset }, snapshot);
    return range ? [{ item, start: range.start + offset, end: range.end + offset }] : [];
  });
  for (const block of snapshot.blocks) {
    if (!Array.isArray(block?.chunks) || !block.chunks.length) continue;
    const tag = blockTags.has(block.tag) && !["li", "td", "d-math"].includes(block.tag) ? block.tag : "p";
    if (tag === "h1" && block.chunks.map((chunk) => chunk?.text || "").join("").trim() === book.title.trim()) continue;
    const row = el("section", "reader-row");
    const copy = el(tag, "reader-copy");
    if (block.tag === "li") copy.classList.add("reader-list-item");
    if (block.tag === "d-math") copy.classList.add("reader-equation");
    row.append(copy);
    const annotations = [];
    for (const chunk of block.chunks) {
      if (typeof chunk?.text !== "string" || !Number.isFinite(chunk.start) || !Number.isFinite(chunk.end)) continue;
      const hits = anchors.filter((anchor) => anchor.start < chunk.end && anchor.end > chunk.start);
      const renderChunk = (text, covering) => {
        const inline = inlineTags.has(chunk.inline) ? el(chunk.inline) : null;
        const content = chunk.math && mathNode(chunk.math) || document.createTextNode(text);
        inline?.append(content);
        if (!covering.length) {
          copy.append(inline || content);
          return;
        }
        const mark = el("mark", chunk.math ? "formula" : "");
        mark.append(inline || content);
        copy.append(mark);
        for (const { item } of covering) {
          const existing = sections.get(item.id) || annotations.find((annotation) => annotation.item.id === item.id);
          if (existing) existing.marks.push(mark);
          else {
            mark.tabIndex = -1;
            annotations.push({ item, heading: mark, marks: [mark] });
          }
        }
      };
      if (!hits.length || chunk.atomic) {
        renderChunk(chunk.text, hits);
        continue;
      }
      const cuts = [...new Set([chunk.start, chunk.end, ...hits.flatMap(({ start, end }) =>
        [Math.max(start, chunk.start), Math.min(end, chunk.end)])])].sort((a, b) => a - b);
      for (let i = 1; i < cuts.length; i++) {
        const start = cuts[i - 1];
        const end = cuts[i];
        renderChunk(chunk.text.slice(start - chunk.start, end - chunk.start),
          hits.filter((hit) => hit.start < end && hit.end > start));
      }
    }
    attachAnnotations(row, annotations);
    flow.append(row);
  }
  const missing = book.items.filter((item) => !sections.has(item.id));
  if (missing.length) flow.append(el("p", "reader-hint", "본문 밖에서 표시한 구절"));
  for (const item of missing) {
    const row = el("section", "reader-row");
    const excerpt = preview(item);
    excerpt.classList.add("reader-copy");
    excerpt.tabIndex = -1;
    row.append(excerpt);
    attachAnnotations(row, [{ item, heading: excerpt, marks: [...excerpt.querySelectorAll("mark")] }]);
    flow.append(row);
  }
}

function attachAnnotations(row, annotations) {
  if (!annotations.length) return;
  const aside = el("aside", "reader-notes");
  aside.ariaLabel = "이 구절의 메모";
  for (const { item, heading, marks } of annotations) {
    const canvas = el("div", "reading-canvas");
    const section = { heading, canvas, marks };
    const number = String(sections.size + 1).padStart(2, "0");
    const ref = button(number, () => reveal(item.id, true), "ref");
    ref.ariaLabel = "구절로 이동 " + number;
    canvas.append(ref);
    const options = el("details", "passage-options");
    const more = el("summary", "", "···");
    more.title = more.ariaLabel = "구절 메뉴";
    options.append(more, button("표시와 메모 삭제", async () => {
      if (!confirm("표시와 메모를 함께 지울까요?")) return;
      await section.note?.flush();
      await write("remove", undefined, item.id);
    }, "delete"));
    canvas.append(options);
    aside.append(canvas);
    sections.set(item.id, section);
  }
  row.append(aside);
}

function syncPassage(section, item) {
  if (!section) return;
  const { canvas } = section;
  for (const mark of section.marks) mark.style.setProperty("--tint", colors[colorIndex(item.color)][1]);
  // Decide once on opening the article so a save never folds a note mid-sentence.
  const folded = item.notebookFolded ?? section.folded ??
    (item.note ? item.note.length > 160 || String(item.note).split("\n").length > 5 : item.folded !== false);
  if (section.folded !== folded) {
    section.folded = folded;

    section.note?.flush();
    section.note?.dispose();
    section.note = null;
    canvas.className = "reading-canvas";
    canvas.querySelector(".sticky")?.remove();
    canvas.querySelector(".open-sticky")?.remove();
    canvas.querySelector(".note-summary")?.remove();
    if (folded) {
      canvas.append(button("", async () => {
        data = read(await write("notebookFolded", false, item.id));
        render();
        if (!section.note?.editor.value) section.note?.edit();
        else section.note?.card.querySelector(".sticky-fold").focus({ preventScroll: true });
      }, "open-sticky"));
    } else return mountSticky(section, item);
  }
  if (folded) {
    const open = canvas.querySelector(".open-sticky");
    open.textContent = item.note ? "펼치기" : "+ 메모";
    let summary = canvas.querySelector(".note-summary");
    if (!item.note) return summary?.remove();
    if (!summary) {
      summary = button("", () => open.click(), "note-summary");
      canvas.append(summary);
    }
    summary.textContent = item.note;
  } else {
    section.note.item = item;
    section.note.update(item);
  }
}

function mountSticky(section, item) {
  const { canvas } = section;

  const note = PastelSticky.create({
    item,
    save: (action, value) => write(action, value, item.id),
    collapse: async () => {
      if (await note.flush() === false) return;
      data = read(await write("notebookFolded", true, item.id));
      render();
      canvas.querySelector(".open-sticky")?.focus({ preventScroll: true });
    },
  });
  section.note = note;
  canvas.append(note.card);
}

function preview(item) {
  const frame = el("section", "preview");
  frame.ariaLabel = "원문 발췌";
  const body = el("div", "passage");
  const blocks = Array.isArray(item.context) && item.context.length ? item.context :
    [[{ text: item.prefix, marked: false }, { text: item.quote || item.exact, marked: true }, { text: item.suffix, marked: false }]];
  for (const block of blocks) {
    if (!Array.isArray(block)) continue;
    const paragraph = el("p");
    for (const chunk of block) {
      if (typeof chunk?.text !== "string") continue;
      const node = el(chunk.marked ? "mark" : "span", chunk.math ? "formula" : "");
      node.append(chunk.math && mathNode(chunk.math) || document.createTextNode(chunk.text));
      paragraph.append(node);
    }
    body.append(paragraph);
  }
  frame.append(body);
  return frame;
}

const mathTags = new Set("math mrow mi mn mo mtext mspace ms mfrac msqrt mroot mstyle mphantom mpadded msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mtd".split(" "));
function mathNode(tree, depth = 0) {
  if (typeof tree === "string") return document.createTextNode(tree);
  if (!Array.isArray(tree) || !mathTags.has(tree[0]) || depth > 30) return null;
  const node = document.createElementNS("http://www.w3.org/1998/Math/MathML", tree[0]);
  for (const child of tree.slice(1)) {
    const element = mathNode(child, depth + 1);
    if (element) node.append(element);
  }
  return node;
}

function flush() {
  return Promise.all([...sections.values()].map((section) => section.note?.flush()));
}

search.value = url.searchParams.get("q") || "";
search.oninput = () => {
  flush();
  mobileOpen = false;
  render();
};
addEventListener("pagehide", flush);
$("exportBtn").onclick = async () => {
  await flush();
  const payload = read((await browser.storage.local.get(key))[key]);
  const stored = await browser.storage.local.get([...new Set(payload.items.map(item => articleKey(PastelPenScope.cleanPage(item.url))))]);
  payload.articles = Object.fromEntries([...new Set(payload.items.map((item) => PastelPenScope.cleanPage(item.url)))]
    .filter((page) => stored[articleKey(page)]).map((page) => [page, stored[articleKey(page)]]));
  const objectURL = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const a = el("a");
  a.href = objectURL;
  a.download = "sajok.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(objectURL), 1000);
};
$("importFile").onchange = async (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const value = file.name.endsWith(".jsonl") ? text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)) : JSON.parse(text);
    const incoming = read(Array.isArray(value) ? { items: value } : value);
    if (!incoming.items.length) throw new Error("가져올 구절이 없습니다.");
    await flush();
    await write("import", incoming);
    const snapshots = Object.fromEntries(Object.entries(value?.articles || {})
      .filter(([page, article]) => incoming.items.some((item) => PastelPenScope.cleanPage(item.url) === page) &&
        typeof article?.text === "string" && Array.isArray(article.blocks))
      .map(([page, article]) => [articleKey(page), article]));
    if (Object.keys(snapshots).length) await browser.storage.local.set(snapshots);
    $("notice").textContent = "구절 " + incoming.items.length + "개를 가져왔습니다.";
  } catch (error) {
    $("notice").textContent = error.message;
  } finally {
    input.value = "";
  }
};

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const articleChange = source && changes[articleKey(source)];
  if (articleChange) {
    snapshot = articleChange.newValue || null;
    snapshotRevision++;
  }
  if (changes[key]) data = read(changes[key].newValue);
  if (articleChange || changes[key]) render();
});
browser.storage.local.get(key).then((result) => {
  data = read(result[key]);
  render();
});
