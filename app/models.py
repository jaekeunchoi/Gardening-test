from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


ShapeType = Literal["double-rounded", "rounded", "rect", "pill", "hexagon", "none"]
BorderStyleType = Literal["solid", "double", "dashed", "none"]
FontWeightType = Literal["normal", "bold"]
InviteRoleType = Literal["editor", "viewer"]
MoveDirectionType = Literal["top", "bottom", "left", "right"]


class NodeStyle(BaseModel):
    fontSize: float = 12
    fontWeight: FontWeightType = "normal"
    color: str = "#111827"
    bgColor: str = "#FFFFFF"
    borderColor: str = "#6C8CD5"
    borderWidth: float = 1.5
    borderStyle: BorderStyleType = "solid"
    shape: ShapeType = "pill"


def default_style_for_depth(depth: int) -> dict:
    """노드 단계(1부터 시작)에 따른 ThinkWise 기본 글상자 스타일을 반환한다."""
    if depth <= 1:
        return {
            "fontSize": 24,
            "fontWeight": "bold",
            "color": "#111827",
            "bgColor": "#FFF77A",
            "borderColor": "#1E4DB7",
            "borderWidth": 3,
            "borderStyle": "double",
            "shape": "double-rounded",
        }
    if depth == 2:
        return {
            "fontSize": 16,
            "fontWeight": "bold",
            "color": "#111827",
            "bgColor": "#B8E994",
            "borderColor": "#2E66C2",
            "borderWidth": 2,
            "borderStyle": "solid",
            "shape": "rounded",
        }
    if depth == 3:
        return {
            "fontSize": 14,
            "fontWeight": "bold",
            "color": "#111827",
            "bgColor": "#F3C391",
            "borderColor": "#8C7355",
            "borderWidth": 1.5,
            "borderStyle": "solid",
            "shape": "rect",
        }
    if depth == 4:
        return {
            "fontSize": 12,
            "fontWeight": "normal",
            "color": "#111827",
            "bgColor": "#FFFFFF",
            "borderColor": "#6C8CD5",
            "borderWidth": 1.5,
            "borderStyle": "solid",
            "shape": "pill",
        }
    return {
        "fontSize": 12,
        "fontWeight": "normal",
        "color": "#111827",
        "bgColor": "transparent",
        "borderColor": "transparent",
        "borderWidth": 0,
        "borderStyle": "none",
        "shape": "none",
    }


class InlineImageItem(BaseModel):
    id: str
    url: str
    width: int = 240
    filename: str = "image.png"


class InlineImageResize(BaseModel):
    width: int = Field(ge=40, le=1200)


class AttachmentOut(BaseModel):
    id: str
    node_id: str
    map_id: str
    original_filename: str
    mime_type: str
    size: int
    created_at: str


class NodeOut(BaseModel):
    id: str
    map_id: str
    parent_id: Optional[str] = None
    order_index: int
    text: str
    collapsed: bool
    style: NodeStyle
    inline_images: list[InlineImageItem] = Field(default_factory=list)
    attachments: list[AttachmentOut] = Field(default_factory=list)
    created_at: str
    updated_at: str


class NodeCreate(BaseModel):
    parent_id: Optional[str] = None
    text: str = ""
    order_index: Optional[int] = None
    collapsed: bool = False
    style: Optional[dict] = None


class NodeUpdate(BaseModel):
    text: Optional[str] = None
    collapsed: Optional[bool] = None
    order_index: Optional[int] = None
    parent_id: Optional[str] = None
    style: Optional[dict] = None


class BatchStyleUpdate(BaseModel):
    node_ids: list[str]
    style_patch: dict


class BatchCollapseItem(BaseModel):
    id: str
    collapsed: bool


class BatchCollapseUpdate(BaseModel):
    items: list[BatchCollapseItem]


class BatchDeleteRequest(BaseModel):
    node_ids: list[str]


class NodeMoveRequest(BaseModel):
    target_id: str
    direction: MoveDirectionType


class MapCreate(BaseModel):
    title: str = "새 텃밭 마인드맵"


class MapSummary(BaseModel):
    id: str
    title: str
    created_at: str
    updated_at: str


class InviteCreate(BaseModel):
    created_by: str = "작성자"
    role: InviteRoleType = "editor"
    label: str = ""


class InviteUpdate(BaseModel):
    active: Optional[bool] = None
    role: Optional[InviteRoleType] = None


class InviteOut(BaseModel):
    token: str
    map_id: str
    created_by: str
    role: InviteRoleType
    label: str
    active: bool
    created_at: str


class AuthLoginRequest(BaseModel):
    password: str = ""


class SnapshotNodeItem(BaseModel):
    id: str
    parent_id: Optional[str] = None
    order_index: int = 0
    text: str = ""
    collapsed: bool = False
    style: dict = Field(default_factory=dict)
    inline_images: list[dict] = Field(default_factory=list)


class MapSnapshotRequest(BaseModel):
    title: Optional[str] = None
    nodes: list[SnapshotNodeItem]
