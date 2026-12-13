/**
 * ============================================================================
 * Игра — новая графика (3D): мир под слоем 2D
 * ============================================================================
 * Загружается только во вкладке «Игра» и только если выбрана «новая графика»
 * (кнопка 3D/2D в шапке игры). Рисует через WebGL (three.js, лежит рядом в
 * vendor/) землю, море, дороги и стоянки, офис, гараж, дома, деревья, пляж.
 *
 * Камера — та же изометрия, что у старой графики: точка мира попадает ровно
 * в тот же пиксель экрана. Поэтому подписи, пузыри и нажатия остаются поверх
 * 3D на своих местах.
 *
 * Техника (машины, скутеры, мотоциклы) — 3D из тех же деталей, что у старой
 * графики (vehModel в game.js): кузов, кабина, окна, фары, колёса.
 * Люди — фигурки из частей (ноги, туловище, руки, голова) с теми же позами,
 * что у старой графики: стоит, идёт, сидит, с телефоном, чинит, на скутере…
 *
 * Свет — по времени Пхукета: утро, день, закат, вечер, ночь (светятся окна
 * и вывески). Качество подбирается само (телефон — проще), а если кадры
 * тормозят — ещё проще. Нет WebGL или видеокарта сбросилась — игра сама
 * возвращает старую графику.
 *
 * Координаты: x — плитка x, z — плитка y, y — высота (1 = плитка).
 * ============================================================================
 */
import * as THREE from './vendor/three.module.min.js';
import { RoundedBoxGeometry } from './vendor/RoundedBoxGeometry.js';
import { Font, JET_FONT } from './vendor/jetfont.js';

const S2 = 16 * Math.SQRT2;              // пикселей экрана на единицу мира при zoom 1
const PX = 1 / (S2 * Math.sqrt(3) / 2);  // единиц высоты на «пиксель» высоты старой графики
const WY = -0.1;                          // уровень моря
const DIR = new THREE.Vector3(1, 0, 1).normalize().multiplyScalar(Math.cos(Math.PI / 6)).setY(0.5); // на камеру: азимут 45°, высота 30°
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function ihash(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(ihash(xi, yi), ihash(xi + 1, yi), u), lerp(ihash(xi, yi + 1), ihash(xi + 1, yi + 1), u), v);
}
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- текстуры, нарисованные на canvas ---------- */
function canvasTex(w, h, draw, { srgb = true, rep = 1, seed = 1 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h, rng(seed));
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rep, rep);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function dots(g, w, h, r, n, cols, rmin, rmax, amin = 0.3, amax = 0.9) {
  for (let i = 0; i < n; i++) {
    const x = r() * w, y = r() * h, rad = rmin + (rmax - rmin) * r();
    g.fillStyle = cols[Math.floor(r() * cols.length)];
    g.globalAlpha = amin + (amax - amin) * r();
    for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) {
      if (x + dx < -rad || x + dx > w + rad || y + dy < -rad || y + dy > h + rad) continue;
      g.beginPath(); g.arc(x + dx, y + dy, rad, 0, Math.PI * 2); g.fill();
    }
  }
  g.globalAlpha = 1;
}
// Размер в плитках: UV у земли и полов — в плитках, repeat = 1 / (плиток на картинку)
function makeTextures() {
  const T = {};
  // Земля: светлый «шум» без цвета — цвет (трава, песок) даёт сама земля
  T.detail = canvasTex(512, 512, (g, w, h, r) => {
    g.fillStyle = '#ececec'; g.fillRect(0, 0, w, h);
    dots(g, w, h, r, 220, ['#f6f6f6', '#dadada'], 8, 26, 0.25, 0.45);
    dots(g, w, h, r, 5200, ['#ffffff', '#cfcfcf', '#bdbdbd', '#f2f2f2'], 0.6, 1.6, 0.35, 0.85);
    g.lineCap = 'round';
    for (let i = 0; i < 900; i++) {
      const x = r() * w, y = r() * h;
      g.strokeStyle = r() > 0.5 ? 'rgba(255,255,255,.5)' : 'rgba(150,150,150,.35)';
      g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 3, y - 3 - r() * 4); g.stroke();
    }
  }, { rep: 1 / 3, seed: 11 });
  T.asphalt = canvasTex(512, 512, (g, w, h, r) => {
    g.fillStyle = '#4a4e53'; g.fillRect(0, 0, w, h);
    dots(g, w, h, r, 150, ['#40444a', '#53585e'], 10, 40, 0.05, 0.1);
    dots(g, w, h, r, 9000, ['#5b6066', '#3c4045', '#686d73'], 0.5, 1.2, 0.2, 0.45);
    g.strokeStyle = 'rgba(28,28,31,.5)'; g.lineWidth = 1.3;
    for (let i = 0; i < 4; i++) {
      let x = r() * w, y = r() * h; g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 8; k++) { x += (r() - 0.5) * 40; y += (r() - 0.3) * 30; g.lineTo(x, y); }
      g.stroke();
    }
  }, { rep: 1 / 3, seed: 13 });
  T.pavers = canvasTex(512, 512, (g, w, h, r) => {
    g.fillStyle = '#a49b8b'; g.fillRect(0, 0, w, h);
    const n = 8, s = w / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const v = 200 + Math.floor(r() * 26);
      g.fillStyle = `rgb(${v},${v - 12},${v - 34})`;
      g.fillRect(i * s + 2, j * s + 2, s - 4, s - 4);
    }
    dots(g, w, h, r, 1500, ['#8a8478', '#e8dcc4'], 0.5, 1.2, 0.3, 0.6);
  }, { rep: 1 / 2, seed: 14 });
  T.oak = canvasTex(512, 512, (g, w, h, r) => {
    g.fillStyle = '#b98a5c'; g.fillRect(0, 0, w, h);
    const pw = w / 8;
    for (let i = 0; i < 8; i++) {
      let y = -r() * h;
      while (y < h) {
        const len = h * (0.3 + r() * 0.4), v = r() * 26 - 13;
        const grd = g.createLinearGradient(i * pw, 0, i * pw + pw, 0);
        grd.addColorStop(0, `rgb(${206 + v},${158 + v},${104 + v})`); grd.addColorStop(1, `rgb(${194 + v},${146 + v},${94 + v})`);
        g.fillStyle = grd; g.fillRect(i * pw + 1, y + 1, pw - 2, len - 2);
        for (let k = 0; k < 6; k++) { g.fillStyle = `rgba(120,80,40,${0.05 + r() * 0.08})`; g.fillRect(i * pw + 2 + r() * (pw - 6), y, 1.2, len); }
        y += len;
      }
    }
  }, { rep: 1 / 2, seed: 24 });
  T.carpet = canvasTex(256, 256, (g, w, h, r) => {
    g.fillStyle = '#3f8a6c'; g.fillRect(0, 0, w, h);
    dots(g, w, h, r, 6000, ['#4a9879', '#347559', '#52a083', '#2f6c52'], 0.5, 1.1, 0.4, 0.9);
  }, { rep: 1 / 1.5, seed: 31 });
  T.concrete = canvasTex(512, 512, (g, w, h, r) => {
    g.fillStyle = '#b4b6b6'; g.fillRect(0, 0, w, h);
    dots(g, w, h, r, 120, ['#a6a8a8', '#c4c6c6'], 10, 40, 0.2, 0.4);
    dots(g, w, h, r, 3000, ['#8f9191', '#d6d8d8'], 0.5, 1.2, 0.3, 0.7);
    g.strokeStyle = 'rgba(80,80,80,.45)'; g.lineWidth = 2; g.strokeRect(0, 0, w, h);
  }, { rep: 1 / 3, seed: 18 });
  T.bark = canvasTex(128, 128, (g, w, h, r) => {
    g.fillStyle = '#8b7356'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) {
      g.fillStyle = 'rgba(60,45,30,.55)'; g.fillRect(0, y, w, 4);
      g.fillStyle = 'rgba(190,170,140,.35)'; g.fillRect(0, y + 5, w, 3);
    }
    dots(g, w, h, r, 300, ['#6e5a42', '#a38b6c'], 0.8, 2, 0.3, 0.7);
  }, { seed: 19 });
  T.frond = canvasTex(256, 512, (g, w, h) => {
    // Лист пальмы: стебель по центру, перья в стороны (фон прозрачный)
    g.clearRect(0, 0, w, h);
    g.lineCap = 'round';
    for (let i = 0; i < 46; i++) {
      const t = i / 46, y = h * (0.04 + t * 0.94), len = w * 0.47 * Math.sin(Math.PI * (0.12 + t * 0.85)) ** 0.7;
      for (const s of [-1, 1]) {
        const grd = g.createLinearGradient(w / 2, y, w / 2 + s * len, y + len * 0.5);
        grd.addColorStop(0, '#3f7a2a'); grd.addColorStop(1, i % 3 ? '#6aa83c' : '#7fbf4a');
        g.strokeStyle = grd; g.lineWidth = 5 + 3 * (1 - t);
        g.beginPath(); g.moveTo(w / 2, y);
        g.quadraticCurveTo(w / 2 + s * len * 0.5, y + len * 0.12, w / 2 + s * len, y + len * 0.42); g.stroke();
      }
    }
    g.strokeStyle = '#4b6b2a'; g.lineWidth = 7;
    g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke();
  }, { seed: 20 });
  T.frond.wrapS = T.frond.wrapT = THREE.ClampToEdgeWrapping;
  T.frond.repeat.set(1, 1);
  // Рябь на воде: сумма синусов с целыми частотами — без швов
  T.waterN = (() => {
    const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
    const g = c.getContext('2d'), img = g.createImageData(N, N), r = rng(22);
    const waves = Array.from({ length: 9 }, () => ({ fx: Math.floor(r() * 7) - 3 || 1, fy: Math.floor(r() * 7) - 3 || 2, a: 0.4 + r(), p: r() * 6.28 }));
    const hgt = (x, y) => waves.reduce((s, w) => s + w.a * Math.sin((2 * Math.PI * (w.fx * x + w.fy * y)) / N + w.p), 0);
    const n = new THREE.Vector3();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = hgt(x + 1, y) - hgt(x - 1, y), dy = hgt(x, y + 1) - hgt(x, y - 1);
      n.set(-dx * 3, -dy * 3, 1).normalize();
      const i = (y * N + x) * 4;
      img.data[i] = (n.x * 0.5 + 0.5) * 255; img.data[i + 1] = (n.y * 0.5 + 0.5) * 255; img.data[i + 2] = (n.z * 0.5 + 0.5) * 255; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / 2.5, 1 / 2.5);
    return t;
  })();
  return T;
}
// Мягкое тёмное пятно — тень под техникой, когда настоящих теней нет (слабый телефон)
function blobTex() {
  return canvasTex(64, 64, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, 'rgba(0,0,0,1)'); grd.addColorStop(0.55, 'rgba(0,0,0,.8)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
  }, { srgb: false });
}
function textTex(text, { w = 512, h = 128, bg = '#3a2a1d', fg = '#ffb26b', size = 78, border = null } = {}) {
  return canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (border) { g.strokeStyle = border; g.lineWidth = 8; g.strokeRect(4, 4, w - 8, h - 8); }
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `800 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    g.fillText(text, w / 2, h / 2 + 4, w - 24);
  });
}

/* ---------- сборка геометрии: всё неподвижное — в несколько больших сеток ---------- */
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
function place(geo, x, y, z, ry = 0, rx = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _e.set(rx, ry, rz); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(sx, sy, sz);
  return geo.applyMatrix4(_m.compose(_p, _q, _s));
}
function paintGeo(geo, hex, jitter = 0, seed = 1) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  const k = jitter ? 1 + (ihash(seed, 7) - 0.5) * jitter : 1;
  for (let i = 0; i < n; i++) { a[i * 3] = c.r * k; a[i * 3 + 1] = c.g * k; a[i * 3 + 2] = c.b * k; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function merge(list) {
  let n = 0;
  const hasUV = list.every((g) => g.attributes.uv), hasC = list.some((g) => g.attributes.color);
  for (const g of list) n += g.attributes.position.count;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), U = hasUV ? new Float32Array(n * 2) : null, C = hasC ? new Float32Array(n * 3).fill(1) : null;
  let o = 0;
  for (const g of list) {
    const c = g.attributes.position.count;
    P.set(g.attributes.position.array, o * 3);
    if (g.attributes.normal) N.set(g.attributes.normal.array, o * 3);
    if (U) U.set(g.attributes.uv.array, o * 2);
    if (C && g.attributes.color) C.set(g.attributes.color.array, o * 3);
    o += c;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  if (U) out.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  if (C) out.setAttribute('color', new THREE.BufferAttribute(C, 3));
  out.computeBoundingSphere();
  return out;
}
// Простой сборщик треугольников (земля, полы, разметка)
class Builder {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; }
  // четырёхугольник a-b-c-d (по кругу); nrm — куда должен смотреть
  quad(a, b, c, d, nrm, ua, col) {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const flip = cr[0] * nrm[0] + cr[1] * nrm[1] + cr[2] * nrm[2] < 0;
    const order = flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
    const V = [a, b, c, d];
    for (const i of order) {
      this.p.push(V[i][0], V[i][1], V[i][2]);
      this.n.push(nrm[0], nrm[1], nrm[2]);
      this.u.push(ua[i][0], ua[i][1]);
      if (col) this.c.push(col.r, col.g, col.b);
    }
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    if (this.c.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    return g;
  }
}

/* =====================================================================
 * Создать 3D-мир. W — описание мира из game.js (карта, предметы, разметка).
 * ===================================================================== */
export function create3d({ stage, world: W, before, onLost }) {
  const { MW, MH, map, T: TT, OX, OY } = W;
  const tAt = (x, y) => (x < 0 || y < 0 || x >= MW || y >= MH ? TT.SEA : map[y * MW + x]);
  const isWater = (t) => t === TT.SEA || t === TT.SHALLOW;

  /* ---------- холст и качество ---------- */
  const canvas = document.createElement('canvas');
  canvas.className = 'gm-cv3';
  canvas.setAttribute('aria-hidden', 'true');
  stage.insertBefore(canvas, before || stage.firstChild);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', alpha: false });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  const coarse = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
  const small = Math.min(screen.width || 9999, screen.height || 9999) < 700;
  const cores = navigator.hardwareConcurrency || 4;
  // 2 — ПК: чётко, мягкие тени, вечером — свечение огней; 1 — телефон или слабый ПК; 0 — без теней и в 1×
  // (без свечения у фонарей — простой ореол: дёшево для телефона)
  const TIERS = [{ pr: 1, shadow: 0, bloom: false }, { pr: 1.5, shadow: 1024, bloom: false }, { pr: 2, shadow: 2048, bloom: true }];
  // для проверки и поддержки: localStorage gm.tier = 0 / 1 / 2 — качество зафиксировано, само не снижается
  let forced = null;
  try { const f = localStorage.getItem('gm.tier'); if (/^[012]$/.test(f || '')) forced = Number(f); } catch (e) { /* без хранилища */ }
  let tier = forced ?? (coarse || small || cores <= 4 ? 1 : 2);
  let lost = false;
  let gone = false; // выгрузили сами — потеря контекста ожидаема, это не сбой
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; if (!gone && onLost) onLost(); });

  const scene = new THREE.Scene();
  const root = new THREE.Group();   // весь мир (сдвигается в заставке)
  scene.add(root);
  const tx = makeTextures();
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  for (const t of Object.values(tx)) t.anisotropy = aniso;

  // Отражения: мягкое «небо» вокруг (один раз)
  {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const sky = new THREE.Scene();
    const geo = new THREE.SphereGeometry(50, 32, 16), p = geo.attributes.position, cols = [];
    const top = new THREE.Color('#5a9ae0'), hor = new THREE.Color('#eef6ff'), bot = new THREE.Color('#6f7d5c');
    for (let i = 0; i < p.count; i++) {
      const yy = p.getY(i) / 50;
      const c = yy > 0 ? hor.clone().lerp(top, Math.pow(yy, 0.55)) : hor.clone().lerp(bot, Math.min(1, -yy * 4));
      cols.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    sky.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    scene.environment = pmrem.fromScene(sky, 0.03).texture;
    pmrem.dispose(); geo.dispose();
  }

  /* ---------- материалы ---------- */
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const mats = {
    ground: std({ vertexColors: true, map: tx.detail, roughness: 0.96 }),
    water: std({ vertexColors: true, roughness: 0.14, metalness: 0, normalMap: tx.waterN, normalScale: new THREE.Vector2(0.1, 0.1), envMapIntensity: 0.9 }),
    road: std({ map: tx.asphalt, roughness: 0.92 }),
    lot: std({ map: tx.asphalt, color: '#c9c9cd', roughness: 0.9 }),
    pave: std({ map: tx.pavers, roughness: 0.88 }),
    wood: std({ map: tx.oak, roughness: 0.6 }),
    carpet: std({ map: tx.carpet, roughness: 1 }),
    conc: std({ map: tx.concrete, roughness: 0.85 }),
    lines: std({ vertexColors: true, roughness: 0.65, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    paint: std({ vertexColors: true, roughness: 0.8 }),
    gloss: std({ vertexColors: true, roughness: 0.32, metalness: 0.45 }),
    glass: std({ color: '#6fa7c2', roughness: 0.06, metalness: 0.25, emissive: '#ffb45a', emissiveIntensity: 0, envMapIntensity: 1.6 }),
    doorGlass: std({ color: '#cdeefa', roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.42, depthWrite: false }),
    bark: std({ map: tx.bark, roughness: 0.92 }),
    frond: std({ map: tx.frond, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.78 }),
    gold: std({ color: '#e7b53c', metalness: 1, roughness: 0.28 })
  };
  mats.palmBark = mats.bark.clone();   // ствол пальмы качается на ветру (у деревьев — нет)
  mats.leaf = mats.paint.clone();      // листва деревьев чуть шевелится
  mats.palmPaint = mats.paint.clone(); // кокосы — вместе с макушкой пальмы
  const lampMat = new THREE.MeshBasicMaterial({ color: '#cfcac0' });   // плафоны фонарей и лампочки у дверей: вечером горят

  /* ---------- вечерний свет и ветер: добавки к шейдерам ----------
   * Фонари и лампы в офисе не настоящие источники (их десятки — телефону тяжело), а «карта света»:
   * тёплые пятна, нарисованные один раз сверху на всю карту. Вечером цвет поверхности под пятном
   * добавляется к ней как свечение — асфальт, трава, машины и люди под фонарём становятся тёплыми.
   * Ветер — сдвиг вершин пальм и листвы по синусу (чем выше, тем сильнее); тени остаются на месте. */
  const LU = { uLamp: { value: null }, uLampK: { value: 0 }, uLampBox: { value: new THREE.Vector4() }, uLampY: { value: 0 }, uWind: { value: 0 } };
  function patch(m, { lamp = true, sway = '' } = {}) {
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, LU);
      let vs = sh.vertexShader, fs = sh.fragmentShader;
      if (sway) {
        vs = vs.replace('#include <common>', `#include <common>
uniform float uWind;`).replace('#include <begin_vertex>', `#include <begin_vertex>
{
  float hg = max(transformed.y, 0.0), k = 0.08 * hg * hg / 9.0;
  float ph = uWind * 1.15 + transformed.x * 0.35 + transformed.z * 0.27;
  float gust = 0.6 + 0.4 * sin(uWind * 0.31 + transformed.x * 0.05);
  transformed.x += k * gust * sin(ph);
  transformed.z += k * gust * 0.45 * cos(ph * 0.83);
${sway === 'frond' ? '  transformed.y += uv.y * uv.y * 0.035 * sin(uWind * 3.3 + transformed.x * 2.1 + transformed.z * 1.7);' : ''}
${sway === 'leaf' ? '  transformed += 0.012 * sin(uWind * 2.6 + transformed.x * 3.1 + transformed.z * 2.5 + transformed.y * 4.0) * vec3(1.0, 0.5, 0.8);' : ''}
}`);
      }
      if (lamp) {
        vs = vs.replace('#include <common>', `#include <common>
uniform vec4 uLampBox; uniform float uLampY; varying vec3 vLamp;`).replace('#include <fog_vertex>', `#include <fog_vertex>
{
  vec4 lw = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  lw = instanceMatrix * lw;
#endif
  lw = modelMatrix * lw;
  vLamp = vec3((lw.x - uLampBox.x) * uLampBox.z, (lw.z - uLampBox.y) * uLampBox.w, lw.y - uLampY);
}`);
        fs = fs.replace('#include <common>', `#include <common>
uniform sampler2D uLamp; uniform float uLampK; varying vec3 vLamp;`).replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * texture2D(uLamp, vLamp.xy).rgb * uLampK * (1.0 - smoothstep(1.4, 2.6, vLamp.y));`);
      }
      sh.vertexShader = vs; sh.fragmentShader = fs;
    };
    m.customProgramCacheKey = () => `kokon:${lamp ? 1 : 0}:${sway}`;
    return m;
  }
  const glowMats = [];   // светятся вечером: вывески, табло
  const glowMat = (map, k = 1) => { const m = std({ map, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: 0, roughness: 0.5 }); m.userData.glow = k; glowMats.push(m); return m; };

  /* ---------- пачки: одинаковый материал — одна сетка ---------- */
  const batches = new Map();
  function put(geo, mat, cast = true, recv = true) {
    if (mat.vertexColors && !geo.attributes.color) paintGeo(geo, '#ffffff');
    const key = `${mat.uuid}|${cast ? 1 : 0}${recv ? 1 : 0}`;
    let bt = batches.get(key);
    if (!bt) batches.set(key, bt = { mat, cast, recv, list: [] });
    bt.list.push(geo.index ? geo.toNonIndexed() : geo);
  }
  function flush(parent) {
    for (const bt of batches.values()) {
      const m = new THREE.Mesh(merge(bt.list), bt.mat);
      m.castShadow = bt.cast; m.receiveShadow = bt.recv;
      m.matrixAutoUpdate = false; m.updateMatrix();
      parent.add(m);
    }
    batches.clear();
  }
  const RB = (w, h, d, r) => (r > 0 ? new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 2, h / 2, d / 2)) : new THREE.BoxGeometry(w, h, d));
  // Коробка по нижней грани: центр (x, z), низ y0
  function bx(w, h, d, x, y0, z, color, { r = 0.015, mat = mats.paint, ry = 0, cast = true } = {}) {
    const g = place(RB(w, h, d, r), x, y0 + h / 2, z, ry);
    if (color) paintGeo(g, color);
    put(g, mat, cast);
    return g;
  }
  const cyl = (rt, rb, h, seg = 12) => new THREE.CylinderGeometry(rt, rb, h, seg);

  /* ---------- поля: «суша», «песок» — размытые по соседям плиток ---------- */
  function field(fn, sigma) {
    const P = 14, w = MW + 2 * P, h = MH + 2 * P;
    const a = new Float32Array(w * h), tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = fn(x - P, y - P);
    const R = Math.ceil(sigma * 3), k = [];
    let ks = 0;
    for (let i = -R; i <= R; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); ks += v; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -R; i <= R; i++) s += a[y * w + clamp(x + i, 0, w - 1)] * k[i + R];
      tmp[y * w + x] = s / ks;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -R; i <= R; i++) s += tmp[clamp(y + i, 0, h - 1) * w + x] * k[i + R];
      a[y * w + x] = s / ks;
    }
    return (fx, fz) => {
      const gx = clamp(fx - 0.5 + P, 0, w - 1.001), gz = clamp(fz - 0.5 + P, 0, h - 1.001);
      const x0 = Math.floor(gx), z0 = Math.floor(gz), u = gx - x0, v = gz - z0, i = z0 * w + x0;
      return lerp(lerp(a[i], a[i + 1], u), lerp(a[i + w], a[i + w + 1], u), v);
    };
  }
  const land = field((x, y) => (isWater(tAt(x, y)) ? 0 : 1), 0.85);
  const sandy = field((x, y) => { const t = tAt(x, y); return t === TT.SAND || isWater(t) ? 1 : 0; }, 0.6);
  const heightOf = (m) => -0.6 + 0.6 * smooth(0.06, 0.5, m);

  /* ---------- земля и море ---------- */
  {
    const X0 = -14, Z0 = -14, X1 = MW + 14, Z1 = MH + 14, ST = 0.5;
    const nx = Math.round((X1 - X0) / ST) + 1, nz = Math.round((Z1 - Z0) / ST) + 1;
    const pos = new Float32Array(nx * nz * 3), col = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2), hs = new Float32Array(nx * nz);
    const grassA = new THREE.Color('#5c9a3a'), grassB = new THREE.Color('#77ad49'), grassC = new THREE.Color('#4a8530');
    const sandDry = new THREE.Color('#ead3a0'), sandWet = new THREE.Color('#c4a874'), c = new THREE.Color(), g = new THREE.Color();
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      const x = X0 + ix * ST, z = Z0 + iz * ST, i = iz * nx + ix;
      const m = land(x, z), h = heightOf(m);
      hs[i] = h;
      pos[i * 3] = x; pos[i * 3 + 1] = h; pos[i * 3 + 2] = z;
      uv[i * 2] = x; uv[i * 2 + 1] = z;
      const n1 = vnoise(x * 0.28, z * 0.28), n2 = vnoise(x * 1.1 + 40, z * 1.1 + 40);
      g.copy(grassA).lerp(grassB, smooth(0.35, 0.75, n1)).lerp(grassC, smooth(0.6, 0.9, n2) * 0.6);
      const s = smooth(0.32, 0.68, sandy(x, z) + (n2 - 0.5) * 0.22);
      c.copy(g).lerp(sandDry, s);
      if (h < 0.01) c.lerp(sandWet, smooth(0.01, -0.12, h));
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    const idx = [];
    for (let iz = 0; iz < nz - 1; iz++) for (let ix = 0; ix < nx - 1; ix++) {
      const i = iz * nx + ix;
      // клетки целиком под водой не рисуем — их всё равно закрывает море
      if (Math.max(hs[i], hs[i + 1], hs[i + nx], hs[i + nx + 1]) < WY - 0.06) continue;
      idx.push(i, i + nx, i + 1, i + 1, i + nx, i + nx + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const ground = new THREE.Mesh(geo, mats.ground);
    ground.receiveShadow = true;
    root.add(ground);

    // Море: бирюза у берега → синее вдали, светлая кромка пены у песка
    // у моря сетка вдвое реже: цвет плавный, а треугольников меньше
    const xs = [-90, -50, -30], zs = [-90, -50, -30];
    for (let x = X0; x <= X1 + 1e-6; x += ST * 2) xs.push(x);
    for (let z = Z0; z <= Z1 + 1e-6; z += ST * 2) zs.push(z);
    xs.push(MW + 30, MW + 50, MW + 90); zs.push(MH + 30, MH + 50, MH + 90);
    const wx = xs.length, wz = zs.length;
    const wp = new Float32Array(wx * wz * 3), wc = new Float32Array(wx * wz * 3), wu = new Float32Array(wx * wz * 2);
    const deep = new THREE.Color('#0b4a80'), mid = new THREE.Color('#148fb3'), shallow = new THREE.Color('#47cdc6'), foam = new THREE.Color('#e4faf6');
    for (let iz = 0; iz < wz; iz++) for (let ix = 0; ix < wx; ix++) {
      const x = xs[ix], z = zs[iz], i = iz * wx + ix;
      const m = land(x, z);
      wp[i * 3] = x; wp[i * 3 + 1] = WY; wp[i * 3 + 2] = z;
      wu[i * 2] = x; wu[i * 2 + 1] = z;
      c.copy(deep).lerp(mid, smooth(0.0, 0.16, m)).lerp(shallow, smooth(0.14, 0.38, m));
      c.lerp(foam, smooth(0.3, 0.37, m) * 0.55);
      wc[i * 3] = c.r; wc[i * 3 + 1] = c.g; wc[i * 3 + 2] = c.b;
    }
    const widx = [];
    for (let iz = 0; iz < wz - 1; iz++) for (let ix = 0; ix < wx - 1; ix++) {
      const i = iz * wx + ix;
      widx.push(i, i + wx, i + 1, i + 1, i + wx, i + wx + 1);
    }
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.BufferAttribute(wp, 3));
    wgeo.setAttribute('color', new THREE.BufferAttribute(wc, 3));
    wgeo.setAttribute('uv', new THREE.BufferAttribute(wu, 2));
    const wn = new Float32Array(wx * wz * 3);
    for (let i = 0; i < wx * wz; i++) wn[i * 3 + 1] = 1;
    wgeo.setAttribute('normal', new THREE.BufferAttribute(wn, 3));
    wgeo.setIndex(widx);
    const water = new THREE.Mesh(wgeo, mats.water);
    water.receiveShadow = true;
    root.add(water);
  }

  /* ---------- дороги, стоянки, тротуары, полы ---------- */
  // [высота верха, материал]; у поднятых — бордюр (боковины)
  const SURF = {
    [TT.ROAD]: [0.012, mats.road], [TT.LOT]: [0.018, mats.lot], [TT.PAVE]: [0.055, mats.pave],
    [TT.WOOD]: [0.07, mats.wood], [TT.CARPET]: [0.07, mats.carpet], [TT.CONC]: [0.05, mats.conc]
  };
  const topAt = (x, y) => { const s = SURF[tAt(x, y)]; return s ? s[0] : 0; };
  const floorAt = (x, z) => topAt(Math.floor(x), Math.floor(z));
  const groundAt = (x, z) => (SURF[tAt(Math.floor(x), Math.floor(z))] ? floorAt(x, z) : Math.max(heightOf(land(x, z)), WY - 0.05));
  {
    const per = new Map();
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const s = SURF[tAt(x, y)];
      if (!s) continue;
      const [top, mat] = s;
      let bld = per.get(mat);
      if (!bld) per.set(mat, bld = new Builder());
      bld.quad([x, top, y], [x, top, y + 1], [x + 1, top, y + 1], [x + 1, top, y], [0, 1, 0], [[x, y], [x, y + 1], [x + 1, y + 1], [x + 1, y]]);
      // боковины там, где сосед ниже
      const side = (nx, ny, a, c, nrm) => {
        const ns = SURF[tAt(nx, ny)], nt = ns ? ns[0] : -0.3;
        if (nt >= top - 1e-4) return;
        const len = Math.hypot(c[0] - a[0], c[1] - a[1]), u0 = a[0] + a[1];
        bld.quad([a[0], nt, a[1]], [c[0], nt, c[1]], [c[0], top, c[1]], [a[0], top, a[1]], nrm, [[u0, nt], [u0 + len, nt], [u0 + len, top], [u0, top]]);
      };
      side(x, y - 1, [x, y], [x + 1, y], [0, 0, -1]);
      side(x, y + 1, [x, y + 1], [x + 1, y + 1], [0, 0, 1]);
      side(x - 1, y, [x, y], [x, y + 1], [-1, 0, 0]);
      side(x + 1, y, [x + 1, y], [x + 1, y + 1], [1, 0, 0]);
    }
    for (const [mat, bld] of per) {
      const m = new THREE.Mesh(bld.geo(), mat);
      m.receiveShadow = true;
      m.castShadow = mat !== mats.road && mat !== mats.lot;
      root.add(m);
    }
  }
  /* ---------- разметка ---------- */
  {
    const bl = new Builder();
    const WHITE = new THREE.Color('#ece8da'), YEL = new THREE.Color('#f2c230'), DARK = new THREE.Color('#2b2b2b');
    const stripe = (x0, z0, x1, z1, w, col) => {
      const L = Math.hypot(x1 - x0, z1 - z0);
      if (L < 1e-4) return;
      const nx = (-(z1 - z0) / L) * w / 2, nz = ((x1 - x0) / L) * w / 2;
      const y = Math.max(floorAt((x0 + x1) / 2, (z0 + z1) / 2), floorAt(x0, z0)) + 0.003;
      bl.quad([x0 - nx, y, z0 - nz], [x1 - nx, y, z1 - nz], [x1 + nx, y, z1 + nz], [x0 + nx, y, z0 + nz], [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]], col);
    };
    const road = (x, y) => tAt(x, y) === TT.ROAD;
    const natural = (x, y) => !SURF[tAt(x, y)];
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      if (!road(x, y)) continue;
      const along = road(x - 1, y) || road(x + 1, y), across = road(x, y - 1) || road(x, y + 1);
      if (along && !across) stripe(x + 0.25, y + 0.5, x + 0.75, y + 0.5, 0.06, WHITE);
      if (across && !along) stripe(x + 0.5, y + 0.25, x + 0.5, y + 0.75, 0.06, WHITE);
      // кромка дороги — только там, где рядом трава или песок (у въездов линии нет)
      if (natural(x, y - 1)) stripe(x, y + 0.07, x + 1, y + 0.07, 0.035, WHITE);
      if (natural(x, y + 1)) stripe(x, y + 0.93, x + 1, y + 0.93, 0.035, WHITE);
      if (natural(x - 1, y)) stripe(x + 0.07, y, x + 0.07, y + 1, 0.035, WHITE);
      if (natural(x + 1, y)) stripe(x + 0.93, y, x + 0.93, y + 1, 0.035, WHITE);
    }
    for (const [x0, z0, x1, z1, kind] of W.marks || []) {
      if (kind === 'w') { stripe(x0, z0, x1, z1, 0.045, WHITE); continue; }
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / 0.7));
      for (let i = 0; i < n; i += 2) stripe(lerp(x0, x1, i / n), lerp(z0, z1, i / n), lerp(x0, x1, (i + 1) / n), lerp(z0, z1, (i + 1) / n), 0.05, YEL);
    }
    // полоса у ворот гаража
    for (let i = 0; i < 10; i++) stripe(12 + i * 0.3, 24.85, 12.3 + i * 0.3, 24.85, 0.12, i % 2 ? DARK : YEL);
    const m = new THREE.Mesh(bl.geo(), mats.lines);
    m.receiveShadow = true;
    root.add(m);
    // круглый светлый ковёр у дивана (как в первом макете) и буква P на стоянке
    const rug = new THREE.Mesh(new THREE.CircleGeometry(0.95, 40).rotateX(-Math.PI / 2), std({ color: '#e7d9c4', roughness: 1 }));
    rug.position.set(12.75, floorAt(12, 13) + 0.006, 13.6); rug.receiveShadow = true;
    root.add(rug);
    const pTex = canvasTex(256, 256, (g, w, h) => {
      g.clearRect(0, 0, w, h); g.fillStyle = 'rgba(244,244,240,.9)';
      g.font = '900 200px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('P', w / 2, h / 2 + 10);
    });
    pTex.wrapS = pTex.wrapT = THREE.ClampToEdgeWrapping;
    const pm = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1).rotateX(-Math.PI / 2).rotateY(Math.PI / 4), std({ map: pTex, transparent: true, roughness: 0.6, depthWrite: false }));
    pm.position.set(25.0, floorAt(25, 19) + 0.006, 19.0); pm.receiveShadow = true;
    root.add(pm);
  }

  /* ---------- здания и предметы ---------- */
  const dyn = { safes: {}, desks: {} };
  const H = (px) => px * PX;   // «пиксели высоты» старой графики → единицы
  const wallFix = W.wallFix || {};
  function wall3(d) {
    const ax = Math.abs(d.x1 - d.x0) > 0, len = Math.hypot(d.x1 - d.x0, d.y1 - d.y0);
    const th = 0.14, L = len + th, HH = H(d.h), color = wallFix[d.color] || d.color, cap = wallFix[d.cap] || d.cap;
    const cx = (d.x0 + d.x1) / 2, cz = (d.y0 + d.y1) / 2;
    // u — вдоль стены (−L/2…L/2), y0…y1 — высота
    const seg = (u0, u1, y0, y1, col, mat = mats.paint, t = th) => {
      const g = new THREE.BoxGeometry(u1 - u0, y1 - y0, t);
      const um = (u0 + u1) / 2;
      place(g, ax ? cx + um : cx, (y0 + y1) / 2, ax ? cz : cz + um, ax ? 0 : Math.PI / 2);
      if (col) paintGeo(g, col);
      put(g, mat);
    };
    if (d.window && HH > 0.8) {
      const a = -len / 2 + len * 0.22, b = -len / 2 + len * 0.78, y0 = H(9), y1 = HH - H(6);
      seg(-L / 2, a, 0, HH, color); seg(b, L / 2, 0, HH, color);
      seg(a, b, 0, y0, color); seg(a, b, y1, HH, color);
      seg(a, b, y0, y1, null, mats.glass, 0.04);
      seg(a - 0.02, b + 0.02, y0 - 0.02, y0 + H(1), cap, mats.paint, th + 0.07);   // подоконник
    } else seg(-L / 2, L / 2, 0, HH, color);
    seg(-L / 2 - 0.02, L / 2 + 0.02, HH, HH + H(2), cap, mats.paint, th + 0.04);   // верх стены
  }
  function door3() {
    const y = 16, top = H(22), cap = wallFix['#a8916b'] || '#a8916b';
    bx(0.06, H(26), 0.16, 16.02, 0, y, '#9aa1a9', { mat: mats.gloss }); bx(0.06, H(26), 0.16, 16.98, 0, y, '#9aa1a9', { mat: mats.gloss });
    bx(1, H(4), 0.18, 16.5, top, y, cap);
    const mk = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, top, 0.03), mats.doorGlass); m.position.set(16.5, top / 2, y); root.add(m); return m; };
    dyn.door = { l: mk(), r: mk(), v: -1 };
  }
  function sign3(d) {
    const len = d.text.length;
    // щит вдоль стены (к улице, лицом на юг), а не наискосок
    const w = clamp(0.32 * len + 0.4, 1.2, 3.2), h = 0.48, y0 = Math.max(H(d.h - 13), 1.2), ry = 0;
    const tex = textTex(d.text, { bg: d.bg, fg: d.fg, w: Math.round((128 * w) / h), h: 128, size: 76 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), glowMat(tex, 0.9));
    m.position.set(d.x, y0 + h / 2, d.y); m.rotation.y = ry; m.castShadow = true;
    m.position.x += 0.035 * Math.sin(ry); m.position.z += 0.035 * Math.cos(ry);
    root.add(m);
    bx(w + 0.06, h + 0.06, 0.05, d.x, y0 - 0.03, d.y, '#2b2f36', { ry });
    // стойки
    const dx = Math.cos(ry) * (w / 2 - 0.2), dz = -Math.sin(ry) * (w / 2 - 0.2);
    for (const k of [-1, 1]) bx(0.05, y0, 0.05, d.x + dx * k, 0, d.y + dz * k, '#555a61', { r: 0 });
  }
  function box3(d) {
    const fl = floorAt(d.x, d.y);
    bx(d.lx, H(d.h), d.ly, d.x, fl + H(d.z || 0), d.y, d.c, { r: Math.min(0.03, d.lx / 4, d.ly / 4) });
  }
  function desk3(d) {
    // как в первом макете: светлая столешница, серые металлические боковины, большой монитор, кресло на крестовине
    const fl = floorAt(d.x, d.y), top = fl + H(6);
    bx(0.92, 0.04, 0.46, d.x, top - 0.04, d.y, null, { r: 0.01, mat: mats.wood });
    for (const ox of [-0.42, 0.42]) bx(0.03, top - 0.04 - fl, 0.4, d.x + ox, fl, d.y, '#c3c8cf', { r: 0.005, mat: mats.gloss });
    bx(0.82, 0.12, 0.012, d.x, top - 0.17, d.y + 0.17, '#c3c8cf', { r: 0, mat: mats.gloss });   // панель спереди
    // монитор смотрит на сотрудника (к стене), к нам — его спина с огоньком
    bx(0.14, 0.012, 0.09, d.x, top, d.y - 0.12, '#1b1e23', { r: 0 });
    bx(0.025, 0.1, 0.025, d.x, top, d.y - 0.12, '#1b1e23', { r: 0 });
    bx(0.42, 0.26, 0.025, d.x, top + 0.07, d.y - 0.12, '#15171b', { r: 0.008 });
    bx(0.24, 0.012, 0.08, d.x + 0.02, top, d.y - 0.24, '#e5e7eb', { r: 0 });                 // клавиатура
    bx(0.13, 0.006, 0.17, d.x - 0.3, top, d.y + 0.06, '#fbfbf6', { r: 0, cast: false });     // бумаги
    // кресло сотрудника (сидит спиной к стене, лицом к столу и к нам): крестовина на колёсиках
    const cz = d.y - 0.64;
    for (let k = 0; k < 5; k++) {
      const a = k * 1.2566, g = place(new THREE.BoxGeometry(0.15, 0.018, 0.022), d.x + Math.cos(a) * 0.075, fl + 0.012, cz - Math.sin(a) * 0.075, a);
      paintGeo(g, '#1b1e23'); put(g, mats.gloss);
    }
    bx(0.035, 0.1, 0.035, d.x, fl + 0.02, cz, '#9ca3af', { r: 0, mat: mats.gloss });
    bx(0.28, 0.05, 0.26, d.x, fl + 0.115, cz, '#1f2937', { r: 0.02 });
    bx(0.28, 0.27, 0.05, d.x, fl + 0.15, cz - 0.14, '#1f2937', { r: 0.02 });
    const led = std({ color: '#0d2230', emissive: '#4fd2ff', emissiveIntensity: 0 });
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, 0.006), led);
    m.position.set(d.x + 0.12, top + 0.27, d.y - 0.12 + 0.015);
    root.add(m);
    dyn.desks[d.id] = led;
  }
  // стул клиента перед столом: спинкой к нам
  function chair3(d) {
    const fl = floorAt(d.x, d.y);
    for (const [ox, oz] of [[-0.1, -0.1], [0.1, -0.1], [-0.1, 0.1], [0.1, 0.1]]) bx(0.018, 0.17, 0.018, d.x + ox, fl, d.y + oz, '#9ca3af', { r: 0, mat: mats.gloss });
    bx(0.25, 0.035, 0.24, d.x, fl + 0.17, d.y, '#f97316', { r: 0.012 });
    bx(0.25, 0.2, 0.03, d.x, fl + 0.2, d.y + 0.11, '#f97316', { r: 0.012 });
  }
  // шкаф для документов: серый металл, ящики с ручками
  function cabinet3(d) {
    const fl = floorAt(d.x, d.y), h = H(13);
    bx(0.5, h, 0.3, d.x, fl, d.y, '#9ca3af', { r: 0.01, mat: mats.gloss });
    for (let k = 0; k < 3; k++) {
      const y = fl + 0.06 + k * (h - 0.08) / 3;
      bx(0.46, 0.006, 0.006, d.x, y + (h - 0.08) / 3 - 0.01, d.y + 0.152, '#6b7280', { r: 0, cast: false });
      bx(0.12, 0.018, 0.016, d.x, y + 0.08, d.y + 0.155, '#e5e7eb', { r: 0, mat: mats.gloss, cast: false });
    }
  }
  // перегородка между офисом и финансами: белая, со светлой деревянной крышкой
  function partition3(d) {
    const fl = floorAt(d.x, d.y), h = H(8);
    bx(0.18, h, d.ly, d.x, fl, d.y, '#f7f5f0', { r: 0.02 });
    bx(0.24, 0.035, d.ly + 0.04, d.x, fl + h, d.y, null, { r: 0.01, mat: mats.wood });
  }
  function sofa3(d) {
    // бирюзовый диван с подушками, как в первом макете
    const fl = floorAt(d.x, d.y), c = '#0f766e', cu = '#14b8a6';
    bx(0.5, H(3), 1.5, d.x, fl, d.y, c, { r: 0.05 });
    bx(0.14, H(9), 1.5, d.x - 0.3, fl, d.y, c, { r: 0.05 });
    for (const k of [-1, 1]) bx(0.56, H(6), 0.12, d.x - 0.02, fl, d.y + k * 0.74, c, { r: 0.04 });
    for (const k of [-1, 1]) {
      bx(0.42, 0.06, 0.66, d.x + 0.03, fl + H(3), d.y + k * 0.34, cu, { r: 0.03 });        // сиденье
      bx(0.1, 0.2, 0.62, d.x - 0.18, fl + H(3) + 0.04, d.y + k * 0.34, cu, { r: 0.04 });   // спинка
    }
  }
  function plant3(d) {
    // белый горшок и длинные листья
    const fl = floorAt(d.x, d.y), r = rng(Math.round(d.x * 100 + d.y));
    const pot = place(cyl(0.11, 0.085, 0.2, 14), d.x, fl + 0.1, d.y); paintGeo(pot, '#f5f0e6'); put(pot, mats.paint);
    const soil = place(cyl(0.1, 0.1, 0.01, 12), d.x, fl + 0.2, d.y); paintGeo(soil, '#4a3426'); put(soil, mats.paint);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + r() * 0.4, len = 0.22 + r() * 0.12;
      const g = new THREE.SphereGeometry(1, 6, 4).scale(0.035, len, 0.09);
      g.rotateX(0.55 + r() * 0.35).rotateY(a);
      place(g, d.x + Math.sin(a) * 0.08, fl + 0.24 + len * 0.6, d.y + Math.cos(a) * 0.08);
      paintGeo(g, ['#3f8a31', '#2f7d2c', '#4f9a3a'][i % 3]);
      put(g, mats.leaf);
    }
  }
  function safe3(d) {
    const fl = floorAt(d.x, d.y), hh = H(21);
    bx(0.93, hh, 0.75, d.x, fl, d.y, '#69727e', { mat: mats.gloss, r: 0.03 });
    const fz = d.y + 0.375;
    bx(0.66, hh * 0.62, 0.03, d.x, fl + hh * 0.18, fz + 0.012, '#7d8792', { mat: mats.gloss, r: 0.01 });
    const dial = place(cyl(0.07, 0.07, 0.03, 18), d.x - 0.05, fl + hh * 0.52, fz + 0.04, 0, Math.PI / 2); paintGeo(dial, '#e3e7ec'); put(dial, mats.gloss);
    bx(0.14, 0.025, 0.03, d.x + 0.2, fl + hh * 0.4, fz + 0.04, '#2e3238', { mat: mats.gloss, r: 0 });
    const coin = new THREE.InstancedMesh(cyl(0.085, 0.085, 0.034, 16), mats.gold, 28);
    coin.count = 0; coin.castShadow = true;
    root.add(coin);
    dyn.safes[d.id] = { mesh: coin, x: d.x, z: d.y, top: fl + hh, n: -1 };
  }
  function tv3(d) {
    const z = 10.07, y0 = H(9), y1 = H(25), w = d.x1 - d.x0, cx = (d.x0 + d.x1) / 2;
    bx(w + 0.06, y1 - y0, 0.05, cx, y0, z + 0.025, '#1c1f24', { r: 0.01 });
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256;
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = std({ color: '#000000', emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 1, roughness: 0.25 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.06, y1 - y0 - 0.06), mat);
    m.position.set(cx, (y0 + y1) / 2, z + 0.052);
    root.add(m);
    dyn.tv = { cv, tex, key: null };
  }
  function counter3(d) {
    const ry = Math.PI / 4, y0 = H(35), w = 0.95, h = 0.42;
    bx(0.04, y0 - H(26), 0.04, d.x, H(26), d.y, '#555a61', { r: 0 });
    bx(w + 0.05, h + 0.05, 0.05, d.x, y0 - 0.025, d.y, '#22303c', { ry, r: 0.01 });
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 112;
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = std({ color: '#000000', emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 1.1, roughness: 0.3 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(d.x + Math.sin(ry) * 0.03, y0 + h / 2, d.y + Math.cos(ry) * 0.03); m.rotation.y = ry;
    root.add(m);
    dyn.counter = { cv, tex, n: -1 };
  }
  function lift3(d) {
    const m = new THREE.Mesh(RB(1.1, H(2), 0.62, 0.02), std({ color: '#cfa22a', roughness: 0.45, metalness: 0.4 }));
    m.castShadow = true; m.receiveShadow = true;
    root.add(m);
    dyn.lift = { m, x: d.x, z: d.y, fl: floorAt(d.x, d.y), h: -1 };
  }
  function shelf3(d) {
    const fl = floorAt(d.x, d.y), hh = H(16), c = '#7c5a3a';
    for (const k of [-1, 1]) bx(0.15, hh, 0.04, d.x, fl, d.y + k * 0.78, c, { r: 0 });
    for (const yy of [0.05, hh * 0.45, hh * 0.9]) bx(0.15, 0.03, 1.56, d.x, fl + yy, d.y, c, { r: 0 });
    const cols = ['#e74c3c', '#3498db', '#f1c40f', '#bdc3c7', '#2ecc71', '#e67e22'];
    const r = rng(5);
    for (const yy of [0.08, hh * 0.45 + 0.03]) for (let i = 0; i < 6; i++) {
      const g = place(cyl(0.045, 0.045, 0.1 + r() * 0.06, 10), d.x + 0.01, fl + yy + 0.07, d.y - 0.65 + i * 0.26);
      paintGeo(g, cols[(i + (yy > 0.1 ? 2 : 0)) % cols.length]); put(g, mats.gloss);
    }
  }
  function tires3(d) {
    const fl = floorAt(d.x, d.y);
    for (let i = 0; i < 4; i++) {
      const g = place(new THREE.TorusGeometry(0.12, 0.055, 8, 18), d.x, fl + 0.055 + i * 0.11, d.y, 0, Math.PI / 2);
      paintGeo(g, '#232326'); put(g, mats.paint);
    }
  }
  // кофе и курилка у боковой двери сервиса: аппарат (лицом на восток), урна-пепельница, скамейка у стены
  function chill3(d) {
    const [mx, my] = d.machine, fl = floorAt(mx, my), hh = H(15), fx = mx + 0.13;
    bx(0.26, hh, 0.4, mx, fl, my, '#2b2f36', { r: 0.02, mat: mats.gloss });
    bx(0.012, H(1.4), 0.34, fx, fl + H(12.6), my, '#f97316', { r: 0 });                          // фирменная полоса
    const scr = new THREE.Mesh(new THREE.BoxGeometry(0.008, H(2), 0.13), std({ color: '#0c2230', emissive: '#7dd3fc', emissiveIntensity: 1.2 }));
    scr.position.set(fx + 0.004, fl + H(10.4), my - 0.06); root.add(scr);
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.016, 0.016), std({ color: '#000', emissive: '#4ade80', emissiveIntensity: 2 }));
    led.position.set(fx + 0.004, fl + H(10.4), my + 0.1); root.add(led);
    bx(0.03, H(5.2), 0.2, fx - 0.012, fl + H(2.4), my, '#111318', { r: 0.004 });                // ниша
    bx(0.07, 0.012, 0.18, fx + 0.02, fl + H(2.4), my, '#9ca3af', { r: 0.002, mat: mats.gloss });  // подставка
    // стопка стаканчиков сверху
    const cups = place(cyl(0.03, 0.024, 0.09, 12), mx - 0.02, fl + hh + 0.045, my + 0.11); paintGeo(cups, '#f4f1ea'); put(cups, mats.paint);
    // урна-пепельница: металлический цилиндр, сверху песок
    const [ux, uy] = d.urn, uf = floorAt(ux, uy);
    const urn = place(cyl(0.065, 0.075, H(9), 16), ux, uf + H(9) / 2, uy); paintGeo(urn, '#b6bcc4'); put(urn, mats.gloss);
    const sand = place(cyl(0.06, 0.06, 0.006, 16), ux, uf + H(9) + 0.003, uy); paintGeo(sand, '#57534e'); put(sand, mats.paint, false);
    // скамейка: доски на двух металлических опорах
    const [bxx, by] = d.bench, bf = floorAt(bxx, by);
    for (const dy of [-0.33, 0.33]) bx(0.18, H(4), 0.05, bxx, bf, by + dy, '#374151', { r: 0.006, mat: mats.gloss });
    for (const dx of [-0.07, 0, 0.07]) bx(0.06, H(1), 0.8, bxx + dx, bf + H(4), by, null, { r: 0.006, mat: mats.wood });
  }
  function beam3() {
    const y = 25, cap = '#80868d';
    bx(3.06, H(4), 0.16, 13.5, H(18), y, cap, { r: 0 });
    for (const x of [12, 15]) bx(0.08, H(22), 0.16, x, 0, y, '#80868d', { r: 0 });
    // свёрнутые ворота под балкой
    const g = place(cyl(0.09, 0.09, 2.9, 14), 13.5, H(18) - 0.06, y - 0.04, 0, 0, Math.PI / 2); paintGeo(g, '#9aa1a8'); put(g, mats.gloss);
  }
  function booth3(d) {
    const hh = H(9);
    bx(0.6, hh, 0.45, d.x, 0, d.y, '#f4efe4', { r: 0.02 });
    bx(0.4, hh * 0.4, 0.02, d.x, hh * 0.45, d.y + 0.235, null, { mat: mats.glass, r: 0 });
    bx(0.82, H(2), 0.64, d.x, H(12), d.y, '#d64535', { r: 0.02 });
    for (const [ox, oz] of [[-0.36, -0.27], [0.36, -0.27], [-0.36, 0.27], [0.36, 0.27]]) bx(0.035, H(12) - hh, 0.035, d.x + ox, hh, d.y + oz, '#ddd6c6', { r: 0 });
  }
  function house3(d) {
    const s = 1.3, hw = 0.85, r = rng(Math.round(d.x * 31 + d.y * 17));
    bx(1.42, 0.06, 1.42, d.x, -0.02, d.y, '#b9b2a3', { r: 0.01 });
    bx(s, hw, s, d.x, 0.04, d.y, d.c, { r: 0.02 });
    // крыша-шатёр с выносом
    const roof = place(new THREE.ConeGeometry(1.08, 0.62, 4, 1), d.x, 0.04 + hw + 0.31, d.y, Math.PI / 4);
    paintGeo(roof, d.roof); put(roof, mats.paint);
    const trim = place(new THREE.BoxGeometry(1.52, 0.05, 1.52), d.x, 0.04 + hw + 0.01, d.y); paintGeo(trim, shadeHex(d.roof, 0.7)); put(trim, mats.paint);
    // дверь (к улице на юг) и окна
    bx(0.24, 0.48, 0.03, d.x - 0.2, 0.04, d.y + s / 2 + 0.01, '#5a3b22', { r: 0.01 });
    put(place(new THREE.BoxGeometry(0.07, 0.035, 0.035), d.x - 0.2, 0.6, d.y + s / 2 + 0.03), lampMat, false, false);   // лампочка над дверью
    bx(0.3, 0.26, 0.03, d.x + 0.28, 0.36, d.y + s / 2 + 0.012, null, { mat: mats.glass, r: 0 });
    for (const oz of [-0.3, 0.3]) bx(0.03, 0.26, 0.3, d.x + s / 2 + 0.012, 0.36, d.y + oz, null, { mat: mats.glass, r: 0 });
    if (r() > 0.4) {   // кустик у дома
      for (let i = 0; i < 3; i++) {
        const g = new THREE.IcosahedronGeometry(0.14 + r() * 0.06, 1);
        place(g, d.x + s / 2 + 0.2, 0.12, d.y + 0.45 - i * 0.18); paintGeo(g, ['#3f7d2c', '#4c8f34', '#356b25'][i]); put(g, mats.paint);
      }
    }
  }
  function palm3(d) {
    const r = rng(Math.round((d.x * 13.7 + d.y * 7.3 + (d.seed || 0)) * 100));
    const h = 2.0 + clamp(((d.h || 20) - 16) / 30, 0, 1) * 1.4;
    const lean = [(d.lean || 1) * 0.35, 0.12];
    const base = new THREE.Vector3(d.x, floorAt(d.x, d.y), d.y);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(lean[0] * 0.2, h * 0.35, lean[1] * 0.2),
      new THREE.Vector3(lean[0] * 0.65, h * 0.7, lean[1] * 0.65), new THREE.Vector3(lean[0], h, lean[1])
    ]);
    const SEG = 10, RS = 6, geo = new THREE.TubeGeometry(curve, SEG, 0.075, RS, false);
    const pos = geo.attributes.position;
    for (let i = 0; i <= SEG; i++) {
      const c = curve.getPointAt(i / SEG), k = 1.3 - 0.55 * (i / SEG);
      for (let j = 0; j <= RS; j++) { const idx = i * (RS + 1) + j; pos.setXYZ(idx, c.x + (pos.getX(idx) - c.x) * k, pos.getY(idx), c.z + (pos.getZ(idx) - c.z) * k); }
    }
    geo.computeVertexNormals();
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), uv.getX(i) * h * 1.2);
    put(place(geo, base.x, base.y, base.z), mats.palmBark);
    const top = curve.getPointAt(1).add(base);
    const n = 9;
    for (let i = 0; i < n; i++) {
      const L = 1.05 + r() * 0.4, segs = 6;
      const fg = new THREE.PlaneGeometry(0.5, L, 1, segs);
      fg.translate(0, L / 2, 0);
      const fp = fg.attributes.position;
      const droop = 0.9 + r() * 0.6, upk = i % 3 === 0 ? 0.55 : 0.15;
      for (let k = 0; k < fp.count; k++) {
        const yy = fp.getY(k), t = yy / L, xx = fp.getX(k), ang = upk - droop * t * t;
        fp.setXYZ(k, xx * (1 - 0.1 * t), Math.sin(ang) * yy * 0.7, Math.cos(ang) * yy - Math.abs(xx) * 0.25);
      }
      fg.computeVertexNormals();
      put(place(fg, top.x, top.y, top.z, (i / n) * Math.PI * 2 + (r() - 0.5) * 0.3), mats.frond, true, false);
    }
    for (let i = 0; i < 3; i++) {
      const g = place(new THREE.SphereGeometry(0.06, 6, 4), top.x + Math.cos(i * 2.1) * 0.08, top.y - 0.08, top.z + Math.sin(i * 2.1) * 0.08);
      paintGeo(g, '#5b4a1f'); put(g, mats.palmPaint);
    }
  }
  function tree3(d) {
    const r = rng(Math.round(d.x * 97 + d.y * 41));
    const fl = floorAt(d.x, d.y), th = 0.55 + r() * 0.25;
    put(place(cyl(0.05, 0.08, th, 7), d.x, fl + th / 2, d.y), mats.bark);
    const greens = ['#3f8a31', '#4f9a3a', '#5aa845', '#357a2a'];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.IcosahedronGeometry(0.32 + r() * 0.16, 1);
      const p = g.attributes.position;
      // сдвиг по самой точке: у соседних треугольников общие вершины двигаются одинаково (без щелей)
      for (let k = 0; k < p.count; k++) {
        const f = 1 + (ihash(Math.round(p.getX(k) * 997), Math.round(p.getY(k) * 991) + Math.round(p.getZ(k) * 983) * 7) - 0.5) * 0.22;
        p.setXYZ(k, p.getX(k) * f, p.getY(k) * f * 0.85, p.getZ(k) * f);
      }
      g.computeVertexNormals();
      place(g, d.x + (r() - 0.5) * 0.35, fl + th + 0.18 + r() * 0.32, d.y + (r() - 0.5) * 0.35);
      paintGeo(g, greens[Math.floor(r() * greens.length)]);
      put(g, mats.leaf);
    }
  }
  function umbrella3(d) {
    const fl = floorAt(d.x, d.y), ph = 0.95;
    const pole = place(cyl(0.018, 0.018, ph, 6), d.x, fl + ph / 2, d.y); paintGeo(pole, '#e8e3d8'); put(pole, mats.paint);
    const seg = 8;
    for (let i = 0; i < seg; i++) {
      const g = new THREE.ConeGeometry(0.62, 0.22, seg, 1, true, (i / seg) * Math.PI * 2, (Math.PI * 2) / seg);
      place(g, d.x, fl + ph + 0.06, d.y);
      paintGeo(g, i % 2 ? d.c : '#fbfbf6');
      put(g, mats.paint);
    }
  }
  // Серверная в дальнем углу офиса: фальшпол, стойки с огоньками, лоток с кабелями, стол с монитором, кондиционер, ИБП.
  // Задние стены — стены офиса; к залу — стекло в раме и дверь (закрыта, открывается в зал), над дверью — табличка
  function server3(d) {
    const fl = floorAt((d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2), IX = d.x0 + 0.07, IZ = d.y0 + 0.07;   // внутренние стороны стен офиса
    const frame = '#4b5563', HH = H(d.h);
    // фальшпол: светлые плиты 60×60
    const ft = canvasTex(128, 128, (g, w, h) => {
      g.fillStyle = '#cfd4da'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#9aa3ad'; g.lineWidth = 4; g.strokeRect(0, 0, w, h);
    });
    ft.repeat.set((d.x1 - IX) / 0.6, (d.y1 - IZ) / 0.6);
    const fm = new THREE.Mesh(new THREE.PlaneGeometry(d.x1 - IX, d.y1 - IZ).rotateX(-Math.PI / 2), std({ map: ft, roughness: 0.7 }));
    fm.position.set((IX + d.x1) / 2, fl + 0.006, (IZ + d.y1) / 2); fm.receiveShadow = true; root.add(fm);
    // стойки
    const R = d.rack, rh = H(R.h), front = R.y + R.ly / 2;
    for (const rx of d.racks) {
      bx(R.lx, rh, R.ly, rx, fl, R.y, '#1f242b', { mat: mats.gloss, r: 0.01 });
      // патч-корды спереди
      ['#3b82f6', '#facc15', '#ef4444', '#22c55e'].forEach((c, k) => bx(0.012, H(6), 0.012, rx - R.lx / 2 + 0.08 + k * 0.1, fl + H(15), front + 0.02 + (k % 2) * 0.012, c, { r: 0, cast: false }));
    }
    // огоньки: одна светящаяся картинка на все стойки, мигает (рисуется в кадре)
    const left = d.racks[0] - R.lx / 2, span = d.racks[d.racks.length - 1] + R.lx / 2 - left;
    const cv = document.createElement('canvas'); cv.width = 384; cv.height = 256;
    const ltex = new THREE.CanvasTexture(cv); ltex.colorSpace = THREE.SRGBColorSpace;
    const lm = new THREE.Mesh(new THREE.PlaneGeometry(span, rh - H(4)), std({ color: '#ffffff', map: ltex, emissive: '#ffffff', emissiveMap: ltex, emissiveIntensity: 1.1, roughness: 0.4 }));
    lm.position.set(left + span / 2, fl + H(2) + (rh - H(4)) / 2, front + 0.004); root.add(lm);
    dyn.leds = { cv, tex: ltex, t: -1, u: d.racks.map((rx) => [(rx - R.lx / 2 - left) / span, (rx + R.lx / 2 - left) / span]) };
    // лоток над стойками и жгуты кабелей: к стойкам и по левой стене вниз к столу
    const ty = fl + rh + H(3), cx = left + span / 2;
    bx(span + 0.1, 0.02, 0.24, cx, ty, R.y, '#9ca3af', { mat: mats.gloss, r: 0 });
    for (const k of [-1, 1]) bx(span + 0.1, 0.05, 0.015, cx, ty, R.y + k * 0.12, '#9ca3af', { mat: mats.gloss, r: 0 });
    for (const [c, dz] of [['#2563eb', -0.05], ['#f59e0b', 0.05]]) {
      const g = place(cyl(0.024, 0.024, span + 0.1 + (cx - IX), 8), (IX + cx + span / 2 + 0.05) / 2, ty + 0.04, R.y + dz, 0, 0, Math.PI / 2); paintGeo(g, c); put(g, mats.gloss);
      for (const rx of d.racks) { const v = place(cyl(0.014, 0.014, H(3), 6), rx + dz, fl + rh + H(1.5), R.y + dz); paintGeo(v, c); put(v, mats.gloss); }
      const dn = place(cyl(0.022, 0.022, ty - fl - H(6), 8), IX + 0.04, fl + H(6) + (ty - fl - H(6)) / 2, 11.2 + dz); paintGeo(dn, c); put(dn, mats.gloss);
      const hz = place(cyl(0.022, 0.022, 11.2 - R.y, 8), IX + 0.04, ty + 0.04, (11.2 + R.y) / 2 + dz, 0, Math.PI / 2); paintGeo(hz, c); put(hz, mats.gloss);
    }
    // стол у левой стены, монитор смотрит в комнату; стул
    const dz0 = 11.55;
    bx(0.42, H(6), 0.85, 11.33, fl, dz0, '#e5e7eb', { r: 0.012 });
    bx(0.04, H(6), 0.36, 11.2, fl + H(6), dz0, '#1f2329', { r: 0.006 });
    const sc = new THREE.Mesh(new THREE.PlaneGeometry(0.32, H(5)).rotateY(Math.PI / 2), std({ color: '#000000', emissive: '#38bdf8', emissiveIntensity: 1.2, roughness: 0.3 }));
    sc.position.set(11.222, fl + H(6) + H(3), dz0); root.add(sc);
    bx(0.12, 0.012, 0.3, 11.45, fl + H(6), dz0, '#374151', { r: 0.004 });
    bx(0.26, 0.035, 0.26, 11.74, fl + 0.17, dz0, '#3e4552', { r: 0.012 });
    bx(0.03, 0.2, 0.26, 11.86, fl + 0.2, dz0, '#3e4552', { r: 0.012 });
    bx(0.04, 0.17, 0.04, 11.74, fl, dz0, '#9ca3af', { r: 0, mat: mats.gloss });
    // кондиционер на стене и ИБП в углу у стекла
    bx(0.14, H(4), 0.62, IX + 0.07, fl + H(24), 11.15, '#f8fafc', { r: 0.02 });
    bx(0.28, H(7), 0.3, 12.55, fl, 11.75, '#374151', { mat: mats.gloss, r: 0.01 });
    const ups = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.01), std({ color: '#000', emissive: '#4ade80', emissiveIntensity: 2 }));
    ups.position.set(12.48, fl + H(5), 11.905); root.add(ups);
    // стекло в раме: юг (от стены до двери и после двери) и восток
    const glass = [];
    const pane = (x0, z0, x1, z1) => {
      const len = Math.hypot(x1 - x0, z1 - z0), ry = x1 !== x0 ? 0 : Math.PI / 2, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, HH - H(2), 0.02), mats.doorGlass);
      m.position.set(mx, fl + H(1) + (HH - H(2)) / 2, mz); m.rotation.y = ry; root.add(m); glass.push(m);
      bx(len + 0.04, H(1), 0.06, mx, fl, mz, frame, { ry, mat: mats.gloss, r: 0 });
      bx(len + 0.04, H(1.5), 0.06, mx, fl + HH, mz, frame, { ry, mat: mats.gloss, r: 0 });
    };
    pane(IX, d.y1, d.d0, d.y1); pane(d.d1, d.y1, d.x1, d.y1); pane(d.x1, IZ, d.x1, d.y1);
    for (const [x, z] of [[d.x1, d.y1], [d.x1, (IZ + d.y1) / 2], [(IX + d.d0) / 2, d.y1]]) bx(0.05, HH, 0.05, x, fl, z, frame, { mat: mats.gloss, r: 0 });
    // дверь: косяки, перемычка, фрамуга; полотно на петлях слева — поворачивается в кадре
    const DH = H(19), dw = d.d1 - d.d0;
    for (const x of [d.d0, d.d1]) bx(0.05, DH, 0.08, x, fl, d.y1, frame, { mat: mats.gloss, r: 0 });
    bx(dw + 0.05, H(1), 0.08, (d.d0 + d.d1) / 2, fl + DH, d.y1, frame, { mat: mats.gloss, r: 0 });
    const tr = new THREE.Mesh(new THREE.BoxGeometry(dw, HH - DH - H(1), 0.02), mats.doorGlass);
    tr.position.set((d.d0 + d.d1) / 2, fl + DH + H(1) + (HH - DH - H(1)) / 2, d.y1); root.add(tr); glass.push(tr);
    const pivot = new THREE.Group(); pivot.position.set(d.d0 + 0.03, fl, d.y1); root.add(pivot);
    const L = dw - 0.06, lh = DH - H(0.5);
    // стеклянная дверь в раме, как стенки: сквозь неё видно админа за компьютером
    const frameM = std({ color: '#4b5563', roughness: 0.45, metalness: 0.35 });
    for (const [w, h, x, y] of [[0.05, lh, 0.025, lh / 2], [0.05, lh, L - 0.025, lh / 2], [L, 0.06, L / 2, lh - 0.03], [L, 0.12, L / 2, 0.06]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.045), frameM); m.position.set(x, y, 0); m.castShadow = true; pivot.add(m);
    }
    const glassLeaf = new THREE.Mesh(new THREE.BoxGeometry(L - 0.1, lh - 0.18, 0.02), mats.doorGlass);
    glassLeaf.position.set(L / 2, 0.12 + (lh - 0.18) / 2, 0); glassLeaf.renderOrder = 2; pivot.add(glassLeaf);
    const knob = new THREE.Mesh(new THREE.BoxGeometry(0.025, lh * 0.3, 0.06), std({ color: '#e5e7eb', roughness: 0.3, metalness: 0.6 }));
    knob.position.set(L - 0.1, lh * 0.48, 0); pivot.add(knob);
    dyn.sdoor = { pivot, v: -1 };
    // табличка над дверью — стоит на раме
    const tex = textTex(d.text, { bg: '#1d4ed8', fg: '#ffffff', w: 560, h: 128, size: 72 });
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    const sw = Math.max(dw + 0.2, 0.9), sh = sw * 0.23;
    bx(sw + 0.04, sh + 0.04, 0.03, (d.d0 + d.d1) / 2, fl + HH + H(1.5), d.y1, '#1e293b', { r: 0.006 });
    const sg = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh), glowMat(tex, 0.9));
    sg.position.set((d.d0 + d.d1) / 2, fl + HH + H(1.5) + 0.02 + sh / 2, d.y1 + 0.017); root.add(sg);
    dyn.srvGlass = glass;
  }
  function drawLeds(rt) {
    const L = dyn.leds, tick = Math.floor(rt * 4);
    if (tick === L.t) return;
    L.t = tick;
    const g = L.cv.getContext('2d'), w = L.cv.width, h = L.cv.height;
    g.fillStyle = '#05070a'; g.fillRect(0, 0, w, h);
    const hv = (a, b2, c) => { const v = Math.sin(a * 127.1 + b2 * 311.7 + c * 74.7) * 43758.5453; return v - Math.floor(v); };
    L.u.forEach(([u0, u1], r) => {
      const x0 = u0 * w, x1 = u1 * w, rw = x1 - x0;
      g.fillStyle = '#141820'; g.fillRect(x0, 0, rw, h);
      for (let row = 0; row < 7; row++) {
        const y = h - (row + 1) * (h / 7.4);
        g.fillStyle = '#262c35'; g.fillRect(x0 + 5, y, rw - 10, 4);
        for (let k = 0; k < 4; k++) {
          const v = hv(r * 7 + row, k, tick + ((row + k) % 3));
          g.fillStyle = v < 0.18 ? '#1f2937' : v < 0.85 ? '#4ade80' : '#fbbf24';
          g.fillRect(x0 + 12 + k * ((rw - 30) / 3), y + 12, 7, 7);
        }
      }
    });
    L.tex.needsUpdate = true;
  }
  const BUILD = { server: server3, wall: wall3, door: door3, sign: sign3, box: box3, desk: desk3, sofa: sofa3, plant: plant3, safe: safe3, tv: tv3,
    counter: counter3, lift: lift3, chair: chair3, cabinet: cabinet3, partition: partition3, shelf: shelf3, tires: tires3, chill: chill3, beam: beam3, booth: booth3, house: house3, palm: palm3, tree: tree3, umbrella: umbrella3 };
  for (const d of W.items) { const fn = BUILD[d.t]; if (fn) fn(d); }

  /* ---------- офис как в первом макете: вывеска JET MOBILITY, логотип на стене, оранжевая полоса,
   * стойка ресепшн, полки со шлемами, график на стене, кулер. Только украшения: там, где люди не ходят ---------- */
  const brand = { jet: std({ color: '#f97316', roughness: 0.35, metalness: 0.1, emissive: '#ff6a10', emissiveIntensity: 0 }),
    mob: std({ color: '#ffffff', roughness: 0.4, emissive: '#ffffff', emissiveIntensity: 0 }) };
  if (W.items.some((d) => d.t === 'desk')) {
    const fl = floorAt(14, 12), WT = H(30), IN = 10.07, INX = 11.07;   // высота задних стен, их внутренние стороны
    // оранжевая полоса фирменного цвета и плинтус — по задней (офис и финансы) и левой стенам изнутри
    for (const [y0, hh] of [[0.33, 0.05], [fl, 0.035]]) {
      bx(17.86, hh, 0.012, 20, y0, IN + 0.006, '#f97316', { r: 0, cast: false });
      bx(0.012, hh, 6, INX + 0.006, y0, 13, '#f97316', { r: 0, cast: false });
    }
    // большой логотип на задней стене над столами (между окнами)
    const logo = canvasTex(1024, 340, (g, w, h) => {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#f97316'; g.font = 'italic 900 220px system-ui, -apple-system, "Segoe UI", sans-serif'; g.fillText('JET', w / 2, 132);
      g.fillStyle = '#1f2937'; g.font = '700 60px system-ui, -apple-system, "Segoe UI", sans-serif'; g.fillText('M  O  B  I  L  I  T  Y', w / 2, 280);
    }, { srgb: true });
    logo.wrapS = logo.wrapT = THREE.ClampToEdgeWrapping;
    const LX = 15.5, LW = 2.4, LH = 0.8, LY = 0.47;
    bx(LW + 0.06, LH + 0.06, 0.02, LX, LY - 0.03, IN + 0.01, '#ffffff', { r: 0.008, cast: false });
    const lm = new THREE.Mesh(new THREE.PlaneGeometry(LW, LH), glowMat(logo, 0.35));
    lm.position.set(LX, LY + LH / 2, IN + 0.022); root.add(lm);
    // объёмные буквы на крыше: большое оранжевое JET и белое MOBILITY (вечером светятся), по центру офиса
    const font = new Font(JET_FONT), roof = WT + H(2);
    const word = (text, size, depth, mat) => {
      const g = new THREE.ExtrudeGeometry(font.generateShapes(text, size), { depth, curveSegments: 5, bevelEnabled: true, bevelThickness: depth * 0.12, bevelSize: size * 0.012, bevelSegments: 1 });
      g.computeBoundingBox();
      const bb = g.boundingBox;
      g.translate(-bb.min.x, roof - bb.min.y, 10 - depth / 2);
      return { g, w: bb.max.x - bb.min.x };
    };
    const wj = word('JET', 0.9, 0.18, brand.jet), wm = word('MOBILITY', 0.33, 0.08, brand.mob);
    const x0 = 16.5 - (wj.w + 0.14 + wm.w) / 2;
    wj.g.translate(x0, 0, 0); put(wj.g, brand.jet);
    wm.g.translate(x0 + wj.w + 0.14, 0, 0); put(wm.g, brand.mob);
    // стойка ресепшн буквой Г справа от входа: белая, сверху дерево, спереди — оранжевая панель JET;
    // за ней стоят менеджеры без своего стола, перед ней — клиент
    const rf = floorAt(19.6, 14), ch = 0.42;
    bx(1.6, ch, 0.42, 19.6, rf, 14.35, '#f7f5f0', { r: 0.02 });
    bx(0.42, ch, 0.9, 20.2, rf, 13.68, '#f7f5f0', { r: 0.02 });
    bx(1.66, 0.035, 0.48, 19.6, rf + ch, 14.35, null, { r: 0.008, mat: mats.wood });
    bx(0.48, 0.035, 0.94, 20.2, rf + ch, 13.68, null, { r: 0.008, mat: mats.wood });
    const front = textTex('JET', { w: 512, h: 192, bg: '#f97316', fg: '#ffffff', size: 130 });
    front.wrapS = front.wrapT = THREE.ClampToEdgeWrapping;
    const fm = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.34), glowMat(front, 0.4));
    fm.position.set(19.35, rf + 0.21, 14.565); root.add(fm);
    for (const mx of [19.1, 19.7]) {                                                          // мониторы администраторов
      bx(0.26, 0.012, 0.1, mx, rf + ch + 0.035, 14.28, '#1b1e23', { r: 0 });
      bx(0.025, 0.08, 0.025, mx, rf + ch + 0.035, 14.3, '#1b1e23', { r: 0 });
      bx(0.3, 0.19, 0.02, mx, rf + ch + 0.09, 14.3, '#15171b', { r: 0.006 });
    }
    bx(0.16, 0.07, 0.14, 20.2, rf + ch + 0.035, 13.5, '#374151', { r: 0.02, mat: mats.gloss });   // касса
    bx(0.07, 0.03, 0.1, 20.25, rf + ch + 0.035, 13.85, '#111827', { r: 0.01, mat: mats.gloss });   // терминал
    // полки со шлемами на задней стене в правом углу, над шкафом
    const HC = ['#f97316', '#111827', '#e5e7eb', '#dc2626', '#0ea5e9', '#facc15'];
    [0.86, 1.13].forEach((sy, row) => {
      bx(1.4, 0.03, 0.17, 20.85, sy, IN + 0.085, null, { r: 0.006, mat: mats.wood });
      for (let i = 0; i < 5; i++) {
        const x = 20.33 + i * 0.26, c = HC[(i + row * 3) % HC.length];
        const hm = place(new THREE.SphereGeometry(0.075, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), x, sy + 0.03, IN + 0.09, 0, 0, 0, 0.9, 1.05, 1);
        paintGeo(hm, c); put(hm, mats.gloss);
        const vis = place(new THREE.BoxGeometry(0.1, 0.035, 0.012), x, sy + 0.065, IN + 0.163); paintGeo(vis, '#1b2330'); put(vis, mats.gloss);
      }
    });
    // график продаж на левой стене над диваном
    const chart = canvasTex(320, 200, (g, w, h) => {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#e5e7eb'; for (let k = 1; k < 4; k++) g.fillRect(16, k * 44, w - 32, 2);
      [0.35, 0.5, 0.42, 0.62, 0.55, 0.74, 0.68, 0.86].forEach((v, k) => {
        g.fillStyle = k === 7 ? '#f97316' : '#94a3b8'; g.fillRect(24 + k * 36, h - 18 - v * (h - 40), 24, v * (h - 40));
      });
    }, { srgb: true });
    chart.wrapS = chart.wrapT = THREE.ClampToEdgeWrapping;
    bx(0.03, 0.5, 0.82, INX + 0.015, 0.62, 13.75, '#1f2937', { r: 0.006, cast: false });
    const cm = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.43), glowMat(chart, 0.3));
    cm.rotation.y = Math.PI / 2; cm.position.set(INX + 0.032, 0.62 + 0.25, 13.75); root.add(cm);
    // кулер с водой в углу у дивана
    bx(0.2, 0.42, 0.2, 11.38, fl, 14.86, '#e5e7eb', { r: 0.02 });
    const bottle = place(cyl(0.075, 0.075, 0.2, 14), 11.38, fl + 0.52, 14.86);
    paintGeo(bottle, '#7dd3fc'); put(bottle, mats.gloss);
    // столик у дивана
    const tb = place(cyl(0.15, 0.15, 0.03, 16), 11.84, fl + 0.2, 12.55); put(tb, mats.wood);
    const tl = place(cyl(0.02, 0.02, 0.2, 8), 11.84, fl + 0.1, 12.55); paintGeo(tl, '#9ca3af'); put(tl, mats.gloss);
    // цветы у входа и в углу у ресепшн
    for (const [x, y] of [[15.55, 15.68], [21.62, 15.62], [21.62, 11.95]]) plant3({ x, y });
  }

  /* ---------- уличные фонари: вдоль дорог примерно через 4 плитки, на обочине (трава, песок, тротуар) ----------
   * Плафон — над краем дороги. Только в 3D: в старой графике фонарей нет. */
  const POSTS = [], POLE = 1.45;
  {
    const road = (x, y) => tAt(x, y) === TT.ROAD;
    const side = (t) => t === TT.GRASS || t === TT.SAND || t === TT.PAVE;
    const R0 = { house: 1.47, palm: 0.55, tree: 0.65, umbrella: 0.8, booth: 0.8 };   // у дома — не напротив места для его машины
    const obst = [];
    for (const d of W.items) {
      if (d.t === 'wall') obst.push([d.x0, d.y0, d.x1, d.y1, 0.35]);
      else if (typeof d.x === 'number' && typeof d.y === 'number') obst.push([d.x, d.y, d.x, d.y, R0[d.t] || 0.5]);
    }
    const segDist = (px, pz, [x0, z0, x1, z1]) => {
      const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz;
      const t = L2 ? clamp(((px - x0) * dx + (pz - z0) * dz) / L2, 0, 1) : 0;
      return Math.hypot(px - (x0 + dx * t), pz - (z0 + dz * t));
    };
    const free = (x, z) => obst.every((o) => segDist(x, z, o) > o[4]) && POSTS.every((l) => Math.hypot(l.x - x, l.z - z) > 3.6);
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      if (!road(x, y)) continue;
      const h = road(x - 1, y) && road(x + 1, y) && !road(x, y - 1) && !road(x, y + 1);
      const v = road(x, y - 1) && road(x, y + 1) && !road(x - 1, y) && !road(x + 1, y);
      if (!h && !v) continue;   // перекрёстки и повороты — без фонаря
      // примерно через 4 плитки, то с одной, то с другой стороны улицы
      const opts = h ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
      if (Math.floor((h ? x : y) / 4) % 2) opts.reverse();
      for (const [nx, nz] of opts) {
        if (!side(tAt(x + nx, y + nz))) continue;
        const bxp = x + 0.5 + nx * 0.66, bzp = y + 0.5 + nz * 0.66;   // основание — чуть за краем дороги
        if (!free(bxp, bzp)) continue;
        POSTS.push({ x: bxp, z: bzp, hx: x + 0.5 + nx * 0.34, hz: y + 0.5 + nz * 0.34, fy: groundAt(bxp, bzp) });
        break;
      }
    }
    for (const l of POSTS) {
      const ry = Math.atan2(-(l.hz - l.z), l.hx - l.x), top = l.fy + POLE;   // кронштейн — к дороге
      bx(0.12, 0.07, 0.12, l.x, l.fy - 0.01, l.z, '#3a3f45', { r: 0.02, mat: mats.gloss });
      const pole = place(cyl(0.018, 0.028, POLE, 8), l.x, l.fy + POLE / 2, l.z); paintGeo(pole, '#3a3f45'); put(pole, mats.gloss);
      const arm = place(new THREE.BoxGeometry(0.36, 0.022, 0.022), (l.x + l.hx) / 2, top - 0.02, (l.z + l.hz) / 2, ry); paintGeo(arm, '#3a3f45'); put(arm, mats.gloss);
      const head = place(RB(0.17, 0.05, 0.1, 0.02), l.hx, top - 0.055, l.hz, ry); paintGeo(head, '#2d3136'); put(head, mats.gloss);
      put(place(new THREE.BoxGeometry(0.14, 0.016, 0.08), l.hx, top - 0.085, l.hz, ry), lampMat, false, false);
    }
  }
  // Ореол у плафона — когда нет настоящего свечения (телефон): плоская картинка, повёрнутая к камере
  const halo = (() => {
    if (!POSTS.length) return null;
    const tex = canvasTex(64, 64, (g, w, h) => {
      const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.18, 'rgba(255,255,255,.55)'); grd.addColorStop(0.5, 'rgba(255,255,255,.12)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd; g.fillRect(0, 0, w, h);
    }, { srgb: false });
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: '#ffc68c', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const ms = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, POSTS.length);
    const toCam = DIR.clone().normalize(), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), toCam), m4 = new THREE.Matrix4(), p = new THREE.Vector3(), sc = new THREE.Vector3(0.75, 0.75, 0.75);
    POSTS.forEach((l, i) => { p.set(l.hx, l.fy + POLE - 0.1, l.hz).addScaledVector(toCam, 0.12); ms.setMatrixAt(i, m4.compose(p, q, sc)); });
    ms.frustumCulled = false; ms.renderOrder = 3; ms.visible = false;
    root.add(ms);
    return ms;
  })();

  /* ---------- карта света: фонари, лампы в офисе и гараже, свет у дверей домов ---------- */
  {
    const P = 2, K = 8, X0 = -P, Z0 = -P, Wd = MW + 2 * P, Hd = MH + 2 * P;
    const tex = canvasTex(Wd * K, Hd * K, (g, w, h) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      const spot = (x, z, r, rgb, a) => {
        const px = (x - X0) * K, pz = (z - Z0) * K, pr = r * K;
        const grd = g.createRadialGradient(px, pz, 0, px, pz, pr);
        grd.addColorStop(0, `rgba(${rgb},${a})`); grd.addColorStop(0.3, `rgba(${rgb},${a * 0.5})`); grd.addColorStop(0.65, `rgba(${rgb},${a * 0.15})`); grd.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = grd; g.fillRect(px - pr, pz - pr, pr * 2, pr * 2);
      };
      for (const l of POSTS) spot(l.hx, l.hz, 2.2, '255,184,108', 1);
      // офис, шоурум и гараж: ровный свет ламп под потолком; стоянки — прожекторы
      for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
        const t = tAt(x, y);
        if (t === TT.WOOD || t === TT.CARPET || t === TT.CONC) spot(x + 0.5, y + 0.5, 1.7, '255,226,180', 0.2);
        else if (t === TT.LOT) spot(x + 0.5, y + 0.5, 1.7, '236,232,255', 0.09);   // стоянки: ровный холодный свет прожекторов
      }
      for (const d of W.items) {
        if (d.t === 'house') spot(d.x - 0.2, d.y + 0.95, 0.95, '255,190,120', 0.6);   // лампочка над дверью
        if (d.t === 'booth') spot(d.x, d.y, 1.1, '255,214,160', 0.5);
      }
    }, { srgb: false });   // яркость — как нарисована (без пересчёта sRGB): слабая заливка стоянок видна
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.flipY = false;
    LU.uLamp.value = tex;
    LU.uLampBox.value.set(X0, Z0, 1 / Wd, 1 / Hd);
  }
  flush(root);
  // Ковёр, буква P и разметка уже в root; стекло двери — прозрачное, рисуется последним
  for (const k of ['l', 'r']) if (dyn.door) dyn.door[k].renderOrder = 2;
  for (const m of dyn.srvGlass || []) m.renderOrder = 2;

  /* ---------- свет ---------- */
  const hemi = new THREE.HemisphereLight('#d6ecff', '#7f7556', 0.7);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff1dc', 3);
  sun.castShadow = true;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const shadowCam = new THREE.OrthographicCamera();   // для расчёта границ тени
  const C = (h) => new THREE.Color(h);
  const COL = {
    sunDay: C('#fff2df'), sunLow: C('#ff9a50'), moon: C('#9db2ff'),
    skyDay: C('#d6ecff'), skyDusk: C('#ffb08a'), skyNight: C('#33427a'),
    gndDay: C('#7f7556'), gndNight: C('#1b1e2b'),
    bgDay: C('#0b4a80'), bgNight: C('#071833'),
    bulbDay: C('#cfcac0'), bulbNight: C('#ffd9a6').multiplyScalar(4.5)
  };
  const sunDir = new THREE.Vector3(0, 1, 0);
  let light = { night: 0, lamps: 0, key: '' };
  function applyLight(sim) {
    const t = (sim || 720) / 60;
    // Пхукет зимой: восход ~6:25, закат ~18:20; солнце идёт с востока (+x) через юг (+z) на запад
    const f = (t - 6.4) / (18.35 - 6.4), a = Math.PI * f;
    const el = Math.sin(a) * 0.866;
    const night = smooth(0.06, -0.14, el), golden = 1 - smooth(0.05, 0.4, el);
    // низкое солнце светит сильнее, чем «по-честному», — иначе закат выходит слишком тёмным
    const sunI = lerp(1.9, 3.1, smooth(0.1, 0.45, el)) * smooth(-0.05, 0.05, el), moonI = 0.6 * smooth(-0.03, -0.16, el);
    if (sunI >= moonI) {
      // декабрь на 8° с. ш.: солнце заметно южнее (+z) — и днём, и на закате
      const e = Math.max(el, 0.14), ce = Math.cos(Math.asin(clamp(e, 0, 1)));
      sunDir.set(Math.cos(a) * ce, e, Math.sin(a) * ce + 0.45).normalize();
      sun.color.copy(COL.sunDay).lerp(COL.sunLow, golden);
      sun.intensity = sunI;
    } else {
      sunDir.set(-0.35, 0.8, 0.45).normalize();
      sun.color.copy(COL.moon);
      sun.intensity = moonI;
    }
    hemi.color.copy(COL.skyDay).lerp(COL.skyDusk, golden * (1 - night)).lerp(COL.skyNight, night);
    hemi.groundColor.copy(COL.gndDay).lerp(COL.gndNight, night);
    hemi.intensity = lerp(0.75 + 0.2 * golden, 0.55, night);
    scene.environmentIntensity = lerp(0.6, 0.12, night);
    scene.background = (scene.background || new THREE.Color()).copy(COL.bgDay).lerp(COL.bgNight, night);
    renderer.toneMappingExposure = lerp(1.0, 1.25, night);
    mats.glass.emissiveIntensity = 1.15 * night;
    vm.lamp.color.setScalar(1 + 1.4 * night);   // фары и стоп-сигналы вечером ярче
    for (const m of glowMats) m.emissiveIntensity = (0.12 + 0.9 * night) * m.userData.glow;
    // фонари, лампы в офисе и у дверей загораются в сумерках
    const lamps = smooth(0.05, 0.45, night);
    LU.uLampK.value = 2.3 * lamps;
    lampMat.color.copy(COL.bulbDay).lerp(COL.bulbNight, lamps);
    brand.jet.emissiveIntensity = 1.6 * lamps; brand.mob.emissiveIntensity = 1.2 * lamps;   // буквы на крыше светятся
    sun.position.copy(sunDir).multiplyScalar(150);
    light = { night, lamps, key: `${sunDir.x.toFixed(3)},${sunDir.y.toFixed(3)},${sunDir.z.toFixed(3)}` };
  }

  /* ---------- камера: та же изометрия, что в 2D ---------- */
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 60, 700);
  cam.position.copy(DIR).multiplyScalar(300);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);
  const R = new THREE.Vector3(1, 0, -1).normalize(), U = new THREE.Vector3().crossVectors(DIR.clone().normalize(), R).normalize();
  let view = { l: 0, t: 0, w: 0, h: 0 };

  // Тень: границы — видимая часть земли (с запасом), шаг — по точкам тени (не дрожит при сдвиге)
  let shadowKey = '';
  function fitShadow(left, right, top, bottom) {
    const pts = [];
    for (const [vx, vy] of [[left, top], [right, top], [left, bottom], [right, bottom]]) for (const Y of [0, 3]) {
      const t = (Y - vy * U.y) / DIR.y;
      pts.push(new THREE.Vector3().addScaledVector(R, vx).addScaledVector(U, vy).addScaledVector(DIR, t).setY(Y));
    }
    sun.position.copy(sunDir).multiplyScalar(150);
    sun.target.position.set(0, 0, 0);
    shadowCam.position.copy(sun.position); shadowCam.up.set(0, 1, 0); shadowCam.lookAt(0, 0, 0); shadowCam.updateMatrixWorld();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { p.applyMatrix4(shadowCam.matrixWorldInverse); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const size = Math.ceil(Math.max(x1 - x0, y1 - y0) / 4 + 1) * 4, ms = sun.shadow.mapSize.x || 1024, tex = size / ms;
    const cx = Math.round((x0 + x1) / 2 / tex) * tex, cy = Math.round((y0 + y1) / 2 / tex) * tex;
    const sc = sun.shadow.camera;
    sc.left = cx - size / 2; sc.right = cx + size / 2; sc.bottom = cy - size / 2; sc.top = cy + size / 2;
    sc.near = 10; sc.far = 400;
    sc.updateProjectionMatrix();
  }

  /* ---------- качество ---------- */
  let pr = 1, cssW = 0, cssH = 0, dpr = 1;
  function applyTier() {
    const T = TIERS[tier];
    pr = Math.min(dpr, T.pr);
    renderer.setPixelRatio(pr);
    if (cssW) renderer.setSize(cssW, cssH, false);
    const on = T.shadow > 0;
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    sun.shadow.mapSize.set(T.shadow || 512, T.shadow || 512);
    renderer.shadowMap.type = tier >= 2 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (renderer.shadowMap.enabled !== on) {
      renderer.shadowMap.enabled = on;
      scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
    }
    sun.castShadow = on;
    shadowKey = '';
    sizePost();
  }
  function resize(w, h, devicePR) {
    cssW = w; cssH = h; dpr = devicePR || 1;
    applyTier();
  }

  /* ---------- свечение огней вечером (только ПК): ярче порога — светится ореолом ----------
   * Файл со свечением грузится, только когда впервые понадобился. Не загрузился — без свечения. */
  let post = null;   // null — ещё не грузили; false — грузится или не вышло; { composer, bloom } — готово
  function loadPost() {
    post = false;
    import('./vendor/bloom.js').then((m) => {
      if (gone) return;
      const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
      const composer = new m.EffectComposer(renderer, rt);
      composer.addPass(new m.RenderPass(scene, cam));
      const bloom = new m.UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.5, 0.85);
      composer.addPass(bloom);
      composer.addPass(new m.OutputPass());
      post = { composer, bloom };
      sizePost();
    }).catch(() => { post = false; });
  }
  function sizePost() {
    if (!post || !cssW) return;
    post.composer.setPixelRatio(pr);
    post.composer.setSize(cssW, cssH);
  }

  /* ---------- живые предметы ---------- */
  const _mat4 = new THREE.Matrix4();
  function coinsFor(sf, amount) {
    const n = amount > 0 ? clamp(Math.round(amount / 8000), 1, 14) : 0;
    if (n === sf.n) return false;
    sf.n = n;
    let k = 0;
    for (let i = 0; i < n; i++) { _mat4.makeTranslation(sf.x - 0.22 + (i % 2) * 0.01, sf.top + 0.017 + i * 0.036, sf.z - 0.05); sf.mesh.setMatrixAt(k++, _mat4); }
    for (let i = 0; i < n - 3; i++) { _mat4.makeTranslation(sf.x + 0.16, sf.top + 0.017 + i * 0.036, sf.z + 0.08 + (i % 2) * 0.01); sf.mesh.setMatrixAt(k++, _mat4); }
    sf.mesh.count = k;
    sf.mesh.instanceMatrix.needsUpdate = true;
    return true;
  }
  function drawTv(days) {
    const key = (days || []).map((d) => Math.round(d)).join(',');
    if (key === dyn.tv.key) return;
    dyn.tv.key = key;
    const g = dyn.tv.cv.getContext('2d'), w = dyn.tv.cv.width, h = dyn.tv.cv.height;
    const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, '#0f3550'); grd.addColorStop(1, '#0a2234');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.fillStyle = '#16405e'; g.fillRect(0, 0, w, 30);
    g.fillStyle = '#f97316'; g.fillRect(14, 10, 44, 10);
    const last = (days || []).slice(-10), max = Math.max(1, ...last.map((v) => Math.abs(v)));
    const base = h - 30, bw = (w - 40) / 10;
    g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(16, base, w - 32, 2);
    last.forEach((v, i) => {
      const bh = Math.max(4, (Math.abs(v) / max) * (h - 90));
      g.fillStyle = v >= 0 ? '#4ee07a' : '#ff6b5e';
      g.fillRect(22 + i * bw, v >= 0 ? base - bh : base + 2, bw - 10, v >= 0 ? bh : Math.min(bh, 24));
    });
    if (!last.length) { g.fillStyle = '#4ee07a'; g.fillRect(w / 2 - 40, h / 2 - 6, 80, 12); }
    dyn.tv.tex.needsUpdate = true;
  }
  function drawCounter(n) {
    if (n === dyn.counter.n) return;
    dyn.counter.n = n;
    const g = dyn.counter.cv.getContext('2d'), w = dyn.counter.cv.width, h = dyn.counter.cv.height;
    g.fillStyle = '#0f1e2b'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#3d5a73'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6);
    const on = n > 0 ? '#7dff9b' : '#4f6b5a';
    g.fillStyle = on;
    g.beginPath(); g.arc(46, 38, 13, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.roundRect(26, 56, 40, 34, 10); g.fill();
    g.font = '800 70px system-ui, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
    g.fillText(String(n), 90, h / 2 + 4);
    dyn.counter.tex.needsUpdate = true;
  }

  /* ---------- техника: машины, скутеры, мотоциклы ----------
   * Модель — из частей vehModel (game.js): u — вперёд, w — поперёк (в плитках), h — высота
   * в «пикселях» старой графики. Один кузов — одна пачка копий (InstancedMesh): цвет у каждой
   * машины свой, место и поворот — каждый кадр из игры. */
  const vm = {
    body: std({ color: '#ffffff', roughness: 0.3, metalness: 0.3, envMapIntensity: 1.2 }),
    trim: std({ vertexColors: true, roughness: 0.62, metalness: 0.12 }),
    glass: std({ color: '#5a86a3', roughness: 0.06, metalness: 0.5, envMapIntensity: 1.5 }),
    lamp: new THREE.MeshBasicMaterial({ vertexColors: true }),
    blob: new THREE.MeshBasicMaterial({ map: blobTex(), transparent: true, opacity: 0.5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
  };
  const VPARTS = ['body', 'trim', 'glass', 'lamp'];
  const LAMPS = new Set(['#fff4b8', '#d42a22', '#e0322a']);
  const UV0 = [[0, 0], [0, 0], [0, 0], [0, 0]];
  const vcolor = (c) => new THREE.Color((W.VCOL && W.VCOL[c]) || c);
  const l3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  function vehGeos(m) {
    const B = { body: new Builder(), trim: new Builder(), glass: new Builder(), lamp: new Builder() };
    const extra = [];
    const P3 = (u, w, h) => [u, h * PX, w];
    // наклейка на грани: окно, фара, решётка, номер, запаска — чуть над гранью
    const decal = (f, n, d) => {
      const off = 0.004;
      const Q = (s1, t1, o = off) => { const q = l3(l3(f[0], f[1], s1), l3(f[3], f[2], s1), t1); return [q[0] + n[0] * o, q[1] + n[1] * o, q[2] + n[2] * o]; };
      if (d.e) {
        const [cs, ct, rs, rt] = d.e, seg = 14;
        for (const [k, col, o] of [[1, d.c, off * 1.5], [0.45, d.c2, off * 2.5]]) {
          const c0 = Q(cs, ct, o), cc = vcolor(col);
          for (let i = 0; i < seg; i++) {
            const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
            const p0 = Q(cs + Math.cos(a0) * rs * k, ct + Math.sin(a0) * rt * k, o), p1 = Q(cs + Math.cos(a1) * rs * k, ct + Math.sin(a1) * rt * k, o);
            B.trim.quad(c0, p0, p1, p1, n, UV0, cc);
          }
        }
        return;
      }
      const q = [Q(d.s[0], d.t[0]), Q(d.s[1], d.t[0]), Q(d.s[1], d.t[1]), Q(d.s[0], d.t[1])];
      if (d.c === 'glass') B.glass.quad(q[0], q[1], q[2], q[3], n, UV0, null);
      else if (LAMPS.has(d.c)) B.lamp.quad(q[0], q[1], q[2], q[3], n, UV0, new THREE.Color(d.c));
      else B.trim.quad(q[0], q[1], q[2], q[3], n, UV0, vcolor(d.c));
    };
    for (const p of m.parts) {
      if (p.wheel) continue;
      const Bt = [P3(p.u0, p.w0, p.h0), P3(p.u1, p.w0, p.h0), P3(p.u1, p.w1, p.h0), P3(p.u0, p.w1, p.h0)];
      const Tp = [P3(p.tu0, p.tw0, p.h1), P3(p.tu1, p.tw0, p.h1), P3(p.tu1, p.tw1, p.h1), P3(p.tu0, p.tw1, p.h1)];
      const faces = { w0: [Bt[0], Bt[1], Tp[1], Tp[0]], u1: [Bt[1], Bt[2], Tp[2], Tp[1]], w1: [Bt[2], Bt[3], Tp[3], Tp[2]], u0: [Bt[3], Bt[0], Tp[0], Tp[3]], top: [Tp[0], Tp[1], Tp[2], Tp[3]] };
      const cen = [0, 1, 2].map((i) => (Bt.reduce((a, q) => a + q[i], 0) + Tp.reduce((a, q) => a + q[i], 0)) / 8);
      const kind = p.c === 'body' ? 'body' : p.c === 'glass' ? 'glass' : 'trim';
      const col = kind === 'trim' ? vcolor(p.c) : null;
      for (const name of Object.keys(faces)) {
        const f = faces[name];
        const e1 = [f[1][0] - f[0][0], f[1][1] - f[0][1], f[1][2] - f[0][2]], e2 = [f[3][0] - f[0][0], f[3][1] - f[0][1], f[3][2] - f[0][2]];
        let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const len = Math.hypot(n[0], n[1], n[2]);
        if (len < 1e-9) continue;
        n = n.map((x) => x / len);
        const fc = [0, 1, 2].map((i) => (f[0][i] + f[1][i] + f[2][i] + f[3][i]) / 4);
        if ((fc[0] - cen[0]) * n[0] + (fc[1] - cen[1]) * n[1] + (fc[2] - cen[2]) * n[2] < 0) n = n.map((x) => -x);
        B[kind].quad(f[0], f[1], f[2], f[3], n, UV0, col);
        for (const d of p.dec) if (d.f === name || (d.f === 'w' && (name === 'w0' || name === 'w1'))) decal(f, n, d);
      }
    }
    // колёса: шина и диск; у машины — по бокам кузова, у байка — по центру
    for (const wl of m.wheels) {
      const r = wl.r * PX, wd = wl.bike ? 0.055 : 0.05, wz = wl.bike ? 0 : wl.side * (m.W / 2 - 0.008);
      extra.push(paintGeo(place(new THREE.CylinderGeometry(r, r, wd, 16), wl.u, r, wz, 0, Math.PI / 2).toNonIndexed(), (W.VCOL && W.VCOL.tire) || '#17171a'));
      extra.push(paintGeo(place(new THREE.CylinderGeometry(r * 0.52, r * 0.52, wd + 0.008, 12), wl.u, r, wz, 0, Math.PI / 2).toNonIndexed(), (W.VCOL && W.VCOL.hub) || '#c3c8cf'));
    }
    const out = {};
    for (const k of VPARTS) {
      const list = B[k].p.length ? [B[k].geo()] : [];
      if (k === 'trim') list.push(...extra);
      out[k] = list.length ? merge(list) : null;
    }
    return out;
  }
  const VT = new Map();        // кузов → { m, g, cap, meshes, n }
  const vst = new Map();       // id техники → { yaw, fy, x, z, f } — плавный поворот и подъём на бордюр
  const vcols = new Map();
  const LIT = new THREE.Color(1, 1, 1), unlit = new THREE.Color(1, 1, 1);
  const blob = { mesh: null, cap: 0, list: [] };   // пятна-тени: [x, y, z, длина, ширина, поворот]
  const YAW = { x1: 0, 'x-1': Math.PI, y1: -Math.PI / 2, 'y-1': Math.PI / 2 };
  const _vq = new THREE.Quaternion(), _vp = new THREE.Vector3(), _vs = new THREE.Vector3(), _vup = new THREE.Vector3(0, 1, 0);
  let vframe = 0;
  function vehType(body) {
    let t = VT.get(body);
    if (!t) {
      const m = W.vehModel(body);
      t = { m, g: vehGeos(m), cap: 0, meshes: [], n: 0 };
      VT.set(body, t);
    }
    return t;
  }
  function instanced(geo, mat, cap, cast) {
    const ms = new THREE.InstancedMesh(geo, mat, cap);
    ms.frustumCulled = false; ms.castShadow = cast; ms.receiveShadow = true; ms.count = 0;
    root.add(ms);
    return ms;
  }
  function grow(t, n) {
    if (t.cap >= n) return;
    for (const ms of t.meshes) { root.remove(ms); ms.dispose(); }
    t.cap = Math.max(4, 2 ** Math.ceil(Math.log2(n)));
    t.meshes = VPARTS.filter((k) => t.g[k]).map((k) => { const ms = instanced(t.g[k], vm[k], t.cap, k !== 'lamp'); ms.userData.k = k; return ms; });
  }
  /** Расставить технику; true — что-то сдвинулось (нужно пересчитать тень) */
  function vehicles(list, dt) {
    vframe++;
    let moved = false;
    const counts = new Map();
    for (const e of list) counts.set(e.body, (counts.get(e.body) || 0) + 1);
    for (const [body, n] of counts) grow(vehType(body), n);
    for (const t of VT.values()) t.n = 0;
    const blobs = !renderer.shadowMap.enabled;
    const kYaw = 1 - Math.exp(-(dt || 0) * 12), kY = 1 - Math.exp(-(dt || 0) * 16);
    unlit.setScalar(1 - 0.72 * light.night);
    for (const e of list) {
      const t = vehType(e.body), i = t.n++;
      const target = YAW[`${e.dir}${e.sgn < 0 ? -1 : 1}`] || 0, fy = floorAt(e.x, e.y);
      let st = vst.get(e.id);
      if (!st) { st = { yaw: target, fy, x: NaN, z: NaN }; vst.set(e.id, st); }
      let dy = target - st.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const yaw = Math.abs(dy) < 1e-3 ? target : st.yaw + dy * kYaw;
      const fyy = Math.abs(fy - st.fy) < 1e-3 ? fy : st.fy + (fy - st.fy) * kY;
      const y = fyy + (e.z || 0) * PX;
      if (yaw !== st.yaw || fyy !== st.fy || e.x !== st.x || e.y !== st.z || y !== st.y) moved = true;
      // фары горят у едущих (и ещё пару секунд после остановки); у стоящих вечером — погашены
      st.on = !Number.isNaN(st.x) && (e.x !== st.x || e.y !== st.z) ? 2.5 : Math.max(0, (st.on || 0) - (dt || 0));
      Object.assign(st, { yaw, fy: fyy, x: e.x, z: e.y, y, f: vframe });
      _vq.setFromAxisAngle(_vup, yaw);
      _mat4.compose(_vp.set(e.x, y, e.y), _vq, _vs.set(1, 1, 1));
      for (const ms of t.meshes) ms.setMatrixAt(i, _mat4);
      let c = vcols.get(e.color);
      if (!c) { c = new THREE.Color(e.color || '#cccccc'); vcols.set(e.color, c); }
      const bm = t.meshes.find((ms) => ms.userData.k === 'body'), lm = t.meshes.find((ms) => ms.userData.k === 'lamp');
      if (bm) bm.setColorAt(i, c);
      if (lm) lm.setColorAt(i, st.on > 0 ? LIT : unlit);
      st.seat = (t.m.seat || 6) * PX;
      if (blobs && !e.z) blob.list.push([e.x, fyy + 0.004, e.y, t.m.L + 0.12, (t.m.W > 0.25 ? t.m.W : 0.16) + 0.12, yaw]);
    }
    for (const t of VT.values()) for (const ms of t.meshes) {
      if (ms.count !== t.n) moved = true;
      ms.count = t.n; ms.visible = t.n > 0;
      ms.instanceMatrix.needsUpdate = true;
      if (ms.instanceColor) ms.instanceColor.needsUpdate = true;
    }
    for (const [id, st] of vst) if (st.f !== vframe) vst.delete(id);   // уехала из игры
    return moved;
  }
  function flushBlobs() {
    const n = blob.list.length;
    if (n > blob.cap) {
      if (blob.mesh) { root.remove(blob.mesh); blob.mesh.dispose(); }
      blob.cap = Math.max(32, 2 ** Math.ceil(Math.log2(n)));
      blob.mesh = instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), vm.blob, blob.cap, false);
      blob.mesh.receiveShadow = false;
    }
    if (!blob.mesh) return;
    blob.list.forEach(([x, y, z, l, w, yaw], i) => {
      _vq.setFromAxisAngle(_vup, yaw);
      _mat4.compose(_vp.set(x, y, z), _vq, _vs.set(l, 1, w));
      blob.mesh.setMatrixAt(i, _mat4);
    });
    blob.mesh.count = n; blob.mesh.visible = n > 0;
    blob.mesh.instanceMatrix.needsUpdate = true;
    blob.list.length = 0;
  }

  /* ---------- люди: сотрудники, клиенты, гости, седоки ----------
   * Фигурка смотрит вдоль +x (как техника), «правая» рука — со стороны +z, в ней вещь.
   * Каждая часть тела — пачка копий на всех людей; цвет кожи и одежды у каждого свой.
   * Позы — как в старой графике (drawPerson в game.js). */
  const SC = 1.1;                                          // голова на той же высоте, что у старой фигурки
  const PD = { hip: 0.27, thigh: 0.13, shin: 0.12, legZ: 0.048, torsoH: 0.3, shY: 0.265, shZ: 0.142, upper: 0.13, fore: 0.14 };
  const pmat = std({ color: '#ffffff', roughness: 0.78 });
  const pdark = std({ color: '#241a14', roughness: 0.5 });
  const pitem = std({ vertexColors: true, roughness: 0.5, metalness: 0.1 });
  const down = (g, len) => g.translate(0, -len / 2, 0);   // конечность висит от сустава вниз
  const merged = (parts) => merge(parts.map(([g, c]) => paintGeo(g.index ? g.toNonIndexed() : g, c)));
  const PG = {
    thigh: down(RB(0.078, PD.thigh + 0.02, 0.078, 0.022), PD.thigh - 0.02),
    shin: down(RB(0.066, PD.shin, 0.066, 0.02), PD.shin),
    shoe: RB(0.105, 0.045, 0.072, 0.016).translate(0.016, -PD.shin + 0.003, 0),
    torso: RB(0.135, PD.torsoH, 0.22, 0.038).translate(0, PD.torsoH / 2 - 0.02, 0),
    upper: down(RB(0.064, PD.upper + 0.025, 0.064, 0.022), PD.upper - 0.025),
    fore: down(RB(0.054, PD.fore, 0.054, 0.02), PD.fore),
    head: RB(0.2, 0.19, 0.19, 0.06).translate(0, 0.1, 0),
    hair: merge([RB(0.212, 0.075, 0.2, 0.03).translate(-0.004, 0.185, 0), RB(0.06, 0.14, 0.2, 0.025).translate(-0.078, 0.12, 0)].map((g) => (g.index ? g.toNonIndexed() : g))),
    // средние — до подбородка (сзади и по бокам), длинные — на плечи и спину
    hairM: merge([RB(0.212, 0.075, 0.2, 0.03).translate(-0.004, 0.185, 0), RB(0.07, 0.2, 0.21, 0.025).translate(-0.072, 0.095, 0),
      ...[-1, 1].map((k) => RB(0.12, 0.13, 0.022, 0.008).translate(-0.035, 0.12, k * 0.103))].map((g) => (g.index ? g.toNonIndexed() : g))),
    hairL: merge([RB(0.212, 0.075, 0.2, 0.03).translate(-0.004, 0.185, 0), RB(0.075, 0.36, 0.22, 0.03).translate(-0.075, 0.02, 0),
      ...[-1, 1].map((k) => RB(0.13, 0.24, 0.024, 0.008).translate(-0.03, 0.065, k * 0.104))].map((g) => (g.index ? g.toNonIndexed() : g))),
    // женская фигура: юбка у бёдер (ноги ниже колен — цвета кожи)
    skirt: RB(0.165, 0.1, 0.255, 0.03).translate(0, -0.01, 0),
    hat: merge([RB(0.218, 0.065, 0.205, 0.026).translate(-0.004, 0.205, 0), new THREE.BoxGeometry(0.1, 0.014, 0.17).translate(0.13, 0.18, 0)].map((g) => (g.index ? g.toNonIndexed() : g))),
    eyes: merge([-1, 1].map((k) => new THREE.BoxGeometry(0.01, 0.032, 0.026).translate(0.101, 0.105, k * 0.045).toNonIndexed())),
    glasses: merge([new THREE.BoxGeometry(0.012, 0.012, 0.16).translate(0.106, 0.118, 0).toNonIndexed(),
      ...[-1, 1].map((k) => new THREE.BoxGeometry(0.01, 0.042, 0.055).translate(0.104, 0.105, k * 0.045).toNonIndexed())])
  };
  // вещи в руке: рука — в начале координат, предплечье уходит вверх (+y); «вверх» для вещи — +x
  const IG = {
    phone: merged([[RB(0.045, 0.075, 0.017, 0.006).translate(0.01, -0.02, 0.012), '#22252b'], [new THREE.BoxGeometry(0.036, 0.06, 0.004).translate(0.01, -0.02, 0.022), '#7fd3ff']]),
    doc: merged([[new THREE.BoxGeometry(0.1, 0.075, 0.01).translate(0.03, -0.02, 0.03), '#fbfbf6'], [new THREE.BoxGeometry(0.06, 0.005, 0.012).translate(0.04, -0.02, 0.031), '#9aa6aa']]),
    receipt: merged([[new THREE.BoxGeometry(0.085, 0.045, 0.008).translate(0.03, -0.015, 0.03), '#ffffff']]),
    cup: merged([[new THREE.CylinderGeometry(0.027, 0.022, 0.065, 12).rotateZ(-Math.PI / 2).translate(0.01, -0.02, 0.035), '#f4f1ea'], [new THREE.CylinderGeometry(0.024, 0.024, 0.004, 12).rotateZ(-Math.PI / 2).translate(0.044, -0.02, 0.035), '#6b3e1f']]),
    cig: merged([[new THREE.CylinderGeometry(0.006, 0.006, 0.05, 6).rotateX(Math.PI / 2).translate(0, -0.01, 0.045), '#f5f5f4'], [new THREE.CylinderGeometry(0.0065, 0.0065, 0.01, 6).rotateX(Math.PI / 2).translate(0, -0.01, 0.073), '#f97316']]),
    bag: merged([[RB(0.09, 0.08, 0.05, 0.02).translate(-0.04, -0.01, 0.035), '#a2702f'], [new THREE.CylinderGeometry(0.018, 0.018, 0.006, 10).rotateX(Math.PI / 2).translate(-0.04, -0.01, 0.062), '#ffd34d']]),
    keys: merged([[new THREE.TorusGeometry(0.016, 0.005, 6, 12).translate(0, -0.02, 0.03), '#ffd34d'], [new THREE.BoxGeometry(0.008, 0.04, 0.006).translate(0, -0.05, 0.03), '#c9ced6']]),
    tool: merged([[new THREE.BoxGeometry(0.014, 0.13, 0.014).translate(0, -0.06, 0.02), '#b9c0c8'], [new THREE.BoxGeometry(0.03, 0.018, 0.04).translate(0, -0.125, 0.02), '#8d949c']]),
    megaphone: merged([[new THREE.CylinderGeometry(0.05, 0.016, 0.12, 14, 1, true).rotateZ(-Math.PI / 2).translate(0.17, 0.075, 0), '#c9ced6'], [new THREE.TorusGeometry(0.05, 0.007, 6, 16).rotateY(Math.PI / 2).translate(0.23, 0.075, 0), '#e8ecf1']]),
    towel: merged([[new THREE.BoxGeometry(1, 0.01, 0.42), '#ffffff'], ...[-0.3, 0, 0.3].map((x) => [new THREE.BoxGeometry(0.1, 0.012, 0.42).translate(x, 0, 0), '#e8505b'])]),
    ring: merged([[new THREE.TorusGeometry(0.2, 0.018, 6, 24).rotateX(Math.PI / 2), '#eafcff']])
  };
  IG.ring.computeBoundingSphere();
  const PPARTS = { thigh: pmat, shin: pmat, shoe: pmat, torso: pmat, skirt: pmat, upper: pmat, fore: pmat, head: pmat, hair: pmat, hairM: pmat, hairL: pmat, hat: pmat, eyes: pdark, glasses: pdark };
  const HAIR_PART = { short: 'hair', medium: 'hairM', long: 'hairL', none: null };
  const pm = { cap: 0, meshes: {}, n: {} };
  function pgrow(need) {
    if (pm.cap >= need) return;
    for (const ms of Object.values(pm.meshes)) { root.remove(ms); ms.dispose(); }
    pm.cap = Math.max(16, 2 ** Math.ceil(Math.log2(need)));
    for (const k of Object.keys(PPARTS)) pm.meshes[k] = instanced(PG[k], PPARTS[k], pm.cap * (['thigh', 'shin', 'shoe', 'upper', 'fore'].includes(k) ? 2 : 1), true);
    for (const k of Object.keys(IG)) pm.meshes[`i_${k}`] = instanced(IG[k], pitem, pm.cap, k !== 'ring' && k !== 'towel');
  }
  const pst = new Map();       // id человека → { yaw, fy, x, z, f }
  const _B = new THREE.Matrix4(), _T = new THREE.Matrix4(), _H = new THREE.Matrix4(), _L = new THREE.Matrix4(), _A = new THREE.Matrix4(), _K = new THREE.Matrix4(), _r = new THREE.Matrix4();
  const TOWELS = ['#e8505b', '#2f6db5', '#f39c12', '#16a085', '#8e44ad'];
  let pframe = 0;
  const pcols = new Map();
  const pcolor = (hex) => { let c = pcols.get(hex); if (!c) { c = new THREE.Color(hex || '#888888'); pcols.set(hex, c); } return c; };
  function putPart(k, m, color) {
    const ms = pm.meshes[k], i = pm.n[k]++;
    ms.setMatrixAt(i, m);
    if (color) ms.setColorAt(i, pcolor(color));
  }
  // m = parent · сдвиг · поворот вокруг оси z (вперёд — +), затем вокруг x (в сторону)
  function joint(out, parent, x, y, z, rz, rx = 0) {
    out.copy(parent).multiply(_r.makeTranslation(x, y, z));
    if (rz) out.multiply(_r.makeRotationZ(rz));
    if (rx) out.multiply(_r.makeRotationX(rx));
    return out;
  }
  /** Поза: углы суставов (рад). Вперёд — плюс; колени сгибаются минусом, локти — плюсом */
  function poseOf(e, rt) {
    const o = { hipX: 0, hipY: PD.hip, lean: 0, head: 0, lt: 0, rt: 0, lk: 0, rk: 0, la: 0.04, ra: 0.04, le: 0.12, re: 0.12, rabd: 0.1, labd: 0.1, item: e.carry || null, frame: 'hand' };
    const sd = e.seed || 0;
    if (e.moving) {
      const ph = ((e.step || 0) / 2.4) * (Math.PI * 2 / 0.62);
      o.lt = 0.5 * Math.sin(ph); o.rt = -o.lt;
      o.lk = -0.75 * Math.max(0, Math.sin(ph - 1.2)); o.rk = -0.75 * Math.max(0, Math.sin(ph + Math.PI - 1.2));
      o.la = -0.45 * Math.sin(ph); o.ra = -o.la; o.le = o.re = 0.3;
      o.hipY += 0.012 * Math.abs(Math.cos(ph));
    } else {
      // дышит и чуть покачивает руками
      o.la = 0.05 + 0.03 * Math.sin(rt * 1.3 + sd); o.ra = 0.05 + 0.03 * Math.sin(rt * 1.3 + sd + 1);
    }
    const p = e.pose;
    if (p === 'sit' || p === 'sad') {
      o.hipX = -0.1; o.hipY = 0.185; o.lt = o.rt = Math.PI / 2; o.lk = o.rk = -Math.PI / 2 + 0.05;
      if (e.desk) {   // за компьютером: руки на клавиатуре, печатает
        o.lean = 0.12; o.la = o.ra = 0.8; o.le = 0.65 + 0.07 * Math.sin(rt * 15 + sd); o.re = 0.65 + 0.07 * Math.sin(rt * 15 + sd + 2.1);
      } else { o.la = o.ra = 0.42; o.le = o.re = 0.75; }
      if (p === 'sad') { o.lean = 0.32; o.head = 0.38; o.la = o.ra = 0.3; o.le = o.re = 0.5; }
    } else if (p === 'ride') {
      o.hipX = -0.05; o.hipY = 0.02; o.lt = o.rt = 1.25; o.lk = o.rk = -1.1; o.la = o.ra = 1.05; o.le = o.re = 0.35; o.lean = 0.12; o.rabd = o.labd = 0.05;
    } else if (p === 'phone') {
      o.item = 'phone';
      if (e.moving) { o.ra = 0.28; o.re = 1.3; } else { o.ra = 0.42; o.re = 2.5; o.rabd = -0.18; }
    } else if (p === 'megaphone' && !e.moving) {
      o.item = 'megaphone'; o.frame = 'head'; o.ra = 1.25; o.re = 1.25; o.rabd = -0.12;
    } else if (p === 'press' && !e.moving) {
      // нажимает кнопки на панели стойки
      const tap = Math.sin(rt * 6 + sd) > 0.55 ? 1 : 0;
      o.ra = 1.35 + 0.12 * tap; o.re = 0.35 - 0.2 * tap; o.rabd = -0.12; o.head = -0.06;
    } else if ((p === 'sip' || p === 'smoke') && !e.moving) {
      // стакан или сигарета: то у рта (как в 2D — mouthUp), то в опущенной руке
      if ((rt * 0.22 + sd) % 1 < 0.28) { o.ra = 0.42; o.re = 2.5; o.rabd = -0.18; o.head = 0.08; } else { o.ra = 0.35; o.re = 1.15; }
      o.hold = true;
    } else if (p === 'cable' && !e.moving) {
      const w = Math.sin(rt * 5 + sd);
      o.ra = 2.25 + 0.25 * w; o.la = 2.25 - 0.25 * w; o.re = o.le = 0.55; o.rabd = o.labd = -0.05; o.head = -0.12;
    } else if (p === 'repair') {
      o.item = 'tool'; o.ra = 1.0 + 0.45 * Math.sin(rt * 9 + sd); o.re = 0.55; o.lean = 0.12;
    }
    if (o.item && !o.hold && o.item !== 'phone' && o.item !== 'tool' && o.item !== 'megaphone') { o.ra = 0.45; o.re = 1.05; }
    return o;
  }
  /** Расставить людей; true — кто-то сдвинулся или пошевелился (тень) */
  function people(list, dt, rt) {
    pframe++;
    pgrow(list.length + 1);
    for (const k of Object.keys(pm.meshes)) pm.n[k] = 0;
    const blobs = !renderer.shadowMap.enabled;
    const kYaw = 1 - Math.exp(-(dt || 0) * 10), kY = 1 - Math.exp(-(dt || 0) * 16);
    let moved = false;
    for (const e of list) {
      let x = e.x, z = e.y, target = Math.atan2(-(e.hy || 0), e.hx || 1);
      const ride = e.ride != null ? vst.get(e.ride) : null;
      if (e.ride != null && !ride) continue;
      if (ride) { x = ride.x; z = ride.z; target = ride.yaw; }
      const swim = e.pose === 'swim';
      // седок — бёдра на сиденье; пловец — по плечи в воде
      const fy = ride ? ride.y + ride.seat : swim ? WY - 0.53 : groundAt(x, z);
      let st = pst.get(e.id);
      if (!st) { st = { yaw: target, fy }; pst.set(e.id, st); }
      let dy = target - st.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const yaw = ride || Math.abs(dy) < 1e-3 ? target : st.yaw + dy * kYaw;
      const fyy = ride || swim || Math.abs(fy - st.fy) < 1e-3 ? fy : st.fy + (fy - st.fy) * kY;
      if (yaw !== st.yaw || fyy !== st.fy || x !== st.x || z !== st.z || e.moving) moved = true;
      Object.assign(st, { yaw, fy: fyy, x, z, f: pframe });
      let by = fyy;
      const o = poseOf(e, rt);
      if (swim) { by += 0.015 * Math.sin(rt * 3 + (e.seed || 0)); const up = Math.sin(rt * 4 + (e.seed || 0)) > 0.6; o.la = o.ra = up ? 2.7 : 0.8; o.le = o.re = up ? 0.2 : 0.6; }
      // основа: место, поворот, масштаб
      _B.compose(_vp.set(x, by, z), _vq.setFromAxisAngle(_vup, yaw), _vs.set(SC, SC, SC));
      if (e.pose === 'lie') {
        // лежит на спине на полотенце, голова — назад (−x)
        _K.compose(_vp.set(x, by + 0.003, z), _vq, _vs.set(1, 1, 1)).multiply(_r.makeTranslation(-0.12, 0, 0));
        putPart('i_towel', _K);
        pm.meshes.i_towel.setColorAt(pm.n.i_towel - 1, pcolor(TOWELS[Math.floor((e.seed || 0) * 10) % TOWELS.length]));
        _B.multiply(_r.makeTranslation(0, 0.065, 0)).multiply(_r.makeRotationZ(Math.PI / 2)).multiply(_r.makeTranslation(0, -PD.hip, 0));
        o.la = o.ra = 0.02; o.le = o.re = 0; o.labd = o.rabd = 0.18; o.item = null;
      }
      // бёдра и ноги
      for (const [side, t, k] of [[-1, o.lt, o.lk], [1, o.rt, o.rk]]) {
        joint(_L, _B, o.hipX, o.hipY, side * PD.legZ, t);
        putPart('thigh', _L, e.pants);
        joint(_K, _L, 0, -PD.thigh, 0, k);
        putPart('shin', _K, e.body === 'f' ? e.skin : e.pants);
        putPart('shoe', _K, '#1c1a18');
      }
      // туловище, голова, руки
      joint(_T, _B, o.hipX, o.hipY, 0, -o.lean);
      putPart('torso', _T, e.shirt);
      if (e.body === 'f') putPart('skirt', _T, e.pants);
      joint(_H, _T, 0.005, PD.torsoH - 0.015, 0, -o.head);
      putPart('head', _H, e.skin);
      const hairPart = HAIR_PART[e.hairLen] === undefined ? 'hair' : HAIR_PART[e.hairLen];
      if (hairPart) putPart(hairPart, _H, e.hair);
      putPart('eyes', _H);
      if (e.hat) putPart('hat', _H, e.hat);
      if (e.glasses) putPart('glasses', _H);
      for (const [side, a, el, ab] of [[-1, o.la, o.le, o.labd], [1, o.ra, o.re, o.rabd]]) {
        joint(_A, _T, 0, PD.shY, side * PD.shZ, a, -side * ab);
        putPart('upper', _A, e.shirt);
        joint(_K, _A, 0, -PD.upper, 0, el);
        putPart('fore', _K, e.skin);
        if (side > 0 && o.item && IG[o.item]) {
          if (o.frame === 'head') putPart(`i_${o.item}`, _H);
          else { _L.copy(_K).multiply(_r.makeTranslation(0, -PD.fore, 0)); putPart(`i_${o.item}`, _L); }
        }
      }
      if (swim) { _K.compose(_vp.set(x, WY + 0.004, z), _vq.identity(), _vs.set(1, 1, 1)); putPart('i_ring', _K); }
      if (blobs && !swim && !ride) blob.list.push([x, by + 0.005, z, e.pose === 'lie' ? 0.9 : 0.32, e.pose === 'lie' ? 0.4 : 0.32, yaw]);
    }
    for (const [k, ms] of Object.entries(pm.meshes)) {
      const n = pm.n[k] || 0;
      if (ms.count !== n) moved = true;
      ms.count = n; ms.visible = n > 0;
      ms.instanceMatrix.needsUpdate = true;
      if (ms.instanceColor) ms.instanceColor.needsUpdate = true;
    }
    for (const [id, st] of pst) if (st.f !== pframe) pst.delete(id);
    return moved;
  }

  /* ---------- ИИ-сотрудники: роботы ----------
   * ИИ-агенты — человекоподобные роботы: белый корпус, тёмный визор со светящимися глазами, полоса цвета
   * отдела и вещь отдела в руке. ИИ-боты — машины по своей работе. Скрипт-боты — механизмы без лица (это код).
   * Лицом модель смотрит в +z. У робота корпус — одна сетка (цвета в вершинах), огоньки — вторая; то, что
   * двигается или мигает (ноги, шлагбаум, лампы, голограмма, фонарь, луч), — отдельные маленькие сетки.
   * Приостановлен — корпус серее, все огоньки гаснут; кончился лимит — огоньки жёлтые. */
  const RC = { shell: '#f3f5f8', shell2: '#dfe4ea', joint: '#2b3039', visor: '#0d1117', paper: '#fbfbf6', dark: '#22252b', metal: '#b9c0c8',
    rubber: '#1b1d22', yellow: '#facc15', red: '#ef4444', white: '#ffffff', post: '#3a414c', mast: '#7b828c', badge: '#1e3a8a', lens: '#1e293b' };
  const RDEPT = { mkt: '#ec4899', sales: '#f59e0b', fin: '#22c55e', hr: '#a855f7', svc: '#3b82f6', log: '#14b8a6' };
  const rBody = patch(std({ vertexColors: true, roughness: 0.36, metalness: 0.08 }));
  const rBodyOff = patch(std({ vertexColors: true, color: '#9ea4ac', roughness: 0.5, metalness: 0.05 }));
  const rGlow = new THREE.MeshBasicMaterial({ vertexColors: true });
  const rGlowOff = new THREE.MeshBasicMaterial({ color: '#2a2e35' });
  const rGlowBudget = new THREE.MeshBasicMaterial({ color: '#facc15' });
  const _re = new THREE.Euler(), _rq = new THREE.Quaternion(), _rp = new THREE.Vector3(), _rs = new THREE.Vector3();
  const rmat = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) => new THREE.Matrix4().compose(_rp.set(x, y, z), _rq.setFromEuler(_re.set(rx, ry, rz)), _rs.set(s, s, s));
  const rsph = (r, s = 12) => new THREE.SphereGeometry(r, s, Math.max(6, Math.round(s * 0.7)));
  const rtor = (r, t, rs, ts, arc = Math.PI * 2) => new THREE.TorusGeometry(r, t, rs, ts, arc);
  // сборщик деталей: списки «корпус» (b) и «огоньки» (g) и своя матрица (рука, планшет, камера…)
  const coll = () => ({ b: [], g: [], m: new THREE.Matrix4() });
  const sub = (c, x, y, z, rx = 0, ry = 0, rz = 0, s = 1, into = c) => ({ b: into.b, g: into.g, m: c.m.clone().multiply(rmat(x, y, z, rx, ry, rz, s)) });
  /** Деталь: цвет со звёздочкой ('*#22c55e') — светится (уходит в «огоньки») */
  function ad(c, geo, col, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    g.applyMatrix4(c.m.clone().multiply(rmat(x, y, z, rx, ry, rz)));
    const lit = col[0] === '*';
    paintGeo(g, lit ? col.slice(1) : col);
    (lit ? c.g : c.b).push(g);
  }
  function rmesh(list, mat, cast = true) {
    if (!list.length) return null;
    const m = new THREE.Mesh(merge(list), mat);
    m.castShadow = cast; m.receiveShadow = true;
    return m;
  }
  /** Своя лампочка (мигает отдельно от остальных огоньков) */
  function rlamp(list, color, extra = {}) {
    const m = new THREE.Mesh(merge(list), new THREE.MeshBasicMaterial({ color, ...extra }));
    m.material.userData.own = true;
    return m;
  }
  function rHead(c, acc, y, { w = 0.2, h = 0.17, d = 0.18, antenna = true } = {}) {
    ad(c, RB(w, h, d, 0.055), RC.shell, 0, y + h / 2, 0);
    ad(c, RB(w * 0.86, h * 0.56, 0.02, 0.02), RC.visor, 0, y + h * 0.52, d / 2 - 0.004);
    for (const k of [-1, 1]) ad(c, RB(0.042, 0.022, 0.012, 0.008), `*${acc}`, k * w * 0.2, y + h * 0.56, d / 2 + 0.008);
    for (const k of [-1, 1]) ad(c, cyl(0.035, 0.035, 0.022, 12), acc, k * (w / 2 + 0.006), y + h * 0.52, 0, 0, 0, Math.PI / 2);
    if (antenna) {
      ad(c, cyl(0.006, 0.006, 0.07, 6), RC.joint, 0.04, y + h + 0.035, -0.02);
      ad(c, rsph(0.018, 8), `*${acc}`, 0.04, y + h + 0.075, -0.02);
    }
  }
  // руки ИИ-агентов: наклон [x, z] левой и правой — по вещи отдела
  const RARM = { mkt: { R: [-1.25, 0.25] }, sales: { R: [-0.9, 0.08] }, fin: { L: [-1.05, -0.25], R: [-1.05, 0.25] }, hr: { L: [-0.8, -0.08] }, svc: { R: [-0.5, 0.08] }, log: { L: [-1.05, -0.25], R: [-1.05, 0.25] } };
  const RPROP = {
    mkt: (R, L, c, acc) => {   // мегафон у рта
      ad(R, cyl(0.05, 0.018, 0.12, 14), RC.metal, 0, -0.3, 0.05, Math.PI / 2 + 0.3);
      ad(R, rtor(0.05, 0.007, 6, 16), acc, 0, -0.32, 0.11, 0.3);
    },
    sales: (R, L, c, acc) => { // гарнитура и телефон
      ad(c, rtor(0.112, 0.009, 6, 20, Math.PI), RC.joint, 0, 0.668, -0.01);
      ad(c, cyl(0.005, 0.005, 0.1, 6), RC.joint, -0.1, 0.625, 0.055, 1.25, 0, 0.35);
      ad(c, rsph(0.014, 8), `*${acc}`, -0.072, 0.612, 0.1);
      ad(R, RB(0.045, 0.08, 0.012, 0.006), RC.dark, 0, -0.29, 0.03, 0.4);
      ad(R, RB(0.036, 0.062, 0.004, 0.003), `*${acc}`, 0, -0.29, 0.037, 0.4);
    },
    fin: (R, L, c, acc) => {   // калькулятор с зелёным экраном
      const k = sub(c, 0, 0.43, 0.17, 1.15);
      ad(k, RB(0.13, 0.014, 0.16, 0.008), RC.dark);
      ad(k, RB(0.09, 0.006, 0.03, 0.003), `*${acc}`, 0, 0.008, -0.05);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ad(k, RB(0.022, 0.008, 0.018, 0.004), RC.shell, -0.03 + i * 0.03, 0.009, -0.005 + j * 0.028);
    },
    hr: (R, L, c, acc) => {    // планшет-клипборд с листом
      const k = sub(c, -0.11, 0.36, 0.17, -0.9, 0.2, 0);
      ad(k, RB(0.11, 0.008, 0.15, 0.006), acc);
      ad(k, RB(0.09, 0.004, 0.11, 0.002), RC.paper, 0, 0.006, 0.01);
      ad(k, RB(0.04, 0.012, 0.02, 0.004), RC.metal, 0, 0.008, -0.07);
    },
    svc: (R, L, c, acc) => {   // кепка механика и гаечный ключ
      ad(c, RB(0.215, 0.05, 0.195, 0.025), acc, 0, 0.765, -0.005);
      ad(c, RB(0.17, 0.012, 0.08, 0.006), acc, 0, 0.75, 0.115);
      ad(R, RB(0.018, 0.16, 0.012, 0.005), RC.metal, 0, -0.32, 0.03, 0.2);
      ad(R, rtor(0.022, 0.008, 6, 12, Math.PI * 1.5), RC.metal, 0, -0.41, 0.05, 0.2, 0, 0.8);
    },
    log: (R, L, c, acc) => {   // планшет с картой маршрута
      const k = sub(c, 0, 0.44, 0.17, 1.2);
      ad(k, RB(0.18, 0.012, 0.12, 0.008), RC.dark);
      ad(k, RB(0.16, 0.004, 0.1, 0.003), '*#0f766e', 0, 0.006, 0);
      for (const [x, z] of [[-0.05, 0.02], [0, -0.02], [0.05, 0.025]]) ad(k, rsph(0.008, 6), `*${acc}`, x, 0.012, z);
    }
  };
  /** ИИ-агент: ноги — отдельные сетки (шагают), остальное — одна */
  function rAgent(c, o, dept, acc) {
    const legs = [];
    for (const k of [-1, 1]) {
      const L = coll();
      ad(L, RB(0.07, 0.12, 0.075, 0.025), RC.shell2, 0, -0.06, 0);
      ad(L, rsph(0.03, 10), RC.joint, 0, -0.125, 0);
      ad(L, RB(0.064, 0.11, 0.07, 0.022), RC.shell, 0, -0.19, 0);
      ad(L, RB(0.085, 0.035, 0.11, 0.014), RC.joint, 0, -0.243, 0.015);
      const pv = new THREE.Group(); pv.position.set(k * 0.045, 0.26, 0);
      const m = rmesh(L.b, rBody); pv.add(m); o.bodies.push(m); o.g.add(pv);
      legs.push(pv);
    }
    o.legs = legs;
    ad(c, RB(0.2, 0.08, 0.14, 0.03), RC.joint, 0, 0.27, 0);
    ad(c, RB(0.22, 0.25, 0.15, 0.05), RC.shell, 0, 0.42, 0);
    ad(c, RB(0.07, 0.16, 0.012, 0.012), acc, 0, 0.43, 0.076);
    ad(c, cyl(0.022, 0.022, 0.01, 14), `*${acc}`, 0.065, 0.5, 0.077, Math.PI / 2);
    ad(c, cyl(0.035, 0.04, 0.04, 12), RC.joint, 0, 0.565, 0);
    rHead(c, acc, 0.585);
    const tilt = RARM[dept] || {};
    const arms = [-1, 1].map((k) => {
      const t = (k < 0 ? tilt.L : tilt.R) || [0, k * 0.08];
      const A = sub(c, k * 0.135, 0.52, 0, t[0], 0, t[1]);
      ad(A, rsph(0.034, 10), RC.joint);
      ad(A, RB(0.055, 0.11, 0.06, 0.02), RC.shell, 0, -0.07, 0);
      ad(A, rsph(0.024, 8), RC.joint, 0, -0.13, 0);
      ad(A, RB(0.05, 0.1, 0.055, 0.02), RC.shell2, 0, -0.185, 0);
      ad(A, RB(0.045, 0.04, 0.045, 0.016), RC.joint, 0, -0.25, 0);
      return A;
    });
    if (RPROP[dept]) RPROP[dept](arms[1], arms[0], c, acc);
  }
  /** ИИ-боты и скрипт-боты: каждый по своей работе */
  const RBOT = {
    // ① Консультант у стойки: колонна на колесе, голова-экран с «облачком» переписки, огоньки WhatsApp и Telegram
    client(c, o, acc) {
      ad(c, cyl(0.1, 0.12, 0.05, 20), RC.joint, 0, 0.025, 0);
      ad(c, cyl(0.04, 0.04, 0.09, 12), RC.rubber, 0, 0.045, 0, 0, 0, Math.PI / 2);
      ad(c, RB(0.16, 0.24, 0.14, 0.06), RC.shell, 0, 0.19, 0);
      ad(c, RB(0.06, 0.14, 0.012, 0.01), acc, 0, 0.19, 0.072);
      for (const k of [-1, 1]) { ad(c, rsph(0.022, 8), RC.joint, k * 0.088, 0.26, 0); ad(c, RB(0.035, 0.09, 0.04, 0.015), RC.shell2, k * 0.1, 0.21, 0.02, -0.3, 0, k * 0.2); }
      ad(c, cyl(0.025, 0.025, 0.04, 10), RC.joint, 0, 0.33, 0);
      ad(c, RB(0.24, 0.17, 0.07, 0.04), RC.shell, 0, 0.42, 0);
      ad(c, RB(0.21, 0.14, 0.012, 0.025), RC.visor, 0, 0.42, 0.031);
      ad(c, RB(0.11, 0.065, 0.008, 0.03), `*${RC.white}`, -0.01, 0.43, 0.04);
      for (const x of [-0.035, -0.01, 0.015]) ad(c, rsph(0.008, 6), RC.visor, x, 0.43, 0.045);
      ad(c, RB(0.022, 0.022, 0.008, 0.004), `*${RC.white}`, -0.05, 0.395, 0.04, 0, 0, 0.7);
      const wa = coll(), tg = coll();
      ad(wa, rsph(0.016, 8), '#25D366', -0.125, 0.45, 0.01);
      ad(tg, rsph(0.016, 8), '#2AABEE', 0.125, 0.45, 0.01);
      o.wa = rlamp(wa.b, '#25D366'); o.tg = rlamp(tg.b, '#2AABEE');
      o.g.add(o.wa, o.tg);
    },
    // ② Сканер: копир на гусеницах — стеклянная крышка, бегущий синий луч, лист в лотке, глаз-камера на стебле
    docs(c, o, acc) {
      for (const k of [-1, 1]) ad(c, RB(0.05, 0.06, 0.26, 0.025), RC.rubber, k * 0.11, 0.03, 0);
      ad(c, RB(0.24, 0.16, 0.24, 0.035), RC.shell, 0, 0.14, 0);
      ad(c, RB(0.2, 0.012, 0.2, 0.01), RC.visor, 0, 0.225, 0);
      ad(c, RB(0.18, 0.012, 0.01, 0.004), RC.dark, 0, 0.1, 0.12);
      ad(c, RB(0.13, 0.004, 0.11, 0.002), RC.paper, 0, 0.1, 0.165, 0.18);
      ad(c, RB(0.2, 0.025, 0.012, 0.008), acc, 0, 0.175, 0.121);
      ad(c, cyl(0.008, 0.008, 0.14, 6), RC.joint, 0.08, 0.3, -0.06);
      ad(c, RB(0.08, 0.06, 0.07, 0.025), RC.shell, 0.08, 0.39, -0.06);
      ad(c, cyl(0.022, 0.022, 0.02, 14), RC.visor, 0.08, 0.39, -0.02, Math.PI / 2);
      ad(c, cyl(0.011, 0.011, 0.022, 10), `*${acc}`, 0.08, 0.39, -0.012, Math.PI / 2);
      const b = coll();
      ad(b, RB(0.2, 0.012, 0.025, 0.006), '#60a5fa', 0, 0.232, 0);
      o.beam = rlamp(b.b, '#60a5fa');
      o.g.add(o.beam);
    },
    // ③ Наставник: летающий шар с одним добрым глазом, светящееся кольцо снизу, «шапочка выпускника»
    assistant(c, o, acc) {
      const y = 0.55;
      ad(c, rsph(0.12, 20), RC.shell, 0, y, 0);
      ad(c, rtor(0.122, 0.012, 6, 28), acc, 0, y, 0, Math.PI / 2);
      ad(c, RB(0.15, 0.085, 0.05, 0.035), RC.visor, 0, y + 0.02, 0.095);
      ad(c, rsph(0.026, 10), '*#fbbf24', 0, y + 0.02, 0.12);
      ad(c, rtor(0.06, 0.008, 6, 20), `*${acc}`, 0, y - 0.15, 0, Math.PI / 2);
      ad(c, cyl(0.004, 0.004, 0.06, 6), RC.joint, 0, y + 0.15, 0);
      ad(c, RB(0.07, 0.012, 0.07, 0.004), RC.dark, 0, y + 0.185, 0, 0, Math.PI / 4, 0);
      ad(c, cyl(0.002, 0.002, 0.05, 4), RC.yellow, 0.03, y + 0.16, 0.03);
    },
    // ④ Счетовод: касса на ножках — клавиши, зелёное табло, лента чека сверху (вылезает, когда работает)
    ledger(c, o, acc) {
      for (const k of [-1, 1]) { ad(c, RB(0.035, 0.08, 0.035, 0.012), RC.joint, k * 0.07, 0.04, 0); ad(c, RB(0.06, 0.02, 0.07, 0.008), RC.joint, k * 0.07, 0.01, 0.01); }
      ad(c, RB(0.24, 0.2, 0.17, 0.04), RC.shell, 0, 0.18, 0);
      ad(c, RB(0.18, 0.05, 0.012, 0.008), RC.visor, 0, 0.24, 0.086);
      ad(c, RB(0.15, 0.025, 0.006, 0.004), '*#4ade80', 0, 0.24, 0.093);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) ad(c, RB(0.03, 0.02, 0.012, 0.005), j === 1 && i === 3 ? acc : RC.shell2, -0.06 + i * 0.04, 0.17 - j * 0.035, 0.09);
      for (const k of [-1, 1]) { ad(c, rsph(0.03, 10), RC.shell, k * 0.06, 0.3, 0.05); ad(c, rsph(0.016, 8), `*${acc}`, k * 0.06, 0.3, 0.075); }
      const p = coll();
      ad(p, RB(0.07, 0.11, 0.004, 0.002), RC.paper, 0, 0.055, 0);
      for (let i = 0; i < 3; i++) ad(p, RB(0.045, 0.005, 0.006, 0.002), RC.dark, 0, 0.035 + i * 0.022, 0.004);
      const pv = new THREE.Group(); pv.position.set(0, 0.275, -0.02); pv.rotation.x = -0.25;
      const m = rmesh(p.b, rBody); pv.add(m); o.bodies.push(m); o.g.add(pv);
      o.paper = pv;
    },
    // ⑤ Инспектор: четвероногий, фонарь-голова (светит, когда проверяет машину), полоса, планшет на спине
    inspector(c, o, acc) {
      for (const [x, z] of [[-0.09, 0.14], [0.09, 0.14], [-0.09, -0.14], [0.09, -0.14]]) {
        ad(c, RB(0.035, 0.11, 0.04, 0.014), RC.shell2, x, 0.17, z, z > 0 ? -0.3 : 0.3);
        ad(c, rsph(0.02, 8), RC.joint, x, 0.11, z + (z > 0 ? 0.02 : -0.02));
        ad(c, RB(0.03, 0.1, 0.035, 0.012), RC.joint, x, 0.06, z, z > 0 ? 0.25 : -0.25);
        ad(c, RB(0.04, 0.02, 0.05, 0.008), RC.rubber, x, 0.01, z);
      }
      ad(c, RB(0.2, 0.1, 0.38, 0.045), RC.shell, 0, 0.25, 0);
      ad(c, RB(0.205, 0.028, 0.1, 0.008), RC.yellow, 0, 0.25, 0.05);
      for (let i = 0; i < 3; i++) ad(c, RB(0.207, 0.03, 0.014, 0.002), RC.dark, 0, 0.25, 0.015 + i * 0.03);
      ad(c, RB(0.12, 0.008, 0.14, 0.005), RC.dark, 0, 0.305, -0.06);
      ad(c, RB(0.1, 0.004, 0.11, 0.003), '*#0ea5e9', 0, 0.311, -0.06);
      ad(c, cyl(0.025, 0.03, 0.05, 10), RC.joint, 0, 0.32, 0.17);
      ad(c, RB(0.12, 0.09, 0.1, 0.035), RC.shell, 0, 0.37, 0.2);
      ad(c, cyl(0.035, 0.035, 0.03, 14), RC.joint, 0, 0.37, 0.255, Math.PI / 2);
      ad(c, cyl(0.004, 0.004, 0.08, 6), RC.joint, 0.04, 0.45, 0.18);
      ad(c, rsph(0.012, 6), `*${acc}`, 0.04, 0.49, 0.18);
      const t = coll();
      ad(t, cyl(0.028, 0.028, 0.012, 14), '#fde68a', 0, 0.37, 0.272, Math.PI / 2);
      o.torch = rlamp(t.b, '#fde68a');
      // луч фонаря: виден, только когда проверяет
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.6, 16, 1, true).translate(0, -0.3, 0).rotateX(-Math.PI / 2 + 0.35).translate(0, 0.37, 0.28),
        new THREE.MeshBasicMaterial({ color: '#fff3c4', transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
      cone.material.userData.own = true; cone.visible = false; cone.castShadow = false;
      o.cone = cone;
      o.g.add(o.torch, cone);
    },
    // ⑥ Диспетчер: на колёсиках, гарнитура, над рукой — голограмма карты с маршрутом (ярче, когда работает)
    dispatcher(c, o, acc) {
      for (const [x, z] of [[-0.07, 0.06], [0.07, 0.06], [0, -0.08]]) ad(c, cyl(0.025, 0.025, 0.03, 10), RC.rubber, x, 0.025, z, 0, 0, Math.PI / 2);
      ad(c, RB(0.2, 0.05, 0.2, 0.025), RC.joint, 0, 0.06, 0);
      ad(c, RB(0.15, 0.26, 0.13, 0.05), RC.shell, 0, 0.22, 0);
      ad(c, RB(0.05, 0.18, 0.012, 0.01), acc, 0, 0.22, 0.066);
      ad(c, cyl(0.03, 0.035, 0.04, 10), RC.joint, 0, 0.37, 0);
      rHead(c, acc, 0.39, { w: 0.17, h: 0.14, d: 0.15, antenna: false });
      ad(c, rtor(0.096, 0.008, 6, 18, Math.PI), RC.joint, 0, 0.46, -0.01);
      ad(c, cyl(0.005, 0.005, 0.08, 6), RC.joint, -0.085, 0.43, 0.05, 1.25, 0, 0.35);
      ad(c, rsph(0.012, 6), `*${acc}`, -0.06, 0.418, 0.09);
      const a = sub(c, 0.1, 0.3, 0, -1.0, 0, 0.2);
      ad(a, rsph(0.022, 8), RC.joint);
      ad(a, RB(0.04, 0.14, 0.045, 0.015), RC.shell2, 0, -0.08, 0);
      const pts = [[0.09, 0.05], [0.14, 0.14], [0.2, 0.1], [0.24, 0.19]];
      for (let i = 0; i < pts.length; i++) {
        ad(c, rsph(0.012, 6), '*#fbbf24', pts[i][0], 0.506, pts[i][1]);
        if (i) { const [x0, z0] = pts[i - 1], [x1, z1] = pts[i]; ad(c, RB(Math.hypot(x1 - x0, z1 - z0), 0.004, 0.006, 0.002), '*#fbbf24', (x0 + x1) / 2, 0.506, (z0 + z1) / 2, 0, -Math.atan2(z1 - z0, x1 - x0), 0); }
      }
      const h = coll();
      ad(h, cyl(0.13, 0.13, 0.004, 28), '#5eead4', 0.17, 0.5, 0.12);
      ad(h, cyl(0.002, 0.03, 0.3, 8), '#5eead4', 0.17, 0.35, 0.12);
      o.holo = rlamp(h.b, '#5eead4', { transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide });
      o.holo.castShadow = false;
      o.g.add(o.holo);
    },
    // ⑦ Аналитик: на штативе-треноге, на груди экран с графиком, в руке большая лупа (линза ярче, когда сверяет)
    analyst(c, o, acc) {
      for (const a of [0, 2.09, 4.19]) ad(c, cyl(0.011, 0.011, 0.17, 6), RC.joint, Math.sin(a) * 0.055, 0.075, Math.cos(a) * 0.055, Math.cos(a) * 0.38, 0, -Math.sin(a) * 0.38);
      ad(c, cyl(0.05, 0.05, 0.03, 12), RC.joint, 0, 0.165, 0);
      ad(c, RB(0.17, 0.21, 0.13, 0.05), RC.shell, 0, 0.28, 0);
      ad(c, RB(0.12, 0.08, 0.012, 0.01), RC.visor, 0, 0.3, 0.066);
      for (let i = 0; i < 3; i++) ad(c, RB(0.018, 0.02 + i * 0.015, 0.004, 0.002), `*${acc}`, -0.03 + i * 0.03, 0.283 + i * 0.0075, 0.074);
      ad(c, cyl(0.03, 0.035, 0.035, 10), RC.joint, 0, 0.4, 0);
      rHead(c, acc, 0.415, { w: 0.16, h: 0.13, d: 0.14 });
      ad(c, rsph(0.02, 8), RC.joint, 0.095, 0.35, 0);
      ad(c, RB(0.035, 0.11, 0.04, 0.014), RC.shell2, 0.12, 0.31, 0.04, -0.7, 0, 0.25);
      ad(c, cyl(0.008, 0.008, 0.07, 6), RC.dark, 0.14, 0.28, 0.1, -0.5, 0, 0);
      ad(c, rtor(0.05, 0.009, 6, 22), RC.joint, 0.15, 0.32, 0.14);
      const l = coll();
      ad(l, cyl(0.046, 0.046, 0.004, 22), '#fde047', 0.15, 0.32, 0.14, Math.PI / 2);
      o.lens = rlamp(l.b, '#fde047', { transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
      o.lens.castShadow = false;
      o.g.add(o.lens);
    },
    // Охранник: пост-турникет — лампа (зелёная — пропускает, красная — остановил диалог), шлагбаум, щит
    guard(c, o) {
      ad(c, RB(0.2, 0.03, 0.2, 0.01), RC.joint, 0, 0.015, 0);
      ad(c, RB(0.11, 0.48, 0.11, 0.02), RC.post, 0, 0.27, 0);
      ad(c, RB(0.115, 0.04, 0.115, 0.01), RC.yellow, 0, 0.12, 0);
      ad(c, cyl(0.04, 0.045, 0.02, 14), RC.joint, 0, 0.52, 0);
      ad(c, RB(0.075, 0.09, 0.008, 0.02), RC.badge, 0, 0.36, 0.058);
      ad(c, RB(0.04, 0.05, 0.004, 0.012), RC.white, 0, 0.365, 0.063);
      const l = coll();
      ad(l, cyl(0.035, 0.035, 0.06, 14), '#22c55e', 0, 0.56, 0);
      ad(l, rsph(0.035, 12), '#22c55e', 0, 0.59, 0);
      o.lamp = rlamp(l.b, '#22c55e');
      const arm = coll();
      ad(arm, cyl(0.025, 0.025, 0.04, 12), RC.joint, 0, 0, 0, Math.PI / 2);
      for (let i = 0; i < 6; i++) ad(arm, RB(0.075, 0.03, 0.025, 0.006), i % 2 ? RC.red : RC.white, 0.04 + i * 0.075, 0, 0);
      const pv = new THREE.Group(); pv.position.set(0.06, 0.33, 0); pv.rotation.z = 1.25;
      const m = rmesh(arm.b, rBody); pv.add(m); o.bodies.push(m);
      o.arm = pv;
      o.g.add(o.lamp, pv);
    },
    // Наблюдатель: камера на мачте; огонёк — связь с группами (зелёный — на связи), мигает на каждое сообщение
    observer(c, o) {
      ad(c, cyl(0.07, 0.09, 0.04, 16), RC.joint, 0, 0.02, 0);
      ad(c, cyl(0.018, 0.022, 0.62, 10), RC.mast, 0, 0.33, 0);
      ad(c, RB(0.05, 0.04, 0.1, 0.01), RC.joint, 0, 0.64, 0.03);
      const led = coll();
      for (const ry of [0.5, -0.5]) {
        const k = sub(c, 0, 0.66, 0.04, 0.15, ry, 0, 1.25);
        ad(k, RB(0.07, 0.065, 0.16, 0.018), RC.shell, 0, 0, 0.06);
        ad(k, RB(0.085, 0.01, 0.18, 0.004), RC.shell2, 0, 0.038, 0.07);
        ad(k, cyl(0.026, 0.026, 0.02, 14), RC.visor, 0, 0, 0.14, Math.PI / 2);
        ad(k, cyl(0.014, 0.014, 0.022, 12), RC.lens, 0, 0, 0.145, Math.PI / 2);
        ad({ b: led.b, g: led.g, m: k.m }, rsph(0.01, 6), '#25D366', 0.025, 0.02, 0.14);
      }
      o.led = rlamp(led.b, '#25D366');
      o.g.add(o.led);
    }
  };
  const RB3 = new Map();   // id → собранный робот
  function rmake(r) {
    const acc = RDEPT[r.dept] || '#94a3b8';
    const o = { id: r.id, g: new THREE.Group(), bodies: [], yaw: Math.atan2(r.hx || 0, r.hy || 1), x: NaN, z: NaN, state: '', lit: {} };
    const c = coll();
    if (r.tier === 'head') rAgent(c, o, r.dept, acc);
    else if (RBOT[r.id]) RBOT[r.id](c, o, acc);
    else rHead(c, acc, 0.3);
    const body = rmesh(c.b, rBody), glow = rmesh(c.g, rGlow, false);
    if (body) { o.g.add(body); o.bodies.push(body); }
    if (glow) { o.g.add(glow); o.glow = glow; }
    o.g.scale.setScalar(1.1);
    return o;
  }
  function rfree(o) {
    o.g.traverse((m) => {
      if (m.geometry) m.geometry.dispose();
      if (m.material && m.material.userData.own) m.material.dispose();
    });
  }
  // лампочка робота: цвет меняем, только когда он другой (без лишней работы в каждом кадре)
  function rset(o, m, hex) { if (m && o.lit[m.uuid] !== hex) { o.lit[m.uuid] = hex; m.material.color.set(hex); } }
  /** Расставить роботов; true — кто-то сдвинулся (нужна новая тень) */
  function robotsFrame(list, dt, rt) {
    let moved = false;
    const seen = new Set(), blobs = !renderer.shadowMap.enabled;
    const kYaw = 1 - Math.exp(-(dt || 0) * 8);
    for (const r of list) {
      seen.add(r.id);
      let o = RB3.get(r.id);
      if (!o) { o = rmake(r); RB3.set(r.id, o); root.add(o.g); moved = true; }
      const hover = r.id === 'assistant' && !r.off ? 0.035 * Math.sin(rt * 2.1 + (r.seed || 0)) : 0;
      const fy = groundAt(r.x, r.y);
      const target = Math.atan2(r.hx || 0, r.hy || 1);
      let dy = target - o.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const yaw = Math.abs(dy) < 1e-3 ? target : o.yaw + dy * kYaw;
      if (yaw !== o.yaw || r.x !== o.x || r.y !== o.z || r.moving) moved = true;
      o.yaw = yaw; o.x = r.x; o.z = r.y;
      o.g.position.set(r.x, fy + hover, r.y);
      o.g.rotation.y = yaw;
      // приостановлен / кончился лимит / работает
      const st = r.off ? 'off' : r.budget ? 'budget' : 'on';
      if (st !== o.state) {
        o.state = st;
        for (const m of o.bodies) m.material = r.off ? rBodyOff : rBody;
        if (o.glow) o.glow.material = st === 'off' ? rGlowOff : st === 'budget' ? rGlowBudget : rGlow;
        moved = true;
      }
      const fx = r.fx || {}, fast = Math.sin(rt * 18) > 0, dark = '#2a2e35';
      if (o.legs) {
        const ph = r.moving ? ((r.step || 0) / 2.4) * (Math.PI * 2 / 0.62) : 0;
        const a = r.moving ? 0.5 * Math.sin(ph) : 0;
        o.legs[0].rotation.x = a; o.legs[1].rotation.x = -a;
      }
      if (o.wa) {
        rset(o, o.wa, r.off ? dark : fx.wa ? (fast ? '#ffffff' : '#25D366') : '#1f9e54');
        rset(o, o.tg, r.off ? dark : fx.tg ? (fast ? '#ffffff' : '#2AABEE') : '#1d7fb0');
      }
      if (o.beam) {
        rset(o, o.beam, r.off ? dark : fx.work ? (fast ? '#dbeafe' : '#60a5fa') : '#3b82f6');
        o.beam.position.z = fx.work && !r.off ? 0.08 * Math.sin(rt * 6) : 0;
      }
      if (o.paper) {
        const want = fx.work && !r.off ? 1.7 : 1;
        o.paper.scale.y += (want - o.paper.scale.y) * Math.min(1, (dt || 0) * 3);
      }
      if (o.torch) {
        rset(o, o.torch, r.off ? dark : fx.torch ? '#fffbe6' : '#d6c27a');
        o.cone.visible = Boolean(fx.torch && !r.off);
      }
      if (o.holo) {
        rset(o, o.holo, r.off ? dark : '#5eead4');
        o.holo.material.opacity = r.off ? 0.15 : fx.work ? 0.45 + 0.3 * Math.max(0, Math.sin(rt * 8)) : 0.35;
      }
      if (o.lens) {
        rset(o, o.lens, r.off ? dark : fx.work ? (fast ? '#fffbe6' : '#fde047') : '#eab308');
        o.lens.material.opacity = r.off ? 0.2 : fx.work ? 0.8 : 0.5;
      }
      if (o.lamp) {
        const stop = Boolean(r.stop);
        rset(o, o.lamp, r.off ? dark : stop ? (Math.sin(rt * 4) > 0 ? '#ff3b30' : '#a11d17') : '#22c55e');
        const want = stop || r.off ? 0 : 1.25;
        if (Math.abs(o.arm.rotation.z - want) > 0.005) { o.arm.rotation.z += (want - o.arm.rotation.z) * Math.min(1, (dt || 0) * 4); moved = true; }
      }
      if (o.led) {
        const base = { ok: '#25D366', wait: '#f59e0b', lost: '#ef4444' }[r.link] || dark;
        rset(o, o.led, r.off ? dark : fx.led && fast ? '#eafff1' : base);
      }
      if (blobs) blob.list.push([r.x, fy + 0.005, r.y, 0.3, 0.3, yaw]);
    }
    for (const [id, o] of RB3) if (!seen.has(id)) { root.remove(o.g); rfree(o); RB3.delete(id); moved = true; }
    return moved;
  }

  /* ---------- кадр ---------- */
  let lightT = -1, dtAvg = 1 / 60, slowFor = 0, age = 0, lastDyn = '', glowing = false;
  function frame(v) {
    if (lost) return;
    age += v.dt || 0;
    // камера = 2D: левый верхний угол экрана — (camX, camY) в пикселях мира 2D
    const left = (v.camX - OX) / S2, top = (OY - v.camY) / S2, w = v.w / v.zoom / S2, h = v.h / v.zoom / S2;
    if (left !== view.l || top !== view.t || w !== view.w || h !== view.h) {
      view = { l: left, t: top, w, h };
      cam.left = left; cam.right = left + w; cam.top = top; cam.bottom = top - h;
      cam.updateProjectionMatrix();
    }
    // заставка: мир опускается сверху
    const ip = v.intro == null ? 1 : clamp(v.intro / 0.75, 0, 1);
    root.position.y = (1 - (1 - Math.pow(1 - ip, 3))) * 5;
    if (v.rt - lightT > 0.5 || lightT < 0) { lightT = v.rt; applyLight(v.sim); }
    // живые предметы
    let dirty = '';
    if (dyn.door) {
      const o = Math.round(clamp(v.door || 0, 0, 1) * 100) / 100;
      if (o !== dyn.door.v) {
        dyn.door.v = o;
        const wpane = Math.max(0.08, 0.5 - 0.425 * o);
        dyn.door.l.scale.x = wpane; dyn.door.l.position.x = 16 + wpane / 2;
        dyn.door.r.scale.x = wpane; dyn.door.r.position.x = 17 - wpane / 2;
      }
    }
    if (dyn.sdoor) {
      const o = Math.round(clamp(v.sdoor || 0, 0, 1) * 50) / 50;
      if (o !== dyn.sdoor.v) { dyn.sdoor.v = o; dyn.sdoor.pivot.rotation.y = -o * 1.35; dirty += 'd'; }
    }
    if (dyn.leds) drawLeds(v.rt);
    if (dyn.lift) {
      const hh = Math.round((v.lift || 0) * 10) / 10;
      if (hh !== dyn.lift.h) { dyn.lift.h = hh; dyn.lift.m.position.set(dyn.lift.x, dyn.lift.fl + H(hh) + H(1), dyn.lift.z); dirty += 'l'; }
    }
    for (const id of Object.keys(dyn.safes)) if (coinsFor(dyn.safes[id], (v.safes && v.safes[id]) || 0)) dirty += 's';
    for (const id of Object.keys(dyn.desks)) dyn.desks[id].emissiveIntensity = v.desks && v.desks[id] ? (Math.sin(v.rt * 7) > -0.3 ? 2.2 : 1.2) : 0;
    if (dyn.tv) drawTv(v.tv);
    if (dyn.counter) drawCounter(v.counter || 0);
    if (vehicles(v.veh || [], v.dt) && !dirty) dirty = 'v';
    if (people(v.people || [], v.dt, v.rt) && !dirty) dirty = 'p';
    if (robotsFrame(v.robots || [], v.dt, v.rt) && !dirty) dirty = 'r';
    flushBlobs();
    tx.waterN.offset.set(v.rt * 0.012, v.rt * 0.007);
    LU.uWind.value = v.rt;
    LU.uLampY.value = root.position.y;
    // тень: пересчитать, только если что-то сдвинулось
    if (renderer.shadowMap.enabled) {
      const key = `${left.toFixed(2)}|${top.toFixed(2)}|${w.toFixed(2)}|${light.key}`;
      if (key !== shadowKey || dirty !== lastDyn || dirty) {
        if (key !== shadowKey) { shadowKey = key; fitShadow(left, left + w, top, top - h); }
        renderer.shadowMap.needsUpdate = true;
      }
      lastDyn = dirty;
    }
    const glow = TIERS[tier].bloom && light.night > 0.04;
    if (glow && post === null) loadPost();
    const usePost = Boolean(glow && post);
    if (halo) {
      halo.visible = !usePost && light.lamps > 0.01;
      halo.material.opacity = 0.9 * light.lamps;
    }
    if (usePost) {
      post.bloom.strength = 0.9 * smooth(0.04, 0.5, light.night);
      post.composer.render(v.dt || 0);
    } else renderer.render(scene, cam);
    glowing = usePost;
    // если кадры медленные 3 секунды подряд — качество ниже (обратно не поднимаем)
    dtAvg = lerp(dtAvg, v.dt || 1 / 60, 0.05);
    if (forced === null && age > 4 && dtAvg > 1 / 33) { slowFor += v.dt || 0; if (slowFor > 3 && tier > 0) { tier--; slowFor = 0; dtAvg = 1 / 60; applyTier(); } } else slowFor = 0;
  }

  // перед первым показом: текстуры — на видеокарту, шейдеры — параллельно, если браузер умеет
  // (тогда страница не замирает на компиляции). Не вышло — докомпилируется в первом кадре.
  async function warm() {
    if (lost) return;
    try {
      const seen = new Set();
      scene.traverse((o) => {
        for (const m of [].concat(o.material || [])) {
          for (const k of ['map', 'emissiveMap', 'normalMap']) { const tx = m[k]; if (tx && tx.isTexture && !seen.has(tx)) { seen.add(tx); renderer.initTexture(tx); } }
        }
      });
      if (renderer.compileAsync) await renderer.compileAsync(scene, cam);
    } catch (e) { /* докомпилируется в первом кадре */ }
  }
  function dispose() {
    lost = true; gone = true;
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { for (const k of ['map', 'emissiveMap', 'normalMap']) if (o.material[k]) o.material[k].dispose(); o.material.dispose(); }
    });
    if (scene.environment) scene.environment.dispose();
    if (LU.uLamp.value) LU.uLamp.value.dispose();
    if (post) { post.bloom.dispose(); post.composer.dispose(); }
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }
  function info() {
    const i = renderer.info.render;
    let veh = 0;
    for (const t of VT.values()) veh += t.n;
    return { tier, pr, shadows: renderer.shadowMap.enabled ? sun.shadow.mapSize.x : 0, calls: i.calls, triangles: i.triangles, night: Math.round(light.night * 100) / 100, veh, bodies: VT.size, people: pm.n.torso || 0, robots: RB3.size,
      lamps: POSTS.length, lampsOn: Math.round(light.lamps * 100) / 100, glow: glowing, halo: Boolean(halo && halo.visible), coarse, small };
  }
  // вечерний свет — всему, что стоит на земле или ходит по ней; ветер — пальмам и листве
  for (const m of [mats.ground, mats.road, mats.lot, mats.pave, mats.wood, mats.carpet, mats.conc, mats.lines, mats.paint, mats.gloss, mats.bark, vm.body, vm.trim, pmat, pitem]) patch(m);
  patch(mats.palmBark, { sway: 'trunk' }); patch(mats.palmPaint, { sway: 'trunk' }); patch(mats.frond, { sway: 'frond' }); patch(mats.leaf, { sway: 'leaf' });
  applyLight(720);
  return { frame, resize, dispose, info, warm };
}

function shadeHex(hex, f) {
  const c = new THREE.Color(hex);
  return `#${c.multiplyScalar(f).getHexString()}`;
}
