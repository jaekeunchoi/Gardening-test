/**
 * SVG 커넥터 + ThinkWise 글상자 + 원형 배지 + 첨부 아이콘 + 인라인 이미지 렌더러
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export function renderMindmap({
  svgEl,
  nodesLayerEl,
  layout,
  selectedIds,
  editingNodeId,
  handlers,
}) {
  renderConnectors(svgEl, layout.connectors);

  nodesLayerEl.innerHTML = "";

  for (const [nodeId, pos] of layout.positions.entries()) {
    const node = layout.byId.get(nodeId);
    if (!node) continue;
    const children = layout.childrenMap.get(nodeId) || [];
    const depth = pos.depth;
    const isSelected = selectedIds.has(nodeId);
    const isEditing = editingNodeId === nodeId;

    const wrap = document.createElement("div");
    wrap.className = `node-wrap${isSelected ? " selected" : ""}`;
    wrap.dataset.nodeId = nodeId;
    wrap.style.left = `${pos.x}px`;
    wrap.style.top = `${pos.y}px`;

    const topRow = document.createElement("div");
    topRow.className = "node-top-row";

    const box = document.createElement("div");
    const style = node.style || {};
    const shape = style.shape || "pill";
    box.className = `node-box shape-${shape}`;
    box.style.minWidth = `${pos.boxWidth}px`;
    box.style.minHeight = `${pos.boxHeight}px`;
    applyBoxStyle(box, style, depth, pos.boxWidth, pos.boxHeight);

    if (isEditing) {
      const editor = document.createElement("textarea");
      editor.className = "node-editor";
      editor.value = node.text || "";
      editor.style.fontSize = `${style.fontSize || 12}pt`;
      editor.style.fontWeight = style.fontWeight || "normal";
      editor.style.color = style.color || "#111827";
      box.appendChild(editor);
      handlers.onMountEditor(editor, node, box);
    } else {
      const span = document.createElement("span");
      span.className = "node-text";
      span.textContent = node.text || "";
      span.style.fontSize = `${style.fontSize || 12}pt`;
      span.style.fontWeight = style.fontWeight || "normal";
      span.style.color = style.color || "#111827";
      box.appendChild(span);
    }

    // 글상자 마우스 & 모바일 더블탭 이벤트
    box.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      handlers.onNodeMouseDown(nodeId, e);
    });
    box.addEventListener("dblclick", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      handlers.onNodeDoubleClick(nodeId, e);
    });

    let touchStartPt = null;
    let lastNodeTapAt = 0;
    box.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 1) {
          touchStartPt = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }
      },
      { passive: true }
    );
    box.addEventListener("touchend", (e) => {
      if (document.body.classList.contains("dragging-node")) {
        touchStartPt = null;
        return;
      }
      if (!touchStartPt || e.changedTouches.length !== 1) return;
      const t = e.changedTouches[0];
      const moved = Math.hypot(t.clientX - touchStartPt.x, t.clientY - touchStartPt.y);
      touchStartPt = null;
      if (moved > 8) return;
      const now = Date.now();
      if (now - lastNodeTapAt < 340) {
        lastNodeTapAt = 0;
        e.preventDefault();
        handlers.onNodeDoubleClick(nodeId, e);
      } else {
        lastNodeTapAt = now;
      }
    });

    // 드래그 앤 드롭 파일 첨부
    wrap.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        wrap.classList.add("drop-target");
      }
    });
    wrap.addEventListener("dragleave", () => {
      wrap.classList.remove("drop-target");
    });
    wrap.addEventListener("drop", (e) => {
      wrap.classList.remove("drop-target");
      if (e.dataTransfer?.files?.length) {
        e.preventDefault();
        e.stopPropagation();
        handlers.onDropFiles(nodeId, e.dataTransfer.files);
      }
    });

    topRow.appendChild(box);

    // 3단계 이하 하위 개수 원형 배지 (요구사항 #11, #12)
    if (depth >= 3 && children.length > 0) {
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = `collapse-badge${node.collapsed ? " is-collapsed" : ""}`;
      badge.textContent = node.collapsed ? String(children.length) : "−";
      const badgeLabel = node.collapsed
        ? `하위 ${children.length}개 펼치기`
        : `하위 ${children.length}개 접기`;
      badge.setAttribute("aria-label", badgeLabel);
      badge.title = node.collapsed
        ? `${badgeLabel} (클릭 또는 Alt+↓)`
        : `${badgeLabel} (클릭 또는 Alt+↑)`;
      badge.style.left = "16px";
      badge.style.top = `${pos.boxHeight}px`;
      badge.addEventListener("mousedown", (e) => {
        e.stopPropagation();
      });
      badge.addEventListener("dblclick", (e) => {
        e.stopPropagation();
      });
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        handlers.onToggleCollapse(nodeId);
      });
      topRow.appendChild(badge);
    }

    // 글상자 오른쪽 첨부파일 아이콘 & 추가 버튼 (요구사항 #6, #7)
    const attCluster = document.createElement("div");
    attCluster.className = "node-att-cluster";
    const attachments = node.attachments || [];

    if (attachments.length > 0) {
      const attBtn = document.createElement("button");
      attBtn.type = "button";
      attBtn.className = "att-indicator-btn";
      attBtn.innerHTML = `📎<span>${attachments.length}</span>`;
      attBtn.addEventListener("mousedown", (e) => e.stopPropagation());
      attBtn.addEventListener("dblclick", (e) => e.stopPropagation());
      attBtn.addEventListener("mouseenter", (e) => {
        handlers.onAttachmentHover(node, attBtn, e);
      });
      attBtn.addEventListener("mouseleave", () => {
        handlers.onAttachmentLeave();
      });
      attBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (attachments.length === 1) {
          handlers.onOpenAttachment(attachments[0]);
        } else {
          handlers.onAttachmentHover(node, attBtn, e, true);
        }
      });
      attCluster.appendChild(attBtn);
    }

    const addAttBtn = document.createElement("button");
    addAttBtn.type = "button";
    addAttBtn.className = "att-add-btn";
    addAttBtn.textContent = "+📎";
    addAttBtn.title = "파일 첨부 (엑셀, PDF, 파워포인트, 이미지 등)";
    addAttBtn.addEventListener("mousedown", (e) => e.stopPropagation());
    addAttBtn.addEventListener("dblclick", (e) => e.stopPropagation());
    addAttBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onRequestAttach(nodeId);
    });
    attCluster.appendChild(addAttBtn);

    const addInlineImgBtn = document.createElement("button");
    addInlineImgBtn.type = "button";
    addInlineImgBtn.className = "inline-img-add-btn";
    addInlineImgBtn.textContent = "+🖼️";
    addInlineImgBtn.title = "글상자 하단에 사진 바로 추가 (또는 Ctrl+V)";
    addInlineImgBtn.addEventListener("mousedown", (e) => e.stopPropagation());
    addInlineImgBtn.addEventListener("dblclick", (e) => e.stopPropagation());
    addInlineImgBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onRequestInlineImage(nodeId);
    });
    attCluster.appendChild(addInlineImgBtn);

    topRow.appendChild(attCluster);
    wrap.appendChild(topRow);

    // 글상자 하단 인라인 이미지 (요구사항 #8)
    const inlineImages = node.inline_images || [];
    if (inlineImages.length > 0) {
      const imgsWrap = document.createElement("div");
      imgsWrap.className = "inline-images-wrap";
      for (const imgItem of inlineImages) {
        const card = document.createElement("div");
        card.className = "inline-img-card";
        card.addEventListener("mousedown", (e) => e.stopPropagation());
        card.addEventListener("dblclick", (e) => e.stopPropagation());

        const imgEl = document.createElement("img");
        imgEl.src = imgItem.url;
        imgEl.alt = imgItem.filename || "붙여넣은 이미지";
        imgEl.style.width = `${imgItem.width || 240}px`;
        imgEl.addEventListener("load", () => {
          if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
            handlers.onInlineImageLoaded?.(imgItem.url, imgEl.naturalHeight / imgEl.naturalWidth);
          }
        });
        imgEl.addEventListener("click", (e) => {
          e.stopPropagation();
          handlers.onOpenInlineImage(imgItem);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "inline-img-del";
        delBtn.textContent = "✕";
        delBtn.title = "이미지 삭제";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          handlers.onDeleteInlineImage(nodeId, imgItem.id);
        });

        const resizeHandle = document.createElement("div");
        resizeHandle.className = "inline-img-resize";
        resizeHandle.title = "드래그하여 이미지 크기 조절";
        resizeHandle.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          e.preventDefault();
          handlers.onResizeInlineImageStart(nodeId, imgItem, imgEl, e);
        });
        resizeHandle.addEventListener(
          "touchstart",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            handlers.onResizeInlineImageStart(nodeId, imgItem, imgEl, e);
          },
          { passive: false }
        );

        card.appendChild(imgEl);
        card.appendChild(delBtn);
        card.appendChild(resizeHandle);
        imgsWrap.appendChild(card);
      }
      wrap.appendChild(imgsWrap);
    }

    nodesLayerEl.appendChild(wrap);
  }
}

export function applyBoxStyle(box, style, depth, width, height) {
  const shape = style?.shape || "pill";
  const bg = style?.bgColor || "transparent";
  const borderColor = style?.borderColor || "transparent";
  const borderWidth = Number(style?.borderWidth ?? 0);
  const borderStyle = style?.borderStyle || "solid";

  // 패딩 적용
  if (shape === "double-rounded") box.style.padding = "10px 22px";
  else if (shape === "rounded") box.style.padding = "6px 14px";
  else if (shape === "rect") box.style.padding = "6px 13px";
  else if (shape === "hexagon") box.style.padding = "6px 22px";
  else if (shape === "pill") box.style.padding = "4px 14px";
  else box.style.padding = depth <= 3 ? "5px 10px" : "3px 6px";

  const oldHex = box.querySelector(".hex-bg-svg");
  if (oldHex) oldHex.remove();

  if (shape === "hexagon") {
    box.style.backgroundColor = "transparent";
    box.style.border = "none";
    const w = Math.max(60, width);
    const h = Math.max(28, height);
    const tip = Math.min(16, Math.round(h * 0.48));
    const pts = `${tip},1 ${w - tip},1 ${w - 1},${h / 2} ${w - tip},${h - 1} ${tip},${h - 1} 1,${h / 2}`;
    const svg = createSvgEl("svg", {
      class: "hex-bg-svg",
      viewBox: `0 0 ${w} ${h}`,
      preserveAspectRatio: "none",
    });
    const poly = createSvgEl("polygon", {
      points: pts,
      fill: bg === "transparent" ? "#ffffff" : bg,
      stroke: borderStyle === "none" ? "none" : borderColor,
      "stroke-width": borderStyle === "none" ? 0 : Math.max(1.2, borderWidth || 1.5),
      "stroke-dasharray": borderStyle === "dashed" ? "4 3" : "none",
    });
    svg.appendChild(poly);
    box.appendChild(svg);
    return;
  }

  box.style.backgroundColor = bg;
  if (borderStyle === "none" || borderWidth <= 0) {
    box.style.border = "none";
  } else {
    const bw = shape === "double-rounded" || borderStyle === "double" ? Math.max(3, borderWidth) : borderWidth;
    const bs = shape === "double-rounded" ? "double" : borderStyle;
    box.style.border = `${bw}px ${bs} ${borderColor}`;
  }
}

function renderConnectors(svgEl, connectors) {
  svgEl.innerHTML = "";
  const strokeColor = "#2b5cb8";

  const defs = createSvgEl("defs");
  const marker = createSvgEl("marker", {
    id: "timeline-arrow",
    viewBox: "0 0 10 10",
    refX: "8",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.appendChild(
    createSvgEl("path", {
      d: "M 0 1.5 L 9 5 L 0 8.5 z",
      fill: strokeColor,
    })
  );
  defs.appendChild(marker);
  svgEl.appendChild(defs);

  for (const c of connectors) {
    if (c.type === "timeline-axis") {
      svgEl.appendChild(
        createSvgEl("line", {
          x1: c.x1,
          y1: c.y,
          x2: c.x2,
          y2: c.y,
          stroke: strokeColor,
          "stroke-width": 1.6,
          "marker-end": "url(#timeline-arrow)",
        })
      );
    } else if (c.type === "timeline-drop") {
      svgEl.appendChild(
        createSvgEl("line", {
          x1: c.x,
          y1: c.y1,
          x2: c.x,
          y2: c.y2,
          stroke: strokeColor,
          "stroke-width": 1.4,
        })
      );
      svgEl.appendChild(
        createSvgEl("circle", {
          cx: c.x,
          cy: c.y1,
          r: 4.2,
          fill: strokeColor,
        })
      );
    } else if (c.type === "timeline-stem") {
      svgEl.appendChild(
        createSvgEl("line", {
          x1: c.x,
          y1: c.y1,
          x2: c.x,
          y2: c.y2,
          stroke: strokeColor,
          "stroke-width": 1.6,
        })
      );
    } else if (c.type === "spine") {
      svgEl.appendChild(
        createSvgEl("line", {
          x1: c.x,
          y1: c.y1,
          x2: c.x,
          y2: c.y2,
          stroke: strokeColor,
          "stroke-width": 1.4,
        })
      );
    } else if (c.type === "elbow" || c.type === "root-out") {
      svgEl.appendChild(
        createSvgEl("line", {
          x1: c.x1,
          y1: c.y1,
          x2: c.x2,
          y2: c.y2,
          stroke: strokeColor,
          "stroke-width": c.type === "root-out" ? 1.8 : 1.2,
        })
      );
    } else if (c.type === "curve") {
      const mx = (c.x1 + c.x2) / 2;
      svgEl.appendChild(
        createSvgEl("path", {
          d: `M ${c.x1} ${c.y1} C ${mx} ${c.y1}, ${mx} ${c.y2}, ${c.x2} ${c.y2}`,
          fill: "none",
          stroke: strokeColor,
          "stroke-width": 1.8,
        })
      );
    }
  }
}
