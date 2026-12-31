/**
 * V3 后处理管线（docs/spec_v3_visual.md §6）：
 * RenderPass → Bloom → OutputPass(ACES) → Grade（暗角 / 对比 / 冷调）→ SMAA。
 *
 * 硬约束与 V1 `postfx.ts` 相同（每条都是踩过的坑）：
 *  1. OutputPass 必须收尾色调映射与色彩空间，否则整屏发灰；
 *  2. SMAA 放在最后（对 LDR 边缘做检测）；
 *  3. draw call 统计计入全部 pass。
 * Grade 是自写 ShaderPass（three 自带 examples 的 ShaderPass，不新增依赖），
 * 放在 OutputPass 之后、SMAA 之前：在已色调映射的 LDR 图上做暗角与轻调色。
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { LOOK } from './sceneLook';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uVignette: { value: LOOK.grade.vignette },
    uContrast: { value: LOOK.grade.contrast },
    uTint: { value: new THREE.Vector3(...LOOK.grade.tint) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uContrast;
    uniform vec3 uTint;
    varying vec2 vUv;
    void main() {
      vec4 src = texture2D(tDiffuse, vUv);
      vec3 col = src.rgb * uTint;
      col = (col - 0.5) * uContrast + 0.5;
      // 暗角：中心 (0,0) → 1，四角压到 (1 - uVignette)
      vec2 d = vUv - 0.5;
      float vig = smoothstep(0.95, 0.32, length(d));
      col *= mix(1.0 - uVignette, 1.0, vig);
      gl_FragColor = vec4(max(col, 0.0), src.a);
    }
  `,
};

export interface PostFxV3 {
  render: () => void;
  setSize: (width: number, height: number) => void;
  dispose: () => void;
  describe: () => {
    passes: string[];
    exposure: number;
    toneMapping: number;
    bloom: { strength: number; radius: number; threshold: number };
    grade: { vignette: number; contrast: number; tint: number[] };
    fog: { type: string; density: number; color: string } | null;
  };
}

export function createPostFx(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
): PostFxV3 {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    samples: 0,
  });

  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  composer.setSize(width, height);

  const renderPass = new RenderPass(scene, camera);
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    LOOK.bloom.strength,
    LOOK.bloom.radius,
    LOOK.bloom.threshold,
  );
  const output = new OutputPass();
  const grade = new ShaderPass(GradeShader);
  const smaa = new SMAAPass(width, height);

  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(output);
  composer.addPass(grade);
  composer.addPass(smaa);

  // 实例身份映射（constructor.name 会被 Vite 预打包改写，见 V1 postfx.ts 注释）
  const LABELS = new Map<object, string>([
    [renderPass, 'RenderPass'],
    [bloom, 'UnrealBloomPass'],
    [output, 'OutputPass'],
    [grade, 'GradePass'],
    [smaa, 'SMAAPass'],
  ]);

  return {
    render: () => composer.render(),
    setSize: (w, h) => {
      composer.setSize(w, h);
      bloom.setSize(w, h);
      smaa.setSize(w, h);
      grade.setSize(w, h);
    },
    dispose: () => {
      composer.dispose();
      bloom.dispose();
      smaa.dispose();
      grade.dispose();
      target.dispose();
    },
    describe: () => {
      const fog = scene.fog;
      return {
        passes: composer.passes.map((pass) => LABELS.get(pass) ?? pass.constructor.name),
        exposure: renderer.toneMappingExposure,
        toneMapping: renderer.toneMapping,
        bloom: {
          strength: bloom.strength,
          radius: bloom.radius,
          threshold: bloom.threshold,
        },
        grade: {
          vignette: LOOK.grade.vignette,
          contrast: LOOK.grade.contrast,
          tint: [...LOOK.grade.tint],
        },
        fog:
          fog instanceof THREE.FogExp2
            ? { type: 'FogExp2', density: fog.density, color: `#${fog.color.getHexString()}` }
            : fog instanceof THREE.Fog
              ? { type: 'Fog', density: 0, color: `#${fog.color.getHexString()}` }
              : null,
      };
    },
  };
}
