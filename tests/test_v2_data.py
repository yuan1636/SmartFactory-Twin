"""V2 数据层测试（P1）：真实数据集入库结果、遥测接口、回放控制。

约定与 conftest 一致：真库、只用 v2_* 表，不动 V1 数据。
入库数据来自三个真实数据集（SKAB / NASA Milling / PHM 2012），
断言行数用 ≥ 而不是 ==，避免换原始文件后脆弱；具体数字以当前入库结果为准。
"""

from __future__ import annotations

import time
from datetime import datetime, timezone

from sqlalchemy import text

from app.db import engine

UTC = timezone.utc


def test_v2_datasets_lists_three_real_datasets(client):
    r = client.get("/api/v2/datasets")
    assert r.status_code == 200
    body = r.json()
    items = {i["dataset"]: i for i in body["items"]}
    assert set(items) == {"skab", "milling", "phm2012"}
    assert body["total_rows"] > 45000

    skab = items["skab"]
    assert skab["rows"] == 45516
    assert skab["start"] == "2020-02-08T13:30:47+00:00"
    assert skab["end"] == "2020-03-09T17:14:09+00:00"
    assert skab["anomaly_points"] == 13067
    # 真实通道映射：温度/振动/电流有值，转速通道数据集没有 → 必须全空
    assert skab["channel_points"]["temperature"] == skab["rows"]
    assert skab["channel_points"]["vibration"] == skab["rows"]
    assert skab["channel_points"]["current"] == skab["rows"]
    assert skab["channel_points"]["speed"] == 0

    milling = items["milling"]
    assert milling["rows"] == 167
    assert milling["channel_points"]["vibration"] == 167
    assert milling["channel_points"]["temperature"] == 0
    assert milling["channel_points"]["speed"] == 0

    phm = items["phm2012"]
    # PHM 2012 学习集 6 个轴承全部入库（D-90：原先只稀疏检出 3 个轴承 2297 行）
    assert phm["rows"] == 7534
    assert phm["channel_points"]["vibration"] == 7534
    assert phm["channel_points"]["temperature"] == 0


def test_v2_telemetry_returns_real_values_and_no_fake_speed(client):
    r = client.get(
        "/api/v2/telemetry",
        params={
            "dataset": "skab",
            "start": "2020-03-01T15:40:00Z",
            "end": "2020-03-01T16:40:00Z",
            "limit": 50,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["count"] > 0
    assert body["total"] >= body["count"]
    for p in body["points"]:
        assert p["dataset"] == "skab"
        assert p["device_id"] == "CONV-01"
        assert p["temperature"] is not None
        assert p["vibration"] is not None
        assert p["current"] is not None
        # 数据集没有转速通道：不拿随机数补，保持 null
        assert p["speed"] is None
        assert p["is_anomaly"] in (True, False)


def test_v2_telemetry_milling_has_no_absurd_outliers(client):
    """mill.mat 里 2 个坏 run 的 1e32/2771 量级样本已被清理，接口不能出现 1e30 级数值。"""
    r = client.get("/api/v2/telemetry", params={"dataset": "milling", "limit": 5000})
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 167
    assert body["count"] == 167
    vib = [p["vibration"] for p in body["points"] if p["vibration"] is not None]
    cur = [p["current"] for p in body["points"] if p["current"] is not None]
    assert vib and max(vib) < 10
    assert cur and max(cur) < 10


def test_v2_telemetry_query_guards(client):
    # 两参数都不给 → 400
    assert client.get("/api/v2/telemetry").status_code == 400
    # 只给 start → 400
    assert client.get("/api/v2/telemetry", params={"dataset": "skab", "start": "2020-03-01T15:40:00Z"}).status_code == 400
    # 跨度 > 24h → 400
    assert (
        client.get(
            "/api/v2/telemetry",
            params={"dataset": "skab", "start": "2020-02-01T00:00:00Z", "end": "2020-03-01T00:00:00Z"},
        ).status_code
        == 400
    )
    # limit 超上限 → 400
    assert (
        client.get(
            "/api/v2/telemetry",
            params={
                "dataset": "skab",
                "start": "2020-03-01T00:00:00Z",
                "end": "2020-03-01T01:00:00Z",
                "limit": 5001,
            },
        ).status_code
        == 400
    )
    # 未知数据集 → 空结果，不是 500
    r = client.get("/api/v2/telemetry", params={"dataset": "nope"})
    assert r.status_code == 200 and r.json()["count"] == 0


def test_v2_replay_control_lifecycle(client, db_exec):
    with engine.begin() as conn:
        before = conn.execute(text("SELECT dataset, cursor_ts, playing, speed_multiplier FROM v2_replay_state WHERE id = 1")).one()
    try:
        # 先回到数据集起点并暂停，保证用例从确定状态开始
        client.post("/api/v2/replay", json={"action": "pause"})
        client.post("/api/v2/replay", json={"action": "seek", "at": "2020-02-08T13:30:47Z"})
        r = client.post("/api/v2/replay", json={"action": "play", "dataset": "skab"})
        assert r.status_code == 200
        st = r.json()
        assert st["playing"] is True
        assert st["dataset"] == "skab"
        assert st["cursor_ts"] == "2020-02-08T13:30:47+00:00"

        time.sleep(1.2)
        s1 = client.get("/api/v2/replay").json()
        c1 = datetime.fromisoformat(s1["cursor_ts"])
        c0 = datetime.fromisoformat(st["cursor_ts"])
        assert (c1 - c0).total_seconds() >= 1

        # 4 倍速
        assert client.post("/api/v2/replay", json={"action": "speed", "speed_multiplier": 4}).status_code == 200
        s2 = client.get("/api/v2/replay").json()
        assert s2["speed_multiplier"] == 4.0
        time.sleep(1.2)
        s3 = client.get("/api/v2/replay").json()
        delta = (datetime.fromisoformat(s3["cursor_ts"]) - datetime.fromisoformat(s2["cursor_ts"])).total_seconds()
        assert delta >= 3.5  # 4x 下 1.2 秒至少推进 3.5 秒

        # seek 到中间并暂停
        r = client.post("/api/v2/replay", json={"action": "seek", "at": "2020-02-20T00:00:00Z"})
        assert r.json()["cursor_ts"] == "2020-02-20T00:00:00+00:00"
        r = client.post("/api/v2/replay", json={"action": "pause"})
        assert r.json()["playing"] is False
        time.sleep(1.0)
        stayed = client.get("/api/v2/replay").json()
        assert stayed["cursor_ts"] == "2020-02-20T00:00:00+00:00"

        # 非法倍速 → 400
        bad = client.post("/api/v2/replay", json={"action": "speed", "speed_multiplier": 2})
        assert bad.status_code == 400 and bad.json()["code"] == "INVALID_PARAM"
    finally:
        db_exec(
            "UPDATE v2_replay_state SET dataset = :dataset, cursor_ts = :cursor, playing = :playing, "
            "speed_multiplier = :speed, updated_at = now() WHERE id = 1",
            {
                "dataset": before.dataset,
                "cursor": before.cursor_ts,
                "playing": bool(before.playing),
                "speed": float(before.speed_multiplier),
            },
        )
