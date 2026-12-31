/**
 * V3 深色舞台（docs/spec_v3_visual.md §2 / §3.3）。
 *
 * 负责舞台本体：底景与雾、地面、柱列/桁架剪影、顶部长条灯、
 * 主光 / 轮廓光 / 暖色点缀 / 工位聚光，以及工位光锥与地面光池。
 * 不含设备（B2/B3 写实建模负责）与相机（B5 镜头负责）。
 *
 * 所有可调参数来自 sceneLook.ts；工位位置由 setStations 驱动（与 /api/v2/line 同源）。
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LOOK } from './sceneLook';

export interface StageStation {
  x: number;
  z: number;
  width: number;
}

export interface StageHandle {
  /** 会投影的灯（验收统计 shadow draw call 时按它开关） */
  readonly shadowLights: THREE.DirectionalLight[];
  readonly fog: THREE.FogExp2;
  setStations: (stations: StageStation[]) => void;
  update: (t: number) => void;
  describe: () => Record<string, unknown>;
  dispose: () => void;
}

const CAPACITY = 24;

function makeConeTexture(): THREE.CanvasTexture {
  const w = 32;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('光锥贴图生成失败');
  // 画布顶部对应 uv.y=1（圆柱顶面）：越往上越亮，向下衰减到透明
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(255,255,255,0.92)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.26)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makePoolTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('地面光池贴图生成失败');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.26)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 柱列 + 横梁 + 纵向系杆合并成一份几何：整组只占 1 个 draw call */
function buildFramesGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const frameXs = [-48, -38, -28, -18, -8, 2];
  const halfZ = 15.5;
  for (const x of frameXs) {
    for (const z of [-halfZ, halfZ]) {
      const col = new THREE.BoxGeometry(0.42, 8.6, 0.42);
      col.translate(x, 4.3, z);
      parts.push(col);
    }
    const beam = new THREE.BoxGeometry(0.36, 0.52, halfZ * 2 + 0.4);
    beam.translate(x, 8.35, 0);
    parts.push(beam);
  }
  for (const z of [-halfZ, halfZ]) {
    const purlin = new THREE.BoxGeometry(54, 0.3, 0.3);
    purlin.translate(-23, 8.0, z);
    parts.push(purlin);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

export function createStage(scene: THREE.Scene, floorMaterial: THREE.Material | null): StageHandle {
  const root = new THREE.Group();
  root.name = 'v3-stage';
  scene.add(root);

  // ---------- 底景与雾 ----------
  const bg = new THREE.Color(LOOK.background);
  scene.background = bg;
  const fog = new THREE.FogExp2(bg.getHex(), LOOK.fog.density);
  scene.fog = fog;

  // ---------- 地面 ----------
  const ownedGeos: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];
  const ownedTex: THREE.Texture[] = [];

  const floorGeo = new THREE.PlaneGeometry(92, 64);
  ownedGeos.push(floorGeo);
  let floorMat: THREE.Material;
  if (floorMaterial) {
    floorMat = floorMaterial;
  } else {
    const m = new THREE.MeshStandardMaterial({ color: 0x11161d, roughness: 0.55, metalness: 0.1 });
    ownedMats.push(m);
    floorMat = m;
  }
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(-12, 0, 2);
  floor.receiveShadow = true;
  floor.name = 'v3-floor';
  root.add(floor);

  // ---------- 柱列 / 桁架剪影 ----------
  const framesGeo = buildFramesGeometry();
  if (framesGeo) {
    ownedGeos.push(framesGeo);
    const steelMat = new THREE.MeshStandardMaterial({
      color: LOOK.steel.color,
      metalness: LOOK.steel.metalness,
      roughness: LOOK.steel.roughness,
    });
    ownedMats.push(steelMat);
    const frames = new THREE.Mesh(framesGeo, steelMat);
    frames.name = 'v3-frames';
    root.add(frames);
  }

  // ---------- 顶部长条灯（HDR 冷白，触发 Bloom） ----------
  const barGeo = new THREE.BoxGeometry(LOOK.bars.length, 0.08, LOOK.bars.depth);
  ownedGeos.push(barGeo);
  const barMat = new THREE.MeshBasicMaterial();
  barMat.color.setRGB(...LOOK.bars.colorRGB);
  ownedMats.push(barMat);
  const bars = new THREE.InstancedMesh(barGeo, barMat, LOOK.bars.zs.length);
  bars.name = 'v3-bars';
  const dummy = new THREE.Object3D();
  LOOK.bars.zs.forEach((z, i) => {
    dummy.position.set(-20, LOOK.bars.y, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    bars.setMatrixAt(i, dummy.matrix);
  });
  bars.instanceMatrix.needsUpdate = true;
  root.add(bars);

  // ---------- 工位光锥与地面光池（InstancedMesh，随 /api/v2/line 摆放） ----------
  const coneTex = makeConeTexture();
  const poolTex = makePoolTexture();
  ownedTex.push(coneTex, poolTex);

  const coneGeo = new THREE.CylinderGeometry(LOOK.cone.topRadius, 1, 1, 32, 1, true);
  ownedGeos.push(coneGeo);
  const coneMat = new THREE.MeshBasicMaterial({
    color: LOOK.cone.color,
    map: coneTex,
    transparent: true,
    opacity: LOOK.cone.opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  ownedMats.push(coneMat);
  const cones = new THREE.InstancedMesh(coneGeo, coneMat, CAPACITY);
  cones.name = 'v3-cones';
  cones.frustumCulled = false;
  cones.count = 0;
  root.add(cones);

  const poolGeo = new THREE.PlaneGeometry(2, 2);
  poolGeo.rotateX(-Math.PI / 2);
  ownedGeos.push(poolGeo);
  const poolMat = new THREE.MeshBasicMaterial({
    color: LOOK.pool.color,
    map: poolTex,
    transparent: true,
    opacity: LOOK.pool.opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  ownedMats.push(poolMat);
  const pools = new THREE.InstancedMesh(poolGeo, poolMat, CAPACITY);
  pools.name = 'v3-pools';
  pools.frustumCulled = false;
  pools.count = 0;
  root.add(pools);

  // ---------- 灯光 ----------
  const hemi = new THREE.HemisphereLight(LOOK.hemi.sky, LOOK.hemi.ground, LOOK.hemi.intensity);
  root.add(hemi);

  const key = new THREE.DirectionalLight(LOOK.key.color, LOOK.key.intensity);
  key.position.set(...LOOK.key.position);
  key.target.position.set(...LOOK.key.target);
  key.castShadow = true;
  key.shadow.mapSize.set(LOOK.key.shadow.mapSize, LOOK.key.shadow.mapSize);
  const sc = key.shadow.camera;
  sc.left = LOOK.key.shadow.left;
  sc.right = LOOK.key.shadow.right;
  sc.top = LOOK.key.shadow.top;
  sc.bottom = LOOK.key.shadow.bottom;
  sc.near = LOOK.key.shadow.near;
  sc.far = LOOK.key.shadow.far;
  sc.updateProjectionMatrix();
  key.shadow.bias = LOOK.key.shadow.bias;
  key.shadow.normalBias = LOOK.key.shadow.normalBias;
  root.add(key);
  root.add(key.target);

  const rim = new THREE.DirectionalLight(LOOK.rim.color, LOOK.rim.intensity);
  rim.position.set(...LOOK.rim.position);
  rim.target.position.set(...LOOK.rim.target);
  root.add(rim);
  root.add(rim.target);

  const warm = new THREE.DirectionalLight(LOOK.warm.color, LOOK.warm.intensity);
  warm.position.set(...LOOK.warm.position);
  warm.target.position.set(...LOOK.warm.target);
  root.add(warm);
  root.add(warm.target);

  const spots: THREE.SpotLight[] = [];
  for (let i = 0; i < LOOK.spots.count; i += 1) {
    const sp = new THREE.SpotLight(
      LOOK.spots.color,
      LOOK.spots.intensity,
      LOOK.spots.distance,
      LOOK.spots.angle,
      LOOK.spots.penumbra,
      LOOK.spots.decay,
    );
    sp.position.set(-20, LOOK.spots.positionY, LOOK.spots.positionZ);
    sp.target.position.set(-20, 0.8, 0);
    root.add(sp);
    root.add(sp.target);
    spots.push(sp);
  }

  // ---------- 工位摆放 ----------
  let lastSignature = '';
  const setStations = (stations: StageStation[]) => {
    const sig = stations
      .map((s) => `${s.x.toFixed(2)},${s.z.toFixed(2)},${s.width.toFixed(2)}`)
      .join('|');
    if (sig === lastSignature) return;
    lastSignature = sig;

    const n = Math.min(stations.length, CAPACITY);
    cones.count = n;
    pools.count = n;
    for (let i = 0; i < n; i += 1) {
      const s = stations[i];
      const coneScale = s.width * LOOK.cone.bottomRadiusAtWidth;
      dummy.position.set(s.x, LOOK.cone.height / 2 + 0.12, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(coneScale, LOOK.cone.height, coneScale);
      dummy.updateMatrix();
      cones.setMatrixAt(i, dummy.matrix);

      const poolScale = s.width * LOOK.pool.radiusAtWidth;
      dummy.position.set(s.x, 0.045, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(poolScale, 1, poolScale);
      dummy.updateMatrix();
      pools.setMatrixAt(i, dummy.matrix);
    }
    cones.instanceMatrix.needsUpdate = true;
    pools.instanceMatrix.needsUpdate = true;

    // 聚光均摊到产线上：每盏照一段，没有工位时回到默认位
    spots.forEach((sp, i) => {
      const st =
        stations.length > 0
          ? stations[Math.round((i * (stations.length - 1)) / Math.max(1, spots.length - 1))]
          : { x: -20 + i * 8, z: 0, width: 4 };
      sp.position.set(st.x, LOOK.spots.positionY, st.z + LOOK.spots.positionZ);
      sp.target.position.set(st.x, 0.8, st.z);
      sp.target.updateMatrixWorld();
    });
  };
  setStations([]);

  return {
    shadowLights: [key],
    fog,
    setStations,
    update: () => {
      // B1 舞台光影为静态；后续批次的流光 / 脉冲在此接入
    },
    describe: () => ({
      background: LOOK.background,
      fog: { type: 'FogExp2', density: fog.density, color: `#${fog.color.getHexString()}` },
      lights: {
        hemi: LOOK.hemi.intensity,
        key: { intensity: key.intensity, shadow: key.castShadow },
        rim: rim.intensity,
        warm: warm.intensity,
        spots: spots.length,
      },
      bars: LOOK.bars.zs.length,
      stationsPlaced: cones.count,
      cones: { height: LOOK.cone.height, opacity: LOOK.cone.opacity },
      pools: { opacity: LOOK.pool.opacity },
    }),
    dispose: () => {
      root.removeFromParent();
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh || (obj as THREE.Points).isPoints) {
          mesh.geometry?.dispose();
        }
      });
      for (const g of ownedGeos) g.dispose();
      for (const m of ownedMats) m.dispose();
      for (const t of ownedTex) t.dispose();
      bars.dispose();
      cones.dispose();
      pools.dispose();
      if (scene.fog === fog) scene.fog = null;
      if (scene.background === bg) scene.background = null;
    },
  };
}
