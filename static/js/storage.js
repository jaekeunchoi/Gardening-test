/**
 * 브라우저별 개인 영구 저장소 (localStorage) 엔진
 * 서버 DB에 쓰지 않고 각 사용자의 스마트폰·PC 브라우저에 독립 저장한다.
 */

export const STORAGE_KEY = "gardening_mindmap_local_v1";

function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function utcNow() {
  return new Date().toISOString();
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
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

export function buildDefaultSeedMap() {
  const mapId = generateId();
  const now = utcNow();
  const nodes = [];

  function addNode(parentId, depth, orderIndex, text, collapsed = false, styleOverride = null) {
    const nid = generateId();
    const style = defaultStyleForDepth(depth);
    if (styleOverride) Object.assign(style, styleOverride);
    nodes.push({
      id: nid,
      map_id: mapId,
      parent_id: parentId,
      order_index: orderIndex,
      text,
      collapsed: Boolean(collapsed),
      style,
      inline_images: [],
      attachments: [],
      created_at: now,
      updated_at: now,
    });
    return nid;
  }

  // 1단계: 제목
  const rootId = addNode(null, 1, 0, "텃밭농사");

  // 2단계: 연도
  const y2025 = addNode(rootId, 2, 0, "2025년");

  // 3단계: 월 (타임라인 배치)
  const m4 = addNode(y2025, 3, 0, "4월", false);
  const m6 = addNode(y2025, 3, 1, "6월", true);
  const m9 = addNode(y2025, 3, 2, "9월", true);
  const m10 = addNode(y2025, 3, 3, "10월", true);

  // 4월 하위 (4단계)
  const d0405 = addNode(m4, 4, 0, "4/05  상추씨앗파종", true);
  const d0412 = addNode(m4, 4, 1, "4/12", true);
  const d0419 = addNode(m4, 4, 2, "4/19", true);
  const d0420 = addNode(m4, 4, 3, "4/20", true, {
    shape: "none",
    bgColor: "transparent",
    borderColor: "transparent",
    borderWidth: 0,
    borderStyle: "none",
  });
  const beet = addNode(m4, 4, 4, "비트파종", true, {
    shape: "hexagon",
    borderColor: "#2E66C2",
  });
  const bean = addNode(m4, 4, 5, "키작은강남콩", false, {
    shape: "hexagon",
    borderColor: "#2E66C2",
  });

  // 5단계: 4/05 (1)
  addNode(d0405, 5, 0, "줄간격 20cm 얕게 복토 후 물주기");

  // 5단계: 4/12 (2)
  addNode(d0412, 5, 0, "상추 발아 상태 확인");
  addNode(d0412, 5, 1, "주변 잡초 제거 및 수분 유지");

  // 5단계: 4/19 (2)
  addNode(d0419, 5, 0, "본잎 2~3매 시 1차 솎아주기");
  addNode(d0419, 5, 1, "배수로 점검");

  // 5단계: 4/20 (1)
  addNode(d0420, 5, 0, "모종 정식 구덩이 퇴비 혼합");

  // 5단계: 비트파종 (3)
  addNode(beet, 5, 0, "파종시기: 4월 중순 ~ 5월 초");
  addNode(beet, 5, 1, "발아온도: 15~25℃, 줄간격 25cm");
  addNode(beet, 5, 2, "수확시기: 파종 후 60~70일");

  // 5단계: 키작은강남콩 (5)
  addNode(bean, 5, 0, "파종시기: 봄 4월~6월, 가을 8~9월");
  addNode(bean, 5, 1, "발아온도 : 20~25℃, 재배온도:15~30℃");
  addNode(bean, 5, 2, "수확시기 : 파종후 50~70일");
  addNode(bean, 5, 3, "씨앗을 4~6시간 물에 불려 발아율 높이기");
  addNode(bean, 5, 4, "줄간격:30~40Cm, 포기간격 10~15Cm");

  // 6월 하위 (3)
  addNode(m6, 4, 0, "장마 대비 배수로 정비");
  addNode(m6, 4, 1, "고추·토마토 지주대 보강");
  addNode(m6, 4, 2, "봄감자 수확");

  // 9월 하위 (6)
  addNode(m9, 4, 0, "김장배추 모종 심기");
  addNode(m9, 4, 1, "김장무 씨앗 파종");
  addNode(m9, 4, 2, "쪽파 종구 심기");
  addNode(m9, 4, 3, "가을 시금치 파종");
  addNode(m9, 4, 4, "가을 상추 모종 정식");
  addNode(m9, 4, 5, "진딧물·청벌레 예찰 및 방제");

  // 10월 하위 (2)
  addNode(m10, 4, 0, "고구마 수확 및 큐어링");
  addNode(m10, 4, 1, "마늘·양파 파종 밭 만들기");

  return {
    id: mapId,
    title: "텃밭농사",
    created_at: now,
    updated_at: now,
    nodes,
  };
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("파일을 읽지 못했습니다."));
    reader.readAsDataURL(file);
  });
}

function saveStore(store) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (err) {
    if (err && (err.name === "QuotaExceededError" || err.code === 22)) {
      throw new Error(
        "브라우저 저장 공간(localStorage)이 부족합니다. 사진 크기를 줄이거나 불필요한 첨부파일을 삭제해 주세요."
      );
    }
    throw err;
  }
}

function loadStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.maps) && parsed.maps.length > 0) {
        return parsed;
      }
    }
  } catch {
    // 손상된 JSON이면 기본 시드로 복원
  }
  const seed = buildDefaultSeedMap();
  const initial = {
    version: 1,
    activeMapId: seed.id,
    maps: [seed],
  };
  saveStore(initial);
  return initial;
}

function sortNodes(nodes) {
  return [...nodes].sort(
    (a, b) => a.order_index - b.order_index || String(a.created_at).localeCompare(String(b.created_at))
  );
}

function computeDepth(nodes, parentId) {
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

function getOrderedChildrenIds(nodes, parentId) {
  return sortNodes(nodes.filter((n) => (n.parent_id ?? null) === (parentId ?? null))).map((n) => n.id);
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

function findNodeLocation(store, nodeId) {
  for (const map of store.maps) {
    const node = map.nodes.find((n) => n.id === nodeId);
    if (node) return { map, node };
  }
  return null;
}

export function createLocalStorageApi() {
  // 앱 초기화 시 localStorage가 비어 있으면 기본 시드 데이터 세팅
  loadStore();

  return {
    getActiveMapId() {
      const store = loadStore();
      if (store.activeMapId && store.maps.some((m) => m.id === store.activeMapId)) {
        return store.activeMapId;
      }
      return store.maps[0]?.id || null;
    },

    setActiveMapId(mapId) {
      const store = loadStore();
      if (store.maps.some((m) => m.id === mapId)) {
        store.activeMapId = mapId;
        saveStore(store);
      }
    },

    async listMaps() {
      const store = loadStore();
      return {
        maps: store.maps.map((m) => ({
          id: m.id,
          title: m.title,
          created_at: m.created_at,
          updated_at: m.updated_at,
        })),
      };
    },

    async createMap(title) {
      const store = loadStore();
      const mapId = generateId();
      const now = utcNow();
      const cleanTitle = String(title || "").trim() || "새 텃밭 마인드맵";
      const rootNode = {
        id: generateId(),
        map_id: mapId,
        parent_id: null,
        order_index: 0,
        text: cleanTitle,
        collapsed: false,
        style: defaultStyleForDepth(1),
        inline_images: [],
        attachments: [],
        created_at: now,
        updated_at: now,
      };
      const created = {
        id: mapId,
        title: cleanTitle,
        created_at: now,
        updated_at: now,
        nodes: [rootNode],
      };
      store.maps.push(created);
      store.activeMapId = mapId;
      saveStore(store);
      return { map: deepClone(created) };
    },

    async deleteMap(mapId) {
      const store = loadStore();
      if (store.maps.length <= 1) {
        throw new Error("최소 1개의 마인드맵은 유지되어야 합니다.");
      }
      const idx = store.maps.findIndex((m) => m.id === mapId);
      if (idx === -1) {
        throw new Error("마인드맵을 찾을 수 없습니다.");
      }
      store.maps.splice(idx, 1);
      if (store.activeMapId === mapId) {
        store.activeMapId = store.maps[0].id;
      }
      saveStore(store);
      return { deleted: true };
    },

    async getMap(mapId) {
      const store = loadStore();
      const map = store.maps.find((m) => m.id === mapId) || store.maps[0];
      if (!map) throw new Error("마인드맵을 찾을 수 없습니다.");
      return {
        id: map.id,
        title: map.title,
        created_at: map.created_at,
        updated_at: map.updated_at,
        nodes: sortNodes(deepClone(map.nodes)),
        role: "owner",
        is_vercel: false,
        supports_websocket: false,
      };
    },

    async exportMap(mapId) {
      const store = loadStore();
      const map = store.maps.find((m) => m.id === mapId);
      if (!map) throw new Error("마인드맵을 찾을 수 없습니다.");
      const exportedNodes = sortNodes(map.nodes).map((n) => ({
        id: n.id,
        parent_id: n.parent_id,
        order_index: n.order_index,
        text: n.text,
        collapsed: Boolean(n.collapsed),
        style: deepClone(n.style),
        inline_images: deepClone(n.inline_images || []),
        attachments: deepClone(n.attachments || []),
      }));
      return {
        version: 1,
        title: map.title,
        exported_at: utcNow(),
        nodes: exportedNodes,
      };
    },

    async importMap(bundle) {
      const rawNodes = bundle?.nodes;
      if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
        throw new Error("유효한 마인드맵 노드 데이터가 없습니다.");
      }
      const store = loadStore();
      const mapId = generateId();
      const now = utcNow();
      const title = String(bundle.title || "불러온 마인드맵").trim().slice(0, 80) || "불러온 마인드맵";

      const idMap = new Map();
      rawNodes.forEach((n, idx) => {
        const oldId = String(n.id || `node_${idx}`);
        idMap.set(oldId, generateId());
      });

      const newNodes = rawNodes.map((n, idx) => {
        const oldId = String(n.id || `node_${idx}`);
        const newId = idMap.get(oldId);
        const newParent = n.parent_id ? idMap.get(String(n.parent_id)) || null : null;
        const style =
          n.style && typeof n.style === "object"
            ? deepClone(n.style)
            : defaultStyleForDepth(newParent === null ? 1 : 4);
        const inlineImages = Array.isArray(n.inline_images) ? deepClone(n.inline_images) : [];
        const attachments = Array.isArray(n.attachments)
          ? deepClone(n.attachments).map((a) => ({
              ...a,
              id: generateId(),
              node_id: newId,
              map_id: mapId,
            }))
          : [];

        return {
          id: newId,
          map_id: mapId,
          parent_id: newParent,
          order_index: Number.isFinite(Number(n.order_index)) ? Number(n.order_index) : idx,
          text: String(n.text || ""),
          collapsed: Boolean(n.collapsed),
          style,
          inline_images: inlineImages,
          attachments,
          created_at: now,
          updated_at: now,
        };
      });

      const importedMap = {
        id: mapId,
        title,
        created_at: now,
        updated_at: now,
        nodes: newNodes,
      };
      store.maps.push(importedMap);
      store.activeMapId = mapId;
      saveStore(store);
      return { map: deepClone(importedMap) };
    },

    async resetToDefault() {
      const seed = buildDefaultSeedMap();
      const nextStore = {
        version: 1,
        activeMapId: seed.id,
        maps: [seed],
      };
      saveStore(nextStore);
      return { map: deepClone(seed) };
    },

    async createNode(mapId, body) {
      const store = loadStore();
      const map = store.maps.find((m) => m.id === mapId);
      if (!map) throw new Error("마인드맵을 찾을 수 없습니다.");

      const parentId = body.parent_id ?? null;
      if (parentId !== null && !map.nodes.some((n) => n.id === parentId)) {
        throw new Error("부모 노드를 찾을 수 없습니다.");
      }

      const depth = computeDepth(map.nodes, parentId);
      const mergedStyle = {
        ...defaultStyleForDepth(depth),
        ...(body.style || {}),
      };

      let orderIndex = body.order_index;
      if (orderIndex === undefined || orderIndex === null) {
        const siblings = map.nodes.filter((n) => (n.parent_id ?? null) === parentId);
        const maxIdx = siblings.reduce((acc, s) => Math.max(acc, s.order_index), -1);
        orderIndex = maxIdx + 1;
      }

      const now = utcNow();
      const created = {
        id: generateId(),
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
      map.nodes.push(created);
      map.updated_at = now;
      saveStore(store);
      return { node: deepClone(created) };
    },

    async updateNode(nodeId, patch) {
      const store = loadStore();
      const loc = findNodeLocation(store, nodeId);
      if (!loc) throw new Error("노드를 찾을 수 없습니다.");
      const { map, node } = loc;
      const now = utcNow();

      if (patch.text !== undefined && patch.text !== null) node.text = patch.text;
      if (patch.collapsed !== undefined && patch.collapsed !== null) node.collapsed = Boolean(patch.collapsed);
      if (patch.order_index !== undefined && patch.order_index !== null) node.order_index = patch.order_index;
      if (patch.parent_id !== undefined && patch.parent_id !== null) node.parent_id = patch.parent_id;
      if (patch.style) {
        node.style = { ...(node.style || {}), ...patch.style };
      }
      node.updated_at = now;

      if (node.parent_id === null && patch.text !== undefined && String(node.text).trim()) {
        map.title = String(node.text).trim().split("\n")[0].slice(0, 80);
      }
      map.updated_at = now;
      saveStore(store);
      return { node: deepClone(node) };
    },

    async moveNode(nodeId, targetId, direction) {
      const store = loadStore();
      const srcLoc = findNodeLocation(store, nodeId);
      const tgtLoc = findNodeLocation(store, targetId);
      if (!srcLoc || !tgtLoc) throw new Error("이동할 노드 또는 대상 노드를 찾을 수 없습니다.");
      if (srcLoc.map.id !== tgtLoc.map.id) throw new Error("서로 다른 마인드맵 간에는 이동할 수 없습니다.");
      if (nodeId === targetId) throw new Error("자기 자신의 위치로는 이동할 수 없습니다.");

      const map = srcLoc.map;
      const node = srcLoc.node;
      const target = tgtLoc.node;
      if (node.parent_id === null) throw new Error("최상위 루트 노드는 이동할 수 없습니다.");

      const subtreeIds = new Set(collectSubtreeIds(map.nodes, [nodeId]));
      if (subtreeIds.has(targetId)) {
        throw new Error("자신의 하위 노드 위치로는 이동할 수 없습니다.");
      }

      const oldParentId = node.parent_id;
      const targetDepth = computeDepth(map.nodes, target.parent_id);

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

      const now = utcNow();
      if (op === "before" || op === "after") {
        const newParentId = target.parent_id;
        const siblings = getOrderedChildrenIds(map.nodes, newParentId).filter((id) => id !== nodeId);
        const targetIdx = siblings.indexOf(targetId);
        siblings.splice(op === "before" ? targetIdx : targetIdx + 1, 0, nodeId);
        node.parent_id = newParentId;
        node.updated_at = now;
        rewriteSiblingOrder(map.nodes, siblings);
        if (oldParentId !== newParentId) {
          rewriteSiblingOrder(map.nodes, getOrderedChildrenIds(map.nodes, oldParentId));
        }
      } else if (op === "child") {
        const children = getOrderedChildrenIds(map.nodes, targetId).filter((id) => id !== nodeId);
        children.push(nodeId);
        node.parent_id = targetId;
        node.updated_at = now;
        target.collapsed = false;
        target.updated_at = now;
        rewriteSiblingOrder(map.nodes, children);
        if (oldParentId !== targetId) {
          rewriteSiblingOrder(map.nodes, getOrderedChildrenIds(map.nodes, oldParentId));
        }
      } else {
        const targetParent = target.parent_id;
        const parentSiblings = getOrderedChildrenIds(map.nodes, targetParent).filter((id) => id !== nodeId);
        const targetIdx = parentSiblings.indexOf(targetId);
        parentSiblings[targetIdx] = nodeId;

        const nodeChildren = getOrderedChildrenIds(map.nodes, nodeId).filter((id) => id !== targetId);
        nodeChildren.push(targetId);

        node.parent_id = targetParent;
        node.collapsed = false;
        node.updated_at = now;
        target.parent_id = nodeId;
        target.updated_at = now;
        rewriteSiblingOrder(map.nodes, parentSiblings);
        rewriteSiblingOrder(map.nodes, nodeChildren);
        if (oldParentId !== targetParent && oldParentId !== nodeId) {
          rewriteSiblingOrder(map.nodes, getOrderedChildrenIds(map.nodes, oldParentId));
        }
      }

      map.updated_at = now;
      saveStore(store);
      return { node: deepClone(node) };
    },

    async batchStyle(nodeIds, stylePatch) {
      if (!nodeIds?.length) return { nodes: [] };
      const store = loadStore();
      const now = utcNow();
      const updated = [];
      const touchedMaps = new Set();

      for (const nid of nodeIds) {
        const loc = findNodeLocation(store, nid);
        if (!loc) continue;
        loc.node.style = { ...(loc.node.style || {}), ...stylePatch };
        loc.node.updated_at = now;
        touchedMaps.add(loc.map);
        updated.push(deepClone(loc.node));
      }
      for (const m of touchedMaps) m.updated_at = now;
      saveStore(store);
      return { nodes: updated };
    },

    async batchCollapse(items) {
      if (!items?.length) return { updated: 0 };
      const store = loadStore();
      const now = utcNow();
      const touchedMaps = new Set();

      for (const item of items) {
        const loc = findNodeLocation(store, item.id);
        if (!loc) continue;
        loc.node.collapsed = Boolean(item.collapsed);
        loc.node.updated_at = now;
        touchedMaps.add(loc.map);
      }
      for (const m of touchedMaps) m.updated_at = now;
      saveStore(store);
      return { updated: items.length };
    },

    async deleteNode(nodeId) {
      return this.batchDelete([nodeId]);
    },

    async batchDelete(nodeIds) {
      if (!nodeIds?.length) return { deleted_ids: [] };
      const store = loadStore();
      const now = utcNow();

      let targetMap = null;
      const validRoots = [];
      for (const nid of nodeIds) {
        const loc = findNodeLocation(store, nid);
        if (loc && loc.node.parent_id !== null) {
          targetMap = loc.map;
          validRoots.push(nid);
        }
      }
      if (!targetMap || !validRoots.length) {
        throw new Error("삭제 가능한 노드가 없습니다.");
      }

      const deletedIds = collectSubtreeIds(targetMap.nodes, validRoots);
      const delSet = new Set(deletedIds);
      targetMap.nodes = targetMap.nodes.filter((n) => !delSet.has(n.id));
      targetMap.updated_at = now;
      saveStore(store);
      return { map_id: targetMap.id, deleted_ids: deletedIds };
    },

    async uploadAttachment(nodeId, file) {
      const store = loadStore();
      const loc = findNodeLocation(store, nodeId);
      if (!loc) throw new Error("노드를 찾을 수 없습니다.");

      const dataUrl = await readFileAsDataUrl(file);
      const now = utcNow();
      const att = {
        id: generateId(),
        node_id: nodeId,
        map_id: loc.map.id,
        original_filename: file.name || "attachment",
        mime_type: file.type || "application/octet-stream",
        size: file.size || 0,
        data_url: dataUrl,
        created_at: now,
      };
      loc.node.attachments = loc.node.attachments || [];
      loc.node.attachments.push(att);
      loc.node.updated_at = now;
      loc.map.updated_at = now;
      saveStore(store);
      return { attachment: deepClone(att) };
    },

    async deleteAttachment(attId) {
      const store = loadStore();
      const now = utcNow();
      for (const map of store.maps) {
        for (const node of map.nodes) {
          const atts = node.attachments || [];
          const idx = atts.findIndex((a) => a.id === attId);
          if (idx !== -1) {
            atts.splice(idx, 1);
            node.updated_at = now;
            map.updated_at = now;
            saveStore(store);
            return { deleted: true };
          }
        }
      }
      throw new Error("첨부파일을 찾을 수 없습니다.");
    },

    async uploadInlineImage(nodeId, file) {
      const store = loadStore();
      const loc = findNodeLocation(store, nodeId);
      if (!loc) throw new Error("노드를 찾을 수 없습니다.");

      const dataUrl = await readFileAsDataUrl(file);
      const now = utcNow();
      const item = {
        id: generateId().slice(0, 12),
        url: dataUrl,
        width: 240,
        filename: file.name || "image.png",
      };
      loc.node.inline_images = loc.node.inline_images || [];
      loc.node.inline_images.push(item);
      loc.node.updated_at = now;
      loc.map.updated_at = now;
      saveStore(store);
      return { image: deepClone(item), inline_images: deepClone(loc.node.inline_images) };
    },

    async resizeInlineImage(nodeId, imgId, width) {
      const store = loadStore();
      const loc = findNodeLocation(store, nodeId);
      if (!loc) throw new Error("노드를 찾을 수 없습니다.");
      const imgs = loc.node.inline_images || [];
      const target = imgs.find((i) => i.id === imgId);
      if (!target) throw new Error("이미지를 찾을 수 없습니다.");

      const now = utcNow();
      target.width = Math.max(40, Math.min(1200, Number(width) || 240));
      loc.node.updated_at = now;
      loc.map.updated_at = now;
      saveStore(store);
      return { map_id: loc.map.id, inline_images: deepClone(imgs) };
    },

    async deleteInlineImage(nodeId, imgId) {
      const store = loadStore();
      const loc = findNodeLocation(store, nodeId);
      if (!loc) throw new Error("노드를 찾을 수 없습니다.");
      const imgs = loc.node.inline_images || [];
      const idx = imgs.findIndex((i) => i.id === imgId);
      if (idx === -1) throw new Error("이미지를 찾을 수 없습니다.");

      const now = utcNow();
      imgs.splice(idx, 1);
      loc.node.updated_at = now;
      loc.map.updated_at = now;
      saveStore(store);
      return { map_id: loc.map.id, inline_images: deepClone(imgs) };
    },
  };
}
