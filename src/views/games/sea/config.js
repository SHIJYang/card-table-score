/* 月牙堤 · 海域渲染 —— 参数总表
 * 文档「参数总表」里的数值全部集中在这里，着色器与主机侧只读这张表。
 * 单位：长度 m，时间 s，速度 m/s，吸收/散射 1/m。
 */

export const CFG = {
  /* 物理 */
  g: 9.81,
  ior: 1.333,
  seaLevel: 0,
  absorption: [0.42, 0.075, 0.035],
  scattering: [0.012, 0.018, 0.024],

  /* 谱：FFT 级联 */
  fftSize: 256,
  cascades: 4,
  sizes: [733, 157, 33.3, 7.1],
  depth: 500,
  choppiness: 0.9,
  foamBias: 0.58,
  foamGain: 3.0,
  foamDecay: 0.35,
  foamAdd: 2.5,
  /* 两套波系统：风浪 local + 涌浪 swell */
  systems: [
    { scale: 1.0, windSpeed: 7, windDeg: 25, fetchKm: 120, spreadBlend: 0.85, swell: 0.05, gamma: 3.3, shortWavesFade: 0.01 },
    { scale: 0.48, windSpeed: 6, windDeg: 5, fetchKm: 1200, spreadBlend: 1.0, swell: 0.9, gamma: 3.3, shortWavesFade: 0.1 },
  ],

  /* 水面网格 CDLOD */
  gridSize: 32,
  leafSize: 8,
  levels: 12,
  rangeFactor: 2.5,
  morphStart: 0.66,
  maxInstances: 1500,

  /* 水面材质 */
  backscatter: 0.035,
  sss: 1.0,
  refraction: 0.06,
  foamIntensity: 1.0,
  waterRoughness: 0.035,
  reflectionStrength: 1.0,
  ssr: 1,
  foamWeights: [0.35, 0.45, 0.5, 0.25],
  floorAmt: [0, 0.15, 0.5, 0.75],

  /* 海面细节（阵风 / 油膜 / 风纹） */
  windSpeed: 7,
  windDeg: 20.5,
  gustAmount: 1.0,
  slickAmount: 1.0,
  streakAmount: 1.0,
  foamCoverage: 1.0,

  /* 近岸涌浪 */
  period: 9,
  amplitude: 0.34,
  variation: 0.55,
  gamma: 0.78,
  breakSpan: 0.13,
  curl: 1.0,
  runup: 1.0,
  turbidity: 0.16,
  swashUp: 0.4,
  swashDown: 0.55,
  swashOvershoot: 1.2,
  beachSlope: 0.066,

  /* 破浪唇与浪花 */
  stationSpacing: 0.6,
  lipVerts: 20,

  /* 尾迹 */
  wakeN: 512,
  wakeCell: 0.4,
  wakeSponge: 22,
  wakeDepths: [1e6, 6, 1.8, 0.6],
  wakeTpl: { w: 32, h: 88, cell: 0.1 },

  /* 焦散 */
  causticLayers: [
    { res: 512, grid: 256, depths: [1.2, 4.0], cascade: 3, slopeLevel: 1 },
    { res: 256, grid: 128, depths: [3.0, 9.0], cascade: 2, slopeLevel: 0.5 },
  ],
  causticMargin: 0.35,
  causticStrength: 0.75,

  /* 水下光照烘焙 */
  uwN: 512,
  uwExtents: [128, 1024],

  /* 天空与大气 */
  atmosphere: {
    planetR: 6360e3, atmoR: 6460e3,
    rayleigh: [5.802e-3, 13.558e-3, 33.1e-3], rayleighH: 8e3,
    mie: 3.996e-3, mieExt: 4.440e-3, mieG: 0.8, mieH: 1.2e3,
    ozone: [0.650e-3, 1.881e-3, 0.085e-3],
    albedo: [0.06, 0.08, 0.10],
    sunIrradiance: 11,
    sunAngularRadius: 0.004675 * 1.15,
  },
  transmittanceLut: [256, 64],
  multiScatterLut: [32, 32],
  skyViewLut: [192, 108],
  envSize: 128,
  envMips: 6,
  envRefreshSec: 3,
  sunDeg: 0.5,

  weather: {
    clear: { name: '晴', coverage: 0.30, haze: 1.15 },
    few: { name: '少云', coverage: 0.46, haze: 1.45 },
    cloudy: { name: '多云', coverage: 0.62, haze: 1.90 },
    overcast: { name: '阴', coverage: 0.84, haze: 3.10 },
  },

  /* 后期 */
  exposure: 0.55,
  bloomLevels: 5,
  bloomThreshold: 1.0,
  renderScale: 1.0,

  /* 相机 */
  near: 0.1,
  far: 30000,

  /* 区域：方向贴图 380 m，岸线模拟 0.6 m × 512 = 307.2 m，都以冲浪带为中心 */
  dirMapSize: 512,
  dirMapExtent: 380,
  regionCenter: [0, -105],
  shoreN: 512,
  shoreCell: 0.6,

  /* 相机预设 */
  views: {
    beach: { name: '岸上', target: [0, 0.6, -26], yaw: 0.0, pitch: 0.13, dist: 40 },
    surf: { name: '冲浪带', target: [0, 0.5, -25], yaw: 0.6, pitch: 0.2, dist: 45 },
    underwater: { name: '水下', target: [0, 7.4, -75], yaw: 0.25, pitch: -1.0, dist: 10 },
    aerial: { name: '高空', target: [0, 0, -90], yaw: 0.0, pitch: 0.62, dist: 260 },
    bay: { name: '全景', target: [-18, 6, 6], yaw: 0.38, pitch: 0.27, dist: 235 },   // 月牙湾过山车默认全景
    station: { name: '站台', target: [-147, 31.5, 54], yaw: 2.45, pitch: 0.22, dist: 36 },
    trench: { name: '水下段', target: [36, -4.5, -28], yaw: 1.15, pitch: 0.06, dist: 22 },
  },
};

/* 可调参数（控制台直接改这里，引擎每帧读取） */
export const TUNE = {
  windSpeed: CFG.windSpeed,
  windDeg: CFG.windDeg,
  choppiness: CFG.choppiness,
  foamCoverage: CFG.foamCoverage,
  amplitude: CFG.amplitude,
  period: CFG.period,
  curl: CFG.curl,
  runup: CFG.runup,
  sunElevation: 32,
  sunAzimuth: 196,
  weather: 'clear',
  debugView: 0,
  seabed: 0, // 0 黄沙 / 1 黑 / 2 白（验收：折射是否真的取海底颜色）
  paused: false,
  boatSpeed: 5,
  ssr: 1,
  reflection: 1,
  sss: 1,
};

export const DEBUG_VIEWS = [
  '0 正常渲染', '1 背面标红', '2 法线', '3 泡沫量', '4 NaN 检测', '5 世界坐标与高度条纹',
  '6 水体路径长度', '7 折射取得的场景色', '8 水深', '9 场景深度', '10 SSR 权重',
  '11 三种泡沫来源', '12 折射图来源', '13 折射图覆盖度',
];
