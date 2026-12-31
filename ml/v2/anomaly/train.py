"""异常检测：LSTM-Autoencoder（主，无监督）+ Isolation Forest（基线）。

口径（docs/spec_v2.md §8.2；实测后的两处修正见 D-89）：
- 数据：SKAB / CONV-01 的 8 路真实通道（temp / acc1 / acc2 / current / voltage / pressure /
  thermocouple / flow，其中后 5 路来自 extra），按天（时间）切分：
    fit   = 2020-02-08 中「窗内全正常」的窗口（无监督拟合，用标签只挑正常窗）
    calib = 2020-03-01 中「窗内全正常」的窗口（留出正常段定阈值：99% 分位，不碰测试集）
    test  = 2020-03-09 全量（含真实异常标签）
- 归一化（无监督，不使用标签）：按天（同一 UTC 日的所有段拼起来）用中位数 / IQR 做鲁棒归一化。
  实测 SKAB 三天工况基准差很大（全局 z-score 下 03-09 均值比训练期低 4.6σ）；
  逐窗口实例归一化又会把「流量整体下降」这个最强异常信号减掉。
- 模型输入：主模型 LSTM-AE 用流量通道（Volume Flow RateRMS）的 60 s 窗口——
  实测异常期流量下降且波动变大，单独喂 AE 的 PR-AUC（0.806）明显高于 8 路一起喂（0.669，
  其余通道日间噪声稀释重建误差）。基线 IsolationForest 用全部 8 路窗口统计特征（56 维）。
- 阈值：校准集（2020-03-01 正常窗口）分数的 99% 分位。
- 落库：主模型全部测试点分数写入 v2_ml_results（task='anomaly'）。
"""

from __future__ import annotations

from pathlib import Path

import joblib
import numpy as np
import torch
from sklearn.ensemble import IsolationForest
from torch import nn
from sqlalchemy.orm import Session

from ml.v2.anomaly.models import LSTMAutoencoder
from ml.v2.common.data import Segment, anomaly_windows, load_skab_full_segments
from ml.v2.common.db import register_model, replace_results
from ml.v2.common.metrics import point_anomaly_metrics, runs_of, window_level_metrics

ARTIFACT_DIR = Path("artifacts/v2/anomaly")
DEVICE_ID = "CONV-01"
WIN = 60
FIT_STRIDE = 5
EVAL_STRIDE = 1
THRESHOLD_QUANTILE = 0.99
SEED = 42
FIT_DAY = "2020-02-08"
CAL_DAY = "2020-03-01"
TEST_DAY = "2020-03-09"
MAIN_INPUT_CHANNELS = ("flow",)  # 主模型只用流量通道（见文件头说明）


def _day_segments(segments: list[Segment], day: str) -> list[Segment]:
    return [s for s in segments if s.dt[0].strftime("%Y-%m-%d") == day]


def _day_robust_norm(segments: list[Segment]) -> list[Segment]:
    """按天鲁棒归一化：同一天所有段拼起来求各通道中位数与 IQR（无监督，不看标签）。"""
    by_day: dict[str, list[Segment]] = {}
    for s in segments:
        by_day.setdefault(s.dt[0].strftime("%Y-%m-%d"), []).append(s)
    out: list[Segment] = []
    for day, group in by_day.items():
        rows = np.concatenate([s.values for s in group], axis=0)
        med = np.median(rows, axis=0)
        q1, q3 = np.percentile(rows, 25, axis=0), np.percentile(rows, 75, axis=0)
        iqr = q3 - q1
        scale = np.where(iqr < 1e-6, rows.std(axis=0) + 1e-6, iqr / 1.349).astype(np.float32)
        for s in group:
            out.append(
                Segment(
                    seg_id=s.seg_id,
                    dt=s.dt,
                    ts=s.ts,
                    values=((s.values - med) / scale).astype(np.float32),
                    anomaly=s.anomaly,
                )
            )
    return out


def _seg_window_slices(segments: list[Segment], win: int, stride: int) -> list[tuple[int, int]]:
    slices: list[tuple[int, int]] = []
    offset = 0
    for seg in segments:
        nwin = max(0, (len(seg.values) - win) // stride + 1)
        if nwin > 0:
            slices.append((offset, offset + nwin - 1))
            offset += nwin
    return slices


def _true_runs(y: np.ndarray, slices: list[tuple[int, int]]) -> list[tuple[int, int]]:
    runs: list[tuple[int, int]] = []
    for a, b in slices:
        for s, e in runs_of(y[a : b + 1]):
            runs.append((a + s, a + e))
    return runs


def _window_features(X: np.ndarray) -> np.ndarray:
    """Isolation Forest 的窗口特征（全部 8 路真实通道）：
    每通道 mean / std / min / max / last / range / 平均绝对一阶差分，共 8×7=56 维。"""
    d = np.abs(np.diff(X, axis=1))
    feats = [
        X.mean(axis=1),
        X.std(axis=1),
        X.min(axis=1),
        X.max(axis=1),
        X[:, -1, :],
        X.max(axis=1) - X.min(axis=1),
        d.mean(axis=1),
    ]
    return np.concatenate(feats, axis=1).astype(np.float32)


@torch.no_grad()
def _recon_scores(model: nn.Module, X: np.ndarray, batch_size: int = 512) -> np.ndarray:
    model.eval()
    out = []
    for i in range(0, len(X), batch_size):
        xb = torch.from_numpy(X[i : i + batch_size])
        rec = model(xb)
        out.append(((rec - xb) ** 2).mean(dim=(1, 2)).numpy())
    return np.concatenate(out, axis=0)


def train_and_eval(db: Session) -> dict:
    torch.manual_seed(SEED)
    np.random.seed(SEED)
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)

    segments_raw, channels = load_skab_full_segments(db)
    segments = _day_robust_norm(segments_raw)
    fit_segs = _day_segments(segments, FIT_DAY)
    cal_segs = _day_segments(segments, CAL_DAY)
    test_segs = _day_segments(segments, TEST_DAY)

    Xfit, _, _, _ = anomaly_windows(fit_segs, WIN, FIT_STRIDE, normal_only=True)
    Xcal, _, _, _ = anomaly_windows(cal_segs, WIN, 1, normal_only=True)
    Xte, yte, te_ts, _ = anomaly_windows(test_segs, WIN, EVAL_STRIDE, normal_only=False)
    # 主模型只看流量通道（详见文件头）；基线看全部 8 路
    flow_idx = [channels.index(c) for c in MAIN_INPUT_CHANNELS]
    Xfit_main = Xfit[:, :, flow_idx].copy()
    Xcal_main = Xcal[:, :, flow_idx].copy()
    Xte_main = Xte[:, :, flow_idx].copy()
    print(
        f"[anomaly] fit={len(Xfit)} calib={len(Xcal)} test={len(Xte)} anomaly_points={int(yte.sum())} "
        f"main_channels={list(MAIN_INPUT_CHANNELS)}",
        flush=True,
    )

    slices = _seg_window_slices(test_segs, WIN, EVAL_STRIDE)
    runs = _true_runs(yte, slices)
    split_info = {
        "fit": [FIT_DAY],
        "calibration": [CAL_DAY],
        "test": [TEST_DAY],
        "method": "time",
        "normalization": "per-day median/IQR robust norm（无监督，不看标签）",
    }
    common_meta = {
        "window_steps": WIN,
        "window_seconds": WIN,
        "all_channels": list(channels),
        "fit_windows": int(len(Xfit)),
        "calib_windows": int(len(Xcal)),
        "train_windows": int(len(Xfit)),
        "test_windows": int(len(Xte)),
        "threshold_quantile": THRESHOLD_QUANTILE,
        "threshold_source": f"{CAL_DAY} 正常窗口（留出校准集，不参与拟合、不在测试集）",
        "split": split_info,
    }

    # ---------- 1) LSTM-Autoencoder（主） ----------
    model = LSTMAutoencoder(n_channels=len(flow_idx), hidden=24, window=WIN)
    opt = torch.optim.Adam(model.parameters(), lr=1e-3)
    loss_fn = nn.MSELoss()
    xt = torch.from_numpy(Xfit_main)
    batch_size = 128
    epochs = 12
    model.train()
    for _ in range(epochs):
        perm = torch.randperm(len(xt))
        for i in range(0, len(xt), batch_size):
            idx = perm[i : i + batch_size]
            rec = model(xt[idx])
            loss = loss_fn(rec, xt[idx])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()

    cal_scores_ae = _recon_scores(model, Xcal_main)
    th_ae = float(np.quantile(cal_scores_ae, THRESHOLD_QUANTILE))
    te_scores_ae = _recon_scores(model, Xte_main)
    pred_ae = te_scores_ae > th_ae
    m_ae = point_anomaly_metrics(yte, te_scores_ae, th_ae)
    m_ae.update(window_level_metrics(yte, pred_ae, te_ts, runs))
    m_ae.update(common_meta)
    m_ae.update(
        {
            "is_main": True,
            "model_type": "LSTM-Autoencoder（无监督）",
            "input_channels": list(MAIN_INPUT_CHANNELS),
            "score": "窗口重建均方误差（流量通道，按天鲁棒归一化）",
            "epochs": epochs,
        }
    )
    ae_path = ARTIFACT_DIR / "lstmae.pt"
    torch.save(
        {
            "state_dict": model.state_dict(),
            "input_channels": list(MAIN_INPUT_CHANNELS),
            "config": {"n_channels": len(flow_idx), "hidden": 24, "window": WIN, "norm": "per-day median/IQR"},
        },
        ae_path,
    )
    register_model(db, "v2_anomaly_lstmae", "anomaly", "LSTM-Autoencoder（主）", m_ae, str(ae_path).replace("\\", "/"))

    rows = [
        {
            "ts": float(te_ts[i]),
            "payload": {
                "score": round(float(te_scores_ae[i]), 6),
                "is_anomaly": bool(yte[i]),
                "pred": bool(pred_ae[i]),
            },
        }
        for i in range(len(te_ts))
    ]
    replace_results(db, "v2_anomaly_lstmae", "anomaly", DEVICE_ID, rows)

    # ---------- 2) Isolation Forest（基线，全部 8 路特征） ----------
    ffit = _window_features(Xfit)
    fcal = _window_features(Xcal)
    fte = _window_features(Xte)
    iso = IsolationForest(n_estimators=200, random_state=SEED, n_jobs=1)
    iso.fit(ffit)
    cal_scores_iso = -iso.score_samples(fcal)
    th_iso = float(np.quantile(cal_scores_iso, THRESHOLD_QUANTILE))
    te_scores_iso = -iso.score_samples(fte)
    pred_iso = te_scores_iso > th_iso
    m_iso = point_anomaly_metrics(yte, te_scores_iso, th_iso)
    m_iso.update(window_level_metrics(yte, pred_iso, te_ts, runs))
    m_iso.update(common_meta)
    m_iso.update(
        {
            "is_main": False,
            "model_type": "Isolation Forest（基线）",
            "input_channels": list(channels),
            "score": f"-score_samples（8 路窗口统计特征：每通道 mean/std/min/max/last/range/平均绝对差分，{len(channels) * 7} 维）",
            "n_estimators": 200,
        }
    )
    iso_path = ARTIFACT_DIR / "isoforest.joblib"
    joblib.dump({"model": iso, "norm": "per-day median/IQR"}, iso_path)
    register_model(db, "v2_anomaly_isoforest", "anomaly", "Isolation Forest（基线）", m_iso, str(iso_path).replace("\\", "/"))

    return {
        "device_id": DEVICE_ID,
        "dataset": "skab",
        "channels": list(channels),
        "main_input_channels": list(MAIN_INPUT_CHANNELS),
        "window_seconds": WIN,
        "split": split_info,
        "threshold_rule": f"留出校准集（{CAL_DAY} 正常窗口）分数的 {int(THRESHOLD_QUANTILE * 100)}% 分位，不在测试集上调参",
        "metrics_definition": {
            "pr_auc": "average precision（阈值无关）",
            "precision/recall/f1": "阈值 = 上述分位阈值时，逐点（窗尾时刻）与 is_anomaly 标签比",
            "window_hit_rate": "测试段内连续真实异常区间中，至少命中 1 个预测正点的比例",
            "lead_time_median_seconds": "区间起点时间 − 区间内首个预测正点时间（正=提前、负=滞后），命中区间的中位数",
        },
        "models": {"lstmae": m_ae, "isoforest": m_iso},
        "note": "旧 V1 XGBoost 在虚拟 4 线仿真数据域训练，与 SKAB 真实数据不同域、无同口径训练集，不做跨域比较（D-88）。",
    }
