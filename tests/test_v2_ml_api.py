"""V2 模型接口测试（P5）：/api/v2/ml/* 契约与可追溯性。

真库只读测试：依赖 ml/v2/run_all.py 已训练并落库的结果（演示环境已跑过）。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "artifacts" / "v2" / "eval_report.json"


def test_models_registry(client):
    r = client.get("/api/v2/ml/models")
    assert r.status_code == 200
    body = r.json()
    items = body["items"]
    assert len(items) >= 7, f"应有 7 个 v2 模型，实际 {len(items)}"
    tasks = {m["task"] for m in items}
    assert tasks == {"forecast", "anomaly", "rul"}
    for m in items:
        assert m["model_id"].startswith("v2_")
        assert m["version"]
        assert isinstance(m["metrics"], dict) and m["metrics"]
        assert m["trained_at"]
    # 每个任务恰好 1 个主模型
    for task in ("forecast", "anomaly", "rul"):
        mains = [m for m in body["by_task"][task] if m["metrics"].get("is_main")]
        assert len(mains) == 1, f"{task} 主模型数应为 1，实际 {len(mains)}"


def test_forecast_endpoint(client):
    r = client.get("/api/v2/ml/forecast", params={"device_id": "CONV-01"})
    assert r.status_code == 200
    body = r.json()
    assert body["device_id"] == "CONV-01"
    names = {m["model_id"] for m in body["models"]}
    assert {"v2_forecast_patchtst", "v2_forecast_lstm", "v2_forecast_naive"} <= names
    series = {s["model_id"]: s for s in body["series"]}
    assert "v2_forecast_patchtst" in series
    pts = series["v2_forecast_patchtst"]["points"]
    assert len(pts) >= 20
    first = pts[0]
    assert first["ts"].endswith("+00:00")
    assert first["horizon_step"] == 24
    for ch in ("temperature", "vibration", "current"):
        cell = first["predictions"][ch]
        assert isinstance(cell["y_true"], (int, float))
        assert isinstance(cell["y_pred"], (int, float))
    # limit 生效
    small = client.get("/api/v2/ml/forecast", params={"device_id": "CONV-01", "limit": 5}).json()
    assert all(len(s["points"]) <= 5 for s in small["series"])


def test_anomaly_endpoint(client):
    r = client.get("/api/v2/ml/anomaly", params={"device_id": "CONV-01", "limit": 300})
    assert r.status_code == 200
    body = r.json()
    assert body["model_id"] == "v2_anomaly_lstmae"
    assert len(body["models"]) == 2
    assert body["total"] > 1000
    assert body["count"] <= 300
    assert body["downsample_step"] >= 1
    pts = body["points"]
    assert len(pts) == body["count"]
    p = pts[0]
    assert isinstance(p["score"], (int, float))
    assert isinstance(p["is_anomaly"], bool)
    assert isinstance(p["pred"], bool)
    # 时间范围过滤
    mid = pts[len(pts) // 2]["ts"]
    r2 = client.get("/api/v2/ml/anomaly", params={"device_id": "CONV-01", "start": mid})
    assert r2.status_code == 200
    assert r2.json()["points"][0]["ts"] >= mid
    # 查询保护
    assert client.get("/api/v2/ml/anomaly", params={"limit": 0}).status_code == 422
    assert client.get("/api/v2/ml/anomaly", params={"limit": 5001}).status_code == 422


def test_rul_endpoint(client):
    r = client.get("/api/v2/ml/rul", params={"device_id": "AIR-01"})
    assert r.status_code == 200
    body = r.json()
    curves = {c["model_id"]: c for c in body["curves"]}
    assert {"v2_rul_cnnlstm", "v2_rul_xgboost"} <= set(curves)
    c = curves["v2_rul_cnnlstm"]
    assert c["bearing"] == "Bearing3_1"
    assert len(c["points"]) >= 30
    pt = c["points"][0]
    assert 0 <= pt["true_rul"] <= 150
    assert 0 <= pt["pred_rul"] <= 150
    assert pt["ts"].endswith("+00:00")


@pytest.mark.skipif(not REPORT.exists(), reason="eval_report.json 未生成（先跑 python -m ml.v2.run_all）")
def test_report_matches_registry(client):
    """红线：接口里的每个指标都能追到 eval_report.json 的同一个数。"""
    report = json.loads(REPORT.read_text(encoding="utf-8"))
    registry = {m["model_id"]: m for m in client.get("/api/v2/ml/models").json()["items"]}

    fc = report["tasks"]["forecast"]["models"]["patchtst"]
    assert registry["v2_forecast_patchtst"]["metrics"]["overall_mae"] == fc["overall_mae"]

    an = report["tasks"]["anomaly"]["models"]["lstmae"]
    assert registry["v2_anomaly_lstmae"]["metrics"]["pr_auc"] == an["pr_auc"]

    ru = report["tasks"]["rul"]["models"]["cnnlstm"]
    assert registry["v2_rul_cnnlstm"]["metrics"]["rmse_steps"] == ru["rmse_steps"]
