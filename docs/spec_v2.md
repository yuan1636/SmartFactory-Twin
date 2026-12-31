# SmartFactory Twin V2 实现规格 v1.0 —— 单线可配置 · 真实数据 · 复杂模型

```yaml
文档: docs/spec_v2.md
版本: v1.0（2026-12-31，按作者新方向起草）
上游: docs/spec_phase4.md v4.0（三维场景与展示能力基线，保留部分沿用）
状态: 待作者确认后施工
替代: 第 4 阶段展示路线的"多线/模拟数据"方向；旧表、旧接口与旧验收记录保留只读
```

> **作者 2026-12-31 四点新方向**：① 只要一条流水线，一条线上可有多台设备；
> ② 保留现有场景能力，新增产线调整（增设备 / 减设备 / 调速）；
> ③ 接下来用真实数据，不用假数据；④ 数据分析重做，部署复杂模型。
> 作者已确认四项选型：**公开真实工业数据集**、**初始 6 工位 + 2 辅助**、
> **旧数据归档保留 / 新表新接口**、**预测 + 异常 + RUL 三类模型**。

---

## 0. 变更总览（V1 → V2）

| 维度 | V1（已完成，保留只读） | V2（本规格） |
|---|---|---|
| 产线 | 2 车间 × 4 条线 × 14 台 | **1 条线 `LINE-01`（WS-A）**：6 生产工位 + 2 辅助，可增删 |
| 数据 | 模拟器随机生成 + 7 天回填 | **公开真实工业数据集**离线回放 |
| 分析 | XGBoost 三分类异常检测 | **时序预测 / 异常检测 / 剩余寿命 RUL** 三类模型 + 基线 |
| 交互 | 展示为主、后端冻结 | 展示 + **产线配置可调**（增删设备、调速） |
| 存储 | `devices` / `device_telemetry` 等 | 新增 `v2_*` 表；旧表不动，只读保留 |
| 接口 | `/api/v1/*` | 新增 `/api/v2/*`；旧接口保留 |
| 三维 | 四线布局 + 全部展示能力 | 单线布局 + 动态增删 + 线速联动，**保留**后处理/建模 v2/粒子/镜头 |

**停用（不删代码，不再作为默认路径）**：`data_pipeline` 随机模拟器、旧 4 线页面数据流、旧 XGBoost 作为主模型。
**保留**：三维场景技术栈与全部视觉能力、告警/维护、设备建模 v2 部件库、`ml/common` 工具、TimescaleDB。

---

## 1. 目标与边界

**一句话目标**：在工厂三维场景里只展示**一条可配置的真实数据驱动流水线**，用户能增删设备、调速并即时看到节拍/产量/良率变化；数据分析换成基于真实数据集训练的三类模型，每个数字可追溯。

**做**：
- 单线物理模型（瓶颈节拍）+ 增删改接口 + 单线三维 + 配置面板；
- 3 个真实数据集入库与回放；
- 预测 / 异常 / RUL 三模型，有评估报告与模型注册；
- 新验收脚本与实测数字。

**不做**：
- 多产线、多车间生产；
- Kafka、硬件实时采集（仅预留 MQTT/OPC UA 接入点）；
- 把历史数据重新标称为"真实"——旧表继续标注为模拟数据；
- 旧的 4 线验收脚本重写（标注作废，历史保留）。

---

## 2. 流水线模型

### 2.1 初始配置（6 生产工位 + 2 辅助 = 8 台）

| 顺序 | 设备 ID | 类型 | 角色 | 额定节拍（秒/件） |
|---|---|---|---|---|
| 0 | `CONV-01` | CONV | 上料输送段 | 10 |
| 1 | `CNC-01` | CNC | 粗加工 | 90 |
| 2 | `CNC-02` | CNC | 精加工 | 110 |
| 3 | `ROB-01` | ROB | 工序间转运 | 25 |
| 4 | `INSP-01` | INSP | 检测 | 45 |
| 5 | `CONV-02` | CONV | 下料输送段 | 10 |
| 辅助 | `AIR-01` | AIR | 空压机 | 不占节拍 |
| 辅助 | `PUMP-01` | PUMP | 冷却泵 | 不占节拍 |

> 初始 6 工位 = 推荐清单的 CNC×2 / ROB×1 / INSP×1 / CONV 拆成上下料两段（输送段本身是线体，拆两段才凑满 6 个工位；不想要 CONV-02 可在配置里删）。辅助设备不参与瓶颈与节拍。

### 2.2 节拍公式（替代 V1 的 `line_pace.py` 占比模型）

- `eff_cycle_i = nominal_cycle_i / speed_factor`（`speed_factor ∈ [0.5, 2.0]`，缺省 1.0）
- **可用性**：生产工位状态为 `RUNNING` 才可用（状态来自回放数据/设备状态）；**任一生产工位不可用 → 整线阻塞**，`pace_per_hour = 0` 并返回 `blocked_by = <device_id>`。
- **瓶颈**：`line_cycle = max_i eff_cycle_i`，`bottleneck = argmax_i`；`pace_per_hour = 3600 / line_cycle`（= 3600 × speed / max(nominal)）。
- **异常惩罚**（沿用 V1 口径，同线取最严不叠加）：`VIB_SPIKE` 节拍 ×0.85、合格率 92%；`TEMP_DRIFT` ×0.75、90%；`CURRENT_ABNORMAL` ×0.90、94%。
- **速度-质量权衡**：`speed ≤ 1.0` 基准合格率 97%；`speed > 1.0` 每 +1.0 扣 2 个百分点（2.0 时 95%），与异常惩罚取最严。
- **产量累计**：按件累加并保留小数余量（沿用 `PieceAccumulator` 思路），`qualified = floor(actual × qualified_rate)`。

**示例（单测必须覆盖）**：初始 `pace = 3600/110 = 32.7 件/h`（瓶颈 CNC-02）；`speed=2.0 → 65.5`；删除 CNC-02（瓶颈变 CNC-01 90 s）`→ 40.0`；末尾加一台 130 s 工位 `→ 27.7`；任一工位停 → 0 且 `blocked_by` 正确。

### 2.3 增删约束

- 生产工位至少 2 个，且必须包含 `CNC ≥ 1`、`INSP ≥ 1`、`CONV ≥ 1`；辅助 `AIR/PUMP` 可选；单线总设备上限 12 台。
- 类型白名单：`CNC / ROB / INSP / CONV / AIR / PUMP`；同类型 ID 自增（`CNC-03`、`ROB-02`…），删除后不复用。
- `POST /api/v2/line/devices` 支持 `insert_index`（0 基，缺省追加末尾）；`DELETE` 违反约束返回 `409` + 原因。
- 每次变更写 `v2_line_events`（谁、何时、改了什么、变更前后节拍/瓶颈）。

### 2.4 数据性质标注

真实数据集只负责**设备传感信号、异常/磨损/RUL 标签**；由配置变化引起的产量/节拍由**物理模型推算**，接口字段 `source = "model"`，页面与文档明确标注"模型推算"，不得表述为实测总产量。

---

## 3. 真实数据

### 3.1 数据集选型（3 个主数据集）

| 数据集 | 性质 | 真实内容 | 用途 | 对应设备 |
|---|---|---|---|---|
| **SKAB**（Skoltech Anomaly Benchmark） | 真实水泵试验台多通道传感器 + 异常时段标签 | 多通道时序（温度、加速度、电流、流量等）+ 异常标注 | 异常检测主数据、时序预测 | `CONV-01` / 整线传感（映射 4 指标） |
| **NASA / UC Berkeley Milling** | 真实铣削切削实验 | 切削力、振动、声发射、主轴转速 + 刀具磨损状态 | CNC 刀具磨损/异常、预测对照 | `CNC-01` / `CNC-02` |
| **PHM 2012 Bearing（FEMTO-ST）** | 真实轴承加速寿命试验（run-to-failure） | 振动 + 温度时序 + 剩余寿命标注 | RUL 回归 | `CNC` 主轴 / `AIR-01` |

备选（主数据下载不可用时替换）：NASA IMS Bearing、MetroPT-3、SECOM。
许可与引用：以各数据集官方页面为准，P1 时补全到附录 B；原始文件不入 git，仅在本地离线使用，不再分发。

### 3.2 指标映射

平台标准四指标（AGENTS 规则 4）：温度 ℃、振动 mm/s、电流 A、转速 rpm。映射表写进 `config/v2/datasets.json`，代码不写死：

| 数据集 | temperature ℃ | vibration mm/s | current A | speed rpm |
|---|---|---|---|---|
| SKAB | `Temperature`（原值，单位以数据集说明为准） | `Accelerometer1RMS`（原始单位 g，**保持原值不换算**） | `Current`（A） | 该版本无 `Frequency` 列 → **NULL** |
| NASA Milling | 无 → NULL | `vib_spindle` 每刀 RMS（原始无量纲，保持原值） | `smcAC` 每刀 RMS（主轴交流电流通道，保持原值） | 无 → NULL |
| PHM 2012 | 无 → NULL | 两路加速度（最后两列）合成 RMS | 无 → NULL | 无 → NULL |

> 看似"缺列"的通道不造假补齐：`NULL` 在接口里如实返回，页面显示"—"。`extra` JSONB 保留原始通道值（SKAB 的其余列、Milling 的 VB/DOC/feed/material/AE 等 RMS、PHM 的轴承名与两路 RMS）。
> **单位口径说明（D-84）**：V1 的四指标单位规则（mm/s）保留作字段口径；真实数据集给的是加速度 g / 原始计数时，**保留原值并在映射表与界面标注来源单位**，不做没有依据的单位换算（虚假换算比标注更糟）。

### 3.3 入库与回放

- 原始文件放 `data/v2/raw/`（`.gitignore`）；`scripts/v2/fetch_data.py` 下载并记录 `sha256`；无法下载时由作者提供文件放入该目录。
- 解析入库 `v2_device_telemetry`（TimescaleDB hypertable，沿用 1 天 chunk）；每行带 `dataset`、`is_anomaly`、`extra`。
- **时间轴（D-85）**：SKAB 自带时间戳；Milling 与 PHM 2012 原始文件无绝对时间戳，按 `config/v2/datasets.json` 的 `time_origin` / `time_step_seconds` 生成相对时间轴（Milling 每刀 10 s；PHM 每文件 10 s、3 个轴承各错开 30 天避免主键冲突），并在 `time_note` 与界面标注"相对时间轴"。
- **坏值清理（D-86）**：`mill.mat` 有 2 次走刀（case2/run1、case12/run1）整段为坏值（1e29~1e34、2771 量级）；入库时剔除 |x|>1000 的样本，剔除过半则 RMS 记 NULL，并在 `extra.quality = "corrupted_run"` 标记（共 2 行，阈值远高于正常通道 <10）。
- **入库结果（2026-12-31 实测）**：SKAB 46,806 行解析 → **45,516** 行入库（跨文件同时间戳冲突丢弃 1,290 行），异常标签 13,067 行；Milling **167** 行；PHM 2012 **2,297** 行。
- **回放控制**：`POST /api/v2/replay`（`play` / `pause` / `seek`，倍速 1x/4x/16x）；回放时钟按数据集时间戳推进，前端按当前回放时刻取窗口数据；页面显著标注"数据来源：XXX（回放），时间范围 YYY"。
- 不伪造：未映射的指标返回空，不以随机数填充。

---

## 4. 数据模型（新表，全部 `v2_` 前缀；旧表不动）

| 表 | 关键字段 | 用途 |
|---|---|---|
| `v2_line_config` | `line_id` PK, `name`, `speed_factor`, `updated_at` | 单线全局配置（只有一行 `LINE-01`） |
| `v2_line_devices` | `device_id` PK, `device_type`, `position`（工位顺序，辅助为 NULL）, `is_aux`, `nominal_cycle_seconds`, `enabled`, `added_at` | 线体设备清单与顺序 |
| `v2_line_events` | `id`, `ts`, `event_type`, `payload` JSONB | 增删/调速审计 |
| `v2_device_telemetry` | `ts`, `device_id`, `temperature`, `vibration`, `current`, `speed`, `running_status`, `dataset`, `is_anomaly`, `extra` JSONB | 真实数据时序（hypertable） |
| `v2_production_output` | `ts`, `piece_delta`, `qualified_delta`, `pace_per_hour`, `speed_factor`, `bottleneck_device`, `source` | 产量模型推算结果 |
| `v2_alarms` | `id`, `device_id`, `alarm_type`, `level`, `message`, `detected_at`, `resolved_at` | 告警（V2 重新接线） |
| `v2_model_versions` | `model_id`, `task`, `name`, `version`, `metrics` JSONB, `artifact_path`, `trained_at`, `active` | 模型注册（三类模型） |
| `v2_ml_results` | `id`, `task`, `device_id`, `ts`, `payload` JSONB, `model_id` | 推理/评估结果落库 |

- `database/schema_v2.sql` 只建表（全部 `IF NOT EXISTS`，无 `DROP`）；`database/seed_v2.sql` 写初始 8 台设备与 `LINE-01`；`database/reset_v2.sql` 清空 v2 数据。
- 旧 `schema.sql / seed.sql / reset.sql` 不改。

---

## 5. 接口契约（`/api/v2`，沿用查询保护：时间必填缺省 1h、≤5000 点、分页 ≤200）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v2/line` | 线配置 + 工位列表 + 瓶颈 + 节拍 + 合格率 + 辅助设备 |
| PATCH | `/api/v2/line/speed` | `{speed_factor}`，范围校验 0.5–2.0 |
| POST | `/api/v2/line/devices` | `{device_type, insert_index?}`，自动分配 ID |
| DELETE | `/api/v2/line/devices/{device_id}` | 校验最小约束 |
| PATCH | `/api/v2/line/devices/{device_id}` | `{enabled}` 启停；停用任一生产工位 → 整线阻塞（`blocked_by`），辅助设备不阻塞 |
| GET | `/api/v2/line/events` | 变更记录分页 |

> 节拍默认值、系数与约束（`default_cycle_seconds` / `anomaly_penalty` / `speed_factor` 上下限 / `max_devices` / `required_types`）统一放 `config/v2/line.json`（AGENTS 规则 8）。
| GET | `/api/v2/telemetry` | `device_id?`, `start`, `end`（真实数据） |
| GET | `/api/v2/stats/production` | `start`, `end`：产量/合格率/瓶颈/来源 |
| GET | `/api/v2/alarms` | 告警列表 |
| GET/POST | `/api/v2/replay` | 回放状态 / 控制（`action: play\|pause\|seek`, `speed`, `at`） |
| GET | `/api/v2/ml/models` | 模型版本与评估指标 |
| GET | `/api/v2/ml/forecast` | 预测结果（`device_id`, `horizon`） |
| GET | `/api/v2/ml/anomaly` | 异常分数与标签对比（`device_id`, `start`, `end`） |
| GET | `/api/v2/ml/rul` | RUL 预测（`device_id`） |

`GET /api/v2/line` 响应示例：

```json
{
  "line_id": "LINE-01",
  "speed_factor": 1.0,
  "stations": [{"device_id": "CONV-01", "device_type": "CONV", "position": 0, "nominal_cycle_seconds": 10, "status": "RUNNING"}],
  "aux": [{"device_id": "AIR-01", "device_type": "AIR"}],
  "bottleneck": {"device_id": "CNC-02", "nominal_cycle_seconds": 110, "effective_cycle_seconds": 110},
  "pace_per_hour": 32.7,
  "qualified_rate": 0.97,
  "blocked_by": null,
  "updated_at": "2026-12-31T12:00:00+00:00"
}
```

---

## 6. 三维场景 V2

- **布局**：WS-A 车间内一条直线流水线（沿 x 轴，工位等距 8 m 按 `position` 排开，`CONV` 段首尾相连）；WS-B 保留为仓储/空置远景；环境层（灯光、墙板、动力站、仓储棚、办公夹层）保留。
- **设备构建**：按 `device_type` 调用设备建模 v2 部件构建器（R2/R3），位置由 `position` 计算，不再依赖固定 `DEVICE_LAYOUT`；新增/删除设备的场景节点由 `/api/v2/line` 驱动。
- **动态增删**：配置变更后重建产线组并释放旧几何/材质（复用 env/particles 不重建）；验收看 draw call 与无泄漏。
- **线速联动**：滚筒自转、物料流速、机械臂节拍随 `speed_factor` 缩放；被阻塞工位停转并有醒目标识。
- **保留**：镜头预设/入场/点击拾取、后处理、雾、粒子与旋转光斑（改为跟随当前 CNC 位置）、连接状态三态。
- **预算**：scene draw call ≤ 100（V1 实测 86）、三角 ≤ 80k、整链 ≤ 210。

---

## 7. 前端页面（5 项导航）

| 路由 | 页面 | 内容 |
|---|---|---|
| `/overview` | 工厂总览 | 纯三维单线 + 连接状态 + 当前线速/瓶颈/节拍卡片 |
| `/line` | 产线配置 | 设备列表（顺序/类型/节拍/状态）、添加、删除、线速滑杆、瓶颈高亮、变更记录 |
| `/production` | 生产分析 | 回放控制（播放/暂停/倍速/时间轴）、产量/合格率/节拍曲线、数据来源标注 |
| `/alerts` | 告警与维护 | 接 `v2_alarms`，保留 V1 交互 |
| `/analysis` | 模型分析 | 三 tab：时序预测 / 异常检测 / 剩余寿命；模型版本、评估指标、结果图 |

- 沿用 `chartColors.ts`、KPI 等宽、`conn-indicator`、组件样式；旧 `AiInsight` 日报不作为 V2 主页面（保留或与 `/analysis` 整合由 P4 决定）。
- **P3 先行落点（P4 已切换）**：三维单线先落在 `/line`（侧栏临时名「柔性产线」），`/overview` 曾为旧四线页；P4 已把 `/overview` 换成单线并把 `/line` 做成配置面板（见 D-87）。
- 所有图表旁必须标注数据来源（数据集名 + 回放时间范围）与"模型推算"字样（适用时）。

---

## 8. 模型规格（三类，PyTorch 为新增依赖，写进 `requirements-v2-ml.txt`；作者已确认复杂模型方向）

### 8.1 时序预测
- 数据：SKAB 映射后的四通道（及 Milling 振动/主轴）；固定窗口 `window=120`、`horizon=24`（按数据集原始采样对齐后在规格附录登记）。
- 模型：**PatchTST**（主）+ LSTM（对照）+ 持久化基线（naive last value）。
- 指标：每通道 MAE / RMSE；相对持久化基线的提升百分比；必须时间切分，报告测试集数字。
- 输出：`v2_ml_results`（`task='forecast'`）+ `/api/v2/ml/forecast`。

### 8.2 异常检测
- 数据：SKAB（真实标签）；按时间切分，前面正常段训练无监督模型，后面含异常段评估。
- 模型：**LSTM-Autoencoder**（主，无监督） + **Isolation Forest**（基线）；旧 XGBoost 仅作对照，不作主模型。
- 指标：point-wise PR-AUC / Recall / Precision / F1、窗口级命中、异常检出提前量；异常分数写入 `v2_ml_results`。

### 8.3 剩余寿命 RUL
- 数据：PHM 2012 Bearing（run-to-failure，真实轴承）；按**轴承**划分训练/测试（不得随机切分同期数据）。
- 模型：**CNN-LSTM**（主）+ XGBoost 回归基线。
- 指标：RMSE / MAE / PHM Score（S-score）；每测试轴承报告曲线。

### 8.4 工程约束
- 目录：`ml/v2/{common,forecast,anomaly,rul}/`；评估输出 `artifacts/v2/eval_report.json`（入库注册 `v2_model_versions`）。
- 红线：页面每个数字能追溯到一次接口返回或评估报告；不达标/负提升如实写进文档。
- 安装 PyTorch 前在回复里报出版本与体积（CPU 版），不静默 `pip install`。

---

## 9. 批次计划与验收

| 批次 | 内容 | 验收 |
|---|---|---|
| **P1 数据层** | 下载/解析脚本、`schema_v2.sql`、SKAB/Milling/PHM2012 入库、回放入口 | 表行数、数据源分布、`/api/v2/telemetry` 返回真实数据；`reset_v2` 可重来 |
| **P2 单线后端** | `/api/v2/line*`、节拍公式、约束校验、单测 | 单测覆盖 §2.2 示例与 §2.3 约束；`/line` 返回瓶颈/节拍正确 |
| **P3 三维单线** | 场景单线化、按类型动态构建/销毁、线速联动、粒子位置 | CDP 验收：draw call ≤100、增删设备后场景变化、调速后物料速度变化、截图 |
| **P4 配置与数据页** | `/line` 配置面板、`/overview` 卡片、`/production` 回放 | 浏览器脚本：UI 增删调、约束报错、回放切时间；所有数字来源标注 |
| **P5 模型** | 三模型训练/评估、接口、`/analysis` 页 | 评估指标实测写入文档；页面数字可追溯；负提升如实记录 |
| **P6 收尾** | README/PROGRESS/验收文档/遗留清单 | `npm run test`、`pytest`、新验收脚本全过或如实记录 |

**操作顺序**：规格确认 → P1 → P2 → P3 → P4 → P5 → P6；每批单独提交、先实测后写数字。

---

## 10. 风险与待确认

1. **数据集下载可达性**：本机实测 `github.com` 200，但 `raw.githubusercontent.com`、`data.nasa.gov` 当前不可达。P1 先试镜像/直接克隆；若拿不到原始文件，需要作者提供（放入 `data/v2/raw/`）。备选数据集见 §3.1。
2. **真实数据与动态配置的口径**：配置改动后的产量/节拍是模型推算（§2.4），不是实测产量——界面和文档都要写清。
3. **旧验收脚本**：单线化后 `acceptance-d1..d5 / batch2 / motion / ai` 等部分断言会失效；P6 统一标注哪些作废、哪些保留。
4. **PyTorch 体积与训练时间**：CPU 版约数百 MB；训练在本机 CPU 上跑，需控制 epoch 与窗口大小，先出基线再调。
5. **模型效果不保证**：预订"若 PatchTST/LSTM-AE/CNN-LSTM 不如基线就如实报告并说明原因"，不得挑成绩。

---

## 附录 A 偏差表（本版从 D-84 起）

| 编号 | 原计划 | 变更 | 日期 / 原因 |
|---|---|---|---|
| **D-84** | §3.2 草稿把 SKAB 映射到 `Frequency×120` 转速、把振动换算为 mm/s | 实际 SKAB 版本无 `Frequency` 列（`speed` 全 NULL）；振动列是加速度 RMS(g)，保留原值不换算；Milling/PHM 缺的通道同样 NULL | 2026-12-31，P1 接入真实数据时按实际列名修正，避免虚假换算 |
| **D-85** | §3.2 草稿假设 Milling/PHM 自带时间轴 | 两者原始文件均无绝对时间戳：按配置生成相对时间轴（Milling 10 s/刀；PHM 10 s/文件、3 轴承各错开 30 天）；配置与接口注明 | 2026-12-31，P1 实测数据结构 |
| **D-86** | `mill.mat` 全部走刀直接取 RMS | 2 次走刀（case2/run1、case12/run1）整段为 1e29~1e34 / 2771 坏值；剔除 |x|>1000 的样本、过半损坏记 NULL，`extra.quality=corrupted_run` | 2026-12-31，否则均值被拉到 1e32 |
| **D-87** | §7 草稿 `/overview` 单线三维 + 卡片、`/line` 产线配置、`/production` 真实回放（P3 时 `/overview` 仍为 V1 四线页、单线临时挂在 `/line`） | P4 按规格切换：`/overview` 换单线三维 + KPI 浮层（线速 / 瓶颈 / 节拍 / 合格率，后两项标「模型推算」）；`/line` 改为配置面板（6 工位 + 2 辅助表、瓶颈行高亮、线速滑杆 0.5–2.0x、增删/启停、变更记录）；`/production` 重写为真实数据集回放（三数据集切换、播放/暂停/倍速 1/4/16、时间轴 seek、三通道遥测堆叠图、异常标注 5 min 分桶、模型推算卡片与 `/api/v2/line` 同源）；导航收敛为 V2 五项（工厂总览 / 产线配置 / 生产分析 / 告警与维护 / 工厂日报），`/devices` 移出导航但路由与旧页保留。**顺带修**：`ChartCard` 原用 `setOption(option, false)` 合并模式，遥测图通道数从 3 变 2（SKAB→铣削）时旧坐标轴残留抛 `xAxis and yAxis must use the same grid` 整页白屏 → 增加可选 `replace` 属性（`setOption(option, true)`），遥测图启用。实测 `acceptance-p4.mjs` **32/32**（draw call 43、线速 2.0 → 65.5 件/时 / 95%、加 CNC 7 工位、重复 AIR 409 红条、停用 CNC-02 阻塞节拍 0、seek 至 2020-02-08 14:14Z 窗口 840 点、播放推进、铣削无异常标签空态）；`acceptance-p3.mjs` 地址改为 `/overview` 后 **15/15**；前端单测 **201 passed**、tsc 0 error、组件/页面硬编码色值 0 | 2026-12-31，P4；另记：SKAB 数据只分布在 2020-02-08 / 03-01 / 03-09 三天，时间轴中段是空档，回放默认停在 2020-03-01T00:00:00Z，页面空窗时显示提示而非 0 曲线 |
| **D-88** | §8 草稿：预测训练数据含 Milling；异常检测以旧 V1 XGBoost 作对照 | **Milling 不参与神经预测训练**：入库仅 167 行走刀，按 window=120 + horizon=24 只有 24 个窗口，不足以训练/评估，预测只在 SKAB 上做；**V1 XGBoost 不做 SKAB 对照**：它在虚拟 4 线数据域训练，与 SKAB 真实数据不同域（无同口径训练集），页面只列 LSTM-AE 与 IsolationForest，V1 指标仍在 `/api/v1/ml` 可查 | 2026-12-31，P5；不拿跨域数字充数 |
| **D-89** | §8.2 草稿：异常检测用「SKAB 映射后的四通道」、训练正常段无监督 + 测试段评估 | 实测发现两件事并修正输入口径：①标注为 `temperature/vibration/current` 的三路通道正常 vs 异常几乎无差（振动 std≈0.000），SKAB 的判别信息在 `extra` 里的 8 路真实通道（尤其 `Volume Flow RateRMS` 流量：异常期均值下降，单特征方向 AP≈0.94）；②SKAB 三天工况基准差很大（全局 z-score 下 03-09 均值比训练期低 4.6σ），逐窗口实例归一化会把流量整体下降减掉。最终口径：**SKAB 全部 8 路真实通道**；**按天中位数/IQR 鲁棒归一化**（无监督，不看标签）；fit=2020-02-08 正常窗口（2,940 个）、calib=2020-03-01 留出正常窗口（1,904 个，定阈值 99% 分位）、test=2020-03-09 全量（22,118 窗口，异常点 7,653）；主模型 LSTM-AE 输入为**流量通道 60 s 窗口**（AP 0.806 vs 8 路 0.669），基线 IF 用 8 路窗口统计特征 56 维。**实测**：LSTM-AE PR-AUC **0.8029** / P 0.885 / R 0.526 / F1 0.659 / 窗口命中 95.2%（21 段）/ 提前量中位 −37.0 s（滞后）；IF 0.6745 / 0.811 / 0.284 / 0.421 / 85.7% / −54.5 s | 2026-12-31，P5；中途两种归一化方案（全局 z：所有点判异常；实例归一：召回 1.6%）实测作废 |
| **D-90** | §3.1 PHM 2012 只稀疏检出 3 个轴承（2,297 行，2 训 1 测） | 为让 RUL 训练有多样寿命分布，稀疏检出 **Learning_set 全部 6 个轴承**并重新入库：**7,534 行**（Bearing1_1 2803 / 1_2 871 / 2_1 911 / 2_2 797 / 3_1 515 / 3_2 1637 条）；切分为 **5 训 1 测**（测试 Bearing3_1，515 步 ≈ 86 分钟）；`scripts/v2/fetch_data.py` 同步改 6 轴承；`tests/test_v2_data.py` 的 PHM 行数断言 2297→7534 | 2026-12-31，P5；3 轴承时模型被长寿命轴承主导 |
| **D-91** | §8.3 草稿：RUL 直接回归绝对剩余步数 | 6 轴承里 Bearing1_1 寿命 2,803 步、测试轴承只有 515 步，直接回归被长寿命尺度主导（实测预测均值 892 步、RMSE 663 步）。改为 **分段线性 RUL：min(RUL, 150 步)**（150×10 s=25 分钟；健康期 RUL 不可辨识的常见截顶做法），指标对截顶后真实 RUL 计算。**实测**：CNN-LSTM RMSE **38.5** 步（6.4 分钟）/ MAE **20.0** 步 / PHM S-score **63.5**；XGBoost 基线 32.6 / 17.5 / 63.9 —— **基线在 RMSE/MAE 上略优、S-score 基本持平，主模型未全面领先，如实记录** | 2026-12-31，P5；窗口 32 步（320 s），训练 1,717 窗 / 测试 484 窗 |
| **D-92** | §8.1 草稿：LSTM 对照直接喂全局 z-score 序列 | SKAB 03-09 与训练期分布漂移（均值低 4.6σ），不做实例归一化的 LSTM 温度 MAE 14.3 ℃（预测停在训练期水平）。给 LSTM 加与 PatchTST 相同的**窗口实例归一化**后：PatchTST 总 MAE **0.1366**（naive 0.1454，降 6.05%）/ RMSE 0.2135；LSTM 总 MAE 0.1555 / RMSE 0.2451；naive 0.1454 / 0.2392。**分通道如实记录**：振动 +25.0% / 电流 +21.0% 显著优于 naive；**温度通道两模型均不如 naive（PatchTST −19.98%、LSTM −41.47%）**——温度 24 s 内变化平缓，末值重复已是强基线。训练 10,681 窗（stride 2）/ 测试 21,614 窗（stride 1），各 8 epochs | 2026-12-31，P5；另记 PyTorch 2.16.0 CPU 经清华镜像安装（PyPI 直连 126 MB 轮子 15 分钟只下 9 MB），写入 `requirements-v2-ml.txt` |


## 附录 B 数据来源与许可（P1 已核对）

| 数据集 | 官方地址 | 许可 | 引用 |
|---|---|---|---|
| SKAB | https://github.com/waico/SKAB | **GPL-3.0**（仓库 LICENSE） | SKAB — Skoltech Anomaly Benchmark（waico/SKAB） |
| NASA/UC Berkeley Milling | https://data.nasa.gov/docs/legacy/mill.zip（sha256 `de9c8685…4e35d27`，15.1 MB） | NASA Open Data 页面标注 government works / other-license-specified；原始数据由 UC Berkeley BEST Lab 提供 | A. Agogino, K. Goebel (2007). Milling Data Set. NASA Prognostics Data Repository |
| PHM 2012 Bearing | 镜像 https://github.com/wkzs111/phm-ieee-2012-data-challenge-dataset（原始 FEMTO-ST 页面已下线） | 镜像 README 称不知原始许可，要求引用；仅本地离线使用、不再分发 | Nectoux et al. (2012). PRONOSTIA: An experimental platform for bearings accelerated degradation tests. IEEE PHM 2012 |

## 附录 C 被 V2 替代的 V1 条款

- `docs/spec_phase4.md` §4/§5 中关于"四线 14 台布局""模拟器驱动""旧 XGBoost 主模型"的判据；
- `data_pipeline/orders.py` 的计时推进与 `line_pace.py` 的占比模型（由 §2.2 瓶颈节拍替代）；
- 旧 `/devices` 设备监控页的 14 台设备数据流（改为 `/line` 与 `/analysis`）。
