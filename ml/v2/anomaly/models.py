"""LSTM-Autoencoder（主模型，无监督）。

编码器把窗口压成隐向量，解码器重建整段窗口；训练只用正常窗口，
推理时以重建误差（窗口均方误差）作为异常分数。
"""

from __future__ import annotations

import torch
import torch.nn as nn


class LSTMAutoencoder(nn.Module):
    def __init__(self, n_channels: int = 3, hidden: int = 24, window: int = 60) -> None:
        super().__init__()
        self.hidden = hidden
        self.window = window
        self.encoder = nn.LSTM(n_channels, hidden, num_layers=1, batch_first=True)
        self.decoder = nn.LSTM(hidden, hidden, num_layers=1, batch_first=True)
        self.out = nn.Linear(hidden, n_channels)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # (B, W, C) -> (B, W, C)
        _, (h, _) = self.encoder(x)  # h: (1, B, H)
        z = h.squeeze(0).unsqueeze(1).repeat(1, self.window, 1)  # (B, W, H)
        y, _ = self.decoder(z)
        return self.out(y)
