/* ============================================================
   ITER 3D 场景工厂（Three.js r171）
   单位：米；Y 轴向上；环向角 φ 约定 (R cosφ, y, R sinφ)。
   一套几何构建器，两种档位：
     tier='hero'  轻量主视觉：等离子体 + TF/CS/PF + 杜瓦线框 + 星尘
     tier='lab'   完整解剖台：全图层、80° 预构建剖切、分解、磁场模式
   科普示意模型，非工程 CAD。
   ============================================================ */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CORE, CUT, PRESETS, HOTSPOTS } from './iter-data.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/* ---------------- 数学与几何小工具 ---------------- */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapAngle = (a) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};
const inCut = (phi, margin = 0) => Math.abs(wrapAngle(phi - CUT.center)) < CUT.half + margin;

function dPoint(R0, a, kappa, delta, theta) {
  const s = Math.asin(clamp(delta, -1, 1));
  return [
    R0 + a * Math.cos(theta + s * Math.sin(theta)),
    kappa * a * Math.sin(theta),
  ];
}

function dNormal(R0, a, kappa, delta, theta) {
  const e = 1e-3;
  const p1 = dPoint(R0, a, kappa, delta, theta - e);
  const p2 = dPoint(R0, a, kappa, delta, theta + e);
  const dr = p2[0] - p1[0];
  const dz = p2[1] - p1[1];
  const l = Math.hypot(dr, dz) || 1;
  return [dz / l, -dr / l];
}

/* 网格曲面：u 方向 nu 段，v 方向 nv 段；法线 = ∂v × ∂u（flip 反转）。
   wrapU / wrapV 为 true 时首尾共用顶点，避免接缝法线断裂。 */
function gridSurface(nu, nv, fn, opts = {}) {
  const { wrapU = false, wrapV = false, flip = false } = opts;
  const cols = wrapU ? nu : nu + 1;
  const rows = wrapV ? nv : nv + 1;
  const pos = new Float32Array(cols * rows * 3);
  const uv = new Float32Array(cols * rows * 2);
  for (let i = 0; i < cols; i++) {
    const u = i / nu;
    for (let j = 0; j < rows; j++) {
      const v = j / nv;
      const p = fn(u, v);
      const k = i * rows + j;
      pos[k * 3] = p[0];
      pos[k * 3 + 1] = p[1];
      pos[k * 3 + 2] = p[2];
      uv[k * 2] = u;
      uv[k * 2 + 1] = v;
    }
  }
  const idx = [];
  for (let i = 0; i < nu; i++) {
    const i2 = wrapU ? (i + 1) % cols : i + 1;
    for (let j = 0; j < nv; j++) {
      const j2 = wrapV ? (j + 1) % rows : j + 1;
      const a = i * rows + j;
      const b = i2 * rows + j;
      const c = i * rows + j2;
      const d = i2 * rows + j2;
      if (!flip) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function mergeSafe(parts) {
  const g = mergeGeometries(parts, false);
  if (!g) throw new Error('ITER scene: mergeGeometries failed');
  return g;
}

/* D 形截面沿环向扫掠；phi 方向为 u，极向 θ 为 v，法线 = θ × φ 朝外 */
function sweepD(profileFn, thetaSegs, phiStart, phiEnd, phiSegs, full, flip = false) {
  return gridSurface(phiSegs, thetaSegs, (u, v) => {
    const phi = full ? phiStart + TAU * u : phiStart + (phiEnd - phiStart) * u;
    const [R, Z] = profileFn(TAU * v);
    return [R * Math.cos(phi), Z, R * Math.sin(phi)];
  }, { wrapU: full, wrapV: true, flip });
}

/* 圆筒带状实体（真空室之外的杜瓦筒体、底板、顶盖） */
function arcBandGeometry(rIn, rOut, y0, y1, a0, a1, full, segs = 84) {
  const span = a1 - a0;
  const wall = (r, flip) => gridSurface(segs, 1, (u, v) => {
    const a = a0 + span * u;
    const y = y0 + (y1 - y0) * v;
    return [r * Math.cos(a), y, r * Math.sin(a)];
  }, { wrapU: full, flip });

  const plate = (y, flip) => gridSurface(segs, 1, (u, v) => {
    const a = a0 + span * u;
    const r = rIn + (rOut - rIn) * v;
    return [r * Math.cos(a), y, r * Math.sin(a)];
  }, { wrapU: full, flip });

  const parts = [wall(rOut, false), wall(rIn, true), plate(y1, true), plate(y0, false)];

  if (!full) {
    const cap = (a, flip) => gridSurface(1, 1, (u, v) => {
      const r = rIn + (rOut - rIn) * u;
      const y = y0 + (y1 - y0) * v;
      return [r * Math.cos(a), y, r * Math.sin(a)];
    }, { flip });
    parts.push(cap(a0, false), cap(a1, true));
  }
  return mergeSafe(parts);
}

/* ---------------- 关键几何参数 ---------------- */

const VESSEL_IN = (t) => dPoint(6.3, 2.85, 1.72, 0.38, t);
const VESSEL_OUT = (t) => dPoint(6.3, 3.4, 1.675, 0.36, t);
const BLANKET_PROFILE = { R0: 6.2, a: 2.29, kappa: 1.82, delta: 0.45 };
const TF_PROFILE = { R0: 7.3, a: 4.1, kappa: 2.073, delta: 0.5 };
const PF_COILS = [
  { R: 3.9, y: 8.05, tube: 0.42 },
  { R: 8.3, y: 6.65, tube: 0.40 },
  { R: 12.1, y: 2.9, tube: 0.40 },
  { R: 12.1, y: -2.2, tube: 0.40 },
  { R: 8.4, y: -6.65, tube: 0.40 },
  { R: 4.4, y: -8.05, tube: 0.42 },
];

/* ---------------- 程序化纹理 ---------------- */

function makeBrushedTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    let streak = 0.5 + (Math.random() - 0.5) * 0.3;
    for (let x = 0; x < size; x++) {
      streak = clamp(streak + (Math.random() - 0.5) * 0.055, 0.16, 0.84);
      const v = clamp(0.6 + streak * 0.26 + (Math.random() - 0.5) * 0.05, 0, 1);
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.round(v * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makePanelTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 176 + Math.round((Math.random() - 0.5) * 26);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const cells = 8;
  const step = size / cells;
  for (let k = 0; k <= cells; k++) {
    const p = Math.round(k * step) + 0.5;
    ctx.strokeStyle = 'rgba(52,58,70,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, p); ctx.lineTo(size, p);
    ctx.moveTo(p, 0); ctx.lineTo(p, size);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, p + 2); ctx.lineTo(size, p + 2);
    ctx.moveTo(p + 2, 0); ctx.lineTo(p + 2, size);
    ctx.stroke();
  }
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      ctx.strokeStyle = 'rgba(84,92,104,0.55)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(cx * step + 4.5, cy * step + 4.5, step - 9, step - 9);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/* ---------------- 材质 ---------------- */

function makeMaterials() {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const brushed = makeBrushedTexture();
  const panels = makePanelTexture();
  const rep = (tex, x, y) => {
    const t = tex.clone();
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(x, y);
    t.needsUpdate = true;
    return t;
  };
  return {
    plasmaTime: { value: 0.6 },
    steel: std({ color: 0x8ea0b6, metalness: 0.86, roughness: 0.36, roughnessMap: rep(brushed, 2, 1) }),
    steelDark: std({ color: 0x3f4e62, metalness: 0.84, roughness: 0.46, side: THREE.DoubleSide }),
    vessel: std({
      color: 0x9aadc0, metalness: 0.9, roughness: 0.32, side: THREE.DoubleSide,
      roughnessMap: rep(panels, 2, 3), bumpMap: rep(panels, 2, 3), bumpScale: 0.06,
    }),
    blanket: std({ color: 0xffffff, metalness: 0.78, roughness: 0.44, roughnessMap: rep(brushed, 1, 2) }),
    blanketPad: std({ color: 0xffffff, metalness: 0.68, roughness: 0.34, roughnessMap: rep(panels, 1, 1) }),
    backing: std({ color: 0x4b443a, metalness: 0.74, roughness: 0.52, side: THREE.DoubleSide }),
    divertor: std({ color: 0xffffff, metalness: 0.82, roughness: 0.36 }),
    divertorBody: std({ color: 0x5b6674, metalness: 0.82, roughness: 0.46, roughnessMap: rep(brushed, 2, 1) }),
    tf: std({
      color: 0x1a628f, metalness: 0.8, roughness: 0.28, emissive: 0x082b45, emissiveIntensity: 0.45,
      roughnessMap: rep(brushed, 3, 2),
    }),
    tfInner: std({ color: 0x0f3a5c, metalness: 0.82, roughness: 0.4, roughnessMap: rep(brushed, 3, 2) }),
    pf: std({ color: 0x1b6491, metalness: 0.82, roughness: 0.28, emissive: 0x09324f, emissiveIntensity: 0.5 }),
    cs: std({
      color: 0x1b7da9, metalness: 0.8, roughness: 0.26, emissive: 0x0a3a55, emissiveIntensity: 0.5,
      roughnessMap: rep(brushed, 2, 3),
    }),
    cc: std({ color: 0x2497b6, metalness: 0.75, roughness: 0.3, emissive: 0x0a465a, emissiveIntensity: 0.8 }),
    portPlug: std({ color: 0x6f8298, metalness: 0.85, roughness: 0.4 }),
    coilGlow: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.07, 0.5, 0.98) }),
    cryoShell: std({
      color: 0x8db3da, metalness: 0.9, roughness: 0.16, transparent: true, opacity: 0.078,
      depthWrite: false, side: THREE.DoubleSide,
    }),
    cryoPlate: std({
      color: 0x7d9ec4, metalness: 0.86, roughness: 0.28, transparent: true, opacity: 0.115,
      depthWrite: false, side: THREE.DoubleSide,
    }),
    cryoRib: std({ color: 0x6e87a5, metalness: 0.82, roughness: 0.36 }),
    cryoGlow: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.34, 0.62) }),
  };
}

/* ---------------- 等离子体着色器 ---------------- */

const PLASMA_VERT = /* glsl */`
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPosW = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PLASMA_FRAG = /* glsl */`
  uniform float uTime;
  uniform float uBrightness;
  uniform float uAlpha;
  uniform vec3 uCore;
  uniform vec3 uMid;
  uniform vec3 uEdge;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  float hash13(vec3 p3) {
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i);
    float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
    return mix(
      mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
      mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
      f.z
    );
  }
  float fbm(vec3 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += a * vnoise(p);
      p = p * 2.03 + vec3(7.3, 3.1, 5.7);
      a *= 0.5;
    }
    return s;
  }
  void main() {
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(cameraPosition - vPosW);
    float ndv = abs(dot(N, V));

    vec3 q = vec3(vUv.x * 13.0 + uTime * 0.10, vUv.y * 4.0 - uTime * 0.06, uTime * 0.17);
    float n1 = fbm(q);
    float n2 = fbm(q * 2.3 + vec3(0.0, n1 * 1.5, 1.3));
    float heat = smoothstep(0.22, 0.88, n1 * 0.62 + n2 * 0.55);
    float lanes = smoothstep(0.42, 0.86, fbm(vec3(vUv.x * 26.0 + vUv.y * 5.0 + uTime * 0.17, vUv.y * 11.0 - uTime * 0.05, 2.7)));
    float ridge = pow(clamp(1.0 - abs(2.0 * fbm(vec3(vUv.x * 34.0 - uTime * 0.12, vUv.y * 16.0 + uTime * 0.04, 6.1)) - 1.0), 0.0, 1.0), 3.0);

    vec3 base = mix(uEdge, uMid, smoothstep(0.05, 0.80, ndv * 0.55 + heat * 0.55));
    base = mix(base, uCore, smoothstep(0.52, 0.95, ndv * 0.55 + heat * 0.52));

    float alpha = clamp(0.20 + ndv * 0.34 + lanes * 0.20 + ridge * 0.10, 0.0, 0.86) * uAlpha;
    vec3 col = base * (0.52 + heat * 0.55 + lanes * 0.35 + ridge * 0.32) * uBrightness;
    gl_FragColor = vec4(col, alpha);
  }
`;

function makePlasmaMaterial(timeU, spec, alphaScale = 1) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeU,
      uBrightness: { value: spec.brightness },
      uAlpha: { value: alphaScale },
      uCore: { value: new THREE.Vector3(...spec.core) },
      uMid: { value: new THREE.Vector3(...spec.mid) },
      uEdge: { value: new THREE.Vector3(...spec.edge) },
    },
    vertexShader: PLASMA_VERT,
    fragmentShader: PLASMA_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
}

function buildPlasma(mats, low = false) {
  const group = new THREE.Group();
  group.name = 'plasma';

  const mk = (a, spec, tSeg, pSeg, alphaScale = 1, order = 3) => {
    const g = sweepD((t) => dPoint(CORE.R0, a, CORE.kappa, CORE.delta, t), tSeg, 0, TAU, pSeg, true);
    const m = new THREE.Mesh(g, makePlasmaMaterial(mats.plasmaTime, spec, alphaScale));
    m.renderOrder = order;
    return m;
  };

  const core = mk(CORE.a * 0.82, {
    brightness: 0.8,
    core: [0.95, 0.54, 0.22],
    mid: [0.45, 0.13, 0.022],
    edge: [0.18, 0.018, 0.05],
  }, low ? 36 : 56, low ? 120 : 184);

  const outer = mk(CORE.a + 0.05, {
    brightness: 0.8,
    core: [0.85, 0.45, 0.16],
    mid: [0.42, 0.085, 0.012],
    edge: [0.11, 0.008, 0.045],
  }, low ? 44 : 68, low ? 140 : 220);

  const halo = mk(CORE.a + 0.085, {
    brightness: 0.42,
    core: [0.82, 0.36, 0.12],
    mid: [0.36, 0.06, 0.012],
    edge: [0.12, 0.01, 0.06],
  }, low ? 40 : 60, low ? 120 : 200, 0.45, 2);

  group.add(halo, core, outer);
  return group;
}

/* ---------------- 磁体 ---------------- */

function dShapePoints(profile, offset, n = 96) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * TAU;
    const [R, Z] = dPoint(profile.R0, profile.a, profile.kappa, profile.delta, t);
    const [nr, nz] = dNormal(profile.R0, profile.a, profile.kappa, profile.delta, t);
    pts.push(new THREE.Vector2(R + nr * offset, Z + nz * offset));
  }
  return pts;
}

function dBandExtrude(profile, offOuter, offInner, depth) {
  const outer = dShapePoints(profile, offOuter);
  const inner = dShapePoints(profile, offInner).reverse();
  const shape = new THREE.Shape(outer);
  shape.holes.push(new THREE.Path(inner));
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, steps: 1, curveSegments: 1 });
  g.translate(0, 0, -depth / 2);
  return g;
}

function buildTFGroup(mats, cut) {
  const group = new THREE.Group();
  const caseGeo = dBandExtrude(TF_PROFILE, 0, -0.56, 0.62);
  const packGeo = dBandExtrude(TF_PROFILE, -0.16, -0.40, 0.68);
  const stripeGeo = dBandExtrude(TF_PROFILE, -0.255, -0.305, 0.72);

  // 重力支撑：内腿底部短墩 + 外腿底部长墩，落点跟随 D 形底部曲线
  const footGeo = mergeSafe([
    (() => { const g = new THREE.BoxGeometry(1.05, 0.70, 1.02); g.translate(5.5, -8.78, 0); return g; })(),
    (() => { const g = new THREE.BoxGeometry(0.92, 1.50, 0.98); g.translate(7.45, -8.42, 0); return g; })(),
    (() => { const g = new THREE.BoxGeometry(1.38, 0.16, 1.20); g.translate(5.5, -9.22, 0); return g; })(),
    (() => { const g = new THREE.BoxGeometry(1.22, 0.16, 1.15); g.translate(7.45, -9.22, 0); return g; })(),
    (() => { const g = new THREE.BoxGeometry(1.9, 0.14, 0.86); g.translate(6.45, -9.14, 0); return g; })(),
  ]);

  // 线圈侧面的夹具 / 键块
  const clampParts = [];
  for (const [x, y, w, h] of [[10.85, 2.35, 0.62, 0.30], [10.85, -2.35, 0.62, 0.30], [8.95, 5.95, 0.58, 0.30], [8.95, -5.95, 0.58, 0.30]]) {
    const g = new THREE.BoxGeometry(w, h, 0.88);
    g.translate(x, y, 0);
    clampParts.push(g);
  }
  const clampGeo = mergeSafe(clampParts);

  for (let k = 0; k < 18; k++) {
    const angle = CUT.center + (k * TAU) / 18;
    if (cut && Math.abs(wrapAngle(angle - CUT.center)) < 30 * DEG) continue;
    const coil = new THREE.Group();
    coil.add(
      new THREE.Mesh(caseGeo, mats.tf),
      new THREE.Mesh(packGeo, mats.tfInner),
      new THREE.Mesh(stripeGeo, mats.coilGlow),
      new THREE.Mesh(footGeo, mats.steelDark),
      new THREE.Mesh(clampGeo, mats.steelDark)
    );
    coil.rotation.y = -angle;
    group.add(coil);
  }
  return group;
}

function buildCSGroup(mats) {
  const group = new THREE.Group();
  const modH = 1.82;
  const gap = 0.32;
  const total = 6 * modH + 5 * gap;
  const modGeo = new THREE.CylinderGeometry(1.9, 1.9, modH, 56);
  const ringGeo = new THREE.TorusGeometry(1.93, 0.05, 8, 64);
  ringGeo.rotateX(Math.PI / 2);
  const bandGeo = new THREE.TorusGeometry(1.916, 0.026, 6, 64);
  bandGeo.rotateX(Math.PI / 2);
  const collarGeo = new THREE.CylinderGeometry(1.985, 1.985, 0.13, 56);
  for (let i = 0; i < 6; i++) {
    const y = -total / 2 + modH / 2 + i * (modH + gap);
    const m = new THREE.Mesh(modGeo, mats.cs);
    m.position.y = y;
    group.add(m);
    for (const dy of [-0.5, 0, 0.5]) {
      const band = new THREE.Mesh(bandGeo, mats.steelDark);
      band.position.y = y + dy;
      group.add(band);
    }
    for (const s of [-1, 1]) {
      const collar = new THREE.Mesh(collarGeo, mats.steelDark);
      collar.position.y = y + s * (modH / 2 - 0.065);
      group.add(collar);
      const r = new THREE.Mesh(ringGeo, mats.coilGlow);
      r.position.y = y + s * (modH / 2 - 0.22);
      group.add(r);
    }
  }
  // 竖向拉杆：4 根主梁 + 4 根内侧拉条
  const beamGeo = new THREE.BoxGeometry(0.26, 17.0, 0.26);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const b = new THREE.Mesh(beamGeo, mats.steel);
    b.position.set(2.34 * Math.cos(a), 0, 2.34 * Math.sin(a));
    group.add(b);
  }
  const tieGeo = new THREE.BoxGeometry(0.10, 17.0, 0.26);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const b = new THREE.Mesh(tieGeo, mats.steelDark);
    b.position.set(2.07 * Math.cos(a), 0, 2.07 * Math.sin(a));
    b.rotation.y = -a;
    group.add(b);
  }
  // 上下预紧压板、十字梁与轴心压头
  const plateGeo = new THREE.CylinderGeometry(2.62, 2.62, 0.46, 56);
  const spiderGeo = new THREE.BoxGeometry(5.5, 0.20, 0.36);
  const hubGeo = new THREE.CylinderGeometry(0.92, 1.02, 0.42, 40);
  const rimGeo = new THREE.TorusGeometry(2.64, 0.07, 8, 72);
  rimGeo.rotateX(Math.PI / 2);
  for (const s of [-1, 1]) {
    const p = new THREE.Mesh(plateGeo, mats.steel);
    p.position.y = s * 8.55;
    group.add(p);
    for (let j = 0; j < 2; j++) {
      const sp = new THREE.Mesh(spiderGeo, mats.steelDark);
      sp.position.y = s * 8.92;
      sp.rotation.y = (j * Math.PI) / 2;
      group.add(sp);
    }
    const hub = new THREE.Mesh(hubGeo, mats.steelDark);
    hub.position.y = s * 9.08;
    group.add(hub);
    const rim = new THREE.Mesh(rimGeo, mats.coilGlow);
    rim.position.y = s * 8.82;
    group.add(rim);
  }
  return group;
}

function buildPFGroup(mats, cut) {
  const group = new THREE.Group();
  const span = cut ? TAU - 2 * CUT.half : TAU;
  const start = cut ? CUT.center + CUT.half : 0;
  for (const coil of PF_COILS) {
    const g = new THREE.TorusGeometry(coil.R, coil.tube, 16, cut ? 132 : 180, span);
    g.rotateX(Math.PI / 2);
    const m = new THREE.Mesh(g, mats.pf);
    m.position.y = coil.y;
    if (cut) m.rotation.y = -start;
    group.add(m);

    // 沿环向分布的超导接头卡箍
    const parts = [];
    const NB = 20;
    const bandBase = new THREE.TorusGeometry(coil.R, coil.tube * 1.045, 10, 5, 0.055);
    bandBase.rotateX(Math.PI / 2);
    for (let k = 0; k < NB; k++) {
      const local = ((k + 0.5) / NB) * TAU;
      if (local > span - 0.02) continue;
      const band = bandBase.clone();
      band.rotateY(-local);
      parts.push(band);
    }
    bandBase.dispose();
    if (parts.length) {
      const bands = new THREE.Mesh(mergeSafe(parts), mats.steelDark);
      bands.position.y = coil.y;
      bands.rotation.y = -start;
      group.add(bands);
    }
  }
  return group;
}

function arcHitsCut(start, span, margin = 0.08) {
  for (let k = 0; k <= 4; k++) {
    if (inCut(start + (span * k) / 4, margin)) return true;
  }
  return false;
}

function buildCCGroup(mats, cut) {
  const group = new THREE.Group();
  const R = 11.86;
  const span = 50 * DEG;
  const levels = [5.5, 0, -5.5];
  for (const y of levels) {
    for (let k = 0; k < 6; k++) {
      const start = (k * TAU) / 6 - span / 2;
      if (cut && arcHitsCut(start, span)) continue;
      const g = new THREE.TorusGeometry(R, 0.105, 10, 30, span);
      g.rotateX(Math.PI / 2);
      const m = new THREE.Mesh(g, mats.cc);
      m.position.y = y;
      m.rotation.y = -start;
      group.add(m);

      // 弧段中点的支撑卡箍
      const mid = start + span / 2;
      const clamp = new THREE.Mesh(new THREE.TorusGeometry(R, 0.14, 8, 10, 0.05), mats.steelDark);
      clamp.geometry.rotateX(Math.PI / 2);
      clamp.geometry.rotateY(-(mid - 0.025));
      clamp.position.y = y;
      clamp.rotation.y = 0;
      group.add(clamp);
    }
  }
  return group;
}

function buildMagnet(mats, cut) {
  const g = new THREE.Group();
  g.add(buildTFGroup(mats, cut), buildCSGroup(mats), buildPFGroup(mats, cut), buildCCGroup(mats, cut));
  return g;
}

/* ---------------- 包层与偏滤器 ---------------- */

function tileGeometry(thetaC, thetaHalf, phiHalf, thickness, radialOffset = 0) {
  const P = BLANKET_PROFILE;
  const pt = (theta, off) => {
    const [R, Z] = dPoint(P.R0, P.a, P.kappa, P.delta, theta);
    const [nr, nz] = dNormal(P.R0, P.a, P.kappa, P.delta, theta);
    return [R + nr * off, Z + nz * off];
  };
  const surf = (off, flip) => gridSurface(2, 2, (u, v) => {
    const theta = thetaC - thetaHalf + 2 * thetaHalf * v;
    const phi = -phiHalf + 2 * phiHalf * u;
    const [R, Z] = pt(theta, off);
    return [R * Math.cos(phi), Z, R * Math.sin(phi)];
  }, { flip });
  return mergeSafe([
    surf(radialOffset + thickness / 2, false),
    surf(radialOffset - thickness / 2, true),
  ]);
}

function frac(x) {
  return x - Math.floor(x);
}

function buildBlanket(mats) {
  const rows = 11;
  const cols = 40;
  const thetaStep = TAU / rows;
  const phiStep = TAU / cols;
  const full = new THREE.Group();
  const cut = new THREE.Group();
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  const anglesFull = [];
  const anglesCut = [];
  for (let c = 0; c < cols; c++) {
    const phi = CUT.center + c * phiStep;
    anglesFull.push(phi);
    if (Math.abs(wrapAngle(phi - CUT.center)) >= CUT.half) anglesCut.push(phi);
  }

  for (let r = 0; r < rows; r++) {
    const thetaC = (r + 0.5) * thetaStep;
    const bodyGeo = tileGeometry(thetaC, thetaStep * 0.5 * 0.90, phiStep * 0.5 * 0.90, 0.30);
    const padGeo = tileGeometry(thetaC, thetaStep * 0.5 * 0.68, phiStep * 0.5 * 0.58, 0.09, 0.17);
    for (const [target, list] of [[full, anglesFull], [cut, anglesCut]]) {
      const imBody = new THREE.InstancedMesh(bodyGeo, mats.blanket, list.length);
      const imPad = new THREE.InstancedMesh(padGeo, mats.blanketPad, list.length);
      list.forEach((phi, i) => {
        dummy.position.set(0, 0, 0);
        dummy.rotation.set(0, -phi, 0);
        dummy.updateMatrix();
        imBody.setMatrixAt(i, dummy.matrix);
        imPad.setMatrixAt(i, dummy.matrix);
        const rnd = frac(Math.sin(r * 91.7 + i * 13.3 + (target === cut ? 3.1 : 0)) * 43758.5453);
        color.setHex(0x9c8e79).multiplyScalar(0.78 + rnd * 0.34);
        imBody.setColorAt(i, color);
        const rnd2 = frac(Math.sin(r * 47.1 + i * 29.7 + (target === cut ? 1.3 : 4.9)) * 19341.7);
        color.setHex(0xcbbfa6).multiplyScalar(0.8 + rnd2 * 0.28);
        imPad.setColorAt(i, color);
      });
      for (const im of [imBody, imPad]) {
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        target.add(im);
      }
    }
  }
  // 第一壁背板：垫在 440 块模块后面，让缝隙里是实体而不是镂空
  const bkIn = (t) => dPoint(6.2, 2.07, 1.82, 0.45, t);
  const bkOut = (t) => dPoint(6.2, 2.16, 1.82, 0.45, t);
  const bkFull = new THREE.Mesh(dShellGeometry(bkIn, bkOut, 0, TAU, true), mats.backing);
  const bkCut = new THREE.Mesh(
    dShellGeometry(bkIn, bkOut, CUT.center + CUT.half, CUT.center + TAU - CUT.half, false),
    mats.backing
  );
  full.add(bkFull);
  cut.add(bkCut);

  return { full, cut };
}

function boxPart(sx, sy, sz, x, y, z = 0, rz = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

function buildDivertorGeometries() {
  const body = mergeSafe([
    boxPart(2.3, 0.28, 0.82, 6.2, -4.70),
    boxPart(2.5, 0.14, 0.74, 6.2, -4.95),
    boxPart(0.26, 1.02, 0.74, 5.54, -4.16, 0, -0.42),
    boxPart(0.26, 1.02, 0.74, 6.86, -4.16, 0, 0.42),
    boxPart(0.5, 0.42, 0.7, 6.2, -4.28),
    boxPart(0.34, 0.12, 0.78, 5.05, -4.5, 0, -0.5),
    boxPart(0.34, 0.12, 0.78, 7.35, -4.5, 0, 0.5),
    boxPart(1.9, 0.12, 0.68, 6.2, -4.5),
  ]);
  const target = mergeSafe([
    boxPart(0.16, 1.18, 0.78, 6.78, -3.97, 0, 0.30),
    boxPart(0.16, 1.04, 0.78, 5.63, -3.98, 0, -0.32),
    boxPart(0.66, 0.18, 0.76, 6.2, -3.56),
    boxPart(0.28, 0.10, 0.78, 7.16, -4.28, 0, 0.52),
    boxPart(0.28, 0.10, 0.78, 5.24, -4.28, 0, -0.52),
  ]);
  return { body, target };
}

function buildDivertor(mats) {
  const { body: bodyGeo, target: targetGeo } = buildDivertorGeometries();
  const N = 54;
  const full = new THREE.Group();
  const cut = new THREE.Group();
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const anglesFull = [];
  const anglesCut = [];
  for (let j = 0; j < N; j++) {
    const phi = CUT.center + (j * TAU) / N;
    anglesFull.push(phi);
    if (Math.abs(wrapAngle(phi - CUT.center)) >= CUT.half + 0.04) anglesCut.push(phi);
  }
  for (const [target, list] of [[full, anglesFull], [cut, anglesCut]]) {
    const imBody = new THREE.InstancedMesh(bodyGeo, mats.divertorBody, list.length);
    const imTarget = new THREE.InstancedMesh(targetGeo, mats.divertor, list.length);
    list.forEach((phi, i) => {
      dummy.position.set(0, 0, 0);
      dummy.rotation.set(0, -phi, 0);
      dummy.updateMatrix();
      imBody.setMatrixAt(i, dummy.matrix);
      imTarget.setMatrixAt(i, dummy.matrix);
      const rnd = frac(Math.sin(i * 17.9 + (target === cut ? 2.7 : 0)) * 24634.6);
      color.setHex(0xffffff).multiplyScalar(0.82 + rnd * 0.26);
      imBody.setColorAt(i, color);
      const rnd2 = frac(Math.sin(i * 31.3 + (target === cut ? 5.1 : 1.9)) * 16827.4);
      color.setHex(0xd0c4ab).multiplyScalar(0.82 + rnd2 * 0.26);
      imTarget.setColorAt(i, color);
    });
    for (const im of [imBody, imTarget]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      target.add(im);
    }
  }
  return { full, cut };
}

/* ---------------- 真空室（9 个 40° 扇区 + 简化窗口） ---------------- */

function vesselSectorGeometry(phiStart, phiEnd, phiSegs = 7) {
  const outer = sweepD(VESSEL_OUT, 96, phiStart, phiEnd, phiSegs, false, false);
  const inner = sweepD(VESSEL_IN, 96, phiStart, phiEnd, phiSegs, false, true);
  const cap = (phi, flip) => gridSurface(1, 96, (u, v) => {
    const t = TAU * v;
    const [ri, zi] = VESSEL_IN(t);
    const [ro, zo] = VESSEL_OUT(t);
    const R = ri + (ro - ri) * u;
    const Z = zi + (zo - zi) * u;
    return [R * Math.cos(phi), Z, R * Math.sin(phi)];
  }, { wrapV: true, flip });
  return mergeSafe([outer, inner, cap(phiStart, false), cap(phiEnd, true)]);
}

function makePortGeometries(kind) {
  const spec = {
    equatorial: { len: 2.5, h: 1.42, w: 1.5, fl: [0.32, 1.88, 1.96], plug: [0.26, 1.06, 1.12] },
    upper: { len: 2.05, h: 0.98, w: 1.12, fl: [0.28, 1.34, 1.46], plug: [0.22, 0.78, 0.9] },
    lower: { len: 2.15, h: 1.02, w: 0.94, fl: [0.28, 1.36, 1.28], plug: [0.22, 0.8, 0.74] },
  }[kind];
  const x0 = -0.25;
  const flx = x0 + spec.len + 0.25;
  const bodyParts = [
    boxPart(spec.len + 0.25, spec.h, spec.w, x0 + (spec.len + 0.25) / 2, 0),
    boxPart(spec.fl[0], spec.fl[1], spec.fl[2], flx + spec.fl[0] / 2, 0),
  ];
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      bodyParts.push(boxPart(0.22, 0.16, 0.16, flx - 0.36, sy * (spec.h / 2 + 0.14), sz * (spec.w / 2 + 0.14)));
    }
  }
  const ribParts = [];
  for (const t of [0.26, 0.54, 0.82]) {
    const rx = x0 + 0.25 + t * (spec.len - 0.3);
    ribParts.push(boxPart(0.11, spec.h + 0.16, spec.w + 0.16, rx, 0));
  }
  const plugParts = [
    boxPart(spec.plug[0], spec.plug[1], spec.plug[2], flx + spec.fl[0] + spec.plug[0] / 2 - 0.02, 0),
  ];
  return {
    body: mergeSafe(bodyParts),
    ribs: mergeSafe(ribParts),
    plug: mergeSafe(plugParts),
  };
}

function buildVessel(mats, cut) {
  const group = new THREE.Group();
  const halfArc = Math.PI / 9 - 1 * DEG;
  const sectorGeo = vesselSectorGeometry(-halfArc, halfArc, 7);

  // 扇区焊缝处的环向加强筋
  const ribProfile = (t) => {
    const [R, Z] = VESSEL_OUT(t);
    const [nr, nz] = dNormal(6.3, 3.4, 1.675, 0.36, t);
    return [R + nr * 0.09, Z + nz * 0.09];
  };
  const ribGeo = sweepD(ribProfile, 72, -0.015, 0.015, 1, false);

  const portGeos = {
    equatorial: makePortGeometries('equatorial'),
    upper: makePortGeometries('upper'),
    lower: makePortGeometries('lower'),
  };
  // 每个 40° 扇区：2 个上窗口 + 2 个赤道窗口 + 1 个下窗口（全装置共 45 个）
  const portSpecs = [
    { kind: 'upper', theta: 0.86, phiOff: -9 * DEG, gap: 0.12 },
    { kind: 'upper', theta: 1.18, phiOff: 8 * DEG, gap: 0.12 },
    { kind: 'equatorial', theta: 0.06, phiOff: -9.5 * DEG, gap: 0.10 },
    { kind: 'equatorial', theta: -0.02, phiOff: 9.5 * DEG, gap: 0.10 },
    { kind: 'lower', theta: -1.02, phiOff: 0, gap: 0.12 },
  ];

  for (let k = 0; k < 9; k++) {
    const offset = 20 * DEG + (k - 4) * (TAU / 9);
    const phiCenter = CUT.center + offset;
    if (cut && (k === 3 || k === 4)) continue;

    const sec = new THREE.Group();
    sec.rotation.y = -phiCenter;
    sec.add(new THREE.Mesh(sectorGeo, mats.vessel));
    for (const s of [-1, 1]) {
      const rib = new THREE.Mesh(ribGeo, mats.steelDark);
      rib.rotation.y = -s * halfArc * 0.86;
      sec.add(rib);
    }
    group.add(sec);

    for (const p of portSpecs) {
      const wrap = new THREE.Group();
      wrap.rotation.y = -(phiCenter + p.phiOff);
      const [R, Z] = VESSEL_OUT(p.theta);
      const [nr, nz] = dNormal(6.3, 3.4, 1.675, 0.36, p.theta);
      const head = new THREE.Group();
      head.position.set(R + nr * p.gap, Z + nz * p.gap, 0);
      head.rotation.z = Math.atan2(nz, nr);
      const geos = portGeos[p.kind];
      head.add(
        new THREE.Mesh(geos.body, mats.vessel),
        new THREE.Mesh(geos.ribs, mats.steelDark),
        new THREE.Mesh(geos.plug, mats.portPlug)
      );
      wrap.add(head);
      group.add(wrap);
    }
  }
  return group;
}

function dShellGeometry(innerFn, outerFn, phiStart, phiEnd, full, thetaSegs = 72, phiSegs = 20) {
  const outer = sweepD(outerFn, thetaSegs, phiStart, phiEnd, phiSegs, full, false);
  const inner = sweepD(innerFn, thetaSegs, phiStart, phiEnd, phiSegs, full, true);
  const parts = [outer, inner];
  if (!full) {
    const cap = (phi, flip) => gridSurface(1, thetaSegs, (u, v) => {
      const t = TAU * v;
      const [ri, zi] = innerFn(t);
      const [ro, zo] = outerFn(t);
      const R = ri + (ro - ri) * u;
      const Z = zi + (zo - zi) * u;
      return [R * Math.cos(phi), Z, R * Math.sin(phi)];
    }, { wrapV: true, flip });
    parts.push(cap(phiStart, false), cap(phiEnd, true));
  }
  return mergeSafe(parts);
}

/* ---------------- 杜瓦 ---------------- */

function buildCryostat(mats, cut) {
  const group = new THREE.Group();
  const a0 = cut ? CUT.center + CUT.half : 0;
  const a1 = cut ? CUT.center + TAU - CUT.half : TAU;
  const full = !cut;
  const arcSpan = a1 - a0;
  const arcStart = a0;
  const segs = 112;

  const shell = new THREE.Mesh(arcBandGeometry(13.95, 14.25, -13.5, 13.85, a0, a1, full, segs), mats.cryoShell);
  shell.renderOrder = 5;
  const base = new THREE.Mesh(arcBandGeometry(0.04, 14.35, -14.25, -13.5, a0, a1, full, segs), mats.cryoPlate);
  base.renderOrder = 4;

  const ring = (r, tube, y, mat, seg, radSeg = 8) => {
    const g = new THREE.TorusGeometry(r, tube, radSeg, seg, full ? TAU : arcSpan);
    g.rotateX(Math.PI / 2);
    const m = new THREE.Mesh(g, mat);
    m.position.y = y;
    if (!full) m.rotation.y = -arcStart;
    return m;
  };

  const lid = new THREE.Group();
  lid.name = 'cryoLid';
  const lidPlate = new THREE.Mesh(arcBandGeometry(3.2, 14.35, 13.85, 14.32, a0, a1, full, segs), mats.cryoPlate);
  lidPlate.renderOrder = 4;
  lid.add(lidPlate);
  lid.add(ring(14.32, 0.16, 13.98, mats.cryoRib, 144, 10));
  lid.add(ring(14.20, 0.07, 14.38, mats.cryoRib, 144, 6));
  lid.add(ring(8.0, 0.14, 14.36, mats.cryoRib, 128, 8));
  lid.add(ring(3.42, 0.14, 14.36, mats.cryoRib, 96, 8));

  // 顶盖 12 根径向梁
  const lidBeamGeo = new THREE.BoxGeometry(11.15, 0.16, 0.24);
  lidBeamGeo.translate(8.775, 0, 0);
  for (let k = 0; k < 12; k++) {
    const a = (k * TAU) / 12 + 0.13;
    if (cut && Math.abs(wrapAngle(a - CUT.center)) < CUT.half + 0.12) continue;
    const beam = new THREE.Mesh(lidBeamGeo, mats.cryoRib);
    beam.position.y = 14.38;
    beam.rotation.y = -a;
    lid.add(beam);
  }

  // 筒身环肋
  const ribYs = [-11.7, -9.3, -6.9, -4.5, -2.1, 2.3, 4.7, 7.1, 9.5, 11.9];
  for (const y of ribYs) group.add(ring(14.34, 0.10, y, mats.cryoRib, 128, 8));

  // 赤道环梁 + 细发光轮廓线
  group.add(ring(14.44, 0.22, 0, mats.cryoRib, 144, 12));
  group.add(ring(14.49, 0.035, 0, mats.cryoGlow, 144, 6));
  group.add(ring(14.38, 0.14, -13.52, mats.cryoRib, 144, 10));

  // 24 根竖向立柱
  const strutGeo = new THREE.BoxGeometry(0.15, 27.2, 0.26);
  for (let k = 0; k < 24; k++) {
    const a = CUT.center + (k * TAU) / 24;
    if (cut && Math.abs(wrapAngle(a - CUT.center)) < CUT.half + 0.05) continue;
    const s = new THREE.Mesh(strutGeo, mats.cryoRib);
    s.position.set(14.33 * Math.cos(a), 0.15, 14.33 * Math.sin(a));
    s.rotation.y = -a;
    group.add(s);
  }

  // 底座支墩与落地环
  const colGeo = new THREE.CylinderGeometry(0.34, 0.46, 0.62, 14);
  for (let k = 0; k < 18; k++) {
    const a = CUT.center + (k * TAU) / 18 + 0.09;
    if (cut && Math.abs(wrapAngle(a - CUT.center)) < CUT.half + 0.06) continue;
    const c = new THREE.Mesh(colGeo, mats.cryoRib);
    c.position.set(12.2 * Math.cos(a), -14.56, 12.2 * Math.sin(a));
    group.add(c);
  }
  group.add(ring(12.2, 0.19, -14.88, mats.cryoRib, 128, 8));

  group.add(shell, base, lid);
  group.userData.lid = lid;
  return group;
}

/* ---------------- 磁场模式：磁力线、粒子与电流箭头 ---------------- */

function buildFieldGroup(mats) {
  const group = new THREE.Group();
  group.name = 'field';
  group.visible = false;

  const addLines = (a, q, count, color, opacity, phase = 0) => {
    for (let n = 0; n < count; n++) {
      const theta0 = phase + (n * TAU) / count;
      const pts = [];
      const steps = 320;
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const phi = TAU * t;
        const theta = theta0 + TAU * q * t;
        const [R, Z] = dPoint(CORE.R0, a, CORE.kappa, CORE.delta, theta);
        pts.push(new THREE.Vector3(R * Math.cos(phi), Z, R * Math.sin(phi)));
      }
      const g = new THREE.BufferGeometry().setFromPoints(pts);
      const m = new THREE.LineBasicMaterial({
        color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const line = new THREE.LineLoop(g, m);
      line.renderOrder = 4;
      group.add(line);
    }
  };

  addLines(0.95, 5, 4, new THREE.Color(0.18, 0.85, 1.3), 0.42, 0.15);
  addLines(1.25, 3, 7, new THREE.Color(0.28, 1.5, 2.3), 0.85, 0.2);
  addLines(1.78, 4, 6, new THREE.Color(0.12, 0.7, 1.15), 0.68, 0.5);

  const PARTICLE_COUNT = 420;
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(PARTICLE_COUNT * 3);
  const seeds = [];
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    seeds.push({
      a: 1.1 + Math.random() * 0.82,
      q: Math.random() < 0.55 ? 3 : 4,
      theta0: Math.random() * TAU,
      phase: Math.random(),
      speed: 0.09 + Math.random() * 0.13,
    });
  }
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({
    color: new THREE.Color(0.7, 1.95, 2.7), size: 0.22, sizeAttenuation: true,
    transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const points = new THREE.Points(pGeo, pMat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  group.add(points);

  const arrows = new THREE.Group();
  const coneGeo = new THREE.ConeGeometry(0.16, 0.58, 12);
  const coneMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.82, 0.24) });
  const yAxis = new THREE.Vector3(0, 1, 0);
  const N_ARROWS = 28;
  const R_ARR = 6.35;
  for (let i = 0; i < N_ARROWS; i++) {
    const phi = (i / N_ARROWS) * TAU;
    const pos = new THREE.Vector3(R_ARR * Math.cos(phi), 0, R_ARR * Math.sin(phi));
    const tangent = new THREE.Vector3(-Math.sin(phi), 0, Math.cos(phi));
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.copy(pos);
    cone.quaternion.setFromUnitVectors(yAxis, tangent);
    cone.renderOrder = 5;
    arrows.add(cone);
  }
  group.add(arrows);

  function updateParticles(time) {
    const arr = pGeo.attributes.position.array;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const s = seeds[i];
      const t = (s.phase + time * s.speed) % 1;
      const phi = TAU * t;
      const theta = s.theta0 + TAU * s.q * t;
      const [R, Z] = dPoint(CORE.R0, s.a, CORE.kappa, CORE.delta, theta);
      arr[i * 3] = R * Math.cos(phi);
      arr[i * 3 + 1] = Z;
      arr[i * 3 + 2] = R * Math.sin(phi);
    }
    pGeo.attributes.position.needsUpdate = true;
  }
  updateParticles(0.6);

  group.userData = { updateParticles, arrows };
  return group;
}

/* ---------------- 渲染器、环境与后处理 ---------------- */

function setupRenderer(canvas, tier) {
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, alpha: false, stencil: false, powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = tier === 'lab' ? 0.92 : 0.95;
  renderer.setClearColor(tier === 'lab' ? 0x070b13 : 0x05070d, 1);
  return renderer;
}

function setupEnv(renderer, scene) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new RoomEnvironment();
  const rt = pmrem.fromScene(envScene, 0.04);
  scene.environment = rt.texture;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 0.4;
  pmrem.dispose();
  if (envScene.dispose) envScene.dispose();
  return rt;
}

function setupLights(scene) {
  const hemi = new THREE.HemisphereLight(0x9ecbff, 0x1b0f0a, 0.52);
  const key = new THREE.DirectionalLight(0xd8ecff, 1.45);
  key.position.set(18, 28, 16);
  const rim = new THREE.DirectionalLight(0x63c8ff, 0.9);
  rim.position.set(-18, 8, -16);
  const fill = new THREE.DirectionalLight(0x5ea8ff, 0.32);
  fill.position.set(14, -10, 22);
  const warm = new THREE.PointLight(0xff7a2f, 82, 24, 2);
  warm.position.set(0, 0, 0);
  scene.add(hemi, key, rim, fill, warm);
}

function setupComposer(renderer, scene, camera, strength, radius, threshold) {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), strength, radius, threshold);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  return { composer, bloom };
}

function disposeSceneObjects(scene) {
  const geos = new Set();
  const mats = new Set();
  const texs = new Set();
  const texKeys = ['map', 'bumpMap', 'roughnessMap', 'normalMap', 'emissiveMap', 'alphaMap'];
  scene.traverse((o) => {
    if (o.geometry) geos.add(o.geometry);
    if (o.material) {
      const list = Array.isArray(o.material) ? o.material : [o.material];
      list.forEach((m) => {
        mats.add(m);
        for (const k of texKeys) if (m[k]) texs.add(m[k]);
      });
    }
  });
  texs.forEach((t) => t.dispose && t.dispose());
  geos.forEach((g) => g.dispose && g.dispose());
  mats.forEach((m) => m.dispose && m.dispose());
}

/* ============================================================
   HERO 轻量场景
   ============================================================ */

function createHero({ canvas, reducedMotion = false, onReady, onError }) {
  const renderer = setupRenderer(canvas, 'hero');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05070d);
  scene.fog = new THREE.FogExp2(0x05070d, 0.0065);

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 500);
  const envRT = setupEnv(renderer, scene);
  setupLights(scene);
  const mats = makeMaterials();

  const root = new THREE.Group();
  const spin = new THREE.Group();
  root.add(spin);
  scene.add(root);

  spin.add(buildPlasma(mats, true));
  spin.add(buildTFGroup(mats, false));
  spin.add(buildCSGroup(mats));
  spin.add(buildPFGroup(mats, false));

  /* 杜瓦线框：横向环 + 竖向母线 + 赤道亮环 + 外圈虚线刻度 */
  const cage = new THREE.Group();
  {
    const positions = [];
    const pushSeg = (a, b) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    const cageR = 14.26;
    for (const y of [-14.0, -11.2, -8.4, -5.6, -2.8, 0, 2.8, 5.6, 8.4, 11.2, 13.7]) {
      const seg = 112;
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * TAU;
        const a1 = ((i + 1) / seg) * TAU;
        pushSeg(
          new THREE.Vector3(cageR * Math.cos(a0), y, cageR * Math.sin(a0)),
          new THREE.Vector3(cageR * Math.cos(a1), y, cageR * Math.sin(a1))
        );
      }
    }
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * TAU + 0.13;
      pushSeg(
        new THREE.Vector3(cageR * Math.cos(a), -13.8, cageR * Math.sin(a)),
        new THREE.Vector3(cageR * Math.cos(a), 13.8, cageR * Math.sin(a))
      );
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const m = new THREE.LineBasicMaterial({
      color: new THREE.Color(0.14, 0.5, 0.82), transparent: true, opacity: 0.22, depthWrite: false,
    });
    cage.add(new THREE.LineSegments(g, m));

    const ringPts = [];
    for (let i = 0; i < 160; i++) {
      const a = (i / 160) * TAU;
      ringPts.push(new THREE.Vector3(14.4 * Math.cos(a), 0, 14.4 * Math.sin(a)));
    }
    const eq = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(ringPts),
      new THREE.LineBasicMaterial({
        color: new THREE.Color(0.16, 0.72, 1.45), transparent: true, opacity: 0.55,
        depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    eq.renderOrder = 4;
    cage.add(eq);

    const orbitPts = [];
    for (let i = 0; i < 180; i++) {
      const a = (i / 180) * TAU;
      orbitPts.push(new THREE.Vector3(15.55 * Math.cos(a), 0, 15.55 * Math.sin(a)));
    }
    const orbit = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(orbitPts),
      new THREE.LineDashedMaterial({
        color: new THREE.Color(0.2, 0.62, 1.0), transparent: true, opacity: 0.48,
        dashSize: 0.55, gapSize: 0.5, depthWrite: false,
      })
    );
    orbit.computeLineDistances();
    cage.add(orbit);
  }
  spin.add(cage);

  /* 沿磁力线流动的暖色高能粒子 */
  const STREAM_N = 170;
  const streamGeo = new THREE.BufferGeometry();
  const streamArr = new Float32Array(STREAM_N * 3);
  streamGeo.setAttribute('position', new THREE.BufferAttribute(streamArr, 3));
  const streamSeeds = [];
  for (let i = 0; i < STREAM_N; i++) {
    streamSeeds.push({
      a: 1.15 + Math.random() * 0.78,
      q: Math.random() < 0.55 ? 3 : 4,
      theta0: Math.random() * TAU,
      phase: Math.random(),
      speed: 0.08 + Math.random() * 0.14,
    });
  }
  const streamPoints = new THREE.Points(
    streamGeo,
    new THREE.PointsMaterial({
      color: new THREE.Color(2.2, 1.25, 0.55), size: 0.15, sizeAttenuation: true,
      transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  streamPoints.frustumCulled = false;
  streamPoints.renderOrder = 5;
  spin.add(streamPoints);

  function updateStream(time) {
    for (let i = 0; i < STREAM_N; i++) {
      const s = streamSeeds[i];
      const t = (s.phase + time * s.speed) % 1;
      const phi = TAU * t;
      const theta = s.theta0 + TAU * s.q * t;
      const [R, Z] = dPoint(CORE.R0, s.a, CORE.kappa, CORE.delta, theta);
      streamArr[i * 3] = R * Math.cos(phi);
      streamArr[i * 3 + 1] = Z;
      streamArr[i * 3 + 2] = R * Math.sin(phi);
    }
    streamGeo.attributes.position.needsUpdate = true;
  }
  updateStream(0.6);

  /* 星尘 */
  const dust = new THREE.Group();
  {
    const N = 360;
    const arr = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const r = 18 + Math.random() * 24;
      const th = Math.random() * TAU;
      const ph = Math.acos(2 * Math.random() - 1);
      arr[i * 3] = r * Math.sin(ph) * Math.cos(th);
      arr[i * 3 + 1] = r * Math.cos(ph) * 0.7;
      arr[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const m = new THREE.PointsMaterial({
      color: new THREE.Color(0.45, 0.85, 1.4), size: 0.12, sizeAttenuation: true,
      transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    dust.add(new THREE.Points(g, m));
  }
  scene.add(dust);

  const { composer } = setupComposer(renderer, scene, camera, 0.48, 0.45, 1.0);

  const state = {
    active: true, raf: 0, lastT: 0, autoRotate: true,
    spinTarget: 0.55, spinNow: 0.55, dragging: false, lastX: 0,
    size: { w: 1, h: 1 }, disposed: false,
  };

  function sizeNow() {
    const parent = canvas.parentElement;
    const w = Math.max(1, parent ? parent.clientWidth : canvas.clientWidth || 1);
    const h = Math.max(1, parent ? parent.clientHeight : canvas.clientHeight || 1);
    return { w, h };
  }

  function resize() {
    if (state.disposed) return;
    const { w, h } = sizeNow();
    state.size = { w, h };
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    const az = 0.58;
    const el = 0.24;
    const mobile = w < 720;
    const compact = w < 1180;
    const fitR = mobile ? 15.4 : 16.1;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const dist = (fitR / tan) / Math.max(0.42, Math.min(1, camera.aspect)) * 1.03;
    camera.position.set(
      dist * Math.cos(el) * Math.sin(az),
      dist * Math.sin(el),
      dist * Math.cos(el) * Math.cos(az)
    );
    camera.lookAt(0, 0, 0);

    const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az));
    const offX = mobile ? 0 : compact ? 3.0 : 4.7;
    const offY = mobile ? 0.2 : 0.3;
    root.position.copy(right.multiplyScalar(offX)).add(new THREE.Vector3(0, offY, 0));
  }

  function render() {
    composer.render();
  }

  function frame(now) {
    if (!state.active || state.disposed) return;
    state.raf = requestAnimationFrame(frame);
    if (!state.lastT) state.lastT = now;
    const dt = Math.min(0.05, (now - state.lastT) / 1000);
    state.lastT = now;

    if (!reducedMotion) {
      mats.plasmaTime.value += dt;
      if (!state.dragging && state.autoRotate) state.spinTarget += dt * 0.11;
      dust.rotation.y += dt * 0.012;
      updateStream(mats.plasmaTime.value);
    }
    state.spinNow += (state.spinTarget - state.spinNow) * Math.min(1, dt * 6);
    spin.rotation.y = state.spinNow;

    render();
  }

  /* 拖拽旋转（不拦截纵向滚动） */
  const onDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    state.dragging = true;
    state.lastX = e.clientX;
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (!state.dragging) return;
    state.spinTarget += (e.clientX - state.lastX) * 0.006;
    state.lastX = e.clientX;
  };
  const onUp = (e) => {
    state.dragging = false;
    if (canvas.releasePointerCapture && e.pointerId !== undefined) {
      try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
    }
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);

  const onContextLost = (e) => {
    e.preventDefault();
    if (onError) onError('webglcontextlost');
  };
  canvas.addEventListener('webglcontextlost', onContextLost);

  const ro = new ResizeObserver(resize);
  if (canvas.parentElement) ro.observe(canvas.parentElement);
  resize();

  function setActive(v) {
    const next = !!v;
    if (state.active === next) return;
    state.active = next;
    if (next) {
      state.lastT = 0;
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = requestAnimationFrame(frame);
    } else if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  // 先画一帧再通知外部
  render();
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = requestAnimationFrame(frame);
  if (onReady) queueMicrotask(() => onReady());

  return {
    tier: 'hero',
    applyState(s) {
      if (s && typeof s.autoRotate === 'boolean') state.autoRotate = s.autoRotate;
    },
    resize,
    setActive,
    zoomBy() {},
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      if (state.raf) cancelAnimationFrame(state.raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      disposeSceneObjects(scene);
      composer.dispose();
      envRT.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

/* ============================================================
   LAB 完整解剖台
   ============================================================ */

function createLab({ canvas, reducedMotion = false, onHotspots, onReady, onError }) {
  const renderer = setupRenderer(canvas, 'lab');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070b13);
  scene.fog = new THREE.FogExp2(0x070b13, 0.0042);

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 500);
  const envRT = setupEnv(renderer, scene);
  setupLights(scene);
  const mats = makeMaterials();

  /* 模型层级 */
  const model = new THREE.Group();
  scene.add(model);

  const layers = {};
  const variants = {};
  for (const name of ['plasma', 'blanket', 'vessel', 'magnet', 'cryostat']) {
    layers[name] = new THREE.Group();
    layers[name].name = 'layer-' + name;
    model.add(layers[name]);
  }

  // 等离子体
  layers.plasma.add(buildPlasma(mats, false));

  // 包层 + 偏滤器
  const blanket = buildBlanket(mats);
  const divertor = buildDivertor(mats);
  const blanketFull = new THREE.Group();
  const blanketCut = new THREE.Group();
  blanketFull.add(blanket.full, divertor.full);
  blanketCut.add(blanket.cut, divertor.cut);
  layers.blanket.add(blanketFull, blanketCut);
  variants.blanket = { full: blanketFull, cut: blanketCut };

  // 真空室
  const vesselFull = buildVessel(mats, false);
  const vesselCut = buildVessel(mats, true);
  layers.vessel.add(vesselFull, vesselCut);
  variants.vessel = { full: vesselFull, cut: vesselCut };

  // 磁体
  const magnetFull = buildMagnet(mats, false);
  const magnetCut = buildMagnet(mats, true);
  layers.magnet.add(magnetFull, magnetCut);
  variants.magnet = { full: magnetFull, cut: magnetCut };

  // 杜瓦
  const cryoFull = buildCryostat(mats, false);
  const cryoCut = buildCryostat(mats, true);
  layers.cryostat.add(cryoFull, cryoCut);
  variants.cryostat = { full: cryoFull, cut: cryoCut };
  const lids = [cryoFull.userData.lid, cryoCut.userData.lid];

  // 磁场模式
  const fieldGroup = buildFieldGroup(mats);
  model.add(fieldGroup);

  /* 热点锚点 */
  const anchors = HOTSPOTS.map((h) => {
    const obj = new THREE.Object3D();
    let x, y, z;
    if (h.anchor.profile) {
      const P = h.anchor.profile;
      const [r0, z0] = dPoint(P.R0, P.a, P.kappa, P.delta, h.anchor.theta);
      const [nr, nz] = dNormal(P.R0, P.a, P.kappa, P.delta, h.anchor.theta);
      const R = r0 + nr * h.anchor.offset;
      const Z = z0 + nz * h.anchor.offset;
      const phi = CUT.center + h.anchor.phiOffset;
      x = R * Math.cos(phi);
      y = Z;
      z = R * Math.sin(phi);
    } else {
      const phi = CUT.center + h.anchor.phiOffset;
      x = h.anchor.R * Math.cos(phi);
      y = h.anchor.y;
      z = h.anchor.R * Math.sin(phi);
    }
    obj.position.set(x, y, z);
    layers[h.layer].add(obj);
    return { id: h.id, layer: h.layer, obj };
  });

  const { composer } = setupComposer(renderer, scene, camera, 0.33, 0.38, 1.0);

  /* 控制器：不用滚轮缩放、不用右键平移 */
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.085;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.rotateSpeed = 0.62;
  controls.autoRotateSpeed = 0.55;
  controls.minPolarAngle = 0.16;
  controls.maxPolarAngle = Math.PI * 0.86;
  controls.target.set(0, 0.1, 0);
  canvas.style.touchAction = 'pan-y';

  const state = {
    active: true, raf: 0, lastT: 0, disposed: false,
    size: { w: 1, h: 1 },
    currentPreset: PRESETS.overview,
    currentPresetName: 'overview',
    lastPresetName: null,
    lastNonce: -1,
    lastExploded: 0,
    lastFit: 0,
    explodedNow: 0,
    explodedTarget: 0,
    shouldAutoRotate: true,
    camTween: null,
    data: {
      mode: 'structure', cutaway: true,
      layers: { plasma: true, blanket: true, vessel: true, magnet: true, cryostat: true },
      exploded: 0, preset: 'overview', viewNonce: 0, autoRotate: true,
    },
  };

  const fitRadius = (radius, aspect) => {
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    return (radius / tan) / Math.max(0.38, Math.min(1, aspect)) * 1.05;
  };

  const cameraPosFor = (preset, exploded) => {
    const target = new THREE.Vector3(...(preset.target || [0, 0, 0]));
    const dist = fitRadius(preset.radius * (1 + 0.42 * exploded), camera.aspect);
    const pos = new THREE.Vector3(
      target.x + dist * Math.cos(preset.el) * Math.sin(preset.az),
      target.y + dist * Math.sin(preset.el),
      target.z + dist * Math.cos(preset.el) * Math.cos(preset.az)
    );
    return { pos, target, dist };
  };

  function startPresetTween(preset, exploded) {
    const to = cameraPosFor(preset, exploded);
    state.lastFit = to.dist;
    if (reducedMotion) {
      camera.position.copy(to.pos);
      controls.target.copy(to.target);
      state.camTween = null;
      controls.update(0);
      return;
    }
    state.camTween = {
      fromPos: camera.position.clone(), toPos: to.pos.clone(),
      fromTarget: controls.target.clone(), toTarget: to.target.clone(),
      t: 0, dur: 0.95,
    };
    controls.autoRotate = false;
  }

  function refitDistance(exploded) {
    if (!state.currentPreset) return;
    if (state.camTween && !state.camTween.fit) return;
    const need = fitRadius(state.currentPreset.radius * (1 + 0.36 * exploded), camera.aspect);
    state.lastFit = need;
    if (reducedMotion) return;
    const off = camera.position.clone().sub(controls.target);
    if (off.lengthSq() < 1e-6) return;
    off.setLength(need);
    // 滑块连续变化时重设目标；从当前位置继续补间，保证最终半径正确
    state.camTween = {
      fit: true,
      fromPos: camera.position.clone(),
      toPos: controls.target.clone().add(off),
      fromTarget: controls.target.clone(), toTarget: controls.target.clone(),
      t: 0, dur: 0.34,
    };
  }

  controls.addEventListener('start', () => {
    if (state.camTween) {
      state.camTween = null;
      controls.autoRotate = state.shouldAutoRotate;
      controls.update(0);
    }
  });

  function zoomBy(factor) {
    state.camTween = null;
    const off = camera.position.clone().sub(controls.target);
    const len = clamp(off.length() * factor, fitRadius(7.2, camera.aspect), fitRadius(24, camera.aspect));
    off.setLength(len);
    camera.position.copy(controls.target).add(off);
    controls.update(0);
  }

  /* 图层可见性判定 */
  function layerVisibleNow(name) {
    if (state.data.mode === 'field') return name === 'plasma' || name === 'magnet';
    return !!state.data.layers[name];
  }

  /* 应用状态（幂等） */
  function applyState(next) {
    if (!next) return;
    const s = state.data;
    s.mode = next.mode || 'structure';
    s.cutaway = next.cutaway !== false;
    s.layers = Object.assign({}, s.layers, next.layers || {});
    s.exploded = clamp(Number(next.exploded) || 0, 0, 1);
    s.autoRotate = next.autoRotate !== false;
    s.preset = next.preset || 'overview';
    s.viewNonce = next.viewNonce || 0;

    const isField = s.mode === 'field';
    const e = isField ? 0 : s.exploded;
    const variant = isField || !s.cutaway ? 'full' : 'cut';

    // 根图层显隐
    layers.plasma.visible = isField ? true : !!s.layers.plasma;
    layers.blanket.visible = isField ? false : !!s.layers.blanket;
    layers.vessel.visible = isField ? false : !!s.layers.vessel;
    layers.magnet.visible = isField ? true : !!s.layers.magnet;
    layers.cryostat.visible = isField ? false : !!s.layers.cryostat;
    fieldGroup.visible = isField;

    // 完整 / 剖切变体
    for (const name of ['blanket', 'vessel', 'magnet', 'cryostat']) {
      const v = variants[name];
      v.full.visible = variant === 'full';
      v.cut.visible = variant === 'cut';
    }

    // 分解视图（示意）：等离子体不动，逐层向外/向上展开
    layers.blanket.scale.setScalar(1 + 0.10 * e);
    layers.vessel.scale.setScalar(1 + 0.18 * e);
    layers.magnet.scale.setScalar(1 + 0.28 * e);
    layers.cryostat.scale.setScalar(1 + 0.36 * e);
    for (const lid of lids) lid.position.y = 3.0 * e;
    state.explodedTarget = e;
    if (!state.camTween) state.explodedNow = e;

    // 相机预设
    if (s.preset !== state.lastPresetName || s.viewNonce !== state.lastNonce) {
      state.currentPresetName = s.preset;
      state.currentPreset = PRESETS[s.preset] || PRESETS.overview;
      state.lastPresetName = s.preset;
      state.lastNonce = s.viewNonce;
      startPresetTween(state.currentPreset, e);
    } else if (Math.abs(e - state.lastExploded) > 1e-4) {
      refitDistance(e);
    }
    state.lastExploded = e;

    state.shouldAutoRotate = s.autoRotate && !reducedMotion;
    if (!state.camTween) controls.autoRotate = state.shouldAutoRotate;
  }

  function resize() {
    if (state.disposed) return;
    const parent = canvas.parentElement;
    const w = Math.max(1, parent ? parent.clientWidth : canvas.clientWidth || 1);
    const h = Math.max(1, parent ? parent.clientHeight : canvas.clientHeight || 1);
    const oldAspect = camera.aspect;
    state.size = { w, h };
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (w > 2 && h > 2) {
      if (state.lastFit > 0 && !state.camTween) {
        const newFit = fitRadius((state.currentPreset.radius || 16.6) * (1 + 0.42 * state.explodedNow), camera.aspect);
        const off = camera.position.clone().sub(controls.target);
        if (off.lengthSq() > 1e-6) {
          off.setLength(off.length() * (newFit / state.lastFit));
          camera.position.copy(controls.target).add(off);
        }
        state.lastFit = newFit;
      } else if (!state.camTween) {
        const to = cameraPosFor(state.currentPreset, state.explodedNow);
        camera.position.copy(to.pos);
        controls.target.copy(to.target);
        state.lastFit = to.dist;
      }
      controls.update(0);
    }
    if (oldAspect === camera.aspect) { /* noop */ }
  }

  /* 热点投影 */
  const tmpV = new THREE.Vector3();
  function projectHotspots() {
    if (!onHotspots) return;
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    const w = state.size.w;
    const h = state.size.h;
    const out = [];
    for (const a of anchors) {
      a.obj.getWorldPosition(tmpV);
      const p = tmpV.clone().project(camera);
      const layerVisible = layers[a.layer].visible && layerVisibleNow(a.layer);
      const visible = layerVisible && p.z > -1 && p.z < 1 && Math.abs(p.x) < 1.06 && Math.abs(p.y) < 1.06;
      out.push({
        id: a.id,
        x: (p.x * 0.5 + 0.5) * w,
        y: (1 - (p.y * 0.5 + 0.5)) * h,
        visible,
        layerVisible,
      });
    }
    onHotspots(out, w, h);
  }

  function frame(now) {
    if (!state.active || state.disposed) return;
    state.raf = requestAnimationFrame(frame);
    if (!state.lastT) state.lastT = now;
    const dt = Math.min(0.05, (now - state.lastT) / 1000);
    state.lastT = now;

    if (!reducedMotion) mats.plasmaTime.value += dt;

    // 相机补间
    if (state.camTween) {
      const tw = state.camTween;
      tw.t += dt / tw.dur;
      const k = clamp(tw.t, 0, 1);
      const ease = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      camera.position.lerpVectors(tw.fromPos, tw.toPos, ease);
      controls.target.lerpVectors(tw.fromTarget, tw.toTarget, ease);
      camera.lookAt(controls.target);
      if (k >= 1) {
        state.camTween = null;
        controls.autoRotate = state.shouldAutoRotate && !reducedMotion;
        controls.update(0);
      }
    } else {
      controls.update(dt);
    }

    // 分解值平滑（补间结束后，对应逻辑半径已更新）
    if (Math.abs(state.explodedNow - state.explodedTarget) > 1e-4) {
      if (!state.camTween) state.explodedNow = state.explodedTarget;
    }

    if (fieldGroup.visible) {
      fieldGroup.userData.updateParticles(mats.plasmaTime.value);
      if (!reducedMotion) fieldGroup.userData.arrows.rotation.y -= dt * 0.22;
    }

    composer.render();
    projectHotspots();
  }

  function setActive(v) {
    const next = !!v;
    if (state.active === next) return;
    state.active = next;
    if (next) {
      state.lastT = 0;
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = requestAnimationFrame(frame);
    } else if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  const onContextLost = (e) => {
    e.preventDefault();
    if (onError) onError('webglcontextlost');
  };
  canvas.addEventListener('webglcontextlost', onContextLost);

  const ro = new ResizeObserver(resize);
  if (canvas.parentElement) ro.observe(canvas.parentElement);

  // 初始视角与首帧
  resize();
  applyState(state.data);
  if (state.camTween) {
    // 首帧直接到位，避免从原点飞入
    const to = cameraPosFor(state.currentPreset, 0);
    camera.position.copy(to.pos);
    controls.target.copy(to.target);
    state.lastFit = to.dist;
    state.camTween = null;
    controls.update(0);
  }
  composer.render();
  if (onHotspots) projectHotspots();
  if (onReady) queueMicrotask(() => onReady());
  if (state.active && !state.raf) state.raf = requestAnimationFrame(frame);

  return {
    tier: 'lab',
    applyState,
    resize,
    setActive,
    zoomBy,
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      if (state.raf) cancelAnimationFrame(state.raf);
      ro.disconnect();
      controls.dispose();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      disposeSceneObjects(scene);
      composer.dispose();
      envRT.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

/* ---------------- 对外入口 ---------------- */

export function createITERScene(opts) {
  if (opts.tier === 'hero') return createHero(opts);
  return createLab(opts);
}
