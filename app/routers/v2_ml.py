"""V2 模型接口（docs/spec_v2.md §5 / §8）：模型版本与指标 / 预测 / 异常分数 / RUL 曲线。

只读 v2_model_versions 与 v2_ml_results（训练脚本 ml/v2/run_all.py 落库的结果），
不在线训练、不 import torch——接口响应与页面数字都能追到一次真实返回。
"""

from __future__ import annotations

import math
from datetime import datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.constants import ErrorCode
from app.db import get_db
from app.errors import ApiError
from app.utils import ensure_aware, iso

router = APIRouter(prefix="/ml", tags=["v2-ml"])

V2_TASKS = ("forecast", "anomaly", "rul")


def _models(db: Session, task: str | None = None) -> list[dict]:
    sql = (
        "SELECT model_id, task, name, version, metrics, artifact_path, trained_at, active "
        "FROM v2_model_versions WHERE model_id LIKE 'v2_%'"
    )
    params: dict = {}
    if task:
        sql += " AND task = :task"
        params["task"] = task
    sql += " ORDER BY task, model_id"
    rows = db.execute(text(sql), params).all()
    return [
        {
            "model_id": r.model_id,
            "task": r.task,
            "name": r.name,
            "version": r.version,
            "metrics": r.metrics or {},
            "artifact_path": r.artifact_path,
            "trained_at": iso(r.trained_at),
            "active": bool(r.active),
        }
        for r in rows
    ]


@router.get("/models", summary="V2 模型版本与评估指标")
def list_models(db: Session = Depends(get_db)) -> dict:
    items = _models(db)
    by_task = {t: [m for m in items if m["task"] == t] for t in V2_TASKS}
    return {"items": items, "by_task": by_task}


@router.get("/forecast", summary="时序预测结果（测试集抽样点 + 各模型指标）")
def forecast(
    device_id: str = Query("CONV-01", description="设备 ID（SKAB 映射到 CONV-01）"),
    limit: int = Query(240, ge=1, le=2000, description="每个模型最多返回多少个抽样点"),
    db: Session = Depends(get_db),
) -> dict:
    models = _models(db, "forecast")
    if not models:
        return {
            "device_id": device_id,
            "models": [],
            "series": [],
            "note": "模型尚未训练：先运行 python -m ml.v2.run_all",
        }
    names = {m["model_id"]: m["name"] for m in models}
    rows = db.execute(
        text(
            "SELECT model_id, ts, payload FROM v2_ml_results "
            "WHERE task = 'forecast' AND device_id = :d ORDER BY ts, model_id"
        ),
        {"d": device_id},
    ).all()
    grouped: dict[str, list[dict]] = {}
    for r in rows:
        payload = r.payload or {}
        grouped.setdefault(r.model_id, []).append(
            {
                "ts": iso(r.ts),
                "horizon_step": payload.get("horizon_step"),
                "predictions": payload.get("predictions", {}),
            }
        )
    series = []
    for mid, pts in grouped.items():
        if len(pts) > limit:
            pts = pts[-limit:]
        series.append({"model_id": mid, "name": names.get(mid, mid), "points": pts})
    return {"device_id": device_id, "models": models, "series": series}


@router.get("/anomaly", summary="异常分数曲线（主模型）+ 各模型指标")
def anomaly(
    device_id: str = Query("CONV-01"),
    start: datetime | None = Query(None, description="起始时间（ISO 8601，缺省为结果区间起点）"),
    end: datetime | None = Query(None, description="结束时间（ISO 8601，缺省为结果区间终点）"),
    limit: int = Query(1500, ge=1, le=5000, description="返回点数上限（抽稀）"),
    db: Session = Depends(get_db),
) -> dict:
    models = _models(db, "anomaly")
    main = next((m for m in models if (m["metrics"] or {}).get("is_main")), models[0] if models else None)
    if main is None:
        return {
            "device_id": device_id,
            "model_id": None,
            "models": [],
            "points": [],
            "note": "模型尚未训练：先运行 python -m ml.v2.run_all",
        }
    where = ["model_id = :m", "task = 'anomaly'", "device_id = :d"]
    params: dict = {"m": main["model_id"], "d": device_id}
    if start is not None:
        where.append("ts >= :start")
        params["start"] = ensure_aware(start)
    if end is not None:
        where.append("ts <= :end")
        params["end"] = ensure_aware(end)
    where_sql = " AND ".join(where)

    bounds = db.execute(
        text(f"SELECT min(ts) AS s, max(ts) AS e, count(*) AS n FROM v2_ml_results WHERE {where_sql}"),
        params,
    ).one()
    total = int(bounds.n or 0)
    step = max(1, math.ceil(total / limit)) if total else 1
    rows = db.execute(
        text(
            f"""
            SELECT ts, payload FROM (
                SELECT ts, payload, row_number() OVER (ORDER BY ts) AS rn
                FROM v2_ml_results WHERE {where_sql}
            ) s
            WHERE mod(rn - 1, :step) = 0
            ORDER BY ts
            """
        ),
        {**params, "step": step},
    ).all()
    points = []
    for r in rows:
        payload = r.payload or {}
        points.append(
            {
                "ts": iso(r.ts),
                "score": payload.get("score"),
                "is_anomaly": payload.get("is_anomaly"),
                "pred": payload.get("pred"),
            }
        )
    return {
        "device_id": device_id,
        "model_id": main["model_id"],
        "models": models,
        "start": iso(bounds.s) if bounds.s else None,
        "end": iso(bounds.e) if bounds.e else None,
        "total": total,
        "count": len(points),
        "downsample_step": step,
        "points": points,
    }


@router.get("/rul", summary="RUL 预测曲线（主模型 + 基线）")
def rul(
    device_id: str = Query("AIR-01"),
    db: Session = Depends(get_db),
) -> dict:
    models = _models(db, "rul")
    if not models:
        return {
            "device_id": device_id,
            "models": [],
            "curves": [],
            "note": "模型尚未训练：先运行 python -m ml.v2.run_all",
        }
    names = {m["model_id"]: m["name"] for m in models}
    rows = db.execute(
        text(
            "SELECT model_id, ts, payload FROM v2_ml_results "
            "WHERE task = 'rul' AND device_id = :d ORDER BY ts, model_id"
        ),
        {"d": device_id},
    ).all()
    grouped: dict[str, dict] = {}
    for r in rows:
        payload = r.payload or {}
        cur = grouped.setdefault(
            r.model_id,
            {"model_id": r.model_id, "name": names.get(r.model_id, r.model_id), "bearing": payload.get("bearing"), "points": []},
        )
        cur["points"].append(
            {
                "ts": iso(r.ts),
                "true_rul": payload.get("true_rul"),
                "pred_rul": payload.get("pred_rul"),
            }
        )
    return {"device_id": device_id, "models": models, "curves": list(grouped.values())}
