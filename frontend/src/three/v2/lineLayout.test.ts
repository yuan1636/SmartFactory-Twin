import { describe, expect, it } from 'vitest';
import {
  LINE_Z,
  USABLE_X1,
  USABLE_X2,
  beltSpan,
  layoutStations,
  lineSignature,
  type V2LineState,
  type V2Station,
} from './lineLayout';

function st(id: string, type: string, pos: number): V2Station {
  return { device_id: id, device_type: type, position: pos, nominal_cycle_seconds: 10, enabled: true, status: 'RUNNING' };
}

const INITIAL: V2Station[] = [
  st('CONV-01', 'CONV', 0),
  st('CNC-01', 'CNC', 1),
  st('CNC-02', 'CNC', 2),
  st('ROB-01', 'ROB', 3),
  st('INSP-01', 'INSP', 4),
  st('CONV-02', 'CONV', 5),
];

function lineOf(stations: V2Station[], speed = 1): V2LineState {
  return {
    line_id: 'LINE-01',
    name: '一号柔性流水线',
    speed_factor: speed,
    stations,
    aux: [{ device_id: 'AIR-01', device_type: 'AIR', enabled: true }],
    bottleneck: null,
    pace_per_hour: 0,
    qualified_rate: 0.97,
    blocked_by: null,
  };
}

describe('V2 单线布局', () => {
  it('初始 6 工位按 position 排序沿 X 排开，全部落在 WS-A 可用区间内', () => {
    const p = layoutStations([...INITIAL].reverse()); // 故意乱序，验证按 position 排
    expect(p.map((x) => x.device_id)).toEqual([
      'CONV-01', 'CNC-01', 'CNC-02', 'ROB-01', 'INSP-01', 'CONV-02',
    ]);
    for (let i = 0; i < p.length; i += 1) {
      expect(p[i].x).toBeGreaterThanOrEqual(USABLE_X1);
      expect(p[i].x).toBeLessThanOrEqual(USABLE_X2);
      expect(p[i].z).toBe(LINE_Z);
      if (i > 0) expect(p[i].x).toBeGreaterThan(p[i - 1].x);
    }
  });

  it('相邻工位不重叠（按各自机身宽度）', () => {
    const p = layoutStations(INITIAL);
    for (let i = 1; i < p.length; i += 1) {
      const left = p[i - 1].x + p[i - 1].width / 2;
      const right = p[i].x - p[i].width / 2;
      expect(right - left).toBeGreaterThanOrEqual(0.2);
    }
  });

  it('输送带跨度覆盖整条线并两端各外延 0.6 m', () => {
    const p = layoutStations(INITIAL);
    const span = beltSpan(p);
    expect(span).not.toBeNull();
    expect(span!.x1).toBeCloseTo(p[0].x - p[0].width / 2 - 0.6, 5);
    expect(span!.x2).toBeCloseTo(p[5].x + p[5].width / 2 + 0.6, 5);
  });

  it('增到 7 台（加 CNC）仍在可用区间内；挤到 12 台也不越界', () => {
    const seven = [...INITIAL, st('CNC-03', 'CNC', 6)];
    for (const s of layoutStations(seven)) {
      expect(s.x).toBeGreaterThanOrEqual(USABLE_X1);
      expect(s.x).toBeLessThanOrEqual(USABLE_X2);
    }
    const twelve: V2Station[] = [];
    const types = ['CNC', 'CNC', 'CNC', 'ROB', 'INSP', 'CONV', 'CONV', 'CNC', 'ROB', 'INSP', 'CNC', 'ROB'];
    types.forEach((t, i) => twelve.push(st(`${t}-${String(i + 1).padStart(2, '0')}`, t, i)));
    const p = layoutStations(twelve);
    expect(p).toHaveLength(12);
    for (const s of p) {
      expect(Number.isFinite(s.x)).toBe(true);
      expect(s.x).toBeGreaterThanOrEqual(USABLE_X1);
      expect(s.x).toBeLessThanOrEqual(USABLE_X2);
    }
  });

  it('空产线返回空布局与空跨度', () => {
    expect(layoutStations([])).toEqual([]);
    expect(beltSpan([])).toBeNull();
  });

  it('结构签名只看设备与位置，调速不触发三维重建', () => {
    const base = lineOf(INITIAL, 1.0);
    expect(lineSignature(base)).toBe(lineSignature({ ...base, speed_factor: 2.0 }));
    const added = lineOf([...INITIAL, st('CNC-03', 'CNC', 6)]);
    expect(lineSignature(base)).not.toBe(lineSignature(added));
  });
});
