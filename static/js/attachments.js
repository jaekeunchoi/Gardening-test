/**
 * 첨부파일 호버 툴팁, 로컬 네이티브 실행(Excel/PPT), 크기 조절 뷰어 창, 인라인 이미지 관리
 * (요구사항 #6, #7, #8, #16, #18)
 */

const NATIVE_EXTS = new Set([
  "xls", "xlsx", "xlsm", "xlsb",
  "ppt", "pptx", "ppsx",
  "doc", "docx", "csv",
]);

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);

function getExt(filename) {
  const parts = String(filename || "").split(".");
  return parts.length > 1 ? parts.pop().toLowerCase() : "";
}

function formatSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export function initAttachmentManager({
  api,
  showToast,
  isReadOnly,
  onRefresh,
  onEnsureSaved,
  onAttachmentDeleted,
  onResizeInlineImage,
}) {
  const tooltip = document.getElementById("att-tooltip");
  const fileInput = document.getElementById("hidden-file-input");
  const inlineImageInput = document.getElementById("hidden-inline-image-input");

  const viewer = document.getElementById("attachment-viewer");
  const viewerHeader = document.getElementById("viewer-header");
  const viewerTitle = document.getElementById("viewer-title");
  const viewerBody = document.getElementById("viewer-body");
  const viewerZoomLabel = document.getElementById("viewer-zoom-label");
  const viewerDownload = document.getElementById("viewer-download");
  const viewerResizeHandle = document.getElementById("viewer-resize-handle");

  let pendingAttachNodeId = null;
  let pendingInlineImageNodeId = null;
  let hideTimer = null;
  let viewerScale = 1;
  let viewerImgEl = null;
  let activeBlobUrl = null;

  function revokeActiveBlobUrl() {
    if (activeBlobUrl) {
      URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = null;
    }
  }

  function clearHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function scheduleHideTooltip() {
    clearHideTimer();
    hideTimer = setTimeout(() => {
      tooltip.classList.add("hidden");
    }, 180);
  }

  tooltip.addEventListener("mouseenter", clearHideTimer);
  tooltip.addEventListener("mouseleave", scheduleHideTooltip);
  tooltip.addEventListener("mousedown", (e) => e.stopPropagation());

  function showTooltip(node, anchorEl) {
    clearHideTimer();
    const attachments = node.attachments || [];
    if (!attachments.length) {
      tooltip.classList.add("hidden");
      return;
    }

    tooltip.innerHTML = "";
    for (const att of attachments) {
      const row = document.createElement("div");
      row.className = "att-tooltip-item";

      const link = document.createElement("span");
      link.className = "att-file-link";
      link.textContent = `${att.original_filename} (${formatSize(att.size)})`;
      link.title = `${att.original_filename} 열기`;
      link.addEventListener("click", (e) => {
        e.stopPropagation();
        tooltip.classList.add("hidden");
        openAttachment(att);
      });
      row.appendChild(link);

      if (!isReadOnly()) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "att-del-btn";
        delBtn.textContent = "✕";
        delBtn.title = "첨부파일 삭제";
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          try {
            await api.deleteAttachment(att.id);
            tooltip.classList.add("hidden");
            showToast("첨부파일을 삭제했습니다.");
            if (onAttachmentDeleted) {
              onAttachmentDeleted(node.id, att.id);
            } else {
              await onRefresh();
            }
          } catch (err) {
            showToast(err.message);
          }
        });
        row.appendChild(delBtn);
      }

      tooltip.appendChild(row);
    }

    const rect = anchorEl.getBoundingClientRect();
    tooltip.style.left = `${Math.min(window.innerWidth - 260, rect.left)}px`;
    tooltip.style.top = `${rect.bottom + 6}px`;
    tooltip.classList.remove("hidden");
  }

  async function openAttachment(att) {
    const ext = getExt(att.original_filename);
    if (att.data_url) {
      if (IMAGE_EXTS.has(ext)) {
        openImageViewer(att.original_filename, att.data_url, att.data_url);
        return;
      }
      if (ext === "pdf" || ext === "txt") {
        try {
          const blob = await (await fetch(att.data_url)).blob();
          revokeActiveBlobUrl();
          activeBlobUrl = URL.createObjectURL(blob);
          openIframeViewer(att.original_filename, activeBlobUrl, att.data_url);
        } catch {
          openIframeViewer(att.original_filename, att.data_url, att.data_url);
        }
        return;
      }
      const a = document.createElement("a");
      a.href = att.data_url;
      a.download = att.original_filename || "attachment";
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(`파일을 다운로드합니다: ${att.original_filename}`);
      return;
    }

    // 요구사항 #18: 엑셀·파워포인트는 다운로드 없이 로컬 프로그램 직접 실행
    if (NATIVE_EXTS.has(ext)) {
      try {
        const res = await api.openAttachmentNative(att.id);
        if (res.opened_native) {
          showToast(`로컬 프로그램으로 열었습니다: ${att.original_filename}`);
        } else if (res.fallback_url) {
          showToast("원격 접속 환경이므로 파일을 다운로드합니다.");
          window.open(res.fallback_url, "_blank");
        }
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const fileUrl = `/api/attachments/${att.id}/file`;
    // 요구사항 #16: PNG/JPEG/PDF 등은 크기 조절 가능한 내장 뷰어로 열기
    if (IMAGE_EXTS.has(ext)) {
      openImageViewer(att.original_filename, fileUrl, `${fileUrl}?download=1`);
      return;
    }
    if (ext === "pdf" || ext === "txt") {
      openIframeViewer(att.original_filename, fileUrl, `${fileUrl}?download=1`);
      return;
    }

    // 기타 파일도 먼저 네이티브 실행 시도
    try {
      const res = await api.openAttachmentNative(att.id);
      if (res.opened_native) {
        showToast(`프로그램으로 열었습니다: ${att.original_filename}`);
      } else {
        openIframeViewer(att.original_filename, fileUrl, `${fileUrl}?download=1`);
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  function applyViewerZoom(scale) {
    viewerScale = Math.min(4, Math.max(0.2, scale));
    viewerZoomLabel.textContent = `${Math.round(viewerScale * 100)}%`;
    if (viewerImgEl) {
      viewerImgEl.style.transform = `scale(${viewerScale})`;
    }
  }

  function clampViewerToViewport() {
    const maxW = Math.max(300, window.innerWidth - 16);
    const maxH = Math.max(240, window.innerHeight - 64);
    const curW = Math.min(maxW, parseInt(viewer.style.width, 10) || 680);
    const curH = Math.min(maxH, parseInt(viewer.style.height, 10) || 520);
    viewer.style.width = `${curW}px`;
    viewer.style.height = `${curH}px`;
    const left = Math.max(8, Math.min(window.innerWidth - curW - 8, parseInt(viewer.style.left, 10) || 16));
    const top = Math.max(52, Math.min(window.innerHeight - curH - 8, parseInt(viewer.style.top, 10) || 60));
    viewer.style.left = `${left}px`;
    viewer.style.top = `${top}px`;
  }

  function openImageViewer(title, url, downloadUrl = url) {
    clampViewerToViewport();
    viewerTitle.textContent = title;
    viewerDownload.href = downloadUrl;
    viewerDownload.setAttribute("download", title);
    viewerBody.innerHTML = "";
    const img = document.createElement("img");
    img.src = url;
    img.alt = title;
    viewerImgEl = img;
    viewerBody.appendChild(img);
    applyViewerZoom(1);
    viewer.classList.remove("hidden");
  }

  function openIframeViewer(title, url, downloadUrl = url) {
    clampViewerToViewport();
    viewerTitle.textContent = title;
    viewerDownload.href = downloadUrl;
    viewerDownload.setAttribute("download", title);
    viewerBody.innerHTML = "";
    viewerImgEl = null;
    const frame = document.createElement("iframe");
    frame.src = url;
    viewerBody.appendChild(frame);
    applyViewerZoom(1);
    viewer.classList.remove("hidden");
  }

  document.getElementById("viewer-zoom-in").addEventListener("click", () => {
    applyViewerZoom(viewerScale + 0.2);
  });
  document.getElementById("viewer-zoom-out").addEventListener("click", () => {
    applyViewerZoom(viewerScale - 0.2);
  });
  document.getElementById("viewer-zoom-reset").addEventListener("click", () => {
    applyViewerZoom(1);
  });
  document.getElementById("viewer-close").addEventListener("click", () => {
    viewer.classList.add("hidden");
    viewerBody.innerHTML = "";
    viewerImgEl = null;
    revokeActiveBlobUrl();
  });

  viewer.addEventListener("mousedown", (e) => e.stopPropagation());
  viewer.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });

  function getClientXY(ev) {
    const pt = ev.touches?.[0] || ev.changedTouches?.[0] || ev;
    return { x: pt.clientX, y: pt.clientY };
  }

  // 뷰어 창 드래그 이동 (마우스 + 터치)
  function startViewerDrag(e) {
    if (e.target.closest(".viewer-actions")) return;
    e.preventDefault();
    const { x: startX, y: startY } = getClientXY(e);
    const startLeft = viewer.offsetLeft;
    const startTop = viewer.offsetTop;

    function onMove(ev) {
      const { x, y } = getClientXY(ev);
      const nl = Math.max(0, Math.min(window.innerWidth - 120, startLeft + (x - startX)));
      const nt = Math.max(46, Math.min(window.innerHeight - 60, startTop + (y - startY)));
      viewer.style.left = `${nl}px`;
      viewer.style.top = `${nt}px`;
    }
    function onUp() {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onUp);
  }
  viewerHeader.addEventListener("mousedown", startViewerDrag);
  viewerHeader.addEventListener("touchstart", startViewerDrag, { passive: false });

  // 뷰어 창 크기 조절 (요구사항 #16, 마우스 + 터치)
  function startViewerResize(e) {
    e.preventDefault();
    e.stopPropagation();
    const { x: startX, y: startY } = getClientXY(e);
    const startW = viewer.offsetWidth;
    const startH = viewer.offsetHeight;

    function onMove(ev) {
      const { x, y } = getClientXY(ev);
      const nw = Math.max(280, Math.min(window.innerWidth - viewer.offsetLeft - 8, startW + (x - startX)));
      const nh = Math.max(220, Math.min(window.innerHeight - viewer.offsetTop - 8, startH + (y - startY)));
      viewer.style.width = `${nw}px`;
      viewer.style.height = `${nh}px`;
    }
    function onUp() {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onUp);
  }
  viewerResizeHandle.addEventListener("mousedown", startViewerResize);
  viewerResizeHandle.addEventListener("touchstart", startViewerResize, { passive: false });

  function requestAttach(nodeId) {
    if (isReadOnly()) {
      showToast("읽기 전용(뷰어) 권한입니다.");
      return;
    }
    pendingAttachNodeId = nodeId;
    fileInput.value = "";
    fileInput.click();
  }

  async function uploadFilesToNode(nodeId, files) {
    if (isReadOnly()) {
      showToast("읽기 전용(뷰어) 권한입니다.");
      return;
    }
    if (onEnsureSaved) await onEnsureSaved();
    for (const file of files) {
      await api.uploadAttachment(nodeId, file);
    }
    showToast(`${files.length}개 파일을 첨부했습니다.`);
    await onRefresh();
  }

  fileInput.addEventListener("change", async () => {
    if (!pendingAttachNodeId || !fileInput.files?.length) return;
    try {
      await uploadFilesToNode(pendingAttachNodeId, Array.from(fileInput.files));
    } catch (err) {
      showToast(err.message);
    } finally {
      pendingAttachNodeId = null;
    }
  });

  function requestInlineImage(nodeId) {
    if (isReadOnly()) {
      showToast("읽기 전용(뷰어) 권한입니다.");
      return;
    }
    pendingInlineImageNodeId = nodeId;
    inlineImageInput.value = "";
    inlineImageInput.click();
  }

  async function compressImageIfNeeded(file) {
    if (!file || !file.type?.startsWith("image/")) return file;
    if (file.type === "image/gif" || file.type === "image/svg+xml") return file;
    if (file.size <= 1.2 * 1024 * 1024) return file;

    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const maxSide = 1600;
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return file;
      const ratio = Math.min(1, maxSide / Math.max(w, h));
      const targetW = Math.max(1, Math.round(w * ratio));
      const targetH = Math.max(1, Math.round(h * ratio));

      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, targetW, targetH);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.84));
      if (!blob || blob.size >= file.size) return file;
      const baseName = (file.name || "photo").replace(/\.[^.]+$/, "");
      return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
    } catch {
      return file;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function uploadInlineImagesToNode(nodeId, files) {
    if (isReadOnly()) {
      showToast("읽기 전용(뷰어) 권한입니다.");
      return;
    }
    if (onEnsureSaved) await onEnsureSaved();
    for (const file of files) {
      const compressed = await compressImageIfNeeded(file);
      await api.uploadInlineImage(nodeId, compressed);
    }
    showToast(`글상자 하단에 사진 ${files.length}개를 추가했습니다.`);
    await onRefresh();
  }

  inlineImageInput.addEventListener("change", async () => {
    if (!pendingInlineImageNodeId || !inlineImageInput.files?.length) return;
    try {
      await uploadInlineImagesToNode(pendingInlineImageNodeId, Array.from(inlineImageInput.files));
    } catch (err) {
      showToast(err.message);
    } finally {
      pendingInlineImageNodeId = null;
    }
  });

  function startInlineImageResize(nodeId, imgItem, imgEl, downEvent) {
    if (isReadOnly()) return;
    const { x: startX } = getClientXY(downEvent);
    const startW = imgEl.offsetWidth || imgItem.width || 240;
    let latestW = startW;

    function onMove(ev) {
      const { x } = getClientXY(ev);
      latestW = Math.max(60, Math.min(900, Math.round(startW + (x - startX))));
      imgEl.style.width = `${latestW}px`;
    }
    async function onUp() {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
      if (latestW !== startW) {
        if (onResizeInlineImage) {
          onResizeInlineImage(nodeId, imgItem.id, latestW);
          return;
        }
        try {
          await api.resizeInlineImage(nodeId, imgItem.id, latestW);
          await onRefresh();
        } catch (err) {
          showToast(err.message);
        }
      }
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onUp);
  }

  return {
    showTooltip,
    scheduleHideTooltip,
    openAttachment,
    openImageViewer,
    requestAttach,
    requestInlineImage,
    uploadFilesToNode,
    uploadInlineImagesToNode,
    compressImageIfNeeded,
    startInlineImageResize,
  };
}
