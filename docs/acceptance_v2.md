# SmartFactory Twin V2 验收记录（P1 ~ P5）

> 对应规格：`docs/spec_v2.md`（v1.0 + 偏差 D-84 ~ D-92）。
> 本文件只记**实测命令与实际输出**；未达标或负面结果照实写，不修饰。
> 环境：Windows 11 · Python 3.13.14 · Node 22 · Docker Desktop（`timescale/timescaledb:2.17.2-pg16`，容器 `sftwin-db`）·
> 新增依赖 `torch==2.16.0`（CPU，Windows cp313 轮子 126 MB，经清华镜像安装；写入 `requirements-v2-ml.txt`）。

## 0. 总览

| 批次 | 内容 | 验收方式 | 结果 |
|---|---|---|---|
| P1 | 真实数据层 + `/api/v2/{datasets,telemetry,replay}` | `tests/test_v2_data.py` 5 条 + curl | 5 passed |
| P2 | 单线后端 `/api/v2/line*`（瓶颈节拍 / 增删 / 调速 / 启停 / 审计） | `tests/test_v2_line.py` 6 条 + curl | 6 passed |
| P3 | 三维单线化（`lineScene` + `/overview`） | `scripts/v2/acceptance-p3.mjs` | **15/15** |
| P4 | 配置面板 `/line` + 真实回放 `/production` + `/overview` KPI | `scripts/v2/acceptance-p4.mjs` | **32/32** |
| P5 | 三类复杂模型 + `/api/v2/ml/*` + `/analysis` | `scripts/v2/acceptance-p5.mjs` + `tests/test_v2_ml_api.py` | **24/24**、5 passed |
| 回归 | 全量后端 + 前端单测 + 类型检查 | `pytest` / `vitest` / `tsc` | **57 passed** / **201 passed** / 0 error |

## 1. P1 数据层

- 建表：`database/schema_v2.sql`（全部 `IF NOT EXISTS`，无 `DROP`）→ `v2_*` 表 + `v2_device_telemetry` hypertable（1 天 chunk）；`seed_v2.sql` 写入 `LINE-01` 的 6 工位 + 2 辅助。
- 入库：`.\.venv\Scripts\python.exe -m data_pipeline.v2.ingest all --reset`

| 数据集 | 设备 | 入库行数 | 时间范围（UTC） | 异常标签 | 说明 |
|---|---|---|---|---|---|
| SKAB | CONV-01 | **45,516** | 2020-02-08 13:30:47 ~ 2020-03-09 17:14:09 | 13,067 | 解析 46,806 行，跨文件同时间戳冲突丢弃 1,290 行 |
| NASA/UC Berkeley Milling | CNC-01 | **167** | 2007-01-01 00:00:00 ~ 00:27:40 | 无 | 2 次走刀坏值（1e29~1e34）剔除并标 `extra.quality=corrupted_run` |
| PHM 2012 Bearing | AIR-01 | **7,534** | 2012-01-01 ~ 2012-05-30（6 个轴承各错开 30 天） | 无（run-to-failure） | 6 个学习集轴承：Bearing1_1 2803 / 1_2 871 / 2_1 911 / 2_2 797 / 3_1 515 / 3_2 1637 |

- 接口实测：
  - `GET /api/v2/telemetry?dataset=skab` 缺省返回该数据集最后 1 小时（3,319 点）；缺列通道 `speed` 恒 `null`，不补数；单次 ≤5000 点、跨度 ≤24h、超限 400。
  - `POST /api/v2/replay`：`play / pause / seek / speed`（倍速只接受 1/4/16），游标按倍速推进、到末尾自动暂停；非法倍速 400。
- 数据坑（详见规格 D-84 ~ D-86）：SKAB 无 `Frequency` 列（`speed` 全 NULL）、振动是加速度 RMS(g) 保留原值；Milling/PHM 原始无绝对时间戳 → 相对时间轴；`mill.mat` 2 次走刀坏值已清理。

## 2. P2 单线后端

- 配置来源：`config/v2/line.json`（节拍默认值、异常系数、速度上下限、约束）。
- 口径：串行工位瓶颈 `line_cycle = max(nominal_cycle / speed_factor)`、`pace = 3600 / line_cycle`；任一生产工位非 RUNNING → `blocked_by` 且 `pace=0`；异常惩罚同线取最严不叠加；`speed > 1.0` 每 +1.0 合格率扣 2 个百分点。
- 实测数字（单测 + curl）：
  - 初始：瓶颈 CNC-02 110 s → **32.7 件/时**、合格率 97%；
  - `PATCH /line/speed {speed_factor: 2.0}` → 65.5 件/时、合格率 95%；恢复 1.0 → 32.7 / 97%；
  - 删 CNC-02 → 瓶颈 CNC-01 90 s → **40.0**；末尾加默认 CNC（100 s）→ **36.0**；
  - 停用 CNC-02 → `blocked_by=CNC-02`、`pace=0`；重新启用 → 32.7；
  - 约束：重复加 AIR → 409「辅助设备 AIR 已存在（AIR-01），不能重复添加」；非法类型 400；`insert_index` 越界 400；ID 按最大号自增且删除后不复用。
- 坑：`v2_line_devices.position` 有 `>= 0` CHECK，移位不能借负数中转，改用 +1000/-999 临时偏移。

## 3. P3 三维单线化

- 文件：`frontend/src/three/v2/lineLayout.ts`、`lineScene.ts`；页面落在 `/overview`（P4 起）。
- 实测（`node scripts/v2/acceptance-p3.mjs output/p3`，**15/15**）：
  - scene draw call **43**（≤100）；6 工位 + 2 辅助与 `/api/v2/line` 一致；
  - 物料 1.0x 1.19 m/s → 2.0x 2.39 m/s（**2.00×**）；滚筒自转、机械臂摆动；
  - POST 新增 CNC → 场景 9 台（7 工位 + 2 辅助），DELETE → 回到 8 台；增删后 draw call 仍 43；
  - 室外机位自动隐藏近侧墙（`cutawaySides`）。

## 4. P4 配置面板 + 真实回放

**`/overview`（单线三维总览）**：KPI 浮层显示 线速 ×1.0 / 瓶颈 CNC-02 / 节拍 32.7 件/时 / 合格率 97%，节拍与合格率带「模型推算」标签（`source=model`）。

**`/line`（产线配置页）**：工位表 + 辅助表、瓶颈行高亮、线速滑杆、添加设备（类型 + 插入位置）、启停/删除、409 红条、变更记录。

**`/production`（真实回放）**：三数据集切换、播放/暂停、倍速 1/4/16、时间轴 seek、三通道遥测堆叠图、异常标注 5 分钟分桶、模型推算卡片；图下注明数据集/设备/窗口/抽稀比/单位口径。

- 实测（`node scripts/v2/acceptance-p4.mjs output/p4`，**32/32**）：
  - `/overview` draw call 43、KPI 与 `/api/v2/line` 一致；
  - UI：滑杆 2.0x + 应用 → 65.5 件/时 / 95%，调回 1.0x → 32.7 / 97%；
  - UI 添加 CNC → 7 工位（新 ID `CNC-07`），删除 → 6 工位；重复添加 AIR → 409 红条「操作未生效：辅助设备 AIR 已存在（AIR-01），不能重复添加」；
  - UI 停用 CNC-02 → `blocked_by=CNC-02`、`pace=0`；启用 → 恢复 32.7；
  - 变更记录含 新增/移除/线速调整/启停变更；
  - `/production`：seek 到 2020-02-08 14:14:12Z → 窗口 840 点（原始 1,680 条，抽稀 1:2）；播放 2.6 s 游标前进 2.0 s（1x）；暂停生效；4x 生效；切到铣削 → 来源标注同步，异常空态「该数据集没有异常标签」。
- 坑：① `ChartCard` 原用 `setOption(option, false)` 合并模式，遥测通道数 3→2 时旧轴残留抛 `xAxis and yAxis must use the same grid` 整页白屏 → 加 `replace` 属性改用整体替换；② SKAB 数据只分布在 2020-02-08 / 03-01 / 03-09 三天，时间轴中段是空档，空窗提示已写明；回放默认停 `skab · 2020-03-01T00:00:00Z · 暂停 · 1x`。
- 截图：`output/p4/overview_v2.png`、`line_config.png`、`production_replay.png`。

## 5. P5 复杂模型（PyTorch）

**入口**：`.\.venv\Scripts\python.exe -m ml.v2.run_all`（≈ 4 分钟，CPU）→ 写 `artifacts/v2/eval_report.json` 并 upsert `v2_model_versions` / `v2_ml_results`。
**接口**：`GET /api/v2/ml/{models,forecast,anomaly,rul}`（只读库，不 import torch）。
**页面**：`/analysis` 三 tab（时序预测 / 异常检测 / 剩余寿命），表格数字逐一对齐接口。

### 5.1 时序预测（SKAB / CONV-01，window=120 步(1 s) / horizon=24 步，train 02-08+03-01 / test 03-09，10,681 / 21,614 窗，各 8 epochs）

| 模型 | 总 MAE | 总 RMSE | 温度 MAE（较 naive） | 振动 MAE（较 naive） | 电流 MAE（较 naive） |
|---|---|---|---|---|---|
| **PatchTST（主）** | **0.1366** | 0.2135 | 0.1913（**−19.98%**） | 0.0003（**+24.96%**） | 0.2182（**+20.99%**） |
| LSTM（对照，实例归一化） | 0.1555 | 0.2451 | 0.2256（−41.47%） | 0.0003（+19.57%） | 0.2406（+12.86%） |
| 持久化基线（末值重复） | 0.1454 | 0.2392 | 0.1595（0%） | 0.0004（0%） | 0.2762（0%） |

- 如实说明：**温度通道两模型均不如末值基线**（24 s 内温度变化平缓，末值重复已是强基线）；振动/电流显著优于基线。Milling 167 行按 120+24 仅 24 窗，未纳入预测训练（D-88）。
- 原始实现 LSTM 无实例归一化时温度 MAE 14.28 ℃（SKAB 03-09 均值比训练期低 4.6σ），加实例归一化后为 0.2256（D-92）。

### 5.2 异常检测（SKAB / CONV-01，8 路真实通道，按天中位数/IQR 归一化）

- 切分：fit = 2020-02-08 正常窗口 **2,940**；calib = 2020-03-01 正常窗口 **1,904**（留出，定 99% 分位阈值）；test = 2020-03-09 全量 **22,118** 窗（异常点 7,653，基准率 **0.346**）。
- 主模型 LSTM-AE 输入：流量通道（Volume Flow RateRMS）60 s 窗口（EDA/探针：单特征 flow_mean 方向 AP≈0.94；LSTM-AE 流量 0.806 vs 8 路 0.669）。

| 模型 | PR-AUC | Precision | Recall | F1 | 窗口命中率（21 段） | 提前量中位 | 阈值 |
|---|---|---|---|---|---|---|---|
| **LSTM-Autoencoder（主）** | **0.8029** | 0.885 | 0.526 | **0.659** | **95.2%** | −37.0 s | 0.54976 |
| IsolationForest（基线，56 维特征） | 0.6745 | 0.811 | 0.284 | 0.421 | 85.7% | −54.5 s | 0.66436 |

- 如实说明：提前量为负 = **报警滞后**（异常段开始后首报，中位滞后 37 s），不是提前预警；中途两种归一化方案（全局 z：全判异常；实例归一化：召回 1.6%）实测作废（D-89）。
- 旧 V1 XGBoost 为虚拟 4 线数据域模型，不做 SKAB 跨域对照（D-88）。

### 5.3 剩余寿命（PHM 2012，6 轴承 7,534 行，5 训 1 测 = Bearing3_1 515 步 ≈ 86 分钟）

- 窗口 32 步（320 s）；训练 1,717 窗 / 测试 484 窗；目标为**分段线性 RUL：min(RUL, 150 步)**（150 步 = 25 分钟）；指标对截顶后真实 RUL 计算（D-91）。

| 模型 | RMSE（步） | MAE（步） | RMSE（分钟） | MAE（分钟） | PHM S-score 均值 | S-score 最小 |
|---|---|---|---|---|---|---|
| CNN-LSTM（主） | 38.5 | 20.0 | 6.4 | 3.3 | 63.5 | 0.01 |
| XGBoost 回归（基线） | **32.6** | **17.5** | 5.4 | 2.9 | **63.9** | 0.05 |

- 如实说明：**基线 XGBoost 在 RMSE/MAE 上略优，S-score 基本持平（63.9 vs 63.5），主模型未全面领先**。不截顶时（原始 RUL 0~2803 步）预测均值 892 步、RMSE 663 步，已被长寿命轴承主导而弃用。
- PHM S-score 口径：`e = pred − true`，晚报（e>0）α=10、早报 α=13，`s = 100·exp(−ln2·|e|/α)`，取测试集均值与最小值。

### 5.4 页面验收（`node scripts/v2/acceptance-p5.mjs output/p5`，**24/24**）

- `/api/v2/ml/models` 7 个模型三任务各 1 主模型；接口指标与 `artifacts/v2/eval_report.json` 完全一致；
- `/analysis` 三 tab 表格数字与接口逐一相等；每 tab 有图（canvas）、有数据来源标注（数据集/设备/模型/接口）；
- 截图：`output/p5/analysis_{forecast,anomaly,rul}.png`。

## 6. 回归

```
$ .\.venv\Scripts\python.exe -m pytest tests -q
57 passed, 1 warning in 25.49s
（V1 41 + V2 数据 5 + V2 单线 6 + V2 模型 5；跑前停 uvicorn）

$ cd frontend && npx tsc -b && npx vitest run
tsc 0 error；Tests 201 passed (19 files)

$ node scripts/v2/acceptance-p3.mjs output/p3   → 15/15
$ node scripts/v2/acceptance-p4.mjs output/p4   → 32/32
$ node scripts/v2/acceptance-p5.mjs output/p5   → 24/24
```

## 7. 遗留与限制（如实列出）

1. **预测温度通道负提升**（PatchTST −19.98% / LSTM −41.47% vs naive）：24 s 短程平滑信号上神经模型未胜出末值基线；若要改善需更长 horizon 或更丰富特征，本版未做。
2. **异常检测提前量为负（滞后 37 s）**：窗口 60 s 且阈值取校准集 99% 分位，报警在异常段开始之后；非提前预警系统。
3. **RUL 基线 XGBoost 略优于主模型 CNN-LSTM**（RMSE 32.6 vs 38.5 步）；测试只有 1 个轴承（Bearing3_1），结论泛化性有限。
4. **Milling 未参与预测训练**（167 行、24 窗不足）；页面数据源只用于回放查看。
5. **SKAB 时间轴有两天半空档**（仅 02-08 / 03-01 / 03-09 三天数据），回放默认停 2020-03-01T00:00:00Z；空窗有提示。
6. **V1 页面仍可访问**（`/devices`、`/ai` 路由保留、`/alerts` 为 V1 告警）；V2 的 `v2_alarms` 尚未接线。
7. **V2 三维场景不含 V1 四条产线**；`/overview` 为单线场景，V1 的 `SceneRoot` 四线场景代码保留但已无页面入口（`/devices` 仍用 V1 接口）。
8. **模型产物 `artifacts/v2/` 不进 git**：克隆后需先跑 `python -m ml.v2.run_all` 才能在 `/analysis` 看到数据（否则页面显示「还没有训练好的模型」空态）。
9. 复现完整链路需要重新下载原始数据 `scripts/v2/fetch_data.py`（`.gitignore` 已排除 `data/v2/raw/`，PHM 需 SSH 稀疏检出 6 个轴承）。
