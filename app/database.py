from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Mapping, Optional, Sequence

from dotenv import load_dotenv

from app.models import default_style_for_depth


BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env", override=False, interpolate=False)


def get_database_url() -> str:
    val = os.environ.get("DATABASE_URL", "").strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in {"'", '"'}:
        val = val[1:-1].strip()
    return val


def is_postgres_enabled() -> bool:
    return bool(get_database_url())


def _normalize_pg_url(url: str) -> str:
    if url.startswith("postgres://"):
        return "postgresql://" + url[len("postgres://"):]
    return url


def is_vercel_env() -> bool:
    return bool(os.environ.get("VERCEL"))


def get_data_dir() -> Path:
    custom = os.environ.get("MINDMAP_DATA_DIR")
    if custom:
        return Path(custom)
    if is_vercel_env():
        return Path(tempfile.gettempdir()) / "gardening_mindmap_data"
    return BASE_DIR / "data"


def get_db_path() -> Path:
    return get_data_dir() / "mindmap.db"


def get_db_identity() -> str:
    if is_postgres_enabled():
        return f"pg:{get_database_url()}"
    return f"sqlite:{get_db_path()}"


def get_attachments_dir() -> Path:
    return get_data_dir() / "attachments"


def get_images_dir() -> Path:
    return get_data_dir() / "images"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_dirs() -> None:
    get_data_dir().mkdir(parents=True, exist_ok=True)
    get_attachments_dir().mkdir(parents=True, exist_ok=True)
    get_images_dir().mkdir(parents=True, exist_ok=True)


class _DBConn:
    """PostgreSQL(psycopg)과 SQLite(sqlite3)의 쿼리 플레이스홀더를 통일하는 래퍼."""

    def __init__(self, conn: Any, is_postgres: bool) -> None:
        self._conn = conn
        self.is_postgres = is_postgres

    @staticmethod
    def _adapt_sql(sql: str) -> str:
        out: list[str] = []
        in_quote = False
        i = 0
        n = len(sql)
        while i < n:
            ch = sql[i]
            if in_quote:
                out.append(ch)
                if ch == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        out.append("'")
                        i += 2
                        continue
                    in_quote = False
            else:
                if ch == "'":
                    in_quote = True
                    out.append(ch)
                elif ch == "?":
                    out.append("%s")
                elif ch == "%":
                    out.append("%%")
                else:
                    out.append(ch)
            i += 1
        return "".join(out)

    def execute(self, sql: str, params: Sequence[Any] = ()) -> Any:
        if self.is_postgres:
            return self._conn.execute(self._adapt_sql(sql), params if params else None)
        return self._conn.execute(sql, params)


_pg_lock = threading.Lock()
_pg_conn: Any = None
_pg_dsn: Optional[str] = None
_pg_last_used: float = 0.0


@contextmanager
def get_conn() -> Iterator[_DBConn]:
    if is_postgres_enabled():
        global _pg_conn, _pg_dsn, _pg_last_used
        import psycopg
        from psycopg.rows import dict_row

        with _pg_lock:
            dsn = _normalize_pg_url(get_database_url())
            need_connect = (
                _pg_conn is None
                or _pg_conn.closed
                or _pg_conn.broken
                or _pg_dsn != dsn
            )
            if not need_connect and (time.monotonic() - _pg_last_used) > 30.0:
                try:
                    _pg_conn.execute("SELECT 1")
                except Exception:
                    try:
                        _pg_conn.close()
                    except Exception:
                        pass
                    _pg_conn = None
                    need_connect = True

            if need_connect:
                if _pg_conn is not None and not _pg_conn.closed:
                    try:
                        _pg_conn.close()
                    except Exception:
                        pass
                kwargs: dict[str, Any] = {
                    "row_factory": dict_row,
                    "prepare_threshold": None,
                    "connect_timeout": 10,
                }
                if "sslmode=" not in dsn.lower():
                    kwargs["sslmode"] = "require"
                _pg_conn = psycopg.connect(dsn, **kwargs)
                _pg_dsn = dsn

            wrapped = _DBConn(_pg_conn, is_postgres=True)
            try:
                yield wrapped
                _pg_conn.commit()
                _pg_last_used = time.monotonic()
            except Exception:
                if _pg_conn is not None and not _pg_conn.closed:
                    try:
                        _pg_conn.rollback()
                    except Exception:
                        pass
                if _pg_conn is not None and (_pg_conn.closed or _pg_conn.broken):
                    _pg_conn = None
                raise
        return

    ensure_dirs()
    raw_conn = sqlite3.connect(str(get_db_path()), check_same_thread=False)
    raw_conn.row_factory = sqlite3.Row
    raw_conn.execute("PRAGMA foreign_keys = ON")
    wrapped = _DBConn(raw_conn, is_postgres=False)
    try:
        yield wrapped
        raw_conn.commit()
    except Exception:
        raw_conn.rollback()
        raise
    finally:
        raw_conn.close()


def _get_schema_statements(is_postgres: bool) -> tuple[str, ...]:
    blob_type = "BYTEA" if is_postgres else "BLOB"
    return (
        """
        CREATE TABLE IF NOT EXISTS maps (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS nodes (
            id TEXT PRIMARY KEY,
            map_id TEXT NOT NULL,
            parent_id TEXT,
            order_index INTEGER NOT NULL DEFAULT 0,
            text TEXT NOT NULL DEFAULT '',
            collapsed INTEGER NOT NULL DEFAULT 0,
            style_json TEXT NOT NULL,
            inline_images_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_nodes_map_id ON nodes(map_id)",
        "CREATE INDEX IF NOT EXISTS idx_nodes_parent_id ON nodes(parent_id)",
        """
        CREATE TABLE IF NOT EXISTS attachments (
            id TEXT PRIMARY KEY,
            node_id TEXT NOT NULL,
            map_id TEXT NOT NULL,
            original_filename TEXT NOT NULL,
            stored_filename TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE,
            FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_attachments_map_id ON attachments(map_id)",
        "CREATE INDEX IF NOT EXISTS idx_attachments_node_id ON attachments(node_id)",
        """
        CREATE TABLE IF NOT EXISTS invites (
            token TEXT PRIMARY KEY,
            map_id TEXT NOT NULL,
            created_by TEXT NOT NULL,
            role TEXT NOT NULL,
            label TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_invites_map_id ON invites(map_id)",
        f"""
        CREATE TABLE IF NOT EXISTS stored_files (
            id TEXT PRIMARY KEY,
            map_id TEXT NOT NULL,
            node_id TEXT,
            kind TEXT NOT NULL,
            filename TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size INTEGER NOT NULL,
            data {blob_type} NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE,
            FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_stored_files_map_id ON stored_files(map_id)",
        "CREATE INDEX IF NOT EXISTS idx_stored_files_node_id ON stored_files(node_id)",
    )


def init_db() -> None:
    with get_conn() as conn:
        for stmt in _get_schema_statements(conn.is_postgres):
            conn.execute(stmt)


def compute_node_depth(conn: _DBConn, map_id: str, parent_id: Optional[str]) -> int:
    if not parent_id:
        return 1
    depth = 1
    current = parent_id
    visited: set[str] = set()
    while current and current not in visited:
        visited.add(current)
        row = conn.execute(
            "SELECT parent_id FROM nodes WHERE id = ? AND map_id = ?",
            (current, map_id),
        ).fetchone()
        if row is None:
            break
        depth += 1
        current = row["parent_id"]
    return depth


def row_to_attachment(row: Mapping[str, Any]) -> dict:
    return {
        "id": row["id"],
        "node_id": row["node_id"],
        "map_id": row["map_id"],
        "original_filename": row["original_filename"],
        "mime_type": row["mime_type"],
        "size": row["size"],
        "created_at": row["created_at"],
    }


def row_to_node(row: Mapping[str, Any], attachments: Optional[list[dict]] = None) -> dict:
    return {
        "id": row["id"],
        "map_id": row["map_id"],
        "parent_id": row["parent_id"],
        "order_index": row["order_index"],
        "text": row["text"],
        "collapsed": bool(row["collapsed"]),
        "style": json.loads(row["style_json"]),
        "inline_images": json.loads(row["inline_images_json"] or "[]"),
        "attachments": attachments if attachments is not None else [],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_maps() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, title, created_at, updated_at FROM maps ORDER BY created_at ASC"
        ).fetchall()
        return [dict(r) for r in rows]


def get_map_detail(map_id: str) -> Optional[dict]:
    with get_conn() as conn:
        m = conn.execute(
            "SELECT id, title, created_at, updated_at FROM maps WHERE id = ?",
            (map_id,),
        ).fetchone()
        if m is None:
            return None
        att_rows = conn.execute(
            "SELECT * FROM attachments WHERE map_id = ? ORDER BY created_at ASC",
            (map_id,),
        ).fetchall()
        att_by_node: dict[str, list[dict]] = {}
        for ar in att_rows:
            att_by_node.setdefault(ar["node_id"], []).append(row_to_attachment(ar))

        node_rows = conn.execute(
            "SELECT * FROM nodes WHERE map_id = ? ORDER BY order_index ASC, created_at ASC",
            (map_id,),
        ).fetchall()
        nodes = [row_to_node(nr, att_by_node.get(nr["id"], [])) for nr in node_rows]
        return {
            "id": m["id"],
            "title": m["title"],
            "created_at": m["created_at"],
            "updated_at": m["updated_at"],
            "nodes": nodes,
        }


def create_map_with_root(title: str) -> dict:
    map_id = str(uuid.uuid4())
    now = utc_now()
    root_id = str(uuid.uuid4())
    root_style = default_style_for_depth(1)
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO maps (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (map_id, title, now, now),
        )
        conn.execute(
            """
            INSERT INTO nodes (id, map_id, parent_id, order_index, text, collapsed, style_json, inline_images_json, created_at, updated_at)
            VALUES (?, ?, NULL, 0, ?, 0, ?, '[]', ?, ?)
            """,
            (root_id, map_id, title, json.dumps(root_style, ensure_ascii=False), now, now),
        )
    return get_map_detail(map_id)  # type: ignore[return-value]


def delete_map(map_id: str) -> bool:
    with get_conn() as conn:
        att_rows = conn.execute(
            "SELECT stored_filename FROM attachments WHERE map_id = ?", (map_id,)
        ).fetchall()
        node_rows = conn.execute(
            "SELECT inline_images_json FROM nodes WHERE map_id = ?", (map_id,)
        ).fetchall()
        cur = conn.execute("DELETE FROM maps WHERE id = ?", (map_id,))
        if cur.rowcount == 0:
            return False

    for ar in att_rows:
        _safe_unlink(get_attachments_dir() / ar["stored_filename"])
    for nr in node_rows:
        for img in json.loads(nr["inline_images_json"] or "[]"):
            if img.get("filename"):
                _safe_unlink(get_images_dir() / Path(img["filename"]).name)
    return True


def _safe_unlink(path: Path) -> None:
    try:
        if path.exists() and path.is_file():
            path.unlink()
    except OSError:
        pass


def create_node(
    map_id: str,
    parent_id: Optional[str],
    text: str,
    order_index: Optional[int] = None,
    collapsed: bool = False,
    style: Optional[dict] = None,
) -> Optional[dict]:
    node_id = str(uuid.uuid4())
    now = utc_now()
    with get_conn() as conn:
        m = conn.execute("SELECT id FROM maps WHERE id = ?", (map_id,)).fetchone()
        if m is None:
            return None
        if parent_id is not None:
            p = conn.execute(
                "SELECT id FROM nodes WHERE id = ? AND map_id = ?",
                (parent_id, map_id),
            ).fetchone()
            if p is None:
                return None

        depth = compute_node_depth(conn, map_id, parent_id)
        merged_style = default_style_for_depth(depth)
        if style:
            merged_style.update(style)

        if order_index is None:
            if parent_id is None:
                row = conn.execute(
                    "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM nodes WHERE map_id = ? AND parent_id IS NULL",
                    (map_id,),
                ).fetchone()
            else:
                row = conn.execute(
                    "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM nodes WHERE map_id = ? AND parent_id = ?",
                    (map_id, parent_id),
                ).fetchone()
            order_index = int(row["max_idx"]) + 1

        conn.execute(
            """
            INSERT INTO nodes (id, map_id, parent_id, order_index, text, collapsed, style_json, inline_images_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
            """,
            (
                node_id,
                map_id,
                parent_id,
                order_index,
                text,
                1 if collapsed else 0,
                json.dumps(merged_style, ensure_ascii=False),
                now,
                now,
            ),
        )
        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, map_id))
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        return row_to_node(row, [])


def get_node(node_id: str) -> Optional[dict]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if row is None:
            return None
        att_rows = conn.execute(
            "SELECT * FROM attachments WHERE node_id = ? ORDER BY created_at ASC",
            (node_id,),
        ).fetchall()
        return row_to_node(row, [row_to_attachment(a) for a in att_rows])


def update_node(node_id: str, patch: dict) -> Optional[dict]:
    now = utc_now()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if row is None:
            return None

        text = patch["text"] if patch.get("text") is not None else row["text"]
        collapsed = (
            (1 if patch["collapsed"] else 0)
            if patch.get("collapsed") is not None
            else row["collapsed"]
        )
        order_index = (
            patch["order_index"]
            if patch.get("order_index") is not None
            else row["order_index"]
        )
        parent_id = row["parent_id"]
        if "parent_id" in patch and patch["parent_id"] is not None:
            parent_id = patch["parent_id"]

        style = json.loads(row["style_json"])
        if patch.get("style"):
            style.update(patch["style"])

        conn.execute(
            """
            UPDATE nodes
            SET text = ?, collapsed = ?, order_index = ?, parent_id = ?, style_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                text,
                collapsed,
                order_index,
                parent_id,
                json.dumps(style, ensure_ascii=False),
                now,
                node_id,
            ),
        )
        # 루트 노드 텍스트 변경 시 맵 제목도 동기화
        if parent_id is None and patch.get("text") is not None and text.strip():
            conn.execute(
                "UPDATE maps SET title = ?, updated_at = ? WHERE id = ?",
                (text.strip().splitlines()[0][:80], now, row["map_id"]),
            )
        else:
            conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, row["map_id"]))

        updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        att_rows = conn.execute(
            "SELECT * FROM attachments WHERE node_id = ? ORDER BY created_at ASC",
            (node_id,),
        ).fetchall()
        return row_to_node(updated, [row_to_attachment(a) for a in att_rows])


def _get_ordered_children(
    conn: _DBConn, map_id: str, parent_id: Optional[str]
) -> list[str]:
    if parent_id is None:
        rows = conn.execute(
            "SELECT id FROM nodes WHERE map_id = ? AND parent_id IS NULL ORDER BY order_index ASC, created_at ASC",
            (map_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id FROM nodes WHERE map_id = ? AND parent_id = ? ORDER BY order_index ASC, created_at ASC",
            (map_id, parent_id),
        ).fetchall()
    return [r["id"] for r in rows]


def _rewrite_sibling_order(conn: _DBConn, ordered_ids: list[str]) -> None:
    for idx, nid in enumerate(ordered_ids):
        conn.execute("UPDATE nodes SET order_index = ? WHERE id = ?", (idx, nid))


def move_node(node_id: str, target_id: str, direction: str) -> dict:
    """노드를 대상 노드의 상/하/좌/우 위치로 이동한다."""
    now = utc_now()
    with get_conn() as conn:
        node = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        target = conn.execute("SELECT * FROM nodes WHERE id = ?", (target_id,)).fetchone()
        if node is None or target is None:
            raise ValueError("이동할 노드 또는 대상 노드를 찾을 수 없습니다.")
        if node["map_id"] != target["map_id"]:
            raise ValueError("서로 다른 마인드맵 간에는 이동할 수 없습니다.")
        if node_id == target_id:
            raise ValueError("자기 자신의 위치로는 이동할 수 없습니다.")
        if node["parent_id"] is None:
            raise ValueError("최상위 루트 노드는 이동할 수 없습니다.")

        subtree_ids = set(_collect_subtree_ids(conn, [node_id]))
        if target_id in subtree_ids:
            raise ValueError("자신의 하위 노드 위치로는 이동할 수 없습니다.")

        map_id = node["map_id"]
        old_parent_id = node["parent_id"]
        target_depth = compute_node_depth(conn, map_id, target["parent_id"])

        if target_depth == 1:
            if direction in ("right", "bottom"):
                op = "child"
            else:
                raise ValueError("최상위 루트 노드의 바깥쪽으로는 이동할 수 없습니다.")
        elif target_depth == 3:
            op_map = {
                "left": "before",
                "right": "after",
                "bottom": "child",
                "top": "wrap_parent",
            }
            op = op_map[direction]
        else:
            op_map = {
                "top": "before",
                "bottom": "after",
                "right": "child",
                "left": "wrap_parent",
            }
            op = op_map[direction]

        if op in ("before", "after"):
            new_parent_id = target["parent_id"]
            siblings = [
                nid for nid in _get_ordered_children(conn, map_id, new_parent_id) if nid != node_id
            ]
            target_idx = siblings.index(target_id)
            siblings.insert(target_idx if op == "before" else target_idx + 1, node_id)
            conn.execute(
                "UPDATE nodes SET parent_id = ?, updated_at = ? WHERE id = ?",
                (new_parent_id, now, node_id),
            )
            _rewrite_sibling_order(conn, siblings)
            if old_parent_id != new_parent_id:
                _rewrite_sibling_order(conn, _get_ordered_children(conn, map_id, old_parent_id))
        elif op == "child":
            children = [
                nid for nid in _get_ordered_children(conn, map_id, target_id) if nid != node_id
            ]
            children.append(node_id)
            conn.execute(
                "UPDATE nodes SET parent_id = ?, updated_at = ? WHERE id = ?",
                (target_id, now, node_id),
            )
            conn.execute(
                "UPDATE nodes SET collapsed = 0, updated_at = ? WHERE id = ?",
                (now, target_id),
            )
            _rewrite_sibling_order(conn, children)
            if old_parent_id != target_id:
                _rewrite_sibling_order(conn, _get_ordered_children(conn, map_id, old_parent_id))
        else:
            target_parent = target["parent_id"]
            parent_siblings = [
                nid for nid in _get_ordered_children(conn, map_id, target_parent) if nid != node_id
            ]
            target_idx = parent_siblings.index(target_id)
            parent_siblings[target_idx] = node_id

            node_children = [
                nid for nid in _get_ordered_children(conn, map_id, node_id) if nid != target_id
            ]
            node_children.append(target_id)

            conn.execute(
                "UPDATE nodes SET parent_id = ?, collapsed = 0, updated_at = ? WHERE id = ?",
                (target_parent, now, node_id),
            )
            conn.execute(
                "UPDATE nodes SET parent_id = ?, updated_at = ? WHERE id = ?",
                (node_id, now, target_id),
            )
            _rewrite_sibling_order(conn, parent_siblings)
            _rewrite_sibling_order(conn, node_children)
            if old_parent_id != target_parent and old_parent_id != node_id:
                _rewrite_sibling_order(conn, _get_ordered_children(conn, map_id, old_parent_id))

        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, map_id))
        updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        att_rows = conn.execute(
            "SELECT * FROM attachments WHERE node_id = ? ORDER BY created_at ASC",
            (node_id,),
        ).fetchall()
        return row_to_node(updated, [row_to_attachment(a) for a in att_rows])


def batch_update_style(node_ids: list[str], style_patch: dict) -> list[dict]:
    if not node_ids:
        return []
    now = utc_now()
    updated_nodes: list[dict] = []
    map_ids: set[str] = set()
    with get_conn() as conn:
        for nid in node_ids:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (nid,)).fetchone()
            if row is None:
                continue
            style = json.loads(row["style_json"])
            style.update(style_patch)
            conn.execute(
                "UPDATE nodes SET style_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(style, ensure_ascii=False), now, nid),
            )
            map_ids.add(row["map_id"])
            updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (nid,)).fetchone()
            att_rows = conn.execute(
                "SELECT * FROM attachments WHERE node_id = ? ORDER BY created_at ASC",
                (nid,),
            ).fetchall()
            updated_nodes.append(row_to_node(updated, [row_to_attachment(a) for a in att_rows]))
        for mid in map_ids:
            conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, mid))
    return updated_nodes


def batch_update_collapse(items: list[dict]) -> list[str]:
    if not items:
        return []
    now = utc_now()
    map_ids: set[str] = set()
    with get_conn() as conn:
        for item in items:
            row = conn.execute("SELECT map_id FROM nodes WHERE id = ?", (item["id"],)).fetchone()
            if row is None:
                continue
            conn.execute(
                "UPDATE nodes SET collapsed = ?, updated_at = ? WHERE id = ?",
                (1 if item["collapsed"] else 0, now, item["id"]),
            )
            map_ids.add(row["map_id"])
        for mid in map_ids:
            conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, mid))
    return list(map_ids)


def _collect_subtree_ids(conn: _DBConn, root_ids: list[str]) -> list[str]:
    to_delete: list[str] = []
    seen: set[str] = set()
    queue = list(root_ids)
    while queue:
        nid = queue.pop(0)
        if nid in seen:
            continue
        seen.add(nid)
        to_delete.append(nid)
        children = conn.execute(
            "SELECT id FROM nodes WHERE parent_id = ?", (nid,)
        ).fetchall()
        for ch in children:
            queue.append(ch["id"])
    return to_delete


def delete_nodes_subtree(node_ids: list[str]) -> Optional[dict]:
    if not node_ids:
        return None
    now = utc_now()
    att_files: list[str] = []
    img_files: list[str] = []
    map_id: Optional[str] = None

    with get_conn() as conn:
        valid_roots: list[str] = []
        for nid in node_ids:
            row = conn.execute(
                "SELECT id, map_id, parent_id FROM nodes WHERE id = ?", (nid,)
            ).fetchone()
            if row is not None and row["parent_id"] is not None:
                valid_roots.append(nid)
                map_id = row["map_id"]

        if not valid_roots:
            return None

        all_ids = _collect_subtree_ids(conn, valid_roots)
        placeholders = ",".join("?" for _ in all_ids)
        att_rows = conn.execute(
            f"SELECT stored_filename FROM attachments WHERE node_id IN ({placeholders})",
            all_ids,
        ).fetchall()
        att_files = [r["stored_filename"] for r in att_rows]

        node_rows = conn.execute(
            f"SELECT inline_images_json FROM nodes WHERE id IN ({placeholders})",
            all_ids,
        ).fetchall()
        for nr in node_rows:
            for img in json.loads(nr["inline_images_json"] or "[]"):
                if img.get("filename"):
                    img_files.append(img["filename"])

        conn.execute(f"DELETE FROM nodes WHERE id IN ({placeholders})", all_ids)
        if map_id:
            conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, map_id))

    for fn in att_files:
        _safe_unlink(get_attachments_dir() / fn)
    for fn in img_files:
        _safe_unlink(get_images_dir() / Path(fn).name)

    return {"map_id": map_id, "deleted_ids": all_ids}


def save_stored_file(
    file_id: str,
    map_id: str,
    node_id: Optional[str],
    kind: str,
    filename: str,
    mime_type: str,
    data: bytes,
) -> None:
    now = utc_now()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO stored_files (id, map_id, node_id, kind, filename, mime_type, size, data, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
                map_id = EXCLUDED.map_id,
                node_id = EXCLUDED.node_id,
                kind = EXCLUDED.kind,
                filename = EXCLUDED.filename,
                mime_type = EXCLUDED.mime_type,
                size = EXCLUDED.size,
                data = EXCLUDED.data
            """,
            (file_id, map_id, node_id, kind, filename, mime_type, len(data), data, now),
        )


def get_stored_file(file_id: str) -> Optional[dict]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM stored_files WHERE id = ?", (file_id,)).fetchone()
        if row is None:
            return None
        item = dict(row)
        item["data"] = bytes(row["data"])
        return item


def stored_file_exists(file_id: str) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT 1 FROM stored_files WHERE id = ?", (file_id,)).fetchone()
        return row is not None


def delete_stored_file(file_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM stored_files WHERE id = ?", (file_id,))


def add_attachment(
    node_id: str,
    map_id: str,
    original_filename: str,
    stored_filename: str,
    mime_type: str,
    size: int,
) -> dict:
    att_id = str(uuid.uuid4())
    now = utc_now()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO attachments (id, node_id, map_id, original_filename, stored_filename, mime_type, size, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (att_id, node_id, map_id, original_filename, stored_filename, mime_type, size, now),
        )
        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, map_id))
        row = conn.execute("SELECT * FROM attachments WHERE id = ?", (att_id,)).fetchone()
        return row_to_attachment(row)


def get_attachment_record(att_id: str) -> Optional[dict]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM attachments WHERE id = ?", (att_id,)).fetchone()
        return dict(row) if row else None


def delete_attachment(att_id: str) -> Optional[dict]:
    now = utc_now()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM attachments WHERE id = ?", (att_id,)).fetchone()
        if row is None:
            return None
        record = dict(row)
        conn.execute("DELETE FROM attachments WHERE id = ?", (att_id,))
        conn.execute("DELETE FROM stored_files WHERE id = ?", (record["stored_filename"],))
        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, record["map_id"]))

    _safe_unlink(get_attachments_dir() / record["stored_filename"])
    return record


def add_inline_image(node_id: str, img_item: dict) -> Optional[dict]:
    now = utc_now()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if row is None:
            return None
        images = json.loads(row["inline_images_json"] or "[]")
        images.append(img_item)
        conn.execute(
            "UPDATE nodes SET inline_images_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(images, ensure_ascii=False), now, node_id),
        )
        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, row["map_id"]))
        return {"map_id": row["map_id"], "inline_images": images}


def resize_inline_image(node_id: str, img_id: str, width: int) -> Optional[dict]:
    now = utc_now()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if row is None:
            return None
        images = json.loads(row["inline_images_json"] or "[]")
        found = False
        for img in images:
            if img.get("id") == img_id:
                img["width"] = width
                found = True
                break
        if not found:
            return None
        conn.execute(
            "UPDATE nodes SET inline_images_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(images, ensure_ascii=False), now, node_id),
        )
        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, row["map_id"]))
        return {"map_id": row["map_id"], "inline_images": images}


def delete_inline_image(node_id: str, img_id: str) -> Optional[dict]:
    now = utc_now()
    removed_filename: Optional[str] = None
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if row is None:
            return None
        images = json.loads(row["inline_images_json"] or "[]")
        new_images = []
        for img in images:
            if img.get("id") == img_id:
                removed_filename = img.get("filename")
            else:
                new_images.append(img)
        if removed_filename is None:
            return None
        conn.execute(
            "UPDATE nodes SET inline_images_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(new_images, ensure_ascii=False), now, node_id),
        )
        conn.execute("DELETE FROM stored_files WHERE id = ?", (Path(removed_filename).name,))
        conn.execute("UPDATE maps SET updated_at = ? WHERE id = ?", (now, row["map_id"]))
        map_id = row["map_id"]

    if removed_filename:
        _safe_unlink(get_images_dir() / Path(removed_filename).name)
    return {"map_id": map_id, "inline_images": new_images}


def create_invite(map_id: str, created_by: str, role: str, label: str = "") -> Optional[dict]:
    token = uuid.uuid4().hex[:12]
    now = utc_now()
    with get_conn() as conn:
        m = conn.execute("SELECT id FROM maps WHERE id = ?", (map_id,)).fetchone()
        if m is None:
            return None
        conn.execute(
            """
            INSERT INTO invites (token, map_id, created_by, role, label, active, created_at)
            VALUES (?, ?, ?, ?, ?, 1, ?)
            """,
            (token, map_id, created_by, role, label, now),
        )
        row = conn.execute("SELECT * FROM invites WHERE token = ?", (token,)).fetchone()
        return _row_to_invite(row)


def _row_to_invite(row: Mapping[str, Any]) -> dict:
    return {
        "token": row["token"],
        "map_id": row["map_id"],
        "created_by": row["created_by"],
        "role": row["role"],
        "label": row["label"],
        "active": bool(row["active"]),
        "created_at": row["created_at"],
    }


def list_invites(map_id: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM invites WHERE map_id = ? ORDER BY created_at DESC",
            (map_id,),
        ).fetchall()
        return [_row_to_invite(r) for r in rows]


def get_invite(token: str) -> Optional[dict]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM invites WHERE token = ?", (token,)).fetchone()
        return _row_to_invite(row) if row else None


def update_invite(token: str, patch: dict) -> Optional[dict]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM invites WHERE token = ?", (token,)).fetchone()
        if row is None:
            return None
        active = (1 if patch["active"] else 0) if patch.get("active") is not None else row["active"]
        role = patch["role"] if patch.get("role") is not None else row["role"]
        conn.execute(
            "UPDATE invites SET active = ?, role = ? WHERE token = ?",
            (active, role, token),
        )
        updated = conn.execute("SELECT * FROM invites WHERE token = ?", (token,)).fetchone()
        return _row_to_invite(updated)


def export_map_bundle(map_id: str) -> Optional[dict]:
    detail = get_map_detail(map_id)
    if detail is None:
        return None
    exported_nodes = [
        {
            "id": n["id"],
            "parent_id": n["parent_id"],
            "order_index": n["order_index"],
            "text": n["text"],
            "collapsed": bool(n["collapsed"]),
            "style": n["style"],
        }
        for n in detail["nodes"]
    ]
    return {
        "version": 1,
        "title": detail["title"],
        "exported_at": utc_now(),
        "nodes": exported_nodes,
    }


def import_map_bundle(bundle: dict) -> dict:
    raw_nodes = bundle.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError("유효한 마인드맵 노드 데이터가 없습니다.")

    title = str(bundle.get("title") or "불러온 마인드맵").strip()[:80] or "불러온 마인드맵"
    map_id = str(uuid.uuid4())
    now = utc_now()

    id_map: dict[str, str] = {}
    for idx, n in enumerate(raw_nodes):
        old_id = str(n.get("id") or f"node_{idx}")
        id_map[old_id] = str(uuid.uuid4())

    with get_conn() as conn:
        conn.execute(
            "INSERT INTO maps (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (map_id, title, now, now),
        )
        for idx, n in enumerate(raw_nodes):
            old_id = str(n.get("id") or f"node_{idx}")
            new_id = id_map[old_id]
            old_parent = n.get("parent_id")
            new_parent = id_map.get(str(old_parent)) if old_parent else None
            order_index = int(n.get("order_index", idx))
            text = str(n.get("text") or "")
            collapsed = 1 if n.get("collapsed") else 0
            style = n.get("style") if isinstance(n.get("style"), dict) else default_style_for_depth(1 if new_parent is None else 4)
            conn.execute(
                """
                INSERT INTO nodes (
                    id, map_id, parent_id, order_index, text, collapsed,
                    style_json, inline_images_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
                """,
                (
                    new_id,
                    map_id,
                    new_parent,
                    order_index,
                    text,
                    collapsed,
                    json.dumps(style, ensure_ascii=False),
                    now,
                    now,
                ),
            )
    return get_map_detail(map_id)  # type: ignore[return-value]


def sync_map_snapshot(
    map_id: str,
    title: Optional[str],
    nodes: list[dict],
) -> Optional[dict]:
    """클라이언트에서 편집한 맵 전체 노드 스냅샷을 단일 트랜잭션으로 반영한다."""
    if not nodes:
        raise ValueError("마인드맵 노드가 비어 있습니다.")
    root_node = next((n for n in nodes if n.get("parent_id") is None), None)
    if root_node is None:
        raise ValueError("최상위 루트 노드가 필요합니다.")

    now = utc_now()
    att_files: list[str] = []
    img_files: list[str] = []
    incoming_ids: list[str] = []
    referenced_image_files: set[str] = set()

    with get_conn() as conn:
        m = conn.execute("SELECT id, title FROM maps WHERE id = ?", (map_id,)).fetchone()
        if m is None:
            return None

        for idx, n in enumerate(nodes):
            nid = str(n["id"])
            incoming_ids.append(nid)
            parent_id = n.get("parent_id")
            order_index = int(n.get("order_index", idx))
            text = str(n.get("text") or "")
            collapsed = 1 if n.get("collapsed") else 0
            style = n.get("style") if isinstance(n.get("style"), dict) else default_style_for_depth(1 if parent_id is None else 4)
            inline_images = n.get("inline_images") if isinstance(n.get("inline_images"), list) else []
            for img in inline_images:
                if isinstance(img, dict) and img.get("filename"):
                    referenced_image_files.add(Path(str(img["filename"])).name)

            conn.execute(
                """
                INSERT INTO nodes (
                    id, map_id, parent_id, order_index, text, collapsed,
                    style_json, inline_images_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET
                    parent_id = EXCLUDED.parent_id,
                    order_index = EXCLUDED.order_index,
                    text = EXCLUDED.text,
                    collapsed = EXCLUDED.collapsed,
                    style_json = EXCLUDED.style_json,
                    inline_images_json = EXCLUDED.inline_images_json,
                    updated_at = EXCLUDED.updated_at
                """,
                (
                    nid,
                    map_id,
                    parent_id,
                    order_index,
                    text,
                    collapsed,
                    json.dumps(style, ensure_ascii=False),
                    json.dumps(inline_images, ensure_ascii=False),
                    now,
                    now,
                ),
            )

        incoming_set = set(incoming_ids)
        existing_rows = conn.execute(
            "SELECT id FROM nodes WHERE map_id = ?", (map_id,)
        ).fetchall()
        removed_ids = [r["id"] for r in existing_rows if r["id"] not in incoming_set]

        if removed_ids:
            placeholders = ",".join("?" for _ in removed_ids)
            att_rows = conn.execute(
                f"SELECT stored_filename FROM attachments WHERE node_id IN ({placeholders})",
                removed_ids,
            ).fetchall()
            att_files.extend(r["stored_filename"] for r in att_rows)

            node_rows = conn.execute(
                f"SELECT inline_images_json FROM nodes WHERE id IN ({placeholders})",
                removed_ids,
            ).fetchall()
            for nr in node_rows:
                for img in json.loads(nr["inline_images_json"] or "[]"):
                    if img.get("filename"):
                        img_files.append(img["filename"])

            conn.execute(
                f"DELETE FROM nodes WHERE map_id = ? AND id IN ({placeholders})",
                [map_id, *removed_ids],
            )

        sf_rows = conn.execute(
            "SELECT id FROM stored_files WHERE map_id = ? AND kind = 'inline_image'",
            (map_id,),
        ).fetchall()
        orphan_img_ids = [r["id"] for r in sf_rows if r["id"] not in referenced_image_files]
        if orphan_img_ids:
            sf_ph = ",".join("?" for _ in orphan_img_ids)
            conn.execute(
                f"DELETE FROM stored_files WHERE map_id = ? AND id IN ({sf_ph})",
                [map_id, *orphan_img_ids],
            )
            img_files.extend(orphan_img_ids)

        root_text = str(root_node.get("text") or "").strip()
        new_title = (
            root_text.splitlines()[0][:80]
            if root_text
            else ((title or "").strip()[:80] or m["title"])
        )
        conn.execute(
            "UPDATE maps SET title = ?, updated_at = ? WHERE id = ?",
            (new_title, now, map_id),
        )

    for fn in att_files:
        _safe_unlink(get_attachments_dir() / fn)
    for fn in img_files:
        _safe_unlink(get_images_dir() / Path(fn).name)

    return get_map_detail(map_id)
