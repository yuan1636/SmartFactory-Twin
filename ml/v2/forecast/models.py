"""时序预测网络：PatchTST（主）与 LSTM（对照）。

PatchTST 采用通道独立 + 分块嵌入 + Transformer 编码器 + 实例归一化（RevIN 思路），
输入 (B, L, C) 输出 (B, H, C)；实现从简（d_model=32、2 层 2 头），目的是在 CPU 上可训练可复现，
不是复刻论文全部细节——口径写进 docs/spec_v2.md 与 eval_report.json。
"""

from __future__ import annotations

import torch
import torch.nn as nn


class PatchTST(nn.Module):
    def __init__(
        self,
        n_channels: int,
        seq_len: int = 120,
        pred_len: int = 24,
        patch_len: int = 16,
        stride: int = 8,
        d_model: int = 32,
        n_heads: int = 2,
        n_layers: int = 2,
        dropout: float = 0.1,
    ) -> None:
        super().__init__()
        self.n_channels = n_channels
        self.pred_len = pred_len
        self.patch_len = patch_len
        self.stride = stride
        self.n_patches = (seq_len - patch_len) // stride + 1

        self.patch_embed = nn.Linear(patch_len, d_model)
        self.pos = nn.Parameter(torch.zeros(1, self.n_patches, d_model))
        nn.init.trunc_normal_(self.pos, std=0.02)
        layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=n_heads,
            dim_feedforward=d_model * 2,
            dropout=dropout,
            batch_first=True,
            activation="gelu",
        )
        self.encoder = nn.TransformerEncoder(layer, num_layers=n_layers)
        self.norm = nn.LayerNorm(d_model)
        self.head = nn.Linear(self.n_patches * d_model, pred_len)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # (B, L, C) -> (B, H, C)
        b, length, c = x.shape
        # 通道独立：把通道折进 batch；实例归一化后目标空间仍是「全局 z-score 空间」，最后反归一化回去
        xc = x.permute(0, 2, 1).reshape(b * c, length)
        mean = xc.mean(dim=1, keepdim=True)
        std = xc.std(dim=1, keepdim=True).clamp_min(1e-5)
        xn = (xc - mean) / std
        patches = xn.unfold(dimension=1, size=self.patch_len, step=self.stride)  # (B*C, P, patch_len)
        h = self.patch_embed(patches) + self.pos
        h = self.encoder(h)
        h = self.norm(h).reshape(b * c, -1)
        out = self.head(h).view(b, c, self.pred_len)  # (B, C, H)
        out = out * std.view(b, c, 1) + mean.view(b, c, 1)
        return out.permute(0, 2, 1).contiguous()  # (B, H, C)


class LSTMForecaster(nn.Module):
    def __init__(self, n_channels: int, pred_len: int = 24, hidden: int = 32) -> None:
        super().__init__()
        self.pred_len = pred_len
        self.n_channels = n_channels
        self.lstm = nn.LSTM(n_channels, hidden, num_layers=1, batch_first=True)
        self.head = nn.Linear(hidden, pred_len * n_channels)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # (B, L, C) -> (B, H, C)
        out, _ = self.lstm(x)
        return self.head(out[:, -1]).view(x.size(0), self.pred_len, self.n_channels)
