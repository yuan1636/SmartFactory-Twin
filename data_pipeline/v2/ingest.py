"""V2 真实数据集入库（规格 docs/spec_v2.md §3）。

三个数据集：SKAB（异常/预测）、NASA Milling（刀具磨损）、PHM 2012（RUL）。
列名与设备归属全部读 config/v2/datasets.json，代码不写死。
所有行入库 v2_device_telemetry；重复入库用 ON CONFLICT DO NOTHING 幂等。

用法（仓库根目录）：
    .venv/Scripts/python.exe -m data_pipeline.v2.ingest skab
    .venv/Scripts/python.exe -m data_pipeline.v2.ingest milling
    .venv/Scripts/python.exe -m data_pipeline.v2.ingest phm2012
    .venv/Scripts/python.exe -m data_pipeline.v2.ingest all
可加 --reset：先删该 dataset 的已有行再入库。
"""

from __future__ import annotations

import argparse
import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np
import pandas as pd
from sqlalchemy import text

from app.db import SessionLocal

BASE_DIR = Path(__file__).resolve().parents[2]
CONFIG_PATH = BASE_DIR / "config" / "v2" / "datasets.json"
UTC = timezone.utc

INSERT_SQL = text(
    """
    INSERT INTO v2_device_telemetry
        (device_id, ts, temperature, vibration, current, speed,
         running_status, dataset, is_anomaly, extra)
    VALUES
        (:device_id, :ts, :temperature, :vibration, :current, :speed,
         :running_status, :dataset, :is_anomaly, CAST(:extra AS JSONB))
    ON CONFLICT (device_id, ts) DO NOTHING
    """
)


def load_config() -> dict[str, Any]:
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def _num(value: Any) -> float | None:
    """把 numpy / pandas 的标量与 NaN 转成 Python float / None。"""
    if value is None:
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else f


def _write_rows(rows: list[dict[str, Any]], dataset: str, reset: bool = False) -> int:
    """写库；reset=True 时先删该 dataset 旧行。返回写入行数（不保证全部为新插入）。"""
    if not rows:
        return 0
    with SessionLocal() as db:
        if reset:
            db.execute(text("DELETE FROM v2_device_telemetry WHERE dataset = :ds"), {"ds": dataset})
            db.commit()
        batch = 2000
        for i in range(0, len(rows), batch):
            chunk = rows[i : i + batch]
            db.execute(INSERT_SQL, chunk)
        db.commit()
        written = db.execute(
            text("SELECT count(*) FROM v2_device_telemetry WHERE dataset = :ds"), {"ds": dataset}
        ).scalar_one()
    return written


# ---------------------------------------------------------------------------
# SKAB
# ---------------------------------------------------------------------------
def parse_skab(cfg: dict[str, Any]) -> Iterable[dict[str, Any]]:
    raw = BASE_DIR / cfg["raw_dir"]
    globs = cfg["glob"]
    sep = cfg.get("sep", ";")
    channels = cfg["channels"]
    extra_cols = [c for c in cfg.get("extra_cols", []) if c]
    label_col = cfg.get("label_col")

    for pattern in globs:
        for path in sorted(raw.glob(pattern)):
            df = pd.read_csv(path, sep=sep)
            df.columns = [str(c).strip().lstrip("\ufeff") for c in df.columns]
            if cfg["timestamp_col"] not in df.columns:
                print(f"[skab] 跳过（无时间戳列） {path}")
                continue
            ts_series = pd.to_datetime(df[cfg["timestamp_col"]], errors="coerce")
            names = [c for c in df.columns if c not in (cfg["timestamp_col"], label_col)]
            for i in range(len(df)):
                ts = ts_series.iloc[i]
                if pd.isna(ts):
                    continue
                ts_utc = ts.to_pydatetime().replace(tzinfo=UTC)
                is_anomaly: bool | None
                if label_col and label_col in df.columns:
                    val = _num(df.at[i, label_col])
                    is_anomaly = None if val is None else bool(int(val))
                else:
                    is_anomaly = None
                extra: dict[str, Any] = {"file": path.name}
                for col in extra_cols:
                    if col in df.columns:
                        v = _num(df.at[i, col])
                        if v is not None:
                            extra[col] = v
                # 数值型通道列也放进 extra，保留原始可追溯
                extra["cols"] = sorted(names)
                yield {
                    "device_id": cfg["device_id"],
                    "ts": ts_utc,
                    "temperature": _num(df.at[i, channels["temperature"]]) if channels.get("temperature") else None,
                    "vibration": _num(df.at[i, channels["vibration"]]) if channels.get("vibration") else None,
                    "current": _num(df.at[i, channels["current"]]) if channels.get("current") else None,
                    "speed": _num(df.at[i, channels["speed"]]) if channels.get("speed") else None,
                    "running_status": "RUNNING",
                    "dataset": "skab",
                    "is_anomaly": is_anomaly,
                    "extra": json.dumps(extra, ensure_ascii=False),
                }


# ---------------------------------------------------------------------------
# NASA / UC Berkeley Milling
# ---------------------------------------------------------------------------
def parse_milling(cfg: dict[str, Any]) -> Iterable[dict[str, Any]]:
    import scipy.io as sio

    raw = BASE_DIR / cfg["raw_dir"] / cfg["mat_file"]
    data = sio.loadmat(raw, squeeze_me=True, struct_as_record=False)
    mill = data["mill"]
    origin = datetime.fromisoformat(cfg["time_origin"].replace("Z", "+00:00"))
    step = float(cfg.get("time_step_seconds", 10))

    def _rms(arr: Any) -> tuple[float | None, bool]:
        """返回 (RMS, 是否有异常值被剔除)。

        mill.mat 有 2 次走刀（case2/run1、case12/run1）整段是坏值（1e29~1e34、
        2771 量级），不剔除会把均值拉到 1e32。阈值 1000（正常通道 <10）只过滤
        明显损坏的样本，剔除过半则整段判为损坏返回 None，并在 extra 标 quality。
        """
        if arr is None:
            return None, False
        a = np.asarray(arr, dtype=float).ravel()
        a = a[np.isfinite(a)]
        if a.size == 0:
            return None, True
        clean = a[np.abs(a) <= 1000.0]
        if clean.size < 0.5 * a.size:
            return None, True
        rms = float(np.sqrt(np.mean(np.square(clean))))
        return rms, clean.size != a.size

    for idx, m in enumerate(mill):
        vib_spindle, vib_bad = _rms(getattr(m, "vib_spindle", None))
        smc_ac, ac_bad = _rms(getattr(m, "smcAC", None))
        extra: dict[str, Any] = {
            "case": int(getattr(m, "case", 0)),
            "run": int(getattr(m, "run", 0)),
            "vb": _num(getattr(m, "VB", None)),
            "duration": _num(getattr(m, "time", None)),
            "doc": _num(getattr(m, "DOC", None)),
            "feed": _num(getattr(m, "feed", None)),
            "material": int(getattr(m, "material", 0) or 0),
            "vib_table_rms": _rms(getattr(m, "vib_table", None))[0],
            "smcDC_rms": _rms(getattr(m, "smcDC", None))[0],
            "AE_spindle_rms": _rms(getattr(m, "AE_spindle", None))[0],
            "AE_table_rms": _rms(getattr(m, "AE_table", None))[0],
        }
        if vib_bad or ac_bad:
            extra["quality"] = "corrupted_run"
        extra = {k: v for k, v in extra.items() if v is not None}
        yield {
            "device_id": cfg["device_id"],
            "ts": origin + timedelta(seconds=idx * step),
            "temperature": None,
            "vibration": vib_spindle,
            "current": smc_ac,
            "speed": None,
            "running_status": "RUNNING",
            "dataset": "milling",
            "is_anomaly": None,
            "extra": json.dumps(extra, ensure_ascii=False),
        }


# ---------------------------------------------------------------------------
# PHM 2012 Bearing (FEMTO-ST)
# ---------------------------------------------------------------------------
def parse_phm2012(cfg: dict[str, Any]) -> Iterable[dict[str, Any]]:
    raw = BASE_DIR / cfg["raw_dir"]
    origin = datetime.fromisoformat(cfg["time_origin"].replace("Z", "+00:00"))
    step = float(cfg.get("time_step_seconds", 10))
    stagger = float(cfg.get("bearing_stagger_days", 0))
    pattern = cfg.get("bearing_glob", "Learning_set/*/acc_*.csv")

    files = sorted(raw.glob(pattern))
    # 按轴承分组，同一轴承内按文件名（acc_00001...）排序
    bearings: dict[str, list[Path]] = {}
    for path in files:
        bearings.setdefault(path.parent.name, []).append(path)

    for b_idx, (bearing, paths) in enumerate(sorted(bearings.items())):
        base = origin + timedelta(days=b_idx * stagger)
        for f_idx, path in enumerate(sorted(paths)):
            # 文件无表头：前 3 列是时/分/秒，最后一列之后两列是加速度，中间可能有采样计数
            arr = pd.read_csv(path, header=None).to_numpy()
            if arr.size == 0:
                continue
            vals = np.asarray(arr, dtype=float)[:, -2:]  # 最后两列：两路加速度
            vals = vals[np.isfinite(vals).all(axis=1)]
            if vals.size == 0:
                continue
            rms_x = float(np.sqrt(np.mean(vals[:, 0] ** 2)))
            rms_y = float(np.sqrt(np.mean(vals[:, 1] ** 2)))
            vibration = float(np.sqrt((rms_x**2 + rms_y**2) / 2))
            extra = {
                "bearing": bearing,
                "file": path.name,
                "rms_x": round(rms_x, 6),
                "rms_y": round(rms_y, 6),
                "n_samples": int(vals.shape[0]),
            }
            yield {
                "device_id": cfg["device_id"],
                "ts": base + timedelta(seconds=f_idx * step),
                "temperature": None,
                "vibration": vibration,
                "current": None,
                "speed": None,
                "running_status": "RUNNING",
                "dataset": "phm2012",
                "is_anomaly": None,
                "extra": json.dumps(extra, ensure_ascii=False),
            }


PARSERS = {"skab": parse_skab, "milling": parse_milling, "phm2012": parse_phm2012}


def ingest(name: str, reset: bool = False) -> int:
    config = load_config()["datasets"]
    if name not in config:
        raise SystemExit(f"未知数据集 {name}，可选：{', '.join(config)}")
    rows = list(PARSERS[name](config[name]))
    written = _write_rows(rows, name, reset=reset)
    print(f"[{name}] 解析 {len(rows)} 行，库内该数据集现有 {written} 行")
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description="V2 真实数据集入库")
    parser.add_argument("dataset", choices=["skab", "milling", "phm2012", "all"])
    parser.add_argument("--reset", action="store_true", help="先删除该数据集已有行")
    args = parser.parse_args()
    names = list(PARSERS) if args.dataset == "all" else [args.dataset]
    for name in names:
        ingest(name, reset=args.reset)


if __name__ == "__main__":
    main()
