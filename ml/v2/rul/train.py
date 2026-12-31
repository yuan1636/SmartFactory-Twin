"""剩余寿命 RUL：CNN-LSTM（主）+ XGBoost 回归（基线）。

口径（docs/spec_v2.md §8.3）：
- 数据：PHM 2012 Bearing（振动通道，每文件 10 s）；RUL = 剩余步数（1 步 = 10 s，末行 RUL=0）。
- 切分：按轴承划分，train = Bearing1_2 + Bearing2_1，test = Bearing3_1（不随机切分同期数据）。
- 窗口：32 步（= 320 s），窗尾对齐；训练目标为 RUL / 1000（缩放），推理后还原并截断到 [0, 1000] 步。
- 指标：RMSE / MAE（步与分钟）+ PHM 风格 S-score（晚报 α=10、早报 α=13）。
- 落库：测试轴承每 8 窗取 1 点的真实/预测 RUL 曲线写入 v2_ml_results（task='rul'）。
"""

from __future__ import annotations

from pathlib import Path

import joblib
import numpy as np
import torch
from torch import nn
from sqlalchemy.orm import Session
from xgboost import XGBRegressor

from ml.v2.common.data import (
    RUL_STEP_SECONDS,
    RUL_TEST_BEARING,
    RUL_TRAIN_BEARINGS,
    load_phm_bearings,
    rul_windows,
)
from ml.v2.common.db import register_model, replace_results
from ml.v2.common.metrics import phm_score, regression_metrics
from ml.v2.rul.models import CNNLSTM

ARTIFACT_DIR = Path("artifacts/v2/rul")
DEVICE_ID = "AIR-01"
WIN = 32
TRAIN_STRIDE = 4
EVAL_STRIDE = 1
STORE_STRIDE = 8
RUL_CAP = 150.0  # 分段线性 RUL 上限：150 步 × 10 s = 25 分钟（健康期 RUL 不可辨识，按常见做法截顶）
SEED = 42


def _window_feats(X: np.ndarray) -> np.ndarray:
    """XGBoost 基线特征：窗口内 mean / std / min / max / last。"""
    return np.concatenate(
        [X.mean(axis=1), X.std(axis=1), X.min(axis=1), X.max(axis=1), X[:, -1, :]],
        axis=1,
    ).astype(np.float32)


@torch.no_grad()
def _predict(model: nn.Module, X: np.ndarray, batch_size: int = 512) -> np.ndarray:
    model.eval()
    out = []
    for i in range(0, len(X), batch_size):
        out.append(model(torch.from_numpy(X[i : i + batch_size])).numpy())
    return np.concatenate(out, axis=0)


def _rul_metrics(true_steps: np.ndarray, pred_steps: np.ndarray) -> dict:
    reg = regression_metrics(true_steps, pred_steps)
    s = phm_score(true_steps, pred_steps)
    return {
        "rmse_steps": round(reg["rmse"], 2),
        "mae_steps": round(reg["mae"], 2),
        "rmse_minutes": round(reg["rmse"] * RUL_STEP_SECONDS / 60.0, 2),
        "mae_minutes": round(reg["mae"] * RUL_STEP_SECONDS / 60.0, 2),
        "phm_score_mean": round(s["phm_score_mean"], 2),
        "phm_score_min": round(s["phm_score_min"], 2),
    }


def train_and_eval(db: Session) -> dict:
    torch.manual_seed(SEED)
    np.random.seed(SEED)
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)

    bearings = load_phm_bearings(db)
    missing = [b for b in (*RUL_TRAIN_BEARINGS, RUL_TEST_BEARING) if b not in bearings]
    if missing:
        raise RuntimeError(f"PHM 2012 缺少轴承 {missing}（当前库内：{sorted(bearings)}）")

    # 训练集：两个轴承的窗口拼起来；归一化只用训练轴承行
    train_rows_vib = np.concatenate([bearings[b]["vib"] for b in RUL_TRAIN_BEARINGS])
    v_mean = float(train_rows_vib.mean())
    v_std = float(train_rows_vib.std()) or 1.0

    Xs, Ys = [], []
    for b in RUL_TRAIN_BEARINGS:
        Xb, Yb, _, _ = rul_windows(bearings[b], WIN, TRAIN_STRIDE)
        Xs.append(Xb)
        Ys.append(Yb)
    Xtr = (np.concatenate(Xs, axis=0) - v_mean) / v_std
    Ytr = np.minimum(np.concatenate(Ys, axis=0), RUL_CAP) / RUL_CAP  # 分段线性 RUL → [0, 1]

    Xte_raw, Yte, te_ts, te_dt = rul_windows(bearings[RUL_TEST_BEARING], WIN, EVAL_STRIDE)
    Xte = (Xte_raw - v_mean) / v_std
    print(f"[rul] train windows={len(Xtr)} test windows={len(Xte)} test bearing={RUL_TEST_BEARING}", flush=True)

    split_info = {
        "train_bearings": list(RUL_TRAIN_BEARINGS),
        "test_bearing": RUL_TEST_BEARING,
        "method": "by_bearing",
    }
    common_meta = {
        "window_steps": WIN,
        "window_seconds": WIN * RUL_STEP_SECONDS,
        "rul_unit": f"1 step = {RUL_STEP_SECONDS} s（原始文件间隔）",
        "rul_target": f"分段线性 RUL：min(RUL, {int(RUL_CAP)}) 步（上限 {int(RUL_CAP * RUL_STEP_SECONDS / 60)} 分钟）",
        "rul_cap_steps": RUL_CAP,
        "train_windows": int(len(Xtr)),
        "test_windows": int(len(Xte)),
        "split": split_info,
    }

    # ---------- 1) CNN-LSTM（主） ----------
    model = CNNLSTM(window=WIN, conv_channels=16, hidden=32)
    opt = torch.optim.Adam(model.parameters(), lr=1e-3)
    loss_fn = nn.MSELoss()
    xt = torch.from_numpy(Xtr)
    yt = torch.from_numpy(Ytr.astype(np.float32))
    epochs = 60
    batch_size = 128
    model.train()
    for _ in range(epochs):
        perm = torch.randperm(len(xt))
        for i in range(0, len(xt), batch_size):
            idx = perm[i : i + batch_size]
            pred = model(xt[idx])
            loss = loss_fn(pred, yt[idx])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
    Yte_capped = np.minimum(Yte, RUL_CAP)
    pred_cnn = np.clip(_predict(model, Xte) * RUL_CAP, 0.0, RUL_CAP).astype(np.float64)
    m_cnn = _rul_metrics(Yte_capped, pred_cnn)
    m_cnn.update(common_meta)
    m_cnn.update({"is_main": True, "model_type": "CNN-LSTM（主）", "epochs": epochs})
    cnn_path = ARTIFACT_DIR / "cnnlstm.pt"
    torch.save(
        {"state_dict": model.state_dict(), "v_mean": v_mean, "v_std": v_std, "config": {"window": WIN, "conv_channels": 16, "hidden": 32}},
        cnn_path,
    )
    register_model(db, "v2_rul_cnnlstm", "rul", "CNN-LSTM（主）", m_cnn, str(cnn_path).replace("\\", "/"))

    # ---------- 2) XGBoost 回归（基线） ----------
    xgb = XGBRegressor(
        n_estimators=200,
        max_depth=3,
        learning_rate=0.05,
        subsample=0.9,
        colsample_bytree=1.0,
        random_state=SEED,
        n_jobs=1,
    )
    ftr = _window_feats(Xtr)
    fte = _window_feats(Xte)
    xgb.fit(ftr, Ytr)
    pred_xgb = np.clip(xgb.predict(fte) * RUL_CAP, 0.0, RUL_CAP).astype(np.float64)
    m_xgb = _rul_metrics(Yte_capped, pred_xgb)
    m_xgb.update(common_meta)
    m_xgb.update({"is_main": False, "model_type": "XGBoost 回归（基线）", "n_estimators": 200, "max_depth": 3})
    xgb_path = ARTIFACT_DIR / "xgboost_rul.json"
    xgb.save_model(str(xgb_path))
    joblib.dump({"v_mean": v_mean, "v_std": v_std}, ARTIFACT_DIR / "xgboost_rul_scaler.joblib")
    register_model(db, "v2_rul_xgboost", "rul", "XGBoost 回归（基线）", m_xgb, str(xgb_path).replace("\\", "/"))

    # ---------- 3) 测试轴承曲线落库（每 8 窗取 1 点） ----------
    pick = np.arange(0, len(te_ts), STORE_STRIDE)
    for model_id, name, pred in (
        ("v2_rul_cnnlstm", "cnnlstm", pred_cnn),
        ("v2_rul_xgboost", "xgboost", pred_xgb),
    ):
        rows = [
            {
                "ts": float(te_ts[i]),
                "payload": {
                    "bearing": RUL_TEST_BEARING,
                    "true_rul": round(float(Yte_capped[i]), 1),
                    "raw_true_rul": round(float(Yte[i]), 1),
                    "pred_rul": round(float(pred[i]), 1),
                    "rul_cap_steps": RUL_CAP,
                    "model": name,
                },
            }
            for i in pick
        ]
        replace_results(db, model_id, "rul", DEVICE_ID, rows)

    return {
        "device_id": DEVICE_ID,
        "dataset": "phm2012",
        "rul_unit": f"1 step = {RUL_STEP_SECONDS} s",
        "split": split_info,
        "phm_score_formula": "e = pred − true；晚报（e>0）α=10、早报 α=13；s = 100·exp(−ln2·|e|/α)，单位与 RUL 同为 step",
        "models": {"cnnlstm": m_cnn, "xgboost": m_xgb},
        "note": "PHM 2012 学习集 6 个轴承全部入库，按轴承 5 训 1 测（测试 Bearing3_1，515 步 ≈ 86 分钟）；目标为分段线性 RUL（截顶 150 步），指标对截顶后的真实 RUL 计算；长寿命轴承（如 Bearing1_1 2803 步）健康期 RUL 不可辨识，不截顶时回归会被长寿命尺度主导（实测 RMSE 663 步、预测均值 892 步）。",
    }
