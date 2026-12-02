(() => {
  function create({ dock, rail, menu, closeMenu, onChange }) {
    const el = PastelPen.element;
    const element = el("div", "pen-corner");
    element.hidden = true;
    dock.id = "hibulb-tools";
    dock.inert = true;
    const trigger = el("button", "corner-toggle");
    trigger.type = "button";
    trigger.ariaLabel = trigger.title = "HiBulb tools";
    trigger.ariaExpanded = "false";
    trigger.setAttribute("aria-controls", dock.id);
    trigger.append(el("span", "", "HiBulb"));
    element.append(trigger, dock);

    let timer;
    let near = false;
    function setOpen(open, keyboard = false) {
      clearTimeout(timer);
      if (open === !dock.inert || (open && element.hidden)) return false;
      trigger.ariaExpanded = String(open);
      if (!open && keyboard && element.contains(element.getRootNode().activeElement)) {
        trigger.focus({ preventScroll: true });
      }
      dock.inert = !open;
      if (!open && !menu.hidden) closeMenu();
      if (open && keyboard) dock.querySelector("button").focus({ preventScroll: true });
      onChange();
      return true;
    }

    function approach(inside) {
      if (near === inside) return;
      near = inside;
      clearTimeout(timer);
      if (inside && dock.inert) timer = setTimeout(() => setOpen(true), 120);
      if (!inside && !dock.inert) timer = setTimeout(() => {
        if (menu.hidden && !element.querySelector(":focus-visible")) setOpen(false);
      }, 380);
    }

    // Observe proximity without putting a transparent hit target over the article.
    addEventListener("pointermove", (event) => {
      if (element.hidden || event.pointerType === "touch") return;
      if (event.buttons) {
        if (dock.inert) approach(false);
        return;
      }
      const inCorner = event.clientX >= innerWidth - 72 && event.clientY >= innerHeight - 36;
      if (dock.inert && !inCorner) return approach(false);
      const path = event.composedPath();
      approach(path.includes(element) || (inCorner && !path.includes(rail)));
    }, { capture: true, passive: true });
    addEventListener("pointerout", (event) => {
      if (!event.relatedTarget && event.pointerType !== "touch") approach(false);
    }, true);
    addEventListener("pointerdown", (event) => {
      if (event.composedPath().includes(element)) clearTimeout(timer);
      else setOpen(false);
    }, true);
    trigger.onclick = (event) => setOpen(dock.inert, event.detail === 0);
    element.addEventListener("focusout", (event) => {
      if (!element.contains(event.relatedTarget)) setOpen(false);
    });

    function reset() {
      near = false;
      setOpen(false);
    }
    addEventListener("blur", reset);
    addEventListener("pagehide", reset);
    return { element, reset, close: (keyboard) => setOpen(false, keyboard) };
  }

  globalThis.PastelCorner = { create };
})();
