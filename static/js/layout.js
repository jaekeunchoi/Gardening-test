/**
 * ThinkWise 스타일 마인드맵 레이아웃 엔진 & 텍스트 줄바꿈 유틸
 */

export function wrapTextByChars(text, maxChars = 40) {
  if (!text) return "";
  const limit = Math.max(5, Number(maxChars) || 40);
  const rawLines = text.split("\n");
  const out = [];
  for (const line of rawLines) {
    if (line.length <= limit) {
      out.push(line);
      continue;
    }
    let idx = 0;
    while (idx < line.length) {
      out.push(line.slice(idx, idx + limit));
      idx += limit;
    }
  }
  return out.join("\n");
}

export function buildTreeModel(nodes) {
  const byId = new Map();
  const childrenMap = new Map();

  for (const n of nodes) {
    byId.set(n.id, n);
    childrenMap.set(n.id, []);
  }

  const roots = [];
  for (const n of nodes) {
    if (n.parent_id && byId.has(n.parent_id)) {
      childrenMap.get(n.parent_id).push(n);
    } else {
      roots.push(n);
    }
  }

  const sortFn = (a, b) => (a.order_index - b.order_index) || a.created_at.localeCompare(b.created_at);
  roots.sort(sortFn);
  for (const list of childrenMap.values()) {
    list.sort(sortFn);
  }

  const depthMap = new Map();
  function assignDepth(node, d) {
    depthMap.set(node.id, d);
    for (const ch of childrenMap.get(node.id) || []) {
      assignDepth(ch, d + 1);
    }
  }
  for (const r of roots) {
    assignDepth(r, 1);
  }

  return { byId, childrenMap, roots, depthMap };
}

export function getPaddingForNode(style, depth) {
  const shape = style?.shape || "pill";
  if (shape === "double-rounded") return { px: 22, py: 10 };
  if (shape === "rounded") return { px: 14, py: 6 };
  if (shape === "rect") return { px: 13, py: 6 };
  if (shape === "hexagon") return { px: 22, py: 6 };
  if (shape === "pill") return { px: 14, py: 4 };
  if (depth <= 3) return { px: 10, py: 5 };
  return { px: 6, py: 3 };
}

export function measureTextMetrics(measureEl, text, style) {
  const fontSize = Number(style?.fontSize || 12);
  const fontWeight = style?.fontWeight || "normal";
  measureEl.style.fontSize = `${fontSize}pt`;
  measureEl.style.fontWeight = fontWeight;
  measureEl.style.fontFamily = '"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", "Segoe UI", sans-serif';
  measureEl.textContent = text && text.length > 0 ? text : " ";
  const rect = measureEl.getBoundingClientRect();
  return {
    width: Math.max(24, Math.ceil(rect.width)),
    height: Math.max(Math.ceil(fontSize * 1.6), Math.ceil(rect.height)),
  };
}

export function computeLayout(nodes, measureEl, imageAspectMap = null) {
  const { byId, childrenMap, roots, depthMap } = buildTreeModel(nodes);
  const visibleIds = new Set();
  const metrics = new Map();

  function collectVisibleAndMeasure(node) {
    visibleIds.add(node.id);
    const depth = depthMap.get(node.id) || 1;
    const style = node.style || {};
    const textDim = measureTextMetrics(measureEl, node.text || "", style);
    const pad = getPaddingForNode(style, depth);
    const boxWidth = Math.max(44, textDim.width + pad.px * 2);
    const boxHeight = Math.max(24, textDim.height + pad.py * 2);

    const images = node.inline_images || [];
    let imagesHeight = 0;
    let imagesMaxWidth = 0;
    if (images.length > 0) {
      for (const img of images) {
        const w = Number(img.width || 240);
        const ratio = imageAspectMap?.get(img.url) || 0.68;
        const estH = Math.round(w * ratio) + 8;
        imagesHeight += estH + 6;
        imagesMaxWidth = Math.max(imagesMaxWidth, w + 8);
      }
    }

    const attCount = (node.attachments || []).length;
    const attWidth = attCount > 0 ? 74 : 52;

    const totalWidth = Math.max(boxWidth + attWidth, imagesMaxWidth);
    const totalHeight = boxHeight + imagesHeight;

    metrics.set(node.id, {
      depth,
      boxWidth,
      boxHeight,
      totalWidth,
      totalHeight,
      imagesHeight,
      attWidth,
    });

    if (!node.collapsed) {
      for (const ch of childrenMap.get(node.id) || []) {
        collectVisibleAndMeasure(ch);
      }
    }
  }

  for (const r of roots) {
    collectVisibleAndMeasure(r);
  }

  // L3 이하(수직 트리) 서브트리 크기 계산
  const verticalSizes = new Map();
  function measureVerticalSubtree(nodeId) {
    const node = byId.get(nodeId);
    const m = metrics.get(nodeId);
    const children = (!node.collapsed ? childrenMap.get(nodeId) : []) || [];
    const hasChildren = (childrenMap.get(nodeId) || []).length > 0;
    const badgeSpace = hasChildren && m.depth >= 3 ? 10 : 0;

    if (children.length === 0) {
      const dim = { width: m.totalWidth, height: m.totalHeight + badgeSpace };
      verticalSizes.set(nodeId, dim);
      return dim;
    }

    const indent = 24;
    const gapY = 12;
    let maxChildW = 0;
    let childrenH = 0;
    for (let i = 0; i < children.length; i++) {
      const cd = measureVerticalSubtree(children[i].id);
      maxChildW = Math.max(maxChildW, cd.width);
      childrenH += cd.height + (i > 0 ? gapY : 0);
    }

    const dim = {
      width: Math.max(m.totalWidth, indent + maxChildW),
      height: m.totalHeight + 16 + childrenH,
    };
    verticalSizes.set(nodeId, dim);
    return dim;
  }

  const positions = new Map();
  const connectors = [];

  function placeVerticalChildren(parentId, parentX, parentY) {
    const parent = byId.get(parentId);
    const pm = metrics.get(parentId);
    const children = (!parent.collapsed ? childrenMap.get(parentId) : []) || [];
    if (children.length === 0) return;

    const spineX = parentX + 16;
    const childX = spineX + 20;
    const startY = parentY + pm.boxHeight;
    let curY = parentY + pm.totalHeight + 16;
    let lastAnchorY = startY;

    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      const cm = metrics.get(ch.id);
      const subDim = verticalSizes.get(ch.id);
      positions.set(ch.id, {
        x: childX,
        y: curY,
        ...cm,
      });

      const anchorY = curY + cm.boxHeight / 2;
      lastAnchorY = anchorY;
      connectors.push({
        type: "elbow",
        x1: spineX,
        y1: anchorY,
        x2: childX,
        y2: anchorY,
      });

      placeVerticalChildren(ch.id, childX, curY);
      curY += subDim.height + 12;
    }

    connectors.push({
      type: "spine",
      x: spineX,
      y1: startY,
      y2: lastAnchorY,
    });
  }

  // L1 -> L2 -> L3(수평 타임라인) -> L4+(수직 트리) 배치
  let rootCursorY = 40;
  for (const root of roots) {
    const rm = metrics.get(root.id);
    const l2List = (!root.collapsed ? childrenMap.get(root.id) : []) || [];

    if (l2List.length === 0) {
      positions.set(root.id, { x: 40, y: rootCursorY, ...rm });
      rootCursorY += rm.totalHeight + 80;
      continue;
    }

    const l2X = 40 + rm.boxWidth + 46;
    let l2CursorY = rootCursorY;
    const l2Anchors = [];

    for (const l2 of l2List) {
      const l2m = metrics.get(l2.id);
      positions.set(l2.id, { x: l2X, y: l2CursorY, ...l2m });
      l2Anchors.push({ x: l2X, y: l2CursorY + l2m.boxHeight / 2 });

      const l3List = (!l2.collapsed ? childrenMap.get(l2.id) : []) || [];
      let blockBottom = l2CursorY + l2m.totalHeight;

      if (l3List.length > 0) {
        const axisY = l2CursorY + l2m.totalHeight + 22;
        const l3TopY = axisY + 24;
        const axisStartX = l2X + 16;

        let curX = l2X + 26;
        let maxSubHeight = 0;
        let lastDotX = axisStartX + 40;

        for (let i = 0; i < l3List.length; i++) {
          const l3 = l3List[i];
          const l3m = metrics.get(l3.id);
          const subDim = measureVerticalSubtree(l3.id);

          positions.set(l3.id, { x: curX, y: l3TopY, ...l3m });
          const dotX = curX + Math.min(24, l3m.boxWidth / 2);
          lastDotX = dotX;

          connectors.push({
            type: "timeline-drop",
            x: dotX,
            y1: axisY,
            y2: l3TopY,
          });

          placeVerticalChildren(l3.id, curX, l3TopY);
          maxSubHeight = Math.max(maxSubHeight, subDim.height);
          curX += Math.max(subDim.width, l3m.boxWidth) + 34;
        }

        const axisEndX = Math.max(curX + 28, lastDotX + 72);
        connectors.push({
          type: "timeline-stem",
          x: axisStartX,
          y1: l2CursorY + l2m.boxHeight,
          y2: axisY,
        });
        connectors.push({
          type: "timeline-axis",
          x1: axisStartX,
          y: axisY,
          x2: axisEndX,
        });

        blockBottom = l3TopY + maxSubHeight;
      }

      l2CursorY = blockBottom + 48;
    }

    // L1은 첫 번째 L2와 같은 높이선(또는 블록 상단)에 자연스럽게 배치
    const firstL2Pos = positions.get(l2List[0].id);
    const rootY = Math.max(40, firstL2Pos.y - Math.max(0, (rm.boxHeight - firstL2Pos.boxHeight) / 2));
    positions.set(root.id, { x: 40, y: rootY, ...rm });

    const rootRightX = 40 + rm.boxWidth;
    const rootMidY = rootY + rm.boxHeight / 2;
    const branchX = l2X - 20;

    connectors.push({
      type: "root-out",
      x1: rootRightX,
      y1: rootMidY,
      x2: branchX,
      y2: rootMidY,
    });

    if (l2Anchors.length === 1) {
      connectors.push({
        type: "curve",
        x1: branchX,
        y1: rootMidY,
        x2: l2Anchors[0].x,
        y2: l2Anchors[0].y,
      });
    } else {
      const minY = Math.min(rootMidY, ...l2Anchors.map((a) => a.y));
      const maxY = Math.max(rootMidY, ...l2Anchors.map((a) => a.y));
      connectors.push({
        type: "spine",
        x: branchX,
        y1: minY,
        y2: maxY,
      });
      for (const a of l2Anchors) {
        connectors.push({
          type: "elbow",
          x1: branchX,
          y1: a.y,
          x2: a.x,
          y2: a.y,
        });
      }
    }

    rootCursorY = l2CursorY + 40;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pos of positions.values()) {
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + pos.totalWidth);
    maxY = Math.max(maxY, pos.y + pos.totalHeight);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 400;
    maxY = 300;
  }

  return {
    byId,
    childrenMap,
    depthMap,
    visibleIds,
    positions,
    connectors,
    bounds: { minX, minY, maxX, maxY },
  };
}
