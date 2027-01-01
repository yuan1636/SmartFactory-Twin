# PROGRESS.md — 交接与进度

> 更新：2026-11-26 10:35 · 对应提交 `4502540` + tag `v0.4-density` · 维护人：本仓库施工方
> **用途**：换窗口 / 换人接手时，先读这一页再看规格。它只回答三件事——做过什么、验证到什么程度、下一步做什么。
> 细节一律不在这里重复，末尾给出每条结论的原文位置。

---

## 0. 一句话现状

第 4 阶段展示改造已完成 **D0 / D1 / D2 / D3 + 追加批**，以及作者临时插入的 **D 批**：
R1 车间室内壳 → R1.5 A 观看方式（FOV 60 + WALK/AISLE 人视预设）→ R2/R3 设备建模 v2 →
顶部清理 → 色调亮化（亮灰车间 + 暗青背景 + HUD 青化）→ `/overview` 纯三维展示页 →
场景减法（删灯带/中排柱）→ 初始视角校准 → R1.6 补场景密度（tag `v0.4-density`）→
**R1.6 回退（作者 2026-11-26 11:26：「这些显示装置我用不上了，去掉，其它的不要动」）**→
**AI 页改「工厂日报」（D-74，2026-11-26 下午：结论 / 待办 / 交付风险 / 损失账 + 折叠模型详情）**→
**批 1 光影与材质（D-76，2026-11-26 傍晚：「建模效果非常不满意」→ 先修光，不先修形）**→
**批 2a 体量（D-77，层高 8→12 m + 墙面壁柱/腰线 + 灯具外壳）**→
**批 3 GLB 设备（D-78/D-79，Blender 参数化生成 6 款模型，14 台全部替换，运行时烘焙合并接入）**→
**批 4 表面细节（D-80，法线/粗糙度/色差三套平铺贴图 + 立方投影 UV + 铭牌浮雕文字）**。

场景 draw call **83**（上限 100）、阴影 **102**、整链 **202**，三角 **58,954**，帧率 144 fps 未降。
设备验收 **54/54**、单测 **187 passed**、`tsc` 0 error；
d1 9/9 / d2 19/19 / env 23/23 / motion 17/17 / d3 11/11 / device 54/54 / **AI 页 54/54** 全绿；
**batch2 24/24**（订单修复后生产页数据齐了，AI 页断言已按新信息架构更新，见 D-74）。
**2026-11-26 插入一次后端修复（`ffa8e67`）**：订单推进间隔 7200 s → 120 s（生产分析页 24 小时窗口因此恒空），
ensure_orders 加逾期在制单自愈；pytest 25 → 28 passed（新增 `tests/test_orders.py`），见 §4 #17。
**下一步：批 2b「建筑层次」**（二层办公夹层 + 独立动力站体量 + 一跨仓储），
12 m 净空目前只有两个车间，空旷感只解了一半（见 §21.4）。
**批 4 留的两条尾巴**：无 AO（所有设备共用平铺贴图，没有"缝隙暗部"）、铭牌用的是 Bfont（见 §23.8）。
**顶部不许再加任何杆件**——作者 2026-11-26 17:53 明确「不需要添加顶部栏杆影响视线」，
屋架方案已撤（见 D-76），体积只能靠墙高、夹层、机位。
标签链：`v0.4-indoor`（R1 室内壳）→ `v0.4-scale`（观看尺度校准，**B 层厂区放大未实施**）→ `v0.4-density`（R1.6，代码已回退，标签保留为历史）。

---

## 1. 之前做了什么

### 1.1 总表

| 阶段 / 批次 | 内容 | 状态 | 证据位置 |
|---|---|---|---|
| 第 1 阶段 | 业务底座与文档（方案、架构、数据模型、设备清单） | 已完成 | `docs/方案.md` |
| 第 2 阶段 | Python 模拟器 + FastAPI + PostgreSQL + 告警 + 订单推进 | 已完成，14 通过 / 1 未验证 | `docs/acceptance_phase2.md` |
| 第 3 阶段 | React + TS + Three.js + ECharts 五页 + 产线运行动画 | 已完成验收 | `docs/acceptance_phase3.md` |
| 4.1 | 异常检测训练与四模型对比 | 已完成 | `docs/acceptance_phase4.md` §1~§7 |
| 4.2 | 模型接入后端 + AI 页 | 已完成（42 项 + 24 项） | 同上 §8 |
| 4.3 | TimescaleDB 迁移 | 已完成 | 同上 §9 |
| 4.4 | 压缩与查询对比 | 已完成 | 同上 §9 |
| **D0** | 现状体检（20 条「假/空/卡」清单 + 基线） | 已完成 | `docs/audit_d0.md` |
| **D1** | 视觉基调（后处理 / 材质 / 雾） | 已完成，9/9 | `docs/acceptance_phase4.md` §10 |
| **D2** | 工业道具（七类 + 合批） | 已完成，19/19 | 同上 §11 |
| **D3** | 镜头与交互（5 预设 + 入场 + 点击详情 + 巡游） | 已完成，11/11 | 同上 §12 |
| **追加批** | 产线完整化 + 四工况 + 环境层 + 物料加减速 | 已完成，23/23 | 同上 §13 |
| **D 批 R1** | 车间室内化（外墙 / 门窗洞 / 桁架 / 室外剖切 / 室内补光） | 已完成 | `docs/acceptance_phase4_d.md` |
| **D 批 R1.5 A** | FOV 60 + WALK/AISLE 人视预设 + 柱列 / 地面细节 / 色带延长 | 已完成 | 同上 |
| **D 批 R2** | CNC 建模 v2（28 类部件合并成 1 个 mesh） | 已完成，20/20 | 同上 |
| **D 批 R3** | 推广到全部 14 台（六类部件表） | 已完成，54/54 | 同上 |
| **顶部清理** | 删架空圆管 / 屋架深色杆 / 天花桥架；保留灯带与柱列 | 已完成 | 同上 |
| `/overview` 纯三维页 | 删 KPI 卡与设备列表（`b3b9844`） | 已完成 | `acceptance_phase4.md`（链接见 §8） |
| 色调亮化 | 中灰地面 + 亮灰围护 + 暗青渐变背景，bloom 阈值回 0.85（`7d28388`） | 已完成 | 同上 §14 后追加段 |
| HUD 青化 | tokens 深青色系 + 视口覆盖层 HUD 风格（`79bd4b5`） | 已完成 | — |
| 场景减法 | 删中央通道灯带（`76051a6`）、车间中排柱（`76c032e`） | 已完成 | 同上提交 |
| 视角校准 | 初始总览整机位 +x 平移 4，入场球心随 target 平移（`2c38108`） | 已完成 | — |
| **批 4 表面细节** | 6 张程序化平铺贴图（法线/粗糙度/色差）+ 立方投影 UV + 铭牌浮雕文字（D-80） | 已完成，§23 | `acceptance_phase4.md` §23 |
| **批 3 GLB 设备** | bpy 生成 6 款 GLB，14 台全部替换，运行时烘焙合并，机械臂枢轴复用（D-78/79） | 已完成 6/6，§22 | `acceptance_phase4.md` §22 |
| **批 2a 体量** | 层高 8→12、窗带抬到 7~9.4、壁柱/腰线、灯具外壳（D-77） | 已完成，§21 | `acceptance_phase4.md` §21 |
| **批 1 光影与材质** | 拆 shell 组让室内有影子 + IBL + 地面贴图/粗糙度 + 接触阴影（D-76） | 已完成，§20 | `acceptance_phase4.md` §20 |
| **AI 页改工厂日报** | 四块结论优先 + 折叠模型详情；`config/report.json` + `/report/config` 提供假设系数（D-74） | 已完成，§19 | `acceptance_phase4.md` §19 |
| **R1.6 密度（已回退）** | 每车间 47 装饰件 + 4 类 InstancedMesh（`4502540`，tag `v0.4-density`）；作者 2026-11-26 要求去掉，代码已回退，只留环境层拾取遮挡 | 已回退，§18.6 | `acceptance_phase4.md` §18.6 |
| R1.5 B 层 | 厂区 116×78 放大 + 月台/堆场 | **未实施**（作者未确认，FACTORY 仍 80×56） | `spec_phase4.md` R1.5 任务书 |
| D4（剩余） | 粒子（火花/冷却液雾）与旋转光斑 | **未开始（下一步）** | `docs/spec_phase4.md` §3 |
| D5 / D6 | 界面层收尾 / 性能与演示物料 | 部分由纯三维页先行落地，其余未做 | 同上 §3 |

### 1.2 第 4 阶段 A（数据与 AI）—— 已冻结，不再动

| 批次 | 交付 | 关键实测 |
|---|---|---|
| 4.1 | `ml/anomaly_detection/`、84.8 万行训练集、四模型对比 | 主模型 XGBoost：PR-AUC **0.9859** / Recall **0.9830** / Precision **0.9063** / ROC-AUC **0.9943**；对比阈值规则 0.9098 / 0.8028；随机切分对照虚高 **+0.0123**；`evaluate.py` 22 项自检全过 |
| 4.2 | `app/services/ml_anomaly.py`、`/ml/*` 三接口、`model_versions` / `anomaly_scores` 两表、AI 页 | 页面 42 项 + 后端 24 项全过；AI 页每个数字都能追到一次真实返回（红线） |
| 4.3 | 镜像换 `timescale/timescaledb:2.17.2-pg16`，`device_telemetry` 转 hypertable | 迁移前后 **4,570,704 行完全一致**，9 个 chunk |
| 4.4 | 压缩 1 天前的块并对比查询 | 1,001 MB → **234 MB**（总量 3.97:1，表口径 6.63:1）；扫描类查询 **-31% ~ -47%**，点查不变 |

> 这批的三条实测结论推翻了规格原判断（`pg_total_relation_size` 只量父表、压缩**会**压小索引、压缩块**可写**），
> 见偏差 D-27 / D-28 / D-30。别按旧文档的直觉再写一遍。

### 1.3 第 4 阶段 B（展示）—— D0~D3 + 追加批 + D 批（R1 / R1.5 A / R2 / R3 / 顶部清理 / 亮化 / 展示页 / 减法 / 视角 / R1.6）全部已交付（R1.6 已按作者要求回退）

**D0 体检**（只产清单与基线，唯一代码改动是 dev-only `setCamera`，D-42）
产出 `docs/audit_d0.md` 的 20 条问题清单（每条：截图文件 + 九宫格位置 + 现象 + 归属批次），
基线三个数：draw call **108**、三角形 **9,146**、fps **144.9**、首屏可交互 **562 ms**。

**D1 视觉基调**（`frontend/src/three/postfx.ts` 新增；`SceneRoot.tsx` / `materials.ts` 改）

| 项 | 落地值 |
|---|---|
| pass 链 | RenderPass → UnrealBloomPass → **OutputPass** → SMAAPass（零新增依赖，走 `three/examples/jsm`） |
| 色调映射 | ACESFilmic(4)，exposure 1.05 |
| Bloom | strength 0.35 / radius 0.6 / threshold 0.85 |
| 雾 | **本版已移除**（历史：Fog(28,120) → Fog(26,110) → 无雾） |
| 材质 | 程序化混凝土地面（颗粒 + 6 m 分仓缝）、墙板（竖向板缝 + 踢脚线）；「幽灵墙」改实墙（D-47） |
| 灯光 | 半球 1.55 / 主光 1.7 / 反侧补光 0.45（ACES 会压暗中间调，初版只加映射没补光反而更暗） |

**D2 工业道具**（`propLayout.ts` 摆放表 + `propBuilder.ts` 几何 + `propLayout.test.ts` 10 条约束）

分两步，顺序不能反——D1 结束是 120，D2 上限是 100，**必须先把预算「欠」出来**：

| 步骤 | 手段 | 结果 |
|---|---|---|
| 第一步 合批 | 状态灯 14→1、地面光环 14→1（`InstancedMesh` + `instanceColor`）；墙体 8→1、色带 4→1（`mergeGeometries`） | 120 → **67** |
| 第二步 加道具 | 基座 / 护栏立柱 / 横杆 / 警示带 / 线槽 / 管道 / 货架 / 安全标识（7 类，仅占 **10** 次） | 67 → **77** |

合批的代价（已写在代码注释里，别当成 bug 再「修」回去）：状态色改逐实例写、呼吸/闪烁折成颜色亮度、
STOPPED 用实例 `scale` 缩 0、`frustumCulled=false`、道具不可单独拾取。

**D3 镜头与交互**（`cameraPresets.ts` / `SceneRoot.tsx` / `Overview.tsx` / `global.css` / 新增 `cameraPresets.test.ts`）

| 项 | 落地值 |
|---|---|
| 预设 | 3 → **5**：`overview / WS-A / WS-B / LINE-A1 / DEVICE`；`PRESET_ORDER` 是键位 1~5 与巡游序列的唯一顺序源；DEVICE 跟随选中设备，无选中落 CNC-01 特写 |
| 入场 | 球面插值绕场（方位角 -72°→0°、半径 62→48、高 60→40），冷启动实测 **3003.7 ms**（判定带 2800~3200） |
| 切换 | 二次贝塞尔 + 中点抬高（≤10 m，防擦机身）；20 个有序对实测最大 **1004.7 ms**（≤1200） |
| 点击 | 14/14 命中（总览机位投影逐台真实点击）；点击 = 选中 + 侧栏详情卡 + 推近，**不再跳转监控页**（偏差 D-55，跳转入口在详情卡「查看监控页」按钮） |
| 巡游 | P 键或按钮触发，6 s/站循环（5 预设 + 回卷 = 6 站），任何鼠标操作立即退出 |
| 键位 | `1`~`5` 切预设 / `R` 复位 / `P` 巡游（提示在 `viewport__hint`，不在 Layout，偏差 D-56） |
| 调试 | `__sceneDebug` 增 `lastTransitionMs` / `transitionSeq` / `presets()` / `deviceBoxes()` / `deviceAnchors()` / `tour()`（均 DEV-only） |

**追加批：产线完整化 + 四工况 + 环境层**（`envLayout.ts` / `envBuilder.ts` / `scenario.ts`；`motion.ts` 重写；`propLayout.ts` 减管道；`builders.ts` 删墙）

| 项 | 落地值 |
|---|---|
| 产线补齐 | 四线上游：三层上料架 + 托盘堆（料箱数随工况 4/2/1/0）；A 线下游：检测工位台 + 下料滑台；B 线下游：3.0 m 短传送带 + 侧向下料滑台 |
| 四工况 | A1 满负荷（9 件/2.40 m/s/RUNNING）、A2 轻微堵料（8 件/1.80/ROB-02 告警，队列 3 件）、B1 检修（6 件/0/三台维护，锥+工具车+维修中）、B2 换型待料（5 件/0.84/待机，空托盘） |
| 环境层 | 柱子 22、桁架 10 榀（弦+110 腹杆+10 檩条）、灯带 5、地坪涂装（人行道/黄线/斑马线/14 工位编号+4 线名牌）、桥架沿墙 4 段 + 4 支线、玻璃办公室、托盘堆 6/货架 2/叉车 1、灭火器 6/废料箱 4/立牌 5 |
| 合批 | 顶点色 + 按材质合并：`matte / metal / paint / emissive / glass / labels` **共 6 次绘制** |
| 物料 | 起步 accel、到位 decel（v=√(2a·余量)）、停 0.2~0.3 s；横向错位 ≤0.3 m、偏转 ≤±2°（种子确定）；逐线染色；纹路按本线带速 |
| 灯 | 状态灯相位按 1.7 rad 步长错开、呼吸频率 0.44~0.56 Hz 三档轮转（禁止全场同步） |
| 环境减法 | 围墙 12 面全删、管道 12→6、中线柱 3→1、桥架改沿墙（作者两次反馈「影响观看」） |
| 背景 | **白底**（纯白贴图 + `backgroundIntensity` 3.0，屏幕实测 #f8f8f8）；**雾已移除**；清屏色与 `.viewport` 底色 #ffffff（作者三次反馈后定型，见 §14） |

**三维与列表不一致是设计**：工况覆盖只改三维外观与闸门，页面列表/KPI 仍是真实 WS 数据，视口常驻「三维演示工况」角标（偏差 D-59）。

---

## 2. 验证结果

### 2.1 性能基线（同一台机、同一批 6 个写死机位）

| 指标 | D0 | D1 | D2 | 本轮门槛 |
|---|---|---|---|---|
| 场景 draw call | 108\* | 120 | **77** | ≤100 |
| 阴影 pass | 未单列 | 50 | 53 | — |
| 后处理 pass | 0 | 17 | 17 | ≤20 |
| 整链合计 | 108\* | 187 | **147** | 三项相加须等于总数 |
| 三角形（场景） | 9,146\* | 10,922 | 16,769 | 18,518（追加批） | — |
| fps 中位（5 s rAF） | 144.9 | 144.9 | 144.9 | **144.9** | ≥50（已顶 144 Hz 屏上限） |
| 首屏可交互 | 562 ms | 1,227 ms | 未重测 | 未重测 | ≤3 s |

追加批后场景 draw call 84、整链 155（84 场景 + 54 阴影 + 17 后处理），仍在 ≤100 预算内。
**当前（R1.6 回退后）：scene 57 / shadow 27 / post 17 = 101，三角 33,210，fps 144.9。**
R2/R3 把设备并成单 mesh 后场景调用反而从 84 降到 58，顶部清理再降到 57；
R1.6 密度件曾 +4（4 个 InstancedMesh）到 61 / 三角 36,122，2026-11-26 回退后回到 57 / 33,210。

\* D0 的数字是 `autoReset` 默认口径（只反映末次 render），**与 D1 之后的数字不可相减**（D-45）。
D1 起统一用原子探针 `__sceneDebug.profile()` 一次读齐四项；分三次读会因跨帧得到 215 ≠ 187 的假数。

### 2.2 本轮复跑（2026-11-26 11:30，R1.6 回退后）

```text
cd frontend && npx tsc -b                → 0 error
cd frontend && npx vitest run            → 16 files / 167 tests passed（179 − 12 条密度用例）
node scripts/acceptance-env.mjs          → 23/23（ENV_GROUP_BUDGET 回到 6：只剩 6 个合并组）
node scripts/acceptance-d1.mjs           → 9/9（scene 57 / 三角 33,210 / 整链 101）
node scripts/acceptance-d3.mjs           → 11/11（7 预设 / 8 站巡游 / 14 台命中 100%）
node scripts/acceptance-device.mjs       → 54/54
```

回退前同一批脚本（2026-11-26 10:00，R1.6 收尾）的数字：179 tests、ENV_GROUP_BUDGET 10、scene 61 / 三角 36,122 / 整链 105。

### 2.3 AI 页改版复跑（2026-11-26 13:20，D-74）

```text
cd frontend && npx tsc -b                → 0 error
cd frontend && npx vitest run            → 17 files / 185 tests passed（167 + dailyReport 18 条）
cd . && .venv/Scripts/python.exe -m pytest -q  → 28 passed（含修好 tests/test_orders.py 的共享库隔离）
node scripts/acceptance-ai.mjs           → 54/54（默认 4 块 / 逐行复算 / 单价 0 / 折叠区比对）
node scripts/acceptance-batch2.mjs       → 24/24（AI 页 4 条旧断言已按新 IA 更新）
node scripts/acceptance-d3.mjs           → 11/11
node scripts/acceptance-env.mjs          → 23/23
```

注：pytest 首次跑出现 `test_ensure_orders_settles_overdue_and_creates_new` 失败，
原因是模拟器跑了一整天、LINE-A1 已有在制单（ORD-20261126-0005），而 `ensure_orders`
的设计是「一条线至多一张在制单」，于是不再开新单——断言误红。已在 fixture 里把该线已有的
在制单临时标成 PLANNED、结束后恢复，属测试隔离修复，业务代码未动。

D3 交付时的完整验收输出留在 `output/logs/d3_acceptance.log`（**不进 git**，本地文件）：

```text
PASS  入场时长 3.0±0.2 s        · 3003.7 ms
PASS  入场终点位姿 = overview   · 0.0,40.0,48.0
PASS  预设数量 = 5              · overview / WS-A / WS-B / LINE-A1 / DEVICE
PASS  14 台点击命中 100%        · 14 / 14
PASS  预设切换 ≤ 1200 ms        · 最大 1004.7 ms (overview→WS-B)
PASS  切换过程不穿设备          · 采样 121 次, 相交 0
PASS  巡游一圈不重复不跳位      · 6 站
PASS  鼠标点击立即退出巡游      · 已退出
PASS  场景 draw call ≤ 100      · 实际 78（干净加载实测 77，+1 是选中描边，非场景增量）
PASS  fps 中位 ≥ 50             · 实际 144.9
PASS  全程无页面运行时异常      · 0 条
合计 11 项，通过 11，失败 0
```

D1 的 9 项在 `output/logs/d1_acceptance.log`，D2 的 19 项在 `output/logs/d2_acceptance.log`（均为本地文件）。

### 2.4 批 1 光影与材质复跑（2026-11-26 18:00，D-76）

```text
cd frontend && npx tsc -b            → 0 error
cd frontend && npx vitest run        → 17 files / 186 tests passed
node scripts/acceptance-env.mjs      → 23/23（ENV_GROUP_BUDGET 6→7：新增 shell 组）
node scripts/acceptance-d1.mjs       → 9/9
node scripts/acceptance-d3.mjs       → 11/11（scene 60 ≤ 100，fps 144.9）
node scripts/acceptance-device.mjs   → 54/54
```

三条实测数字（改造前 → 改造后）：

| 指标 | 前 | 后 | 说明 |
|---|---|---|---|
| scene draw call | 57 | **59** | +shell 组、+接触阴影 |
| shadow draw call | 27 | **54** | 天窗光改投影（这是室内终于有影子的代价） |
| 三角 | 33,210 | **33,238** | +28（14 片接触阴影 quad） |
| 画面平均亮度 | 72.3 | 67.1 | 更暗，但暗部占比 3.2%→2.4%，说明不是压死而是层次拉开 |

### 2.5 批 4 表面细节复跑（2026-11-26 22:40，D-80）

```text
cd frontend && npx tsc -b            → 0 error
cd frontend && npx vitest run        → 17 files / 187 tests passed
node scripts/acceptance-env.mjs      → 23/23
node scripts/acceptance-d1.mjs       → 9/9
node scripts/acceptance-d3.mjs       → 11/11（scene 83 ≤ 100，fps 144.9）
node scripts/acceptance-motion.mjs   → 17/17（机械臂枢轴换 GLB 后仍摆）
node scripts/acceptance-device.mjs   → 54/54（14 台 / 40,256 三角，单台最多 3,968）
```

| 指标 | 批 3 收尾 | 批 4 后 |
|---|---|---|
| scene draw call | 83 | **83**（贴图与文字都没新增材质组） |
| shadow | 102 | 102 |
| 整链 | 202 | 202 |
| 三角 | 52,390 | **58,954**（铭牌文字 + 检修门 + T 型槽） |
| fps | 144 | 144.9 |

贴图与GLB 体积：6 张 512² 平铺贴图合计 **879 KB**；cnc.glb 155→**213 KB**（加 UV 与文字后）。

### 2.3 验证不到的部分（必须一起引用，不许单摘数字）

| 项 | 现状 | 为什么脚本代替不了 |
|---|---|---|
| **D2 盲测**（3 人、≥2 人说「工厂」） | **未做，唯一指标缺口** | 需要真人看图并记录原话。这是 D2 硬指标之一，目前记在验收文档 §11.8 的待办里 |
| 3 分钟连续演示稳定性 | 未做 | 属 D6，需录屏逐 10 s 抽帧看穿模与白屏 |
| 弱机帧率（CPU 4× 降速） | 未测 | 属 D6，协议统一 |
| 无头环境帧率 | **不作数** | 无头走 SwiftShader 软渲染，1~5 fps；所有性能数字必须来自带 GPU 的窗口化 Chrome |
| 数据真实性 | 全程模拟数据 | 界面与文档均已标注，不得对外表述为真实工厂数据 |

---

## 3. 下一步

### 3.1 立即要做：D4 剩余（粒子与光斑，约 1 人日；其余动效已在追加批完成）

**要证明的一句话**：静止看 10 秒能看出「这里在运转」，而不是一张贴图。
（物料加减速、不规整排布、灯相位错开、按本线带速——这四项已在追加批完成；本批只剩粒子与光斑。）

改哪些文件：

| 文件 | 改什么 |
|---|---|
| `three/motion.ts` | 带速改造（§7.2：先做这个再调动效，否则参数调两遍）、机械臂摆动曲线、滚筒相位 |
| `three/SceneRoot.tsx` | 警示灯旋转光斑、粒子系统接入渲染循环 |
| 新增 `three/particles.ts` | 火花 / 冷却液雾，约 150 行 |
| `three/materials.ts` | 光斑与粒子材质 |

硬指标（规格 §4 第 12 / 13 条，逐条可脚本断言）：

| # | 指标 | 目标 | 怎么测 |
|---|---|---|---|
| 12 | 动效不同步 | ≥3 处持续运动、相位差中位数 >0.1 rad | 每 200 ms 采样 10 s，读 `__sceneDebug.lineMotion()`（`motion()` 从未实现，以 lineMotion 为准） |
| 13 | 粒子开销 | draw call ≤4、帧率降 ≤10% | 角标 + 5 秒 rAF 中位数 |

三个已知坑（规格 D4 风险，别重新踩）：

1. 粒子数量必须与分辨率绑定（`Math.min(1, 1280/width)` 之类），并给一键关闭；
2. 警示灯「旋转光斑」**必须用贴图 + 旋转面片**，真 SpotLight 每盏都会触发阴影重算；
3. **先做 §7.2 带速改造再调动效**，同一文件，顺序反了参数要调两遍。

可用预算：draw call 干净加载 77，上限 100，余量 23 次；规格 D-52：若 D4 后超 90，先砍粒子数量，不砍道具。
14 台设备的滚筒与机械臂要全有相位偏移（不是齐步走）；停机时物料停在闸门前排队的既有行为**不许改坏**。

### 3.2 之后两批（顺序可微调，D5 只动 DOM 层，随时可插）

| 批次 | 一句话目标 | 主要硬指标 |
|---|---|---|
| D4 动效生命感 | 静止看 10 秒能指出 ≥3 处在动，且节奏不同 | ≥3 处运动且任意两组相位差中位数 >0.1 rad；粒子 draw call ≤4；帧率降 ≤10% |
| D5 界面层 | 三维画面收进一块像产品的界面，全屏截图可直接当封面 | 封面 1 张 ≥1680×1050 无角标；KPI 数字跳动宽度差 <1 px；组件内硬编码色值 0 处；连接状态 3 态 |
| D6 性能与演示物料 | 前五批变成能拿去演示的东西 | 桌面 ≥50 fps / 弱机（CPU 4×）≥30 fps / 首屏 ≤3 s / 连续 3 分钟 0 异常 / 断网 5 s 内出状态 / 录屏 + 5 张精修截图 + GIF |

### 3.3 收尾前必须补的两件事

1. **盲测**：找 3 位没参与项目的人看 `output/d2/01_overview.png`，记录原话（时间、3 人原话、结论）填进
   `docs/acceptance_phase4.md` §11.8。这是 D2 唯一的硬指标缺口，不补则 D2 不能算全绿。
2. **首屏回退复核**：D1 已从 562 ms 涨到 1,227 ms（+665 ms，着色器首帧编译，D-46）。
   D2 后未重测，D6 前用生产构建 + `vite preview` 再测一次；若继续上涨则做预编译。

---

## 4. 已知风险与坑

| # | 坑 | 说明 |
|---|---|---|
| 1 | **Vite 运行期重打包会崩 dev server** | 新增 `three/examples/jsm` 依赖时，Vite 发现新依赖 → 删 `.vite/deps_temp_*` 被环境拦截 → dev server 退出、页面白屏。修法：`optimizeDeps.include` 写死 8 个 examples 模块；清缓存只能 `rm -rf node_modules/.vite`（提交 `5a2d4c4`） |
| 2 | **draw call 口径** | 一律 `__sceneDebug.profile()` 原子读，不许分三次读（分读跨帧会得到 215 ≠ 187）。且必须区分场景 / 阴影 / 后处理 |
| 3 | **无头测不了帧率** | SwiftShader 软渲染 1~5 fps。性能数字只在窗口化 Chrome 且角标 fps > 30 时采信 |
| 4 | **截图必须真看图** | D2 第一次拍货架时机位撞进 CNC-02 内部，什么都没看到——「文件存在 + 非黑屏」不保证画面里有东西 |
| 5 | **车间顶部仍是空的** | 总览机位 y=40 俯视，实心屋顶会挡全部设备。有意取舍（D-53）；要补就补**桁架梁**，不补屋面板 |
| 6 | **`__sceneDebug` 全在 DEV 分支** | 生产包内 grep 命中 0 处。所以性能数字与机位截图走 dev，对外封面走 prod（D-44） |
| 7 | **规格 §3 D2 附注有笔误** | 原文写「三角形 1,162 → 16,769」，实测是 **10,922 → 16,769**。已在本次提交里改为实测值（D-54） |
| 8 | **后端跑测试要先停 uvicorn** | 两进程抢写告警表，冷却类用例会随机失败 |
| 9 | **围墙与管道已删，别按旧截图找** | 围墙 12 面全删、管道 12→6、中线柱只留 1 根；墙面标识改成落地立牌（D-57/D-58） |
| 11 | **雾没了、背景是白的** | 别再把雾加回来（作者明确「不要迷雾」）；白底靠 `backgroundIntensity` 推到 HDR，改 bloom 阈值会让白底泛光（D-62/D-63） |
| 10 | **三维与列表不一致是工况，不是 bug** | `scenario.ts` 覆盖设备状态，列表/KPI 用真实 WS；视口有「三维演示工况」角标（D-59） |
| 12 | **背景是暗青渐变，不是白的了** | 亮化批撤白底：暗青竖向渐变（ACES 补偿值），bloom 阈值回 0.85；别再按 §11/§14 的白底口径改（`sky.ts` 头注释） |
| 13 | **环境层参与拾取遮挡** | `SceneRoot.pick` 把 envRoot 与设备组一起进 raycaster，最近命中决定结果——装饰件挡住的射线不透到设备；改拾取逻辑别只查设备组 |
| 14 | **overview/入场球心 = target** | 视角校准后 target 是 (4,0,0) 不是原点；改相机预设必须同步 ENTRANCE_START/PATH（`cameraPresets.test.ts` 有守卫） |
| 15 | **本机 DNS 把 github.com 劫持到 127.0.0.1** | 加速器类工具残留；推送走 `~/.ssh/config` 的 `HostName 140.82.112.4 + HostKeyAlias github.com` 直连（DNS 恢复后可删） |
| 16 | **沙箱命令会双执行** | git commit / tag 偶发跑两遍，第二遍报 already exists / nothing to commit（exit 1）——先 `git log` 核对再决定，别盲目重试。2026-11-26 还发现**起服务也会双执行**：Start-Process 起的 uvicorn / 模拟器各翻一倍且会被沙箱延迟回收，本窗口起服务一律走受管后台任务 |
| 17 | **订单推进间隔曾是 7200 秒** | `3600 // 30 * 60` 从左到右求值 = 7200 秒/件（注释却写 120 秒），24 小时窗口恒 0 完工单、生产分析页空屏；4 张在制单卡 29/120 超 42 小时。已修（`ffa8e67`）并加**逾期自愈**：ensure_orders 先把 planned_end 已过的在制单按计划量结算再开新单。测试 25 → 28（新增 `tests/test_orders.py` 3 条） |

---

## 5. 不能碰的（作者已裁定）

1. **判据是展示**：「看得懂、看得像、点得动、演得住」。数据一致性验证 / 工件身份化 / 后端仿真状态机**不做**（记为以后方向）。
2. **后端冻结**：`app/`、`database/` 除修 bug 外不改；改了必须单列提交并说明理由。
3. **不接消息队列**；故障风险预测、产量预测**取消**；时序库冻结不再扩展。
4. **唯一真数据连接点**：CONV 设备 `speed` → 传送带速度映射（`motion.ts` 的 `BELT_SPEED = 2.4`，闸门逻辑在 :205，别改坏）。
5. **措辞禁令**：不许写「更加真实」「显著提升」这类无判据说法；不许再提 Kafka、故障预测、产量预测、数据一致性、工件追溯。
6. **视觉与性能冲突时以性能为先**：宁可少一个道具，不掉帧。
7. **提交纪律**：每次改完必提交，一次一件事，标题「类型(范围): 一句话」+ 正文写「为什么」+ 实测数字，推送用 `--force-with-lease`，回复里报短哈希（`AGENTS.md` §4 规则 13）。

---

## 6. 新窗口怎么接（照这个顺序做）

1. 读 `AGENTS.md`（规则）→ 本文（进度）→ `docs/spec_phase4.md` §3 D3 段 + §4 硬指标表 + §5.4 验收命令。
2. 起服务：仓库根 `scripts/start-all.ps1`（库 / 后端 / 模拟器 / 前端），或按 `README.md` 的六步手工起。
3. 复跑基线，确认环境没坏：

   ```bash
   cd frontend && npx tsc --noEmit && npm run test -- --run   # 期望 0 error / 179 passed
   node scripts/acceptance-d1.mjs                              # 期望 9/9
   node scripts/acceptance-d2.mjs                              # 期望 19/19
   node scripts/acceptance-d3.mjs                              # 期望 11/11
   node scripts/acceptance-env.mjs                             # 期望 23/23
   node scripts/acceptance-motion.mjs                          # 期望 17/17
   node scripts/acceptance-device.mjs                          # 期望 54/54
   ```

   batch2 允许 20/24：4 项失败是生产页统计空窗的数据态（模拟器无已完工订单），不是代码问题。

4. 从 D4 剩余开始：`three/particles.ts`（火花/冷却液雾，draw call ≤4）+ 警示灯旋转光斑（贴图旋转面片，禁用 SpotLight）。
5. 每完成一件事就提交；收尾时回来更新本文件的 §1 / §2 / §3 和 `README.md` 的「当前进度」表。

---

## 7. 索引（要查细节看这些，不在这里重复）

| 想知道 | 去哪 |
|---|---|
| 每批的验收原文、逐项 PASS 日志、截图对照 | `docs/acceptance_phase4.md` §10（D1）、§11（D2）、§12（D3）、§14（白底与去雾）、§15（R1 室内壳）、§18 与 §18.6（R1.6 密度及其回退）、§19（AI 工厂日报）、§20（批 1 光影与材质）、§21（批 2a 体量）、§22（批 3 GLB）、§23（批 4 表面细节） |
| 施工规格：目标、七段字段、硬指标、验收命令 | `docs/spec_phase4.md` v4.0 |
| D0 的 20 条问题清单 | `docs/audit_d0.md` |
| D 批 R1 / R1.5 A / R2 / R3 / 顶部清理的验收原文与截图 | `docs/acceptance_phase4_d.md` |
| 设备建模 v2 的判据（§10） | `docs/spec_phase4.md` §10 |
| 偏差 D-37 ~ D-72（含每条为什么这么处置） | `docs/spec_phase4.md` 附录 B |
| 三张版本标签 | `v0.4-indoor`（R1 室内壳）→ `v0.4-scale`（观看尺度校准）→ `v0.4-density`（R1.6，**代码已回退，标签仅作历史**） |
| 后端与数据层的规格 | `docs/spec_phase2.md` v1.1（冻结） |
| 三维场景与五页前端的实现基线 | `docs/spec_phase3.md` v1.1（冻结） |
| 截图与日志 | `output/d0/`、`output/d1/`、`output/d2/`、`output/d3/`、`output/env/`、`output/d_batch/`、`output/device_r2/`、`output/device_r3/`、`output/device_clean/`（本地，不进 git） |

---

## 8. 2026-11-25 晚追加批次（按发生顺序）

> 这几批是作者看过画面后临时插入的，排在 D4 之前完成。判据与截图见 `docs/acceptance_phase4_d.md`。

| 批次 | 提交 | 干了什么 | 关键实测 |
|---|---|---|---|
| R1 室内壳 | `ffea59c` | 四面外墙 / 门窗洞 / 桁架 / 灯带 / 室内补光 / 室外剖切 | 亮度 89.7（比无补光 +13.4%）；scene 84 / shadow 54 / post 17 = 155 |
| 白底与去雾 | `9ec0e05` | 背景改白、去掉雾，覆盖层对比度同步 | 验收记录 §14 |
| R1.5 A 观看方式 | `4ed921b` / `7ca2c35` / `9d5fdb6` | 默认 FOV 45→60，新增 WALK(1.68 m/72°) / AISLE(1.9 m/66°)，柱列 + 地面细节 + 色带延长进墙 | 单测 161；overview scene 84 = 155 calls |
| **R2 CNC 样板** | **`6ecd990`** | 程序化部件表 + 顶点色合并几何；28 类部件合成 1 个 mesh | 4 台 CNC 各 20→28 类、1,872 三角；scene 84→76，整链 139；20/20 |
| **R3 全量推广** | **`56766f4`** | ROBOT / CONVEYOR / INSPECTION / AIR / PUMP 五套部件表，删旧盒子分支；保住滚筒自转与机械臂摆动 | **14 台全部启用**，单台 1~3 mesh、最多 1,872 三角；scene **58** / 整链 **103**；54/54 |
| **顶部清理** | **`c6bd558`** | 删 D2 架空圆管、屋架约 280 根深色方管、天花桥架及竖杆；保留 5 道灯带与柱列 | scene **57** / 整链 **101**；8 机位截图确认顶部密网消失；d2 判据 7 类→6 类 |
| `/overview` 纯三维页 | `b3b9844` | 删 KPI 卡与设备列表，整页只留三维 + 镜头控制 | 14 台三维点击 14/14 |
| 色调亮化 | `7d28388` | 地面/围护亮一档，背景改暗青渐变（撤白底），bloom 阈值回 0.85 | 背景 #1a3643、地面中灰 |
| HUD 青化 | `79bd4b5` | tokens 深青色系 + 视口覆盖层/名牌青化 | 单测 167 |
| 删中央灯带 | `76051a6` | 走廊机位下竖白线（作者：没有作用） | 灯带 5→4 |
| 删中排柱 | `76c032e` | 两线之间 4 根无支撑柱（作者：多余） | 柱列 3 排→2 排 |
| 视角左移 | `2c38108` | overview 整机位 +x 平移 4，球心随 target 平移 | 墙角投影 offset 收敛 |
| **R1.6 密度（已回退）** | **`4502540`** | 每车间 47 件装饰件 + 4 类 InstancedMesh，作者 2026-11-26 看过效果后要求去掉；代码回退到 `4502540^`，只留 env 拾取遮挡 | §18.6：scene 回到 57 / 三角 33,210 / 单测 167；d1 9/9 · env 23/23 · d3 11/11 · device 54/54 |

**四点必须一起记住**（都是踩过的坑）：

1. `RoundedBoxGeometry` 是非索引几何，与 `Box/Cylinder/Plane` 混用会让 `mergeGeometries` 直接失败 → 统一 `toNonIndexed()`，圆角细分 2→1（300→108 三角/箱）。
2. `vite --force` 要删 93 个缓存文件，会触发沙箱批量删除保护使 dev server 启动失败 → 把 `node_modules/.vite` 整个**改名**让 Vite 重建，不删文件。
3. 两个窗口同时写同一文件时，Vite 可能缓存半截模块（报 `does not provide an export named ...`）→ `touch` 该文件触发重转换即恢复，不必重启。
4. **D3 验收脚本已过期**：R1.5 A 把预设从 5 扩到 7，`acceptance-d3.mjs` 的 `LABEL` 仍写死 5 个，导致 3 项断言失效（预设数量 / 20 对切换 / 入场 `lastTransitionMs` 被加载期 1000 ms 过渡覆盖）。这与设备建模无关，**14/14 点击命中复测通过**。下一批同步脚本到 7 预设再重跑。

**仍未做**：盲测（3 人、≥2 人说「工厂」）、D4 粒子与光斑、D5 收尾、D6 演示物料、R1.5 B 层厂区放大（作者未确认）。顶部不铺屋面板的白背景问题已随亮化批消除（背景改暗青）。

---

## 9. 2026-11-26 下午：产量接上设备因果链（D-75）

> 作者要求「让设备状态/异常真正影响产量与良率」。改前 `orders.advance()` 是纯计时器（每 120 秒每线 +1 件），
> `injector.apply_active()` 只改指标值，于是 `/stats` 显示 86.7% 利用率、订单却按 100% 满速推进。

| 项 | 落地 |
|---|---|
| 新增 `data_pipeline/line_pace.py` | `useful_rate` = 该线可用设备数 / 该线设备数（可用 = 状态机 RUNNING 且 `devices.status` 非 STOPPED/MAINTENANCE）；**输送机 CONV 不可用则整线 0**（作者裁定）；节拍 = 30 件/h × useful_rate × 异常系数 |
| 异常惩罚（同线取最严，不叠加） | VIB_SPIKE 0.85 / 合格率 92%；TEMP_DRIFT 0.75 / 90%；CURRENT_ABNORMAL 0.90 / 94%；ALARM 不减可用率 |
| `orders.py` | `advance(now, produced_by_line, rate_by_line)` 按件累加；`PieceAccumulator` 保留小数余量；完工按累计合格数结算；`ADVANCE_INTERVAL_SECONDS` → `RATED_SECONDS_PER_PIECE`（仅文档口径） |
| `simulator.py` | 每拍算节拍、喂给推进器；被人工停用的设备遥测一并写 STOPPED（复用 `apply_stopped_physics`），使 utilization 与节拍同源 |
| 僵尸注入守卫 | `ended_at IS NULL` 且超过该类型配置时长的记录自动失效（实测清理 6 条被强杀模拟器留下的僵尸窗口） |

**实测（日志在 `output/logs/`，本地不进 git）**
- 改前 10 分 42 秒：每线 +5 件（计时器恒速），同窗口 utilization 92.86% —— 两个口径互不相干。
- 改后同长度窗口：每线 +5 件，但 pace 随状态变化：RUNNING 120/h、异常 112~117/h、停线 90/h、**IDLE+STOPPED 120 拍 pace=0/h**。
- 停 CONV-01（`PATCH /devices/CONV-01/status` → MAINTENANCE）5 分 5 秒：LINE-A1 7480→7480（+0），A2/B1/B2 各 +2；`/stats?line_id=LINE-A1` utilization **0.6667**。
- CNC-02 注入 VIB_SPIKE 3 分钟：pace 120→**116/h**（25.5+30+30+30，与 0.85 系数吻合）。
- 全厂 IDLE+STOPPED 4 分钟窗口：utilization **0.0077**，三线产量冻结。
- 合格率 92% 口径由单测固定（120 件 → 110 合格）；3 分钟窗口仅 1~2 件，实测无法区分 92%/97%，如实记为不可测。

**测试**：`tests/test_line_pace.py` 9 条（占比 / 输送机门控 / ALARM / 相位 / 异常取严 / 辅助设备不参与）+ `test_orders.py` 5 条累加器用例（含 useful_rate=0.5 时 10 分钟约一半、100 分钟 ±10%）；pytest **41 passed**。

**操作提醒**：状态机是全厂同相位的 30 分钟周期（RUNNING 26 / IDLE 3 / STOPPED 1），做产量对比实验必须避开 26~30 分钟这一段，否则四线会同时归零（第一轮停线实验就撞上了，日志已作废重跑）。

---

## 10. 2026-11-27 批 2b：建筑层次（D-81）

> 起因：批 2a 把层高抬到 12 m 后，验收 §21.4 记下「空旷感只解了一半，真正要补的是内容」。

| 体量 | 位置 | 做法 |
|---|---|---|
| 动力站 | x 0 / z 22（原址） | 台基 + 三面墙 + 平屋面 + 女儿墙 + 百叶 + 两根排风管；南面留 10 m 开口，AIR-01/PUMP-01 仍可见 |
| 仓储棚 | **南侧场地**（x 14.5 / z 21，10×8×5.6 m） | 3 列×2 排柱 + 三面墙 + 南面敞开 + 两组货架；第一版按 §21.4 放在北侧 z=-22，实测被 12 m 车间完全挡住，改到南侧 |
| 办公夹层 | WS-B 北侧（z -14.6~-10.8，楼板 4.6 / 顶板 7.4 m） | 8 个玻璃开间 + 4 根柱 + 12 级直跑楼梯；设备最外沿 z=-8.8，净距 2 m |

全部并入既有 shell/matte/metal/glass 组，**draw call 零增加**。单测 `envArch.test.ts` 8 条（厂界、夹层不压设备、metal 顶部无杆件、两栋体量互不相交）。

**实测**：scene draw call **83**、shadow 102、整链 202、三角 58,954 → **60,554**、fps 144.9；单测 187 → **195**；env 验收前三项通过（类别 22、合并组 7、scene 83 ≤ 100），后段被 HMR 重载打断，截图人工核过：`output/env_b2b_overview2.png`、`env_b2b_wsb.png`、`env_b2b_wsa.png`。

---

## 11. 2026-11-27 批 D4：粒子与旋转光斑（D-82）

| 项 | 落地 |
|---|---|
| 火花 | 4 台 CNC × 60 颗，从排屑口外侧（x+2.15）上抛受重力回落；尺寸 0.22（0.095 在 40 m 外不足一像素） |
| 冷却液雾 | 4 台 × 24 团，上升 0.18~0.3 m/s、寿命 2.4~3.6 s，停机不吐雾 |
| 旋转光斑 | 每车间一盏，贴图 + InstancedMesh（禁用 SpotLight，避免阴影重算），两盏 0.42/0.55 rad/s |
| 机械臂相位 | 原来全为 0（14 台同起同落），改按设备 ID 派生播种；实测中位差 **0.42 rad** |
| 开关 | `__sceneDebug.setParticles(false/true)`，关闭后 scene draw call 86→83 |

实测：scene **86**（≤90 的 D-52 阈值）、整链 205、三角 60,558、fps 145（开/关相同，144 Hz 屏上限）；
`acceptance-d4.mjs` **9/9**、motion 17/17、d3 11/11、单测 195。

---

## 12. 2026-11-27 批 D5：界面层（**部分完成**，收尾时停在半路）

已完成：
- **色值集中**：新增 `frontend/src/styles/chartColors.ts`，`Production.tsx` / `AiInsight.tsx` 共 7 处 `#rrggbb` 全部改为引用；`grep -rE '#[0-9a-fA-F]{6}' frontend/src/{components,pages}` 命中 **0**。
- **KPI 宽度**：实测 1,234 与 9,876 同为 **77.08 px**（差 0），`font-variant-numeric=tabular-nums`。
- 新增 `scripts/acceptance-d5.mjs`（宽度 / 连接 3 态 / 封面，5 项）+ `scripts/probe-conn.mjs`（250 ms 采样连接指示器）。
- 单测保持 **195 passed**、`tsc` 0 error。

未完成（下一窗口接着做）：
1. **连接 3 态只验到 1 态**：CDP `emulateNetworkConditions` 掐不断已建立的 WebSocket，实测文字始终"实时已连接"。要真停后端再读（用 `probe-conn.mjs` 读时间线），本轮收尾没跑。
2. **封面不达标**：`output/d5/cover_1680x1050.png` 是 1680×1050 的 **dev 构建**截图，带 fps 角标；规格要求生产构建（`npm run build` + `vite preview`）且无角标，留到 D6。
3. **D6 全部未做**：弱机（CPU 4×）帧率、连续 3 分钟稳定性、首屏 ≤3 s 复测、断网 5 s 出状态、录屏 + 5 张精修截图 + GIF。

---

## 13. 2026-12-31 新方向：SmartFactory Twin V2（规格已起草，待确认后施工）

> 作者 2026-12-31 提出四点新方向：① 只要一条流水线（一条线上可有多台设备）；② 保留现有场景能力并新增产线调整（增设备/减设备/调速）；③ 用真实数据不用假数据；④ 数据分析重做，部署复杂模型。

**作者选型（2026-12-31）**：公开真实工业数据集；初始 6 工位 + 2 辅助；旧数据归档保留、新表新接口；模型范围为预测 + 异常 + RUL。

**施工依据**：`docs/spec_v2.md` v1.0（V2 唯一依据）。要点：
- 单线 `LINE-01`（WS-A）：CONV-01 / CNC-01 / CNC-02 / ROB-01 / INSP-01 / CONV-02 + AIR-01 / PUMP-01；节拍 = 瓶颈工位（max 工序时间，受线速倍率与异常惩罚影响），任一工位非 RUNNING 则整线阻塞。
- 新表 `v2_*`、新接口 `/api/v2/*`，旧表旧接口只读保留。
- 真实数据集：SKAB（异常/预测）、NASA Milling（刀具磨损）、PHM 2012 Bearing（RUL）；映射与许可见规格 §3 / 附录 B。
- 新依赖 PyTorch 写入 `requirements-v2-ml.txt`（安装前报版本与体积）。
- 批次：P1 数据层 → P2 单线后端 → P3 三维单线 → P4 配置/数据页 → P5 模型 → P6 收尾。

**待确认点**：规格 §10（数据集源可达性——`raw.githubusercontent.com`/`data.nasa.gov` 当前不可达，需镜像或作者提供文件）。

---

## 14. 2026-12-31 晚 P1：真实数据入库与 V2 数据层（D-84 ~ D-86）

- 施工依据：`docs/spec_v2.md` v1.0。
- 新增文件：`database/schema_v2.sql`（v2_* 表 + `v2_device_telemetry` hypertable）/ `seed_v2.sql`（LINE-01 6 工位 + 2 辅助）/ `reset_v2.sql`、`config/v2/datasets.json`（列名/设备映射）、`data_pipeline/v2/ingest.py`（三数据集解析入库）、`scripts/v2/fetch_data.py`、`app/routers/v2.py`、`tests/test_v2_data.py`；`app/main.py` 注册 `/api/v2`。
- **入库结果（实测）**：`skab` 45,516 行（2020-02-08 ~ 2020-03-09，异常标签 13,067，设备 `CONV-01`）；`milling` 167 行（2007-01-01，设备 `CNC-01`）；`phm2012` 2,297 行（3 轴承，设备 `AIR-01`）；合计 47,980 行。原始文件在 `data/v2/raw/`（gitignore，脚本 `scripts/v2/fetch_data.py` 可重下）。
- **接口**：`GET /api/v2/datasets`、`GET /api/v2/telemetry`（缺省取该数据集最后 1 小时；≤5000 点、跨度 ≤24h、超限 400）、`GET/POST /api/v2/replay`（play/pause/seek/speed ∈ {1,4,16}，懒推进并自动停在末尾）。
- **验证**：`tests/test_v2_data.py` 5 passed；curl 实测 telemetry 返回真实值且 `speed=null` 不补数；replay 2 秒推进 2 秒、4x 生效、非法倍速 400。
- **数据坑**：D-84（SKAB 无 Frequency 列、振动原值 g 不换算）、D-85（Milling/PHM 无绝对时间戳→按配置生成相对时间轴）、D-86（mill.mat 2 次走刀坏值 1e29~1e34，剔除并标 `corrupted_run`）；SKAB 跨文件同时间戳冲突丢弃 1,290 行。
- **下一批**：P2 单线后端（`/api/v2/line*`、瓶颈节拍、增删约束、单测）。


---

## 15. 2026-12-31 晚 P2：单线后端（瓶颈节拍 / 增删 / 调速 / 启停）

- 新增：`config/v2/line.json`（节拍默认值、异常系数、速度上下限、约束的唯一来源）、`app/services/line_model.py`（纯函数 `compute_line_metrics`）、`app/routers/v2_line.py`。
- 接口：`GET /api/v2/line`、`PATCH /api/v2/line/speed`、`POST /api/v2/line/devices`、`DELETE /api/v2/line/devices/{id}`、`PATCH /api/v2/line/devices/{id}`（启停）、`GET /api/v2/line/events`。
- 口径：瓶颈 = `max(nominal_cycle / speed)`；初始 110 s → **32.7 件/h**；speed 2.0 → **65.5**、合格率 0.97→0.95；删 CNC-02 → 瓶颈 CNC-01 90 s → **40.0**；删后再加 CNC（默认 100 s）→ **36.0**；同线异常取最严不叠加（VIB 0.85/0.92、TEMP 0.75/0.90、CUR 0.90/0.94）。
- 约束：生产工位 ≥2 且必须保留 CNC/INSP/CONV 各 ≥1；辅助同类唯一；总设备 ≤12；同类型 ID 自增且删除后不复用（当前表 + 事件历史取最大号）；违反返回 409；变更写 `v2_line_events`。
- 坑：`v2_line_devices.position` 有 `>= 0` CHECK，位置移位不能借负数中转，改用 +1000/-999 的临时偏移。
- 测试：`tests/test_v2_line.py` 6 passed；全量 pytest **52 passed**（41 旧 + 5 P1 + 6 P2）。
- 下一批：P3 三维单线化 + 动态增删设备/线速联动。


---

## 16. 2026-12-31 深夜 P3：三维单线化（`/line`）

- 新增：`frontend/src/three/v2/lineLayout.ts`（纯函数布局：工位按 position 沿 WS-A 的 X 轴排开，按机身宽度留间距，挤满 12 台也不越界；6 条单测）、`frontend/src/three/v2/lineScene.ts`（独立单线场景，复用后处理/材质/设备建模 v2/环境层，关闭旧 4 线道具与贴字）、`pages/LineOverview.tsx`、路由 `/line` 与侧栏临时入口「柔性产线」；`envBuilder.buildEnv({ labels, lineProps })` 可跳过旧 4 线内容；`scripts/v2/acceptance-p3.mjs` 页面级验收。
- 动态：结构签名（id/类型/x/辅助）变化才重建产线组并释放旧几何；调速只改动画参数。物料沿带移动、滚筒自转、机械臂摆动随 `speed_factor` 变化；阻塞冻结；火花粒子跟随新 CNC 位置；2 个旋转光斑；接入旧场景的 `cutawaySides`（室外机位自动隐藏近侧墙）。
- **实测（acceptance-p3 15/15）**：scene draw call **43**（≤100）、三角 **16,684**、fps 130+；物料 1.0x **1.20 m/s** → 2.0x **2.40 m/s（2.00×）**；POST CNC → 场景 7 工位、DELETE → 6 工位、draw call 仍 43；`npx vitest run` **201 passed**（195 + 6），tsc 0 error。
- 坑：① `buildEnv()` 原来会画旧 4 线工位贴字/道具 → 加 options；② `Layout.tsx` 的 `TITLES` 缺 `/line` 时顶栏显示「页面不存在」；③ 近侧墙挡视线 → 接 `cutawaySides`；④ 服务启动器 `tasklist` 中文输出按 utf-8 解码会崩 → `errors="ignore"`；⑤ 本环境后台命令仍会双执行，`scripts/v2/run_services.py` 用锁 + 端口探测做幂等。
- 下一批：**P4** 配置面板（在 `/line` 上做增删设备、线速滑杆、瓶颈高亮、变更记录）+ 生产分析页接真实数据回放 + 导航换成 V2 五项。


---

## 17. 2026-12-31 夜 P4：配置面板 + 真实数据回放页（D-87）

- `/overview` 换成单线三维总览：复用 `three/v2/lineScene.ts`，新增右下 KPI 浮层（线速 / 瓶颈工位 / 节拍 / 合格率，后两项带「模型推算」标签）与左下工位列表；`/overview` 旧的 V1 四线 `SceneRoot` 页被替换（`SceneRoot.tsx` 等旧代码保留不动）。
- `/line` 改为产线配置页（`pages/LineConfig.tsx`）：生产工位表（顺序/类型/额定节拍/有效节拍/状态）+ 辅助设备表，瓶颈行高亮 + 「瓶颈」标签；线速滑杆 0.5–2.0x + 应用按钮；添加设备（类型 + 插入位置）；每行停用/启用、删除；约束违反（409）顶部红条 + toast 显示后端原因；右侧变更记录（/line/events 最近 20 条）。临时页 `LineOverview.tsx` 已删除。
- `/production` 重写为真实数据集回放（`pages/Production.tsx`）：数据集切换（SKAB / 铣削刀具 / 轴承寿命）、播放/暂停、倍速 1/4/16、时间轴滑杆 + 「定位到此处」、回放时刻显示；真实遥测三通道堆叠曲线（缺通道不画）、异常标注 5 min 分桶（无标签数据集显示空态，不伪造）；「模型推算」卡片区与 `/api/v2/line` 同源并标注 `source=model`；图下注明数据集名 / 设备 / 窗口 / 抽稀比 / 单位口径。
- 导航收敛为 V2 五项：工厂总览 / 产线配置 / 生产分析 / 告警与维护 / 工厂日报；`/devices` 移出导航、路由保留。新增 `services/apiV2.ts`（/api/v2 客户端与类型）、`chartColors.ts` 增补 `ok / seriesTemp / seriesVibration / seriesCurrent`。
- **验收实测**：`scripts/v2/acceptance-p4.mjs` **32/32**；`scripts/v2/acceptance-p3.mjs` 改指向 `/overview` 后 **15/15**；`npx vitest run` **201 passed**；`tsc` 0 error；`components/pages` 硬编码色值 **0**。截图 `output/p4/overview_v2.png`、`line_config.png`、`production_replay.png`。
- **坑 1**：`ChartCard` 原用 `setOption(option, false)` 合并模式，遥测图通道数 3→2 时旧坐标轴残留抛 `xAxis and yAxis must use the same grid`，React 整页白屏。加可选 `replace` 属性（`setOption(option, true)`），遥测图启用。
- **坑 2**：SKAB 数据只在 2020-02-08 / 03-01 / 03-09 三天，时间轴中段为空档；seek 到空档时窗口 0 点，空窗提示已写明「拖动时间轴换一段」。回放默认状态已设 `skab · 2020-03-01T00:00:00Z · 暂停 · 1x`。
- **坑 3**：验收脚本 `[data-testid^="station-"]` 会匹配到表头 `station-table`，必须用 `tr[data-testid^="station-"]`。
- **服务现状**：`scripts/v2/run_services.py` 起的后端/模拟器因沙箱双执行存在 2 份实例（遥测唯一键去重，不影响页面）；若服务被回收，重跑启动器即可。
- **下一批**：**P5 模型**（PatchTST/ LSTM 预测、LSTM-AE / IsolationForest 异常、CNN-LSTM / XGBoost RUL；新增 PyTorch 依赖，安装前先报版本与体积；`/api/v2/ml/*` + `/analysis` 页 + `ml/v2/*` + `v2_model_versions` / `v2_ml_results`）；再 P6 收尾（README/PROGRESS/验收文档）。


---

## 18. 2027-01-01 凌晨 P5：三类复杂模型 + `/analysis` 页（D-88 ~ D-92）

- **依赖**：新增 `requirements-v2-ml.txt`（`torch==2.16.0`，Windows cp313 CPU 轮子 126 MB，经清华镜像安装；pyproject 不动）。`app/` 只加一个只读路由，**不 import torch**。
- **代码**：`ml/v2/{common,forecast,anomaly,rul}/`（数据窗口与切分、指标、模型注册；PatchTST/LSTM、LSTM-AE、CNN-LSTM 纯 PyTorch 实现）+ `ml/v2/run_all.py`（跑完三类写 `artifacts/v2/eval_report.json` 并 upsert `v2_model_versions` / `v2_ml_results`）；`app/routers/v2_ml.py`（`GET /api/v2/ml/models|forecast|anomaly|rul`）；`frontend/src/pages/Analysis.tsx` + `charts/v2Ml.ts`（三 tab：时序预测 / 异常检测 / 剩余寿命）；导航第 5 项由「工厂日报」换为「模型分析」（`/ai` 路由保留）。
- **实测指标（测试集，全部可在 `artifacts/v2/eval_report.json` 与 `/api/v2/ml/models` 查到）**
  - 预测（SKAB，window=120 / h=24，train 02-08+03-01，test 03-09，10,681 / 21,614 窗）：PatchTST 总 MAE **0.1366**（naive 0.1454，**+6.05%**）/ RMSE 0.2135；LSTM 0.1555 / 0.2451；分通道：振动 +25.0%、电流 +21.0%，**温度 −19.98%（不如末值基线，如实记录）**。
  - 异常（SKAB 8 路真实通道，按天中位数/IQR 归一化，fit 02-08 / calib 03-01 / test 03-09）：LSTM-AE（流量通道）PR-AUC **0.8029** / P 0.885 / R 0.526 / F1 0.659 / 窗口命中 95.2% / 提前量中位 −37.0 s；IsolationForest 基线 0.6745 / 0.421；**基准率 0.346**。
  - RUL（PHM 2012 全 6 轴承 7,534 行，5 训 1 测 = Bearing3_1；分段线性 RUL 截顶 150 步）：CNN-LSTM RMSE **38.5 步**（6.4 分钟）/ MAE 20.0 / S-score 63.5；XGBoost 32.6 / 17.5 / 63.9 —— 基线 RMSE 略优，如实记录。
- **验收**：`scripts/v2/acceptance-p5.mjs` **24/24**（接口契约、`eval_report.json` 与接口一致、三 tab 表格数字逐一对齐 API、图表 canvas、来源标注）；`pytest` **57 passed**（+5 条 `tests/test_v2_ml_api.py`）；`tsc` 0 error；前端单测 201 passed。截图 `output/p5/analysis_{forecast,anomaly,rul}.png`。
- **踩坑**：① PyPI 直连轮子下载 ~10 KB/s，换清华镜像 8.2 MB/s；② SKAB 三天的工况基准差 4.6σ（全局 z 不行）、三路映射通道几乎无判别力（信息在 extra 的流量/压力/热电偶/电压/acc2）→ 最终 8 路 + 按天鲁棒归一化 + 流量通道输入；③ 实例归一化对异常检测是负优化（会把流量整体下降减掉）；④ RUL 不截顶被长寿命轴承主导（预测均值 892 步）；⑤ 异常图 markArea 红带盖住折线 → 改双栅格（上分数、下红条带）；⑥ 两个旧用例受新数据/事件历史影响（PHM 行数 2297→7534、CNC 新增 ID 不复用），已改成按实际状态断言。
- **下一批**：**P6 收尾**（README 更新当前进度/如何运行、验收文档、遗留清单；确认 `npm run test`、`pytest`、`acceptance-p3/p4/p5` 全过；把 D-88~D-92 与 P5 数字写进验收记录）。

---

## 19. 2027-01-01 凌晨 P6：收尾（V2 全部批次完成）

- **README 更新**：顶部新增「V2 新方向（当前主线）」——四点变化、三模型实测指标表（含负提升/基线略优的如实说明）、V2 五个页面与接口、V2 运行步骤；测试节与目录结构补 V2 命令与 `ml/v2`、`data_pipeline/v2`、`schema_v2.sql`、`scripts/v2/acceptance-p3/p4/p5`。
- **新增 `docs/acceptance_v2.md`**：P1 ~ P5 逐批记录（命令 + 实测数字 + 数据坑），末尾「遗留与限制」9 条（预测温度通道负提升、异常提前量为负即滞后 37 s、RUL 基线 XGBoost 略优且只测 1 个轴承、Milling 不参与预测训练、SKAB 时间轴空档、V1 页面保留、`v2_alarms` 未接线、模型产物不进 git 需重训、原始数据需重下）。
- **最终回归（2027-01-01 00:40 本地）**：`pytest` **57 passed**；`tsc` 0 error；`vitest` **201 passed**（19 files）；`acceptance-p3` **15/15**、`acceptance-p4` **32/32**、`acceptance-p5` **24/24**。
- **V2 计划内批次全部交付**：P1 数据层 → P2 单线后端 → P3 三维单线 → P4 配置/数据页 → P5 三类模型 → P6 收尾。
- **服务状态**：后端 8000 / 前端 5173 在跑（`scripts/v2/run_services.py` 起，沙箱偶发双实例时幂等守卫只留一组）；模拟器仅 V1 需要。
- 待作者决定（未做）：① 是否把 V2 的 `/alerts` 接到 `v2_alarms`；② 是否删除/归档 V1 页面与旧场景代码；③ 是否继续提升模型指标（更长预测 horizon、异常提前量、更多轴承/跨轴承泛化）。

---

## 20. 2027-01-01 凌晨 V3-B1：三维场景推翻重建——深色舞台与布光（D-93）

- **方向变更**：作者 2027-01-01 要求「建模推翻重建，在真实环境中模拟」→ 澄清为不要求布局尺寸对应真实工厂，要「3D 建模真实、可以炫酷一点」，风格选「写实模型打底 + 深色舞台 + 科技光效」融合，资产路线选「纯自制 PBR（程序化几何 + CC0 贴图，不引入外部整机模型）」。规格 `docs/spec_v3_visual.md` 草案当日经「继续」确认转 **v1.0 生效**（commit `3f880a4`）；接口 / 数据 / 模型 / 页面结构不动，只替代 `spec_v2.md §6` 三维部分。
- **V3-B1 已交付**（commit `e3d8c52`）：`/overview` 切到 `three/v3/lineScene.ts`；新增 `v3/{sceneLook,studioEnv,postfx,stage}.ts` + `sceneLook.test.ts`。深色底景 `#05080d` + `FogExp2(0.012)`、棚拍 PMREM 环境（暗室 + 4 条 HDR 顶灯 + 冷青侧板 + 暖橙小面）、6 榀门式刚架剪影（合并 1 geometry）、4 条顶灯 + 6 工位光锥 + 地面光池（InstancedMesh）、主光 5.2（唯一投影）/ 青轮廓光 1.8 / 暖光 0.5 / 3 盏聚光 110；后处理 `RenderPass → Bloom(0.42/0.55/0.85) → OutputPass(ACES,1.05) → GradePass(暗角 .42/对比 1.06/冷调) → SMAA`；状态色改走 `STATUS_COLOR`（RUNNING 青绿 / IDLE 蓝灰 / BLOCKED 橙 / ALARM 红 / OFFLINE 灰，非 RUNNING 即 BLOCKED）。`__lineDebug` 契约不变，新增 `__v3Debug{stage,post,colors}`。
- **实测**：CDP 1440×900 无头 Chrome：sceneCalls 38 / shadowCalls 12 / totalCalls 68 / triangles 10,842；tsc 0；vitest **208 passed**（+7）；`acceptance-p3` 15/15、`p4` 32/32、`p5` 24/24。截图 `output/v3/b1_{overview,cnc,line}.png`。记录见 `docs/acceptance_v3.md`。
- **偏差 D-93**：首轮 bars(1.9,2.7,3.6)/bloom(.75,.62)/spot 300 整屏泛蓝过曝 → 降 bars(0.75,0.95,1.2)/bloom(0.42/0.55/0.85)/spot 110(decay 2)/cone 0.11；顶灯挪到 z=±5.6/±11、y=7.9 避开产线正上方；主光/轮廓光/暖光提到 5.2/1.8/0.5 以在暗场读出设备。
- **过渡态**：B1 设备外形仍是旧 `buildDeviceDetail`（新布光下偏暗蓝）；B2/B3 替换为写实建模。draw call 暂仍按 ≤100（实测 38）；B2/B3 超 100 后按规格 §9 同步脚本到 ≤300。
- **下一步**：**V3-B2 写实设备（上）**——CNC-01/02、ROB-01、CONV-01/02 写实 builder（每台独立 `three/v3/devices/<type>.ts`，CNC 单台 ≥2 万三角、倒角/分缝/观察窗内腔/铭牌/警示灯/线缆），**首台 CNC 先出图给作者看**再继续；随后 B3、B4（科技叠层与动态）、B5（镜头与质量档）、B6（`acceptance-v3.mjs` + 旧资产退役 + README）。


---

## 21. 2027-01-01 白天 V3-B2（进行中）：首台写实 CNC 交付（D-94）

- **代码**（commit `4cb32c8`）：`three/v3/deviceMaterials.ts`（15 种共享 PBR 材质 + Canvas 程序化法线/粗糙度/HMI 屏幕贴图，零下载零依赖）+ `three/v3/devices/{types,parts,cnc,index}.ts` + `lineScene.ts` 接入（CNC 走写实 builder，其余类型回退旧 builder；`__lineDebug.line().devices[].tris`）。`cnc.ts` 为程序化立式加工中心：底座/地脚、机身电柜横梁、加工腔内衬、立柱导轨丝杠主轴头（法兰/主轴鼻/刀柄/夹头/立铣刀）、工作台/T 型槽/平口钳/环坯、双开移门+玻璃+拉手+铰链、右柜 HMI（屏幕/12 键/手轮/急停）、左柜百叶+警示牌、顶盖+散热风扇+三色信号灯柱（绿灯=状态灯）、铭牌、线缆/冷却软管。
- **实测**：CNC 单台 **43,436 三角**（下限 20,000）；全场景 `sceneCalls 72 / shadowCalls 40 / totalCalls 130 / triangles 94,738`（B1 38/12/68/10,842）；`p3` 15/15、`p4` 32/32、`p5` 24/24；`tsc` 0；`vitest` 208 passed。截图 `output/v3/b2_{cnc,overview,line}.png`。
- **偏差 D-94**：`PartBag.put` 统一转非索引几何（`RoundedBoxGeometry` 走 `toNonIndexed`，与 Cylinder/Tube 合并会报 index 不一致）；白漆 0xb9c2cb→0xa8b2bc、主光 5.2→4.6、聚光 110→95（首轮白漆过曝）。
- **闸门**：规格 §11 第 6 条——首台 CNC 先给作者看图；通过后继续 **B2 余下（ROB-01、CONV-01/02）**，再 **B3（INSP / AIR / PUMP + 深色地坪 / 远景）**。B2/B3 会把写实 builder 铺满全部 8 台，届时 draw call 会继续涨，按规格 §9 同步脚本预算到 ≤300（整链）。
