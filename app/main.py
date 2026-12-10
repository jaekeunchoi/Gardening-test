from __future__ import annotations

import hashlib
import hmac
import mimetypes
import os
import re
import socket
import sys
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional
from urllib.parse import quote

from fastapi import (
    Body,
    FastAPI,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from app import database as db
from app.models import (
    AuthLoginRequest,
    BatchCollapseUpdate,
    BatchDeleteRequest,
    BatchStyleUpdate,
    InlineImageResize,
    InviteCreate,
    InviteUpdate,
    MapCreate,
    MapSnapshotRequest,
    NodeCreate,
    NodeMoveRequest,
    NodeUpdate,
)
from app.seed import ensure_seed_data


BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

NATIVE_OFFICE_EXTENSIONS = {".xls", ".xlsx", ".xlsm", ".xlsb", ".ppt", ".pptx", ".ppsx", ".doc", ".docx", ".csv"}
MAX_UPLOAD_BYTES = 10 * 1024 * 1024


def get_lan_ip() -> str:
    if db.is_vercel_env():
        return "127.0.0.1"
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.3)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


_ready_db_identity: Optional[str] = None


def _ensure_ready() -> None:
    global _ready_db_identity
    identity = db.get_db_identity()
    if _ready_db_identity == identity:
        return
    db.init_db()
    ensure_seed_data()
    _ready_db_identity = identity


def _build_base_urls(request: Request) -> tuple[str, str]:
    if db.is_vercel_env():
        origin = str(request.base_url).rstrip("/")
        return origin, origin
    port = request.url.port or 8010
    lan_ip = get_lan_ip()
    return f"http://{lan_ip}:{port}", f"http://localhost:{port}"


def sanitize_filename(filename: str) -> str:
    name = Path(filename or "file").name
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip()
    return name or "file"


def is_local_client(request: Request) -> bool:
    host = request.client.host if request.client else ""
    return host in {"127.0.0.1", "::1", "localhost"}


def require_write_permission(
    map_id: str,
    x_invite_token: Optional[str] = None,
    invite_query: Optional[str] = None,
) -> None:
    token = (x_invite_token or invite_query or "").strip()
    if not token:
        return
    inv = db.get_invite(token)
    if inv is None or inv["map_id"] != map_id or not inv["active"]:
        raise HTTPException(status_code=403, detail="유효하지 않거나 만료된 초대 링크입니다.")
    if inv["role"] != "editor":
        raise HTTPException(status_code=403, detail="읽기 전용(뷰어) 권한이므로 수정할 수 없습니다.")


class ConnectionManager:
    def __init__(self) -> None:
        self.rooms: dict[str, dict[str, dict]] = {}

    async def connect(
        self,
        map_id: str,
        client_id: str,
        websocket: WebSocket,
        name: str,
        role: str,
        color: str,
    ) -> None:
        await websocket.accept()
        room = self.rooms.setdefault(map_id, {})
        room[client_id] = {
            "ws": websocket,
            "client_id": client_id,
            "name": name,
            "role": role,
            "color": color,
        }
        await self.broadcast_presence(map_id)

    def disconnect(self, map_id: str, client_id: str) -> None:
        room = self.rooms.get(map_id)
        if not room:
            return
        room.pop(client_id, None)
        if not room:
            self.rooms.pop(map_id, None)

    def get_users(self, map_id: str) -> list[dict]:
        room = self.rooms.get(map_id, {})
        return [
            {
                "client_id": info["client_id"],
                "name": info["name"],
                "role": info["role"],
                "color": info["color"],
            }
            for info in room.values()
        ]

    async def broadcast_presence(self, map_id: str) -> None:
        await self.broadcast(
            map_id,
            {"type": "presence", "users": self.get_users(map_id)},
        )

    async def broadcast(
        self, map_id: str, message: dict, exclude_client: Optional[str] = None
    ) -> None:
        room = self.rooms.get(map_id, {})
        dead: list[str] = []
        for cid, info in list(room.items()):
            if exclude_client and cid == exclude_client:
                continue
            try:
                await info["ws"].send_json(message)
            except Exception:
                dead.append(cid)
        for cid in dead:
            room.pop(cid, None)


manager = ConnectionManager()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if not db.is_postgres_enabled():
        _ensure_ready()
    yield


app = FastAPI(title="ThinkWise 스타일 텃밭관리 마인드맵", lifespan=lifespan)

AUTH_COOKIE_NAME = "mindmap_auth"
AUTH_COOKIE_MAX_AGE = 60 * 60 * 24 * 365
PUBLIC_API_PATHS = {"/api/health", "/api/auth/status", "/api/auth/login", "/api/auth/logout"}


def get_app_password() -> str:
    val = os.environ.get("APP_PASSWORD", "").strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in {"'", '"'}:
        val = val[1:-1].strip()
    return val


def _expected_auth_token(password: str) -> str:
    return hmac.new(
        password.encode("utf-8"),
        b"gardening-mindmap-auth-v1",
        hashlib.sha256,
    ).hexdigest()


def _is_valid_auth_cookie(cookie_val: Optional[str]) -> bool:
    pw = get_app_password()
    if not pw:
        return True
    if not cookie_val:
        return False
    return hmac.compare_digest(cookie_val, _expected_auth_token(pw))


def is_request_authenticated(request: Request) -> bool:
    return _is_valid_auth_cookie(request.cookies.get(AUTH_COOKIE_NAME))


def is_ws_authenticated(websocket: WebSocket) -> bool:
    return _is_valid_auth_cookie(websocket.cookies.get(AUTH_COOKIE_NAME))


@app.middleware("http")
async def app_password_middleware(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path not in PUBLIC_API_PATHS:
        if not is_request_authenticated(request):
            return JSONResponse(
                status_code=401,
                content={"detail": "비밀번호 인증이 필요합니다."},
            )
    return await call_next(request)

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/health")
async def health() -> dict:
    _ensure_ready()
    return {
        "ok": True,
        "database": "postgres" if db.is_postgres_enabled() else "sqlite",
        "auth_required": bool(get_app_password()),
        "is_vercel": db.is_vercel_env(),
        "supports_websocket": not db.is_vercel_env(),
    }


@app.get("/api/auth/status")
async def api_auth_status(request: Request) -> dict:
    return {
        "auth_required": bool(get_app_password()),
        "authenticated": is_request_authenticated(request),
    }


@app.post("/api/auth/login")
async def api_auth_login(
    payload: AuthLoginRequest,
    request: Request,
    response: Response,
) -> dict:
    pw = get_app_password()
    if pw:
        if not hmac.compare_digest(payload.password, pw):
            raise HTTPException(status_code=401, detail="비밀번호가 올바르지 않습니다.")
        is_https = (
            request.url.scheme == "https"
            or "https" in request.headers.get("x-forwarded-proto", "").lower()
        )
        response.set_cookie(
            key=AUTH_COOKIE_NAME,
            value=_expected_auth_token(pw),
            max_age=AUTH_COOKIE_MAX_AGE,
            httponly=True,
            samesite="lax",
            secure=is_https,
            path="/",
        )
    return {"authenticated": True}


@app.post("/api/auth/logout")
async def api_auth_logout(response: Response) -> dict:
    response.delete_cookie(key=AUTH_COOKIE_NAME, path="/")
    return {"authenticated": False}


@app.get("/api/maps")
async def api_list_maps() -> dict:
    _ensure_ready()
    return {"maps": db.list_maps()}


@app.post("/api/maps")
async def api_create_map(payload: MapCreate) -> dict:
    _ensure_ready()
    created = db.create_map_with_root(payload.title.strip() or "새 텃밭 마인드맵")
    return {"map": created}


@app.post("/api/maps/import")
async def api_import_map(payload: dict = Body(...)) -> dict:
    _ensure_ready()
    try:
        imported = db.import_map_bundle(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"map": imported}


@app.delete("/api/maps/{map_id}")
async def api_delete_map(map_id: str) -> dict:
    _ensure_ready()
    if len(db.list_maps()) <= 1:
        raise HTTPException(status_code=400, detail="최소 1개의 마인드맵은 유지되어야 합니다.")
    if not db.delete_map(map_id):
        raise HTTPException(status_code=404, detail="마인드맵을 찾을 수 없습니다.")
    return {"deleted": True}


@app.get("/api/maps/{map_id}/export")
async def api_export_map(map_id: str) -> dict:
    _ensure_ready()
    bundle = db.export_map_bundle(map_id)
    if bundle is None:
        raise HTTPException(status_code=404, detail="마인드맵을 찾을 수 없습니다.")
    return bundle


@app.put("/api/maps/{map_id}/snapshot")
async def api_save_map_snapshot(
    map_id: str,
    payload: MapSnapshotRequest,
    request: Request,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    _ensure_ready()
    require_write_permission(map_id, x_invite_token)
    try:
        saved = db.sync_map_snapshot(
            map_id=map_id,
            title=payload.title,
            nodes=[n.model_dump() for n in payload.nodes],
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if saved is None:
        raise HTTPException(status_code=404, detail="마인드맵을 찾을 수 없습니다.")

    lan_base_url, local_base_url = _build_base_urls(request)
    saved["role"] = "owner"
    saved["is_vercel"] = db.is_vercel_env()
    saved["supports_websocket"] = not db.is_vercel_env()
    saved["lan_base_url"] = lan_base_url
    saved["local_base_url"] = local_base_url

    await manager.broadcast(
        map_id,
        {"type": "sync", "reason": "map_saved"},
        exclude_client=x_client_id,
    )
    return {"map": saved}


@app.get("/api/maps/{map_id}")
async def api_get_map(
    map_id: str,
    request: Request,
    invite: Optional[str] = Query(default=None),
    x_invite_token: Optional[str] = Header(default=None),
) -> dict:
    _ensure_ready()
    data = db.get_map_detail(map_id)
    if data is None:
        raise HTTPException(status_code=404, detail="마인드맵을 찾을 수 없습니다.")

    token = (x_invite_token or invite or "").strip()
    role = "owner"
    if token:
        inv = db.get_invite(token)
        if inv is None or inv["map_id"] != map_id or not inv["active"]:
            raise HTTPException(status_code=403, detail="유효하지 않거나 비활성화된 초대입니다.")
        role = inv["role"]

    lan_base_url, local_base_url = _build_base_urls(request)
    data["role"] = role
    data["is_vercel"] = db.is_vercel_env()
    data["supports_websocket"] = not db.is_vercel_env()
    data["lan_base_url"] = lan_base_url
    data["local_base_url"] = local_base_url
    return data


@app.post("/api/maps/{map_id}/nodes")
async def api_create_node(
    map_id: str,
    payload: NodeCreate,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    require_write_permission(map_id, x_invite_token)
    node = db.create_node(
        map_id=map_id,
        parent_id=payload.parent_id,
        text=payload.text,
        order_index=payload.order_index,
        collapsed=payload.collapsed,
        style=payload.style,
    )
    if node is None:
        raise HTTPException(status_code=404, detail="맵 또는 부모 노드를 찾을 수 없습니다.")
    await manager.broadcast(
        map_id,
        {"type": "sync", "reason": "node_created", "node_id": node["id"]},
        exclude_client=x_client_id,
    )
    return {"node": node}


@app.patch("/api/nodes/{node_id}")
async def api_update_node(
    node_id: str,
    payload: NodeUpdate,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    existing = db.get_node(node_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(existing["map_id"], x_invite_token)

    patch = payload.model_dump(exclude_unset=True)
    updated = db.update_node(node_id, patch)
    await manager.broadcast(
        existing["map_id"],
        {"type": "sync", "reason": "node_updated", "node_id": node_id},
        exclude_client=x_client_id,
    )
    return {"node": updated}


@app.post("/api/nodes/{node_id}/move")
async def api_move_node(
    node_id: str,
    payload: NodeMoveRequest,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    existing = db.get_node(node_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(existing["map_id"], x_invite_token)
    try:
        moved = db.move_node(node_id, payload.target_id, payload.direction)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await manager.broadcast(
        existing["map_id"],
        {"type": "sync", "reason": "node_moved", "node_id": node_id},
        exclude_client=x_client_id,
    )
    return {"node": moved}


@app.post("/api/nodes/batch-style")
async def api_batch_style(
    payload: BatchStyleUpdate,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    if not payload.node_ids:
        return {"nodes": []}
    first = db.get_node(payload.node_ids[0])
    if first is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(first["map_id"], x_invite_token)
    updated = db.batch_update_style(payload.node_ids, payload.style_patch)
    await manager.broadcast(
        first["map_id"],
        {"type": "sync", "reason": "batch_style"},
        exclude_client=x_client_id,
    )
    return {"nodes": updated}


@app.post("/api/nodes/batch-collapse")
async def api_batch_collapse(
    payload: BatchCollapseUpdate,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    if not payload.items:
        return {"updated": 0}
    first = db.get_node(payload.items[0].id)
    if first is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(first["map_id"], x_invite_token)
    map_ids = db.batch_update_collapse([item.model_dump() for item in payload.items])
    for mid in map_ids:
        await manager.broadcast(
            mid,
            {"type": "sync", "reason": "batch_collapse"},
            exclude_client=x_client_id,
        )
    return {"updated": len(payload.items)}


@app.delete("/api/nodes/{node_id}")
async def api_delete_node(
    node_id: str,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    existing = db.get_node(node_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    if existing["parent_id"] is None:
        raise HTTPException(status_code=400, detail="최상위 루트 노드는 삭제할 수 없습니다.")
    require_write_permission(existing["map_id"], x_invite_token)

    result = db.delete_nodes_subtree([node_id])
    if result is None:
        raise HTTPException(status_code=400, detail="노드를 삭제할 수 없습니다.")
    await manager.broadcast(
        existing["map_id"],
        {"type": "sync", "reason": "node_deleted", "deleted_ids": result["deleted_ids"]},
        exclude_client=x_client_id,
    )
    return result


@app.post("/api/nodes/batch-delete")
async def api_batch_delete(
    payload: BatchDeleteRequest,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    if not payload.node_ids:
        return {"deleted_ids": []}
    first = None
    for nid in payload.node_ids:
        n = db.get_node(nid)
        if n is not None:
            first = n
            break
    if first is None:
        return {"deleted_ids": []}
    require_write_permission(first["map_id"], x_invite_token)
    result = db.delete_nodes_subtree(payload.node_ids)
    if result is None:
        raise HTTPException(status_code=400, detail="삭제 가능한 노드가 없습니다.")
    await manager.broadcast(
        first["map_id"],
        {"type": "sync", "reason": "batch_delete", "deleted_ids": result["deleted_ids"]},
        exclude_client=x_client_id,
    )
    return result


@app.post("/api/nodes/{node_id}/attachments")
async def api_upload_attachment(
    node_id: str,
    file: UploadFile = File(...),
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    node = db.get_node(node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(node["map_id"], x_invite_token)

    safe_name = sanitize_filename(file.filename or "attachment")
    stored_name = f"{uuid.uuid4().hex}_{safe_name}"
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="파일 크기는 최대 10MB까지 업로드할 수 있습니다.")

    mime_type = file.content_type or mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    db.save_stored_file(
        file_id=stored_name,
        map_id=node["map_id"],
        node_id=node_id,
        kind="attachment",
        filename=stored_name,
        mime_type=mime_type,
        data=content,
    )
    db.ensure_dirs()
    dest = db.get_attachments_dir() / stored_name
    dest.write_bytes(content)

    att = db.add_attachment(
        node_id=node_id,
        map_id=node["map_id"],
        original_filename=safe_name,
        stored_filename=stored_name,
        mime_type=mime_type,
        size=len(content),
    )
    await manager.broadcast(
        node["map_id"],
        {"type": "sync", "reason": "attachment_added", "node_id": node_id},
        exclude_client=x_client_id,
    )
    return {"attachment": att}


def _resolve_attachment_path(record: dict) -> Path:
    base_dir = db.get_attachments_dir().resolve()
    target = (base_dir / record["stored_filename"]).resolve()
    if not target.is_relative_to(base_dir):
        raise HTTPException(status_code=400, detail="잘못된 파일 경로입니다.")
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="첨부파일이 디스크에 존재하지 않습니다.")
    return target


@app.get("/api/attachments/{att_id}/file")
async def api_get_attachment_file(
    att_id: str,
    download: int = Query(default=0),
) -> Response:
    record = db.get_attachment_record(att_id)
    if record is None:
        raise HTTPException(status_code=404, detail="첨부파일을 찾을 수 없습니다.")
    disposition = "attachment" if download else "inline"
    encoded = quote(record["original_filename"])
    headers = {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{encoded}",
    }
    blob = db.get_stored_file(record["stored_filename"])
    if blob is not None:
        return Response(
            content=blob["data"],
            media_type=record["mime_type"] or blob["mime_type"] or "application/octet-stream",
            headers=headers,
        )
    target = _resolve_attachment_path(record)
    return FileResponse(
        path=str(target),
        media_type=record["mime_type"] or "application/octet-stream",
        headers=headers,
    )


@app.post("/api/attachments/{att_id}/open-native")
async def api_open_attachment_native(att_id: str, request: Request) -> dict:
    record = db.get_attachment_record(att_id)
    if record is None:
        raise HTTPException(status_code=404, detail="첨부파일을 찾을 수 없습니다.")

    if sys.platform == "win32" and is_local_client(request):
        base_dir = db.get_attachments_dir().resolve()
        target = (base_dir / record["stored_filename"]).resolve()
        if not target.is_relative_to(base_dir):
            raise HTTPException(status_code=400, detail="잘못된 파일 경로입니다.")
        if not target.exists():
            blob = db.get_stored_file(record["stored_filename"])
            if blob is not None:
                db.ensure_dirs()
                target.write_bytes(blob["data"])
        if not target.exists() or not target.is_file():
            raise HTTPException(status_code=404, detail="첨부파일을 찾을 수 없습니다.")
        try:
            os.startfile(str(target))  # type: ignore[attr-defined]
            return {
                "opened_native": True,
                "filename": record["original_filename"],
            }
        except OSError as exc:
            raise HTTPException(
                status_code=500,
                detail=f"로컬 프로그램으로 파일을 열지 못했습니다: {exc}",
            ) from exc

    if not db.stored_file_exists(record["stored_filename"]):
        _resolve_attachment_path(record)

    return {
        "opened_native": False,
        "filename": record["original_filename"],
        "fallback_url": f"/api/attachments/{att_id}/file?download=1",
    }


@app.delete("/api/attachments/{att_id}")
async def api_delete_attachment(
    att_id: str,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    record = db.get_attachment_record(att_id)
    if record is None:
        raise HTTPException(status_code=404, detail="첨부파일을 찾을 수 없습니다.")
    require_write_permission(record["map_id"], x_invite_token)
    db.delete_attachment(att_id)
    await manager.broadcast(
        record["map_id"],
        {"type": "sync", "reason": "attachment_deleted", "node_id": record["node_id"]},
        exclude_client=x_client_id,
    )
    return {"deleted": True}


@app.post("/api/nodes/{node_id}/inline-images")
async def api_upload_inline_image(
    node_id: str,
    file: UploadFile = File(...),
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    node = db.get_node(node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(node["map_id"], x_invite_token)

    orig = sanitize_filename(file.filename or "clipboard.png")
    ext = Path(orig).suffix.lower()
    if ext not in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}:
        ext = ".png"
    img_id = uuid.uuid4().hex[:12]
    stored_name = f"{img_id}{ext}"
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="파일 크기는 최대 10MB까지 업로드할 수 있습니다.")

    mime_type = file.content_type or mimetypes.guess_type(stored_name)[0] or "image/png"
    db.save_stored_file(
        file_id=stored_name,
        map_id=node["map_id"],
        node_id=node_id,
        kind="inline_image",
        filename=stored_name,
        mime_type=mime_type,
        data=content,
    )
    db.ensure_dirs()
    dest = db.get_images_dir() / stored_name
    dest.write_bytes(content)

    item = {
        "id": img_id,
        "url": f"/api/images/{stored_name}",
        "width": 240,
        "filename": stored_name,
    }
    res = db.add_inline_image(node_id, item)
    await manager.broadcast(
        node["map_id"],
        {"type": "sync", "reason": "inline_image_added", "node_id": node_id},
        exclude_client=x_client_id,
    )
    return {"image": item, "inline_images": res["inline_images"] if res else []}


@app.get("/api/images/{filename}")
async def api_get_inline_image(filename: str) -> Response:
    safe_name = Path(filename).name
    blob = db.get_stored_file(safe_name)
    if blob is not None:
        mime = blob["mime_type"] or mimetypes.guess_type(safe_name)[0] or "image/png"
        return Response(
            content=blob["data"],
            media_type=mime,
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )
    base_dir = db.get_images_dir().resolve()
    target = (base_dir / safe_name).resolve()
    if not target.is_relative_to(base_dir) or not target.exists():
        raise HTTPException(status_code=404, detail="이미지를 찾을 수 없습니다.")
    mime = mimetypes.guess_type(str(target))[0] or "image/png"
    return FileResponse(str(target), media_type=mime)


@app.patch("/api/nodes/{node_id}/inline-images/{img_id}")
async def api_resize_inline_image(
    node_id: str,
    img_id: str,
    payload: InlineImageResize,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    node = db.get_node(node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(node["map_id"], x_invite_token)
    res = db.resize_inline_image(node_id, img_id, payload.width)
    if res is None:
        raise HTTPException(status_code=404, detail="이미지를 찾을 수 없습니다.")
    await manager.broadcast(
        node["map_id"],
        {"type": "sync", "reason": "inline_image_resized", "node_id": node_id},
        exclude_client=x_client_id,
    )
    return res


@app.delete("/api/nodes/{node_id}/inline-images/{img_id}")
async def api_delete_inline_image(
    node_id: str,
    img_id: str,
    x_invite_token: Optional[str] = Header(default=None),
    x_client_id: Optional[str] = Header(default=None),
) -> dict:
    node = db.get_node(node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="노드를 찾을 수 없습니다.")
    require_write_permission(node["map_id"], x_invite_token)
    res = db.delete_inline_image(node_id, img_id)
    if res is None:
        raise HTTPException(status_code=404, detail="이미지를 찾을 수 없습니다.")
    await manager.broadcast(
        node["map_id"],
        {"type": "sync", "reason": "inline_image_deleted", "node_id": node_id},
        exclude_client=x_client_id,
    )
    return res


@app.post("/api/maps/{map_id}/invites")
async def api_create_invite(
    map_id: str,
    payload: InviteCreate,
    request: Request,
    x_invite_token: Optional[str] = Header(default=None),
) -> dict:
    require_write_permission(map_id, x_invite_token)
    inv = db.create_invite(
        map_id=map_id,
        created_by=payload.created_by.strip() or "작성자",
        role=payload.role,
        label=payload.label.strip(),
    )
    if inv is None:
        raise HTTPException(status_code=404, detail="마인드맵을 찾을 수 없습니다.")
    lan_base_url, local_base_url = _build_base_urls(request)
    return {
        "invite": inv,
        "local_url": f"{local_base_url}/?map={map_id}&invite={inv['token']}",
        "lan_url": f"{lan_base_url}/?map={map_id}&invite={inv['token']}",
    }


@app.get("/api/maps/{map_id}/invites")
async def api_list_invites(map_id: str) -> dict:
    return {"invites": db.list_invites(map_id)}


@app.patch("/api/invites/{token}")
async def api_update_invite(
    token: str,
    payload: InviteUpdate,
    x_invite_token: Optional[str] = Header(default=None),
) -> dict:
    inv = db.get_invite(token)
    if inv is None:
        raise HTTPException(status_code=404, detail="초대를 찾을 수 없습니다.")
    require_write_permission(inv["map_id"], x_invite_token)
    updated = db.update_invite(token, payload.model_dump(exclude_unset=True))
    return {"invite": updated}


@app.get("/api/invites/{token}/verify")
async def api_verify_invite(token: str) -> dict:
    inv = db.get_invite(token)
    if inv is None or not inv["active"]:
        raise HTTPException(status_code=404, detail="유효하지 않거나 만료된 초대입니다.")
    return {"invite": inv}


@app.websocket("/ws/{map_id}")
async def websocket_endpoint(
    websocket: WebSocket,
    map_id: str,
    client_id: str = Query(default=""),
    name: str = Query(default="사용자"),
    color: str = Query(default="#2563EB"),
    invite: Optional[str] = Query(default=None),
) -> None:
    if not is_ws_authenticated(websocket):
        await websocket.close(code=4401)
        return
    cid = client_id or uuid.uuid4().hex[:8]
    role = "owner"
    if invite:
        inv = db.get_invite(invite)
        if inv is None or inv["map_id"] != map_id or not inv["active"]:
            await websocket.close(code=4003)
            return
        role = inv["role"]

    await manager.connect(map_id, cid, websocket, name=name[:24], role=role, color=color)
    try:
        while True:
            data = await websocket.receive_json()
            if isinstance(data, dict) and data.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        manager.disconnect(map_id, cid)
        await manager.broadcast_presence(map_id)
    except Exception:
        manager.disconnect(map_id, cid)
        await manager.broadcast_presence(map_id)
