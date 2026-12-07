/**
 * 협업 초대 모달 & 실시간 WebSocket 동기화 (요구사항 #3)
 */

const PRESENCE_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2"];

export function initCollabManager({ api, clientId, getMapId, getInviteToken, showToast, onRemoteSync, isReadOnly }) {
  const modal = document.getElementById("collab-modal");
  const btnOpen = document.getElementById("btn-collab");
  const btnClose = document.getElementById("collab-close");
  const nameInput = document.getElementById("collab-my-name");
  const saveNameBtn = document.getElementById("collab-save-name");
  const labelInput = document.getElementById("invite-label-input");
  const roleSelect = document.getElementById("invite-role-select");
  const createBtn = document.getElementById("btn-create-invite");
  const latestBox = document.getElementById("latest-invite-box");
  const latestLanInput = document.getElementById("latest-invite-lan");
  const latestLocalInput = document.getElementById("latest-invite-local");
  const inviteListEl = document.getElementById("invite-list");
  const presenceListEl = document.getElementById("presence-list");

  const storedName = localStorage.getItem("mindmap_user_name") || "작성자";
  nameInput.value = storedName;
  const myColor = PRESENCE_COLORS[Math.floor(Math.random() * PRESENCE_COLORS.length)];

  let ws = null;
  let currentWsMapId = null;
  let reconnectTimer = null;
  let pollTimer = null;
  let lastSupportsWs = true;

  function renderPresence(users) {
    presenceListEl.innerHTML = "";
    for (const u of users || []) {
      const pill = document.createElement("span");
      pill.className = "presence-pill";
      const dot = document.createElement("span");
      dot.className = "presence-dot";
      dot.style.backgroundColor = u.color || "#2563eb";
      const text = document.createElement("span");
      const roleTxt = u.role === "viewer" ? "뷰어" : "";
      text.textContent = roleTxt ? `${u.name}(${roleTxt})` : u.name;
      pill.appendChild(dot);
      pill.appendChild(text);
      presenceListEl.appendChild(pill);
    }
  }

  function connectWebSocket(mapId, supportsWebsocket = true) {
    lastSupportsWs = supportsWebsocket;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (ws) {
      ws.onclose = null;
      ws.close();
      ws = null;
    }
    currentWsMapId = mapId;

    if (!supportsWebsocket) {
      renderPresence([{ name: "웹 배포 모드", role: "owner", color: "#059669" }]);
      pollTimer = setInterval(() => {
        if (!document.hidden && currentWsMapId === mapId) {
          onRemoteSync({ type: "poll" });
        }
      }, 10000);
      return;
    }

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const name = encodeURIComponent(nameInput.value.trim() || "작성자");
    const color = encodeURIComponent(myColor);
    const inv = getInviteToken();
    const qs = `client_id=${encodeURIComponent(clientId)}&name=${name}&color=${color}${inv ? `&invite=${encodeURIComponent(inv)}` : ""}`;
    ws = new WebSocket(`${proto}//${location.host}/ws/${mapId}?${qs}`);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "presence") {
          renderPresence(msg.users);
        } else if (msg.type === "sync") {
          onRemoteSync(msg);
        }
      } catch {
        // ignore invalid payload
      }
    };

    ws.onclose = () => {
      if (currentWsMapId === mapId && lastSupportsWs) {
        reconnectTimer = setTimeout(() => connectWebSocket(mapId, lastSupportsWs), 2500);
      }
    };
  }

  async function refreshInviteList() {
    const mapId = getMapId();
    if (!mapId) return;
    try {
      const data = await api.listInvites(mapId);
      inviteListEl.innerHTML = "";
      if (!data.invites.length) {
        inviteListEl.innerHTML = '<div class="hint-text">아직 발급된 초대 링크가 없습니다.</div>';
        return;
      }
      for (const inv of data.invites) {
        const item = document.createElement("div");
        item.className = `invite-item${inv.active ? "" : " inactive"}`;

        const left = document.createElement("div");
        const roleLabel = inv.role === "editor" ? "편집자" : "뷰어";
        const label = inv.label ? ` · ${inv.label}` : "";
        left.innerHTML = `<strong>${roleLabel}${label}</strong><div class="hint-text">코드: ${inv.token} (${inv.active ? "활성" : "만료됨"})</div>`;

        const right = document.createElement("div");
        right.className = "inline-row";

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn-mini";
        copyBtn.textContent = "링크 복사";
        copyBtn.addEventListener("click", async () => {
          const base = window.__LAN_BASE_URL__ || location.origin;
          const link = `${base}/?map=${mapId}&invite=${inv.token}`;
          await copyText(link);
          showToast("초대 링크를 복사했습니다.");
        });
        right.appendChild(copyBtn);

        if (!isReadOnly()) {
          const toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "btn-mini";
          toggleBtn.textContent = inv.active ? "비활성화" : "재활성화";
          toggleBtn.addEventListener("click", async () => {
            await api.updateInvite(inv.token, { active: !inv.active });
            await refreshInviteList();
          });
          right.appendChild(toggleBtn);
        }

        item.appendChild(left);
        item.appendChild(right);
        inviteListEl.appendChild(item);
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const tmp = document.createElement("textarea");
      tmp.value = text;
      document.body.appendChild(tmp);
      tmp.select();
      document.execCommand("copy");
      tmp.remove();
    }
  }

  btnOpen.addEventListener("click", async () => {
    modal.classList.remove("hidden");
    createBtn.disabled = isReadOnly();
    await refreshInviteList();
  });

  btnClose.addEventListener("click", () => {
    modal.classList.add("hidden");
  });

  modal.addEventListener("mousedown", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });

  saveNameBtn.addEventListener("click", () => {
    const val = nameInput.value.trim() || "작성자";
    localStorage.setItem("mindmap_user_name", val);
    if (currentWsMapId) connectWebSocket(currentWsMapId, lastSupportsWs);
    showToast(`표시 이름이 '${val}'(으)로 변경되었습니다.`);
  });

  createBtn.addEventListener("click", async () => {
    if (isReadOnly()) {
      showToast("뷰어 권한에서는 초대를 생성할 수 없습니다.");
      return;
    }
    const mapId = getMapId();
    try {
      const res = await api.createInvite(mapId, {
        created_by: nameInput.value.trim() || "작성자",
        role: roleSelect.value,
        label: labelInput.value.trim(),
      });
      latestLanInput.value = res.lan_url;
      latestLocalInput.value = res.local_url;
      latestBox.classList.remove("hidden");
      labelInput.value = "";
      await refreshInviteList();
      showToast("협업 초대 링크를 생성했습니다.");
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById("btn-copy-lan").addEventListener("click", async () => {
    await copyText(latestLanInput.value);
    showToast("LAN 초대 주소를 복사했습니다.");
  });

  document.getElementById("btn-copy-local").addEventListener("click", async () => {
    await copyText(latestLocalInput.value);
    showToast("로컬 초대 주소를 복사했습니다.");
  });

  return { connectWebSocket };
}
