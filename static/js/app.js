/**
 * 메인 앱 컨트롤러: 상태, REST API 클라이언트, 단축키 액션 통합
 */

import { computeLayout } from "./layout.js";
import { renderMindmap } from "./renderer.js?v=13";
import { initStyleBar } from "./stylebar.js";
import { initAttachmentManager } from "./attachments.js?v=13";
import { initInteractions } from "./interactions.js?v=13";
import {
  batchCollapseDraft,
  batchStyleDraft,
  buildLocalExportBundle,
  createDraftNode,
  deleteDraftInlineImage,
  deleteDraftSubtree,
  moveDraftNode,
  resizeDraftInlineImage,
  updateDraftNode,
} from "./draft.js?v=13";

const clientId = Math.random().toString(36).slice(2, 10);
const LAST_MAP_KEY = "mindmap_last_map_id";
let currentMapId = localStorage.getItem(LAST_MAP_KEY) || null;

const state = {
  maps: [],
  mapData: null,
  nodes: [],
  layout: null,
  selectedIds: new Set(),
  editingNodeId: null,
  tempNewNodeIds: new Set(),
  isDirty: false,
  isSaving: false,
  role: "owner",
  supportsWebsocket: true,
};

const imageAspectMap = new Map();

const viewportEl = document.getElementById("viewport");
const worldEl = document.getElementById("world");
const svgEl = document.getElementById("connectors-svg");
const nodesLayerEl = document.getElementById("nodes-layer");
const marqueeEl = document.getElementById("marquee-box");
const dropCompassEl = document.getElementById("drop-compass");
const dragGhostEl = document.getElementById("drag-ghost");
const measureEl = document.getElementById("text-measure");
const zoomLabelEl = document.getElementById("zoom-label");
const mapSelector = document.getElementById("map-selector");
const roleBadge = document.getElementById("role-badge");
const wrapCharsInput = document.getElementById("wrap-chars-input");
const toastEl = document.getElementById("toast");

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2800);
}

const lockOverlayEl = document.getElementById("auth-lock-overlay");
const lockFormEl = document.getElementById("auth-lock-form");
const lockPasswordInput = document.getElementById("auth-password-input");
const lockErrorEl = document.getElementById("auth-error-msg");
const btnLockApp = document.getElementById("btn-lock-app");

function isReadOnly() {
  return state.role === "viewer";
}

function showLockScreen() {
  lockErrorEl.classList.add("hidden");
  lockErrorEl.textContent = "";
  lockPasswordInput.value = "";
  lockOverlayEl.classList.remove("hidden");
  requestAnimationFrame(() => lockPasswordInput.focus());
}

function hideLockScreen() {
  lockOverlayEl.classList.add("hidden");
  lockErrorEl.classList.add("hidden");
}

async function req(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: { "X-Client-Id": clientId, ...(options.headers || {}) },
  });
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    stopCloudSync();
    showLockScreen();
  }
  if (!res.ok) {
    let msg = `요청 실패 (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

const api = {
  authStatus: () => req("/api/auth/status"),
  authLogin: (password) =>
    req("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }),
  authLogout: () => req("/api/auth/logout", { method: "POST" }),
  listMaps: () => req("/api/maps"),
  createMap: (title) =>
    req("/api/maps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    }),
  getMap: (mapId) => req(`/api/maps/${mapId}`),
  exportMap: (mapId) => req(`/api/maps/${mapId}/export`),
  saveMapSnapshot: (mapId, payload) =>
    req(`/api/maps/${mapId}/snapshot`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  importMap: (bundle) =>
    req("/api/maps/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bundle),
    }),
  createNode: (mapId, body) =>
    req(`/api/maps/${mapId}/nodes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateNode: (nodeId, body) =>
    req(`/api/nodes/${nodeId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  moveNode: (nodeId, targetId, direction) =>
    req(`/api/nodes/${nodeId}/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_id: targetId, direction }),
    }),
  batchStyle: (nodeIds, stylePatch) =>
    req("/api/nodes/batch-style", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ node_ids: nodeIds, style_patch: stylePatch }),
    }),
  batchCollapse: (items) =>
    req("/api/nodes/batch-collapse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    }),
  batchDelete: (nodeIds) =>
    req("/api/nodes/batch-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ node_ids: nodeIds }),
    }),
  deleteNode: (nodeId) => req(`/api/nodes/${nodeId}`, { method: "DELETE" }),
  uploadAttachment: (nodeId, file) => {
    const fd = new FormData();
    fd.append("file", file);
    return req(`/api/nodes/${nodeId}/attachments`, { method: "POST", body: fd });
  },
  openAttachmentNative: (attId) =>
    req(`/api/attachments/${attId}/open-native`, { method: "POST" }),
  deleteAttachment: (attId) => req(`/api/attachments/${attId}`, { method: "DELETE" }),
  uploadInlineImage: (nodeId, file) => {
    const fd = new FormData();
    fd.append("file", file);
    return req(`/api/nodes/${nodeId}/inline-images`, { method: "POST", body: fd });
  },
  resizeInlineImage: (nodeId, imgId, width) =>
    req(`/api/nodes/${nodeId}/inline-images/${imgId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ width }),
    }),
  deleteInlineImage: (nodeId, imgId) =>
    req(`/api/nodes/${nodeId}/inline-images/${imgId}`, { method: "DELETE" }),
};

let syncWs = null;
let syncWsMapId = null;
let syncReconnectTimer = null;
let syncPollTimer = null;

function stopCloudSync() {
  syncWsMapId = null;
  if (syncReconnectTimer) {
    clearTimeout(syncReconnectTimer);
    syncReconnectTimer = null;
  }
  if (syncPollTimer) {
    clearInterval(syncPollTimer);
    syncPollTimer = null;
  }
  if (syncWs) {
    syncWs.onclose = null;
    syncWs.close();
    syncWs = null;
  }
}

function startCloudSync(mapId, supportsWebsocket = true) {
  stopCloudSync();
  if (!mapId) return;
  syncWsMapId = mapId;

  if (!supportsWebsocket) {
    syncPollTimer = setInterval(() => {
      if (
        !document.hidden &&
        !state.editingNodeId &&
        !state.isDirty &&
        !state.isSaving &&
        syncWsMapId === mapId &&
        lockOverlayEl.classList.contains("hidden")
      ) {
        reloadMap(false).catch(() => {});
      }
    }, 8000);
    return;
  }

  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const qs = `client_id=${encodeURIComponent(clientId)}&name=${encodeURIComponent("내PC")}`;
  syncWs = new WebSocket(`${proto}//${location.host}/ws/${mapId}?${qs}`);

  syncWs.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "sync" && !state.editingNodeId && !state.isDirty && !state.isSaving) {
        reloadMap(false).catch(() => {});
      }
    } catch {
      // ignore invalid payload
    }
  };

  syncWs.onclose = (ev) => {
    if (ev.code === 4401) {
      showLockScreen();
      return;
    }
    if (syncWsMapId === mapId && lockOverlayEl.classList.contains("hidden")) {
      syncReconnectTimer = setTimeout(() => startCloudSync(mapId, supportsWebsocket), 2500);
    }
  };
}

const btnSaveCloud = document.getElementById("btn-save-cloud");

function renderCloudBadge() {
  const el = document.getElementById("presence-list");
  if (!el) return;
  if (state.isDirty) {
    el.innerHTML =
      '<span class="presence-pill" title="저장되지 않은 변경 사항이 있습니다. [저장] 또는 [내보내기]를 눌러 주세요."><span class="presence-dot" style="background:#d97706"></span><span>● 저장 필요</span></span>';
  } else {
    el.innerHTML =
      '<span class="presence-pill" title="PC와 스마트폰이 Supabase 클라우드 DB에 저장·동기화됩니다"><span class="presence-dot" style="background:#059669"></span><span>☁️ Supabase 저장됨</span></span>';
  }
}

function setDirty(flag) {
  state.isDirty = Boolean(flag);
  if (btnSaveCloud) {
    btnSaveCloud.classList.toggle("has-changes", state.isDirty);
    btnSaveCloud.textContent = state.isDirty ? "💾 저장 ●" : "💾 저장";
  }
  renderCloudBadge();
}

async function saveCurrentMapToCloud({ silent = false } = {}) {
  if (!currentMapId || isReadOnly()) return false;
  if (state.editingNodeId) {
    document.querySelector(".node-editor")?.blur();
  }
  if (state.isSaving) return false;
  state.isSaving = true;
  if (btnSaveCloud) {
    btnSaveCloud.disabled = true;
    btnSaveCloud.textContent = "⏳ 저장 중...";
  }
  try {
    const root = state.nodes.find((n) => n.parent_id === null);
    const rootTitle = (root?.text || "").trim().split("\n")[0].slice(0, 80);
    const payload = {
      title: rootTitle || state.mapData?.title || "텃밭농사",
      nodes: state.nodes.map((n) => ({
        id: n.id,
        parent_id: n.parent_id ?? null,
        order_index: Number(n.order_index || 0),
        text: String(n.text || ""),
        collapsed: Boolean(n.collapsed),
        style: n.style || {},
        inline_images: n.inline_images || [],
      })),
    };
    const res = await api.saveMapSnapshot(currentMapId, payload);
    const saved = res.map;
    state.mapData = saved;
    state.nodes = saved.nodes || [];
    const opt = [...mapSelector.options].find((o) => o.value === currentMapId);
    if (opt && saved.title) opt.textContent = saved.title;
    setDirty(false);
    render();
    if (!silent) showToast("변경 내용을 저장했습니다.");
    return true;
  } catch (err) {
    showToast(`저장 실패: ${err.message}`);
    return false;
  } finally {
    state.isSaving = false;
    if (btnSaveCloud) {
      btnSaveCloud.disabled = false;
      btnSaveCloud.textContent = state.isDirty ? "💾 저장 ●" : "💾 저장";
    }
  }
}

const styleBar = initStyleBar({
  getSelectedNodes: () => state.nodes.filter((n) => state.selectedIds.has(n.id)),
  onApplyStyle: (patch) => {
    const ids = [...state.selectedIds];
    if (!ids.length || isReadOnly()) return;
    batchStyleDraft(state.nodes, ids, patch);
    setDirty(true);
    render();
  },
  onRequestEdit: (nodeId) => {
    if (isReadOnly()) {
      showToast("읽기 전용(뷰어) 권한입니다.");
      return;
    }
    state.selectedIds = new Set([nodeId]);
    state.editingNodeId = nodeId;
    render();
  },
  onRequestAttach: (nodeId) => attMgr.requestAttach(nodeId),
  onRequestInlineImage: (nodeId) => attMgr.requestInlineImage(nodeId),
  isReadOnly,
});

const attMgr = initAttachmentManager({
  api,
  showToast,
  isReadOnly,
  onRefresh: () => reloadMap(false),
  onEnsureSaved: async () => {
    if (state.isDirty) {
      const ok = await saveCurrentMapToCloud({ silent: true });
      if (!ok) throw new Error("먼저 변경 내용을 저장하지 못했습니다.");
    }
  },
  onAttachmentDeleted: (nodeId, attId) => {
    const node = state.nodes.find((n) => n.id === nodeId);
    if (node && Array.isArray(node.attachments)) {
      node.attachments = node.attachments.filter((a) => a.id !== attId);
    }
    render();
  },
  onResizeInlineImage: (nodeId, imgId, width) => {
    resizeDraftInlineImage(state.nodes, nodeId, imgId, width);
    setDirty(true);
    render();
  },
});

const interactions = initInteractions({
  viewportEl,
  worldEl,
  marqueeEl,
  dropCompassEl,
  dragGhostEl,
  measureEl,
  zoomLabelEl,
  getState: () => state,
  actions: {
    getWrapChars: () => Math.max(5, Number(wrapCharsInput.value) || 40),
    clearSelection: () => {
      state.selectedIds.clear();
      render();
    },
    setSelectedIds: (ids) => {
      state.selectedIds = new Set(ids);
      render();
    },
    fitToScreen: () => {
      if (state.layout) interactions.fitToScreen(state.layout.bounds);
    },
    mountEditor: (editor, node, box) => interactions.mountEditor(editor, node, box),
    addChildToSelected,
    deleteSelectedNodes,
    editSelectedNode: () => {
      if (isReadOnly()) return;
      const firstId = [...state.selectedIds][0];
      if (firstId) {
        state.editingNodeId = firstId;
        render();
      }
    },
    stepCollapse,
    commitNodeEdit,
    pasteImagesToNode,
    moveNode: (nodeId, targetId, direction) => {
      if (isReadOnly()) {
        showToast("읽기 전용(뷰어) 권한입니다.");
        return;
      }
      try {
        moveDraftNode(state.nodes, nodeId, targetId, direction);
        state.selectedIds = new Set([nodeId]);
        setDirty(true);
        render();
      } catch (err) {
        showToast(err.message);
      }
    },
    notifyNoSelectionForPaste: () => {
      showToast("사진을 넣을 글상자를 먼저 클릭해 선택해 주세요.");
    },
  },
});

function render() {
  state.layout = computeLayout(state.nodes, measureEl, imageAspectMap);

  // 보이지 않는(접힌 부모 아래) 노드는 선택 목록에서 정리
  for (const sid of [...state.selectedIds]) {
    if (!state.layout.visibleIds.has(sid)) {
      state.selectedIds.delete(sid);
    }
  }

  renderMindmap({
    svgEl,
    nodesLayerEl,
    layout: state.layout,
    selectedIds: state.selectedIds,
    editingNodeId: state.editingNodeId,
    handlers: {
      onNodeMouseDown: (nodeId, e) => {
        if (state.editingNodeId && state.editingNodeId !== nodeId) {
          document.querySelector(".node-editor")?.blur();
        }
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          if (state.selectedIds.has(nodeId)) state.selectedIds.delete(nodeId);
          else state.selectedIds.add(nodeId);
        } else {
          state.selectedIds = new Set([nodeId]);
        }
        render();
        if (!state.editingNodeId) {
          viewportEl.focus({ preventScroll: true });
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !isReadOnly() && !e.target?.closest(".node-editor")) {
            interactions.startNodeDrag(nodeId, e);
          }
        }
      },
      onNodeDoubleClick: (nodeId) => {
        if (isReadOnly()) {
          showToast("읽기 전용(뷰어) 권한입니다.");
          return;
        }
        state.selectedIds = new Set([nodeId]);
        state.editingNodeId = nodeId;
        render();
      },
      onToggleCollapse: (nodeId) => {
        const node = state.nodes.find((x) => x.id === nodeId);
        if (!node) return;
        updateDraftNode(state.nodes, nodeId, { collapsed: !node.collapsed });
        if (!isReadOnly()) setDirty(true);
        render();
      },
      onMountEditor: (editor, node, box) => interactions.mountEditor(editor, node, box),
      onRequestEdit: (nodeId) => {
    if (isReadOnly()) {
      showToast("읽기 전용(뷰어) 권한입니다.");
      return;
    }
    state.selectedIds = new Set([nodeId]);
    state.editingNodeId = nodeId;
    render();
  },
  onRequestAttach: (nodeId) => attMgr.requestAttach(nodeId),
      onRequestInlineImage: (nodeId) => attMgr.requestInlineImage(nodeId),
      onDropFiles: (nodeId, files) => attMgr.uploadFilesToNode(nodeId, Array.from(files)),
      onAttachmentHover: (node, anchorEl) => attMgr.showTooltip(node, anchorEl),
      onAttachmentLeave: () => attMgr.scheduleHideTooltip(),
      onOpenAttachment: (att) => attMgr.openAttachment(att),
      onOpenInlineImage: (imgItem) =>
        attMgr.openImageViewer(imgItem.filename || "이미지", imgItem.url),
      onInlineImageLoaded: (url, ratio) => {
        const prev = imageAspectMap.get(url);
        if (prev === undefined || Math.abs(prev - ratio) > 0.03) {
          imageAspectMap.set(url, ratio);
          render();
        }
      },
      onDeleteInlineImage: (nodeId, imgId) => {
        if (isReadOnly()) return;
        deleteDraftInlineImage(state.nodes, nodeId, imgId);
        setDirty(true);
        render();
      },
      onResizeInlineImageStart: (nodeId, imgItem, imgEl, downEvent) =>
        attMgr.startInlineImageResize(nodeId, imgItem, imgEl, downEvent),
    },
  });

  styleBar.syncToolbar();
}

function addChildToSelected() {
  if (isReadOnly()) {
    showToast("읽기 전용(뷰어) 권한입니다.");
    return;
  }
  let parentId = [...state.selectedIds][0];
  if (!parentId && state.nodes.length) {
    const root = state.nodes.find((n) => !n.parent_id) || state.nodes[0];
    parentId = root.id;
  }
  if (!parentId) return;

  const parent = state.nodes.find((n) => n.id === parentId);
  try {
    if (parent && parent.collapsed) {
      updateDraftNode(state.nodes, parentId, { collapsed: false });
      setDirty(true);
    }
    const newNode = createDraftNode(state.nodes, currentMapId, {
      parent_id: parentId,
      text: "",
    });
    state.tempNewNodeIds.add(newNode.id);
    state.selectedIds = new Set([newNode.id]);
    state.editingNodeId = newNode.id;
    render();
  } catch (err) {
    showToast(err.message);
  }
}

function commitNodeEdit(nodeId, finalText, cancel) {
  const isTemp = state.tempNewNodeIds.has(nodeId);
  state.editingNodeId = null;

  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) {
    render();
    return;
  }

  // 요구사항 #15: 새로 생긴 글상자에 입력하지 않으면 생긴 글상자도 사라지게
  if (isTemp && (cancel || finalText.trim() === "")) {
    state.tempNewNodeIds.delete(nodeId);
    const parentId = node.parent_id;
    const res = deleteDraftSubtree(state.nodes, [nodeId]);
    state.nodes = res.nodes;
    if (parentId) state.selectedIds = new Set([parentId]);
    render();
    return;
  }

  state.tempNewNodeIds.delete(nodeId);
  if (isTemp || (!cancel && finalText !== node.text)) {
    updateDraftNode(state.nodes, nodeId, { text: finalText });
    setDirty(true);
  }
  render();
}

function deleteSelectedNodes() {
  if (isReadOnly()) {
    showToast("읽기 전용(뷰어) 권한입니다.");
    return;
  }
  const deletable = [...state.selectedIds].filter((id) => {
    const n = state.nodes.find((x) => x.id === id);
    return n && n.parent_id !== null;
  });
  if (!deletable.length) {
    if (state.selectedIds.size) showToast("최상위 제목 노드는 삭제할 수 없습니다.");
    return;
  }
  const res = deleteDraftSubtree(state.nodes, deletable);
  state.nodes = res.nodes;
  state.selectedIds.clear();
  setDirty(true);
  render();
}

// 요구사항 #13: Alt + ↓ / Alt + ↑ 한 단계씩 펼치기/접기
function stepCollapse(direction) {
  if (!state.layout) return;
  let targetId = [...state.selectedIds][0];
  if (!targetId) {
    const root = state.nodes.find((n) => !n.parent_id);
    if (root) targetId = root.id;
  }
  if (!targetId) return;

  const { byId, childrenMap, depthMap } = state.layout;
  const target = byId.get(targetId);
  if (!target) return;

  const updates = [];

  if (direction === "expand") {
    const targetChildren = childrenMap.get(targetId) || [];
    if (target.collapsed && targetChildren.length > 0) {
      updates.push({ id: targetId, collapsed: false });
    } else {
      // 현재 보이는 자손 중 접혀있고 자식이 있는 가장 얕은 레벨 찾기
      const candidates = [];
      function walkVisible(nid) {
        const node = byId.get(nid);
        const chs = childrenMap.get(nid) || [];
        if (!node || chs.length === 0) return;
        if (nid !== targetId && node.collapsed) {
          candidates.push({ id: nid, depth: depthMap.get(nid) || 1 });
          return;
        }
        for (const c of chs) walkVisible(c.id);
      }
      walkVisible(targetId);
      if (candidates.length > 0) {
        const minDepth = Math.min(...candidates.map((c) => c.depth));
        for (const c of candidates) {
          if (c.depth === minDepth) updates.push({ id: c.id, collapsed: false });
        }
      }
    }
  } else {
    // collapse: 현재 보이는 펼쳐진 자손 중 가장 깊은 레벨부터 접기
    const candidates = [];
    function walkExpanded(nid) {
      const node = byId.get(nid);
      const chs = childrenMap.get(nid) || [];
      if (!node || chs.length === 0 || node.collapsed) return;
      if (nid !== targetId) {
        candidates.push({ id: nid, depth: depthMap.get(nid) || 1 });
      }
      for (const c of chs) walkExpanded(c.id);
    }
    walkExpanded(targetId);
    if (candidates.length > 0) {
      const maxDepth = Math.max(...candidates.map((c) => c.depth));
      for (const c of candidates) {
        if (c.depth === maxDepth) updates.push({ id: c.id, collapsed: true });
      }
    } else if (!target.collapsed && (childrenMap.get(targetId) || []).length > 0) {
      updates.push({ id: targetId, collapsed: true });
    }
  }

  if (!updates.length) return;

  batchCollapseDraft(state.nodes, updates);
  if (!isReadOnly()) setDirty(true);
  render();
}

async function pasteImagesToNode(nodeId, files) {
  if (isReadOnly()) {
    showToast("읽기 전용(뷰어) 권한입니다.");
    return;
  }
  try {
    if (state.editingNodeId === nodeId) {
      const editorEl = document.querySelector(".node-editor");
      const node = state.nodes.find((n) => n.id === nodeId);
      if (editorEl && node && editorEl.value !== node.text) {
        updateDraftNode(state.nodes, nodeId, { text: editorEl.value });
        state.tempNewNodeIds.delete(nodeId);
        setDirty(true);
      }
      state.editingNodeId = null;
    }
    if (state.isDirty) {
      const ok = await saveCurrentMapToCloud({ silent: true });
      if (!ok) return;
    }
    for (const file of files) {
      const compressed = await attMgr.compressImageIfNeeded(file);
      await api.uploadInlineImage(nodeId, compressed);
    }
    state.selectedIds = new Set([nodeId]);
    showToast("캡처 이미지를 글상자 하단에 바로 추가했습니다.");
    await reloadMap(false);
  } catch (err) {
    showToast(err.message);
  }
}

async function reloadMap(shouldFit = false) {
  if (!currentMapId) return;
  const data = await api.getMap(currentMapId);
  state.mapData = data;
  state.nodes = data.nodes || [];
  state.role = data.role || "owner";
  state.supportsWebsocket = data.supports_websocket !== false;
  window.__LAN_BASE_URL__ = data.lan_base_url;
  setDirty(false);

  if (state.role === "viewer") {
    roleBadge.textContent = "뷰어(읽기 전용)";
    roleBadge.classList.remove("hidden");
  } else if (state.role === "editor") {
    roleBadge.textContent = "협업 편집자";
    roleBadge.classList.remove("hidden");
  } else {
    roleBadge.classList.add("hidden");
  }

  document.getElementById("btn-add-child").disabled = isReadOnly();
  document.getElementById("btn-delete-node").disabled = isReadOnly();

  render();
  if (shouldFit && state.layout) {
    interactions.fitToScreen(state.layout.bounds);
  }
}

async function refreshMapSelector() {
  const res = await api.listMaps();
  state.maps = res.maps || [];
  mapSelector.innerHTML = "";
  for (const m of state.maps) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.title;
    mapSelector.appendChild(opt);
  }
  if (!currentMapId || !state.maps.some((m) => m.id === currentMapId)) {
    currentMapId = state.maps[0]?.id || null;
  }
  if (currentMapId) mapSelector.value = currentMapId;
}

mapSelector.addEventListener("change", async () => {
  if (state.isDirty) {
    await saveCurrentMapToCloud({ silent: true });
  }
  currentMapId = mapSelector.value;
  if (currentMapId) localStorage.setItem(LAST_MAP_KEY, currentMapId);
  state.selectedIds.clear();
  state.editingNodeId = null;
  await reloadMap(true);
  startCloudSync(currentMapId, state.supportsWebsocket);
});

document.getElementById("btn-new-map").addEventListener("click", async () => {
  const title = prompt("새 마인드맵 제목을 입력하세요:", "2026년 텃밭 계획");
  if (!title) return;
  try {
    if (state.isDirty) {
      await saveCurrentMapToCloud({ silent: true });
    }
    const res = await api.createMap(title);
    currentMapId = res.map.id;
    localStorage.setItem(LAST_MAP_KEY, currentMapId);
    await refreshMapSelector();
    await reloadMap(true);
    startCloudSync(currentMapId, state.supportsWebsocket);
  } catch (err) {
    showToast(err.message);
  }
});

btnSaveCloud?.addEventListener("click", () => {
  saveCurrentMapToCloud();
});

document.getElementById("btn-export-json").addEventListener("click", async () => {
  if (!currentMapId) return;
  try {
    const hadUnsavedChanges = state.isDirty;
    if (hadUnsavedChanges) {
      const ok = await saveCurrentMapToCloud({ silent: true });
      if (!ok) return;
    }
    const bundle = buildLocalExportBundle(state.mapData?.title, state.nodes);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const safeTitle = (bundle.title || "mindmap").replace(/[\\/:*?"<>|]/g, "_");
    a.download = `${safeTitle}_backup.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(
      hadUnsavedChanges
        ? "변경 내용을 저장하고 JSON 파일로 내보냈습니다."
        : "마인드맵을 JSON 파일로 내보냈습니다."
    );
  } catch (err) {
    showToast(err.message);
  }
});

const importJsonInput = document.getElementById("hidden-import-json");
document.getElementById("btn-import-json").addEventListener("click", () => {
  importJsonInput.value = "";
  importJsonInput.click();
});
importJsonInput.addEventListener("change", async () => {
  const file = importJsonInput.files?.[0];
  if (!file) return;
  try {
    if (state.isDirty) {
      await saveCurrentMapToCloud({ silent: true });
    }
    const text = await file.text();
    const bundle = JSON.parse(text);
    const res = await api.importMap(bundle);
    currentMapId = res.map.id;
    localStorage.setItem(LAST_MAP_KEY, currentMapId);
    state.selectedIds.clear();
    state.editingNodeId = null;
    await refreshMapSelector();
    await reloadMap(true);
    startCloudSync(currentMapId, state.supportsWebsocket);
    showToast(`'${res.map.title}' 마인드맵을 불러왔습니다.`);
  } catch (err) {
    showToast(`불러오기 실패: ${err.message}`);
  }
});

document.getElementById("btn-add-child").addEventListener("click", addChildToSelected);
document.getElementById("btn-add-inline-img").addEventListener("click", () => {
  const targetId = [...state.selectedIds][0];
  if (!targetId) {
    showToast("사진을 넣을 글상자를 먼저 클릭해 선택해 주세요.");
    return;
  }
  attMgr.requestInlineImage(targetId);
});
document.getElementById("btn-delete-node").addEventListener("click", deleteSelectedNodes);
document.getElementById("btn-fit").addEventListener("click", () => {
  if (state.layout) interactions.fitToScreen(state.layout.bounds);
});
document.getElementById("zoom-in-btn").addEventListener("click", () => interactions.zoomBy(1.2));
document.getElementById("zoom-out-btn").addEventListener("click", () => interactions.zoomBy(0.84));
document.getElementById("zoom-fit-btn").addEventListener("click", () => {
  if (state.layout) interactions.fitToScreen(state.layout.bounds);
});

// 도움말 모달
const helpModal = document.getElementById("help-modal");
document.getElementById("btn-help").addEventListener("click", () => helpModal.classList.remove("hidden"));
document.getElementById("help-close").addEventListener("click", () => helpModal.classList.add("hidden"));
helpModal.addEventListener("mousedown", (e) => {
  if (e.target === helpModal) helpModal.classList.add("hidden");
});

async function loadAppData() {
  renderCloudBadge();
  await refreshMapSelector();
  if (currentMapId) {
    localStorage.setItem(LAST_MAP_KEY, currentMapId);
    await reloadMap(true);
    startCloudSync(currentMapId, state.supportsWebsocket);
  }
}

async function loadAppDataWithRetry() {
  try {
    await loadAppData();
  } catch (firstErr) {
    if (!lockOverlayEl.classList.contains("hidden")) {
      throw firstErr;
    }
    await new Promise((r) => setTimeout(r, 1200));
    await loadAppData();
  }
}

lockFormEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  lockErrorEl.classList.add("hidden");
  const pw = lockPasswordInput.value;
  try {
    await api.authLogin(pw);
  } catch (err) {
    lockErrorEl.textContent = err.message || "비밀번호가 올바르지 않습니다.";
    lockErrorEl.classList.remove("hidden");
    lockPasswordInput.focus();
    lockPasswordInput.select();
    return;
  }

  hideLockScreen();
  lockPasswordInput.value = "";
  btnLockApp.classList.remove("hidden");
  try {
    await loadAppDataWithRetry();
  } catch (err) {
    showToast(`데이터 불러오기 실패: ${err.message}`);
  }
});

btnLockApp.addEventListener("click", async () => {
  try {
    await api.authLogout();
  } catch {
    // ignore
  }
  stopCloudSync();
  state.nodes = [];
  state.selectedIds.clear();
  state.editingNodeId = null;
  nodesLayerEl.innerHTML = "";
  svgEl.innerHTML = "";
  btnLockApp.classList.add("hidden");
  showLockScreen();
});

document.addEventListener("visibilitychange", () => {
  if (
    !document.hidden &&
    currentMapId &&
    !state.editingNodeId &&
    !state.isDirty &&
    !state.isSaving &&
    lockOverlayEl.classList.contains("hidden")
  ) {
    reloadMap(false).catch(() => {});
  }
});

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (!lockOverlayEl.classList.contains("hidden")) return;
    saveCurrentMapToCloud();
  }
});

window.addEventListener("beforeunload", (e) => {
  if (state.isDirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// 초기 부팅
async function bootstrap() {
  try {
    const status = await api.authStatus();
    btnLockApp.classList.toggle("hidden", !status.auth_required);
    if (status.auth_required && !status.authenticated) {
      showLockScreen();
      return;
    }
    hideLockScreen();
    await loadAppDataWithRetry();
  } catch (err) {
    showToast(`초기화 오류: ${err.message}`);
  }
}

bootstrap();
