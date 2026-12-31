"""V2 模型注册与结果落库（v2_model_versions / v2_ml_results）。"""

from __future__ import annotations

import json
from datetime import datetime, timezone

from sqlalchemy import text
from sqlalchemy.orm import Session

MODEL_VERSION = "1.0.0"


def register_model(
    db: Session,
    model_id: str,
    task: str,
    name: str,
    metrics: dict,
    artifact_path: str,
    version: str = MODEL_VERSION,
) -> None:
    """按 model_id upsert 一行（同一模型重训覆盖指标与时间，不堆重复版本）。"""
    db.execute(
        text(
            """
            INSERT INTO v2_model_versions (model_id, task, name, version, metrics, artifact_path, trained_at, active)
            VALUES (:model_id, :task, :name, :version, CAST(:metrics AS JSONB), :artifact_path, now(), TRUE)
            ON CONFLICT (model_id) DO UPDATE SET
                task = EXCLUDED.task,
                name = EXCLUDED.name,
                version = EXCLUDED.version,
                metrics = EXCLUDED.metrics,
                artifact_path = EXCLUDED.artifact_path,
                trained_at = now(),
                active = TRUE
            """
        ),
        {
            "model_id": model_id,
            "task": task,
            "name": name,
            "version": version,
            "metrics": json.dumps(metrics, ensure_ascii=False),
            "artifact_path": artifact_path,
        },
    )


def replace_results(
    db: Session,
    model_id: str,
    task: str,
    device_id: str,
    rows: list[dict],
) -> int:
    """整批替换某模型某设备的推理/评估结果（先删后插，重训幂等）。

    rows: [{ts: datetime, payload: dict}]
    """
    db.execute(
        text("DELETE FROM v2_ml_results WHERE model_id = :m AND task = :t AND device_id = :d"),
        {"m": model_id, "t": task, "d": device_id},
    )
    if not rows:
        return 0
    payload = [
        {
            "model_id": model_id,
            "task": task,
            "device_id": device_id,
            "ts": row["ts"] if isinstance(row["ts"], datetime) else datetime.fromtimestamp(row["ts"], tz=timezone.utc),
            "payload": json.dumps(row["payload"], ensure_ascii=False),
        }
        for row in rows
    ]
    db.execute(
        text(
            """
            INSERT INTO v2_ml_results (model_id, task, device_id, ts, payload)
            VALUES (:model_id, :task, :device_id, :ts, CAST(:payload AS JSONB))
            ON CONFLICT (model_id, task, device_id, ts) DO UPDATE SET payload = EXCLUDED.payload
            """
        ),
        payload,
    )
    return len(payload)
