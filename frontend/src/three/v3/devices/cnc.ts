/**
 * V3 写实设备：立式加工中心 CNC（docs/spec_v3_visual.md §3.1，单台 ≥ 20,000 三角）。
 *
 * 全程序化几何 + 共享 PBR 材质（deviceMaterials.ts）。局部坐标：原点在地面中心、正面朝 +z，
 * 占位 x ∈ [-1.8, 1.8]、y ∈ [0, 2.4]（信号灯柱到 2.8）、z ∈ [-1.2, 1.2]，不越 DEVICE_SIZES.CNC(4×2.6×2.6)。
 *
 * 结构（自下而上）：铸铁底座 + 6 地脚 → 后部机身 / 左右电柜 / 上下横梁围出加工腔 →
 * 腔后立柱 + 导轨 + 丝杠 + 主轴头（主轴鼻 / 刀柄 / 立铣刀）→ 工作台 + T 型槽 + 平口钳 + 工件 →
 * 前双开移门（框 + 玻璃观察窗 + 拉手 + 铰链 + 螺栓）→ 右柜 HMI 面板（屏幕 / 按键 / 手轮 / 急停）→
 * 左柜散热百叶 + 警示牌 → 顶盖 + 散热风扇 + 三色信号灯柱 → 铭牌 + 线缆 / 冷却软管。
 */

import * as THREE from 'three';
import type { DeviceMaterials } from '../deviceMaterials';
import { STATUS_COLOR } from '../sceneLook';
import { PartBag } from './parts';
import type { DeviceModel } from './types';

function makeNameplateTexture(deviceId: string): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('铭牌贴图生成失败');

  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#d7dee6');
  g.addColorStop(0.5, '#aab4bf');
  g.addColorStop(1, '#c6ced8');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#2a333d';
  ctx.lineWidth = 6;
  ctx.strokeRect(6, 6, w - 12, h - 12);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, w - 24, h - 24);

  ctx.fillStyle = '#1a222c';
  ctx.font = 'bold 46px Consolas, "Microsoft YaHei", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(deviceId, 28, 54);
  ctx.font = '22px Consolas, "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#33404d';
  ctx.fillText('SFT-850 立式加工中心', 252, 40);
  ctx.fillText('VERTICAL MACHINING CENTER', 252, 78);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function buildCncModel(deviceId: string, mats: DeviceMaterials): DeviceModel {
  const group = new THREE.Group();
  group.name = `device:${deviceId}`;
  group.userData.deviceId = deviceId;

  // 玻璃不投影、不参与拾取（点击要穿过玻璃打到内部 / 机壳）；屏幕不参与拾取
  const bag = new PartBag([mats.glass, mats.screen], [mats.glass]);

  // ======================= 1. 底座 =======================
  bag.box(mats.castIron, 3.56, 0.26, 2.36, 0, 0.15, 0, { r: 0.04, seg: 5 });
  // 蓝色饰条（底座前脸）
  bag.box(mats.accent, 3.2, 0.055, 0.02, 0, 0.2, 1.185, { r: 0.006, seg: 2 });
  // 6 个可调地脚（铸铁座 + 橡胶垫）
  for (const x of [-1.45, 0, 1.45]) {
    for (const z of [-0.92, 0.92]) {
      bag.cyl(mats.castIron, 0.1, 0.125, 0.12, 20, x, 0.06, z);
      bag.cyl(mats.rubber, 0.14, 0.14, 0.03, 20, x, 0.015, z);
    }
  }
  // 底座前脸螺栓
  for (const x of [-1.5, -0.9, 0.9, 1.5]) bag.bolt(mats.steel, x, 0.15, 1.19, 'z');

  // ======================= 2. 机身外壳 =======================
  // 后部机身（含加工腔背墙），z -1.08..-0.36
  bag.box(mats.paintLight, 3.5, 2.02, 0.72, 0, 1.29, -0.72, { r: 0.05, seg: 6 });
  // 左右电柜（z -0.52..0.76），中间留出 x ±0.89 的加工腔开口
  bag.box(mats.paintLight, 0.86, 2.02, 1.28, -1.32, 1.29, 0.12, { r: 0.05, seg: 6 });
  bag.box(mats.paintLight, 0.86, 2.02, 1.28, 1.32, 1.29, 0.12, { r: 0.05, seg: 6 });
  // 上横梁（y 2.0..2.3）与下窗台（y 0.28..0.62）
  bag.box(mats.paintLight, 1.78, 0.3, 1.28, 0, 2.15, 0.12, { r: 0.04, seg: 5 });
  bag.box(mats.paintLight, 1.78, 0.34, 1.28, 0, 0.45, 0.12, { r: 0.04, seg: 5 });
  // 顶盖（y 2.30..2.40）
  bag.box(mats.paintLight, 3.54, 0.1, 2.12, 0, 2.35, -0.12, { r: 0.03, seg: 4 });
  // 电柜与机身接缝（深色细条，打破"一整块白盒子"）
  for (const x of [-0.89, 0.89]) bag.box(mats.paintDark, 0.012, 2.02, 0.012, x, 1.29, 0.765, { r: 0, seg: 1 });

  // 顶部电柜盒 + 散热风扇
  bag.box(mats.paintDark, 1.15, 0.16, 0.8, -0.55, 2.48, -0.4, { r: 0.03, seg: 3 });
  bag.cyl(mats.castIron, 0.3, 0.3, 0.05, 32, -0.55, 2.575, -0.4);
  for (let i = 0; i < 5; i += 1) {
    bag.box(mats.steelDark, 0.56, 0.018, 0.022, -0.55, 2.604, -0.56 + i * 0.08, { r: 0, seg: 1 });
  }
  // 顶盖周边螺栓
  for (const x of [-1.5, -0.5, 0.5, 1.5]) bag.bolt(mats.steel, x, 2.4, 0.9, 'y', 0.022, 0.02);

  // ======================= 3. 加工腔内衬 =======================
  bag.box(mats.paintDark, 1.78, 1.44, 0.05, 0, 1.31, -0.345, { r: 0, seg: 1 });
  bag.box(mats.steelDark, 0.03, 1.42, 1.12, -0.875, 1.31, 0.22, { r: 0, seg: 1 });
  bag.box(mats.steelDark, 0.03, 1.42, 1.12, 0.875, 1.31, 0.22, { r: 0, seg: 1 });
  bag.box(mats.steelDark, 1.78, 0.04, 1.14, 0, 1.98, 0.22, { r: 0, seg: 1 });
  bag.box(mats.steelDark, 1.78, 0.05, 1.16, 0, 0.635, 0.22, { r: 0, seg: 1 });
  // 腔顶灯带（一条，照亮工件）
  bag.box(mats.btnWhite, 0.7, 0.012, 0.035, 0, 1.955, 0.42, { r: 0, seg: 1 });

  // ======================= 4. 立柱 / 主轴 / 刀具 =======================
  // 立柱（z -0.30..0.04）
  bag.box(mats.steelDark, 0.54, 1.28, 0.34, 0, 1.3, -0.13, { r: 0.03, seg: 4 });
  // 两根亮钢导轨 + 中间丝杠
  for (const x of [-0.19, 0.19]) {
    bag.box(mats.steel, 0.05, 1.16, 0.045, x, 1.3, 0.06, { r: 0.01, seg: 2 });
  }
  bag.cyl(mats.steel, 0.026, 0.026, 1.1, 20, 0, 1.3, 0.055);
  bag.cyl(mats.steelDark, 0.055, 0.055, 0.05, 20, 0, 1.88, 0.055); // 丝杠上轴承座

  // 主轴头（z -0.03..0.33）
  bag.box(mats.paintLight, 0.46, 0.34, 0.36, 0, 1.78, 0.15, { r: 0.04, seg: 4 });
  bag.box(mats.paintDark, 0.34, 0.22, 0.02, 0, 1.79, 0.335, { r: 0.01, seg: 2 });
  // 法兰 / 主轴鼻 / 刀柄 / 夹头 / 立铣刀（自上而下，刀尖 y≈1.055，工件顶 y≈1.01）
  bag.cyl(mats.castIron, 0.125, 0.125, 0.05, 28, 0, 1.64, 0.16);
  bag.cyl(mats.steel, 0.095, 0.115, 0.24, 32, 0, 1.5, 0.16);
  bag.cyl(mats.steelDark, 0.08, 0.06, 0.13, 24, 0, 1.34, 0.16);
  bag.cyl(mats.steel, 0.05, 0.05, 0.045, 20, 0, 1.245, 0.16);
  bag.cyl(mats.steel, 0.02, 0.02, 0.17, 16, 0, 1.14, 0.16);
  // 主轴头上的气动接头 / 小阀块
  bag.box(mats.castIron, 0.1, 0.09, 0.07, -0.28, 1.8, 0.12, { r: 0.015, seg: 2 });
  bag.cyl(mats.steel, 0.022, 0.022, 0.05, 12, -0.28, 1.78, 0.19, [Math.PI / 2, 0, 0]);

  // ======================= 5. 工作台 / 平口钳 / 工件 =======================
  bag.box(mats.steel, 1.16, 0.11, 0.62, 0, 0.765, 0.22, { r: 0.02, seg: 3 });
  for (const z of [0.06, 0.22, 0.38]) bag.box(mats.steelDark, 1.12, 0.012, 0.03, 0, 0.825, z, { r: 0, seg: 1 });
  // 工作台底座（拖板）
  bag.box(mats.castIron, 1.3, 0.1, 0.5, 0, 0.685, 0.22, { r: 0.02, seg: 3 });
  // 平口钳
  bag.box(mats.castIron, 0.46, 0.07, 0.34, 0.03, 0.855, 0.22, { r: 0.02, seg: 3 });
  bag.box(mats.steelDark, 0.06, 0.12, 0.32, -0.12, 0.93, 0.22, { r: 0.01, seg: 2 });
  bag.box(mats.steelDark, 0.06, 0.12, 0.32, 0.2, 0.93, 0.22, { r: 0.01, seg: 2 });
  bag.cyl(mats.steel, 0.014, 0.014, 0.24, 12, 0.29, 0.9, 0.22, [Math.PI / 2, 0, 0]); // 手柄杆
  bag.box(mats.steel, 0.35, 0.02, 0.02, 0.29, 0.9, 0.22, { r: 0.006, seg: 2 });
  for (const x of [-0.12, 0.2]) for (const z of [0.08, 0.36]) bag.bolt(mats.steel, x, 0.9, z, 'y', 0.016, 0.02);
  // 工件：车削后的金属环坯（轴线沿 x）
  bag.cyl(mats.steel, 0.085, 0.085, 0.26, 32, 0.04, 0.925, 0.22, [0, 0, Math.PI / 2]);
  bag.cyl(mats.paintDark, 0.05, 0.05, 0.262, 24, 0.04, 0.925, 0.22, [0, 0, Math.PI / 2]);

  // ======================= 6. 前双开移门 =======================
  for (const s of [-1, 1]) {
    const x = s * 0.45;
    // 门框：上 / 下横档 + 外侧竖梃 + 内侧竖梃
    bag.box(mats.paintLight, 0.92, 0.12, 0.06, x, 1.94, 0.8, { r: 0.018, seg: 4 });
    bag.box(mats.paintLight, 0.92, 0.16, 0.06, x, 0.7, 0.8, { r: 0.018, seg: 4 });
    bag.box(mats.paintLight, 0.1, 1.38, 0.06, s * 0.85, 1.31, 0.8, { r: 0.018, seg: 4 });
    bag.box(mats.paintLight, 0.09, 1.38, 0.06, s * 0.045, 1.31, 0.8, { r: 0.018, seg: 4 });
    // 玻璃观察窗（y 0.78..1.88，x 0.09..0.80）
    bag.box(mats.glass, 0.71, 1.1, 0.018, s * 0.445, 1.33, 0.795, { r: 0.006, seg: 2 });
    // 蓝色饰条（上横档前脸）
    bag.box(mats.accent, 0.9, 0.03, 0.008, x, 1.885, 0.833, { r: 0.004, seg: 2 });
    // 拉手：竖杆 + 两个支座
    bag.cyl(mats.steel, 0.02, 0.02, 0.4, 16, s * 0.045, 1.22, 0.88);
    for (const y of [1.06, 1.38]) {
      bag.cyl(mats.steel, 0.016, 0.016, 0.05, 12, s * 0.045, y, 0.85, [Math.PI / 2, 0, 0]);
    }
    // 铰链（门框外缘）
    for (const y of [0.78, 1.82]) bag.cyl(mats.steel, 0.024, 0.024, 0.12, 14, s * 0.91, y, 0.8);
    // 门框螺栓（上 / 下横档各 2、内外竖梃各 2）
    for (const bx of [s * 0.32, s * 0.58]) {
      bag.bolt(mats.steel, bx, 1.94, 0.833, 'z', 0.02, 0.02);
      bag.bolt(mats.steel, bx, 0.7, 0.833, 'z', 0.02, 0.02);
    }
    for (const by of [1.06, 1.56]) {
      bag.bolt(mats.steel, s * 0.85, by, 0.833, 'z', 0.02, 0.02);
      bag.bolt(mats.steel, s * 0.045, by, 0.833, 'z', 0.02, 0.02);
    }
  }
  // 移门上轨
  bag.box(mats.steel, 1.84, 0.05, 0.1, 0, 2.025, 0.79, { r: 0.015, seg: 2 });

  // ======================= 7. 右柜 HMI 面板 =======================
  bag.box(mats.paintDark, 0.74, 1.02, 0.07, 1.32, 1.48, 0.795, { r: 0.03, seg: 4 });
  bag.box(mats.castIron, 0.62, 0.46, 0.02, 1.32, 1.72, 0.835, { r: 0.01, seg: 2 });
  bag.plane(mats.screen, 0.54, 0.38, 1.32, 1.72, 0.848);
  bag.box(mats.castIron, 0.64, 0.26, 0.015, 1.32, 1.37, 0.832, { r: 0.01, seg: 2 });
  // 12 键：4 列 × 3 行，右下区带绿 / 红 / 黄功能键
  const keyMats = [
    [mats.btnWhite, mats.btnWhite, mats.btnWhite, mats.btnAmber],
    [mats.btnWhite, mats.btnWhite, mats.btnWhite, mats.btnWhite],
    [mats.btnGreen, mats.btnWhite, mats.btnRed, mats.btnWhite],
  ];
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      bag.box(keyMats[2 - r][c], 0.075, 0.05, 0.022, 1.155 + c * 0.11, 1.295 + r * 0.075, 0.845, { r: 0.008, seg: 2 });
    }
  }
  // 手轮（旋转编码器）
  bag.cyl(mats.steelDark, 0.07, 0.07, 0.03, 24, 1.6, 1.43, 0.84, [Math.PI / 2, 0, 0]);
  bag.cyl(mats.steel, 0.046, 0.046, 0.022, 20, 1.6, 1.43, 0.865, [Math.PI / 2, 0, 0]);
  bag.box(mats.accent, 0.012, 0.03, 0.006, 1.6, 1.465, 0.878, { r: 0, seg: 1 });
  // 急停：黄底 + 红色蘑菇头
  bag.cyl(mats.safetyYellow, 0.078, 0.078, 0.022, 24, 1.6, 1.24, 0.842, [Math.PI / 2, 0, 0]);
  bag.cyl(mats.btnRed, 0.052, 0.056, 0.04, 20, 1.6, 1.24, 0.872, [Math.PI / 2, 0, 0]);
  bag.cyl(mats.btnRed, 0.036, 0.036, 0.022, 16, 1.6, 1.24, 0.9, [Math.PI / 2, 0, 0]);
  // 面板四角螺栓
  for (const bx of [1.02, 1.62]) for (const by of [1.0, 1.96]) bag.bolt(mats.steel, bx, by, 0.834, 'z', 0.018, 0.02);

  // ======================= 8. 左柜：百叶 + 警示牌 =======================
  bag.box(mats.castIron, 0.66, 0.5, 0.02, -1.32, 1.8, 0.765, { r: 0.01, seg: 2 });
  for (let i = 0; i < 7; i += 1) {
    bag.box(mats.paintDark, 0.6, 0.042, 0.036, -1.32, 1.6 + i * 0.065, 0.775, { r: 0.01, seg: 2, rot: [0.45, 0, 0] });
  }
  bag.box(mats.safetyYellow, 0.28, 0.17, 0.012, -1.4, 1.32, 0.768, { r: 0.004, seg: 2 });
  bag.box(mats.paintDark, 0.2, 0.024, 0.008, -1.4, 1.32, 0.776, { r: 0, seg: 1 });
  bag.box(mats.paintDark, 0.06, 0.06, 0.008, -1.4, 1.32, 0.778, { r: 0, seg: 1, rot: [0, 0, Math.PI / 4] });
  for (const bx of [-1.62, -1.06]) for (const by of [1.04, 1.96]) bag.bolt(mats.steel, bx, by, 0.768, 'z', 0.018, 0.02);

  // 后部检修门 + 螺栓（环绕视角能看到背面）
  bag.box(mats.paintDark, 2.2, 1.5, 0.02, -0.4, 1.3, -1.09, { r: 0.01, seg: 2 });
  for (const bx of [-1.42, -0.4, 0.62]) for (const by of [0.62, 1.98]) bag.bolt(mats.steel, bx, by, -1.102, 'z', 0.022, 0.02);

  // ======================= 9. 线缆 / 冷却软管 =======================
  bag.tube(mats.rubber, [[0.85, 2.41, -0.62], [0.5, 2.48, -0.2], [0.15, 2.44, 0.18], [-0.08, 2.31, 0.26]], 0.022, 56, 10);
  bag.tube(mats.rubber, [[1.1, 0.3, -1.16], [1.26, 0.12, -1.24], [1.5, 0.035, -1.24], [1.78, 0.035, -1.16]], 0.03, 40, 10);
  bag.tube(mats.rubber, [[-0.5, 1.35, 0.02], [-0.47, 1.15, 0.2], [-0.34, 0.86, 0.31], [-0.18, 0.74, 0.24]], 0.016, 36, 8);
  bag.tube(mats.rubber, [[0.5, 1.35, 0.02], [0.47, 1.15, 0.2], [0.34, 0.86, 0.31], [0.18, 0.74, 0.24]], 0.016, 36, 8);
  bag.cyl(mats.steel, 0.02, 0.026, 0.07, 12, -0.15, 0.72, 0.22, [0.5, 0, 0.3]);
  bag.cyl(mats.steel, 0.02, 0.026, 0.07, 12, 0.15, 0.72, 0.22, [0.5, 0, -0.3]);

  // ======================= 10. 信号灯柱（最下节由状态色接管） =======================
  bag.cyl(mats.castIron, 0.09, 0.09, 0.04, 20, 1.52, 2.42, 0.55);
  bag.cyl(mats.steel, 0.03, 0.03, 0.12, 12, 1.52, 2.5, 0.55);
  bag.cyl(mats.towerAmber, 0.062, 0.062, 0.075, 20, 1.52, 2.67, 0.55);
  bag.cyl(mats.towerRed, 0.062, 0.062, 0.075, 20, 1.52, 2.745, 0.55);
  bag.cyl(mats.castIron, 0.04, 0.066, 0.03, 20, 1.52, 2.7975, 0.55);

  // ======================= 合并 =======================
  const built = bag.build(group, 'cnc');

  // 状态灯：绿色那节（MeshBasicMaterial 由 lineScene 接管改色）
  const lampGeo = new THREE.CylinderGeometry(0.062, 0.062, 0.075, 24);
  const lampMat = new THREE.MeshBasicMaterial({ color: STATUS_COLOR.RUNNING, toneMapped: false });
  const lampMesh = new THREE.Mesh(lampGeo, lampMat);
  lampMesh.position.set(1.52, 2.595, 0.55);
  lampMesh.name = `lamp:${deviceId}`;
  group.add(lampMesh);

  // 铭牌（带设备 ID 的贴图）
  const plateTex = makeNameplateTexture(deviceId);
  const plateGeo = new THREE.PlaneGeometry(0.44, 0.11);
  const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, metalness: 0.75, roughness: 0.32 });
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.set(0.42, 0.7, 0.834);
  plate.name = `nameplate:${deviceId}`;
  group.add(plate);

  // 三角计数（验收用：写进 userData，lineScene 汇总进调试接口）
  let tris = 0;
  for (const m of group.children) {
    const geo = (m as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!geo) continue;
    tris += geo.index ? geo.index.count / 3 : (geo.attributes.position?.count ?? 0) / 3;
  }
  group.userData.triangles = Math.round(tris);

  const pickTargets = [...built.pickTargets, plate];
  for (const m of pickTargets) m.userData.deviceId = deviceId;

  return {
    group,
    pickTargets,
    lamp: { mesh: lampMesh, material: lampMat },
    dispose: () => {
      for (const m of built.meshes) m.geometry.dispose();
      lampGeo.dispose();
      lampMat.dispose();
      plateGeo.dispose();
      plateMat.dispose();
      plateTex.dispose();
      group.clear();
    },
  };
}
