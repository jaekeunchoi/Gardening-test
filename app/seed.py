from __future__ import annotations

import json
import uuid

from app.database import get_conn, list_maps, utc_now
from app.models import default_style_for_depth


def ensure_seed_data() -> str:
    """DB가 비어 있으면 첨부 이미지('텃밭농사') 구조의 기본 마인드맵을 생성한다."""
    existing = list_maps()
    if existing:
        return existing[0]["id"]

    map_id = str(uuid.uuid4())
    now = utc_now()

    with get_conn() as conn:
        conn.execute(
            "INSERT INTO maps (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (map_id, "텃밭농사", now, now),
        )

        def add_node(
            parent_id: str | None,
            depth: int,
            order_index: int,
            text: str,
            collapsed: bool = False,
            style_override: dict | None = None,
        ) -> str:
            nid = str(uuid.uuid4())
            style = default_style_for_depth(depth)
            if style_override:
                style.update(style_override)
            conn.execute(
                """
                INSERT INTO nodes (
                    id, map_id, parent_id, order_index, text, collapsed,
                    style_json, inline_images_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
                """,
                (
                    nid,
                    map_id,
                    parent_id,
                    order_index,
                    text,
                    1 if collapsed else 0,
                    json.dumps(style, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            return nid

        # 1단계: 제목
        root_id = add_node(None, 1, 0, "텃밭농사")

        # 2단계: 연도
        y2025 = add_node(root_id, 2, 0, "2025년")

        # 3단계: 월 (타임라인 배치)
        m4 = add_node(y2025, 3, 0, "4월", collapsed=False)
        m6 = add_node(y2025, 3, 1, "6월", collapsed=True)
        m9 = add_node(y2025, 3, 2, "9월", collapsed=True)
        m10 = add_node(y2025, 3, 3, "10월", collapsed=True)

        # 4월 하위 (4단계)
        d0405 = add_node(m4, 4, 0, "4/05  상추씨앗파종", collapsed=True)
        d0412 = add_node(m4, 4, 1, "4/12", collapsed=True)
        d0419 = add_node(m4, 4, 2, "4/19", collapsed=True)
        d0420 = add_node(
            m4,
            4,
            3,
            "4/20",
            collapsed=True,
            style_override={
                "shape": "none",
                "bgColor": "transparent",
                "borderColor": "transparent",
                "borderWidth": 0,
                "borderStyle": "none",
            },
        )
        beet = add_node(
            m4,
            4,
            4,
            "비트파종",
            collapsed=True,
            style_override={"shape": "hexagon", "borderColor": "#2E66C2"},
        )
        bean = add_node(
            m4,
            4,
            5,
            "키작은강남콩",
            collapsed=False,
            style_override={"shape": "hexagon", "borderColor": "#2E66C2"},
        )

        # 5단계: 4/05 (1)
        add_node(d0405, 5, 0, "줄간격 20cm 얕게 복토 후 물주기")

        # 5단계: 4/12 (2)
        add_node(d0412, 5, 0, "상추 발아 상태 확인")
        add_node(d0412, 5, 1, "주변 잡초 제거 및 수분 유지")

        # 5단계: 4/19 (2)
        add_node(d0419, 5, 0, "본잎 2~3매 시 1차 솎아주기")
        add_node(d0419, 5, 1, "배수로 점검")

        # 5단계: 4/20 (1)
        add_node(d0420, 5, 0, "모종 정식 구덩이 퇴비 혼합")

        # 5단계: 비트파종 (3)
        add_node(beet, 5, 0, "파종시기: 4월 중순 ~ 5월 초")
        add_node(beet, 5, 1, "발아온도: 15~25℃, 줄간격 25cm")
        add_node(beet, 5, 2, "수확시기: 파종 후 60~70일")

        # 5단계: 키작은강남콩 (5) - 첨부 이미지 텍스트 그대로 재현
        add_node(bean, 5, 0, "파종시기: 봄 4월~6월, 가을 8~9월")
        add_node(bean, 5, 1, "발아온도 : 20~25℃, 재배온도:15~30℃")
        add_node(bean, 5, 2, "수확시기 : 파종후 50~70일")
        add_node(bean, 5, 3, "씨앗을 4~6시간 물에 불려 발아율 높이기")
        add_node(bean, 5, 4, "줄간격:30~40Cm, 포기간격 10~15Cm")

        # 6월 하위 (3)
        add_node(m6, 4, 0, "장마 대비 배수로 정비")
        add_node(m6, 4, 1, "고추·토마토 지주대 보강")
        add_node(m6, 4, 2, "봄감자 수확")

        # 9월 하위 (6)
        add_node(m9, 4, 0, "김장배추 모종 심기")
        add_node(m9, 4, 1, "김장무 씨앗 파종")
        add_node(m9, 4, 2, "쪽파 종구 심기")
        add_node(m9, 4, 3, "가을 시금치 파종")
        add_node(m9, 4, 4, "가을 상추 모종 정식")
        add_node(m9, 4, 5, "진딧물·청벌레 예찰 및 방제")

        # 10월 하위 (2)
        add_node(m10, 4, 0, "고구마 수확 및 큐어링")
        add_node(m10, 4, 1, "마늘·양파 파종 밭 만들기")

    return map_id
