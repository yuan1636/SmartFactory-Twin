/**
 * V2 单线三维场景（docs/spec_v2.md §6）。
 *
 * 与旧 SceneRoot 的关系：场景渲染管线（天空、灯光、环境反射、后处理）沿用同一套参数，
 * 环境层复用 buildEnv（关闭旧 4 线的道具/标签），设备几何复用设备建模 v2 的部件表；
 * 但**不再用**旧 buildFactory / motion / particles —— 它们写死了四线坐标与 14 台设备。
 *
 * 产线组由 /api/v2/line 驱动：结构变化（增删/换位）时整组重建并释放旧几何，
 * 线速变化只改动画参数，不重建。调试钩子挂在 window.__lineDebug（仅 DEV）。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildEnv } from '../envBuilder';
import { cutawaySides } from '../envInterior';
import { ARM_PIVOT_Y, DETAIL_LAMP_Y, buildDeviceDetail, type DevicePartKey } from '../deviceDetail';
import { applySceneEnvironment } from '../environment';
import { DEVICE_SIZES, FACTORY } from '../layout';
import { createMaterials, disposeMaterials, type SceneMaterials } from '../materials';
import { POSTFX, createPostFx, type PostFx } from '../postfx';
import { SKY_CLEAR_HEX, SKY_INTENSITY, makeSkyTexture } from '../sky';
import {
  AUX_POS,
  LINE_Z,
  beltSpan,
  layoutStations,
  lineSignature,
  type StationPlacement,
  type V2LineState,
} from './lineLayout';

declare global {
  interface Window {
    __lineDebug?: {
      profile: () => LineSceneStats;
      line: () => Record<string, unknown>;
      anchors: () => Record<string, { x: number; y: number; behind: boolean }>;
      camera: () => { position: number[]; target: number[] };
      setCamera: (pose: { position: [number, number, number]; target: [number, number, number] }) => void;
      setSelected: (id: string | null) => void;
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

const COLOR_RUNNING = 0x22c55e;
const COLOR_BLOCKED = 0xef4444;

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
  const backgroundTexture = makeSkyTexture();
  scene.background = backgroundTexture;
  scene.backgroundIntensity = SKY_INTENSITY;
  scene.fog = null;

  const camera = new THREE.PerspectiveCamera(48, 1, 0.5, 400);
  camera.position.set(...PRESETS.overview.pos);

  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(SKY_CLEAR_HEX, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = POSTFX.exposure;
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

  // ---------- 灯光（与 SceneRoot 同一套参数，保证观感一致） ----------
  const hemi = new THREE.HemisphereLight(0xdfe9f5, 0x2a3a4d, 0.95);
  scene.add(hemi);

  const dir = new THREE.DirectionalLight(0xfff4e2, 2.15);
  dir.position.set(30, 50, 20);
  dir.castShadow = true;
  dir.shadow.mapSize.set(2048, 2048);
  dir.shadow.camera.left = -46;
  dir.shadow.camera.right = 46;
  dir.shadow.camera.top = 34;
  dir.shadow.camera.bottom = -34;
  dir.shadow.camera.near = 1;
  dir.shadow.camera.far = 160;
  dir.shadow.normalBias = 0.03;
  dir.shadow.bias = -0.0004;
  scene.add(dir);

  const fill = new THREE.DirectionalLight(0x9dc4e8, 0.32);
  fill.position.set(-40, 30, -25);
  scene.add(fill);

  const interiorHemi = new THREE.HemisphereLight(0x9fb2c4, 0x5d6a76, 0.7);
  scene.add(interiorHemi);

  const skylight1 = new THREE.DirectionalLight(0xdce8f4, 1.0);
  skylight1.position.set(-26, 44, 52);
  skylight1.castShadow = true;
  skylight1.shadow.mapSize.set(2048, 2048);
  skylight1.shadow.camera.left = -52;
  skylight1.shadow.camera.right = 52;
  skylight1.shadow.camera.top = 38;
  skylight1.shadow.camera.bottom = -38;
  skylight1.shadow.camera.near = 1;
  skylight1.shadow.camera.far = 170;
  skylight1.shadow.normalBias = 0.03;
  skylight1.shadow.bias = -0.0004;
  scene.add(skylight1);

  const skylight2 = new THREE.DirectionalLight(0xcfdcea, 0.55);
  skylight2.position.set(34, 40, -46);
  scene.add(skylight2);

  const envMap = applySceneEnvironment(renderer, scene, 0.85);

  const materials: SceneMaterials = createMaterials();
  const ownedGeos: THREE.BufferGeometry[] = [];

  // 地面（共用厂区 80×56 的混凝土贴图）
  const floorGeo = new THREE.PlaneGeometry(FACTORY.sizeX, FACTORY.sizeZ);
  ownedGeos.push(floorGeo);
  const floor = new THREE.Mesh(floorGeo, materials.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  floor.name = 'ground';
  scene.add(floor);

  // 环境层：复用现有车间外壳/照明/道具，但关闭旧 4 线的工位贴字与产线道具
  const env = buildEnv({ labels: false, lineProps: false });
  scene.add(env.root);

  // 室外机位自动剖切近侧墙（沿用旧场景的规则），否则总览机位被 8 m 实墙挡住半个车间
  let lastCutKey = '';
  const applyCutaway = () => {
    const ids = cutawaySides(camera.position);
    const key = ids.join('|');
    if (key === lastCutKey) return;
    lastCutKey = key;
    env.setCutaway(new Set(ids));
  };

  // 后处理
  const postfx: PostFx = createPostFx(
    renderer,
    scene,
    camera,
    host.clientWidth || 1,
    host.clientHeight || 1,
  );

  // 旋转光斑（2 个地面光斑，围绕固定圆心慢慢绕）
  const spotTexture = (() => {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('光斑贴图生成失败');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255, 226, 170, 0.5)');
    g.addColorStop(0.5, 'rgba(255, 205, 120, 0.2)');
    g.addColorStop(1, 'rgba(255, 190, 90, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  const spotMat = new THREE.MeshBasicMaterial({
    map: spotTexture,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const spotGeo = new THREE.PlaneGeometry(6.5, 6.5);
  spotGeo.rotateX(-Math.PI / 2);
  const spotCenters: Array<{ x: number; z: number; angle: number; speed: number; radius: number }> = [
    { x: -32, z: -9, angle: 0, speed: 0.42, radius: 1.6 },
    { x: -8, z: 9, angle: 1.3, speed: 0.55, radius: 1.6 },
  ];
  const spots = spotCenters.map((c) => {
    const mesh = new THREE.Mesh(spotGeo, spotMat);
    mesh.position.set(c.x, 0.05, c.z);
    mesh.name = 'spot';
    scene.add(mesh);
    return mesh;
  });

  // ---------- 产线组（动态重建） ----------
  const lineRoot = new THREE.Group();
  lineRoot.name = 'v2-line';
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
    for (const g of b.geos) g.dispose();
    for (const m of b.mats) m.dispose();
    // 拆掉子节点，避免重复引用已释放的资源
    b.root.clear();
  };

  const buildDevice = (
    deviceId: string,
    deviceType: string,
    geos: THREE.BufferGeometry[],
    mats: THREE.Material[],
    pickTargets: THREE.Mesh[],
  ): Omit<StationView, 'phase' | 'x' | 'z' | 'running'> => {
    const key = PART_KEY[deviceType] ?? 'CNC';
    const detail = buildDeviceDetail(key);
    const group = new THREE.Group();
    group.name = `device:${deviceId}`;
    group.userData.deviceId = deviceId;

    geos.push(detail.staticGeometry);
    const shell = new THREE.Mesh(detail.staticGeometry, materials.deviceShell);
    shell.name = `device-shell:${deviceId}`;
    shell.castShadow = true;
    shell.receiveShadow = true;
    shell.userData.deviceId = deviceId;
    group.add(shell);
    pickTargets.push(shell);

    let arm: THREE.Group | null = null;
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

    let rollers: RollerRig | null = null;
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

    // 状态灯与光环：逐台独立基础材质（单线 ≤12 台，draw call 可接受）
    const lampGeo = new THREE.SphereGeometry(0.15, 12, 10);
    geos.push(lampGeo);
    const lampMat = new THREE.MeshBasicMaterial({
      color: COLOR_RUNNING,
      transparent: true,
      opacity: 1,
      toneMapped: false,
    });
    mats.push(lampMat);
    const lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.position.set(0, DETAIL_LAMP_Y[key], 0);
    group.add(lamp);

    const ringGeo = new THREE.RingGeometry(0.95, 1.2, 32);
    ringGeo.rotateX(-Math.PI / 2);
    geos.push(ringGeo);
    const ringMat = new THREE.MeshBasicMaterial({
      color: COLOR_RUNNING,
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

    return { device_id: deviceId, device_type: deviceType, group, shell, lamp, ring, outline, lampMat, ringMat, arm, rollers };
  };

  const rebuildLine = (line: V2LineState) => {
    disposeBuilt(built);
    const geos: THREE.BufferGeometry[] = [];
    const mats: THREE.Material[] = [];
    const stations: StationView[] = [];
    const pickTargets: THREE.Mesh[] = [];

    const placements: StationPlacement[] = layoutStations(line.stations);
    const stationViews: StationView[] = placements.map((p, idx) => {
      const view = buildDevice(p.device_id, p.device_type, geos, mats, pickTargets);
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
      const view = buildDevice(a.device_id, a.device_type, geos, mats, pickTargets);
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
    root.name = 'v2-line-body';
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
      belt: span,
      items,
      itemXs,
      cncXs,
    };
    applySelected();
  };

  const colorOf = (running: boolean): number => {
    if (!running) return COLOR_BLOCKED;
    return COLOR_RUNNING;
  };

  const applyState = (line: V2LineState) => {
    if (!built) return;
    for (const view of built.stations) {
      if (view.device_type === 'AIR' || view.device_type === 'PUMP') {
        view.lampMat.color.setHex(colorOf(view.running));
        continue;
      }
      const st = line.stations.find((s) => s.device_id === view.device_id);
      const running = Boolean(st && st.enabled && st.status === 'RUNNING');
      view.running = running;
      const color = colorOf(running);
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
    const prevDir = dir.castShadow;
    const prevSky = skylight1.castShadow;
    dir.castShadow = withShadows;
    skylight1.castShadow = withShadows;
    renderer.info.reset();
    renderer.render(scene, camera);
    const calls = renderer.info.render.calls;
    const triangles = renderer.info.render.triangles;
    dir.castShadow = prevDir;
    skylight1.castShadow = prevSky;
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

    // 相机过渡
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

    // 旋转光斑
    for (let i = 0; i < spots.length; i += 1) {
      const c = spotCenters[i];
      c.angle += c.speed * dt;
      spots[i].position.set(c.x + Math.cos(c.angle) * c.radius, 0.05, c.z + Math.sin(c.angle) * c.radius);
    }

    applyCutaway();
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
      scene.remove(env.root);
      env.dispose();
      for (const g of ownedGeos) g.dispose();
      for (const m of [spotMat]) m.dispose();
      spotGeo.dispose();
      spotTexture.dispose();
      disposeMaterials(materials);
      postfx.dispose();
      envMap.dispose();
      backgroundTexture.dispose();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      if (typeof window !== 'undefined') delete window.__lineDebug;
    },
  };

  // 调试钩子（仅 DEV）：验收脚本通过它读 draw call、运动状态、锚点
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
  }

  return handle;
}
