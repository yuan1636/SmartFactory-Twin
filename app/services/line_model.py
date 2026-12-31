"""V2 单线节拍模型（docs/spec_v2.md §2.2）。

纯函数，不碰数据库；路由层负责读设备与异常，传进来算。

核心口径：
- 生产工位串行：稳定节拍 = 瓶颈工位节拍（max(nominal_cycle / speed)）
- 任一生产工位不可用（未启用 或 最新运行状态不是 RUNNING）→ 整线阻塞，pace=0
- 异常惩罚同线取最严一档，不叠加
- 超速质量惩罚：speed <= 1.0 用基准合格率；speed > 1.0 每 +1.0 扣 0.02
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parents[2]
LINE_CONFIG_PATH = BASE_DIR / "config" / "v2" / "line.json"


@lru_cache(maxsize=1)
def line_config() -> dict[str, Any]:
    """节拍/约束配置（config/v2/line.json 的唯一读取口）。"""
    return json.loads(LINE_CONFIG_PATH.read_text(encoding="utf-8"))


def compute_line_metrics(
    stations: list[dict[str, Any]],
    speed_factor: float,
    *,
    anomalies: list[tuple[str, str]] | None = None,
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """根据生产工位、线速倍率、活跃异常，算出瓶颈/节拍/合格率/阻塞点。

    stations 每项：device_id, station_type/device_type, position, nominal_cycle_seconds,
    enabled (default True), status (default "RUNNING")。
    """
    cfg = cfg or line_config()
    if not stations:
        return {
            "bottleneck": None,
            "pace_per_hour": 0.0,
            "qualified_rate": 0.0,
            "blocked_by": None,
        }

    ordered = sorted(stations, key=lambda s: s["position"])
    effective = []
    for s in ordered:
        nominal = float(s["nominal_cycle_seconds"])
        eff = nominal / float(speed_factor)
        effective.append((s, eff))

    bottleneck_station, bottleneck_cycle = max(effective, key=lambda x: x[1])

    # 不可用：未启用，或最新运行状态不是 RUNNING
    blocked_by = None
    for s in ordered:
        if not bool(s.get("enabled", True)) or str(s.get("status", "RUNNING")) != "RUNNING":
            blocked_by = s["device_id"]
            break

    base_rate = float(cfg["base_qualified_rate"])
    rate = base_rate
    if speed_factor > 1.0:
        rate = max(0.0, base_rate - (speed_factor - 1.0) * float(cfg["speed_quality_penalty_per_unit"]))

    pace_multiplier = 1.0
    penalties = cfg["anomaly_penalty"]
    station_ids = {s["device_id"] for s in ordered}
    for device_id, anomaly_type in anomalies or []:
        if device_id not in station_ids:
            continue
        rule = penalties.get(anomaly_type)
        if not rule:
            continue
        pace_multiplier = min(pace_multiplier, float(rule["pace"]))
        rate = min(rate, float(rule["qualified_rate"]))

    base_pace = 3600.0 / bottleneck_cycle
    pace = 0.0 if blocked_by is not None else base_pace * pace_multiplier

    return {
        "bottleneck": {
            "device_id": bottleneck_station["device_id"],
            "nominal_cycle_seconds": float(bottleneck_station["nominal_cycle_seconds"]),
            "effective_cycle_seconds": round(bottleneck_cycle, 4),
        },
        "pace_per_hour": round(pace, 1),
        "qualified_rate": round(rate, 4),
        "blocked_by": blocked_by,
    }
