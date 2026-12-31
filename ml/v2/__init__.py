"""V2 复杂模型（P5）：预测 / 异常检测 / RUL。

目录约定（docs/spec_v2.md §8.4）：
- common/   数据加载、指标、模型注册
- forecast/ PatchTST + LSTM + 持久化基线
- anomaly/  LSTM-Autoencoder + Isolation Forest
- rul/      CNN-LSTM + XGBoost
- run_all.py 一处跑完三类并写 artifacts/v2/eval_report.json
"""
