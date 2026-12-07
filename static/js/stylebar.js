/**
 * 글상자 선택 시 나타나는 플로팅 스타일 툴바 (요구사항 #2)
 */

function toHexColor(val, fallback) {
  if (!val || val === "transparent") return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(val)) return val;
  return fallback;
}

export function initStyleBar({ getSelectedNodes, onApplyStyle, onRequestEdit, onRequestAttach, onRequestInlineImage, isReadOnly }) {
  const bar = document.getElementById("style-toolbar");
  const fontSizeEl = document.getElementById("st-font-size");
  const boldEl = document.getElementById("st-bold");
  const colorEl = document.getElementById("st-color");
  const bgEl = document.getElementById("st-bg-color");
  const bgTransEl = document.getElementById("st-bg-transparent");
  const borderColorEl = document.getElementById("st-border-color");
  const borderStyleEl = document.getElementById("st-border-style");
  const borderWidthEl = document.getElementById("st-border-width");
  const shapeEl = document.getElementById("st-shape");
  const editBtn = document.getElementById("st-edit-btn");
  const attachBtn = document.getElementById("st-attach-btn");
  const inlineImgBtn = document.getElementById("st-inline-img-btn");

  bar.addEventListener("mousedown", (e) => {
    e.stopPropagation();
  });

  function syncToolbar() {
    const selected = getSelectedNodes();
    if (!selected.length) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    const st = selected[0].style || {};

    const fs = String(st.fontSize || 12);
    if (![...fontSizeEl.options].some((o) => o.value === fs)) {
      const opt = document.createElement("option");
      opt.value = fs;
      opt.textContent = `${fs}pt`;
      fontSizeEl.appendChild(opt);
    }
    fontSizeEl.value = fs;
    boldEl.classList.toggle("active", st.fontWeight === "bold");
    colorEl.value = toHexColor(st.color, "#111827");
    bgEl.value = toHexColor(st.bgColor, "#FFFFFF");
    borderColorEl.value = toHexColor(st.borderColor, "#2E66C2");
    borderStyleEl.value = st.borderStyle || "solid";
    borderWidthEl.value = String(st.borderWidth ?? 1.5);
    shapeEl.value = st.shape || "pill";

    const readOnly = isReadOnly();
    for (const el of bar.querySelectorAll("select, input, button")) {
      el.disabled = readOnly;
    }
  }

  fontSizeEl.addEventListener("change", () => {
    onApplyStyle({ fontSize: Number(fontSizeEl.value) });
  });

  boldEl.addEventListener("click", () => {
    const selected = getSelectedNodes();
    if (!selected.length) return;
    const isBold = selected[0].style?.fontWeight === "bold";
    onApplyStyle({ fontWeight: isBold ? "normal" : "bold" });
  });

  colorEl.addEventListener("input", () => {
    onApplyStyle({ color: colorEl.value });
  });

  bgEl.addEventListener("input", () => {
    onApplyStyle({ bgColor: bgEl.value });
  });

  bgTransEl.addEventListener("click", () => {
    onApplyStyle({ bgColor: "transparent" });
  });

  borderColorEl.addEventListener("input", () => {
    onApplyStyle({ borderColor: borderColorEl.value });
  });

  borderStyleEl.addEventListener("change", () => {
    const bs = borderStyleEl.value;
    const patch = { borderStyle: bs };
    if (bs === "none") {
      patch.borderWidth = 0;
    } else if (Number(borderWidthEl.value) === 0) {
      patch.borderWidth = bs === "double" ? 3 : 1.5;
      borderWidthEl.value = String(patch.borderWidth);
    }
    onApplyStyle(patch);
  });

  borderWidthEl.addEventListener("change", () => {
    const bw = Number(borderWidthEl.value);
    const patch = { borderWidth: bw };
    if (bw === 0) {
      patch.borderStyle = "none";
      borderStyleEl.value = "none";
    } else if (borderStyleEl.value === "none") {
      patch.borderStyle = "solid";
      borderStyleEl.value = "solid";
    }
    onApplyStyle(patch);
  });

  shapeEl.addEventListener("change", () => {
    const shape = shapeEl.value;
    const patch = { shape };
    if (shape === "double-rounded") {
      patch.borderStyle = "double";
      patch.borderWidth = Math.max(3, Number(borderWidthEl.value) || 3);
    } else if (shape === "none") {
      patch.borderStyle = "none";
      patch.borderWidth = 0;
      patch.bgColor = "transparent";
    } else if (borderStyleEl.value === "none") {
      patch.borderStyle = "solid";
      patch.borderWidth = 1.5;
      if (borderColorEl.value === "#ffffff") {
        patch.borderColor = "#2E66C2";
      }
    }
    onApplyStyle(patch);
  });

  editBtn.addEventListener("click", () => {
    const selected = getSelectedNodes();
    if (selected.length) {
      onRequestEdit(selected[0].id);
    }
  });

  attachBtn.addEventListener("click", () => {
    const selected = getSelectedNodes();
    if (selected.length) {
      onRequestAttach(selected[0].id);
    }
  });

  inlineImgBtn.addEventListener("click", () => {
    const selected = getSelectedNodes();
    if (selected.length) {
      onRequestInlineImage(selected[0].id);
    }
  });

  return { syncToolbar };
}
