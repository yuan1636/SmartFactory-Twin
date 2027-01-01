# SmartFactory Twin V3 验收记录（逐批）

依据：`docs/spec_v3_visual.md` v1.0。每批记录改动、实测数字、截图路径与偏差；截图在 `output/` 下（不进 git，可重跑脚本复现）。

---

## V3-B1 深色舞台与布光（2027-01-01，commit `e3d8c52`）

**范围**：`/overview` 切到 V3 场景；舞台层全新实现；设备外形在 B1 暂用旧程序化 builder（过渡态，B2/B3 替换）；接口、数据、`/api/v2/line` 驱动与 `window.__lineDebug` 契约不变。

**代码**（`frontend/src/three/v3/`）
- `sceneLook.ts`：V3 参数唯一来源（底景、雾、环境强度、曝光、半球光、主光 / 轮廓光 / 暖光、工位聚光、钢构、顶部长条灯、光锥、光池、Bloom / Grade、状态色）。
- `studioEnv.ts`：棚拍环境反射——暗室壳体 `#131c28` + 地面 `#1a2432` + 4 条 HDR 顶灯 + 两侧冷青柔光板 + 右前低位暖橙小面 + 远端冷青背光墙；PMREM 只烘一次，不引入 HDR 文件。
- `stage.ts`：底景 `#05080d` + `FogExp2(0.012)`；92×64 地面复用 `materials.floor`；6 榀门式刚架 + 2 根纵梁合并成 1 个几何；4 条顶灯 `InstancedMesh`；每工位光锥与地面光池 `InstancedMesh`（随 `/api/v2/line` 摆放，辅助设备不设光锥）；灯光：hemi 0.5 / 主光 5.2（唯一投影，2048）/ 轮廓光 1.8 青 / 暖色点缀 0.5 橙 / 3 盏工位聚光 110（decay 2）。
- `postfx.ts`：`RenderPass → UnrealBloomPass(0.42/0.55/0.85) → OutputPass(ACES, exposure 1.05) → GradePass(暗角 0.42 / 对比 1.06 / 冷调 ) → SMAAPass`；`describe()` 回读 pass 链、Bloom / Grade / 雾。
- `lineScene.ts`：产线组控制流、拾取、火花、调速联动与 `window.__lineDebug` 与 V2 一致；新增 `window.__v3Debug`（`stage() / post() / colors()`，仅 DEV）。
- 状态色改走 `sceneLook.STATUS_COLOR`：`RUNNING #2ee6c5 / IDLE #7c93ad / BLOCKED #ff8a3d / ALARM #ff3b4e / OFFLINE #56616e`；单线口径：禁用→OFFLINE、RUNNING→RUNNING、ALARM→ALARM、其余→BLOCKED。
- `sceneLook.test.ts`：7 条纯函数不变量（深色底景线性亮度 < Bloom 阈值、雾 / 曝光 / Bloom 区间、五状态色互异、单线口径、主光唯一投影、光锥 / 光池不透明度区间）。
- `pages/Overview.tsx`：导入由 `three/v2/lineScene` 改为 `three/v3/lineScene`。

**实测**（无头 Chrome CDP 1440×900，`/overview`，2027-01-01 01:0x 本地）
- 场景统计：`sceneCalls 38 / shadowCalls 12 / totalCalls 68（整链含后处理 pass）/ triangles 10,842`。
- 后处理回读：`passes = [RenderPass, UnrealBloomPass, OutputPass, GradePass, SMAAPass]`，`exposure 1.05`，`toneMapping 4 (ACESFilmic)`，`bloom {0.42, 0.55, 0.85}`，`grade {0.42, 1.06, [0.97, 1, 1.04]}`，`fog {FogExp2, 0.012, #05080d}`。
- 舞台回读：`background #05080d`，`lights {hemi 0.5, key 5.2 shadow true, rim 1.8, warm 0.5, spots 3}`，`bars 4`，`stationsPlaced 6`，`cones {height 7.1, opacity 0.11}`，`pools {opacity 0.28}`。
- 截图：`output/v3/b1_overview.png`（总览）、`output/v3/b1_cnc.png`（CNC 近景）、`output/v3/b1_line.png`（产线低机位）。
- 回归：`pytest` 未改后端（上批 57 passed）；`tsc` 0 error；`vitest` **208 passed**（20 files，+7）；`acceptance-p3` **15/15**、`acceptance-p4` **32/32**、`acceptance-p5` **24/24**。

**偏差 D-93（首轮参数过曝）**：首轮 `bars (1.9,2.7,3.6)`、`bloom 0.75/0.65/0.62`、`spot 300 (decay 1.6)`、`cone 0.5`、`exposure 1.15` 截图整屏泛蓝：40 m 长的 HDR 顶灯占屏面积大，Bloom 铺满画面，设备被光晕淹没。降为 `bars (0.75,0.95,1.2)`、`bloom 0.42/0.55/0.85`、`spot 110 (decay 2)`、`cone 0.11`、`pool 0.28`、`exposure 1.05`，顶灯挪到 z=±5.6/±11、y=7.9、长 36 m 避开产线正上方；同时把主光 / 轮廓光 / 暖光提到 5.2/1.8/0.5 让深色环境下还能读出设备形体。已登记 `spec_v3_visual.md` 附录 A。

**已知状态（过渡态）**
- 设备仍是旧程序化外形（`deviceDetail.ts`），在新布光下偏暗蓝、细节不足——这正是 B2/B3 要替换的部分；届时 PBR 材质与新灯光一并重调。
- draw call 仍按旧预算 ≤100 验收（实测 38）；B2/B3 写实建模后预计超过 100，届时按规格 §9 把脚本断言同步到 ≤300。
- 帧率：无头 Chrome 走软渲染，数字不作数；真机帧率留给作者在 B5 用窗口化 Chrome 看。

---

## V3-B2 写实设备（上）—— 进行中，首台 CNC 已交付（2027-01-01，commit `4cb32c8`）

**范围**：B2 第一台设备——立式加工中心 CNC（CNC-01 / CNC-02 两台共用同一 builder），出图待作者过目；ROB / CONV 待作者点头后继续。

**代码**（`frontend/src/three/v3/`）
- `deviceMaterials.ts`：15 种共享 PBR 材质——paintLight / paintDark / accent / steel / steelDark / castIron / rubber / safetyYellow / glass（MeshPhysical，透明 0.2 + clearcoat）/ screen / btnGreen·Red·Amber·White / towerRed·Amber；贴图全部 Canvas 程序化：漆面橘皮法线 + 拉丝法线 + 两种粗糙度图 + HMI 屏幕贴图（512×384），**零下载、零新增依赖**。
- `devices/types.ts`：`DeviceModel { group, pickTargets, lamp, dispose }`。
- `devices/parts.ts`：`PartBag` 按材质分桶合并几何（box / cyl / tube / plane / bolt），`put()` 统一 `toNonIndexed()`（`RoundedBoxGeometry` 是非索引几何，与 Cylinder/Tube 直接合并会失败）。
- `devices/cnc.ts`：程序化立式加工中心（底座 + 6 地脚 + 蓝色饰条；后机身 + 左右电柜 + 上下横梁围出加工腔；腔衬 + 腔顶灯带；立柱 + 双导轨 + 丝杠 + 主轴头 + 法兰/主轴鼻/刀柄/夹头/立铣刀；拖板 + 工作台 + T 型槽 + 平口钳 + 环坯工件；双开移门（框 / 玻璃观察窗 / 蓝色饰条 / 拉手 / 铰链 / 螺栓）+ 上轨；右柜 HMI（屏幕 / 12 键 / 手轮 / 急停）；左柜百叶 7 片 + 安全黄警示牌；顶盖 + 散热风扇 + 三色信号灯柱（下节绿灯 = 状态灯，由 `applyState` 改色）；设备 ID 铭牌 Canvas 贴图；4 条线缆 / 冷却软管）。
- `devices/index.ts`：`buildDeviceModel(type, id, mats)` —— CNC 返回写实模型，其余类型返回 `null`（lineScene 回退旧 builder，待 B2 余下 / B3 替换）。
- `lineScene.ts`：接入 `deviceMats` 与 `models`（随产线重建 / 场景销毁释放）；`__lineDebug.line().devices[]` 增 `tris`。
- `sceneLook.ts`：主光 5.2 → 4.6、聚光 110 → 95（白漆首轮过曝）；`deviceMaterials.ts` 白漆 0xb9c2cb → 0xa8b2bc。

**实测**（CDP 1440×900，无头 Chrome）
- 单台 CNC 三角数：**43,436**（规格下限 20,000）；全场景 `triangles 94,738`（预算 30~60 万）。
- 场景统计：`sceneCalls 72 / shadowCalls 40 / totalCalls 130`（B1 为 38 / 12 / 68；单台 CNC 12 个材质 mesh；仍满足 sceneCalls ≤100、整链 ≤300）。
- 回归：`acceptance-p3` **15/15**、`p4` **32/32**、`p5` **24/24**；`tsc` 0 error；`vitest` **208 passed**。
- 截图：`output/v3/b2_cnc.png`（CNC 近景）、`output/v3/b2_overview.png`（总览）、`output/v3/b2_line.png`（产线低机位）。

**偏差 D-94**：CNC 三角数高于下限（43,436）；`PartBag` 需统一非索引几何；白漆 / 主光 / 聚光首轮过曝已调。已登记 `spec_v3_visual.md` 附录 A。

**待作者过目**：首台 CNC 的写实度与观感（规格 §11 第 6 条闸门）——通过后继续 B2 余下（ROB-01、CONV-01/02），再进 B3（INSP / AIR / PUMP + 厂房）。

---

## 后续批次

- **V3-B2 写实设备（上）**（CNC-01/02 已交付；ROB-01、CONV-01/02 待作者看图后继续）。
- **V3-B3 写实设备（下）+ 厂房**（INSP-01、AIR-01、PUMP-01、地坪 / 远景）——待施工。
- **V3-B4 科技叠层与动态**——待施工。
- **V3-B5 镜头与质量档**——待施工。
- **V3-B6 收尾**——待施工。
