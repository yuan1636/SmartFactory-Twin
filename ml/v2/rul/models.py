"""CNN-LSTM（RUL 主模型）：一维卷积抽局部退化形态 → LSTM 建序列依赖 → 回归剩余寿命。"""

from __future__ import annotations

import torch
import torch.nn as nn


class CNNLSTM(nn.Module):
    def __init__(self, window: int = 32, conv_channels: int = 16, hidden: int = 24) -> None:
        super().__init__()
        self.conv = nn.Conv1d(1, conv_channels, kernel_size=3, padding=1)
        self.pool = nn.MaxPool1d(2)
        self.lstm = nn.LSTM(conv_channels, hidden, num_layers=1, batch_first=True)
        self.head = nn.Linear(hidden, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # (B, W, 1) -> (B,)
        h = x.permute(0, 2, 1)  # (B, 1, W)
        h = torch.relu(self.conv(h))  # (B, C, W)
        h = self.pool(h)  # (B, C, W/2)
        h = h.permute(0, 2, 1)  # (B, W/2, C)
        _, (hn, _) = self.lstm(h)
        return self.head(hn.squeeze(0)).squeeze(-1)
