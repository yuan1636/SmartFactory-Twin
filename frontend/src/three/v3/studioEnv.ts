/**
 * V3 棚拍环境反射（docs/spec_v3_visual.md §2.1）。
 *
 * 与 V1/V2 的 `environment.ts` 区别：那是"深青灰车间"，本规格要深色舞台——
 * 环境源改为近黑房间 + 冷白顶部长条灯 + 冷青侧板 + 右前低位暖橙小面。
 * PMREM 仍只烘一次（约 5~10 ms），运行时不增加 draw call；不引入任何 HDR 文件。
 *
 * 注意：环境源里一律 MeshBasicMaterial（PMREM 渲染时没有灯），颜色即亮度，
 * 需要高光的灯条用 setRGB 给到 > 1 的线性 HDR 值。
 */

import * as THREE from 'three';
import { LOOK } from './sceneLook';

export interface StudioEnvironment {
  texture: THREE.Texture;
  dispose: () => void;
}

const ROOM = { x: 120, y: 40, z: 90 };

function buildStudioScene(): THREE.Scene {
  const scene = new THREE.Scene();

  // 暗室壳体：颜色即"墙的亮度"，比场景背景略亮一档才会在金属上留下暗部反射
  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(ROOM.x, ROOM.y, ROOM.z),
    new THREE.MeshBasicMaterial({ color: 0x131c28, side: THREE.BackSide }),
  );
  shell.position.y = ROOM.y / 2;
  scene.add(shell);

  // 地面：比墙亮一点，模拟地坪对顶灯的反弹
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.x, ROOM.z),
    new THREE.MeshBasicMaterial({ color: 0x1a2432 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.1;
  scene.add(floor);

  // 顶部长条灯：与 LOOK.bars 的 z 位置一致，金属上的反射会落在同一组水平长条
  const barGeo = new THREE.BoxGeometry(LOOK.bars.length, 0.5, 1.8);
  const barMat = new THREE.MeshBasicMaterial();
  barMat.color.setRGB(LOOK.bars.colorRGB[0] * 2.6, LOOK.bars.colorRGB[1] * 2.6, LOOK.bars.colorRGB[2] * 2.6);
  for (const z of LOOK.bars.zs) {
    const bar = new THREE.Mesh(barGeo, barMat);
    bar.position.set(-20, ROOM.y - 5, z * 2.0);
    scene.add(bar);
  }

  // 两侧冷青柔光板：给金属侧面一点方向性反射
  const sideGeo = new THREE.PlaneGeometry(LOOK.bars.length * 1.3, 6);
  const sideMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  sideMat.color.setRGB(0.5, 1.0, 1.7);
  for (const z of [-ROOM.z / 2 + 1, ROOM.z / 2 - 1]) {
    const side = new THREE.Mesh(sideGeo, sideMat);
    side.position.set(-20, 12, z);
    scene.add(side);
  }

  // 右前低位暖橙小面：只在暖色点缀方向提供一块小面积反射（冷暖对撞来源之一）
  const warm = new THREE.Mesh(new THREE.PlaneGeometry(5, 3), new THREE.MeshBasicMaterial());
  (warm.material as THREE.MeshBasicMaterial).color.setRGB(2.4, 0.9, 0.32);
  warm.position.set(18, 3.5, 26);
  warm.lookAt(-20, 1.5, 0);
  scene.add(warm);

  // 远端一块冷青背光墙：轮廓光方向的反射来源
  const back = new THREE.Mesh(new THREE.PlaneGeometry(22, 8), new THREE.MeshBasicMaterial());
  (back.material as THREE.MeshBasicMaterial).color.setRGB(0.12, 0.55, 0.9);
  back.position.set(-20, 6, -ROOM.z / 2 + 2);
  scene.add(back);

  return scene;
}

export function applyStudioEnvironment(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  intensity: number,
): StudioEnvironment {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = buildStudioScene();
  const target = pmrem.fromScene(envScene, 0.04);

  scene.environment = target.texture;
  scene.environmentIntensity = intensity;

  envScene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[];
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat.dispose();
  });
  pmrem.dispose();

  return {
    texture: target.texture,
    dispose: () => {
      if (scene.environment === target.texture) scene.environment = null;
      target.dispose();
    },
  };
}
