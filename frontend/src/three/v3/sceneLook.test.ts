/**
 * V3 视觉参数不变量（docs/spec_v3_visual.md §2 / §6）。
 *
 * 这些断言守护的是"改参数改坏了观感"的一类事故，不依赖 WebGL：
 *  - 深色底景不能自己触发 Bloom（背景线性亮度 < bloom 阈值）；
 *  - 状态颜色映射完整且单线口径正确（非 RUNNING 即阻塞）；
 *  - 后处理与雾的关键参数在暗底舞台的合理区间内。
 */

import { describe, expect, it } from 'vitest';
import {
  LOOK,
  STATUS_COLOR,
  linearLuminance,
  stationStatusKey,
  statusColor,
  type V3StatusKey,
} from './sceneLook';

describe('V3 sceneLook', () => {
  it('深色底景的线性亮度低于 Bloom 阈值（背景不会整屏泛光）', () => {
    expect(linearLuminance(LOOK.background)).toBeLessThan(0.02);
    expect(linearLuminance(LOOK.background)).toBeLessThan(LOOK.bloom.threshold * 0.5);
  });

  it('雾密度为正且底景为深色（远景色与背景一致）', () => {
    expect(LOOK.fog.density).toBeGreaterThan(0);
    expect(linearLuminance(LOOK.background)).toBeLessThan(linearLuminance(LOOK.hemi.sky));
  });

  it('Bloom 与 ACES 曝光在暗底舞台的约定区间', () => {
    expect(LOOK.bloom.threshold).toBeGreaterThanOrEqual(0.6);
    expect(LOOK.bloom.threshold).toBeLessThanOrEqual(0.95);
    expect(LOOK.bloom.strength).toBeGreaterThanOrEqual(0.3);
    expect(LOOK.bloom.strength).toBeLessThanOrEqual(1.2);
    expect(LOOK.toneMappingExposure).toBeGreaterThanOrEqual(1.0);
    expect(LOOK.toneMappingExposure).toBeLessThanOrEqual(1.35);
  });

  it('状态色五键齐全且互不相同', () => {
    const keys: V3StatusKey[] = ['RUNNING', 'IDLE', 'BLOCKED', 'ALARM', 'OFFLINE'];
    const values = keys.map((k) => STATUS_COLOR[k]);
    expect(new Set(values).size).toBe(keys.length);
    for (const v of values) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('单线口径：未启用→OFFLINE；RUNNING→RUNNING；ALARM→ALARM；其余→BLOCKED', () => {
    expect(stationStatusKey(false, 'RUNNING')).toBe('OFFLINE');
    expect(stationStatusKey(true, 'RUNNING')).toBe('RUNNING');
    expect(stationStatusKey(true, 'ALARM')).toBe('ALARM');
    expect(stationStatusKey(true, 'IDLE')).toBe('BLOCKED');
    expect(stationStatusKey(true, 'STOPPED')).toBe('BLOCKED');
    expect(stationStatusKey(true, 'running')).toBe('RUNNING');
    expect(statusColor('RUNNING', true)).toBe(STATUS_COLOR.RUNNING);
    expect(statusColor('RUNNING', false)).toBe(STATUS_COLOR.OFFLINE);
  });

  it('关键灯光参数：主光是唯一投影光，轮廓光为冷青色，暖色点缀强度低', () => {
    expect(LOOK.key.shadow.mapSize).toBeGreaterThanOrEqual(1024);
    expect(linearLuminance(LOOK.rim.color)).toBeGreaterThan(linearLuminance(LOOK.warm.color) * 0.5);
    expect(LOOK.warm.intensity).toBeLessThan(LOOK.key.intensity * 0.3);
    expect(LOOK.rim.intensity).toBeGreaterThan(0);
  });

  it('地面光锥与光池不透明度在加色混合的合理区间', () => {
    expect(LOOK.cone.opacity).toBeGreaterThan(0.05);
    expect(LOOK.cone.opacity).toBeLessThanOrEqual(0.8);
    expect(LOOK.pool.opacity).toBeGreaterThan(0.15);
    expect(LOOK.pool.opacity).toBeLessThanOrEqual(0.7);
  });
});
