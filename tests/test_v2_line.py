"""V2 单线后端测试（P2）：瓶颈节拍、增删设备、调速、启停、约束与审计。

真库测试：每个用例开始前快照 v2_line_config / v2_line_devices / 事件最大 id，
结束后原样恢复，避免污染演示数据。
"""

from __future__ import annotations

import pytest
from sqlalchemy import text

from app.db import engine
from app.services.line_model import compute_line_metrics, line_config


@pytest.fixture()
def line_snapshot():
    with engine.begin() as conn:
        conf = conn.execute(
            text("SELECT line_id, name, speed_factor FROM v2_line_config ORDER BY line_id")
        ).all()
        devs = conn.execute(
            text(
                """
                SELECT device_id, device_type, position, is_aux, nominal_cycle_seconds, enabled, added_at
                FROM v2_line_devices ORDER BY device_id
                """
            )
        ).all()
        max_event = conn.execute(text("SELECT COALESCE(max(id), 0) FROM v2_line_events")).scalar_one()
    yield
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM v2_line_devices"))
        for d in devs:
            conn.execute(
                text(
                    """
                    INSERT INTO v2_line_devices
                        (device_id, device_type, position, is_aux, nominal_cycle_seconds, enabled, added_at)
                    VALUES (:id, :t, :pos, :aux, :cyc, :en, :at)
                    """
                ),
                {
                    "id": d.device_id,
                    "t": d.device_type,
                    "pos": d.position,
                    "aux": d.is_aux,
                    "cyc": d.nominal_cycle_seconds,
                    "en": d.enabled,
                    "at": d.added_at,
                },
            )
        for c in conf:
            conn.execute(
                text("UPDATE v2_line_config SET name = :n, speed_factor = :s WHERE line_id = :lid"),
                {"n": c.name, "s": c.speed_factor, "lid": c.line_id},
            )
        conn.execute(text("DELETE FROM v2_line_events WHERE id > :m"), {"m": max_event})


def test_initial_line_matches_spec(client, line_snapshot):
    r = client.get("/api/v2/line")
    assert r.status_code == 200
    body = r.json()
    assert body["line_id"] == "LINE-01"
    assert body["speed_factor"] == 1.0
    ids = [s["device_id"] for s in body["stations"]]
    assert ids == ["CONV-01", "CNC-01", "CNC-02", "ROB-01", "INSP-01", "CONV-02"]
    assert [s["position"] for s in body["stations"]] == [0, 1, 2, 3, 4, 5]
    assert [a["device_id"] for a in body["aux"]] == ["AIR-01", "PUMP-01"]
    assert body["bottleneck"] == {
        "device_id": "CNC-02",
        "nominal_cycle_seconds": 110.0,
        "effective_cycle_seconds": 110.0,
    }
    assert body["pace_per_hour"] == 32.7
    assert body["qualified_rate"] == 0.97
    assert body["blocked_by"] is None


def test_speed_factor_changes_pace_and_quality(client, line_snapshot):
    r = client.patch("/api/v2/line/speed", json={"speed_factor": 2.0})
    assert r.status_code == 200
    body = r.json()
    assert body["speed_factor"] == 2.0
    assert body["pace_per_hour"] == 65.5  # 3600 / (110/2)
    assert body["qualified_rate"] == 0.95  # 超速质量惩罚
    assert body["bottleneck"]["effective_cycle_seconds"] == 55.0

    r = client.patch("/api/v2/line/speed", json={"speed_factor": 0.5})
    assert r.status_code == 200
    assert r.json()["pace_per_hour"] == 16.4  # 3600 / 220
    assert r.json()["qualified_rate"] == 0.97

    bad = client.patch("/api/v2/line/speed", json={"speed_factor": 3.0})
    assert bad.status_code == 400 and bad.json()["code"] == "INVALID_PARAM"

    events = client.get("/api/v2/line/events", params={"page_size": 5}).json()
    assert any(e["event_type"] == "speed_changed" for e in events["items"])


def test_remove_bottleneck_raises_pace_and_constraints_hold(client, line_snapshot):
    # 删掉瓶颈 CNC-02：瓶颈换成 CNC-01 (90 s) → 40.0 件/h，位置自动收缩
    r = client.delete("/api/v2/line/devices/CNC-02")
    assert r.status_code == 200
    body = r.json()
    assert [s["device_id"] for s in body["stations"]] == ["CONV-01", "CNC-01", "ROB-01", "INSP-01", "CONV-02"]
    assert [s["position"] for s in body["stations"]] == [0, 1, 2, 3, 4]
    assert body["bottleneck"]["device_id"] == "CNC-01"
    assert body["pace_per_hour"] == 40.0

    # 再删 INSP-01：违反「必须保留 INSP」→ 409，且不产生变更
    blocked = client.delete("/api/v2/line/devices/INSP-01")
    assert blocked.status_code == 409
    assert blocked.json()["code"] == "VALIDATION_ERROR"
    assert "INSP" in blocked.json()["message"]

    # 辅助设备可直接删
    aux = client.delete("/api/v2/line/devices/AIR-01")
    assert aux.status_code == 200
    assert [a["device_id"] for a in aux.json()["aux"]] == ["PUMP-01"]

    # 不存在的设备 → 404
    assert client.delete("/api/v2/line/devices/CNC-99").status_code == 404


def test_add_device_ids_positions_and_pace(client, line_snapshot):
    # 追加 CNC（默认 100 s，小于瓶颈 110）→ 节拍不变
    r = client.post("/api/v2/line/devices", json={"device_type": "CNC"})
    assert r.status_code == 201
    body = r.json()
    created1 = body["created"]["device_id"]
    assert created1.startswith("CNC-") and created1.split("-")[1].isdigit()
    assert body["created"]["position"] == 6
    assert body["created"]["nominal_cycle_seconds"] == 100.0
    assert body["line"]["pace_per_hour"] == 32.7
    assert body["line"]["bottleneck"]["device_id"] == "CNC-02"

    # 删除后再加：ID 不复用（最大号取当前表 + 事件历史，沿验收脚本留下的进度继续递增），并支持插入到最前
    assert client.delete(f"/api/v2/line/devices/{created1}").status_code == 200
    r = client.post("/api/v2/line/devices", json={"device_type": "CNC", "insert_index": 0})
    assert r.status_code == 201
    body = r.json()
    created2 = body["created"]["device_id"]
    assert int(created2.split("-")[1]) > int(created1.split("-")[1]), f"ID 不应复用：{created1} → {created2}"
    assert body["created"]["position"] == 0
    stations = body["line"]["stations"]
    assert [s["device_id"] for s in stations][:3] == [created2, "CONV-01", "CNC-01"]
    assert [s["position"] for s in stations] == list(range(7))

    # 删掉原瓶颈 CNC-02 后，新加的 CNC（100 s）成为瓶颈 → 3600/100 = 36.0
    body = client.delete("/api/v2/line/devices/CNC-02").json()
    assert body["bottleneck"]["device_id"] == created2
    assert body["pace_per_hour"] == 36.0

    # 同类型辅助不能重复；非法类型 400；insert_index 越界 400
    assert client.post("/api/v2/line/devices", json={"device_type": "AIR"}).status_code == 409
    assert client.post("/api/v2/line/devices", json={"device_type": "LASER"}).status_code == 400
    assert client.post("/api/v2/line/devices", json={"device_type": "CNC", "insert_index": 99}).status_code == 400


def test_disable_station_blocks_line(client, line_snapshot):
    r = client.patch("/api/v2/line/devices/CNC-01", json={"enabled": False})
    assert r.status_code == 200
    body = r.json()
    assert body["blocked_by"] == "CNC-01"
    assert body["pace_per_hour"] == 0.0
    assert body["bottleneck"]["device_id"] == "CNC-02"

    # 辅助设备停用不影响节拍
    r = client.patch("/api/v2/line/devices/CNC-01", json={"enabled": True})
    assert r.json()["pace_per_hour"] == 32.7
    r = client.patch("/api/v2/line/devices/AIR-01", json={"enabled": False})
    assert r.status_code == 200
    assert r.json()["pace_per_hour"] == 32.7
    assert r.json()["blocked_by"] is None


def test_pure_model_anomaly_penalties_and_validation():
    cfg = line_config()
    stations = [
        {"device_id": "CONV-01", "device_type": "CONV", "position": 0, "nominal_cycle_seconds": 10},
        {"device_id": "CNC-01", "device_type": "CNC", "position": 1, "nominal_cycle_seconds": 90},
        {"device_id": "CNC-02", "device_type": "CNC", "position": 2, "nominal_cycle_seconds": 110},
    ]
    normal = compute_line_metrics(stations, 1.0, cfg=cfg)
    assert normal["pace_per_hour"] == 32.7

    # VIB_SPIKE：节拍 ×0.85，合格率 0.92
    vib = compute_line_metrics(stations, 1.0, anomalies=[("CNC-02", "VIB_SPIKE")], cfg=cfg)
    assert vib["pace_per_hour"] == round(32.7272727 * 0.85, 1)
    assert vib["qualified_rate"] == 0.92

    # 同线多台异常取最严一档（TEMP 0.75 / 0.90），不叠加
    both = compute_line_metrics(
        stations,
        1.0,
        anomalies=[("CNC-02", "VIB_SPIKE"), ("CNC-01", "TEMP_DRIFT")],
        cfg=cfg,
    )
    assert both["pace_per_hour"] == round(32.7272727 * 0.75, 1)
    assert both["qualified_rate"] == 0.90

    # 线速 2.0 + 超速质量惩罚（0.95）与异常惩罚取更严
    fast = compute_line_metrics(stations, 2.0, anomalies=[("CNC-02", "VIB_SPIKE")], cfg=cfg)
    assert fast["qualified_rate"] == 0.92
    assert fast["pace_per_hour"] == round(65.4545 * 0.85, 1)

    # 停用任一工位 → 整线阻塞
    stopped = [dict(s, enabled=False) if s["device_id"] == "CNC-01" else s for s in stations]
    blocked = compute_line_metrics(stopped, 1.0, cfg=cfg)
    assert blocked["pace_per_hour"] == 0.0
    assert blocked["blocked_by"] == "CNC-01"
