const { key, read, colors, colorIndex, element: el } = PastelPen;
const S = PastelPenScope;
const $ = (id) => document.getElementById(id);
const write = (action, value) => browser.runtime.sendMessage({ type: "pastel-write", action, value });

async function boot() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const url = S.cleanPage(tab?.url);
  let data = read((await browser.storage.local.get(key))[key]);
  const scope = $("scope");
  const toggle = $("toggle");
  const swatches = colors.map(([name, color]) => {
    const b = el("button");
    b.type = "button";
    b.style.background = color;
    b.title = name;
    b.ariaLabel = name;
    b.onclick = async () => {
      data = read(await write("color", color));
      render();
    };
    return b;
  });
  $("colors").append(...swatches);
  function render() {
    const enabled = url && S.scopeValue(data.prefs, scope.value, url);
    const rule = url && S.resolve(data.prefs, url);
    toggle.textContent = enabled ? "켜짐" : "꺼짐";
    toggle.ariaChecked = String(Boolean(enabled));
    $("scopeHint").textContent = rule?.scope === "page" && scope.value !== "page" ? "이 페이지에 따로 설정한 값이 우선합니다." : "";
    swatches.forEach((b, i) => { b.ariaPressed = String(i === colorIndex(data.prefs.color)); });
  }
  $("pageLabel").textContent = url ? (new URL(url).hostname || "로컬 파일") : "형광펜을 쓸 수 없는 페이지";
  $("pageLabel").title = $("pageLabel").textContent;
  scope.disabled = toggle.disabled = !url;
  scope.onchange = render;
  toggle.onclick = async () => {
    data = read(await write("scope", { scope: scope.value, url, enabled: toggle.ariaChecked !== "true" }));
    render();
  };
  $("review").onclick = () => browser.runtime.sendMessage({ type: "PASTEL_PEN_OPEN_REVIEW", source: url });
  render();
}
boot().catch(console.warn);

(async () => {
  const key = "hibulb.pairing";
  async function status() {
    const stored = await browser.storage.local.get(key);
    $("pair").hidden = $("pair").labels[0].hidden = Boolean(stored[key]);
    const pending = stored[key] ? Object.keys(await browser.storage.local.get(null)).filter(k => k.startsWith("hibulb.pending.")).length : 0;
    $("syncStatus").textContent = stored[key] ? (pending ? pending + "건 대기 중" : "연결됨") : "연결 안 됨";
    $("connect").textContent = stored[key] ? "연결 해제" : "연결";
  }
  $("connect").onclick = async () => {
    if ((await browser.storage.local.get(key))[key]) await browser.storage.local.remove(key);
    else {
      const code = $("pair").value.trim();
      if (!/^[a-f0-9-]{36}$/i.test(code)) { $("syncStatus").textContent = "연결 코드를 확인하세요."; return; }
      await browser.storage.local.set({[key]:code});
    }
    $("pair").value = "";
    await status();
  };
  browser.storage.onChanged.addListener(changes => {
    if (changes[key] || Object.keys(changes).some(k => k.startsWith("hibulb.pending."))) status();
  });
  await status();
})();
