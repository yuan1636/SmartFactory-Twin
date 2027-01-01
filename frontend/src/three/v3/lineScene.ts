/**
 * V3 三维场景（docs/spec_v3_visual.md）—— 深色舞台 + 写实底座重建。
 *
 * 本版（V3-B1）：舞台层全新实现（底景、雾、柱列剪影、顶灯、光锥、灯光、棚拍环境、后处理），
 * 产线组控制流（/api/v2/line 驱动重建、调速、拾取、火花）沿用 V2 实现，
 * **设备外形在 B1 暂用旧程序化 builder（buildDeviceDetail），B2/B3 逐台替换为写实建模**。
 *
 * 对外契约不变：`window.__lineDebug` 的 profile / line / anchors / camera / setCamera / setSelected
 * 保持原样（acceptance-p3/p4/p5 依赖）；V3 专属信息另挂 `window.__v3Debug`（stage / post / colors）。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ARM_PIVOT_Y, DETAIL_LAMP_Y, buildDeviceDetail, type DevicePartKey } from '../deviceDetail';
import { DEVICE_SIZES } from '../layout';
import { createMaterials, disposeMaterials, type SceneMaterials } from '../materials';
import { createDeviceMaterials } from './deviceMaterials';
import { buildDeviceModel } from './devices';
import type { DeviceModel } from './devices/types';
import { createPostFx, type PostFxV3 } from './postfx';
import { LOOK, STATUS_COLOR, stationStatusKey } from './sceneLook';
import { createStage, type StageStation } from './stage';
import { applyStudioEnvironment } from './studioEnv';
import {
  AUX_POS,
  LINE_Z,
  beltSpan,
  layoutStations,
  lineSignature,
  type StationPlacement,
  type V2LineState,
} from '../v2/lineLayout';

declare global {
  interface Window {
    __v3Debug?: {
      stage: () => Record<string, unknown>;
      post: () => Record<string, unknown>;
      colors: () => Record<string, number>;
    };
  }
}

export interface LineSceneStats {
  sceneCalls: number;
  shadowCalls: number;
  totalCalls: number;
  triangles: number;
  fps: number;
}

export interface LineSceneHandle {
  setLine: (line: V2LineState) => void;
  setSelected: (id: string | null) => void;
  setPreset: (name: LinePreset) => void;
  getStats: () => LineSceneStats;
  dispose: () => void;
}

export type LinePreset = 'overview' | 'line' | 'close';

const PRESETS: Record<LinePreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  overview: { pos: [-6, 24, 30], target: [-20, 1.0, 0] },
  line: { pos: [-20, 9, 22], target: [-20, 1.2, 0] },
  close: { pos: [-31, 3.4, 9], target: [-31, 1.3, 0] },
};

const PART_KEY: Record<string, DevicePartKey> = {
  CNC: 'CNC',
  ROB: 'ROBOT',
  CONV: 'CONVEYOR',
  INSP: 'INSPECTION',
  AIR: 'AIR',
  PUMP: 'PUMP',
};

const SIZE_KEY: Record<string, keyof typeof DEVICE_SIZES> = {
  CNC: 'CNC',
  ROB: 'ROBOT',
  CONV: 'CONVEYOR',
  INSP: 'INSPECTION',
  AIR: 'AUX_AIR',
  PUMP: 'AUX_PUMP',
};

const BELT_BASE_SPEED = 1.2; // m/s @ speed_factor=1
const ROLLER_RADIUS = 0.18;
const ITEM_Y = 0.15 + 0.25;
const SPARK_PER_CNC = 24;

interface RollerRig {
  rollers: THREE.InstancedMesh;
  marks: THREE.InstancedMesh;
  xs: number[];
  y: number;
  radius: number;
}

interface StationView {
  device_id: string;
  device_type: string;
  group: THREE.Group;
  shell: THREE.Mesh;
  lamp: THREE.Mesh;
  ring: THREE.Mesh;
  outline: THREE.LineSegments;
  lampMat: THREE.MeshBasicMaterial;
  ringMat: THREE.MeshBasicMaterial;
  arm: THREE.Group | null;
  rollers: RollerRig | null;
  phase: number;
  x: number;
  z: number;
  running: boolean;
  /** 单台设备三角数（写实 builder 的实测值，调试与验收读） */
  tris: number;
}

interface Spark {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

interface BuiltLine {
  signature: string;
  root: THREE.Group;
  geos: THREE.BufferGeometry[];
  mats: THREE.Material[];
  stations: StationView[];
  pickTargets: THREE.Mesh[];
  models: DeviceModel[];
  belt: { x1: number; x2: number } | null;
  items: THREE.InstancedMesh | null;
  itemXs: number[];
  cncXs: number[];
}

export function createLineScene(
  host: HTMLElement,
  onSelect?: (deviceId: string | null) => void,
): LineSceneHandle {
  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(48, 1, 0.5, 400);
  camera.position.set(...PRESETS.overview.pos);

  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(LOOK.background, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = LOOK.toneMappingExposure;
  renderer.info.autoReset = false;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = 'block';
  host.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...PRESETS.overview.target);
  controls.minDistance = 6;
  controls.maxDistance = 90;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.update();

  // 材质池先建，舞台地面复用同一份（地面贴图与粗糙度贴图沿用 materials.floor）
  const materials: SceneMaterials = createMaterials();
  const deviceMats = createDeviceMaterials();
  const stage = createStage(scene, materials.floor);
  const envMap = applyStudioEnvironment(renderer, scene, LOOK.envIntensity);

  // 后处理（V3 链：Bloom → ACES → Grade → SMAA）
  const postfx: PostFxV3 = createPostFx(
    renderer,
    scene,
    camera,
    host.clientWidth || 1,
    host.clientHeight || 1,
  );

  // ---------- 产线组（动态重建） ----------
  const lineRoot = new THREE.Group();
  lineRoot.name = 'v3-line';
  scene.add(lineRoot);

  const sparkGeo = new THREE.BufferGeometry();
  let sparkPoints: THREE.Points | null = null;
  let sparkState: Spark[] = [];

  const dummy = new THREE.Object3D();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  let current: V2LineState | null = null;
  let built: BuiltLine | null = null;
  let selectedId: string | null = null;
  let tween: {
    start: number;
    fromPos: THREE.Vector3;
    toPos: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    duration: number;
  } | null = null;

  const disposeBuilt = (b: BuiltLine | null) => {
    if (!b) return;
    b.root.removeFromParent();
    for (const m of b.models) m.dispose();
    for (const g of b.geos) g.dispose();
    for (const m of b.mats) m.dispose();
    b.root.clear();
  };

  const buildDevice = (
    deviceId: string,
    deviceType: string,
    geos: THREE.BufferGeometry[],
    mats: THREE.Material[],
    pickTargets: THREE.Mesh[],
    models: DeviceModel[],
  ): Omit<StationView, 'phase' | 'x' | 'z' | 'running'> => {
    const key = PART_KEY[deviceType] ?? 'CNC';
    const group = new THREE.Group();
    group.name = `device:${deviceId}`;
    group.userData.deviceId = deviceId;

    let shell: THREE.Mesh;
    let lamp: THREE.Mesh;
    let lampMat: THREE.MeshBasicMaterial;
    let arm: THREE.Group | null = null;
    let rollers: RollerRig | null = null;
    let tris = 0;

    // 状态环与选中描边：两种 builder 共用
    const ringGeo = new THREE.RingGeometry(0.95, 1.2, 32);
    ringGeo.rotateX(-Math.PI / 2);
    geos.push(ringGeo);
    const ringMat = new THREE.MeshBasicMaterial({
      color: STATUS_COLOR.RUNNING,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    mats.push(ringMat);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(0, 0.03, 0);
    group.add(ring);

    const size = DEVICE_SIZES[SIZE_KEY[deviceType] ?? 'CNC'];
    const outlineGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
    geos.push(outlineGeo);
    const outline = new THREE.LineSegments(outlineGeo, materials.outline);
    outline.position.set(0, size.y / 2, 0);
    outline.visible = false;
    group.add(outline);

    // V3 写实 builder（B2 起：CNC）；返回 null 的类型回退旧程序化 builder（B2/B3 替换）
    const realistic = buildDeviceModel(key, deviceId, deviceMats);
    if (realistic) {
      models.push(realistic);
      group.add(realistic.group);
      for (const m of realistic.pickTargets) {
        m.userData.deviceId = deviceId;
        pickTargets.push(m);
      }
      shell = (realistic.pickTargets[0] as THREE.Mesh) ?? (realistic.group as unknown as THREE.Mesh);
      if (realistic.lamp) {
        lamp = realistic.lamp.mesh;
        lampMat = realistic.lamp.material;
      } else {
        const lampGeo = new THREE.SphereGeometry(0.15, 12, 10);
        geos.push(lampGeo);
        lampMat = new THREE.MeshBasicMaterial({ color: STATUS_COLOR.RUNNING, transparent: true, opacity: 1, toneMapped: false });
        mats.push(lampMat);
        lamp = new THREE.Mesh(lampGeo, lampMat);
        lamp.position.set(0, DETAIL_LAMP_Y[key], 0);
        group.add(lamp);
      }
      tris = Number(realistic.group.userData.triangles ?? 0);
      return { device_id: deviceId, device_type: deviceType, group, shell, lamp, ring, outline, lampMat, ringMat, arm, rollers, tris };
    }

    // ---- 旧程序化 builder（B2/B3 替换前的过渡路径） ----
    const detail = buildDeviceDetail(key);
    geos.push(detail.staticGeometry);
    shell = new THREE.Mesh(detail.staticGeometry, materials.deviceShell);
    shell.name = `device-shell:${deviceId}`;
    shell.castShadow = true;
    shell.receiveShadow = true;
    shell.userData.deviceId = deviceId;
    group.add(shell);
    pickTargets.push(shell);

    if (detail.armGeometry) {
      geos.push(detail.armGeometry);
      const pivot = new THREE.Group();
      pivot.name = `arm:${deviceId}`;
      pivot.position.set(0, ARM_PIVOT_Y, 0);
      const armMesh = new THREE.Mesh(detail.armGeometry, materials.deviceShell);
      armMesh.castShadow = true;
      armMesh.receiveShadow = true;
      armMesh.userData.deviceId = deviceId;
      pivot.add(armMesh);
      group.add(pivot);
      arm = pivot;
      pickTargets.push(armMesh);
    }

    if (key === 'CONVEYOR') {
      const rollerGeo = new THREE.CylinderGeometry(0.18, 0.18, 1.2, 14);
      rollerGeo.rotateX(Math.PI / 2);
      geos.push(rollerGeo);
      const rollerMesh = new THREE.InstancedMesh(rollerGeo, materials.body.CONVEYOR, 8);
      const xs: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        xs.push(-4 + i * (8 / 7));
        dummy.position.set(xs[i], 0.82, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        rollerMesh.setMatrixAt(i, dummy.matrix);
      }
      rollerMesh.castShadow = true;
      rollerMesh.userData.deviceId = deviceId;
      group.add(rollerMesh);

      const markGeo = new THREE.BoxGeometry(0.07, 0.07, 1.14);
      geos.push(markGeo);
      const markMesh = new THREE.InstancedMesh(markGeo, materials.rollerMark, 8);
      for (let i = 0; i < 8; i += 1) {
        dummy.position.set(xs[i], 0.95, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        markMesh.setMatrixAt(i, dummy.matrix);
      }
      markMesh.userData.deviceId = deviceId;
      group.add(markMesh);

      rollers = { rollers: rollerMesh, marks: markMesh, xs, y: 0.82, radius: 0.13 };
    }

    const lampGeo = new THREE.SphereGeometry(0.15, 12, 10);
    geos.push(lampGeo);
    lampMat = new THREE.MeshBasicMaterial({ color: STATUS_COLOR.RUNNING, transparent: true, opacity: 1, toneMapped: false });
    mats.push(lampMat);
    lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.position.set(0, DETAIL_LAMP_Y[key], 0);
    group.add(lamp);

    tris = detail.staticGeometry.index
      ? detail.staticGeometry.index.count / 3
      : detail.staticGeometry.attributes.position.count / 3;
    if (detail.armGeometry) {
      tris += detail.armGeometry.index
        ? detail.armGeometry.index.count / 3
        : detail.armGeometry.attributes.position.count / 3;
    }

    return { device_id: deviceId, device_type: deviceType, group, shell, lamp, ring, outline, lampMat, ringMat, arm, rollers, tris: Math.round(tris) };
  };

  const rebuildLine = (line: V2LineState) => {
    disposeBuilt(built);
    const geos: THREE.BufferGeometry[] = [];
    const mats: THREE.Material[] = [];
    const stations: StationView[] = [];
    const pickTargets: THREE.Mesh[] = [];
    const models: DeviceModel[] = [];

    const placements: StationPlacement[] = layoutStations(line.stations);
    const stationViews: StationView[] = placements.map((p, idx) => {
      const view = buildDevice(p.device_id, p.device_type, geos, mats, pickTargets, models);
      view.group.position.set(p.x, 0, p.z);
      const st = line.stations.find((s) => s.device_id === p.device_id);
      return {
        ...view,
        phase: idx * 1.37,
        x: p.x,
        z: p.z,
        running: Boolean(st && st.enabled && st.status === 'RUNNING'),
      };
    });

    for (const a of line.aux) {
      const pos = AUX_POS[a.device_type] ?? { x: 0, z: 22 };
      const view = buildDevice(a.device_id, a.device_type, geos, mats, pickTargets, models);
      view.group.position.set(pos.x, 0, pos.z);
      stations.push({
        ...view,
        phase: 0,
        x: pos.x,
        z: pos.z,
        running: a.enabled,
      });
    }
    for (const view of stationViews) stations.push(view);

    const root = new THREE.Group();
    root.name = 'v3-line-body';
    for (const view of stations) root.add(view.group);

    const span = beltSpan(placements);
    let items: THREE.InstancedMesh | null = null;
    const itemXs: number[] = [];
    if (span) {
      const len = span.x2 - span.x1;
      const beltGeo = new THREE.BoxGeometry(len, 0.15, 1.2);
      geos.push(beltGeo);
      const belt = new THREE.Mesh(beltGeo, materials.strip);
      belt.position.set((span.x1 + span.x2) / 2, 0.075, LINE_Z);
      belt.receiveShadow = true;
      belt.name = 'line:belt';
      root.add(belt);

      const count = Math.max(4, Math.min(20, Math.floor(len / 3.2)));
      const itemGeo = new THREE.BoxGeometry(0.9, 0.5, 0.9);
      geos.push(itemGeo);
      items = new THREE.InstancedMesh(itemGeo, materials.workpiece, count);
      items.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      items.castShadow = true;
      items.name = 'line:items';
      root.add(items);
      for (let i = 0; i < count; i += 1) {
        const x = span.x1 + ((i + 0.5) / count) * len;
        itemXs.push(x);
        dummy.position.set(x, ITEM_Y, LINE_Z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        items.setMatrixAt(i, dummy.matrix);
      }
      items.instanceMatrix.needsUpdate = true;
    }

    lineRoot.add(root);

    // 舞台：光锥与地面光池只落在生产工位上（辅助设备不设光锥）
    stage.setStations(
      placements.map((p) => ({ x: p.x, z: p.z, width: p.width }) satisfies StageStation),
    );

    // 火花粒子：每台 CNC 24 颗，从排屑口外侧上抛
    const cncXs = stationViews.filter((s) => s.device_type === 'CNC').map((s) => s.x);
    const sparkCount = cncXs.length * SPARK_PER_CNC;
    if (sparkPoints) {
      scene.remove(sparkPoints);
      sparkPoints.geometry.dispose();
    }
    const positions = new Float32Array(Math.max(1, sparkCount) * 3);
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    sparkPoints =
      sparkCount > 0
        ? new THREE.Points(
            sparkGeo,
            new THREE.PointsMaterial({
              color: 0xffc97a,
              size: 0.2,
              transparent: true,
              opacity: 0.9,
              depthWrite: false,
              toneMapped: false,
            }),
          )
        : null;
    if (sparkPoints) {
      sparkPoints.name = 'line:sparks';
      scene.add(sparkPoints);
    }
    sparkState = Array.from({ length: sparkCount }, () => ({
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 0,
    }));

    built = {
      signature: lineSignature(line),
      root,
      geos,
      mats,
      stations,
      pickTargets,
      models,
      belt: span,
      items,
      itemXs,
      cncXs,
    };
    applySelected();
  };

  const applyState = (line: V2LineState) => {
    if (!built) return;
    for (const view of built.stations) {
      const color = (() => {
        if (view.device_type === 'AIR' || view.device_type === 'PUMP') {
          return view.running ? STATUS_COLOR.RUNNING : STATUS_COLOR.OFFLINE;
        }
        const st = line.stations.find((s) => s.device_id === view.device_id);
        const key = stationStatusKey(Boolean(st?.enabled), st?.status ?? 'IDLE');
        view.running = key === 'RUNNING';
        return STATUS_COLOR[key];
      })();
      view.lampMat.color.setHex(color);
      view.ringMat.color.setHex(color);
    }
  };

  const applySelected = () => {
    if (!built) return;
    for (const view of built.stations) {
      view.outline.visible = view.device_id === selectedId;
    }
  };

  const setLine = (line: V2LineState) => {
    current = line;
    if (!built || built.signature !== lineSignature(line)) {
      rebuildLine(line);
    }
    applyState(line);
  };

  // ---------- 指针拾取 ----------
  let downX = 0;
  let downY = 0;
  const onPointerDown = (e: PointerEvent) => {
    downX = e.clientX;
    downY = e.clientY;
  };
  const onPointerUp = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
    if (!built) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(built.pickTargets, false);
    if (hits.length > 0) {
      const id = (hits[0].object.userData as { deviceId?: string }).deviceId ?? null;
      onSelect?.(id);
    } else {
      onSelect?.(null);
    }
  };
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  // ---------- 尺寸 ----------
  const resize = () => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    postfx.setSize(w, h);
  };
  resize();
  window.addEventListener('resize', resize);

  // ---------- 相机过渡 ----------
  const setPreset = (name: LinePreset) => {
    const target = PRESETS[name];
    tween = {
      start: performance.now(),
      fromPos: camera.position.clone(),
      toPos: new THREE.Vector3(...target.pos),
      fromTarget: controls.target.clone(),
      toTarget: new THREE.Vector3(...target.target),
      duration: 800,
    };
  };

  // ---------- 统计 ----------
  let shadowCalls = 0;
  let fps = 0;
  let frames = 0;
  let fpsAt = performance.now();

  const measureSceneCalls = (withShadows = false) => {
    const prev = stage.shadowLights.map((l) => l.castShadow);
    stage.shadowLights.forEach((l) => {
      l.castShadow = withShadows;
    });
    renderer.info.reset();
    renderer.render(scene, camera);
    const calls = renderer.info.render.calls;
    const triangles = renderer.info.render.triangles;
    stage.shadowLights.forEach((l, i) => {
      l.castShadow = prev[i];
    });
    return { calls, triangles };
  };

  const getStats = (): LineSceneStats => {
    const totalCalls = renderer.info.render.calls;
    const noShadow = measureSceneCalls(false);
    const withShadow = measureSceneCalls(true);
    shadowCalls = Math.max(0, withShadow.calls - noShadow.calls);
    return {
      sceneCalls: noShadow.calls,
      shadowCalls,
      totalCalls,
      triangles: noShadow.triangles,
      fps,
    };
  };

  // ---------- 主循环 ----------
  const clock = new THREE.Clock();
  let raf = 0;

  const respawnSpark = (s: Spark, cncXs: number[]) => {
    if (cncXs.length === 0) return;
    const cx = cncXs[Math.floor(Math.random() * cncXs.length)];
    s.x = cx + 2.15;
    s.y = 0.42 + (Math.random() - 0.5) * 0.2;
    s.z = LINE_Z + (Math.random() - 0.5) * 0.9;
    s.vx = 0.35 + Math.random() * 1.5;
    s.vy = 0.9 + Math.random() * 1.4;
    s.vz = (Math.random() - 0.5) * 1.4;
    s.maxLife = 0.5 + Math.random() * 0.6;
    s.life = s.maxLife;
  };

  const tick = () => {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.1);
    const t = clock.elapsedTime;

    if (tween) {
      const p = Math.min(1, (performance.now() - tween.start) / tween.duration);
      const e = 1 - (1 - p) ** 3;
      camera.position.lerpVectors(tween.fromPos, tween.toPos, e);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, e);
      if (p >= 1) tween = null;
    }

    if (built) {
      const blocked = !current || current.blocked_by !== null;
      const speed = blocked ? 0 : BELT_BASE_SPEED * (current?.speed_factor ?? 1);

      // 物料沿带移动
      if (built.items && built.belt) {
        const len = built.belt.x2 - built.belt.x1;
        for (let i = 0; i < built.itemXs.length; i += 1) {
          built.itemXs[i] += speed * dt;
          if (built.itemXs[i] > built.belt.x2) built.itemXs[i] -= len;
          dummy.position.set(built.itemXs[i], ITEM_Y, LINE_Z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          built.items.setMatrixAt(i, dummy.matrix);
        }
        built.items.instanceMatrix.needsUpdate = true;
      }

      // 滚筒与机械臂
      for (const view of built.stations) {
        if (view.rollers) {
          if (view.running) view.phase += (speed * dt) / ROLLER_RADIUS;
          const rig = view.rollers;
          for (let i = 0; i < rig.xs.length; i += 1) {
            dummy.position.set(rig.xs[i], rig.y, 0);
            dummy.rotation.set(0, 0, view.phase);
            dummy.scale.setScalar(1);
            dummy.updateMatrix();
            rig.rollers.setMatrixAt(i, dummy.matrix);

            dummy.position.set(
              rig.xs[i] + Math.cos(view.phase) * rig.radius,
              rig.y + Math.sin(view.phase) * rig.radius,
              0,
            );
            dummy.rotation.set(0, 0, view.phase);
            dummy.updateMatrix();
            rig.marks.setMatrixAt(i, dummy.matrix);
          }
          rig.rollers.instanceMatrix.needsUpdate = true;
          rig.marks.instanceMatrix.needsUpdate = true;
        }
        if (view.arm) {
          if (view.running) view.phase += dt * 1.1;
          const amp = 0.34 + ((view.device_id.charCodeAt(view.device_id.length - 1) % 5) * 0.04);
          view.arm.rotation.y = Math.sin(view.phase * 0.55) * amp;
        }
        // 状态灯呼吸/闪烁
        const pulse = view.running ? 0.78 + 0.22 * (0.5 + 0.5 * Math.sin(t * 3 + view.phase)) : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2));
        view.lampMat.opacity = pulse;
      }

      // 火花
      if (sparkPoints && sparkState.length > 0) {
        const posAttr = sparkPoints.geometry.attributes.position as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        const cncXs = built.cncXs;
        for (let i = 0; i < sparkState.length; i += 1) {
          const s = sparkState[i];
          s.life -= dt;
          if (s.life <= 0) respawnSpark(s, cncXs);
          s.vy -= 9.8 * dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          s.z += s.vz * dt;
          if (s.y < 0.02) {
            s.y = 0.02;
            s.vy = 0;
          }
          arr[i * 3] = s.x;
          arr[i * 3 + 1] = s.y;
          arr[i * 3 + 2] = s.z;
        }
        posAttr.needsUpdate = true;
      }
    }

    stage.update(t);
    controls.update();
    renderer.info.reset();
    postfx.render();

    frames += 1;
    const now = performance.now();
    if (now - fpsAt >= 500) {
      fps = Math.round((frames * 1000) / (now - fpsAt));
      frames = 0;
      fpsAt = now;
    }
  };

  // 首帧同步渲染：无头浏览器 rAF 可能被节流，画布与 draw call 仍要能读
  controls.update();
  renderer.info.reset();
  postfx.render();
  tick();

  const handle: LineSceneHandle = {
    setLine,
    setSelected: (id) => {
      selectedId = id;
      applySelected();
    },
    setPreset,
    getStats,
    dispose: () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      disposeBuilt(built);
      built = null;
      if (sparkPoints) {
        scene.remove(sparkPoints);
        (sparkPoints.material as THREE.Material).dispose();
      }
      sparkGeo.dispose();
      lineRoot.removeFromParent();
      stage.dispose();
      disposeMaterials(materials);
      deviceMats.dispose();
      postfx.dispose();
      envMap.dispose();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      if (typeof window !== 'undefined') {
        delete window.__lineDebug;
        delete window.__v3Debug;
      }
    },
  };

  // 调试钩子（仅 DEV）：验收脚本通过它读 draw call、运动状态、锚点（契约与 V2 一致）
  if (import.meta.env.DEV) {
    window.__lineDebug = {
      profile: () => handle.getStats(),
      line: () => ({
        line_id: current?.line_id ?? null,
        speed_factor: current?.speed_factor ?? 1,
        blocked_by: current?.blocked_by ?? null,
        pace_per_hour: current?.pace_per_hour ?? 0,
        items: built?.itemXs ?? [],
        rollers: (built?.stations ?? [])
          .filter((s) => s.rollers !== null)
          .map((s) => ({ deviceId: s.device_id, angle: Math.round(s.phase * 100) / 100, spinning: s.running })),
        arms: (built?.stations ?? [])
          .filter((s) => s.arm !== null)
          .map((s) => ({ deviceId: s.device_id, angle: Math.round((s.arm?.rotation.y ?? 0) * 100) / 100 })),
        devices: (built?.stations ?? []).map((s) => ({
          deviceId: s.device_id,
          deviceType: s.device_type,
          x: Math.round(s.x * 100) / 100,
          z: Math.round(s.z * 100) / 100,
          running: s.running,
          tris: s.tris,
        })),
      }),
      anchors: () => {
        const out: Record<string, { x: number; y: number; behind: boolean }> = {};
        const rect = renderer.domElement.getBoundingClientRect();
        for (const s of built?.stations ?? []) {
          const v = new THREE.Vector3(s.x, 1.2, s.z).project(camera);
          out[s.device_id] = {
            x: Math.round(((v.x + 1) / 2) * rect.width),
            y: Math.round(((1 - v.y) / 2) * rect.height),
            behind: v.z > 1,
          };
        }
        return out;
      },
      camera: () => ({
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z] as [number, number, number],
      }),
      setCamera: (pose: { position: [number, number, number]; target: [number, number, number] }) => {
        camera.position.set(...pose.position);
        controls.target.set(...pose.target);
        controls.update();
      },
      setSelected: (id: string | null) => handle.setSelected(id),
    };
    window.__v3Debug = {
      stage: () => stage.describe(),
      post: () => postfx.describe(),
      colors: () => ({ ...STATUS_COLOR }),
    };
  }

  return handle;
}
