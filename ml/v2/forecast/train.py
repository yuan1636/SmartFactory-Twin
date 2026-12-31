"""时序预测：PatchTST（主）+ LSTM（对照）+ 持久化基线（naive：末值重复）。

口径（docs/spec_v2.md §8.1）：
- 数据：SKAB / CONV-01 三通道（temperature、vibration、current）；
  train = 2020-02-08 + 2020-03-01，test = 2020-03-09（按时间切分，按段切窗不跨段）。
- window=120（1 s 采样 → 2 分钟），horizon=24（向前 24 秒）。
- 指标：各通道 MAE / RMSE（原始单位，覆盖 h=1..24 全部步），并给相对 naive 基线的 MAE 降幅；
  另报 h=24 单步指标。
- 落库：测试集末尾 800 个窗口等距取 80 个点，存 h=24 的 y_true / y_pred 到 v2_ml_results。
"""

from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
from sqlalchemy.orm import Session

from ml.v2.common.data import (
    SKAB_CHANNELS,
    channel_mean_std,
    forecast_windows,
    load_skab_segments,
    split_skab,
)
from ml.v2.common.db import register_model, replace_results
from ml.v2.common.metrics import regression_metrics
from ml.v2.forecast.models import LSTMForecaster, PatchTST

ARTIFACT_DIR = Path("artifacts/v2/forecast")
DEVICE_ID = "CONV-01"
SEQ_LEN = 120
PRED_LEN = 24
TRAIN_STRIDE = 2  # 训练窗口每 2 步取一个（测试评估用 stride=1 全量）
STORE_POINTS = 80
SEED = 42


def _train(model: nn.Module, X: np.ndarray, Y: np.ndarray, epochs: int, batch_size: int, lr: float) -> float:
    torch.manual_seed(SEED)
    np.random.seed(SEED)
    model.train()
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    loss_fn = nn.MSELoss()
    xt = torch.from_numpy(X)
    yt = torch.from_numpy(Y)
    n = len(xt)
    t0 = time.time()
    for _ in range(epochs):
        perm = torch.randperm(n)
        for i in range(0, n, batch_size):
            idx = perm[i : i + batch_size]
            pred = model(xt[idx])
            loss = loss_fn(pred, yt[idx])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
    model.eval()
    return time.time() - t0


@torch.no_grad()
def _predict(model: nn.Module, X: np.ndarray, batch_size: int = 512) -> np.ndarray:
    model.eval()
    out = []
    for i in range(0, len(X), batch_size):
        out.append(model(torch.from_numpy(X[i : i + batch_size])).numpy())
    return np.concatenate(out, axis=0)


def _denorm(z: np.ndarray, mean: np.ndarray, std: np.ndarray) -> np.ndarray:
    """全局 z-score 空间 → 原始单位（mean/std 形状 (C,)）。"""
    return z * std.reshape(1, 1, -1) + mean.reshape(1, 1, -1)


def _instance_norm(X: np.ndarray, Y: np.ndarray):
    """按窗口实例归一化（RevIN）：每个窗口、每个通道用自己的均值/标准差。

    SKAB 三天工况基准不同（03-09 均值比训练日低约 4.6 个全局标准差），
    不做实例归一化的 LSTM 会直接预测训练日水平，误差 14 ℃ 级别（实测）。
    """
    mu = X.mean(axis=1, keepdims=True)
    sd = X.std(axis=1, keepdims=True)
    sd = np.where(sd < 1e-6, 1.0, sd).astype(np.float32)
    return ((X - mu) / sd).astype(np.float32), ((Y - mu) / sd).astype(np.float32), mu, sd


def _evaluate(name: str, pred_orig: np.ndarray, true_orig: np.ndarray, naive_orig: np.ndarray, is_main: bool) -> dict:
    per_channel: dict[str, dict] = {}
    h24: dict[str, dict] = {}
    naive_mae_all = []
    model_mae_all = []
    for ci, ch in enumerate(SKAB_CHANNELS):
        m = regression_metrics(true_orig[:, :, ci], pred_orig[:, :, ci])
        nm = regression_metrics(true_orig[:, :, ci], naive_orig[:, :, ci])
        imp = (nm["mae"] - m["mae"]) / nm["mae"] * 100.0 if nm["mae"] > 0 else float("nan")
        per_channel[ch] = {"mae": round(m["mae"], 4), "rmse": round(m["rmse"], 4), "naive_mae": round(nm["mae"], 4), "improvement_vs_naive_pct": round(imp, 2)}
        h24m = regression_metrics(true_orig[:, -1, ci], pred_orig[:, -1, ci])
        h24[ch] = {"mae": round(h24m["mae"], 4), "rmse": round(h24m["rmse"], 4)}
        naive_mae_all.append(nm["mae"])
        model_mae_all.append(m["mae"])
    return {
        "is_main": is_main,
        "channels": list(SKAB_CHANNELS),
        "per_channel": per_channel,
        "h24": h24,
        "overall_mae": round(float(np.mean(model_mae_all)), 4),
        "overall_rmse": round(float(np.sqrt(np.mean([per_channel[c]["rmse"] ** 2 for c in SKAB_CHANNELS]))), 4),
        "naive_overall_mae": round(float(np.mean(naive_mae_all)), 4),
    }


def _store_rows(name: str, model_id: str, pred_orig: np.ndarray, true_orig: np.ndarray, win_end_ts: np.ndarray) -> list[dict]:
    """测试集末尾 800 个窗口等距抽 80 个，存 h=24 的 y_true/y_pred。"""
    n = len(win_end_ts)
    lo = max(0, n - 800)
    idx = np.linspace(lo, n - 1, min(STORE_POINTS, n - lo)).astype(int)
    rows = []
    for i in idx:
        preds = {}
        for ci, ch in enumerate(SKAB_CHANNELS):
            preds[ch] = {
                "y_true": round(float(true_orig[i, -1, ci]), 4),
                "y_pred": round(float(pred_orig[i, -1, ci]), 4),
            }
        rows.append(
            {
                "ts": float(win_end_ts[i]),
                "payload": {"model": name, "horizon_step": PRED_LEN, "predictions": preds},
            }
        )
    return rows


def train_and_eval(db: Session) -> dict:
    torch.manual_seed(SEED)
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)

    segments = load_skab_segments(db)
    train_segs, test_segs = split_skab(segments)
    mean, std = channel_mean_std(train_segs)

    Xtr, Ytr, _ = forecast_windows(train_segs, SEQ_LEN, PRED_LEN, stride=TRAIN_STRIDE)
    Xte, Yte, te_ts = forecast_windows(test_segs, SEQ_LEN, PRED_LEN, stride=1)
    Xtr_n = ((Xtr - mean) / std).astype(np.float32)
    Ytr_n = ((Ytr - mean) / std).astype(np.float32)
    Xte_n = ((Xte - mean) / std).astype(np.float32)
    Yte_n = ((Yte - mean) / std).astype(np.float32)
    n_ch = len(SKAB_CHANNELS)
    print(f"[forecast] train windows={len(Xtr)} test windows={len(Xte)}", flush=True)

    # 1) 持久化基线（末值重复）
    naive_n = np.repeat(Xte_n[:, -1:, :], PRED_LEN, axis=1)
    true_orig = _denorm(Yte_n, mean, std)
    naive_orig = _denorm(naive_n, mean, std)
    m_naive = _evaluate("naive", naive_orig, true_orig, naive_orig, False)
    m_naive.update({"window": SEQ_LEN, "horizon": PRED_LEN, "train_windows": 0, "test_windows": int(len(Xte)), "split": {"train": ["2020-02-08", "2020-03-01"], "test": ["2020-03-09"]}})
    register_model(db, "v2_forecast_naive", "forecast", "持久化基线（末值重复）", m_naive, "")

    results = {"naive": m_naive}

    # 2) LSTM（对照；与 PatchTST 同样做窗口实例归一化，保证对比公平）
    Xtr_i, Ytr_i, _, _ = _instance_norm(Xtr, Ytr)
    Xte_i, _, te_mu, te_sd = _instance_norm(Xte, Yte)
    lstm = LSTMForecaster(n_ch, PRED_LEN, hidden=32)
    sec_lstm = _train(lstm, Xtr_i, Ytr_i, epochs=8, batch_size=256, lr=1e-3)
    pred_lstm_orig = _predict(lstm, Xte_i) * te_sd + te_mu
    m_lstm = _evaluate("lstm", pred_lstm_orig, true_orig, naive_orig, False)
    m_lstm.update({"window": SEQ_LEN, "horizon": PRED_LEN, "train_windows": int(len(Xtr)), "test_windows": int(len(Xte)), "epochs": 8, "norm": "instance_norm(window)", "train_seconds": round(sec_lstm, 1), "split": {"train": ["2020-02-08", "2020-03-01"], "test": ["2020-03-09"]}})
    lstm_path = ARTIFACT_DIR / "lstm.pt"
    torch.save({"state_dict": lstm.state_dict(), "mean": mean, "std": std, "config": {"n_channels": n_ch, "pred_len": PRED_LEN, "hidden": 32}}, lstm_path)
    register_model(db, "v2_forecast_lstm", "forecast", "LSTM（对照）", m_lstm, str(lstm_path).replace("\\", "/"))
    results["lstm"] = m_lstm

    # 3) PatchTST（主）
    patchtst = PatchTST(n_ch, SEQ_LEN, PRED_LEN)
    sec_pt = _train(patchtst, Xtr_n, Ytr_n, epochs=8, batch_size=256, lr=1e-3)
    pred_pt_orig = _denorm(_predict(patchtst, Xte_n), mean, std)
    m_pt = _evaluate("patchtst", pred_pt_orig, true_orig, naive_orig, True)
    m_pt.update({"window": SEQ_LEN, "horizon": PRED_LEN, "train_windows": int(len(Xtr)), "test_windows": int(len(Xte)), "epochs": 8, "train_seconds": round(sec_pt, 1), "split": {"train": ["2020-02-08", "2020-03-01"], "test": ["2020-03-09"]}})
    pt_path = ARTIFACT_DIR / "patchtst.pt"
    torch.save({"state_dict": patchtst.state_dict(), "mean": mean, "std": std, "config": {"n_channels": n_ch, "seq_len": SEQ_LEN, "pred_len": PRED_LEN}}, pt_path)
    register_model(db, "v2_forecast_patchtst", "forecast", "PatchTST（主）", m_pt, str(pt_path).replace("\\", "/"))
    results["patchtst"] = m_pt

    # 4) 落库测试集预测点（h=24）
    for model_id, name, pred in (
        ("v2_forecast_naive", "naive", naive_orig),
        ("v2_forecast_lstm", "lstm", pred_lstm_orig),
        ("v2_forecast_patchtst", "patchtst", pred_pt_orig),
    ):
        replace_results(db, model_id, "forecast", DEVICE_ID, _store_rows(name, model_id, pred, true_orig, te_ts))

    return {
        "device_id": DEVICE_ID,
        "dataset": "skab",
        "window": SEQ_LEN,
        "horizon": PRED_LEN,
        "window_unit": "1 step = 1 s（SKAB 原始采样）",
        "split": {"train": ["2020-02-08", "2020-03-01"], "test": ["2020-03-09"], "method": "time"},
        "models": results,
        "note": "Milling（167 行走刀）按 window=120+horizon=24 只有 24 个窗口，不足以训练/评估神经模型，未纳入（D-88）。",
    }
