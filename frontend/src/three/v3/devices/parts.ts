/**
 * 写实设备部件收集器：按材质合并几何，把"部件数"与"draw call 数"解耦。
 *
 * 一台设备的所有静态件（壳体、螺栓、格栅……）先按共享材质分桶，最后每桶 merge 成一个 mesh：
 * 部件可以堆到几十上百个、三角数上万，draw call 只等于用到的材质种数（约 8~12 个）。
 * 所有几何只带 position / normal / uv，保证 mergeGeometries 不因属性不一致失败。
 */

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface BuiltDeviceMeshes {
  meshes: THREE.Mesh[];
  /** 可拾取的 mesh（不含 noPick 材质） */
  pickTargets: THREE.Mesh[];
}

export class PartBag {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private noPick = new Set<THREE.Material>();
  private noShadow = new Set<THREE.Material>();

  constructor(noPickMats: THREE.Material[] = [], noShadowMats: THREE.Material[] = []) {
    for (const m of noPickMats) this.noPick.add(m);
    for (const m of noShadowMats) this.noShadow.add(m);
  }

  /**
   * 放入一份已定位好的几何（会被收集、合并）。
   * 统一转成非索引几何：RoundedBoxGeometry 继承 BoxGeometry 时走了 toNonIndexed，
   * 而 Cylinder / Tube / Plane 仍是索引几何，混在一起 mergeGeometries 会直接失败。
   */
  put(mat: THREE.Material, geo: THREE.BufferGeometry): void {
    let g = geo;
    if (g.index) {
      const flat = g.toNonIndexed();
      g.dispose();
      g = flat;
    }
    const list = this.buckets.get(mat);
    if (list) list.push(g);
    else this.buckets.set(mat, [g]);
  }

  /**
   * 圆角盒（倒角）。默认按尺寸的 6% 取圆角，薄板会自然收窄；r=0 时退回普通 Box。
   * seg 是圆角细分：seg 越大越圆滑、三角越多（机身用 4~6，小件用 1~2）。
   */
  box(
    mat: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    o: { r?: number; seg?: number; rot?: [number, number, number] } = {},
  ): void {
    const r = o.r ?? Math.min(w, h, d) * 0.06;
    const maxR = Math.min(w, h, d) / 2 - 1e-4;
    let geo: THREE.BufferGeometry;
    if (r > 0.0005) {
      geo = new RoundedBoxGeometry(w, h, d, o.seg ?? 3, Math.min(r, maxR));
    } else {
      geo = new THREE.BoxGeometry(w, h, d);
    }
    if (o.rot) {
      geo.rotateX(o.rot[0]);
      geo.rotateY(o.rot[1]);
      geo.rotateZ(o.rot[2]);
    }
    geo.translate(x, y, z);
    this.put(mat, geo);
  }

  /** 圆柱 / 圆台（默认轴向 Y；rot 可把它放倒，如绕 X 转 90° 朝 +z） */
  cyl(
    mat: THREE.Material,
    rTop: number,
    rBottom: number,
    h: number,
    radialSeg: number,
    x: number,
    y: number,
    z: number,
    rot?: [number, number, number],
  ): void {
    const geo = new THREE.CylinderGeometry(rTop, rBottom, h, radialSeg, 1, false);
    if (rot) {
      geo.rotateX(rot[0]);
      geo.rotateY(rot[1]);
      geo.rotateZ(rot[2]);
    }
    geo.translate(x, y, z);
    this.put(mat, geo);
  }

  /** 沿空间曲线的圆管（线缆 / 软管 / 拖链） */
  tube(
    mat: THREE.Material,
    pts: Array<[number, number, number]>,
    radius: number,
    tubularSeg = 40,
    radialSeg = 8,
  ): void {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    this.put(mat, new THREE.TubeGeometry(curve, tubularSeg, radius, radialSeg, false));
  }

  /** 平面（贴图面板 / 屏幕用；UV 0..1 正常，不像 RoundedBox 那样错位） */
  plane(
    mat: THREE.Material,
    w: number,
    h: number,
    x: number,
    y: number,
    z: number,
    rot?: [number, number, number],
  ): void {
    const geo = new THREE.PlaneGeometry(w, h);
    if (rot) {
      geo.rotateX(rot[0]);
      geo.rotateY(rot[1]);
      geo.rotateZ(rot[2]);
    }
    geo.translate(x, y, z);
    this.put(mat, geo);
  }

  /** 六角螺栓：axis 指定朝向（z=正面 / y=朝上 / x=朝侧） */
  bolt(
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    axis: 'z' | 'y' | 'x' = 'z',
    r = 0.026,
    h = 0.024,
  ): void {
    const rot: [number, number, number] | undefined =
      axis === 'z' ? [Math.PI / 2, 0, 0] : axis === 'x' ? [0, 0, Math.PI / 2] : undefined;
    this.cyl(mat, r, r, h, 6, x, y, z, rot);
  }

  /** 合并成每材质一个 mesh，加到 group 下；返回 mesh 列表与可拾取列表 */
  build(group: THREE.Group, name: string): BuiltDeviceMeshes {
    const meshes: THREE.Mesh[] = [];
    const pickTargets: THREE.Mesh[] = [];
    for (const [mat, list] of this.buckets) {
      if (list.length === 0) continue;
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (!merged) throw new Error(`${name}: 几何合并失败（属性不一致？）`);
      if (list.length > 1) for (const g of list) g.dispose();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = `${name}:${mat.name || 'part'}`;
      const shadow = !this.noShadow.has(mat);
      mesh.castShadow = shadow;
      mesh.receiveShadow = shadow;
      group.add(mesh);
      meshes.push(mesh);
      if (!this.noPick.has(mat)) pickTargets.push(mesh);
    }
    return { meshes, pickTargets };
  }
}
