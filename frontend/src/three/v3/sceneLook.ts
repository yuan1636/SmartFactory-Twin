/**
 * V3 视觉参数唯一来源（docs/spec_v3_visual.md §2.2 / §3.3 / §6）。
 *
 * 布光、雾、后处理、镜头光锥、状态色全部收在这里：改参数必须同步改规格表，
 * 代码里（v3/ 下其它文件）禁止再出现散落的颜色 / 亮度 / 阈值魔法数字。
 * 纯数据 + 纯函数，单测可直接验证（不依赖 WebGL）。
 */

export type V3StatusKey = 'RUNNING' | 'IDLE' | 'BLOCKED' | 'ALARM' | 'OFFLINE';

export const LOOK = {
  /** 底景：近黑蓝灰。雾色与它一致，远处沉入暗部（§2.1） */
  background: '#05080d',
  fog: { density: 0.012 },

  /** 棚拍环境反射的参与程度（studioEnv.ts 使用） */
  envIntensity: 1.25,
  toneMappingExposure: 1.05,

  /** 半球环境光：只提供最低限度的暗部细节，不把设备染灰 */
  hemi: { sky: '#1b2b3d', ground: '#04060a', intensity: 0.5 },

  /** 冷白主光（唯一投影光）：自左前上方 45° 打下 */
  key: {
    color: '#dbe8ff',
    intensity: 5.2,
    position: [-34, 30, 22] as [number, number, number],
    target: [-18, 0, 0] as [number, number, number],
    shadow: {
      mapSize: 2048,
      left: -34,
      right: 34,
      top: 26,
      bottom: -26,
      near: 1,
      far: 140,
      bias: -0.0004,
      normalBias: 0.03,
    },
  },

  /** 青色轮廓光：来自侧后方，把金属边缘与玻璃勾出来，不投影 */
  rim: {
    color: '#38bdf8',
    intensity: 1.8,
    position: [14, 11, -26] as [number, number, number],
    target: [-18, 2, 0] as [number, number, number],
  },

  /** 暖色点缀光：小面积暖橙，从右前方低角度补一点冷暖对撞，不投影 */
  warm: {
    color: '#ff8a4c',
    intensity: 0.5,
    position: [10, 4, 18] as [number, number, number],
    target: [-20, 1, 0] as [number, number, number],
  },

  /** 工位聚光（无投影，每盏覆盖一段产线）：让光锥落地处真正被照亮 */
  spots: {
    count: 3,
    color: '#c8e2ff',
    intensity: 110,
    positionY: 7.2,
    positionZ: 1.2,
    angle: 0.46,
    penumbra: 0.9,
    decay: 2.0,
    distance: 30,
  },

  /** 深色舞台：柱 / 桁架剪影的金属材质 */
  steel: { color: '#1a222d', metalness: 0.82, roughness: 0.42 },

  /** 顶部冷白长条灯（HDR 线性值 > 1，触发 Bloom 并在金属上形成长条高光） */
  bars: {
    y: 7.9,
    zs: [-11, -5.6, 5.6, 11],
    length: 36,
    width: 0.1,
    depth: 0.3,
    colorRGB: [0.75, 0.95, 1.2] as [number, number, number],
  },

  /** 工位光锥（半透明加色锥体，非 raymarch 体积光） */
  cone: {
    height: 7.1,
    bottomRadiusAtWidth: 0.5,
    topRadius: 0.14,
    opacity: 0.11,
    color: '#8fc4ff',
  },

  /** 地面光池（工位正下方的柔光贴花） */
  pool: {
    radiusAtWidth: 0.95,
    opacity: 0.28,
    color: '#9fd0ff',
  },

  /** 后处理（§6）：链 = RenderPass → Bloom → OutputPass(ACES) → Grade → SMAA */
  bloom: { strength: 0.42, radius: 0.55, threshold: 0.85 },
  grade: {
    /** 暗角强度（0 = 无，0.45 = 四周压暗到 55%） */
    vignette: 0.42,
    contrast: 1.06,
    /** 轻度冷调偏移（逐通道乘子，1 = 不变） */
    tint: [0.97, 1.0, 1.04] as [number, number, number],
  },
} as const;

/**
 * 状态 → 颜色（§2.2 唯一映射）。
 * 科技层（状态光牌 / 状态环 / 警示灯 / 流光）全部引用这里，不得各调各的。
 */
export const STATUS_COLOR: Record<V3StatusKey, number> = {
  RUNNING: 0x2ee6c5, // 青绿
  IDLE: 0x7c93ad, // 中性蓝灰
  BLOCKED: 0xff8a3d, // 橙
  ALARM: 0xff3b4e, // 红
  OFFLINE: 0x56616e, // 灰
};

/**
 * 单线工位状态归类（与 line_pace / line_model 同口径：非 RUNNING 即阻塞）：
 * 禁用 → OFFLINE；RUNNING → RUNNING；ALARM → ALARM；其余（IDLE/STOPPED…）→ BLOCKED。
 */
export function stationStatusKey(enabled: boolean, status: string): V3StatusKey {
  if (!enabled) return 'OFFLINE';
  const s = status.toUpperCase();
  if (s === 'RUNNING') return 'RUNNING';
  if (s === 'ALARM') return 'ALARM';
  return 'BLOCKED';
}

export function statusColor(status: string, enabled = true): number {
  return STATUS_COLOR[stationStatusKey(enabled, status)];
}

/** sRGB hex → 线性亮度（Rec.709）。用于验证"深色底景不会自己触发 Bloom"。 */
export function linearLuminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`非法颜色：${hex}`);
  const v = Number.parseInt(m[1], 16);
  const srgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
}
