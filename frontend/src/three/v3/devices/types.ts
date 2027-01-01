/**
 * V3 写实设备 builder 的公共接口（docs/spec_v3_visual.md §3）。
 *
 * 每台设备一个 builder（cnc.ts / robot.ts / …），程序化生成几何并按共享 PBR 材质合并，
 * 返回 DeviceModel 交给 lineScene 挂到产线组上。
 */

import * as THREE from 'three';

export interface DeviceLamp {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

export interface DeviceModel {
  /** 设备局部坐标（原点在地面中心、正面朝 +z）的根节点 */
  group: THREE.Group;
  /** 可拾取的 mesh（raycast 用；玻璃等透明件不放进来） */
  pickTargets: THREE.Mesh[];
  /** 信号灯柱上由状态色接管的灯节；没有则 null（由场景兜底生成状态球） */
  lamp: DeviceLamp | null;
  /** 释放本台设备自有几何 / 独立材质（共享材质表由场景释放） */
  dispose: () => void;
}
