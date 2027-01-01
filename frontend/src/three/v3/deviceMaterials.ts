/**
 * V3 设备 PBR 材质表（docs/spec_v3_visual.md §3.3，上限 24 种）。
 *
 * 纯程序化生成：颜色 + Canvas 程序化法线 / 粗糙度贴图 + HMI 屏幕贴图，不下载任何资源。
 * 材质在场景创建时建一次，所有设备共享，场景销毁时统一 dispose（设备 builder 只借不还）。
 * 贴图都是 256×256 灰度噪声，重复平铺；法线贴图不参与色彩空间转换（NoColorSpace）。
 */

import * as THREE from 'three';

export interface DeviceMaterials {
  /** 机身漆面：浅灰白（RAL 7035 感），带细微橘皮法线与粗糙度起伏 */
  paintLight: THREE.MeshStandardMaterial;
  /** 深灰漆面：底座、面板边框、电柜门 */
  paintDark: THREE.MeshStandardMaterial;
  /** 品牌蓝饰条：门边、面板强调色 */
  accent: THREE.MeshStandardMaterial;
  /** 拉丝不锈钢：导轨、把手、工作台、主轴亮件（高金属度 + 横向拉丝法线） */
  steel: THREE.MeshStandardMaterial;
  /** 深色钢件：立柱、夹具、内腔结构 */
  steelDark: THREE.MeshStandardMaterial;
  /** 铸铁：底座、地脚、电机壳 */
  castIron: THREE.MeshStandardMaterial;
  /** 橡胶：线缆、护套、地脚垫 */
  rubber: THREE.MeshStandardMaterial;
  /** 安全黄：警示标牌、急停底座、护栏（半哑光，不发光） */
  safetyYellow: THREE.MeshStandardMaterial;
  /** 观察窗玻璃：低粗糙度 + 透明 + 强反射，能透视内腔 */
  glass: THREE.MeshPhysicalMaterial;
  /** HMI 屏幕：自发光 Canvas 贴图（机床坐标 / 状态条 / 代码区） */
  screen: THREE.MeshBasicMaterial;
  /** 面板按键 / 指示灯（不受光的纯色，少量点缀） */
  btnGreen: THREE.MeshBasicMaterial;
  btnRed: THREE.MeshBasicMaterial;
  btnAmber: THREE.MeshBasicMaterial;
  btnWhite: THREE.MeshBasicMaterial;
  /** 信号灯柱常暗的另外两节（红 / 黄），最下节由状态灯材质接管 */
  towerRed: THREE.MeshBasicMaterial;
  towerAmber: THREE.MeshBasicMaterial;
  dispose: () => void;
}

/** 高度场（0~1）→ 法线贴图。stretched=true 时沿 x 方向拉长（拉丝金属的横向纹理） */
function makeNormalTexture(size: number, strength: number, stretched: boolean): THREE.CanvasTexture {
  const h = new Float32Array(size * size);
  // 极端值做了限幅：高光才不会在远处闪成噪点
  if (stretched) {
    for (let y = 0; y < size; y += 1) {
      const row = Math.random();
      for (let x = 0; x < size; x += 1) {
        h[y * size + x] = row * 0.35 + Math.random() * 0.35 + Math.sin((x / size) * Math.PI * 2) * 0.15;
      }
    }
  } else {
    for (let i = 0; i < size * size; i += 1) h[i] = Math.random();
    // 3×3 盒式模糊一次，做出低幅感的"橘皮"而不是白噪声
    const blurred = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        let s = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            s += h[((y + dy + size) % size) * size + ((x + dx + size) % size)];
          }
        }
        blurred[y * size + x] = s / 9;
      }
    }
    h.set(blurred);
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('法线贴图生成失败');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const l = h[y * size + ((x - 1 + size) % size)];
      const r = h[y * size + ((x + 1) % size)];
      const u = h[((y - 1 + size) % size) * size + x];
      const d = h[((y + 1) % size) * size + x];
      const nx = (l - r) * strength;
      const ny = (u - d) * strength;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const i = (y * size + x) * 4;
      img.data[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round((1 * inv * 0.5 + 0.5) * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** 粗糙度贴图：灰度起伏（白 = 更糙），与基准 roughness 相乘 */
function makeRoughnessTexture(size: number, lo: number, hi: number, stretched: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('粗糙度贴图生成失败');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const n = stretched
        ? Math.random() * 0.7 + Math.sin((y / size) * Math.PI * 6) * 0.15 + 0.15
        : Math.random() * 0.6 + Math.sin((x / size) * Math.PI * 2) * 0.2 * Math.cos((y / size) * Math.PI * 2) + 0.2;
      const v = Math.max(0, Math.min(1, lo + (hi - lo) * n));
      const i = (y * size + x) * 4;
      img.data[i] = Math.round(v * 255);
      img.data[i + 1] = Math.round(v * 255);
      img.data[i + 2] = Math.round(v * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** HMI 屏幕贴图：深色界面 + 坐标读数 + 状态条 + 代码区（写实机床面板的观感，不冒充实测数值） */
function makeScreenTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('HMI 屏幕贴图生成失败');

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0b1a26');
  bg.addColorStop(1, '#060f18');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 顶栏
  ctx.fillStyle = '#0f2a3c';
  ctx.fillRect(0, 0, w, 42);
  ctx.fillStyle = '#7fe3ff';
  ctx.font = 'bold 22px Consolas, monospace';
  ctx.fillText('SFT-CNC 850', 16, 29);
  ctx.fillStyle = '#3ddc97';
  ctx.font = '16px Consolas, monospace';
  ctx.fillText('AUTO  RUN', w - 128, 27);

  // 坐标区（三行大字）
  ctx.fillStyle = '#0a141e';
  ctx.fillRect(14, 56, w - 28, 128);
  ctx.strokeStyle = '#1d4a63';
  ctx.lineWidth = 2;
  ctx.strokeRect(14, 56, w - 28, 128);
  ctx.font = 'bold 34px Consolas, monospace';
  const axes = [
    { k: 'X', v: '0128.500', c: '#7fe3ff' },
    { k: 'Y', v: '-0042.250', c: '#7fe3ff' },
    { k: 'Z', v: '0087.900', c: '#ffd166' },
  ];
  axes.forEach((a, i) => {
    ctx.fillStyle = '#35586b';
    ctx.fillText(a.k, 28, 96 + i * 38);
    ctx.fillStyle = a.c;
    ctx.fillText(a.v, 68, 96 + i * 38);
  });
  ctx.fillStyle = '#3ddc97';
  ctx.font = '15px Consolas, monospace';
  ctx.fillText('F 2400  S 12000  T 03', 300, 96);
  ctx.fillStyle = '#6b8fa3';
  ctx.fillText('FEED mm/min', 300, 122);
  ctx.fillText('SPINDLE rpm', 300, 160);

  // 代码区（左）与负载条（右）
  ctx.fillStyle = '#09131c';
  ctx.fillRect(14, 198, 320, 170);
  ctx.strokeStyle = '#1d4a63';
  ctx.strokeRect(14, 198, 320, 170);
  ctx.font = '14px Consolas, monospace';
  const lines = ['O0001 (SFT DEMO)', 'G54 G90 G17', 'T03 M06', 'S12000 M03', 'G00 X128.5 Y-42.2', 'G01 Z-12.4 F2400', 'G02 X96.0 I-16.2', 'M30'];
  lines.forEach((ln, i) => {
    ctx.fillStyle = i === 5 ? '#ffd166' : '#8fd0ea';
    ctx.fillText(ln, 24, 222 + i * 19);
  });

  ctx.fillStyle = '#09131c';
  ctx.fillRect(346, 198, 152, 170);
  ctx.strokeStyle = '#1d4a63';
  ctx.strokeRect(346, 198, 152, 170);
  const bars = [0.46, 0.72, 0.31, 0.86, 0.58, 0.4];
  bars.forEach((b, i) => {
    ctx.fillStyle = b > 0.75 ? '#ffd166' : '#3ddc97';
    ctx.fillRect(358 + i * 22, 352 - b * 130, 14, b * 130);
  });
  ctx.fillStyle = '#6b8fa3';
  ctx.font = '12px Consolas, monospace';
  ctx.fillText('LOAD', 356, 216);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createDeviceMaterials(): DeviceMaterials {
  const paintNormal = makeNormalTexture(256, 2.2, false);
  const brushedNormal = makeNormalTexture(256, 3.0, true);
  const paintRough = makeRoughnessTexture(256, 0.72, 1.0, false);
  const brushedRough = makeRoughnessTexture(256, 0.55, 1.0, true);
  const screenTex = makeScreenTexture();

  const paintLight = new THREE.MeshStandardMaterial({
    color: 0xa8b2bc,
    metalness: 0.18,
    roughness: 0.46,
    roughnessMap: paintRough,
    normalMap: paintNormal,
    normalScale: new THREE.Vector2(0.28, 0.28),
    envMapIntensity: 1.0,
  });
  const paintDark = new THREE.MeshStandardMaterial({
    color: 0x2a333f,
    metalness: 0.35,
    roughness: 0.52,
    roughnessMap: paintRough,
    normalMap: paintNormal,
    normalScale: new THREE.Vector2(0.22, 0.22),
    envMapIntensity: 1.0,
  });
  const accent = new THREE.MeshStandardMaterial({
    color: 0x1e6fa8,
    metalness: 0.3,
    roughness: 0.42,
    normalMap: paintNormal,
    normalScale: new THREE.Vector2(0.2, 0.2),
  });
  const steel = new THREE.MeshStandardMaterial({
    color: 0xaab4bf,
    metalness: 1.0,
    roughness: 0.3,
    roughnessMap: brushedRough,
    normalMap: brushedNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
  });
  const steelDark = new THREE.MeshStandardMaterial({
    color: 0x4d5865,
    metalness: 0.9,
    roughness: 0.44,
    roughnessMap: brushedRough,
    normalMap: brushedNormal,
    normalScale: new THREE.Vector2(0.4, 0.4),
  });
  const castIron = new THREE.MeshStandardMaterial({
    color: 0x262c34,
    metalness: 0.55,
    roughness: 0.72,
    normalMap: paintNormal,
    normalScale: new THREE.Vector2(0.5, 0.5),
  });
  const rubber = new THREE.MeshStandardMaterial({
    color: 0x0c0f13,
    metalness: 0.0,
    roughness: 0.95,
  });
  const safetyYellow = new THREE.MeshStandardMaterial({
    color: 0xe0a92a,
    metalness: 0.25,
    roughness: 0.5,
    normalMap: paintNormal,
    normalScale: new THREE.Vector2(0.15, 0.15),
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xa9d4e8,
    metalness: 0,
    roughness: 0.06,
    transparent: true,
    opacity: 0.2,
    envMapIntensity: 2.2,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const screen = new THREE.MeshBasicMaterial({ map: screenTex });
  screen.color.setRGB(1.2, 1.2, 1.2); // 略高于 1：让屏幕亮部在 Bloom 下微微发光

  const basic = (hex: number, boost = 1) => {
    const m = new THREE.MeshBasicMaterial({ color: hex, toneMapped: false });
    if (boost !== 1) m.color.multiplyScalar(boost);
    return m;
  };
  const btnGreen = basic(0x2bd47a, 0.9);
  const btnRed = basic(0xe5484d, 0.9);
  const btnAmber = basic(0xf0b429, 0.9);
  const btnWhite = basic(0xcfd9e3, 0.75);
  const towerRed = basic(0x571a1e);
  const towerAmber = basic(0x5a4318);

  const all = [
    paintLight, paintDark, accent, steel, steelDark, castIron, rubber, safetyYellow, glass, screen,
    btnGreen, btnRed, btnAmber, btnWhite, towerRed, towerAmber,
  ];
  const texs = [paintNormal, brushedNormal, paintRough, brushedRough, screenTex];

  return {
    paintLight, paintDark, accent, steel, steelDark, castIron, rubber, safetyYellow, glass, screen,
    btnGreen, btnRed, btnAmber, btnWhite, towerRed, towerAmber,
    dispose: () => {
      for (const m of all) m.dispose();
      for (const t of texs) t.dispose();
    },
  };
}
