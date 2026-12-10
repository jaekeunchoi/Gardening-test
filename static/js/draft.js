/**
 * 클라이언트 메모리 내 즉시 편집(Draft) 유틸리티
 * 입력·접기·스타일·드래그 이동 시 서버 왕복 없이 화면을 즉시 갱신하고,
 * [저장] 또는 [내보내기] 시 한 번에 Supabase에 반영한다.
 */

export function generateDraftId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function defaultStyleForDepth(depth) {
  if (depth <= 1) {
    return {
      fontSize: 24,
      fontWeight: "bold",
      color: "#111827",
      bgColor: "#FFF77A",
      borderColor: "#1E4DB7",
      borderWidth: 3,
      borderStyle: "double",
      shape: "double-rounded",
    };
  }
  if (depth === 2) {
    return {
      fontSize: 16,
      fontWeight: "bold",
      color: "#111827",
      bgColor: "#B8E994",
      borderColor: "#2E66C2",
      borderWidth: 2,
      borderStyle: "solid",
      shape: "rounded",
    };
  }
  if (depth === 3) {
    return {
      fontSize: 14,
      fontWeight: "bold",
      color: "#111827",
      bgColor: "#F3C391",
      borderColor: "#8C7355",
      borderWidth: 1.5,
      borderStyle: "solid",
      shape: "rect",
    };
  }
  if (depth === 4) {
    return {
      fontSize: 12,
      fontWeight: "normal",
      color: "#111827",
      bgColor: "#FFFFFF",
      borderColor: "#6C8CD5",
      borderWidth: 1.5,
      borderStyle: "solid",
      shape: "pill",
    };
  }
  return {
    fontSize: 12,
    fontWeight: "normal",
    color: "#111827",
    bgColor: "transparent",
    borderColor: "transparent",
    borderWidth: 0,
    borderStyle: "none",
    shape: "none",
  };
}

export function computeDraftDepth(nodes, parentId) {
  if (!parentId) return 1;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let depth = 1;
  let cur = parentId;
  const visited = new Set();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const row = byId.get(cur);
    if (!row) break;
    depth += 1;
    cur = row.parent_id;
  }
  return depth;
}

function sortNodes(nodes) {
  return [...nodes].sort(
    (a, b) =>
      a.order_index - b.order_index ||
      String(a.created_at || "").localeCompare(String(b.created_at || ""))
  );
}

function getOrderedChildrenIds(nodes, parentId) {
  return sortNodes(
    nodes.filter((n) => (n.parent_id ?? null) === (parentId ?? null))
  ).map((n) => n.id);
}

function rewriteSiblingOrder(nodes, orderedIds) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  orderedIds.forEach((nid, idx) => {
    const n = byId.get(nid);
    if (n) n.order_index = idx;
  });
}

function collectSubtreeIds(nodes, rootIds) {
  const childrenByParent = new Map();
  for (const n of nodes) {
    const pid = n.parent_id ?? "__root__";
    if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
    childrenByParent.get(pid).push(n.id);
  }
  const toDelete = [];
  const seen = new Set();
  const queue = [...rootIds];
  while (queue.length > 0) {
    const nid = queue.shift();
    if (seen.has(nid)) continue;
    seen.add(nid);
    toDelete.push(nid);
    for (const cid of childrenByParent.get(nid) || []) {
      queue.push(cid);
    }
  }
  return toDelete;
}

export function createDraftNode(nodes, mapId, body) {
  const parentId = body.parent_id ?? null;
  if (parentId !== null && !nodes.some((n) => n.id === parentId)) {
    throw new Error("부모 노드를 찾을 수 없습니다.");
  }

  const depth = computeDraftDepth(nodes, parentId);
  const mergedStyle = {
    ...defaultStyleForDepth(depth),
    ...(body.style || {}),
  };

  let orderIndex = body.order_index;
  if (orderIndex === undefined || orderIndex === null) {
    const siblings = nodes.filter((n) => (n.parent_id ?? null) === parentId);
    const maxIdx = siblings.reduce((acc, s) => Math.max(acc, s.order_index), -1);
    orderIndex = maxIdx + 1;
  }

  const now = new Date().toISOString();
  const created = {
    id: generateDraftId(),
    map_id: mapId,
    parent_id: parentId,
    order_index: orderIndex,
    text: body.text ?? "",
    collapsed: Boolean(body.collapsed),
    style: mergedStyle,
    inline_images: [],
    attachments: [],
    created_at: now,
    updated_at: now,
  };
  nodes.push(created);
  return created;
}

export function updateDraftNode(nodes, nodeId, patch) {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const now = new Date().toISOString();

  if (patch.text !== undefined && patch.text !== null) node.text = patch.text;
  if (patch.collapsed !== undefined && patch.collapsed !== null) {
    node.collapsed = Boolean(patch.collapsed);
  }
  if (patch.order_index !== undefined && patch.order_index !== null) {
    node.order_index = patch.order_index;
  }
  if (patch.parent_id !== undefined && patch.parent_id !== null) {
    node.parent_id = patch.parent_id;
  }
  if (patch.style) {
    node.style = { ...(node.style || {}), ...patch.style };
  }
  node.updated_at = now;
  return node;
}

export function moveDraftNode(nodes, nodeId, targetId, direction) {
  const node = nodes.find((n) => n.id === nodeId);
  const target = nodes.find((n) => n.id === targetId);
  if (!node || !target) throw new Error("이동할 노드 또는 대상 노드를 찾을 수 없습니다.");
  if (nodeId === targetId) throw new Error("자기 자신의 위치로는 이동할 수 없습니다.");
  if (node.parent_id === null) throw new Error("최상위 루트 노드는 이동할 수 없습니다.");

  const subtreeIds = new Set(collectSubtreeIds(nodes, [nodeId]));
  if (subtreeIds.has(targetId)) {
    throw new Error("자신의 하위 노드 위치로는 이동할 수 없습니다.");
  }

  const oldParentId = node.parent_id;
  const targetDepth = computeDraftDepth(nodes, target.parent_id);

  let op;
  if (targetDepth === 1) {
    if (direction === "right" || direction === "bottom") {
      op = "child";
    } else {
      throw new Error("최상위 루트 노드의 바깥쪽으로는 이동할 수 없습니다.");
    }
  } else if (targetDepth === 3) {
    op = { left: "before", right: "after", bottom: "child", top: "wrap_parent" }[direction];
  } else {
    op = { top: "before", bottom: "after", right: "child", left: "wrap_parent" }[direction];
  }

  const now = new Date().toISOString();
  if (op === "before" || op === "after") {
    const newParentId = target.parent_id;
    const siblings = getOrderedChildrenIds(nodes, newParentId).filter((id) => id !== nodeId);
    const targetIdx = siblings.indexOf(targetId);
    siblings.splice(op === "before" ? targetIdx : targetIdx + 1, 0, nodeId);
    node.parent_id = newParentId;
    node.updated_at = now;
    rewriteSiblingOrder(nodes, siblings);
    if (oldParentId !== newParentId) {
      rewriteSiblingOrder(nodes, getOrderedChildrenIds(nodes, oldParentId));
    }
  } else if (op === "child") {
    const children = getOrderedChildrenIds(nodes, targetId).filter((id) => id !== nodeId);
    children.push(nodeId);
    node.parent_id = targetId;
    node.updated_at = now;
    target.collapsed = false;
    target.updated_at = now;
    rewriteSiblingOrder(nodes, children);
    if (oldParentId !== targetId) {
      rewriteSiblingOrder(nodes, getOrderedChildrenIds(nodes, oldParentId));
    }
  } else {
    const targetParent = target.parent_id;
    const parentSiblings = getOrderedChildrenIds(nodes, targetParent).filter((id) => id !== nodeId);
    const targetIdx = parentSiblings.indexOf(targetId);
    parentSiblings[targetIdx] = nodeId;

    const nodeChildren = getOrderedChildrenIds(nodes, nodeId).filter((id) => id !== targetId);
    nodeChildren.push(targetId);

    node.parent_id = targetParent;
    node.collapsed = false;
    node.updated_at = now;
    target.parent_id = nodeId;
    target.updated_at = now;
    rewriteSiblingOrder(nodes, parentSiblings);
    rewriteSiblingOrder(nodes, nodeChildren);
    if (oldParentId !== targetParent && oldParentId !== nodeId) {
      rewriteSiblingOrder(nodes, getOrderedChildrenIds(nodes, oldParentId));
    }
  }
  return node;
}

export function batchStyleDraft(nodes, nodeIds, stylePatch) {
  const now = new Date().toISOString();
  const idSet = new Set(nodeIds);
  for (const n of nodes) {
    if (idSet.has(n.id)) {
      n.style = { ...(n.style || {}), ...stylePatch };
      n.updated_at = now;
    }
  }
}

export function batchCollapseDraft(nodes, items) {
  const now = new Date().toISOString();
  const map = new Map(items.map((i) => [i.id, Boolean(i.collapsed)]));
  for (const n of nodes) {
    if (map.has(n.id)) {
      n.collapsed = map.get(n.id);
      n.updated_at = now;
    }
  }
}

export function deleteDraftSubtree(nodes, nodeIds) {
  const validRoots = nodeIds.filter((nid) => {
    const n = nodes.find((x) => x.id === nid);
    return n && n.parent_id !== null;
  });
  if (!validRoots.length) return { nodes, deletedIds: [] };
  const deletedIds = collectSubtreeIds(nodes, validRoots);
  const delSet = new Set(deletedIds);
  return {
    nodes: nodes.filter((n) => !delSet.has(n.id)),
    deletedIds,
  };
}

export function resizeDraftInlineImage(nodes, nodeId, imgId, width) {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return;
  const img = (node.inline_images || []).find((i) => i.id === imgId);
  if (!img) return;
  img.width = Math.max(40, Math.min(1200, Number(width) || 240));
  node.updated_at = new Date().toISOString();
}

export function deleteDraftInlineImage(nodes, nodeId, imgId) {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node || !Array.isArray(node.inline_images)) return;
  node.inline_images = node.inline_images.filter((i) => i.id !== imgId);
  node.updated_at = new Date().toISOString();
}

export function buildLocalExportBundle(title, nodes) {
  const root = nodes.find((n) => n.parent_id === null);
  const rootTitle = (root?.text || "").trim().split("\n")[0].slice(0, 80);
  return {
    version: 1,
    title: rootTitle || title || "텃밭농사",
    exported_at: new Date().toISOString(),
    nodes: sortNodes(nodes).map((n) => ({
      id: n.id,
      parent_id: n.parent_id,
      order_index: n.order_index,
      text: n.text,
      collapsed: Boolean(n.collapsed),
      style: JSON.parse(JSON.stringify(n.style || {})),
    })),
  };
}
