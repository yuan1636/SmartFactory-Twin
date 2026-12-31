"""V2 数据层接口（docs/spec_v2.md §5）：数据集清单 / 真实遥测查询 / 回放控制。

V1 接口（/api/v1/*）保持不动；这里只读写 v2_* 表。
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import BASE_DIR, settings
from app.constants import ErrorCode
from app.db import get_db
from app.errors import ApiError
from app.utils import ensure_aware, iso, time_range, utcnow

router = APIRouter(tags=["v2-data"])

DATASETS_CONFIG = BASE_DIR / "config" / "v2" / "datasets.json"
METRICS = ("temperature", "vibration", "current", "speed")


def _datasets_meta() -> dict[str, Any]:
    raw = json.loads(DATASETS_CONFIG.read_text(encoding="utf-8"))
    return raw.get("datasets", {})


def _dataset_bounds(db: Session, dataset: str) -> tuple[datetime, datetime] | None:
    row = db.execute(
        text("SELECT min(ts) AS s, max(ts) AS e FROM v2_device_telemetry WHERE dataset = :ds"),
        {"ds": dataset},
    ).one()
    if row.s is None or row.e is None:
        return None
    return row.s, row.e


# ---------------------------------------------------------------------------
# 数据集清单
# ---------------------------------------------------------------------------
@router.get("/datasets", summary="V2 真实数据集清单（行数、时间范围、通道、来源）")
def list_datasets(db: Session = Depends(get_db)) -> dict:
    meta = _datasets_meta()
    rows = db.execute(
        text(
            """
            SELECT dataset,
                   count(*)                                         AS rows,
                   min(ts)                                          AS start_ts,
                   max(ts)                                          AS end_ts,
                   count(DISTINCT device_id)                        AS devices,
                   count(*) FILTER (WHERE temperature IS NOT NULL)  AS temperature_points,
                   count(*) FILTER (WHERE vibration   IS NOT NULL)  AS vibration_points,
                   count(*) FILTER (WHERE current     IS NOT NULL)  AS current_points,
                   count(*) FILTER (WHERE speed       IS NOT NULL)  AS speed_points,
                   count(*) FILTER (WHERE is_anomaly)               AS anomaly_points,
                   count(*) FILTER (WHERE is_anomaly IS NOT NULL)   AS labeled_points
            FROM v2_device_telemetry
            GROUP BY dataset
            ORDER BY dataset
            """
        )
    ).all()

    items = []
    for r in rows:
        m = meta.get(r.dataset, {})
        items.append(
            {
                "dataset": r.dataset,
                "name": m.get("name", r.dataset),
                "device_id": m.get("device_id"),
                "rows": int(r.rows),
                "start": iso(r.start_ts),
                "end": iso(r.end_ts),
                "devices": int(r.devices),
                "channel_points": {
                    "temperature": int(r.temperature_points),
                    "vibration": int(r.vibration_points),
                    "current": int(r.current_points),
                    "speed": int(r.speed_points),
                },
                "anomaly_points": int(r.anomaly_points),
                "labeled_points": int(r.labeled_points),
                "source": m.get("source"),
                "description": m.get("description"),
                "unit_notes": m.get("unit_notes", {}),
                "time_note": m.get("time_note", ""),
            }
        )
    return {"items": items, "total_rows": sum(i["rows"] for i in items)}


# ---------------------------------------------------------------------------
# 真实遥测查询
# ---------------------------------------------------------------------------
@router.get("/telemetry", summary="V2 真实遥测查询（按数据集/设备，单次最多 5000 点）")
def get_v2_telemetry(
    device_id: str | None = Query(default=None, description="设备 ID（可省，给 dataset 时必须）"),
    dataset: str | None = Query(default=None, description="数据集：skab / milling / phm2012"),
    start: datetime | None = Query(default=None, description="ISO 8601，含时区；与 end 同时给或都不给"),
    end: datetime | None = Query(default=None),
    limit: int | None = Query(default=None, description="返回点数上限，1~5000"),
    db: Session = Depends(get_db),
) -> dict:
    if not device_id and not dataset:
        raise ApiError(400, ErrorCode.INVALID_PARAM, "device_id 与 dataset 至少提供一个", {})
    limit_val = settings.telemetry_max_points if limit is None else limit
    if limit_val < 1 or limit_val > settings.telemetry_max_points:
        raise ApiError(
            400,
            ErrorCode.INVALID_PARAM,
            f"limit 必须在 1~{settings.telemetry_max_points} 之间，收到 {limit_val}",
            {"limit": limit_val, "max": settings.telemetry_max_points},
        )

    if start is None and end is None:
        if dataset:
            # 真实数据是历史回放，不能拿"现在"当窗口：缺省取该数据集最后 1 小时
            bounds = _dataset_bounds(db, dataset)
            if bounds is None:
                return {
                    "dataset": dataset,
                    "device_id": device_id,
                    "start": None,
                    "end": None,
                    "count": 0,
                    "total": 0,
                    "downsample_step": 1,
                    "truncated": False,
                    "points": [],
                }
            end_dt = bounds[1]
            start_dt = end_dt - timedelta(seconds=settings.telemetry_default_window_seconds)
        else:
            start_dt, end_dt = time_range(None, None)
    else:
        start_dt, end_dt = time_range(start, end)

    where = ["ts >= :start", "ts <= :end"]
    params: dict[str, Any] = {"start": start_dt, "end": end_dt}
    if dataset:
        where.append("dataset = :dataset")
        params["dataset"] = dataset
    if device_id:
        where.append("device_id = :device_id")
        params["device_id"] = device_id
    where_sql = " AND ".join(where)

    total = db.execute(
        text(f"SELECT count(*) FROM v2_device_telemetry WHERE {where_sql}"), params
    ).scalar_one()
    step = max(1, math.ceil(int(total) / limit_val))

    rows = db.execute(
        text(
            f"""
            SELECT ts, device_id, temperature, vibration, current, speed,
                   running_status, dataset, is_anomaly
            FROM (
                SELECT ts, device_id, temperature, vibration, current, speed,
                       running_status, dataset, is_anomaly,
                       row_number() OVER (ORDER BY ts, device_id) AS rn
                FROM v2_device_telemetry
                WHERE {where_sql}
            ) s
            WHERE mod(rn - 1, :step) = 0
            ORDER BY ts, device_id
            """
        ),
        {**params, "step": step},
    ).all()

    points = []
    for r in rows:
        points.append(
            {
                "ts": iso(r.ts),
                "device_id": r.device_id,
                "dataset": r.dataset,
                "running_status": r.running_status,
                "is_anomaly": None if r.is_anomaly is None else bool(r.is_anomaly),
                "temperature": None if r.temperature is None else round(float(r.temperature), 4),
                "vibration": None if r.vibration is None else round(float(r.vibration), 4),
                "current": None if r.current is None else round(float(r.current), 4),
                "speed": None if r.speed is None else round(float(r.speed), 2),
            }
        )

    return {
        "dataset": dataset,
        "device_id": device_id,
        "start": iso(start_dt),
        "end": iso(end_dt),
        "count": len(points),
        "total": int(total),
        "downsample_step": step,
        "truncated": int(total) > limit_val,
        "points": points,
    }


# ---------------------------------------------------------------------------
# 回放控制（单行状态 v2_replay_state）
# ---------------------------------------------------------------------------
class ReplayIn(BaseModel):
    action: Literal["play", "pause", "seek", "speed"]
    dataset: str | None = None
    at: datetime | None = None
    speed_multiplier: float | None = None


def _get_state(db: Session):
    row = db.execute(text("SELECT * FROM v2_replay_state WHERE id = 1")).first()
    if row is None:
        db.execute(
            text(
                "INSERT INTO v2_replay_state (id, dataset, cursor_ts, playing, speed_multiplier) "
                "VALUES (1, NULL, NULL, FALSE, 1.0) ON CONFLICT (id) DO NOTHING"
            )
        )
        db.commit()
        row = db.execute(text("SELECT * FROM v2_replay_state WHERE id = 1")).one()
    return row


def _advance(db: Session, state, now: datetime):
    """若在播放，按倍速推进游标；到数据集末尾自动暂停。返回 (cursor, playing)。"""
    cursor = state.cursor_ts
    playing = bool(state.playing)
    if playing and cursor is not None and state.dataset:
        elapsed = max(0.0, (now - state.updated_at).total_seconds())
        cursor = cursor + timedelta(seconds=elapsed * float(state.speed_multiplier))
        bounds = _dataset_bounds(db, state.dataset)
        if bounds is not None and cursor >= bounds[1]:
            cursor = bounds[1]
            playing = False
    return cursor, playing


def _state_payload(db: Session, state, cursor, playing) -> dict:
    bounds = _dataset_bounds(db, state.dataset) if state.dataset else None
    return {
        "dataset": state.dataset,
        "playing": playing,
        "cursor_ts": iso(cursor),
        "speed_multiplier": float(state.speed_multiplier),
        "range": None if bounds is None else {"start": iso(bounds[0]), "end": iso(bounds[1])},
        "updated_at": iso(state.updated_at),
    }


@router.get("/replay", summary="V2 回放状态")
def get_replay(db: Session = Depends(get_db)) -> dict:
    now = utcnow()
    state = _get_state(db)
    cursor, playing = _advance(db, state, now)
    db.execute(
        text(
            "UPDATE v2_replay_state SET cursor_ts = :cursor, playing = :playing, updated_at = :now WHERE id = 1"
        ),
        {"cursor": cursor, "playing": playing, "now": now},
    )
    db.commit()
    return _state_payload(db, state, cursor, playing)


@router.post("/replay", summary="V2 回放控制：play / pause / seek / speed")
def post_replay(body: ReplayIn, db: Session = Depends(get_db)) -> dict:
    now = utcnow()
    state = _get_state(db)
    cursor, playing = _advance(db, state, now)
    dataset = body.dataset if body.dataset is not None else state.dataset
    speed = float(state.speed_multiplier)

    if dataset is not None and dataset not in _datasets_meta():
        raise ApiError(404, ErrorCode.NOT_FOUND, f"数据集 {dataset} 不存在", {"dataset": dataset})

    def _bounds(ds: str | None):
        if not ds:
            return None
        b = _dataset_bounds(db, ds)
        if b is None:
            raise ApiError(404, ErrorCode.NOT_FOUND, f"数据集 {ds} 没有数据", {"dataset": ds})
        return b

    def _clamp(value: datetime, bounds) -> datetime:
        if value < bounds[0]:
            return bounds[0]
        if value > bounds[1]:
            return bounds[1]
        return value

    if body.action == "play":
        bounds = _bounds(dataset)
        if bounds is None:
            raise ApiError(400, ErrorCode.INVALID_PARAM, "未指定数据集", {})
        if dataset != state.dataset or cursor is None or cursor >= bounds[1]:
            cursor = bounds[0]
        cursor = _clamp(cursor, bounds)
        playing = True
    elif body.action == "pause":
        playing = False
    elif body.action == "seek":
        if body.at is None:
            raise ApiError(400, ErrorCode.INVALID_PARAM, "seek 需要 at", {})
        bounds = _bounds(dataset)
        if bounds is None:
            raise ApiError(400, ErrorCode.INVALID_PARAM, "未指定数据集", {})
        cursor = _clamp(ensure_aware(body.at), bounds)
    elif body.action == "speed":
        if body.speed_multiplier not in (1, 4, 16):
            raise ApiError(
                400, ErrorCode.INVALID_PARAM, "speed_multiplier 只能是 1 / 4 / 16", {"speed_multiplier": body.speed_multiplier}
            )
        speed = float(body.speed_multiplier)

    db.execute(
        text(
            """
            UPDATE v2_replay_state
            SET dataset = :dataset, cursor_ts = :cursor, playing = :playing,
                speed_multiplier = :speed, updated_at = :now
            WHERE id = 1
            """
        ),
        {"dataset": dataset, "cursor": cursor, "playing": playing, "speed": speed, "now": now},
    )
    db.commit()
    state = _get_state(db)
    return _state_payload(db, state, cursor, playing)
