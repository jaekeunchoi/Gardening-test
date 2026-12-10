/**
 * 캔버스 패닝/줌, CAD 좌우 드래그 선택, 인라인 편집(40자 줄바꿈/IME 보호), 단축키
 * (요구사항 #5, #8, #9, #10, #13, #14, #15, #19, #20)
 */

import { applyBoxStyle } from "./renderer.js?v=12";
import { getPaddingForNode, measureTextMetrics, wrapTextByChars } from "./layout.js";

export function initInteractions({
  viewportEl,
  worldEl,
  marqueeEl,
  dropCompassEl,
  dragGhostEl,
  measureEl,
  zoomLabelEl,
  getState,
  actions,
}) {
  let panX = 40;
  let panY = 50;
  let scale = 1;

  function applyTransform() {
    worldEl.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
    zoomLabelEl.textContent = `${Math.round(scale * 100)}%`;
  }

  function fitToScreen(bounds) {
    const vw = viewportEl.clientWidth || window.innerWidth;
    const vh = viewportEl.clientHeight || window.innerHeight - 46;
    const bw = Math.max(200, bounds.maxX - bounds.minX);
    const bh = Math.max(150, bounds.maxY - bounds.minY);
    const pad = vw < 640 ? 20 : 48;
    const sx = (vw - pad * 2) / bw;
    const sy = (vh - pad * 2) / bh;
    scale = Math.min(1.35, Math.max(0.2, Math.min(sx, sy)));
    panX = (vw - bw * scale) / 2 - bounds.minX * scale;
    panY = (vh - bh * scale) / 2 - bounds.minY * scale;
    applyTransform();
  }

  function zoomBy(factor) {
    const vw = viewportEl.clientWidth || window.innerWidth;
    const vh = viewportEl.clientHeight || window.innerHeight - 46;
    const cx = vw / 2;
    const cy = vh / 2;
    const nextScale = Math.min(2.6, Math.max(0.18, scale * factor));
    const ratio = nextScale / scale;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    scale = nextScale;
    applyTransform();
  }

  // 마우스 휠 확대/축소
  viewportEl.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = viewportEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextScale = Math.min(2.6, Math.max(0.18, scale * factor));
      const ratio = nextScale / scale;
      panX = mx - (mx - panX) * ratio;
      panY = my - (my - panY) * ratio;
      scale = nextScale;
      applyTransform();
    },
    { passive: false }
  );

  // 우클릭 기본 메뉴 차단 (요구사항 #10)
  viewportEl.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  // 우클릭 패닝 & 좌클릭 CAD 드래그 선택 & 노드 좌클릭 드래그 이동
  let panState = null;
  let marqueeState = null;
  let dragState = null;

  function collectSubtreeIds(nodeId, childrenMap) {
    const ids = new Set();
    const queue = [nodeId];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (ids.has(cur)) continue;
      ids.add(cur);
      for (const ch of childrenMap?.get(cur) || []) {
        queue.push(ch.id);
      }
    }
    return ids;
  }

  function getDropHintText(targetNode, targetDepth, dir) {
    const label = (targetNode?.text || "노드").split("\n")[0].slice(0, 14);
    if (targetDepth === 1) {
      return `'${label}'의 하위 노드로 이동`;
    }
    if (targetDepth === 3) {
      if (dir === "left") return `'${label}' 왼쪽 형제로 이동`;
      if (dir === "right") return `'${label}' 오른쪽 형제로 이동`;
      if (dir === "bottom") return `'${label}' 하위로 이동`;
      return `'${label}'의 상위 노드로 이동`;
    }
    if (dir === "top") return `'${label}' 위로 이동`;
    if (dir === "bottom") return `'${label}' 아래로 이동`;
    if (dir === "right") return `'${label}' 하위로 이동`;
    return `'${label}'의 상위 노드로 이동`;
  }

  function clearDropZoneActive() {
    if (!dropCompassEl) return;
    for (const z of dropCompassEl.querySelectorAll(".drop-zone")) {
      z.classList.remove("active");
    }
  }

  function hideDropCompass() {
    if (!dropCompassEl) return;
    dropCompassEl.classList.add("hidden");
    clearDropZoneActive();
  }

  function setGhostHint(text) {
    if (!dragGhostEl) return;
    const hintEl = dragGhostEl.querySelector(".drag-ghost-hint");
    if (hintEl) hintEl.textContent = text;
  }

  function cancelNodeDrag() {
    if (!dragState) return;
    if (dragState.dragging) {
      document.body.classList.remove("dragging-node");
      const wrap = document.querySelector(`#nodes-layer .node-wrap[data-node-id="${dragState.nodeId}"]`);
      if (wrap) wrap.classList.remove("dragging");
      hideDropCompass();
      if (dragGhostEl) dragGhostEl.classList.add("hidden");
    }
    dragState = null;
  }

  function startNodeDrag(nodeId, downEvent) {
    if (!downEvent || downEvent.button !== 0) return;
    const state = getState();
    if (state.editingNodeId || downEvent.target?.closest(".node-editor")) return;
    const node = state.layout?.byId?.get(nodeId) || state.nodes.find((n) => n.id === nodeId);
    if (!node || node.parent_id === null) return;

    const forbiddenIds = collectSubtreeIds(nodeId, state.layout?.childrenMap);
    dragState = {
      nodeId,
      nodeText: (node.text || "노드").split("\n")[0],
      startX: downEvent.clientX,
      startY: downEvent.clientY,
      dragging: false,
      isTouch: false,
      forbiddenIds,
      targetId: null,
      targetRect: null,
      targetDepth: 4,
      direction: null,
    };
  }

  function activateNodeDrag() {
    if (!dragState) return;
    dragState.dragging = true;
    document.body.classList.add("dragging-node");
    const wrap = document.querySelector(`#nodes-layer .node-wrap[data-node-id="${dragState.nodeId}"]`);
    if (wrap) wrap.classList.add("dragging");
    if (dragGhostEl) {
      dragGhostEl.innerHTML = `<div class="drag-ghost-title"></div><div class="drag-ghost-hint">이동할 노드 위에 올리세요</div>`;
      dragGhostEl.querySelector(".drag-ghost-title").textContent = dragState.nodeText;
      dragGhostEl.classList.remove("hidden");
    }
  }

  function updateDragPointer(clientX, clientY) {
    if (!dragState || !dragState.dragging) return;
    const isTouch = Boolean(dragState.isTouch);
    const zonePad = isTouch ? 10 : 4;
    const haloPad = isTouch ? 58 : 44;

    if (dragGhostEl) {
      if (isTouch) {
        const left = Math.max(8, Math.min(window.innerWidth - 180, clientX - 70));
        const top = Math.max(52, clientY - 64);
        dragGhostEl.style.left = `${left}px`;
        dragGhostEl.style.top = `${top}px`;
      } else {
        dragGhostEl.style.left = `${clientX + 14}px`;
        dragGhostEl.style.top = `${clientY + 14}px`;
      }
    }

    const state = getState();
    // 1. 현재 대상의 4방향 드롭 존 히트 테스트 우선
    if (dragState.targetId && dropCompassEl && !dropCompassEl.classList.contains("hidden")) {
      let matchedZone = null;
      for (const z of dropCompassEl.querySelectorAll(".drop-zone")) {
        if (z.classList.contains("hidden")) continue;
        if (isPointInRect(clientX, clientY, z.getBoundingClientRect(), zonePad)) {
          matchedZone = z;
          break;
        }
      }
      if (matchedZone) {
        const dir = matchedZone.dataset.dropDir;
        clearDropZoneActive();
        matchedZone.classList.add("active");
        dragState.direction = dir;
        const targetNode = state.layout?.byId?.get(dragState.targetId);
        setGhostHint(getDropHintText(targetNode, dragState.targetDepth, dir));
        return;
      }
    }

    // 2. 다른 노드 박스 위 호버 확인
    let hitTargetId = null;
    let hitBox = null;
    for (const wrap of document.querySelectorAll("#nodes-layer .node-wrap")) {
      const nid = wrap.dataset.nodeId;
      if (!nid || dragState.forbiddenIds.has(nid)) continue;
      const box = wrap.querySelector(".node-box");
      if (!box) continue;
      if (isPointInRect(clientX, clientY, box.getBoundingClientRect(), 3)) {
        hitTargetId = nid;
        hitBox = box;
        break;
      }
    }

    if (hitTargetId && hitBox) {
      if (dragState.targetId !== hitTargetId) {
        positionDropCompass(hitTargetId, hitBox);
      } else {
        clearDropZoneActive();
        dragState.direction = null;
        setGhostHint(dragState.targetDepth === 1 ? "▶ 우 표시 위에 놓기" : "상·하·좌·우 표시 위에 놓기");
      }
      return;
    }

    // 3. 대상 주변 브리지 영역 내에서는 4방향 표시 유지
    if (dragState.targetId && dragState.targetRect && isPointInRect(clientX, clientY, dragState.targetRect, haloPad)) {
      clearDropZoneActive();
      dragState.direction = null;
      setGhostHint(dragState.targetDepth === 1 ? "▶ 우 표시 위에 놓기" : "상·하·좌·우 표시 위에 놓기");
    } else {
      hideDropCompass();
      dragState.targetId = null;
      dragState.targetRect = null;
      dragState.direction = null;
      setGhostHint("이동할 노드 위에 올리세요");
    }
  }

  function isPointInRect(x, y, rect, pad = 0) {
    return (
      x >= rect.left - pad &&
      x <= rect.right + pad &&
      y >= rect.top - pad &&
      y <= rect.bottom + pad
    );
  }

  function positionDropCompass(targetId, targetBox) {
    if (!dropCompassEl || !targetBox) return;
    const state = getState();
    const rect = targetBox.getBoundingClientRect();
    const targetDepth = state.layout?.depthMap?.get(targetId) || 4;

    dropCompassEl.style.left = `${rect.left}px`;
    dropCompassEl.style.top = `${rect.top}px`;
    dropCompassEl.style.width = `${rect.width}px`;
    dropCompassEl.style.height = `${rect.height}px`;
    dropCompassEl.classList.remove("hidden");

    for (const z of dropCompassEl.querySelectorAll(".drop-zone")) {
      const dir = z.dataset.dropDir;
      z.classList.toggle("hidden", targetDepth === 1 && dir !== "right");
      z.classList.remove("active");
    }

    dragState.targetId = targetId;
    dragState.targetRect = rect;
    dragState.targetDepth = targetDepth;
    dragState.direction = null;
    setGhostHint(targetDepth === 1 ? "▶ 우 표시 위에 놓기" : "상·하·좌·우 표시 위에 놓기");
  }

  viewportEl.addEventListener("mousedown", (e) => {
    // 모달/뷰어/에디터 클릭 제외
    if (e.target.closest(".node-wrap")) return;

    // 우클릭 드래그: 캔버스 패닝 (#10)
    if (e.button === 2) {
      e.preventDefault();
      panState = {
        startX: e.clientX,
        startY: e.clientY,
        origPanX: panX,
        origPanY: panY,
      };
      viewportEl.classList.add("panning");
      return;
    }

    // 빈 캔버스 좌클릭: 편집 중이면 먼저 커밋 후 마키 선택 시작
    if (e.button === 0) {
      if (document.activeElement && document.activeElement.classList.contains("node-editor")) {
        document.activeElement.blur();
      }
      marqueeState = {
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (dragState && !dragState.isTouch) {
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.dragging && Math.hypot(dx, dy) > 6) {
        activateNodeDrag();
      }
      if (!dragState.dragging) return;
      updateDragPointer(e.clientX, e.clientY);
      return;
    }

    if (panState) {
      panX = panState.origPanX + (e.clientX - panState.startX);
      panY = panState.origPanY + (e.clientY - panState.startY);
      applyTransform();
      return;
    }

    if (marqueeState) {
      const dx = e.clientX - marqueeState.startX;
      const dy = e.clientY - marqueeState.startY;
      if (!marqueeState.moved && Math.hypot(dx, dy) > 4) {
        marqueeState.moved = true;
      }
      if (!marqueeState.moved) return;

      const left = Math.min(marqueeState.startX, e.clientX);
      const top = Math.min(marqueeState.startY, e.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);

      marqueeEl.style.left = `${left}px`;
      marqueeEl.style.top = `${top}px`;
      marqueeEl.style.width = `${width}px`;
      marqueeEl.style.height = `${height}px`;
      marqueeEl.classList.remove("hidden", "window-mode", "crossing-mode");
      // 오른쪽으로 긁기(dx >= 0): 전체 포함 / 왼쪽으로 긁기(dx < 0): 닿기만 해도 선택 (#19)
      marqueeEl.classList.add(dx >= 0 ? "window-mode" : "crossing-mode");
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (dragState && e.button === 0) {
      const { dragging, nodeId, targetId, direction } = dragState;
      cancelNodeDrag();
      if (dragging && targetId && direction) {
        actions.moveNode?.(nodeId, targetId, direction);
      }
      return;
    }

    if (panState && e.button === 2) {
      panState = null;
      viewportEl.classList.remove("panning");
      return;
    }

    if (marqueeState && e.button === 0) {
      const wasMoved = marqueeState.moved;
      const startX = marqueeState.startX;
      const startY = marqueeState.startY;
      marqueeState = null;
      marqueeEl.classList.add("hidden");

      if (!wasMoved) {
        actions.clearSelection();
        return;
      }

      const dx = e.clientX - startX;
      const isWindowMode = dx >= 0; // true = 전체 포함, false = 닿기만 해도 선택
      const selBox = {
        left: Math.min(startX, e.clientX),
        right: Math.max(startX, e.clientX),
        top: Math.min(startY, e.clientY),
        bottom: Math.max(startY, e.clientY),
      };

      const picked = [];
      for (const wrap of document.querySelectorAll("#nodes-layer .node-wrap")) {
        const box = wrap.querySelector(".node-box");
        if (!box) continue;
        const r = box.getBoundingClientRect();
        if (isWindowMode) {
          const enclosed =
            r.left >= selBox.left &&
            r.right <= selBox.right &&
            r.top >= selBox.top &&
            r.bottom <= selBox.bottom;
          if (enclosed) picked.push(wrap.dataset.nodeId);
        } else {
          const intersects = !(
            r.right < selBox.left ||
            r.left > selBox.right ||
            r.bottom < selBox.top ||
            r.top > selBox.bottom
          );
          if (intersects) picked.push(wrap.dataset.nodeId);
        }
      }
      actions.setSelectedIds(picked);
    }
  });

  // 빈 캔버스 좌클릭 더블클릭 -> 앱 화면 전체 보기 (#9)
  viewportEl.addEventListener("dblclick", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest(".node-wrap, .zoom-controls, .editor-action-bar")) return;
    actions.fitToScreen();
  });

  // 스마트폰/터치 한 손가락 이동 + 두 손가락 핀치 줌 + 빈 바탕 더블탭 + 길게 눌러 노드 이동
  let touchPan = null;
  let touchPinch = null;
  let lastBlankTapAt = 0;
  let pendingTouchDrag = null;

  function clearPendingTouchDrag() {
    if (pendingTouchDrag) {
      clearTimeout(pendingTouchDrag.timerId);
      pendingTouchDrag = null;
    }
  }

  function getTouchDistAndCenter(t1, t2) {
    const dx = t2.clientX - t1.clientX;
    const dy = t2.clientY - t1.clientY;
    return {
      dist: Math.hypot(dx, dy) || 1,
      cx: (t1.clientX + t2.clientX) / 2,
      cy: (t1.clientY + t2.clientY) / 2,
    };
  }

  viewportEl.addEventListener(
    "touchstart",
    (e) => {
      if (e.target.closest(".zoom-controls, .editor-action-bar, .att-tooltip, .inline-img-resize")) {
        return;
      }
      if (e.target.classList?.contains("node-editor")) {
        return;
      }

      if (e.touches.length >= 2) {
        e.preventDefault();
        clearPendingTouchDrag();
        if (dragState?.isTouch) cancelNodeDrag();
        touchPan = null;
        const { dist, cx, cy } = getTouchDistAndCenter(e.touches[0], e.touches[1]);
        const rect = viewportEl.getBoundingClientRect();
        touchPinch = {
          startDist: dist,
          startScale: scale,
          lastCx: cx - rect.left,
          lastCy: cy - rect.top,
        };
        return;
      }

      if (e.touches.length === 1) {
        touchPinch = null;
        clearPendingTouchDrag();
        const t = e.touches[0];
        const wrap = e.target.closest(".node-wrap");
        const box = e.target.closest(".node-box");
        touchPan = {
          startX: t.clientX,
          startY: t.clientY,
          origPanX: panX,
          origPanY: panY,
          moved: false,
          onNode: Boolean(wrap),
        };

        const state = getState();
        if (box && wrap && state.role !== "viewer" && !state.editingNodeId) {
          const nid = wrap.dataset.nodeId;
          const node = state.layout?.byId?.get(nid) || state.nodes.find((n) => n.id === nid);
          if (node && node.parent_id !== null) {
            const startX = t.clientX;
            const startY = t.clientY;
            const timerId = setTimeout(() => {
              pendingTouchDrag = null;
              touchPan = null;
              navigator.vibrate?.(25);
              dragState = {
                nodeId: nid,
                nodeText: (node.text || "노드").split("\n")[0],
                startX,
                startY,
                dragging: false,
                isTouch: true,
                forbiddenIds: collectSubtreeIds(nid, getState().layout?.childrenMap),
                targetId: null,
                targetRect: null,
                targetDepth: 4,
                direction: null,
              };
              activateNodeDrag();
              updateDragPointer(startX, startY);
            }, 420);
            pendingTouchDrag = { nodeId: nid, startX, startY, timerId };
          }
        }
      }
    },
    { passive: false }
  );

  viewportEl.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length >= 2 && touchPinch) {
        e.preventDefault();
        const { dist, cx, cy } = getTouchDistAndCenter(e.touches[0], e.touches[1]);
        const rect = viewportEl.getBoundingClientRect();
        const curCx = cx - rect.left;
        const curCy = cy - rect.top;

        // 두 손가락 이동 반영
        panX += curCx - touchPinch.lastCx;
        panY += curCy - touchPinch.lastCy;

        // 두 손가락 중심 기준 확대/축소
        const nextScale = Math.min(2.6, Math.max(0.18, touchPinch.startScale * (dist / touchPinch.startDist)));
        const ratio = nextScale / scale;
        panX = curCx - (curCx - panX) * ratio;
        panY = curCy - (curCy - panY) * ratio;
        scale = nextScale;

        touchPinch.lastCx = curCx;
        touchPinch.lastCy = curCy;
        applyTransform();
        return;
      }

      if (e.touches.length === 1 && dragState?.isTouch && dragState.dragging) {
        e.preventDefault();
        const t = e.touches[0];
        updateDragPointer(t.clientX, t.clientY);
        return;
      }

      if (e.touches.length === 1 && pendingTouchDrag) {
        const t = e.touches[0];
        if (Math.hypot(t.clientX - pendingTouchDrag.startX, t.clientY - pendingTouchDrag.startY) > 8) {
          clearPendingTouchDrag();
        }
      }

      if (e.touches.length === 1 && touchPan) {
        const t = e.touches[0];
        const dx = t.clientX - touchPan.startX;
        const dy = t.clientY - touchPan.startY;
        if (!touchPan.moved && Math.hypot(dx, dy) > 6) {
          touchPan.moved = true;
        }
        if (touchPan.moved) {
          e.preventDefault();
          panX = touchPan.origPanX + dx;
          panY = touchPan.origPanY + dy;
          applyTransform();
        }
      }
    },
    { passive: false }
  );

  viewportEl.addEventListener("touchend", (e) => {
    clearPendingTouchDrag();
    if (dragState?.isTouch && dragState.dragging && e.touches.length === 0) {
      e.preventDefault();
      const { nodeId, targetId, direction } = dragState;
      cancelNodeDrag();
      if (targetId && direction) {
        actions.moveNode?.(nodeId, targetId, direction);
      }
      return;
    }

    if (e.touches.length < 2) {
      touchPinch = null;
    }
    if (e.touches.length === 0 && touchPan) {
      const wasMoved = touchPan.moved;
      const onNode = touchPan.onNode;
      touchPan = null;

      if (!wasMoved && !onNode) {
        const now = Date.now();
        if (now - lastBlankTapAt < 320) {
          lastBlankTapAt = 0;
          actions.fitToScreen();
        } else {
          lastBlankTapAt = now;
        }
      }
    }
  });

  viewportEl.addEventListener("touchcancel", () => {
    clearPendingTouchDrag();
    if (dragState?.isTouch) {
      cancelNodeDrag();
    }
    touchPan = null;
    touchPinch = null;
  });

  // 모바일 텍스트 편집 액션 바 연결
  const editorActionBar = document.getElementById("editor-action-bar");
  const btnEditorNewline = document.getElementById("btn-editor-newline");
  const btnEditorDone = document.getElementById("btn-editor-done");
  let activeEditorApi = null;

  if (editorActionBar && btnEditorNewline && btnEditorDone) {
    const keepEditorFocus = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    btnEditorNewline.addEventListener("mousedown", keepEditorFocus);
    btnEditorNewline.addEventListener("touchstart", keepEditorFocus, { passive: false });
    btnEditorNewline.addEventListener("click", (e) => {
      e.stopPropagation();
      activeEditorApi?.insertNewline();
    });

    btnEditorDone.addEventListener("mousedown", (e) => e.stopPropagation());
    btnEditorDone.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
    btnEditorDone.addEventListener("click", (e) => {
      e.stopPropagation();
      activeEditorApi?.finishEdit(false);
    });
  }

  // 에디터 마운트 (요구사항 #5, #14, #15, #20)
  function mountEditor(editor, node, box) {
    let isComposing = false;
    let committed = false;
    const style = node.style || {};
    const layout = getState().layout;
    const depth = layout?.depthMap?.get(node.id) || 4;
    const pad = getPaddingForNode(style, depth);

    function syncSize() {
      const textDim = measureTextMetrics(measureEl, editor.value, style);
      editor.style.width = `${Math.max(36, textDim.width + 6)}px`;
      editor.style.height = `${Math.max(20, textDim.height)}px`;

      const boxW = Math.max(44, textDim.width + pad.px * 2);
      const boxH = Math.max(24, textDim.height + pad.py * 2);
      box.style.minWidth = `${boxW}px`;
      box.style.minHeight = `${boxH}px`;

      if ((style.shape || "pill") === "hexagon") {
        applyBoxStyle(box, style, depth, boxW, boxH);
      }
    }

    function applyAutoWrapPreservingCursor() {
      const limit = actions.getWrapChars();
      const raw = editor.value;
      const caret = editor.selectionStart ?? raw.length;
      const before = raw.slice(0, caret);
      const wrappedBefore = wrapTextByChars(before, limit);
      const wrappedAll = wrapTextByChars(raw, limit);
      if (wrappedAll !== raw) {
        editor.value = wrappedAll;
        const nextPos = Math.min(wrappedAll.length, wrappedBefore.length);
        editor.setSelectionRange(nextPos, nextPos);
      }
    }

    function insertNewline() {
      const start = editor.selectionStart ?? editor.value.length;
      const end = editor.selectionEnd ?? start;
      editor.value = `${editor.value.slice(0, start)}\n${editor.value.slice(end)}`;
      const nextPos = start + 1;
      editor.setSelectionRange(nextPos, nextPos);
      applyAutoWrapPreservingCursor();
      syncSize();
      editor.focus();
    }

    editor.addEventListener("compositionstart", () => {
      isComposing = true;
    });

    editor.addEventListener("compositionend", () => {
      isComposing = false;
      applyAutoWrapPreservingCursor();
      syncSize();
    });

    editor.addEventListener("input", () => {
      if (!isComposing) {
        applyAutoWrapPreservingCursor();
      }
      syncSize();
    });

    async function finishEdit(cancel = false) {
      if (committed) return;
      committed = true;
      activeEditorApi = null;
      if (editorActionBar) editorActionBar.classList.add("hidden");
      const finalText = cancel
        ? node.text
        : wrapTextByChars(editor.value, actions.getWrapChars());
      await actions.commitNodeEdit(node.id, finalText, cancel);
    }

    activeEditorApi = { insertNewline, finishEdit };
    if (editorActionBar) editorActionBar.classList.remove("hidden");

    editor.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing || isComposing || e.keyCode === 229) return;

      if (e.key === "Enter") {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          // Ctrl + Enter: 수동 줄바꿈 (#20)
          insertNewline();
        } else {
          // Enter: 입력 완료 (#14, #20)
          finishEdit(false);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        finishEdit(true);
      }
    });

    editor.addEventListener("blur", () => {
      finishEdit(false);
    });

    requestAnimationFrame(() => {
      syncSize();
      editor.focus();
      const len = editor.value.length;
      editor.setSelectionRange(len, len);
    });
  }

  let lastPasteHandledAt = 0;

  // 전역 키보드 단축키
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && dragState?.dragging) {
      e.preventDefault();
      cancelNodeDrag();
      return;
    }
    const tag = document.activeElement?.tagName;
    const isEditor = document.activeElement?.classList?.contains("node-editor");

    // Ctrl + V 폴백: paste 이벤트가 발생하지 않는 환경에서도 navigator.clipboard.read() 시도
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v") {
      if ((tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && !isEditor) return;
      const triggerAt = Date.now();
      setTimeout(async () => {
        if (lastPasteHandledAt >= triggerAt) return;
        if (!navigator.clipboard?.read) return;
        try {
          const clipItems = await navigator.clipboard.read();
          const imageFiles = [];
          for (const cItem of clipItems) {
            const imgType = cItem.types.find((t) => t.startsWith("image/"));
            if (!imgType) continue;
            const blob = await cItem.getType(imgType);
            const ext = imgType.split("/")[1]?.split(";")[0] || "png";
            imageFiles.push(new File([blob], `capture_${Date.now()}.${ext}`, { type: imgType }));
          }
          if (!imageFiles.length) return;
          const state = getState();
          const targetId = state.editingNodeId || [...state.selectedIds][0];
          if (!targetId) {
            actions.notifyNoSelectionForPaste?.();
            return;
          }
          lastPasteHandledAt = Date.now();
          await actions.pasteImagesToNode(targetId, imageFiles);
        } catch {
          // 클립보드 권한이 없거나 텍스트만 있는 경우 무시
        }
      }, 60);
      return;
    }

    const state = getState();
    if (state.editingNodeId) return;

    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    // Alt + ↓ / Alt + ↑: 한 단계씩 펼치기/접기 (#13)
    if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      actions.stepCollapse(e.key === "ArrowDown" ? "expand" : "collapse");
      return;
    }

    // Space: 하위 글상자 추가 (#5)
    if (e.code === "Space" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      actions.addChildToSelected();
      return;
    }

    // Delete / Backspace: 선택 노드 삭제
    if (e.key === "Delete") {
      e.preventDefault();
      actions.deleteSelectedNodes();
      return;
    }

    // F2: 선택 노드 편집
    if (e.key === "F2") {
      e.preventDefault();
      actions.editSelectedNode();
    }
  });

  // Ctrl + V 클립보드 이미지 직접 붙여넣기 (#8)
  document.addEventListener("paste", async (e) => {
    const tag = document.activeElement?.tagName;
    const isEditor = document.activeElement?.classList?.contains("node-editor");
    if ((tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && !isEditor) return;

    const imageFiles = [];
    const items = e.clipboardData?.items;
    if (items) {
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
    }
    if (!imageFiles.length && e.clipboardData?.files?.length) {
      for (const f of e.clipboardData.files) {
        if (f.type && f.type.startsWith("image/")) {
          imageFiles.push(f);
        }
      }
    }
    if (!imageFiles.length) return;

    lastPasteHandledAt = Date.now();
    e.preventDefault();

    const state = getState();
    const targetId = state.editingNodeId || [...state.selectedIds][0];
    if (!targetId) {
      actions.notifyNoSelectionForPaste?.();
      return;
    }

    await actions.pasteImagesToNode(targetId, imageFiles);
  });

  return {
    applyTransform,
    fitToScreen,
    zoomBy,
    mountEditor,
    startNodeDrag,
  };
}
