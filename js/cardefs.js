// Car roster. Model source: Sketchfab (see CREDITS in README). Specs are approximate real-world figures.
// front: which axis the raw model's nose points to. power kW, torque Nm, mass kg.
// prepared supercars + per-model prep hints (front axis of the raw model, paint material names, ...)
const READY = {
  lambo_aventador: { front: '+x' }, lambo_huracan: { front: '-z' }, lambo_revuelto: {}, lambo_urus: { paint: ['LLamborghini_UrusPHEVRewardRecycled_2024Paint_Material1'] },
  rr_wraith: {}, rr_ghost: { paint: ['primary_paint_shad'] }, bugatti_chiron: { front: '+x' },
  bugatti_veyron: { noPaint: true }, bugatti_divo: { noPaint: true }, u9: { noPaint: true }, m5f90: {}, amg_gt: { noPaint: true },
  cls218: { front: '-z' }, cls219: { noPaint: true }, mclaren_p1: { noPaint: true }, mclaren_720s: { noPaint: true }, mclaren_senna: { noPaint: true },
  c8: { noPaint: true }, zonda: { noPaint: true }, huayra: {}, laferrari: {}, sf90: {}, gt3rs: { noPaint: true }, jesko: {}, r35: {}, fordgt: {}, r8: { noPaint: true },
  dbs: {}, f40: {}, mk5: {}, mustang: { noPaint: true }, challenger: {}, g63: {}, m4: {}, rs6: {}, nevera: { noPaint: true },
  tesla_roadster: { front: '-z', paint: ['Paint1Mtl'] }, maybach_gls: { front: '-z', paint: ['Body.3', 'Body.7', 'secondary'], jump: true }, // jump: SPACE / ПРЫЖОК button makes the car hop
};

// Official manufacturer figures: [0-100 km/h in seconds, top speed km/h] (limited speeds with the factory
// performance package where one exists). vehicle.js calibrates every car to hit exactly these on a flat straight,
// whatever the driver aids. Figures for cars never officially timed (race / concept cars) are the published claims.
export const OFFICIAL = {
  ae86: [8.5, 200], s15: [5.9, 250], rx7: [5.3, 250], m3e46: [5.2, 250], evox: [5.0, 242], r32: [5.6, 250],
  supra: [4.9, 250], r34: [4.9, 250], nsx: [5.0, 270], p930: [5.2, 260], one1: [2.8, 440],
  lambo_aventador: [2.8, 350], lambo_huracan: [2.9, 325], lambo_revuelto: [2.5, 350], lambo_urus: [3.4, 312],
  rr_phantom: [5.4, 250], rr_wraith: [4.6, 250], rr_ghost: [4.8, 250],
  bugatti_chiron: [2.4, 420], bugatti_veyron: [2.5, 431], bugatti_divo: [2.4, 380], u9: [2.36, 496],
  m5f90: [3.3, 305], amg_gt: [3.2, 325], cls218: [4.4, 300], cls219: [4.5, 250],
  mclaren_p1: [2.8, 350], mclaren_720s: [2.9, 341], mclaren_senna: [2.8, 340], c8: [2.9, 312],
  zonda: [3.6, 345], huayra: [2.7, 350], laferrari: [2.9, 350], sf90: [2.5, 340], gt3rs: [3.2, 296],
  jesko: [2.5, 480], r35: [2.8, 315], fordgt: [3.0, 348], r8: [3.0, 290], dbs: [3.4, 340], viper: [4.3, 298],
  f40: [4.1, 324], mk5: [4.1, 250], mustang: [4.8, 250], challenger: [3.9, 320], g63: [4.5, 240], m4: [3.9, 290],
  rs6: [3.6, 305], tesla_roadster: [2.1, 400], maybach_gls: [4.9, 250], nevera: [1.97, 412],
};
const official = (c) => (OFFICIAL[c.id] ? { ...c, t100: OFFICIAL[c.id][0], vtop: OFFICIAL[c.id][1] } : c);

export const CARS = [
  { id: 'ae86', src: 'ae86', name: 'Toyota AE86 Trueno', length: 4.18, front: '+z', drive: 'RWD', mass: 940, power: 96, torque: 149, redline: 7600, gears: [3.59, 2.02, 1.38, 1.0, 0.86], final: 4.3, grip: 1.0, sample: 'corolla1400hi2', cls: 'C', defaultColor: '#f2f2f2' },
  { id: 's15', src: 's15', name: 'Nissan Silvia S15', length: 4.45, front: '+x', noPaint: true, drive: 'RWD', mass: 1250, power: 184, torque: 275, redline: 7200, gears: [3.32, 1.9, 1.31, 1.0, 0.77, 0.69], final: 4.08, grip: 1.03, sample: 'impreza2002_engine', cls: 'B', defaultColor: '#e8b800' },
  { id: 'rx7', src: 'rx7', name: 'Mazda RX-7 FD', length: 4.29, front: '+z', drive: 'RWD', mass: 1280, power: 206, torque: 294, redline: 8000, gears: [3.48, 2.02, 1.39, 1.0, 0.72], final: 4.1, grip: 1.05, sample: 'alpha_romeo', cls: 'B', defaultColor: '#d10f0f' },
  { id: 'm3e46', src: 'm3e46', name: 'BMW M3 E46', length: 4.49, front: '+z', drive: 'RWD', mass: 1570, power: 252, torque: 365, redline: 8000, gears: [4.23, 2.53, 1.67, 1.23, 1.0, 0.83], final: 3.62, grip: 1.04, sample: 'porsche_engine', cls: 'B', defaultColor: '#2b4f9e' },
  { id: 'evox', src: 'evox', name: 'Mitsubishi Lancer Evo X', length: 4.5, front: '+z', drive: 'AWD', mass: 1520, power: 217, torque: 422, redline: 7000, gears: [2.86, 1.95, 1.38, 1.03, 0.8, 0.65], final: 4.3, grip: 1.08, sample: 'impreza2002_engine', cls: 'B', defaultColor: '#ececec' },
  { id: 'r32', src: 'r32', name: 'Nissan Skyline GT-R R32', length: 4.55, front: '+z', drive: 'AWD', mass: 1430, power: 206, torque: 355, redline: 8000, gears: [3.21, 1.93, 1.3, 1.0, 0.75], final: 4.11, grip: 1.07, sample: 'nsx', cls: 'B', defaultColor: '#5a5f66' },
  { id: 'supra', src: 'supra', name: 'Toyota Supra A80', length: 4.52, front: '+z', drive: 'RWD', mass: 1490, power: 239, torque: 431, redline: 6800, gears: [3.83, 2.36, 1.69, 1.31, 1.0, 0.79], final: 3.27, grip: 1.06, sample: 'viper2', cls: 'A', defaultColor: '#ff6a00' },
  { id: 'r34', src: 'r34', name: 'Nissan Skyline GT-R R34', length: 4.6, front: '+z', drive: 'AWD', mass: 1560, power: 246, torque: 392, redline: 8000, gears: [3.83, 2.36, 1.69, 1.31, 1.0, 0.79], final: 3.55, grip: 1.1, sample: 'nsx', cls: 'A', defaultColor: '#1f4fb8' },
  { id: 'nsx', src: 'nsx', name: 'Honda NSX-R', length: 4.43, front: '+z', drive: 'RWD', mass: 1270, power: 206, torque: 304, redline: 8300, gears: [3.07, 2.04, 1.52, 1.21, 0.97, 0.81], final: 4.24, grip: 1.1, sample: 'nsx', cls: 'A', defaultColor: '#f5f5f5' },
  { id: 'p930', src: 'p930', name: 'Porsche 911 Turbo (930)', length: 4.29, front: '+z', paint: ['Material.001', 'Material.009'], drive: 'RWD', mass: 1300, power: 221, torque: 412, redline: 6800, gears: [3.18, 1.83, 1.26, 0.93], final: 4.22, grip: 1.02, sample: 'porsche_engine', cls: 'A', defaultColor: '#1d1d1d' },
  { id: 'one1', src: 'one1', name: 'Koenigsegg One:1', length: 4.5, front: '+z', drive: 'RWD', mass: 1360, power: 1000, torque: 1371, redline: 8250, gears: [2.75, 1.94, 1.5, 1.21, 1.0, 0.85, 0.72], final: 3.0, grip: 1.25, sample: 'mclarenf1', cls: 'X', vtop: 440, defaultColor: '#e9e9e9' },
  ...supercars(),
].map(official).filter((c) => !globalThis.__APEX_CARS || globalThis.__APEX_CARS.includes(c.id)); // phone build ships a subset

// Supercars & hypercars (2nd batch). vtop (km/h) sets final drive + drag in vehicle.js. Specs ≈ real-world.
// G6/G7/G8: typical dual-clutch / auto ratios. Cars appear once their model is prepared (READY).
export function supercars(all = false) {
  const G7 = [3.13, 2.12, 1.55, 1.19, 0.96, 0.8, 0.66], G8 = [5.0, 3.2, 2.14, 1.72, 1.31, 1.0, 0.82, 0.64], G6 = [3.0, 2.0, 1.48, 1.17, 0.95, 0.79], EV = [2.2, 1.0];
  const V12 = 'mclarenf1', V8 = 'viper2', F6 = 'porsche_engine', I6 = 'nsx';
  const L = [
    ['lambo_aventador', 'Lamborghini Aventador SVJ', 4.94, 'AWD', 1525, 566, 720, 8700, G7, 350, 1.22, V12, 'X', '#9bd400'],
    ['lambo_huracan', 'Lamborghini Huracán EVO', 4.52, 'AWD', 1422, 470, 600, 8500, G7, 325, 1.2, V12, 'S', '#ff8a00'],
    ['lambo_revuelto', 'Lamborghini Revuelto', 4.95, 'AWD', 1772, 747, 725, 9500, G8, 350, 1.24, V12, 'X', '#e8e8e8'],
    ['lambo_urus', 'Lamborghini Urus SE', 5.12, 'AWD', 2505, 588, 950, 6800, G8, 312, 1.05, V8, 'S', '#f2c200'],
    ['rr_phantom', 'Rolls-Royce Phantom', 5.76, 'RWD', 2560, 420, 900, 6000, G8, 250, 0.95, V12, 'A', '#151515'],
    ['rr_wraith', 'Rolls-Royce Wraith', 5.28, 'RWD', 2440, 465, 870, 6000, G8, 250, 0.98, V12, 'A', '#2a2f3a'],
    ['rr_ghost', 'Rolls-Royce Ghost', 5.55, 'AWD', 2490, 441, 850, 6000, G8, 250, 0.97, V12, 'A', '#e9e6df'],
    ['bugatti_chiron', 'Bugatti Chiron', 4.54, 'AWD', 1995, 1103, 1600, 6900, G7, 440, 1.25, V12, 'X', '#1b3a8a'],
    ['bugatti_veyron', 'Bugatti Veyron Super Sport', 4.46, 'AWD', 1838, 883, 1500, 6400, G7, 431, 1.2, V12, 'X', '#e86a00'],
    ['bugatti_divo', 'Bugatti Divo', 4.64, 'AWD', 1961, 1103, 1600, 6700, G7, 380, 1.32, V12, 'X', '#3a4a55'],
    ['u9', 'Yangwang U9 Xtreme', 4.97, 'AWD', 2480, 2220, 3200, 16000, EV, 496, 1.3, V12, 'X', '#f4f4f4'],
    ['m5f90', 'BMW M5 Competition (F90)', 4.97, 'AWD', 1940, 460, 750, 7200, G8, 305, 1.1, V8, 'S', '#4a4f55'],
    ['amg_gt', 'Mercedes-AMG GT Black Series', 4.55, 'RWD', 1540, 537, 800, 7200, G7, 325, 1.22, V8, 'S', '#ff7a00'],
    ['cls218', 'Mercedes CLS 63 AMG (W218)', 4.94, 'RWD', 1870, 430, 800, 6500, G7, 300, 1.04, V8, 'A', '#121212'],
    ['cls219', 'Mercedes CLS 63 AMG (W219)', 4.91, 'RWD', 1905, 378, 630, 7200, G7, 270, 1.0, V8, 'A', '#b8bcc2'],
    ['mclaren_p1', 'McLaren P1', 4.59, 'RWD', 1490, 674, 900, 8500, G7, 350, 1.28, V8, 'X', '#ff6a00'],
    ['mclaren_720s', 'McLaren 720S', 4.54, 'RWD', 1419, 530, 770, 8500, G7, 341, 1.24, V8, 'S', '#ff8a00'],
    ['mclaren_senna', 'McLaren Senna', 4.74, 'RWD', 1309, 588, 800, 8250, G7, 340, 1.34, V8, 'X', '#e8e8e8'],
    ['c8', 'Chevrolet Corvette C8 Z06', 4.63, 'RWD', 1561, 500, 623, 8600, G8, 312, 1.2, V8, 'S', '#c4111a'],
    ['zonda', 'Pagani Zonda F', 4.43, 'RWD', 1230, 443, 760, 7600, G6, 345, 1.2, V12, 'S', '#b8bcc2'],
    ['huayra', 'Pagani Huayra R', 4.6, 'RWD', 1050, 625, 750, 9000, G6, 350, 1.35, V12, 'X', '#2b2b2b'],
    ['laferrari', 'Ferrari LaFerrari', 4.7, 'RWD', 1585, 708, 900, 9250, G7, 350, 1.28, V12, 'X', '#c4111a'],
    ['sf90', 'Ferrari SF90 Spider', 4.71, 'AWD', 1570, 735, 800, 8000, G8, 340, 1.27, V8, 'X', '#c4111a'],
    ['gt3rs', 'Porsche 911 GT3 RS (992)', 4.57, 'RWD', 1450, 386, 465, 9000, G7, 296, 1.3, F6, 'S', '#2c8fc9'],
    ['jesko', 'Koenigsegg Jesko', 4.61, 'RWD', 1390, 1195, 1500, 8500, [2.9, 2.2, 1.7, 1.38, 1.15, 0.98, 0.85, 0.75, 0.66], 480, 1.3, V8, 'X', '#f2f2f2'],
    ['r35', 'Nissan GT-R R35 (Pandem)', 4.69, 'AWD', 1720, 441, 652, 7100, G6, 315, 1.15, I6, 'A', '#e8e8e8'],
    ['fordgt', 'Ford GT (2017)', 4.76, 'RWD', 1385, 482, 746, 7000, G7, 348, 1.24, V8, 'S', '#1f4fb8'],
    ['r8', 'Audi R8 LMS GT3', 4.58, 'RWD', 1225, 430, 550, 8700, G6, 290, 1.38, F6, 'S', '#e8e8e8'],
    ['dbs', 'Aston Martin DBS Superleggera', 4.71, 'RWD', 1693, 533, 900, 7000, G8, 340, 1.12, V12, 'S', '#0e4d2c'],
    ['viper', 'Dodge Viper GTS', 4.49, 'RWD', 1535, 336, 664, 6000, G6, 298, 1.06, V8, 'A', '#1f4fb8'],
    ['f40', 'Ferrari F40', 4.36, 'RWD', 1100, 352, 577, 7750, [2.77, 1.95, 1.47, 1.14, 0.89], 324, 1.12, V8, 'A', '#c4111a'],
    ['mk5', 'Toyota GR Supra (A90)', 4.38, 'RWD', 1540, 285, 500, 6500, G8, 250, 1.08, I6, 'A', '#ff6a00'],
    ['mustang', 'Ford Mustang GT (2013)', 4.78, 'RWD', 1660, 313, 529, 7000, G6, 250, 1.0, V8, 'B', '#c4111a'],
    ['challenger', 'Dodge Challenger SRT Hellcat', 5.02, 'RWD', 2000, 527, 881, 6200, G8, 320, 1.0, V8, 'S', '#121212'],
    ['g63', 'Mercedes-AMG G 63', 4.87, 'AWD', 2560, 430, 850, 6500, [4.38, 2.86, 1.92, 1.37, 1.0, 0.82, 0.73, 0.6, 0.5], 240, 0.95, V8, 'A', '#121212'],
    ['m4', 'BMW M4 Competition (G82)', 4.79, 'RWD', 1725, 375, 650, 7200, G8, 290, 1.12, I6, 'A', '#2c8fc9'],
    ['rs6', 'Audi RS6 Avant (C8)', 5.0, 'AWD', 2075, 441, 800, 6800, G8, 305, 1.08, V8, 'A', '#4a4f55'],
    ['tesla_roadster', 'Tesla Roadster (2020)', 4.2, 'AWD', 1900, 950, 1600, 16000, EV, 400, 1.3, V12, 'X', '#c4111a'],
    ['maybach_gls', 'Mercedes-Maybach GLS 600', 5.21, 'AWD', 2785, 410, 730, 6500, [4.38, 2.86, 1.92, 1.37, 1.0, 0.82, 0.73, 0.6, 0.5], 250, 0.98, V8, 'A', '#1a1a1a'],
    ['nevera', 'Rimac Nevera', 4.75, 'AWD', 2300, 1427, 2360, 12000, EV, 412, 1.3, V12, 'X', '#2c8fc9'],
  ];
  return L.filter((c) => all || READY[c[0]]).map(([id, name, length, drive, mass, power, torque, redline, gears, vtop, grip, sample, cls, defaultColor]) => ({
    id, src: id, name, length, drive, mass, power, torque, redline, gears, final: 3.5, vtop, grip, sample, cls, defaultColor, ...READY[id],
  })).map(official);
}


export const PAINTS = [
  ['Pearl White', '#f2f2f2'], ['Super Black', '#121212'], ['Gunmetal', '#4a4f55'], ['Silver', '#b8bcc2'],
  ['Rosso', '#c4111a'], ['Bayside Blue', '#1f4fb8'], ['Midnight Purple', '#3a1f5c'], ['Racing Green', '#0e4d2c'],
  ['Sunburst Yellow', '#f2c200'], ['Orange', '#ff6a00'], ['Laguna Blue', '#2c8fc9'], ['Sunset Copper', '#9a4b22'],
];
