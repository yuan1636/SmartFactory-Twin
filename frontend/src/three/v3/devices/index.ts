/**
 * V3 写实设备 builder 注册表（docs/spec_v3_visual.md §3）。
 *
 * B2 进行中：CNC 已切换为写实 builder；其余类型返回 null，lineScene 回退旧的程序化 builder，
 * 待 B2（ROB / CONV）与 B3（INSP / AIR / PUMP）逐个补齐后全部替换。
 */

import type { DeviceMaterials } from '../deviceMaterials';
import { buildCncModel } from './cnc';
import type { DeviceModel } from './types';

export function buildDeviceModel(
  deviceType: string,
  deviceId: string,
  mats: DeviceMaterials,
): DeviceModel | null {
  if (deviceType === 'CNC') return buildCncModel(deviceId, mats);
  return null;
}
