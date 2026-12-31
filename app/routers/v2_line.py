"""V2 单线配置接口（docs/spec_v2.md §2 / §5）：查询、调速、增删设备、启停、变更记录。"""

from __future__ import annotations

import json
import re

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.constants import ErrorCode
from app.db import get_db
from app.errors import ApiError
from app.services.line_model import compute_line_metrics, line_config
from app.utils import iso, pagination

router = APIRouter(tags=["v2-line"])


def _cfg() -> dict:
    return line_config()


def _line_id() -> str:
    return _cfg()["line_id"]


# ---------------------------------------------------------------------------
# 读取与组装
# ---------------------------------------------------------------------------
def _device_rows(db: Session):
    return db.execute(
        text(
            """
            SELECT device_id, device_type, position, is_aux, nominal_cycle_seconds, enabled, added_at
            FROM v2_line_devices
            ORDER BY is_aux, position NULLS LAST, device_id
            """
        )
    ).all()


def _latest_status(db: Session, device_ids: list[str]) -> dict[str, str]:
    """每个工位的最新运行状态；没有遥测数据的设备按 RUNNING 处理（未观测到停机）。"""
    if not device_ids:
        return {}
    rows = db.execute(
        text(
            """
            SELECT DISTINCT ON (device_id) device_id, running_status
            FROM v2_device_telemetry
            WHERE device_id = ANY(:ids)
            ORDER BY device_id, ts DESC
            """
        ),
        {"ids": device_ids},
    ).all()
    return {r.device_id: r.running_status for r in rows}


def _active_anomalies(db: Session, device_ids: list[str]) -> list[tuple[str, str]]:
    """未解决的告警里，属于节拍惩罚类型的，返回 (device_id, alarm_type)。"""
    if not device_ids:
        return []
    penalty_types = list(_cfg()["anomaly_penalty"].keys())
    rows = db.execute(
        text(
            """
            SELECT device_id, alarm_type FROM v2_alarms
            WHERE resolved_at IS NULL
              AND device_id = ANY(:ids)
              AND alarm_type = ANY(:types)
            """
        ),
        {"ids": device_ids, "types": penalty_types},
    ).all()
    return [(r.device_id, r.alarm_type) for r in rows]


def build_line_state(db: Session) -> dict:
    cfg = _cfg()
    conf = db.execute(
        text("SELECT line_id, name, speed_factor, updated_at FROM v2_line_config WHERE line_id = :lid"),
        {"lid": cfg["line_id"]},
    ).first()
    if conf is None:
        raise ApiError(
            404,
            ErrorCode.NOT_FOUND,
            f"线配置 {cfg['line_id']} 不存在，请先执行 database/seed_v2.sql",
            {"line_id": cfg["line_id"]},
        )

    rows = _device_rows(db)
    station_rows = [r for r in rows if not r.is_aux]
    aux_rows = [r for r in rows if r.is_aux]
    status_map = _latest_status(db, [r.device_id for r in station_rows])
    anomalies = _active_anomalies(db, [r.device_id for r in station_rows])

    stations = [
        {
            "device_id": r.device_id,
            "device_type": r.device_type,
            "position": int(r.position),
            "nominal_cycle_seconds": float(r.nominal_cycle_seconds),
            "enabled": bool(r.enabled),
            "status": status_map.get(r.device_id, "RUNNING"),
        }
        for r in station_rows
    ]
    metrics = compute_line_metrics(stations, float(conf.speed_factor), anomalies=anomalies, cfg=cfg)

    speed = float(conf.speed_factor)
    eff_map = {s["device_id"]: round(s["nominal_cycle_seconds"] / speed, 4) for s in stations}
    for s in stations:
        s["effective_cycle_seconds"] = eff_map[s["device_id"]]

    return {
        "line_id": conf.line_id,
        "name": conf.name,
        "speed_factor": speed,
        "stations": stations,
        "aux": [
            {"device_id": r.device_id, "device_type": r.device_type, "enabled": bool(r.enabled)}
            for r in aux_rows
        ],
        "bottleneck": metrics["bottleneck"],
        "pace_per_hour": metrics["pace_per_hour"],
        "qualified_rate": metrics["qualified_rate"],
        "blocked_by": metrics["blocked_by"],
        "updated_at": iso(conf.updated_at),
    }


def _log_event(db: Session, event_type: str, payload: dict) -> None:
    db.execute(
        text("INSERT INTO v2_line_events (event_type, payload) VALUES (:t, CAST(:p AS JSONB))"),
        {"t": event_type, "p": json.dumps(payload, ensure_ascii=False)},
    )


def _next_device_id(db: Session, device_type: str) -> str:
    """同类型 ID 自增，删除后不复用（从当前表 + 事件历史里一起找最大号）。"""
    rows = db.execute(
        text(
            """
            SELECT device_id FROM v2_line_devices WHERE device_type = :t
            UNION
            SELECT payload->>'device_id' FROM v2_line_events
            WHERE event_type = 'device_added' AND payload->>'device_type' = :t
            """
        ),
        {"t": device_type},
    ).all()
    max_n = 0
    for r in rows:
        m = re.search(r"-(\d+)$", r.device_id or "")
        if m:
            max_n = max(max_n, int(m.group(1)))
    return f"{device_type}-{max_n + 1:02d}"


# ---------------------------------------------------------------------------
# 接口
# ---------------------------------------------------------------------------
@router.get("/line", summary="V2 单线状态（设备、瓶颈、节拍、合格率）")
def get_line(db: Session = Depends(get_db)) -> dict:
    return build_line_state(db)


class SpeedIn(BaseModel):
    speed_factor: float


@router.patch("/line/speed", summary="调整线速倍率（0.5~2.0）")
def patch_line_speed(body: SpeedIn, db: Session = Depends(get_db)) -> dict:
    cfg = _cfg()
    lo, hi = float(cfg["speed_factor"]["min"]), float(cfg["speed_factor"]["max"])
    if not (lo <= body.speed_factor <= hi):
        raise ApiError(
            400,
            ErrorCode.INVALID_PARAM,
            f"speed_factor 必须在 {lo}~{hi} 之间，收到 {body.speed_factor}",
            {"speed_factor": body.speed_factor, "min": lo, "max": hi},
        )
    conf = db.execute(
        text("SELECT speed_factor FROM v2_line_config WHERE line_id = :lid"), {"lid": cfg["line_id"]}
    ).first()
    if conf is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, "线配置不存在", {})
    before = float(conf.speed_factor)
    db.execute(
        text("UPDATE v2_line_config SET speed_factor = :s, updated_at = now() WHERE line_id = :lid"),
        {"s": body.speed_factor, "lid": cfg["line_id"]},
    )
    _log_event(db, "speed_changed", {"before": before, "after": body.speed_factor})
    db.commit()
    return build_line_state(db)


class AddDeviceIn(BaseModel):
    device_type: str
    insert_index: int | None = None


@router.post("/line/devices", status_code=201, summary="向产线添加一台设备（工位按 insert_index 插入）")
def add_line_device(body: AddDeviceIn, db: Session = Depends(get_db)) -> dict:
    cfg = _cfg()
    dtype = body.device_type.upper()
    station_types = cfg["station_types"]
    aux_types = cfg["aux_types"]
    if dtype not in station_types and dtype not in aux_types:
        raise ApiError(
            400,
            ErrorCode.INVALID_PARAM,
            f"不支持的设备类型 {body.device_type}，可选：{','.join(station_types + aux_types)}",
            {"device_type": body.device_type},
        )

    rows = _device_rows(db)
    if len(rows) >= int(cfg["max_devices"]):
        raise ApiError(
            409,
            ErrorCode.VALIDATION_ERROR,
            f"单线设备数量已达上限 {cfg['max_devices']} 台",
            {"max_devices": cfg["max_devices"]},
        )

    device_id = _next_device_id(db, dtype)
    is_aux = dtype in aux_types

    if is_aux:
        existing = [r.device_id for r in rows if r.is_aux and r.device_type == dtype]
        if existing:
            raise ApiError(
                409,
                ErrorCode.VALIDATION_ERROR,
                f"辅助设备 {dtype} 已存在（{existing[0]}），不能重复添加",
                {"device_type": dtype, "existing": existing[0]},
            )
        db.execute(
            text(
                """
                INSERT INTO v2_line_devices (device_id, device_type, position, is_aux, nominal_cycle_seconds)
                VALUES (:id, :t, NULL, TRUE, NULL)
                """
            ),
            {"id": device_id, "t": dtype},
        )
        payload = {"device_id": device_id, "device_type": dtype, "is_aux": True}
    else:
        cycle = float(cfg["default_cycle_seconds"][dtype])
        stations = [r for r in rows if not r.is_aux]
        count = len(stations)
        idx = count if body.insert_index is None else int(body.insert_index)
        if idx < 0 or idx > count:
            raise ApiError(
                400,
                ErrorCode.INVALID_PARAM,
                f"insert_index 必须在 0~{count} 之间，收到 {idx}",
                {"insert_index": body.insert_index, "max": count},
            )
        if idx < count:
            # 先整体 +1000 再 -999（= +1），避开 (position) 唯一索引的中间态冲突；
            # 不能用负数——表上有 position >= 0 的 CHECK 约束。1000 远大于单线上限 12。
            db.execute(
                text("UPDATE v2_line_devices SET position = position + 1000 WHERE NOT is_aux AND position >= :idx"),
                {"idx": idx},
            )
            db.execute(
                text(
                    "UPDATE v2_line_devices SET position = position - 999 "
                    "WHERE NOT is_aux AND position >= :idx + 1000"
                ),
                {"idx": idx},
            )
        db.execute(
            text(
                """
                INSERT INTO v2_line_devices (device_id, device_type, position, is_aux, nominal_cycle_seconds)
                VALUES (:id, :t, :pos, FALSE, :c)
                """
            ),
            {"id": device_id, "t": dtype, "pos": idx, "c": cycle},
        )
        payload = {
            "device_id": device_id,
            "device_type": dtype,
            "is_aux": False,
            "position": idx,
            "nominal_cycle_seconds": cycle,
        }

    _log_event(db, "device_added", payload)
    db.commit()
    return {"created": payload, "line": build_line_state(db)}


@router.delete("/line/devices/{device_id}", summary="从产线移除一台设备（受最小产线约束限制）")
def delete_line_device(device_id: str, db: Session = Depends(get_db)) -> dict:
    cfg = _cfg()
    rows = _device_rows(db)
    target = next((r for r in rows if r.device_id == device_id), None)
    if target is None:
        raise ApiError(404, ErrorCode.DEVICE_NOT_FOUND, f"设备 {device_id} 不在产线上", {"device_id": device_id})

    if not target.is_aux:
        remaining = [r for r in rows if not r.is_aux and r.device_id != device_id]
        remaining_types = {r.device_type for r in remaining}
        missing = [t for t in cfg["required_types"] if t not in remaining_types]
        if len(remaining) < int(cfg["min_stations"]) or missing:
            raise ApiError(
                409,
                ErrorCode.VALIDATION_ERROR,
                f"不能移除 {device_id}：生产工位至少 {cfg['min_stations']} 个，且必须保留 "
                f"{'/'.join(cfg['required_types'])} 各至少 1 台",
                {
                    "device_id": device_id,
                    "remaining_stations": len(remaining),
                    "missing_required_types": missing,
                },
            )

    db.execute(text("DELETE FROM v2_line_devices WHERE device_id = :id"), {"id": device_id})
    if not target.is_aux:
        p = int(target.position)
        db.execute(
            text(
                "UPDATE v2_line_devices SET position = position + 1000 "
                "WHERE NOT is_aux AND position > :p"
            ),
            {"p": p},
        )
        db.execute(
            text(
                "UPDATE v2_line_devices SET position = position - 1001 "
                "WHERE NOT is_aux AND position > :p + 1000"
            ),
            {"p": p},
        )
    _log_event(
        db,
        "device_removed",
        {
            "device_id": target.device_id,
            "device_type": target.device_type,
            "position": None if target.is_aux else int(target.position),
        },
    )
    db.commit()
    return build_line_state(db)


class PatchDeviceIn(BaseModel):
    enabled: bool


@router.patch("/line/devices/{device_id}", summary="启用/停用一台设备（停用生产工位会阻塞整线）")
def patch_line_device(device_id: str, body: PatchDeviceIn, db: Session = Depends(get_db)) -> dict:
    exists = db.execute(
        text("SELECT enabled FROM v2_line_devices WHERE device_id = :id"), {"id": device_id}
    ).first()
    if exists is None:
        raise ApiError(404, ErrorCode.DEVICE_NOT_FOUND, f"设备 {device_id} 不在产线上", {"device_id": device_id})
    db.execute(
        text("UPDATE v2_line_devices SET enabled = :e WHERE device_id = :id"),
        {"e": body.enabled, "id": device_id},
    )
    _log_event(db, "device_toggled", {"device_id": device_id, "enabled": body.enabled})
    db.commit()
    return build_line_state(db)


@router.get("/line/events", summary="产线变更记录（分页）")
def list_line_events(
    page: int | None = Query(default=None),
    page_size: int | None = Query(default=None),
    db: Session = Depends(get_db),
) -> dict:
    page_val, size_val = pagination(page, page_size)
    total = db.execute(text("SELECT count(*) FROM v2_line_events")).scalar_one()
    rows = db.execute(
        text(
            """
            SELECT id, ts, event_type, payload
            FROM v2_line_events
            ORDER BY ts DESC, id DESC
            LIMIT :limit OFFSET :offset
            """
        ),
        {"limit": size_val, "offset": (page_val - 1) * size_val},
    ).all()
    return {
        "total": int(total),
        "page": page_val,
        "page_size": size_val,
        "items": [
            {"id": r.id, "ts": iso(r.ts), "event_type": r.event_type, "payload": r.payload}
            for r in rows
        ],
    }
