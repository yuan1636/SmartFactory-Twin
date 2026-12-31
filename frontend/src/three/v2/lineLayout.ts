/**
 * V2 单线三维布局（纯函数，单测可验）。
 *
 * 设备不再有固定坐标表：/api/v2/line 的 stations 按 position 串行，
 * 这里把「第几个工位」换算成 WS-A 车间里沿 X 轴的一维坐标（z = LINE_Z）。
 * 宽度取各类型机身的视觉包络；放不下时先压间距到 0.2 m，再按可用宽度等比压缩，
 * 保证整条线始终落在车间内（不允许设备飘到墙外）。
 */

export interface V2Station {
  device_id: string;
  device_type: string;
  position: number;
  nominal_cycle_seconds: number;
  enabled: boolean;
  status: string;
  effective_cycle_seconds?: number;
}

export interface V2Aux {
  device_id: string;
  device_type: string;
  enabled: boolean;
}

export interface V2LineState {
  line_id: string;
  name: string;
  speed_factor: number;
  stations: V2Station[];
  aux: V2Aux[];
  bottleneck: { device_id: string; nominal_cycle_seconds: number; effective_cycle_seconds: number } | null;
  pace_per_hour: number;
  qualified_rate: number;
  blocked_by: string | null;
  updated_at?: string;
}

/** 流水线在 WS-A 里的 z 坐标（车间中心线） */
export const LINE_Z = 0;
/** WS-A 中心（layout.ts WORKSHOPS[0] 的 x） */
export const WS_A_CENTER_X = -20;
/** WS-A 内可用 X 区间（墙在 ±17，两侧各留 1.5 m 安全余量） */
export const USABLE_X1 = -35.0;
export const USABLE_X2 = -5.0;
/** 设备之间最小间距 */
export const MIN_GAP = 0.2;

/** 机身沿 X 的视觉宽度（m）：conveyor 滚筒跨 8 m，CNC 4 m，ROB 1.6 m，INSP 2.6 m */
const TYPE_WIDTH: Record<string, number> = {
  CNC: 4.0,
  ROB: 1.6,
  INSP: 2.6,
  CONV: 8.0,
};

/** 辅助设备固定放在动力站（沿用 layout.ts 的摆位） */
export const AUX_POS: Record<string, { x: number; z: number }> = {
  AIR: { x: -4, z: 22 },
  PUMP: { x: 4, z: 22 },
};

export function deviceWidth(deviceType: string): number {
  return TYPE_WIDTH[deviceType] ?? 3.0;
}

export interface StationPlacement {
  device_id: string;
  device_type: string;
  x: number;
  z: number;
  width: number;
}

export function layoutStations(stations: V2Station[]): StationPlacement[] {
  const ordered = [...stations].sort((a, b) => a.position - b.position);
  const n = ordered.length;
  if (n === 0) return [];
  const widths = ordered.map((s) => deviceWidth(s.device_type));
  const totalW = widths.reduce((a, b) => a + b, 0);
  const span = USABLE_X2 - USABLE_X1;

  let gap: number;
  let startX: number;
  if (totalW + MIN_GAP * (n - 1) <= span) {
    // 放得下：两端各留 (span - totalW - gap*(n-1)) / 2，视觉居中
    gap = MIN_GAP + Math.min(1.2, (span - totalW - MIN_GAP * (n - 1)) / (n + 1));
    startX = WS_A_CENTER_X - (totalW + gap * (n - 1)) / 2;
  } else {
    // 放不下：按可用跨度压缩间距（可能为负，设备轻微重叠），整线仍锁在 [USABLE_X1, USABLE_X2]
    gap = (span - totalW) / (n - 1);
    startX = USABLE_X1;
  }

  let cursor = startX;
  return ordered.map((s, i) => {
    const w = widths[i];
    const x = cursor + w / 2;
    cursor += w + gap;
    return { device_id: s.device_id, device_type: s.device_type, x, z: LINE_Z, width: w };
  });
}

/** 输送带（色带）的起止：从首个工位左沿外延 0.6 m 到末工位右沿外延 0.6 m */
export function beltSpan(placements: StationPlacement[]): { x1: number; x2: number } | null {
  if (placements.length === 0) return null;
  const first = placements[0];
  const last = placements[placements.length - 1];
  return {
    x1: first.x - first.width / 2 - 0.6,
    x2: last.x + last.width / 2 + 0.6,
  };
}

/** 结构签名：id/类型/位置/辅助设备变了才需要重建三维产线组 */
export function lineSignature(line: V2LineState): string {
  const stations = layoutStations(line.stations)
    .map((p) => `${p.device_id}:${p.device_type}:${p.x.toFixed(2)}`)
    .join('|');
  const aux = line.aux.map((a) => `${a.device_id}:${a.device_type}`).join('|');
  return `${stations}#${aux}`;
}
