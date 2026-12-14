/* ============================================================
   ITER 专题页交互层
   - 唯一状态源 state → 同步 DOM 与 3D 控制器
   - iter-scene.js 动态 import：Three CDN 失败不影响正文与 SVG 图表
   ============================================================ */

import { CHAPTERS, LAYERS, HOTSPOTS } from './iter-data.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

document.documentElement.classList.add('js-ready');

/* ============================================================
   状态
   ============================================================ */

const ALL_LAYERS = { plasma: true, blanket: true, vessel: true, magnet: true, cryostat: true };
const PRESET_LAYERS = {
  overview: { ...ALL_LAYERS },
  profile: { ...ALL_LAYERS },
  top: { ...ALL_LAYERS },
  magnet: { plasma: true, blanket: false, vessel: false, magnet: true, cryostat: false },
  plasma: { plasma: true, blanket: false, vessel: false, magnet: false, cryostat: false },
};

const state = {
  mode: 'structure',
  cutaway: true,
  layers: { ...CHAPTERS.plasma.layers },
  exploded: 0,
  autoRotate: !reduceMotion,
  preset: CHAPTERS.plasma.preset,
  viewNonce: 0,
  chapter: 'plasma',
};

let structureSnapshot = null;
let activeHotspot = null;
let labController = null;
let heroController = null;
let labVisible = false;
let heroVisible = false;
let labCreating = false;
let labFailed = false;
let heroFailed = false;
let sceneLib = null;
let sceneLibPromise = null;
let sceneLibFailed = false;

const labShell = $('#lab-shell');
const labStage = $('#lab-stage');
const heroEl = $('.hero');
const heroCanvas = $('#hero-canvas');
const labCanvas = $('#lab-canvas');
const partPanel = $('#part-panel');
const explodeRange = $('#explode-range');
const chapterCards = $$('.lab-chapter');
const hotspotEls = {};
const hotspotSizes = {};

/* ============================================================
   极向截面图（内联 SVG）
   ============================================================ */

function dPt(R0, a, kappa, delta, t) {
  const s = Math.asin(delta);
  return [R0 + a * Math.cos(t + s * Math.sin(t)), kappa * a * Math.sin(t)];
}
function dNrm(R0, a, kappa, delta, t) {
  const e = 1e-3;
  const p1 = dPt(R0, a, kappa, delta, t - e);
  const p2 = dPt(R0, a, kappa, delta, t + e);
  const dr = p2[0] - p1[0];
  const dz = p2[1] - p1[1];
  const l = Math.hypot(dr, dz) || 1;
  return [dz / l, -dr / l];
}

function renderPoloidalDiagram() {
  const host = $('#poloidal-diagram');
  if (!host) return;

  const S = 20.2;
  const X0 = 60;
  const CY = 300;
  const X = (r) => X0 + r * S;
  const Y = (z) => CY - z * S;
  const fp = (n) => String(Math.round(n * 10) / 10);

  function dPath(R0, a, ka, de, off = 0, n = 88) {
    let d = '';
    for (let i = 0; i < n; i++) {
      const t = (i / n) * TAU;
      const [r, z] = dPt(R0, a, ka, de, t);
      const [nr, nz] = dNrm(R0, a, ka, de, t);
      d += (i ? 'L' : 'M') + fp(X(r + nr * off)) + ' ' + fp(Y(z + nz * off));
    }
    return d + 'Z';
  }
  function pxy(R0, a, ka, de, theta, off = 0) {
    const [r, z] = dPt(R0, a, ka, de, theta);
    const [nr, nz] = dNrm(R0, a, ka, de, theta);
    return [X(r + nr * off), Y(z + nz * off)];
  }

  const plasmaCenter = [X(6.2), Y(0)];

  // 真空室 / 包层 / 等离子体
  const vesselOuter = dPath(6.3, 3.4, 1.675, 0.36);
  const vesselInner = dPath(6.3, 2.85, 1.72, 0.38);
  const blanketOuter = dPath(6.2, 2.47, 1.82, 0.45);
  const blanketInner = dPath(6.2, 2.13, 1.82, 0.45);
  const plasmaD = dPath(6.2, 2.04, 1.8, 0.45);
  const fluxMid = dPath(6.2, 1.52, 1.8, 0.45);
  const fluxCore = dPath(6.2, 0.98, 1.8, 0.45);

  // TF 线圈 D 形带
  const tfPts = dPt(7.3, 4.1, 2.073, 0.5, 0.95);
  const tfPath = dPath(7.3, 4.1, 2.073, 0.5);

  // CS 六个模块
  const csMods = [];
  const csH = 1.82;
  const csStep = 2.14;
  for (let i = 0; i < 6; i++) {
    const z0 = -6.26 + i * csStep;
    const yTop = Y(z0 + csH);
    const hPx = csH * S;
    csMods.push(`<rect x="${fp(X(0.12))}" y="${fp(yTop)}" width="${fp(1.76 * S)}" height="${fp(hPx)}" rx="3" fill="#164a6c" stroke="#63cdf0" stroke-opacity=".62" stroke-width="1"/>`);
  }

  // PF 线圈
  const pf = [
    [3.9, 8.05, 0.42], [8.3, 6.65, 0.40], [12.1, 2.9, 0.40],
    [12.1, -2.2, 0.40], [8.4, -6.65, 0.40], [4.4, -8.05, 0.42],
  ];
  const pfSvg = pf.map(([R, z, tube], i) =>
    `<circle cx="${fp(X(R))}" cy="${fp(Y(z))}" r="${fp(tube * S)}" fill="#15476a" stroke="#62cdf0" stroke-width="1.6" opacity=".95"/>` +
    `<text x="${fp(X(R))}" y="${fp(Y(z) + 3)}" text-anchor="middle" class="pd-pf">${i + 1}</text>`
  ).join('');

  // 引线标注
  const labels = [
    { t: 'TF COIL × 18', s: '11.8 T peak · 41 GJ', y: 118, to: pxy(7.3, 4.1, 2.073, 0.5, 0.82) },
    { t: 'PF COILS × 6', s: 'largest Ø 24 m', y: 166, to: [X(12.1), Y(2.9)] },
    { t: 'VACUUM VESSEL', s: '19.4 m OD · 9 sectors', y: 216, to: pxy(6.3, 3.4, 1.675, 0.36, 0.18) },
    { t: 'FIRST WALL · W', s: '440 blanket modules', y: 262, to: pxy(6.2, 2.47, 1.82, 0.45, 0.05) },
    { t: 'PLASMA', s: '≈ 840 m³ · 15 MA', y: 318, to: pxy(6.2, 2.04, 1.8, 0.45, 0.08) },
    { t: 'DIVERTOR', s: '54 tungsten cassettes', y: 374, to: [X(6.25), Y(-4.25)] },
    { t: 'CENTRAL SOLENOID', s: '6 modules · 13 T', y: 444, to: [X(1.95), Y(4.2)] },
    { t: 'CRYOSTAT', s: 'Ø 28 m · 3,850 t', y: 548, to: [X(14.25), Y(-8.0)] },
  ];
  const labelSvg = labels.map(({ t, s, y, to }) => `
    <path d="M366 ${fp(y - 4)} L${fp(to[0])} ${fp(to[1])}" stroke="#7fa6cf" stroke-opacity=".34" stroke-width="1" fill="none"/>
    <circle cx="${fp(to[0])}" cy="${fp(to[1])}" r="2.2" fill="#9ed6f5"/>
    <text x="374" y="${fp(y)}" class="pd-lt">${t}</text>
    <text x="374" y="${fp(y + 13)}" class="pd-ls">${s}</text>
  `).join('');

  // 底部半径标尺
  let ticks = '';
  for (let r = 0; r <= 14; r += 2) {
    ticks += `<path d="M${fp(X(r))} 606V616" stroke="#7fa6cf" stroke-opacity=".4"/>`;
    if (r === 0 || r === 6 || r === 12 || r === 14) {
      ticks += `<text x="${fp(X(r))}" y="628" text-anchor="middle" class="pd-tick">${r}</text>`;
    }
  }
  ticks += `<text x="${fp(X(7))}" y="628" text-anchor="middle" class="pd-tick">半径 R / m（示意）</text>`;

  const svg = `
  <svg viewBox="0 0 520 636" role="presentation" focusable="false">
    <defs>
      <pattern id="pd-grid" width="${fp(S)}" height="${fp(S)}" patternUnits="userSpaceOnUse">
        <path d="M${fp(S)} 0H0V${fp(S)}" fill="none" stroke="#7ea5d8" stroke-opacity=".08" stroke-width="1"/>
      </pattern>
      <radialGradient id="pd-plasma" gradientUnits="userSpaceOnUse" cx="${fp(plasmaCenter[0])}" cy="${fp(plasmaCenter[1])}" r="90">
        <stop offset="0%" stop-color="#fff3d6" stop-opacity=".95"/>
        <stop offset="42%" stop-color="#ffa64a" stop-opacity=".82"/>
        <stop offset="78%" stop-color="#ff5b2a" stop-opacity=".55"/>
        <stop offset="100%" stop-color="#b3285b" stop-opacity=".22"/>
      </radialGradient>
      <filter id="pd-glow" x="-40%" y="-40%" width="180%" height="180%">
        <feGaussianBlur stdDeviation="7" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    </defs>
    <rect width="520" height="636" fill="url(#pd-grid)"/>
    <text x="14" y="22" class="pd-title">POLOIDAL HALF-SECTION · R–Z</text>
    <text x="506" y="22" text-anchor="end" class="pd-title">SCHEMATIC</text>

    <!-- 杜瓦 -->
    <rect x="${fp(X0)}" y="${fp(Y(14.25))}" width="${fp(X(14.25) - X0)}" height="${fp(Y(-14.25) - Y(14.25))}" fill="#0c1a2c" fill-opacity=".32"/>
    <path d="M${fp(X0)} ${fp(Y(14.25))}H${fp(X(14.35))}M${fp(X0)} ${fp(Y(-14.25))}H${fp(X(14.35))}M${fp(X(14.25))} ${fp(Y(13.5))}V${fp(Y(-13.5))}" fill="none" stroke="#8099b8" stroke-opacity=".55" stroke-width="2"/>
    <path d="M${fp(X0)} ${fp(Y(9.2))}H${fp(X(14.2))}M${fp(X0)} ${fp(Y(4.6))}H${fp(X(14.2))}M${fp(X0)} ${fp(Y(-4.6))}H${fp(X(14.2))}M${fp(X0)} ${fp(Y(-9.2))}H${fp(X(14.2))}" fill="none" stroke="#5e7898" stroke-opacity=".2" stroke-width="1"/>

    <!-- 中心轴与 CS 支撑 -->
    <path d="M${fp(X0)} ${fp(Y(14.8))}V${fp(Y(-14.8))}" stroke="#8fb4da" stroke-opacity=".38" stroke-dasharray="4 6"/>
    <path d="M${fp(X0)} ${fp(Y(8.55))}H${fp(X(2.62))}M${fp(X0)} ${fp(Y(-8.55))}H${fp(X(2.62))}M${fp(X(2.34))} ${fp(Y(8.5))}V${fp(Y(-8.5))}" fill="none" stroke="#849bb8" stroke-opacity=".55" stroke-width="1.4"/>
    ${csMods.join('')}

    <!-- TF 线圈（D 形带） -->
    <path d="${tfPath}" fill="none" stroke="#195f8c" stroke-opacity=".62" stroke-width="9"/>
    <path d="${tfPath}" fill="none" stroke="#67d3f5" stroke-opacity=".7" stroke-width="1.4"/>

    <!-- 真空室 / 包层 / 等离子体 -->
    <path d="${vesselOuter} ${vesselInner}" fill-rule="evenodd" fill="#213247" stroke="#93a7be" stroke-opacity=".75" stroke-width="1.1"/>
    <path d="${blanketOuter} ${blanketInner}" fill-rule="evenodd" fill="#a2927a" fill-opacity=".6"/>
    <ellipse cx="${fp(plasmaCenter[0])}" cy="${fp(plasmaCenter[1])}" rx="63" ry="96" fill="none" stroke="#4dd8ff" stroke-opacity=".45" stroke-width="1.2" stroke-dasharray="4 7"/>
    <path d="${plasmaD}" fill="url(#pd-plasma)" filter="url(#pd-glow)"/>
    <path d="${plasmaD}" fill="none" stroke="#ffe3b8" stroke-opacity=".65" stroke-width="1.4"/>
    <path d="${fluxMid}" fill="none" stroke="#ffe8c9" stroke-opacity=".52" stroke-width="1.1"/>
    <path d="${fluxCore}" fill="none" stroke="#fff3dc" stroke-opacity=".42" stroke-width="1"/>
    <circle cx="${fp(plasmaCenter[0])}" cy="${fp(plasmaCenter[1])}" r="10" fill="#1d0d04" fill-opacity=".7" stroke="#ffb85c" stroke-width="1.2"/>
    <circle cx="${fp(plasmaCenter[0])}" cy="${fp(plasmaCenter[1])}" r="2.6" fill="#ffc27d"/>

    <!-- 偏滤器 -->
    <path d="M${fp(X(5.35))} ${fp(Y(-4.78))}L${fp(X(5.78))} ${fp(Y(-3.82))}M${fp(X(7.05))} ${fp(Y(-4.78))}L${fp(X(6.62))} ${fp(Y(-3.82))}M${fp(X(5.9))} ${fp(Y(-4.35))}H${fp(X(6.5))}" fill="none" stroke="#d9c7a8" stroke-width="2.6" stroke-linecap="round"/>

    <!-- PF 线圈 -->
    ${pfSvg}

    <!-- 引线标注 -->
    ${labelSvg}

    <!-- 半径标尺 -->
    <path d="M${fp(X(0))} 606H${fp(X(14))}" stroke="#7fa6cf" stroke-opacity=".35"/>
    ${ticks}
  </svg>`;

  host.innerHTML = svg;
}

/* ============================================================
   UI 构建
   ============================================================ */

function buildLayerChips() {
  const wrap = $('#layer-chips');
  if (!wrap) return;
  LAYERS.forEach((layer) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.layer = layer.id;
    b.title = layer.en;
    b.setAttribute('aria-pressed', 'true');
    const dot = document.createElement('i');
    dot.setAttribute('aria-hidden', 'true');
    const span = document.createElement('span');
    span.textContent = layer.label;
    b.append(dot, span);
    b.addEventListener('click', () => toggleLayer(layer.id));
    wrap.appendChild(b);
  });
}

function buildPresetButtons() {
  const wrap = $('#preset-buttons');
  if (!wrap) return;
  const items = [
    ['overview', '全景'], ['profile', '剖面'], ['top', '俯视'], ['magnet', '磁体'], ['plasma', '等离子体'],
  ];
  items.forEach(([id, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset-btn';
    b.dataset.preset = id;
    b.textContent = label;
    b.addEventListener('click', () => applyPreset(id));
    wrap.appendChild(b);
  });
}

function buildHotspots() {
  const wrap = $('#hotspots');
  if (!wrap) return;
  HOTSPOTS.forEach((h) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hotspot';
    b.dataset.id = h.id;
    b.setAttribute('aria-label', `查看${h.label}参数`);
    const dot = document.createElement('span');
    dot.className = 'hotspot-dot';
    dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'hotspot-label';
    label.textContent = h.label;
    b.append(dot, label);
    b.addEventListener('click', () => openPart(h.id));
    wrap.appendChild(b);
    hotspotEls[h.id] = b;
  });
}

/* ============================================================
   状态同步
   ============================================================ */

function syncChapterCards() {
  chapterCards.forEach((card) => card.classList.toggle('is-active', card.dataset.chapter === state.chapter));
}

function syncUI() {
  $$('#lab-stage [data-mode]').forEach((b) => {
    const on = b.dataset.mode === state.mode;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  });

  const cutBtn = $('#btn-cut');
  if (cutBtn) {
    cutBtn.classList.toggle('is-on', state.cutaway);
    cutBtn.setAttribute('aria-pressed', String(state.cutaway));
    cutBtn.disabled = state.mode === 'field';
  }

  const rotBtn = $('#btn-rotate');
  if (rotBtn) {
    rotBtn.classList.toggle('is-on', state.autoRotate);
    rotBtn.setAttribute('aria-pressed', String(state.autoRotate));
    if (reduceMotion) {
      rotBtn.disabled = true;
      rotBtn.title = '系统已开启「减少动态效果」';
    }
  }

  const field = state.mode === 'field';
  $$('#layer-chips .chip').forEach((b) => {
    b.setAttribute('aria-pressed', String(!!state.layers[b.dataset.layer]));
    b.disabled = field;
  });
  $$('#preset-buttons .preset-btn').forEach((b) => {
    b.classList.toggle('is-on', !field && b.dataset.preset === state.preset);
    b.disabled = field;
  });

  if (explodeRange) {
    explodeRange.value = String(Math.round(state.exploded * 100));
    explodeRange.disabled = field;
  }
  const ev = $('#explode-val');
  if (ev) ev.textContent = Math.round(state.exploded * 100) + '%';
  const fn = $('#field-note');
  if (fn) fn.hidden = !field;
  const legend = $('#lab-legend');
  if (legend) legend.style.opacity = field ? '0' : '';
}

function pushState() {
  if (labController) labController.applyState(state);
  if (heroController) heroController.applyState({ autoRotate: state.autoRotate });
}

function applyChapter(id) {
  const cfg = CHAPTERS[id];
  if (!cfg) return;
  state.chapter = id;
  state.mode = 'structure';
  state.layers = { ...cfg.layers };
  state.cutaway = cfg.cutaway !== false;
  state.preset = cfg.preset;
  state.exploded = 0;
  state.viewNonce += 1;
  structureSnapshot = null;
  closePart();
  syncChapterCards();
  syncUI();
  pushState();
}

function applyPreset(id) {
  const layers = PRESET_LAYERS[id];
  if (!layers) return;
  state.mode = 'structure';
  structureSnapshot = null;
  state.layers = { ...layers };
  state.cutaway = true;
  state.preset = id;
  state.viewNonce += 1;
  closePart();
  syncUI();
  pushState();
}

function toggleLayer(id) {
  if (state.mode === 'field') return;
  state.layers[id] = !state.layers[id];
  const hs = activeHotspot ? HOTSPOTS.find((x) => x.id === activeHotspot) : null;
  if (hs && !state.layers[hs.layer]) closePart();
  syncUI();
  pushState();
}

function setMode(mode) {
  if (mode === state.mode) return;
  if (mode === 'field') {
    structureSnapshot = {
      layers: { ...state.layers },
      cutaway: state.cutaway,
      preset: state.preset,
      exploded: state.exploded,
      chapter: state.chapter,
    };
    state.mode = 'field';
    state.preset = 'field';
    state.exploded = 0;
    state.viewNonce += 1;
    closePart();
    syncUI();
    pushState();
  } else {
    state.mode = 'structure';
    if (structureSnapshot) {
      state.layers = { ...structureSnapshot.layers };
      state.cutaway = structureSnapshot.cutaway;
      state.exploded = structureSnapshot.exploded;
      state.preset = structureSnapshot.preset;
      structureSnapshot = null;
    } else {
      const cfg = CHAPTERS[state.chapter] || CHAPTERS.plasma;
      state.layers = { ...cfg.layers };
      state.cutaway = cfg.cutaway !== false;
      state.preset = cfg.preset;
      state.exploded = 0;
    }
    state.viewNonce += 1;
    closePart();
    syncUI();
    pushState();
    requestAnimationFrame(() => syncChapterFromScroll(true));
  }
}

function resetView() {
  state.mode = 'structure';
  structureSnapshot = null;
  state.layers = { ...ALL_LAYERS };
  state.cutaway = true;
  state.exploded = 0;
  state.autoRotate = !reduceMotion;
  state.preset = 'overview';
  state.viewNonce += 1;
  closePart();
  syncUI();
  pushState();
}

/* ---------------- 部件面板与热点 ---------------- */

function openPart(id) {
  const h = HOTSPOTS.find((x) => x.id === id);
  if (!h || !partPanel) return;
  activeHotspot = id;
  const en = $('#part-en');
  const name = $('#part-name');
  const summary = $('#part-summary');
  const specs = $('#part-specs');
  if (en) en.textContent = h.en;
  if (name) name.textContent = h.label;
  if (summary) summary.textContent = h.summary;
  if (specs) {
    specs.textContent = '';
    h.specs.forEach(([k, v]) => {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      row.append(dt, dd);
      specs.appendChild(row);
    });
  }
  partPanel.hidden = false;
  Object.entries(hotspotEls).forEach(([key, el]) => el.classList.toggle('is-active', key === id));
}

function closePart() {
  activeHotspot = null;
  if (partPanel) partPanel.hidden = true;
  Object.values(hotspotEls).forEach((el) => el.classList.remove('is-active'));
}

function allowedHotspotIds() {
  if (state.mode === 'field') return ['plasma'];
  const cfg = CHAPTERS[state.chapter] || CHAPTERS.engineering;
  return cfg.hotspots.filter((id) => {
    const h = HOTSPOTS.find((x) => x.id === id);
    return h && state.layers[h.layer];
  });
}

function handleHotspots(list, w, h) {
  if (!Array.isArray(list)) return;
  const allowed = allowedHotspotIds();
  const byId = new Map(list.map((p) => [p.id, p]));
  const placed = [];
  const visible = new Set();

  for (const id of allowed) {
    const p = byId.get(id);
    const el = hotspotEls[id];
    if (!p || !el || !p.visible) continue;
    if (!hotspotSizes[id]) {
      hotspotSizes[id] = { w: el.offsetWidth || 128, h: el.offsetHeight || 28 };
    }
    const size = hotspotSizes[id];
    const minX = size.w / 2 + 8;
    const maxX = Math.max(minX, w - size.w / 2 - 8);
    const minY = 84;
    const maxY = Math.max(minY, h - 160);
    const x = clamp(p.x, minX, maxX);
    const y = clamp(p.y, minY, maxY);
    const rect = { l: x - size.w / 2, r: x + size.w / 2, t: y - size.h / 2, b: y + size.h / 2 };
    const collides = placed.some((q) => !(rect.r + 8 < q.l || rect.l - 8 > q.r || rect.b + 4 < q.t || rect.t - 4 > q.b));
    if (collides && activeHotspot !== id) continue;
    placed.push(rect);
    visible.add(id);
    el.style.left = x.toFixed(1) + 'px';
    el.style.top = y.toFixed(1) + 'px';
  }

  Object.entries(hotspotEls).forEach(([id, el]) => el.classList.toggle('is-visible', visible.has(id)));
}

/* ============================================================
   3D 懒加载与生命周期
   ============================================================ */

function hasWebGL2() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGL2RenderingContext && c.getContext('webgl2'));
  } catch (_) {
    return false;
  }
}

function loadSceneLib() {
  if (sceneLib) return Promise.resolve(sceneLib);
  if (sceneLibFailed) return Promise.reject(new Error('3D library unavailable'));
  if (!sceneLibPromise) {
    sceneLibPromise = import('./iter-scene.js').then(
      (m) => { sceneLib = m; return m; },
      (err) => { sceneLibFailed = true; throw err; }
    );
  }
  return sceneLibPromise;
}


function failHero(err) {
  heroFailed = true;
  if (heroController) {
    try { heroController.dispose(); } catch (_) { /* noop */ }
    heroController = null;
  }
  heroEl.classList.remove('is-ready');
  heroEl.classList.add('no-3d');
  console.warn('[ITER] Hero 3D 未加载，已切换静态海报：', err && err.message ? err.message : err);
}

function failLab(err) {
  labFailed = true;
  labCreating = false;
  if (labController) {
    try { labController.dispose(); } catch (_) { /* noop */ }
    labController = null;
  }
  labShell.classList.remove('is-ready');
  labShell.classList.add('no-3d');
  const loading = $('#lab-loading');
  if (loading) loading.hidden = true;
  const btn = $('#open-field-mode');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '3D 模型不可用，请阅读上方原理说明';
  }
  console.warn('[ITER] 3D 解剖台未加载，已切换静态剖面：', err && err.message ? err.message : err);
}

async function tryCreateHero() {
  if (!heroVisible || heroController || heroFailed) return;
  try {
    const lib = await loadSceneLib();
    if (!heroVisible || heroController || heroFailed) return;
    heroController = lib.createITERScene({
      canvas: heroCanvas,
      tier: 'hero',
      reducedMotion: reduceMotion,
      onReady: () => { if (heroController) heroEl.classList.add('is-ready'); },
      onError: (e) => failHero(e),
    });
    heroController.setActive(heroVisible);
    heroController.applyState({ autoRotate: state.autoRotate });
  } catch (err) {
    failHero(err);
  }
}

async function ensureLab() {
  if (labCreating || labFailed || labController) return;
  labCreating = true;
  const loading = $('#lab-loading');
  if (loading) loading.hidden = false;
  try {
    const lib = await loadSceneLib();
    const controller = lib.createITERScene({
      canvas: labCanvas,
      tier: 'lab',
      reducedMotion: reduceMotion,
      onHotspots: handleHotspots,
      onReady: () => {
        if (loading) loading.hidden = true;
        labShell.classList.add('is-ready');
      },
      onError: (e) => failLab(e),
    });
    labController = controller;
    labController.applyState(state);
    labController.setActive(labVisible);
    if (loading) loading.hidden = true;
  } catch (err) {
    failLab(err);
  } finally {
    labCreating = false;
  }
}

function init3D() {
  const ok = hasWebGL2();
  if (!ok) {
    heroEl.classList.add('no-3d');
    labShell.classList.add('no-3d');
    labFailed = true;
    heroFailed = true;
    const loading = $('#lab-loading');
    if (loading) loading.hidden = true;
    const btn = $('#open-field-mode');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '当前环境不支持 WebGL2';
    }
    return;
  }

  if ('IntersectionObserver' in window) {
    const heroObs = new IntersectionObserver((entries) => {
      const en = entries[0];
      heroVisible = en.isIntersecting;
      if (heroController) heroController.setActive(heroVisible);
      if (heroVisible && !heroController && !heroFailed) tryCreateHero();
    }, { threshold: 0.02 });
    heroObs.observe(heroEl);

    const labObs = new IntersectionObserver((entries) => {
      const en = entries[0];
      labVisible = en.isIntersecting;
      if (labVisible) {
        if (labController) labController.setActive(true);
        else if (!labCreating && !labFailed) ensureLab();
      } else if (labController) {
        labController.setActive(false);
      }
    }, { rootMargin: '28% 0px 28% 0px', threshold: 0.01 });
    labObs.observe(labShell);
  } else {
    heroVisible = true;
    tryCreateHero();
    labVisible = true;
    ensureLab();
  }
}

/* ============================================================
   滚动：章节切换、进度条
   ============================================================ */

let scrollQueued = false;

function syncChapterFromScroll(force = false) {
  if (!force && state.mode === 'field') return;
  const rect = labShell.getBoundingClientRect();
  const vh = window.innerHeight;
  const near = rect.top < vh * 0.96 && rect.bottom > vh * 0.08;
  if (!near) return;
  const line = window.innerWidth <= 1040 ? vh * 0.70 : vh * 0.50;
  let active = chapterCards.length ? chapterCards[0].dataset.chapter : 'plasma';
  chapterCards.forEach((card) => {
    if (card.getBoundingClientRect().top <= line) active = card.dataset.chapter;
  });
  if (active && active !== state.chapter) applyChapter(active);
}

function updateReadProgress() {
  const bar = $('#read-progress-bar');
  if (!bar) return;
  const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const k = clamp(window.scrollY / max, 0, 1);
  bar.style.transform = `scaleX(${k.toFixed(4)})`;
}

function onScroll() {
  if (scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => {
    scrollQueued = false;
    updateReadProgress();
    syncChapterFromScroll();
  });
}

/* ============================================================
   reveal 与数字滚动
   ============================================================ */

function initReveal() {
  const els = $$('.reveal');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('is-in'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (en.isIntersecting) {
        en.target.classList.add('is-in');
        io.unobserve(en.target);
      }
    });
  }, { rootMargin: '0px 0px -7% 0px', threshold: 0.08 });
  els.forEach((el) => io.observe(el));
}

function runCounters() {
  const els = $$('[data-count]');
  const fmtFor = (decimals) => new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  });
  els.forEach((el) => {
    const raw = el.dataset.count;
    const target = parseFloat(raw);
    if (!Number.isFinite(target)) return;
    const decimals = parseInt(el.dataset.decimals || '0', 10);
    const fmt = fmtFor(decimals);
    if (reduceMotion) {
      el.textContent = fmt.format(target);
      return;
    }
    const dur = 1400;
    const t0 = performance.now();
    const tick = (now) => {
      const k = clamp((now - t0) / dur, 0, 1);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt.format(target * e);
      if (k < 1) requestAnimationFrame(tick);
      else el.textContent = fmt.format(target);
    };
    requestAnimationFrame(tick);
  });
}

/* ============================================================
   事件绑定与启动
   ============================================================ */

function bindUI() {
  $$('#lab-stage [data-mode]').forEach((b) => {
    b.addEventListener('click', () => setMode(b.dataset.mode));
  });

  const cutBtn = $('#btn-cut');
  if (cutBtn) cutBtn.addEventListener('click', () => {
    if (state.mode === 'field') return;
    state.cutaway = !state.cutaway;
    syncUI();
    pushState();
  });

  const rotBtn = $('#btn-rotate');
  if (rotBtn) rotBtn.addEventListener('click', () => {
    state.autoRotate = !state.autoRotate;
    syncUI();
    pushState();
  });

  const resetBtn = $('#btn-reset');
  if (resetBtn) resetBtn.addEventListener('click', resetView);

  const zin = $('#btn-zoom-in');
  if (zin) zin.addEventListener('click', () => { if (labController) labController.zoomBy(0.86); });
  const zout = $('#btn-zoom-out');
  if (zout) zout.addEventListener('click', () => { if (labController) labController.zoomBy(1.16); });

  if (explodeRange) {
    explodeRange.addEventListener('input', () => {
      if (state.mode === 'field') return;
      state.exploded = clamp(Number(explodeRange.value) / 100, 0, 1);
      const ev = $('#explode-val');
      if (ev) ev.textContent = Math.round(state.exploded * 100) + '%';
      pushState();
    });
  }

  const partClose = $('#part-close');
  if (partClose) partClose.addEventListener('click', closePart);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeHotspot) closePart();
  });

  const openField = $('#open-field-mode');
  if (openField) openField.addEventListener('click', () => {
    if (labFailed) return;
    const stage = $('#lab-stage');
    if (stage) {
      const headerH = window.innerWidth <= 1040 ? 49 : 64;
      const y = stage.getBoundingClientRect().top + window.scrollY - headerH;
      window.scrollTo({ top: Math.max(0, y), behavior: reduceMotion ? 'auto' : 'smooth' });
    }
    setMode('field');
    // 等滚动落位后再确保 lab 激活（若尚未创建会被 observer 触发）
    setTimeout(() => {
      if (labController) labController.setActive(true);
    }, 650);
  });

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => {
    Object.keys(hotspotSizes).forEach((k) => delete hotspotSizes[k]);
    onScroll();
  }, { passive: true });
  window.addEventListener('pageshow', () => {
    updateReadProgress();
    onScroll();
  });
}

function boot() {
  renderPoloidalDiagram();
  buildLayerChips();
  buildPresetButtons();
  buildHotspots();
  syncChapterCards();
  syncUI();
  bindUI();
  initReveal();
  runCounters();
  updateReadProgress();
  init3D();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

/* 仅用于调试 / 验证的最小只读钩子 */
window.__ITER__ = {
  getState: () => JSON.parse(JSON.stringify(state)),
  hasHero: () => !!heroController,
  hasLab: () => !!labController,
  isLabReady: () => labShell.classList.contains('is-ready'),
  isFallback: () => labShell.classList.contains('no-3d'),
};
