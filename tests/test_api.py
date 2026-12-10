from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("APP_PASSWORD", raising=False)
    monkeypatch.setenv("MINDMAP_DATA_DIR", str(tmp_path / "data"))
    from app.main import app

    with TestClient(app) as tc:
        yield tc


def test_seed_structure_and_font_sizes(client: TestClient):
    res = client.get("/api/maps")
    assert res.status_code == 200
    maps = res.json()["maps"]
    assert len(maps) == 1
    assert maps[0]["title"] == "텃밭농사"

    detail = client.get(f"/api/maps/{maps[0]['id']}").json()
    nodes = detail["nodes"]
    by_text = {n["text"]: n for n in nodes}

    assert by_text["텃밭농사"]["style"]["fontSize"] == 24
    assert by_text["텃밭농사"]["style"]["fontWeight"] == "bold"
    assert by_text["2025년"]["style"]["fontSize"] == 16
    assert by_text["4월"]["style"]["fontSize"] == 14
    assert by_text["6월"]["collapsed"] is True
    assert by_text["키작은강남콩"]["style"]["fontSize"] == 12
    assert by_text["키작은강남콩"]["style"]["shape"] == "hexagon"
    assert by_text["파종시기: 봄 4월~6월, 가을 8~9월"]["style"]["fontSize"] == 12


def test_node_crud_batch_and_subtree_delete(client: TestClient):
    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    nodes = client.get(f"/api/maps/{map_id}").json()["nodes"]
    april = next(n for n in nodes if n["text"] == "4월")

    # 4월(3단계) 아래에 새 노드 생성 -> 4단계 기본 스타일(12pt, pill)
    created = client.post(
        f"/api/maps/{map_id}/nodes",
        json={"parent_id": april["id"], "text": "토마토 모종"},
    )
    assert created.status_code == 200
    child = created.json()["node"]
    assert child["style"]["fontSize"] == 12
    assert child["style"]["shape"] == "pill"

    # 5단계 생성 -> 12pt, none
    grand = client.post(
        f"/api/maps/{map_id}/nodes",
        json={"parent_id": child["id"], "text": "지주대 세우기"},
    ).json()["node"]
    assert grand["style"]["fontSize"] == 12
    assert grand["style"]["shape"] == "none"

    # 일괄 스타일 적용
    bs = client.post(
        "/api/nodes/batch-style",
        json={"node_ids": [child["id"]], "style_patch": {"bgColor": "#FFE4E6", "shape": "hexagon"}},
    )
    assert bs.status_code == 200
    assert bs.json()["nodes"][0]["style"]["shape"] == "hexagon"

    # 일괄 접기
    bc = client.post(
        "/api/nodes/batch-collapse",
        json={"items": [{"id": child["id"], "collapsed": True}]},
    )
    assert bc.status_code == 200

    # 서브트리 삭제 시 자식/손자 함께 삭제
    del_res = client.delete(f"/api/nodes/{child['id']}")
    assert del_res.status_code == 200
    deleted_ids = set(del_res.json()["deleted_ids"])
    assert child["id"] in deleted_ids
    assert grand["id"] in deleted_ids


def test_attachments_and_open_native(client: TestClient):
    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    nodes = client.get(f"/api/maps/{map_id}").json()["nodes"]
    bean = next(n for n in nodes if n["text"] == "키작은강남콩")

    up = client.post(
        f"/api/nodes/{bean['id']}/attachments",
        files={"file": ("텃밭계획.xlsx", b"dummy-xlsx-bytes", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert up.status_code == 200
    att = up.json()["attachment"]
    assert att["original_filename"] == "텃밭계획.xlsx"

    # 파일 다운로드/인라인 조회
    got = client.get(f"/api/attachments/{att['id']}/file")
    assert got.status_code == 200
    assert got.content == b"dummy-xlsx-bytes"

    # 로컬 클라이언트 open-native -> os.startfile 호출 확인
    with patch("app.main.is_local_client", return_value=True), patch("app.main.sys.platform", "win32"), patch.object(
        os, "startfile", create=True
    ) as mock_startfile:
        native_res = client.post(f"/api/attachments/{att['id']}/open-native")
        assert native_res.status_code == 200
        assert native_res.json()["opened_native"] is True
        mock_startfile.assert_called_once()

    # 원격 클라이언트 open-native -> fallback_url 반환
    with patch("app.main.is_local_client", return_value=False):
        remote_res = client.post(f"/api/attachments/{att['id']}/open-native")
        assert remote_res.status_code == 200
        assert remote_res.json()["opened_native"] is False
        assert "fallback_url" in remote_res.json()

    # 삭제
    d = client.delete(f"/api/attachments/{att['id']}")
    assert d.status_code == 200


def test_inline_images_upload_resize_delete(client: TestClient):
    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    nodes = client.get(f"/api/maps/{map_id}").json()["nodes"]
    bean = next(n for n in nodes if n["text"] == "키작은강남콩")

    up = client.post(
        f"/api/nodes/{bean['id']}/inline-images",
        files={"file": ("crop.png", b"\x89PNG\r\n\x1a\n", "image/png")},
    )
    assert up.status_code == 200
    img = up.json()["image"]

    # 이미지 서빙 확인
    img_res = client.get(img["url"])
    assert img_res.status_code == 200

    # 리사이즈
    rs = client.patch(
        f"/api/nodes/{bean['id']}/inline-images/{img['id']}",
        json={"width": 320},
    )
    assert rs.status_code == 200
    assert rs.json()["inline_images"][0]["width"] == 320

    # 삭제
    dl = client.delete(f"/api/nodes/{bean['id']}/inline-images/{img['id']}")
    assert dl.status_code == 200
    assert dl.json()["inline_images"] == []


def test_collab_invites_and_websocket_sync(client: TestClient):
    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    nodes = client.get(f"/api/maps/{map_id}").json()["nodes"]
    april = next(n for n in nodes if n["text"] == "4월")

    # 뷰어 초대 생성
    inv_viewer = client.post(
        f"/api/maps/{map_id}/invites",
        json={"created_by": "관리자", "role": "viewer", "label": "구경용"},
    ).json()["invite"]

    # 뷰어는 쓰기 차단(403)
    denied = client.post(
        f"/api/maps/{map_id}/nodes",
        headers={"X-Invite-Token": inv_viewer["token"]},
        json={"parent_id": april["id"], "text": "불가"},
    )
    assert denied.status_code == 403

    # 편집자 초대 생성
    inv_editor = client.post(
        f"/api/maps/{map_id}/invites",
        json={"created_by": "관리자", "role": "editor", "label": "가족"},
    ).json()["invite"]

    # WebSocket 동기화 확인
    with client.websocket_connect(f"/ws/{map_id}?client_id=peer1&name=협업자&invite={inv_editor['token']}") as ws:
        presence_msg = ws.receive_json()
        assert presence_msg["type"] == "presence"

        # 편집자 토큰으로 다른 클라이언트(owner)가 노드 추가 -> peer1에게 sync 전송
        ok = client.post(
            f"/api/maps/{map_id}/nodes",
            headers={"X-Client-Id": "owner1", "X-Invite-Token": inv_editor["token"]},
            json={"parent_id": april["id"], "text": "실시간 추가"},
        )
        assert ok.status_code == 200
        sync_msg = ws.receive_json()
        assert sync_msg["type"] == "sync"
        assert sync_msg["reason"] == "node_created"

    # 초대 비활성화 후 접근 차단
    client.patch(f"/api/invites/{inv_editor['token']}", json={"active": False})
    blocked = client.get(f"/api/maps/{map_id}?invite={inv_editor['token']}")
    assert blocked.status_code == 403


def test_vercel_mode_entrypoint_and_urls(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import tempfile
    from app import database as db

    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("APP_PASSWORD", raising=False)
    monkeypatch.delenv("MINDMAP_DATA_DIR", raising=False)
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    assert db.is_vercel_env() is True
    assert db.get_data_dir() == tmp_path / "gardening_mindmap_data"

    from api.index import app as vercel_app

    with TestClient(vercel_app, base_url="https://gardening-mindmap.vercel.app") as vc:
        maps = vc.get("/api/maps").json()["maps"]
        assert len(maps) >= 1
        detail = vc.get(f"/api/maps/{maps[0]['id']}").json()
        assert detail["is_vercel"] is True
        assert detail["supports_websocket"] is False
        assert detail["lan_base_url"] == "https://gardening-mindmap.vercel.app"

        inv = vc.post(
            f"/api/maps/{maps[0]['id']}/invites",
            json={"created_by": "작성자", "role": "editor", "label": "배포공유"},
        ).json()
        assert inv["lan_url"].startswith("https://gardening-mindmap.vercel.app/?map=")


def test_export_and_import_map_json(client: TestClient):
    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    orig_detail = client.get(f"/api/maps/{map_id}").json()

    exported = client.get(f"/api/maps/{map_id}/export")
    assert exported.status_code == 200
    bundle = exported.json()
    assert bundle["title"] == "텃밭농사"
    assert len(bundle["nodes"]) == len(orig_detail["nodes"])

    bundle["title"] = "백업 복원 테스트"
    imported = client.post("/api/maps/import", json=bundle)
    assert imported.status_code == 200
    new_map = imported.json()["map"]
    assert new_map["title"] == "백업 복원 테스트"
    assert len(new_map["nodes"]) == len(orig_detail["nodes"])
    # 새 ID로 매핑되면서도 부모-자식 계층 구조는 유지
    old_ids = {n["id"] for n in orig_detail["nodes"]}
    new_ids = {n["id"] for n in new_map["nodes"]}
    assert old_ids.isdisjoint(new_ids)
    assert sum(1 for n in new_map["nodes"] if n["parent_id"] is None) == 1


def test_move_node_directions_and_cycle_guard(client: TestClient):
    map_id = client.get("/api/maps").json()["maps"][0]["id"]

    def get_by_text():
        nodes = client.get(f"/api/maps/{map_id}").json()["nodes"]
        return {n["text"]: n for n in nodes}, nodes

    by_text, _ = get_by_text()
    root = by_text["텃밭농사"]
    year = by_text["2025년"]
    april = by_text["4월"]
    june = by_text["6월"]
    n412 = by_text["4/12"]
    n419 = by_text["4/19"]
    n420 = by_text["4/20"]
    germinate = by_text["상추 발아 상태 확인"]

    # 1. 수직 형제 순서 변경: 4/19를 4/12 위(top)로 이동
    res = client.post(f"/api/nodes/{n419['id']}/move", json={"target_id": n412["id"], "direction": "top"})
    assert res.status_code == 200
    _, nodes = get_by_text()
    april_children = [n["text"] for n in nodes if n["parent_id"] == april["id"]]
    assert april_children.index("4/19") < april_children.index("4/12")

    # 다시 4/12 아래(bottom)로 이동
    res = client.post(f"/api/nodes/{n419['id']}/move", json={"target_id": n412["id"], "direction": "bottom"})
    assert res.status_code == 200
    _, nodes = get_by_text()
    april_children = [n["text"] for n in nodes if n["parent_id"] == april["id"]]
    assert april_children.index("4/19") == april_children.index("4/12") + 1

    # 2. 수직 노드 오른쪽(right) -> 하위로 이동
    res = client.post(f"/api/nodes/{n419['id']}/move", json={"target_id": n412["id"], "direction": "right"})
    assert res.status_code == 200
    by_text, _ = get_by_text()
    assert by_text["4/19"]["parent_id"] == n412["id"]

    # 3. 접힌 3단계(6월) 아래(bottom)로 이동 -> 6월 자식이 되고 자동 펼침
    assert june["collapsed"] is True
    res = client.post(f"/api/nodes/{n419['id']}/move", json={"target_id": june["id"], "direction": "bottom"})
    assert res.status_code == 200
    by_text, _ = get_by_text()
    assert by_text["4/19"]["parent_id"] == june["id"]
    assert by_text["6월"]["collapsed"] is False

    # 4. 수평 타임라인(3단계) 순서 변경: 6월을 4월 왼쪽(left) / 오른쪽(right)으로 이동
    res = client.post(f"/api/nodes/{june['id']}/move", json={"target_id": april["id"], "direction": "left"})
    assert res.status_code == 200
    _, nodes = get_by_text()
    l3 = [n["text"] for n in nodes if n["parent_id"] == year["id"]]
    assert l3.index("6월") < l3.index("4월")

    res = client.post(f"/api/nodes/{june['id']}/move", json={"target_id": april["id"], "direction": "right"})
    assert res.status_code == 200
    _, nodes = get_by_text()
    l3 = [n["text"] for n in nodes if n["parent_id"] == year["id"]]
    assert l3.index("6월") == l3.index("4월") + 1

    # 5. wrap_parent(4단계 노드 왼쪽): 자식이 자신의 부모(4/12)를 감싸며 순환 없이 부모-자식 교체
    res = client.post(f"/api/nodes/{germinate['id']}/move", json={"target_id": n412["id"], "direction": "left"})
    assert res.status_code == 200
    by_text, _ = get_by_text()
    assert by_text["상추 발아 상태 확인"]["parent_id"] == april["id"]
    assert by_text["4/12"]["parent_id"] == germinate["id"]

    # 6. 루트(1단계)의 오른쪽(right)으로 이동 -> 2단계 자식으로 이동
    res = client.post(f"/api/nodes/{n420['id']}/move", json={"target_id": root["id"], "direction": "right"})
    assert res.status_code == 200
    by_text, _ = get_by_text()
    assert by_text["4/20"]["parent_id"] == root["id"]

    # 7. 가드 검증: 루트 이동, 자기 자신, 자기 하위, 루트 바깥쪽(left/top), 뷰어 권한
    assert client.post(f"/api/nodes/{root['id']}/move", json={"target_id": year["id"], "direction": "bottom"}).status_code == 400
    assert client.post(f"/api/nodes/{april['id']}/move", json={"target_id": april["id"], "direction": "right"}).status_code == 400
    assert client.post(f"/api/nodes/{germinate['id']}/move", json={"target_id": n412["id"], "direction": "right"}).status_code == 400
    assert client.post(f"/api/nodes/{n420['id']}/move", json={"target_id": root["id"], "direction": "left"}).status_code == 400
    assert client.post(f"/api/nodes/{n420['id']}/move", json={"target_id": root["id"], "direction": "top"}).status_code == 400

    inv_viewer = client.post(
        f"/api/maps/{map_id}/invites",
        json={"created_by": "관리자", "role": "viewer", "label": "뷰어"},
    ).json()["invite"]
    denied = client.post(
        f"/api/nodes/{n420['id']}/move",
        headers={"X-Invite-Token": inv_viewer["token"]},
        json={"target_id": april["id"], "direction": "bottom"},
    )
    assert denied.status_code == 403


def test_stored_files_db_persistence_and_cascade_delete(client: TestClient):
    from app import database as db

    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    nodes = client.get(f"/api/maps/{map_id}").json()["nodes"]
    april = next(n for n in nodes if n["text"] == "4월")

    child = client.post(
        f"/api/maps/{map_id}/nodes",
        json={"parent_id": april["id"], "text": "DB파일테스트"},
    ).json()["node"]

    # 첨부파일 업로드 후 디스크 캐시를 지워도 DB에서 서빙 & 로컬 실행용 구체화 확인
    up_att = client.post(
        f"/api/nodes/{child['id']}/attachments",
        files={"file": ("계획.xlsx", b"excel-bytes-123", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert up_att.status_code == 200
    att = up_att.json()["attachment"]
    att_record = db.get_attachment_record(att["id"])
    assert att_record is not None
    assert db.stored_file_exists(att_record["stored_filename"]) is True

    disk_att = db.get_attachments_dir() / att_record["stored_filename"]
    if disk_att.exists():
        disk_att.unlink()

    got_att = client.get(f"/api/attachments/{att['id']}/file")
    assert got_att.status_code == 200
    assert got_att.content == b"excel-bytes-123"

    with patch("app.main.is_local_client", return_value=True), patch("app.main.sys.platform", "win32"), patch.object(
        os, "startfile", create=True
    ) as mock_startfile:
        native_res = client.post(f"/api/attachments/{att['id']}/open-native")
        assert native_res.status_code == 200
        assert native_res.json()["opened_native"] is True
        assert disk_att.exists() is True
        mock_startfile.assert_called_once()

    # 인라인 이미지 업로드 후 디스크 캐시 삭제해도 DB에서 서빙 확인
    up_img = client.post(
        f"/api/nodes/{child['id']}/inline-images",
        files={"file": ("photo.png", b"\x89PNG\r\n\x1a\nimg", "image/png")},
    )
    assert up_img.status_code == 200
    img = up_img.json()["image"]
    assert db.stored_file_exists(img["filename"]) is True

    disk_img = db.get_images_dir() / img["filename"]
    if disk_img.exists():
        disk_img.unlink()

    got_img = client.get(img["url"])
    assert got_img.status_code == 200
    assert got_img.content == b"\x89PNG\r\n\x1a\nimg"

    # 부모 노드 삭제 시 stored_files 연쇄 삭제 확인
    del_node = client.delete(f"/api/nodes/{child['id']}")
    assert del_node.status_code == 200
    assert db.stored_file_exists(att_record["stored_filename"]) is False
    assert db.stored_file_exists(img["filename"]) is False


def test_app_password_lock_and_cookie_auth(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("MINDMAP_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("APP_PASSWORD", "4388")
    from app.main import app

    with TestClient(app) as tc:
        assert tc.get("/api/maps").status_code == 401
        status = tc.get("/api/auth/status").json()
        assert status == {"auth_required": True, "authenticated": False}

        bad = tc.post("/api/auth/login", json={"password": "0000"})
        assert bad.status_code == 401

        good = tc.post("/api/auth/login", json={"password": "4388"})
        assert good.status_code == 200
        assert good.json()["authenticated"] is True
        assert "mindmap_auth" in tc.cookies

        assert tc.get("/api/maps").status_code == 200

        out = tc.post("/api/auth/logout")
        assert out.status_code == 200
        assert out.json()["authenticated"] is False
        assert tc.get("/api/maps").status_code == 401


def test_map_snapshot_bulk_save(client: TestClient):
    import uuid

    map_id = client.get("/api/maps").json()["maps"][0]["id"]
    detail = client.get(f"/api/maps/{map_id}").json()
    nodes = detail["nodes"]

    april = next(n for n in nodes if n["text"] == "4월")
    n412 = next(n for n in nodes if n["text"] == "4/12")
    n420 = next(n for n in nodes if n["text"] == "4/20")

    # 4/12에 첨부파일 추가해 스냅샷 저장 후에도 유지되는지 확인
    up_att = client.post(
        f"/api/nodes/{n412['id']}/attachments",
        files={"file": ("keep.txt", b"keep-me", "text/plain")},
    )
    assert up_att.status_code == 200

    # 편집: 새 노드 추가, 텍스트/스타일 수정, 4/20 삭제
    new_id = str(uuid.uuid4())
    kept_nodes = [n for n in nodes if n["id"] != n420["id"] and n["parent_id"] != n420["id"]]
    for n in kept_nodes:
        if n["id"] == n412["id"]:
            n["text"] = "4/12 수정됨"
            n["collapsed"] = False
            n["style"]["bgColor"] = "#FFE4E6"
    kept_nodes.append(
        {
            "id": new_id,
            "parent_id": april["id"],
            "order_index": 99,
            "text": "스냅샷 새 노드",
            "collapsed": False,
            "style": {"fontSize": 12, "shape": "pill"},
            "inline_images": [],
        }
    )

    res = client.put(
        f"/api/maps/{map_id}/snapshot",
        json={"title": detail["title"], "nodes": kept_nodes},
    )
    assert res.status_code == 200
    saved_nodes = res.json()["map"]["nodes"]
    by_text = {n["text"]: n for n in saved_nodes}
    assert "4/12 수정됨" in by_text
    assert by_text["4/12 수정됨"]["collapsed"] is False
    assert by_text["4/12 수정됨"]["style"]["bgColor"] == "#FFE4E6"
    assert len(by_text["4/12 수정됨"]["attachments"]) == 1
    assert "스냅샷 새 노드" in by_text
    assert "4/20" not in by_text





