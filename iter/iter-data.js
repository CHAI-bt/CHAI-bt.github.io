/* ITER 页面交互配置：几何核心参数、章节状态、图层、热点与相机预设。
   事实口径核对至 2026-12，来源见 index.html 末尾。 */

export const CORE = {
  R0: 6.2,
  a: 2.0,
  kappa: 1.8,
  delta: 0.45,
};

const DEG = Math.PI / 180;

export const CUT = {
  center: 1.04,
  half: 40 * DEG,
  az: Math.PI / 2 - 1.04,
};

export const LAYERS = [
  { id: 'plasma', label: '等离子体', en: 'PLASMA' },
  { id: 'blanket', label: '包层 / 偏滤器', en: 'BLANKET + DIVERTOR' },
  { id: 'vessel', label: '真空室', en: 'VACUUM VESSEL' },
  { id: 'magnet', label: '磁体系统', en: 'MAGNETS' },
  { id: 'cryostat', label: '杜瓦', en: 'CRYOSTAT' },
];

export const PRESETS = {
  overview: { az: 0.62, el: 0.30, radius: 16.6, target: [0, 0.1, 0] },
  profile: { az: CUT.az, el: 0.08, radius: 16.9, target: [0, 0.1, 0] },
  top: { az: 0.62, el: 1.08, radius: 16.4, target: [0, 0, 0] },
  plasma: { az: 0.46, el: 0.20, radius: 9.8, target: [0, 0, 0] },
  blanket: { az: CUT.az + 0.04, el: 0.16, radius: 11.4, target: [0, 0.15, 0] },
  vessel: { az: 0.72, el: 0.26, radius: 13.6, target: [0, 0.2, 0] },
  magnet: { az: 0.88, el: 0.28, radius: 16.2, target: [0, 0.1, 0] },
  field: { az: 0.66, el: 0.26, radius: 15.4, target: [0, 0.1, 0] },
};

const ALL = { plasma: true, blanket: true, vessel: true, magnet: true, cryostat: true };

export const CHAPTERS = {
  plasma: {
    preset: 'plasma',
    cutaway: true,
    layers: { plasma: true, blanket: false, vessel: false, magnet: false, cryostat: false },
    hotspots: ['plasma'],
  },
  blanket: {
    preset: 'blanket',
    cutaway: true,
    layers: { plasma: true, blanket: true, vessel: false, magnet: false, cryostat: false },
    hotspots: ['blanket', 'divertor'],
  },
  vessel: {
    preset: 'vessel',
    cutaway: true,
    layers: { plasma: true, blanket: true, vessel: true, magnet: false, cryostat: true },
    hotspots: ['vessel', 'cryostat'],
  },
  magnet: {
    preset: 'magnet',
    cutaway: true,
    layers: { plasma: true, blanket: false, vessel: false, magnet: true, cryostat: false },
    hotspots: ['tf', 'cs'],
  },
  engineering: {
    preset: 'overview',
    cutaway: true,
    layers: { ...ALL },
    hotspots: ['cryostat', 'tf', 'plasma', 'blanket', 'cs'],
  },
};

/* 热点位置：profile 用极向截面 + 法向偏移；R 用 (R, y, phiOffset)。
   phiOffset 相对剖切中心 CUT.center 的环向角。 */
export const HOTSPOTS = [
  {
    id: 'plasma',
    label: '等离子体',
    en: 'PLASMA',
    layer: 'plasma',
    anchor: { profile: { R0: 6.2, a: 2.03, kappa: 1.8, delta: 0.45 }, theta: 0.05, offset: 0.05, phiOffset: 0 },
    summary: '氘氚燃料被电离成约 1.5 亿 °C 的等离子体；设计目标是在 50 MW 外部加热下产生 500 MW 聚变功率。',
    specs: [
      ['大半径 / 小半径', '6.2 m / 2.0 m'],
      ['等离子体电流', '15 MA'],
      ['等离子体体积', '约 840 m³'],
      ['Q ≥ 10 平台', '300–500 s'],
    ],
  },
  {
    id: 'blanket',
    label: '包层第一壁',
    en: 'BLANKET · 440 MODULES',
    layer: 'blanket',
    anchor: { profile: { R0: 6.2, a: 2.29, kappa: 1.82, delta: 0.45 }, theta: 1.16, offset: 0.02, phiOffset: 2.88 },
    summary: '440 块包层模块覆盖约 600 m² 内壁，把中子动能转成热并由冷却水带走，同时屏蔽真空室与超导磁体。',
    specs: [
      ['模块数量', '440 块'],
      ['单块尺寸', '约 1 × 1.5 m'],
      ['主动冷却', '4 MPa / 70 °C 水，最高 736 MW'],
      ['第一壁材料', '钨（2024 新基线起）'],
    ],
  },
  {
    id: 'divertor',
    label: '偏滤器',
    en: 'DIVERTOR · 54 CASSETTES',
    layer: 'blanket',
    anchor: { R: 6.25, y: -4.28, phiOffset: 2.95 },
    summary: '位于真空室底部的 54 个盒体负责排出热量与氦灰、控制杂质；垂直靶板由钨装甲保护，可由远程维护更换。',
    specs: [
      ['盒体数量', '54 个，每个约 10 t'],
      ['稳态热流', '10 MW/m²'],
      ['慢瞬态热流', '20 MW/m²'],
      ['面向等离子体材料', '钨靶板 + 穹顶'],
    ],
  },
  {
    id: 'vessel',
    label: '真空室',
    en: 'VACUUM VESSEL · 9 SECTORS',
    layer: 'vessel',
    anchor: {
      profile: { R0: 6.3, a: 3.4, kappa: 1.675, delta: 0.36 },
      theta: 0.28, offset: -0.08, phiOffset: 0.72,
    },
    summary: '9 个 40° 双层钢扇区焊成甜甜圈形主腔体：既提供高真空与等离子体约束空间，也是放射性包容的第一道安全屏障。',
    specs: [
      ['外径 × 高度', '19.4 m × 11.4 m'],
      ['净重', '约 5,200 t（含包层/偏滤器约 8,500 t）'],
      ['内部容积', '1,400 m³'],
      ['窗口', '44 个'],
    ],
  },
  {
    id: 'tf',
    label: '环向场线圈',
    en: 'TF COILS · 18',
    layer: 'magnet',
    anchor: { R: 10.95, y: 1.8, phiOffset: 0.76 },
    summary: '18 个 D 形超导线圈环绕真空室，产生约束带电粒子的环向磁场；每个高 17 m、宽 9 m，是装置最大的磁体部件。',
    specs: [
      ['数量 / 尺寸', '18 个 · 17 × 9 m'],
      ['单重', '约 310–330 t（官网两页口径）'],
      ['最大磁场', '11.8 T'],
      ['储能', '41 GJ'],
    ],
  },
  {
    id: 'cs',
    label: '中心螺线管',
    en: 'CENTRAL SOLENOID · 6 MODULES',
    layer: 'magnet',
    anchor: { R: 1.95, y: 6.9, phiOffset: -0.12 },
    summary: '位于轴心的 6 个独立超导线圈模块像变压器的初级绕组，感应并维持 15 MA 的等离子体电流。',
    specs: [
      ['模块', '6 个独立线圈包'],
      ['线圈堆叠 / 含结构', '13 m / 18 m'],
      ['最大磁场 / 储能', '13 T / 6.4 GJ'],
      ['轴向预紧力', '约 60 MN'],
    ],
  },
  {
    id: 'cryostat',
    label: '杜瓦',
    en: 'CRYOSTAT · 16,000 m³',
    layer: 'cryostat',
    anchor: { R: 14.05, y: 10.2, phiOffset: 0.78 },
    summary: '世界上最大的不锈钢高真空压力腔，为真空室与 4 K 超导磁体提供真空绝热环境；它不是反应堆的放射性包容屏障。',
    specs: [
      ['内径 / 高度', '28 m / 约 29–30 m'],
      ['重量 / 容积', '3,850 t / 16,000 m³'],
      ['底座', '1,250 t，总装最重单件'],
      ['真空', '设计 1 × 10⁻⁴ Pa'],
    ],
  },
];
