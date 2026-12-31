"""V2 模型评估指标（全部在测试集上算，口径写进 eval_report.json）。"""

from __future__ import annotations

import math

import numpy as np
from sklearn.metrics import average_precision_score, precision_recall_fscore_support


def regression_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> dict[str, float]:
    yt = np.asarray(y_true, dtype=np.float64).ravel()
    yp = np.asarray(y_pred, dtype=np.float64).ravel()
    err = yp - yt
    return {
        "mae": float(np.mean(np.abs(err))),
        "rmse": float(np.sqrt(np.mean(err**2))),
    }


def phm_score(y_true: np.ndarray, y_pred: np.ndarray) -> dict[str, float]:
    """PHM 2012 风格 S-score（RUL 单位：步 = 10 s）。

    e = pred - true；晚报（e > 0，高估剩余寿命）惩罚更重，α=10；早报 α=13：
        s_i = 100 · exp(−ln2 · |e_i| / α)
    单点分数 100 为完美，误差等于 α 时降到 50。返回平均值（主指标）与最小值。
    """
    yt = np.asarray(y_true, dtype=np.float64).ravel()
    yp = np.asarray(y_pred, dtype=np.float64).ravel()
    e = yp - yt
    alpha = np.where(e > 0, 10.0, 13.0)
    s = 100.0 * np.exp(-math.log(2.0) * np.abs(e) / alpha)
    return {"phm_score_mean": float(np.mean(s)), "phm_score_min": float(np.min(s))}


def point_anomaly_metrics(y_true: np.ndarray, scores: np.ndarray, threshold: float) -> dict[str, float]:
    """点级异常指标：PR-AUC（阈值无关）+ 固定阈值下的 Precision/Recall/F1。"""
    yt = np.asarray(y_true, dtype=bool).ravel()
    sc = np.asarray(scores, dtype=np.float64).ravel()
    pred = sc > threshold
    if yt.any():
        pr_auc = float(average_precision_score(yt, sc))
    else:
        pr_auc = float("nan")
    if pred.any():
        precision, recall, f1, _ = precision_recall_fscore_support(
            yt, pred, average="binary", zero_division=0
        )
    else:
        precision = recall = f1 = 0.0
    return {
        "pr_auc": pr_auc,
        "precision": float(precision),
        "recall": float(recall),
        "f1": float(f1),
        "threshold": float(threshold),
    }


def runs_of(mask: np.ndarray) -> list[tuple[int, int]]:
    """把布尔序列的连续 True 段切成 [(start_idx, end_idx_inclusive), ...]。"""
    m = np.asarray(mask, dtype=bool)
    runs: list[tuple[int, int]] = []
    start = None
    for i, flag in enumerate(m):
        if flag and start is None:
            start = i
        elif not flag and start is not None:
            runs.append((start, i - 1))
            start = None
    if start is not None:
        runs.append((start, len(m) - 1))
    return runs


def window_level_metrics(
    y_true: np.ndarray, pred: np.ndarray, ts: np.ndarray, segment_runs: list[tuple[int, int]]
) -> dict[str, float]:
    """窗口级命中与提前量。

    segment_runs 是评估时间轴上「按段连续」的真实异常区间的全局下标（由调用方切段后拼接）。
    命中：该真实异常区间内至少有一个预测正点。
    提前量（秒）：区间起点时间 − 区间内第一个预测正点时间（正 = 提前报，负 = 晚报）。
    """
    yt = np.asarray(y_true, dtype=bool)
    pd = np.asarray(pred, dtype=bool)
    ts = np.asarray(ts, dtype=np.float64)
    total = len(segment_runs)
    if total == 0:
        return {"window_total": 0, "window_hit_rate": float("nan"), "lead_time_median_seconds": float("nan")}
    hits = 0
    leads: list[float] = []
    for a, b in segment_runs:
        idx = np.where(pd[a : b + 1])[0]
        if idx.size > 0:
            hits += 1
            first = int(a + idx[0])
            leads.append(float(ts[a] - ts[first]))
    return {
        "window_total": float(total),
        "window_hit_rate": float(hits / total),
        "lead_time_median_seconds": float(np.median(leads)) if leads else float("nan"),
    }
