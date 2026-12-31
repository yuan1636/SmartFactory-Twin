"""V2 真实数据集加载与切分（只读 v2_device_telemetry，不生成任何假数据）。

口径（docs/spec_v2.md §3 / §8）：
- SKAB（CONV-01）：1 s 采样；数据由多个连续实验段组成，段间有分钟级空档，
  窗口构建必须按段分开、不能跨段拼接。按日期切分：
    train = 2020-02-08 + 2020-03-01，test = 2020-03-09（时间切分，不打乱）。
- PHM 2012（AIR-01）：3 个轴承、每文件 10 s；按轴承划分 train/test（不随机切分）。
- Milling（CNC-01）：167 行走刀，只做统计参考，不参与神经模型训练（见 D-88）。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from sqlalchemy import text
from sqlalchemy.orm import Session

SKAB_CHANNELS = ("temperature", "vibration", "current")
SKAB_GAP_SECONDS = 5
SKAB_TRAIN_DAYS = ("2020-02-08", "2020-03-01")
SKAB_TEST_DAY = "2020-03-09"

# PHM 2012 学习集 6 个轴承（全部入库）：按轴承划分 5 训 1 测（D-90）
RUL_TEST_BEARING = "Bearing3_1"
RUL_TRAIN_BEARINGS = ("Bearing1_1", "Bearing1_2", "Bearing2_1", "Bearing2_2", "Bearing3_2")
RUL_STEP_SECONDS = 10  # 每个文件 = 10 s


@dataclass
class Segment:
    seg_id: int
    dt: list  # list[datetime]，UTC
    ts: np.ndarray  # epoch 秒（float64），便于画图/切窗口
    values: np.ndarray  # (L, 3) float32，列顺序 = SKAB_CHANNELS
    anomaly: np.ndarray  # (L,) bool


def _to_segments(rows) -> list[Segment]:
    segs: list[Segment] = []
    cur_dt: list = []
    cur_val: list = []
    cur_anom: list = []
    prev = None
    for r in rows:
        if prev is None or (r.ts - prev).total_seconds() > SKAB_GAP_SECONDS:
            if cur_dt:
                segs.append(_make_segment(len(segs) + 1, cur_dt, cur_val, cur_anom))
            cur_dt, cur_val, cur_anom = [], [], []
        cur_dt.append(r.ts)
        cur_val.append((r.temperature, r.vibration, r.current))
        cur_anom.append(bool(r.is_anomaly) if r.is_anomaly is not None else False)
        prev = r.ts
    if cur_dt:
        segs.append(_make_segment(len(segs) + 1, cur_dt, cur_val, cur_anom))
    return segs


def _make_segment(seg_id: int, dt: list, values: list, anomaly: list) -> Segment:
    return Segment(
        seg_id=seg_id,
        dt=dt,
        ts=np.array([t.timestamp() for t in dt], dtype=np.float64),
        values=np.asarray(values, dtype=np.float32),
        anomaly=np.asarray(anomaly, dtype=bool),
    )


def load_skab_segments(db: Session) -> list[Segment]:
    rows = db.execute(
        text(
            "SELECT ts, temperature, vibration, current, is_anomaly "
            "FROM v2_device_telemetry WHERE dataset = 'skab' AND device_id = 'CONV-01' "
            "ORDER BY ts"
        )
    ).all()
    return _to_segments(rows)


def split_skab(segments: list[Segment]) -> tuple[list[Segment], list[Segment]]:
    """按日期（时间）切分：前两天的段做 train，最后一天做 test。"""
    train: list[Segment] = []
    test: list[Segment] = []
    for seg in segments:
        day = seg.dt[0].strftime("%Y-%m-%d")
        if day in SKAB_TRAIN_DAYS:
            train.append(seg)
        elif day == SKAB_TEST_DAY:
            test.append(seg)
    return train, test


def channel_mean_std(segments: list[Segment]) -> tuple[np.ndarray, np.ndarray]:
    rows = np.concatenate([s.values for s in segments], axis=0)
    mean = rows.mean(axis=0).astype(np.float32)
    std = rows.std(axis=0).astype(np.float32)
    std = np.where(std < 1e-6, 1.0, std).astype(np.float32)
    return mean, std


def forecast_windows(
    segments: list[Segment],
    x_len: int,
    y_len: int,
    stride: int,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """构造多步预测窗口（按段切开，不跨段）。

    返回 X (N, x_len, C)、Y (N, y_len, C)、win_end_ts (N,)（输入最后一拍的 epoch 秒）。
    原始值未归一化，归一化由调用方按 train 统计量做。
    """
    xs: list[np.ndarray] = []
    ys: list[np.ndarray] = []
    ends: list[float] = []
    for seg in segments:
        L = len(seg.values)
        for s in range(0, L - x_len - y_len + 1, stride):
            xs.append(seg.values[s : s + x_len])
            ys.append(seg.values[s + x_len : s + x_len + y_len])
            ends.append(float(seg.ts[s + x_len - 1]))
    if not xs:
        c = segments[0].values.shape[1] if segments else 3
        return (
            np.zeros((0, x_len, c), dtype=np.float32),
            np.zeros((0, y_len, c), dtype=np.float32),
            np.zeros((0,), dtype=np.float64),
        )
    return (
        np.stack(xs).astype(np.float32),
        np.stack(ys).astype(np.float32),
        np.asarray(ends, dtype=np.float64),
    )


def anomaly_windows(
    segments: list[Segment],
    win: int,
    stride: int,
    normal_only: bool = False,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, list]:
    """构造异常检测滑窗（窗尾对齐）。

    返回 X (N, win, C)、y (N,) 窗尾点的真实异常标签、end_ts (N,) 窗尾 epoch 秒、dt_list。
    normal_only=True 时只保留「窗内所有点均为正常」的窗口（无监督训练集）。
    """
    xs: list[np.ndarray] = []
    ys: list[np.ndarray] = []
    ts_list: list[float] = []
    dt_list: list = []
    for seg in segments:
        L = len(seg.values)
        if L < win:
            continue
        for s in range(0, L - win + 1, stride):
            e = s + win - 1
            if normal_only and bool(seg.anomaly[s : e + 1].any()):
                continue
            xs.append(seg.values[s : e + 1])
            ys.append(bool(seg.anomaly[e]))
            ts_list.append(float(seg.ts[e]))
            dt_list.append(seg.dt)
    if not xs:
        c = segments[0].values.shape[1] if segments else 3
        return (
            np.zeros((0, win, c), dtype=np.float32),
            np.zeros((0,), dtype=bool),
            np.zeros((0,), dtype=np.float64),
            [],
        )
    return (
        np.stack(xs).astype(np.float32),
        np.asarray(ys, dtype=bool),
        np.asarray(ts_list, dtype=np.float64),
        dt_list,
    )


def load_phm_bearings(db: Session) -> dict[str, dict]:
    """PHM 2012 三个轴承：按时间排序，RUL 以「剩余步数」计（1 步 = 10 s，最后一行 RUL=0）。"""
    rows = db.execute(
        text(
            "SELECT ts, vibration, extra->>'bearing' AS bearing "
            "FROM v2_device_telemetry WHERE dataset = 'phm2012' ORDER BY ts"
        )
    ).all()
    grouped: dict[str, list] = {}
    for r in rows:
        grouped.setdefault(r.bearing or "unknown", []).append((r.ts, float(r.vibration)))
    out: dict[str, dict] = {}
    for bearing, items in grouped.items():
        items.sort(key=lambda x: x[0])
        dt = [x[0] for x in items]
        vib = np.asarray([x[1] for x in items], dtype=np.float32)
        n = len(vib)
        rul = np.arange(n - 1, -1, -1, dtype=np.float32)  # 剩余步数（10 s / 步）
        out[bearing] = {"dt": dt, "vib": vib, "rul": rul}
    return out


def rul_windows(bearing_data: dict, win: int, stride: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, list]:
    """RUL 滑窗：X (N, win, 1) 原始振动，y (N,) 窗尾点的真实 RUL（步），end_ts，dt。"""
    vib = bearing_data["vib"]
    rul = bearing_data["rul"]
    dt = bearing_data["dt"]
    xs, ys, ts = [], [], []
    L = len(vib)
    for s in range(0, L - win + 1, stride):
        e = s + win - 1
        xs.append(vib[s : e + 1])
        ys.append(float(rul[e]))
        ts.append(dt[e].timestamp())
    if not xs:
        return (
            np.zeros((0, win, 1), dtype=np.float32),
            np.zeros((0,), dtype=np.float32),
            np.zeros((0,), dtype=np.float64),
            dt,
        )
    return (
        np.stack(xs)[..., None].astype(np.float32),
        np.asarray(ys, dtype=np.float32),
        np.asarray(ts, dtype=np.float64),
        dt,
    )

# SKAB 原始 8 路真实通道（温度/振动×2/电流/电压/压力/热电偶/流量）；
# 平台四指标只映射了 temp/vibration/current，异常判别主要靠 extra 里的其余通道（D-89）。
SKAB_FULL_CHANNELS = (
    "temperature",
    "acc1",
    "acc2",
    "current",
    "voltage",
    "pressure",
    "thermocouple",
    "flow",
)


def load_skab_full_segments(db: Session) -> tuple[list[Segment], tuple[str, ...]]:
    """SKAB 全通道（8 路）连续段：异常检测/预测之外的分析用，字段全部来自真实数据。"""
    rows = db.execute(
        text(
            "SELECT ts, temperature, vibration, current, is_anomaly, extra "
            "FROM v2_device_telemetry WHERE dataset = 'skab' AND device_id = 'CONV-01' ORDER BY ts"
        )
    ).all()
    segs: list[Segment] = []
    cur_dt: list = []
    cur_val: list = []
    cur_anom: list = []
    prev = None
    for r in rows:
        if prev is None or (r.ts - prev).total_seconds() > SKAB_GAP_SECONDS:
            if cur_dt:
                segs.append(_make_segment(len(segs) + 1, cur_dt, cur_val, cur_anom))
            cur_dt, cur_val, cur_anom = [], [], []
        ex = r.extra or {}
        cur_dt.append(r.ts)
        cur_val.append(
            (
                float(r.temperature),
                float(r.vibration),
                float(ex.get("Accelerometer2RMS", 0.0)),
                float(r.current),
                float(ex.get("Voltage", 0.0)),
                float(ex.get("Pressure", 0.0)),
                float(ex.get("Thermocouple", 0.0)),
                float(ex.get("Volume Flow RateRMS", 0.0)),
            )
        )
        cur_anom.append(bool(r.is_anomaly) if r.is_anomaly is not None else False)
        prev = r.ts
    if cur_dt:
        segs.append(_make_segment(len(segs) + 1, cur_dt, cur_val, cur_anom))
    return segs, SKAB_FULL_CHANNELS
