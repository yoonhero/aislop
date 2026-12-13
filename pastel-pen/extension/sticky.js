(() => {
  const { element: el, colors, colorIndex } = PastelPen;
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

  function create({ item, save, collapse, layout }) {
    const card = el("section", "sticky");
    card.ariaLabel = "구절 메모";
    const grip = el("button", "sticky-grip", "⠿");
    grip.type = "button";
    grip.ariaLabel = "메모 이동";
    grip.title = "끌거나 방향키로 이동";
    const fold = el("button", "sticky-fold", "−");
    fold.type = "button";
    fold.ariaLabel = "메모 접기";
    fold.onclick = collapse;
    const head = el("header", "sticky-head");
    if (layout) head.append(grip);


    const editor = el("textarea", "sticky-editor");
    editor.ariaLabel = "메모 내용";
    editor.placeholder = "메모 쓰기…";
    editor.maxLength = 4000;
    const status = el("span", "sticky-status");
    status.setAttribute("role", "status");
    head.append(status, fold);
    card.append(head, editor);
    const preview = PastelNotePreview.attach(card, editor);

    let draft;
    let pending;
    let timer;
    let busy = false;
    function flush() {
      clearTimeout(timer);
      if (draft === undefined) return pending;
      const value = draft;
      draft = undefined;
      const request = save("note", value).then(() => {
        if (pending !== request) return false;
        pending = undefined;
        if (draft === undefined) status.textContent = "저장됨";
        return draft === undefined;
      }, () => {
        if (pending !== request) return false;
        pending = undefined;
        if (draft !== undefined) return false;
        draft = value;
        status.textContent = "저장 실패";
        return false;
      });
      pending = request;
      return request;
    }
    editor.oninput = () => {
      draft = editor.value;
      status.textContent = "저장 중…";
      clearTimeout(timer);
      timer = setTimeout(flush, 200);
    };
    editor.onblur = () => {
      flush();
      preview.refresh();
    };
    function update(next) {
      card.style.setProperty("--paper", colors[colorIndex(next.paper || next.color)][1]);
      if (!pending && draft === undefined && !editor.matches(":focus")) {
        editor.value = next.note || "";
        preview.refresh();
      }
    }

    let start;
    grip.onpointerdown = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      grip.focus({ preventScroll: true });
      start = { x: event.clientX, y: event.clientY, rect: card.getBoundingClientRect(), id: event.pointerId };
      busy = true;
      card.classList.add("handling");
      grip.setPointerCapture(event.pointerId);
    };
    grip.onpointermove = (event) => {
      if (start?.id !== event.pointerId) return;
      layout(start.rect, event.clientX - start.x, event.clientY - start.y, false);
    };
    grip.onpointerup = (event) => {
      if (start?.id !== event.pointerId) return;
      const { rect, x, y } = start;
      start = undefined;
      busy = false;
      card.classList.remove("handling");
      if (event.clientX !== x || event.clientY !== y) layout(rect, event.clientX - x, event.clientY - y, true);
    };
    grip.onlostpointercapture = () => {
      if (!start) return;
      start = undefined;
      busy = false;
      card.classList.remove("handling");
      layout();
    };
    grip.onkeydown = (event) => {
      const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key];
      if (!delta) return;
      event.preventDefault();
      layout(card.getBoundingClientRect(), ...delta, true);
    };
    update(item);
    return { card, editor, edit: preview.edit, dispose: preview.dispose, update, flush, get busy() { return busy; } };
  }

  function constrain(rect, width, height) {
    const w = clamp(rect.w, Math.min(320, width - 16), width - 16);
    const h = clamp(rect.h, Math.min(244, height - 16), height - 16);
    return { x: clamp(rect.x, 8, width - w - 8), y: clamp(rect.y, 8, height - h - 8), w, h };
  }

  function place(card, { x, y, w, h }) {
    Object.assign(card.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
  }

  globalThis.PastelSticky = { create, constrain, place };
})();
