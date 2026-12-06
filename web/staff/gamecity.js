/*
 * «Город модулей» — серверная в углу офиса в «Игре» (владелец и админ).
 * Каждое здание — часть системы, дороги — связи, машинка — один настоящий вызов
 * (новые вызовы с прошлой загрузки, по одной на каждый, не больше 10 за раз на дорогу).
 * Цифры и карточки — те же, что во вкладке «Схема» (STAFF_SCHEME.model): замеры
 * сервера за час / день / неделю. Нет замера — прочерк. Зелёный участок — наш сервер
 * (VPS); снаружи — чужие сервисы: Telegram, WhatsApp, ИИ, WS, GitHub, почта.
 * Грузится только при входе в дверь; на выходе всё освобождается.
 */
import * as THREE from './vendor/three.module.min.js';
import { RoundedBoxGeometry } from './vendor/RoundedBoxGeometry.js';

const REFRESH_MS = 15000;
const RANGES = ['hour', 'day', 'week'];
const MAX_CARS = 10;
const CAR_SPEED = 2.6;   // единиц в секунду
const K = 1 / Math.SQRT2;
// экран → мир: sx — вправо, sy — вниз по экрану (по земле)
const P = (sx, sy) => [(sx + sy) * K, (sy - sx) * K];
const C = { tg: '#2AABEE', wa: '#25D366', ai: '#8b5cf6', st: '#f97316', fin: '#14b8a6', ext: '#9ca3af' };
const HALF = 11;   // участок сервера: квадрат 22 × 22 в центре

/*
 * Здания: id — станция «Схемы» (её цифры и карточка); at — место (экранные единицы);
 * kind — как выглядит; out — снаружи участка (чужой сервис).
 */
const B = [
  { id: 'caddy', at: [-9.0, -2.0], kind: 'gatehouse' },
  { id: 'stt', at: [-5.6, -6.2], kind: 'booth' },
  { id: 'bot', at: [-3.6, -2.0], kind: 'post' },
  { id: 'wabot', at: [-7.6, 3.0], kind: 'gate', color: C.wa, text: 'WA-BOT' },
  { id: 'tr', at: [2.4, -6.6], kind: 'kiosk' },
  { id: 'portal', at: [5.0, -2.4], kind: 'office' },
  { id: 'obs', at: [9.8, -1.2], kind: 'tower' },
  { id: 'finbot', at: [11.0, 2.4], kind: 'small', color: C.fin, text: 'FINBOT' },
  { id: 'fin', at: [7.6, 3.8], kind: 'bank' },
  { id: 'db', at: [0.6, 2.4], kind: 'store' },
  { id: 'push', at: [4.2, 6.8], kind: 'mast' },
  { id: 'bak', at: [-1.8, 6.8], kind: 'bunker' },
  { id: 'site', at: [-6.0, 6.4], kind: 'shop' },
  { id: 'upd', at: [-3.0, 9.8], kind: 'crane' },
  { id: 'vps', at: [1.8, 11.2], kind: 'vps' },
  { id: 'ai', at: [0.4, -16.6], kind: 'aitower', out: true },
  { id: 'tg', at: [-15.6, -4.6], kind: 'gate', color: C.tg, text: 'TELEGRAM', out: true },
  { id: 'tgg', at: [-15.0, -1.2], kind: 'board', color: C.st, text: 'TG', out: true },
  { id: 'waw', at: [-14.0, 3.6], kind: 'phonemast', out: true },
  { id: 'wagr', at: [-14.6, 6.6], kind: 'board', color: C.st, text: 'WA', out: true },
  { id: 'wweb1', at: [14.4, -1.8], kind: 'phonemast', out: true },
  { id: 'wag', at: [17.2, -5.2], kind: 'board', color: C.fin, text: 'WA', out: true },
  { id: 'acc', at: [16.2, 1.6], kind: 'board', color: C.fin, text: 'WA', out: true },
  { id: 'phones', at: [18.8, 4.8], kind: 'phones', out: true },
  { id: 'ws', at: [-12.0, 10.0], kind: 'island', text: 'WS', out: true },
  { id: 'gh', at: [-7.4, 13.8], kind: 'island', text: 'GITHUB', out: true },
  { id: 'mail', at: [7.2, 12.6], kind: 'mailbox', out: true }
];
const BY = Object.fromEntries(B.map((b) => [b.id, b]));

/* Дороги: keys — вызовы по ходу дороги (машинка едет от a к b), back — обратно */
const R = [
  { a: 'tg', b: 'caddy', c: C.tg, keys: ['tg.in.client', 'tg.in.group'], back: ['tg.out.client', 'tg.out.group', 'tg.out'] },
  { a: 'tgg', b: 'tg', c: C.st, keys: ['tg.in.group'], back: ['tg.out.group'] },
  { a: 'caddy', b: 'bot', c: C.tg, keys: ['tg.in.client', 'tg.in.group'], back: ['tg.out.client', 'tg.out.group'] },
  { a: 'caddy', b: 'portal', c: C.st, keys: ['portal.api'] },
  { a: 'caddy', b: 'site', c: C.ext, keys: ['caddy.site'] },
  { a: 'waw', b: 'wabot', c: C.wa, keys: ['wa.in.client', 'wa.in.group', 'wa.in.manual'], back: ['wa.out.client', 'wa.out.group', 'wa.call'] },
  { a: 'wagr', b: 'waw', c: C.st, keys: ['wa.in.group'], back: ['wa.out.group'] },
  { a: 'wabot', b: 'bot', c: C.wa, keys: ['wa.in.client', 'wa.in.group'], back: ['wa.out.client', 'wa.out.group'] },
  { a: 'stt', b: 'bot', c: C.ext, keys: ['stt'] },
  { a: 'bot', b: 'ai', c: C.ai, keys: ['ai.bot'] },
  { a: 'portal', b: 'tr', c: C.ai, keys: ['ai.portal', 'ai.tr'] },
  { a: 'tr', b: 'ai', c: C.ai, keys: ['ai.portal', 'ai.tr'] },
  { a: 'fin', b: 'ai', c: C.ai, keys: ['ai.fin'] },
  { a: 'wag', b: 'wweb1', c: C.fin, keys: ['obs.msg', 'obs.media'] },
  { a: 'acc', b: 'wweb1', c: C.fin, keys: ['obs.fin'] },
  { a: 'wweb1', b: 'obs', c: C.fin, keys: ['obs.msg', 'obs.media', 'obs.fin'] },
  { a: 'obs', b: 'finbot', c: C.fin, keys: ['obs.fin'] },
  { a: 'finbot', b: 'fin', c: C.fin, keys: ['obs.fin'] },
  { a: 'obs', b: 'db', c: C.fin, keys: ['obs.msg'] },
  { a: 'bot', b: 'db', c: C.tg, keys: ['tg.in.client', 'wa.in.client'] },
  { a: 'db', b: 'portal', c: C.st, keys: ['portal.api'] },
  { a: 'db', b: 'push', c: C.st, keys: ['push'] },
  { a: 'push', b: 'phones', c: C.st, keys: ['push'] },
  // сотрудники пишут в рабочую группу WhatsApp со своих телефонов
  { a: 'phones', b: 'wag', c: C.st, keys: ['obs.msg', 'obs.media'] },
  { a: 'db', b: 'bak', c: C.ext, keys: ['backup'] },
  { a: 'bak', b: 'mail', c: C.ext, keys: ['mail'] },
  { a: 'ws', b: 'db', c: C.ext, keys: ['ws'] },
  { a: 'gh', b: 'upd', c: C.ext, keys: [], dash: true }
];

export function createCity({ host, model, onExit, onTab, adminHere }) {
  const { t, esc } = model;
  const st = { range: 'hour', selected: null, timer: 0, raf: 0, last: 0, cars: [], prevTotals: null, dirty: true, failed: false, gone: false,
    zoom: 1, panX: 0, panY: 0, compact: false, view: 0, az: THREE.MathUtils.degToRad(45), turn: null };

  /* ---------- разметка поверх игры ---------- */
  const el = document.createElement('div');
  el.className = 'gc';
  el.innerHTML = `
    <canvas class="gc-cv"></canvas>
    <div class="gc-labels" data-gc-labels></div>
    <div class="gc-top">
      <button type="button" class="gc-back" data-gc-back>${esc(t('city.back'))}</button>
      <span class="gc-title">${esc(t('city.title'))}</span>
      <div class="gc-chips" role="group">${RANGES.map((r) => `<button type="button" class="gc-chip" data-gc-range="${r}" aria-pressed="${r === st.range}">${esc(t(`sch.range.${r}`))}</button>`).join('')}</div>
      <div class="gc-rot" role="group" aria-label="${esc(t('city.view'))}">
        <button type="button" class="gc-rot__btn" data-gc-rot="-1" title="${esc(t('city.rotLeft'))}" aria-label="${esc(t('city.rotLeft'))}">◀</button>
        <span class="gc-rot__n" data-gc-view>${esc(t('city.view'))} 1/4</span>
        <button type="button" class="gc-rot__btn" data-gc-rot="1" title="${esc(t('city.rotRight'))}" aria-label="${esc(t('city.rotRight'))}">▶</button>
      </div>
    </div>
    <div class="gc-note" data-gc-note>${esc(t('city.legend'))}</div>
    <div class="gc-card sch-card" data-gc-card hidden></div>`;
  host.append(el);
  const cv = el.querySelector('.gc-cv');
  const labelsEl = el.querySelector('[data-gc-labels]');
  const cardEl = el.querySelector('[data-gc-card]');

  /* ---------- 3D ---------- */
  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, powerPreference: 'low-power' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#1f2937');
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 600);
  // взгляд сверху под углом; азимут меняется стрелками: 4 вида через 90°
  const elev = THREE.MathUtils.degToRad(32), AZ0 = THREE.MathUtils.degToRad(45);
  const dirV = new THREE.Vector3(), right = new THREE.Vector3(), upV = new THREE.Vector3();
  function setAzim(a) {
    dirV.set(Math.sin(a) * Math.cos(elev), Math.sin(elev), Math.cos(a) * Math.cos(elev));
    right.set(Math.cos(a), 0, -Math.sin(a));
    upV.crossVectors(dirV, right).negate();
  }
  setAzim(AZ0);
  scene.add(new THREE.HemisphereLight('#dbeafe', '#6b5b45', 1.1));
  const sun = new THREE.DirectionalLight('#fff1d6', 2.6);
  sun.position.set(-20, 40, 26);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 120 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
  scene.add(sun);

  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };
  const mats = new Map();
  const M = (c, o = {}) => {
    const k = c + JSON.stringify(o);
    if (!mats.has(k)) mats.set(k, keep(new THREE.MeshStandardMaterial({ color: c, roughness: o.r ?? 0.75, metalness: o.m ?? 0, emissive: o.e || '#000000', emissiveIntensity: o.ei ?? 1 })));
    return mats.get(k);
  };
  function box(w, h, d, c, x, y, z, { r = 0.05, ry = 0, o = {}, cast = true, parent = scene } = {}) {
    const g = keep(r > 0 ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2, h / 2, d / 2)) : new THREE.BoxGeometry(w, h, d));
    const m = new THREE.Mesh(g, typeof c === 'string' ? M(c, o) : c);
    m.position.set(x, y + h / 2, z); m.rotation.y = ry; m.castShadow = cast; m.receiveShadow = true; parent.add(m);
    return m;
  }
  function cyl(rt, rb, h, c, x, y, z, { o = {}, parent = scene } = {}) {
    const m = new THREE.Mesh(keep(new THREE.CylinderGeometry(rt, rb, h, 20)), M(c, o));
    m.position.set(x, y + h / 2, z); m.castShadow = m.receiveShadow = true; parent.add(m);
    return m;
  }
  function signTex(text, bg, fg = '#fff') {
    const c = document.createElement('canvas'); c.width = 512; c.height = 128;
    const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    let size = 64;
    g.font = `800 ${size}px Inter, system-ui, sans-serif`;
    while (g.measureText(text).width > 470 && size > 26) { size -= 4; g.font = `800 ${size}px Inter, system-ui, sans-serif`; }
    g.fillText(text, 256, 68);
    const tx = keep(new THREE.CanvasTexture(c)); tx.colorSpace = THREE.SRGBColorSpace;
    return tx;
  }
  // табличка на фасаде (+z); zb — та же табличка сзади (−z), чтобы её было видно и после поворота города
  function sign(text, bg, x, y, z, w = 1.6, parent = scene, zb = null) {
    const tex = signTex(text, bg);
    const geo = keep(new THREE.PlaneGeometry(w, w / 4));
    const mat = keep(new THREE.MeshStandardMaterial({ map: tex, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.25, roughness: 0.5 }));
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); parent.add(m);
    if (zb !== null) { const b = new THREE.Mesh(geo, mat); b.position.set(x, y, zb); b.rotation.y = Math.PI; parent.add(b); }
    return m;
  }

  // земля: тёмная «плата», зелёный участок сервера, островки чужих сервисов
  box(80, 0.3, 80, '#273041', 0, -0.3, 0, { r: 0, cast: false });
  box(HALF * 2, 0.12, HALF * 2, '#5c9a4c', 0, -0.02, 0, { r: 0.6, cast: false });
  // забор участка — граница нашего сервера
  for (const [w, d, x, z] of [[HALF * 2, 0.08, 0, -HALF], [HALF * 2, 0.08, 0, HALF], [0.08, HALF * 2, -HALF, 0], [0.08, HALF * 2, HALF, 0]]) box(w, 0.35, d, '#e5e7eb', x, 0.1, z, { r: 0, cast: false });
  for (const b of B) if (b.out) { const [x, z] = P(...b.at); box(2.8, 0.1, 2.8, '#3f4a5c', x, -0.04, z, { r: 0.5, cast: false }); }

  // здания
  const hits = [];       // меши, на которые можно нажать → id
  const anchors = {};    // точки подписей
  const groups = {};     // группа здания (подсветка состояния)
  const rings = {};      // кольцо под зданием: красное / жёлтое / серое
  const FOOT = {};       // площадка здания: дороги объезжают чужие
  function base(id, w, d) {
    const [x, z] = P(...BY[id].at);
    FOOT[id] = { x, z, hw: w / 2 + 0.2, hd: d / 2 + 0.2 };
    const g = new THREE.Group(); g.userData.id = id; scene.add(g); groups[id] = g;
    box(w + 0.4, 0.12, d + 0.4, '#e5e7eb', x, 0, z, { r: 0.08, cast: false, parent: g });
    const ring = new THREE.Mesh(keep(new THREE.RingGeometry(Math.max(w, d) * 0.72, Math.max(w, d) * 0.72 + 0.22, 40)), keep(new THREE.MeshBasicMaterial({ color: '#dc2626', transparent: true, opacity: 0.9 })));
    ring.rotation.x = -Math.PI / 2; ring.position.set(x, 0.15, z); ring.visible = false; scene.add(ring); rings[id] = ring;
    // невидимая коробка — по ней легко попасть пальцем
    const hit = new THREE.Mesh(keep(new THREE.BoxGeometry(w + 0.6, 3, d + 0.6)), keep(new THREE.MeshBasicMaterial({ visible: false })));
    hit.position.set(x, 1.5, z); hit.userData.id = id; scene.add(hit); hits.push(hit);
    return [x, z, g];
  }
  const mark = (id, x, h, z) => { anchors[id] = new THREE.Vector3(x, h, z); };
  const KINDS = {
    gatehouse(id) {   // Caddy: проходная с шлагбаумом — вход HTTPS
      const [x, z, g] = base(id, 2.0, 2.0);
      box(2.0, 1.4, 1.2, '#f8fafc', x, 0.12, z - 0.3, { parent: g });
      box(2.2, 0.25, 1.4, '#334155', x, 1.52, z - 0.3, { parent: g });
      box(0.25, 0.9, 0.25, '#f59e0b', x - 0.8, 0.12, z + 0.7, { parent: g });
      box(1.7, 0.1, 0.1, '#ef4444', x + 0.1, 0.85, z + 0.7, { parent: g });
      sign('CADDY', '#334155', x, 1.05, z + 0.31, 1.3, g, z - 0.91);
      mark(id, x, 2.4, z);
    },
    booth(id) {   // голос → текст: будка с «волной»
      const [x, z, g] = base(id, 1, 1);
      box(1, 1.1, 1, '#cbd5e1', x, 0.12, z, { parent: g }); cyl(0.12, 0.12, 0.6, '#475569', x, 1.22, z, { parent: g });
      box(0.5, 0.3, 0.1, '#0ea5e9', x, 1.7, z, { o: { e: '#0ea5e9', ei: 0.8 }, parent: g });
      mark(id, x, 2.3, z);
    },
    post(id) {   // бот: почтамт с часами
      const [x, z, g] = base(id, 3, 2.4);
      box(3, 1.7, 2.4, '#f8f5ee', x, 0.12, z, { parent: g }); box(3.2, 0.3, 2.6, '#f97316', x, 1.82, z, { parent: g });
      box(1.2, 0.7, 1.2, '#f8f5ee', x, 2.1, z, { parent: g });
      const clock = cyl(0.32, 0.32, 0.08, '#111827', x, 2.4, z + 0.62, { parent: g }); clock.rotation.x = Math.PI / 2;
      for (const dx of [-0.9, 0, 0.9]) box(0.5, 0.8, 0.05, '#93c5fd', x + dx, 0.5, z + 1.21, { r: 0, parent: g });
      sign(t('city.sign.bot'), '#111827', x, 1.4, z + 1.22, 1.4, g, z - 1.22);
      mark(id, x, 3.3, z);
    },
    gate(id) {   // ворота канала: арка с цветной крышей
      const b = BY[id];
      const [x, z, g] = base(id, 1.8, 1.8);
      for (const [dx, dz] of [[-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7], [0.7, 0.7]]) box(0.35, 1.8, 0.35, '#f8fafc', x + dx, 0.12, z + dz, { parent: g });
      box(2.0, 0.45, 2.0, b.color, x, 1.92, z, { r: 0.12, parent: g });
      sign(b.text, b.color, x, 1.55, z + 1.02, 1.5, g, z - 1.02);
      mark(id, x, 2.7, z);
    },
    kiosk(id) {   // переводчик: киоск с двумя табличками языков
      const [x, z, g] = base(id, 1.4, 1.2);
      box(1.4, 1.1, 1.2, '#f5f3ff', x, 0.12, z, { parent: g }); box(1.6, 0.22, 1.4, '#8b5cf6', x, 1.22, z, { parent: g });
      box(0.5, 0.36, 0.06, '#c4b5fd', x - 0.35, 1.5, z + 0.2, { parent: g }); box(0.5, 0.36, 0.06, '#a78bfa', x + 0.35, 1.5, z + 0.2, { parent: g });
      sign('A ⇄ Я', '#6d28d9', x, 0.78, z + 0.61, 1.0, g, z - 0.61);
      mark(id, x, 2.4, z);
    },
    office(id) {   // портал: стеклянный офис
      const [x, z, g] = base(id, 2.6, 2.2);
      box(2.6, 2.4, 2.2, '#bfdbfe', x, 0.12, z, { o: { r: 0.15, m: 0.3 }, parent: g });
      for (let k = 0; k < 4; k++) box(2.66, 0.07, 2.26, '#f8fafc', x, 0.5 + k * 0.55, z, { r: 0, parent: g });
      box(2.7, 0.25, 2.3, '#f97316', x, 2.52, z, { parent: g });
      sign(t('city.sign.portal'), '#f97316', x, 2.1, z + 1.13, 1.5, g, z - 1.13);
      mark(id, x, 3.3, z);
    },
    tower(id) {   // наблюдатель: смотровая вышка (только смотрит)
      const [x, z, g] = base(id, 1.2, 1.2);
      for (const [dx, dz] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) box(0.12, 2.6, 0.12, '#78716c', x + dx, 0.12, z + dz, { r: 0, parent: g });
      box(1.4, 0.9, 1.4, '#14b8a6', x, 2.6, z, { parent: g }); box(1.6, 0.18, 1.6, '#0f766e', x, 3.5, z, { parent: g });
      box(1.0, 0.35, 0.05, '#cffafe', x, 2.9, z + 0.71, { r: 0, o: { e: '#67e8f9', ei: 0.5 }, parent: g });
      mark(id, x, 4.1, z);
    },
    small(id) {
      const b = BY[id];
      const [x, z, g] = base(id, 1.3, 1.1);
      box(1.3, 1.1, 1.1, '#f0fdfa', x, 0.12, z, { parent: g }); box(1.4, 0.2, 1.2, b.color, x, 1.22, z, { parent: g });
      sign(b.text, '#0f766e', x, 0.8, z + 0.56, 1.1, g, z - 0.56);
      mark(id, x, 1.9, z);
    },
    bank(id) {   // финансы: банк с колоннами
      const [x, z, g] = base(id, 2.6, 2);
      box(2.6, 0.25, 2, '#e7e5e4', x, 0.12, z, { parent: g }); box(2.4, 1.6, 1.6, '#fafaf9', x, 0.37, z - 0.15, { parent: g });
      for (const dx of [-1, -0.33, 0.33, 1]) cyl(0.12, 0.12, 1.6, '#f5f5f4', x + dx, 0.37, z + 0.8, { parent: g });
      box(2.7, 0.3, 2.1, '#14b8a6', x, 1.97, z, { parent: g });
      sign(t('city.sign.fin'), '#0f766e', x, 1.7, z + 1.06, 1.5, g, z - 0.96);
      mark(id, x, 2.8, z);
    },
    store(id) {   // база: склад с воротами-роллетами
      const [x, z, g] = base(id, 3.4, 2.6);
      box(3.4, 1.5, 2.6, '#9ca3af', x, 0.12, z, { parent: g }); box(3.5, 0.35, 2.7, '#4b5563', x, 1.62, z, { parent: g });
      for (const dx of [-1, 0, 1]) box(0.8, 1.0, 0.05, '#6b7280', x + dx, 0.12, z + 1.31, { r: 0, parent: g });
      sign(t('city.sign.db'), '#374151', x, 1.32, z + 1.33, 1.4, g, z - 1.33);
      mark(id, x, 2.5, z);
    },
    mast(id) {   // пуши: мачта-антенна
      const [x, z, g] = base(id, 0.9, 0.9);
      cyl(0.08, 0.2, 3.2, '#e5e7eb', x, 0.12, z, { parent: g });
      for (const h of [1.6, 2.4, 3.1]) cyl(0.35, 0.35, 0.05, '#f97316', x, h, z, { parent: g });
      box(0.18, 0.18, 0.18, '#ef4444', x, 3.32, z, { o: { e: '#ef4444', ei: 1.2 }, parent: g });
      mark(id, x, 3.9, z);
    },
    bunker(id) {   // резервная копия: бункер-сейф
      const [x, z, g] = base(id, 1.6, 1.4);
      box(1.6, 0.9, 1.4, '#64748b', x, 0.12, z, { r: 0.25, parent: g });
      const d = cyl(0.3, 0.3, 0.08, '#cbd5e1', x, 0.4, z + 0.72, { parent: g }); d.rotation.x = Math.PI / 2;
      mark(id, x, 1.6, z);
    },
    shop(id) {   // сайты: витрина
      const [x, z, g] = base(id, 2, 1.4);
      box(2, 1.2, 1.4, '#fff7ed', x, 0.12, z, { parent: g }); box(1.6, 0.7, 0.05, '#bae6fd', x, 0.3, z + 0.71, { r: 0, parent: g });
      box(2.2, 0.25, 1.6, '#f97316', x, 1.32, z, { parent: g });
      sign(t('city.sign.site'), '#c2410c', x, 1.1, z + 0.72, 1.2, g, z - 0.72);
      mark(id, x, 2.1, z);
    },
    crane(id) {   // обновление: площадка сборки с краном (update.sh собирает контейнеры)
      const [x, z, g] = base(id, 1.8, 1.6);
      for (const [dx, c] of [[-0.45, '#2563eb'], [0.45, '#0ea5e9']]) box(0.8, 0.6, 1.2, c, x + dx, 0.12, z + 0.1, { r: 0.04, parent: g });
      box(0.15, 2.6, 0.15, '#f59e0b', x - 0.75, 0.12, z - 0.6, { r: 0, parent: g });
      box(1.8, 0.12, 0.12, '#f59e0b', x + 0.1, 2.6, z - 0.6, { r: 0, parent: g });
      box(0.04, 1.0, 0.04, '#334155', x + 0.7, 1.6, z - 0.6, { r: 0, parent: g });
      mark(id, x, 3.0, z);
    },
    vps(id) {   // табличка участка: «наш сервер» — VPS
      const [x, z, g] = base(id, 1.8, 0.6);
      box(0.1, 1.1, 0.1, '#57534e', x - 0.75, 0.12, z, { r: 0, parent: g }); box(0.1, 1.1, 0.1, '#57534e', x + 0.75, 0.12, z, { r: 0, parent: g });
      box(1.9, 0.55, 0.08, '#111827', x, 0.9, z, { r: 0.03, parent: g });
      sign('VPS · OVH', '#111827', x, 1.17, z + 0.05, 1.7, g, z - 0.05);
      mark(id, x, 1.8, z);
    },
    aitower(id) {   // ИИ: башня со светящейся верхушкой — чужой сервис
      const [x, z, g] = base(id, 1.8, 1.8);
      box(1.6, 3.0, 1.6, '#ede9fe', x, 0.12, z, { parent: g });
      box(1.7, 0.6, 1.7, '#8b5cf6', x, 3.12, z, { o: { e: '#8b5cf6', ei: 0.5 }, parent: g });
      cyl(0.05, 0.05, 0.8, '#6b7280', x, 3.7, z, { parent: g });
      sign(t('city.sign.ai'), '#8b5cf6', x, 2.5, z + 0.82, 1.4, g, z - 0.82);
      mark(id, x, 4.7, z);
    },
    board(id) {   // группа в мессенджере: доска объявлений
      const b = BY[id];
      const [x, z, g] = base(id, 1.2, 0.6);
      box(0.1, 1.2, 0.1, '#57534e', x - 0.45, 0.12, z, { r: 0, parent: g }); box(0.1, 1.2, 0.1, '#57534e', x + 0.45, 0.12, z, { r: 0, parent: g });
      box(1.05, 0.75, 0.08, b.color, x, 0.75, z, { r: 0.03, parent: g });
      sign(b.text, b.color, x, 1.1, z + 0.05, 0.7, g, z - 0.05);
      mark(id, x, 1.9, z);
    },
    phonemast(id) {   // WhatsApp Web: телефон компании на подставке и антенна связи
      const [x, z, g] = base(id, 1.0, 1.0);
      box(0.5, 0.9, 0.12, '#111827', x, 0.12, z, { r: 0.06, parent: g });
      box(0.4, 0.7, 0.02, '#25D366', x, 0.22, z + 0.07, { r: 0, o: { e: '#25D366', ei: 0.4 }, parent: g });
      cyl(0.04, 0.04, 1.4, '#9ca3af', x + 0.4, 0.12, z - 0.3, { parent: g });
      box(0.16, 0.16, 0.16, '#22c55e', x + 0.4, 1.52, z - 0.3, { o: { e: '#22c55e', ei: 1.2 }, parent: g });
      mark(id, x, 2.0, z);
    },
    phones(id) {   // телефоны сотрудников: стойка с тремя телефонами
      const [x, z, g] = base(id, 1.6, 0.9);
      box(1.6, 0.35, 0.8, '#cbd5e1', x, 0.12, z, { parent: g });
      for (const dx of [-0.5, 0, 0.5]) {
        box(0.32, 0.6, 0.06, '#111827', x + dx, 0.47, z, { r: 0.04, parent: g });
        box(0.26, 0.5, 0.02, '#f97316', x + dx, 0.52, z + 0.04, { r: 0, o: { e: '#f97316', ei: 0.35 }, parent: g });
      }
      mark(id, x, 1.6, z);
    },
    island(id) {   // чужая программа на своём островке (WS, GitHub)
      const b = BY[id];
      const [x, z, g] = base(id, 2.0, 1.6);
      box(2.0, 1.2, 1.4, '#e2e8f0', x, 0.12, z, { parent: g }); box(2.1, 0.2, 1.5, '#475569', x, 1.32, z, { parent: g });
      sign(b.text, '#475569', x, 0.8, z + 0.71, 1.2, g, z - 0.71);
      mark(id, x, 2.1, z);
    },
    mailbox(id) {   // почта Resend: синий ящик-домик
      const [x, z, g] = base(id, 1.3, 1.1);
      box(1.3, 1.0, 1.1, '#fef3c7', x, 0.12, z, { parent: g }); box(1.4, 0.3, 1.2, '#2563eb', x, 1.12, z, { parent: g });
      box(0.7, 0.12, 0.05, '#1e293b', x, 0.7, z + 0.56, { r: 0, parent: g });
      mark(id, x, 1.9, z);
    }
  };
  for (const b of B) KINDS[b.kind](b.id);

  /* ---------- дороги под прямым углом: как улицы, кабели и трубы ----------
   * Каждая связь — ломаная только вдоль сторон участка (повороты — 90°). Прокладываем по очереди, длинные первыми;
   * у каждой — варианты: «Г» или «ступенька», выход с разных сторон здания, все линии — на сетке с шагом в полосу.
   * Цена варианта: длина, повороты, наложение на уже проложенные (ближе полосы — очень дорого), пересечения, чужие
   * здания по пути. Соседние дороги ложатся параллельными полосами — проспект из нескольких цветных линий. */
  const LANE = 0.42, ROAD_W = 0.5;
  const snap = (v) => Math.round(v / LANE) * LANE;
  const segOf = (p, q) => (Math.abs(p[1] - q[1]) < 1e-6
    ? { ax: 'x', c: p[1], a0: Math.min(p[0], q[0]), a1: Math.max(p[0], q[0]) }
    : { ax: 'z', c: p[0], a0: Math.min(p[1], q[1]), a1: Math.max(p[1], q[1]) });
  // сколько отрезка лежит на площадке здания f (с пересечением [o0, o1] по оси)
  function onFoot(f, sg, o0 = sg.a0, o1 = sg.a1) {
    if (!f) return 0;
    const [across, half, along, halfA] = sg.ax === 'x' ? [f.z, f.hd, f.x, f.hw] : [f.x, f.hw, f.z, f.hd];
    if (Math.abs(sg.c - across) >= half) return 0;
    return Math.max(0, Math.min(o1, along + halfA) - Math.max(o0, along - halfA));
  }
  function clean(pts) {
    const out = [];
    for (const p of pts) {
      const q = out[out.length - 1];
      if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6) continue;
      // три точки на одной прямой — средняя лишняя
      const r = out[out.length - 2];
      if (q && r && ((Math.abs(r[0] - q[0]) < 1e-6 && Math.abs(q[0] - p[0]) < 1e-6) || (Math.abs(r[1] - q[1]) < 1e-6 && Math.abs(q[1] - p[1]) < 1e-6))) out.pop();
      out.push(p);
    }
    return out;
  }
  function route(def, placed) {
    const [ax, az] = P(...BY[def.a].at), [bx, bz] = P(...BY[def.b].at);
    const fa = FOOT[def.a], fb = FOOT[def.b];
    const cost = (pts) => {
      let c = 0;
      const segs = [];
      for (let i = 1; i < pts.length; i++) segs.push(segOf(pts[i - 1], pts[i]));
      segs.forEach((sg, i) => {
        c += sg.a1 - sg.a0;
        if (i) c += 0.8;
        for (const o of placed) {
          if (o.ax === sg.ax) {
            const dc = Math.abs(o.c - sg.c);
            if (dc > LANE * 0.95) continue;
            const o0 = Math.max(o.a0, sg.a0), o1 = Math.min(o.a1, sg.a1);
            if (o1 <= o0) continue;
            // на площадке своего здания общий выход не считается
            const ov = (o1 - o0) - onFoot(fa, sg, o0, o1) - onFoot(fb, sg, o0, o1);
            if (ov > 0.01) c += ov * 14;
          } else if (sg.c > o.a0 + 0.01 && sg.c < o.a1 - 0.01 && o.c > sg.a0 + 0.01 && o.c < sg.a1 - 0.01) c += 0.9;
        }
        for (const [id, f] of Object.entries(FOOT)) {
          const inside = onFoot(f, sg);
          if (!inside) continue;
          if ((id === def.a && i === 0) || (id === def.b && i === segs.length - 1)) continue;
          c += inside * 30;
        }
      });
      return c;
    };
    const ports = [0, -LANE, LANE];
    let best = null, bc = Infinity;
    const tryPts = (pts) => { const q = clean(pts); const v = cost(q); if (v < bc) { bc = v; best = q; } };
    for (const sa of ports) for (const sb of ports) {
      // «Г»: сначала вдоль x, потом вдоль z — и наоборот
      tryPts([[ax, snap(az) + sa], [snap(bx) + sb, snap(az) + sa], [snap(bx) + sb, bz]]);
      tryPts([[snap(ax) + sa, az], [snap(ax) + sa, snap(bz) + sb], [bx, snap(bz) + sb]]);
      // «ступенька»: x — z — x и z — x — z, средняя линия m — на сетке
      for (let m = snap(Math.min(ax, bx) - 2.5); m <= Math.max(ax, bx) + 2.5; m += LANE) {
        tryPts([[ax, snap(az) + sa], [m, snap(az) + sa], [m, snap(bz) + sb], [bx, snap(bz) + sb]]);
      }
      for (let m = snap(Math.min(az, bz) - 2.5); m <= Math.max(az, bz) + 2.5; m += LANE) {
        tryPts([[snap(ax) + sa, az], [snap(ax) + sa, m], [snap(bx) + sb, m], [snap(bx) + sb, bz]]);
      }
    }
    for (let i = 1; i < best.length; i++) placed.push(segOf(best[i - 1], best[i]));
    return best;
  }
  const order = R.map((r, i) => {
    const [ax, az] = P(...BY[r.a].at), [bx, bz] = P(...BY[r.b].at);
    return { i, d: Math.abs(ax - bx) + Math.abs(az - bz) };
  }).sort((p, q) => q.d - p.d);
  const placedSegs = [], paths = [];
  for (const { i } of order) paths[i] = route(R[i], placedSegs);

  // асфальт и цветная разметка (цвет — как линия на «Схеме»); на поворотах — муфта, как у трубы
  const roads = R.map((r, ri) => {
    const pts = paths[ri], segs = [];
    let total = 0;
    const lift = (ri % 6) * 0.004;   // чуть разная высота — соседние полосы не мерцают
    for (let i = 1; i < pts.length; i++) {
      const [x0, z0] = pts[i - 1], [x1, z1] = pts[i];
      const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz), ry = Math.atan2(-dz, dx);
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      box(len + ROAD_W, 0.06, ROAD_W, '#3a3f47', cx, 0.04 + lift, cz, { r: 0, ry, cast: false });
      if (r.dash) {
        for (let k = 0.3; k < len - 0.2; k += 0.6) {
          const f = (k + 0.15) / len;
          box(0.3, 0.02, 0.1, r.c, x0 + dx * f, 0.1 + lift, z0 + dz * f, { r: 0, ry, cast: false });
        }
      } else box(len + 0.1, 0.02, 0.1, r.c, cx, 0.1 + lift, cz, { r: 0, ry, cast: false, o: { e: r.c, ei: 0.4 } });
      if (i > 1) box(0.2, 0.07, 0.2, r.c, x0, 0.08 + lift, z0, { r: 0.03, cast: false, o: { e: r.c, ei: 0.25 } });
      segs.push({ x0, z0, x1, z1, len, ry, at: total });
      total += len;
    }
    return { def: r, pts, segs, len: total };
  });

  // дверь «назад в офис» и админ рядом, если он сейчас в серверной
  const DOOR = P(-2.6, -11.0);
  box(1.2, 2.0, 0.2, '#4a5059', DOOR[0], 0, DOOR[1], { r: 0 });
  box(0.85, 1.7, 0.05, '#3d5a80', DOOR[0], 0.1, DOOR[1] + 0.12);
  box(0.85, 1.7, 0.05, '#3d5a80', DOOR[0], 0.1, DOOR[1] - 0.12);
  sign(t('city.door'), '#b91c1c', DOOR[0], 2.2, DOOR[1] + 0.12, 1.1, scene, DOOR[1] - 0.12);
  const admin = new THREE.Group(); scene.add(admin);
  {
    const [x, z] = [DOOR[0] + 0.9, DOOR[1] + 0.9];
    box(0.13, 0.42, 0.13, '#1f2937', x - 0.09, 0, z, { r: 0.03, parent: admin }); box(0.13, 0.42, 0.13, '#1f2937', x + 0.09, 0, z, { r: 0.03, parent: admin });
    box(0.42, 0.48, 0.26, '#5b3fd1', x, 0.42, z, { r: 0.06, parent: admin }); box(0.3, 0.3, 0.3, '#e0b48a', x, 0.92, z, { r: 0.05, parent: admin });
    box(0.32, 0.1, 0.32, '#3b2a1a', x, 1.2, z, { r: 0.04, parent: admin });
    anchors.admin = new THREE.Vector3(x, 1.6, z);
  }

  // машинки — общая геометрия, свой цвет на дорогу
  const carGeo = keep(new RoundedBoxGeometry(0.42, 0.2, 0.26, 2, 0.06));
  const cabGeo = keep(new RoundedBoxGeometry(0.22, 0.13, 0.22, 2, 0.05));
  function spawnCar(road, back, delay) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(carGeo, M(road.def.c)); body.position.y = 0.2; body.castShadow = true;
    const cab = new THREE.Mesh(cabGeo, M('#e5e7eb')); cab.position.y = 0.36;
    g.add(body, cab); g.visible = false;
    scene.add(g);
    st.cars.push({ g, road, back, t: -delay });
  }

  /* ---------- подписи ---------- */
  const labels = {};
  for (const id of [...B.map((b) => b.id), 'admin']) {
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'gc-lb';
    d.dataset.gcSt = id;
    labelsEl.append(d);
    labels[id] = d;
  }

  function labelText(id) {
    if (id === 'admin') {
      const name = adminHere();
      return name ? `<b>${esc(name)}</b><i>${esc(t('city.adminHere'))}</i>` : '';
    }
    const name = id === 'vps' ? t('sch.frame.title') : t(`sch.s.${id}`).replace('\n', ' ');
    const data = model.st.data;
    const sub = id === 'vps' ? t('sch.frame.sub') : (BY[id].out && STATIONS[id]?.sub ? t(`sch.s.${id}.sub`) : '');
    const cnt = id === 'vps' ? hostLine() : data ? model.counterText(id) : '—';
    // маленький экран: только название и цифры
    return `<b>${esc(name)}</b>${sub && !st.compact ? `<i>${esc(sub)}</i>` : ''}<i class="n">${esc(cnt)}</i>`;
  }
  const STATIONS = window.STAFF_SCHEME.stations;
  function hostLine() {
    const f = model.st.data?.facts;
    if (!f) return '—';
    const h = f.host || {};
    return `CPU ${model.pct(h.cpu)} · RAM ${model.pct(h.memory)} · ${t('city.disk')} ${model.pct(h.disk)}`;
  }
  function stateOf(id) {
    if (id === 'vps' || id === 'admin' || !model.st.data) return 'ok';
    return model.stateOf(id);
  }
  function paintLabels() {
    for (const [id, d] of Object.entries(labels)) {
      d.innerHTML = labelText(id);
      const state = stateOf(id);
      d.dataset.state = state;
      d.classList.toggle('gc-lb--on', st.selected === id);
      if (rings[id]) {
        rings[id].visible = state !== 'ok';
        rings[id].material.color.set(state === 'err' ? '#dc2626' : state === 'slow' ? '#d97706' : '#9ca3af');
      }
    }
    const here = Boolean(adminHere());
    admin.visible = here;
    labels.admin.hidden = !here;
    placeLabels();
    st.dirty = true;
  }
  const v3 = new THREE.Vector3();
  function placeLabels() {
    const w = cv.clientWidth, h = cv.clientHeight;
    const topLine = st.compact ? 44 : 56;          // ниже кнопок сверху
    const maxLead = st.compact ? 30 : 110;          // насколько подпись можно поднять над зданием
    // точки на экране; раздвигаем: сначала выбранное и проблемные, потом — ближние к зрителю (ниже на экране)
    const list = [];
    for (const [id, d] of Object.entries(labels)) {
      const a = anchors[id];
      if (!a || d.hidden) continue;
      v3.copy(a).project(camera);
      const pri = st.selected === id ? 3 : d.dataset.state === 'err' ? 2 : d.dataset.state === 'slow' ? 1 : 0;
      list.push({ d, pri, x: (v3.x * 0.5 + 0.5) * w, y: (-v3.y * 0.5 + 0.5) * h, bw: d.offsetWidth, bh: d.offsetHeight, lead: 0 });
    }
    list.sort((p, q) => (q.pri - p.pri) || (q.y - p.y));
    const placed = [];
    const clash = (left, top, it) => placed.find((o) => left < o.left + o.bw + 4 && left + it.bw + 4 > o.left && top < o.top + o.bh + 3 && top + it.bh + 3 > o.top);
    for (const it of list) {
      // место: прямо над зданием, чуть левее или правее (стрелка всё равно смотрит на здание), потом выше
      let ok = false;
      it.dx = 0;
      for (let k = 0; k < 14 && !ok; k++) {
        const top = it.y - it.lead - it.bh - 6;
        let hit = null;
        for (const dx of [0, -0.38 * it.bw, 0.38 * it.bw]) {
          hit = clash(it.x + dx - it.bw / 2, top, it);
          if (!hit) { it.dx = dx; ok = true; break; }
        }
        if (ok) break;
        it.lead += Math.max(4, top + it.bh + 3 - hit.top);
        if (it.lead > maxLead) break;
      }
      it.top = it.y - it.lead - it.bh - 6; it.left = it.x + it.dx - it.bw / 2;
      // не поместилась (или ушла под кнопки / за край) — прячем подпись; здание по-прежнему нажимается
      const off = it.pri < 3 && (!ok || it.top < topLine || it.left < 2 || it.left + it.bw > w - 2 || it.y > h);
      it.d.classList.toggle('gc-lb--off', off);
      if (off) continue;
      placed.push(it);
      it.d.style.transform = `translate(${(it.x + it.dx).toFixed(1)}px, ${(it.y - it.lead).toFixed(1)}px) translate(-50%, -100%)`;
      it.d.style.setProperty('--lead', `${Math.round(it.lead)}px`);
      it.d.style.setProperty('--ax', `${Math.round(-it.dx)}px`);
    }
  }

  /* ---------- камера: весь город в кадре; колёсико и два пальца — ближе, тянуть — сдвиг ---------- */
  const center = new THREE.Vector3(...(() => { const [x, z] = P(0.6, -1.6); return [x, 0, z]; })());
  // границы города на экране (в единицах мира): основания и верхушки зданий, углы участка — для текущего вида
  const spanPts = [...Object.values(anchors)];
  for (const b of B) { const [x, z] = P(...b.at); spanPts.push(new THREE.Vector3(x, 0, z)); }
  for (const [a, c] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) spanPts.push(new THREE.Vector3(a * HALF, 0, c * HALF));
  function calcSpan() {
    const pts = spanPts;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const d = new THREE.Vector3();
    for (const p of pts) {
      d.copy(p).sub(center);
      const sx = d.dot(right), sy = -d.dot(upV);   // upV смотрит вниз по экрану
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    return { x0, x1, y0, y1 };
  }
  function fitCamera() {
    const span = calcSpan();
    const w = Math.max(1, cv.clientWidth), h = Math.max(1, cv.clientHeight), aspect = w / h;
    // поля в пикселях: сверху — кнопки и подписи, снизу — легенда, по бокам — половина подписи
    const small = st.compact;
    const mt = small ? 88 : 118, mb = small ? 10 : 44, mx = small ? 60 : 96;
    const u = Math.max((span.x1 - span.x0) / Math.max(80, w - 2 * mx), (span.y1 - span.y0) / Math.max(80, h - mt - mb));
    const fh = (h * u) / st.zoom;
    camera.left = (-fh * aspect) / 2; camera.right = (fh * aspect) / 2; camera.top = fh / 2; camera.bottom = -fh / 2;
    // середина кадра: по ширине — середина города, по высоте — с учётом верхнего поля
    const cx = (span.x0 + span.x1) / 2, cy = (span.y1 + u * mt + span.y0 - u * mb) / 2;
    const target = center.clone().addScaledVector(right, cx + st.panX).addScaledVector(upV, st.panY - cy);
    camera.position.copy(target).addScaledVector(dirV, 200);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    st.unit = fh / h;   // единиц мира на пиксель
    placeLabels();
    st.dirty = true;
  }
  function resize() {
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    const compact = h < 480 || w < 700;
    el.classList.toggle('gc--compact', compact);
    if (compact !== st.compact) { st.compact = compact; paintLabels(); }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    fitCamera();
  }
  const ro = 'ResizeObserver' in window ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(el); else window.addEventListener('resize', resize);

  const ptrs = new Map();
  let drag = null, moved = 0;
  cv.addEventListener('pointerdown', (e) => {
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    cv.setPointerCapture?.(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, px: st.panX, py: st.panY, dist: ptrs.size === 2 ? pinchDist() : 0, zoom: st.zoom };
    moved = 0;
  });
  cv.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId) || !drag) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2 && drag.dist) {
      st.zoom = clamp(drag.zoom * pinchDist() / drag.dist, 1, 3.2);
      moved = 99; fitCamera(); return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
    if (moved < 6) return;
    st.panX = clamp(drag.px - dx * st.unit, -16, 16);
    st.panY = clamp(drag.py - dy * st.unit, -12, 12);
    fitCamera();
  });
  const up = (e) => {
    ptrs.delete(e.pointerId);
    if (ptrs.size === 0 && drag && moved < 6 && e.type === 'pointerup') pick(e);
    if (ptrs.size === 0) drag = null;
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', (e) => { e.preventDefault(); st.zoom = clamp(st.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 1, 3.2); fitCamera(); }, { passive: false });
  function pinchDist() { const [a, b] = [...ptrs.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; }

  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pick(e) {
    const r = cv.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(hits, false)[0];
    select(hit ? hit.object.userData.id : null);
  }

  /* ---------- карточка ---------- */
  function select(id) {
    st.selected = id && id !== 'admin' ? (st.selected === id ? null : id) : null;
    renderCard();
    paintLabels();
  }
  function renderCard() {
    const id = st.selected;
    if (!id) { cardEl.hidden = true; cardEl.innerHTML = ''; return; }
    cardEl.hidden = false;
    if (id === 'vps') {
      const f = model.st.data?.facts;
      const h = f?.host || {};
      const rows = f ? [
        [t('city.cpu'), model.pct(h.cpu)], [t('city.memory'), model.pct(h.memory)], [t('city.disk'), model.pct(h.disk)],
        [t('city.traffic'), f.traffic ? model.pct(f.traffic.usedPercent) : '—'],
        [t('sch.fact.version'), f.version?.commit || '—']
      ] : [];
      cardEl.innerHTML = `<div class="sch-card__head"><div><h3>${esc(t('sch.frame.title'))}</h3><div class="sch-card__sub">${esc(t('sch.frame.sub'))}</div></div>
        <button type="button" class="sch-close" data-sch-close aria-label="${esc(t('sch.card.close'))}">✕</button></div>
        <p class="sch-card__what">${esc(t('city.vpsWhat'))}</p>
        <p class="sch-card__what">${esc(t('sch.frame.containers'))}</p>
        <div class="sch-facts">${rows.map(([k, v]) => `<div class="sch-fact"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
        ${model.hasTab('server') ? `<div class="sch-card__btns"><button type="button" class="btn" data-sch-tab="server">${esc(model.tabName('server'))} →</button></div>` : ''}`;
      return;
    }
    cardEl.innerHTML = model.cardBody(id, { close: true });
  }

  /* ---------- поворот города: ◀ ▶ и стрелки на клавиатуре, плавно за полсекунды ---------- */
  const TURN_S = 0.5;
  function rotate(dir) {
    st.view = (st.view + dir + 4) % 4;
    // ▶ — город поворачивается вправо: камера обходит его влево
    const to = (st.turn ? st.turn.to : st.az) - dir * Math.PI / 2;
    st.turn = { from: st.az, to, t: 0 };
    st.panX = 0; st.panY = 0;
    const n = el.querySelector('[data-gc-view]');
    if (n) n.textContent = `${t('city.view')} ${st.view + 1}/4`;
    st.dirty = true;
  }
  function stepTurn(dt) {
    const tr = st.turn;
    tr.t = Math.min(1, tr.t + dt / TURN_S);
    const k = tr.t < 0.5 ? 4 * tr.t ** 3 : 1 - (-2 * tr.t + 2) ** 3 / 2;
    st.az = tr.from + (tr.to - tr.from) * k;
    if (tr.t >= 1) { st.az = tr.to; st.turn = null; }
    setAzim(st.az);
    fitCamera();
  }
  function onKey(e) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (!el.isConnected || !el.offsetParent) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); rotate(e.key === 'ArrowRight' ? 1 : -1); }
  }
  document.addEventListener('keydown', onKey);

  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-gc-back]')) { onExit(); return; }
    const rb = e.target.closest('[data-gc-rot]');
    if (rb) { rotate(Number(rb.dataset.gcRot)); return; }
    const r = e.target.closest('[data-gc-range]');
    if (r) {
      if (r.dataset.gcRange !== st.range) {
        st.range = r.dataset.gcRange;
        for (const b of el.querySelectorAll('[data-gc-range]')) b.setAttribute('aria-pressed', String(b.dataset.gcRange === st.range));
        model.st.data = null; st.prevTotals = null;
        paintLabels(); renderCard(); load();
      }
      return;
    }
    if (e.target.closest('[data-sch-close]')) { select(null); return; }
    const tab = e.target.closest('[data-sch-tab]');
    if (tab) { onTab(tab.dataset.schTab); return; }
    const lb = e.target.closest('[data-gc-st]');
    if (lb) select(lb.dataset.gcSt);
  });

  /* ---------- данные и машинки ---------- */
  async function load() {
    const range = st.range;
    try {
      const data = await model.load(range);
      if (st.gone || range !== st.range) return;
      spawnCars(data.totals);
      st.failed = false;
    } catch (err) {
      st.failed = true;
    }
    if (st.gone) return;
    const note = el.querySelector('[data-gc-note]');
    note.textContent = st.failed ? t('sch.loadFailed') : `${t('city.legend')} · ${t('sch.since', { date: model.dateTime(model.st.data.since) })}`;
    paintLabels();
    renderCard();
  }
  function spawnCars(totals) {
    const prev = st.prevTotals;
    st.prevTotals = totals;
    if (!prev || !totals || prev.boot !== totals.boot) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const delta = (k) => Math.max(0, (totals.counts[k] || 0) - (prev.counts[k] || 0));
    for (const road of roads) {
      const go = [];
      for (const k of road.def.keys) for (let i = 0; i < delta(k); i++) go.push(false);
      for (const k of road.def.back || []) for (let i = 0; i < delta(k); i++) go.push(true);
      const n = Math.min(go.length, MAX_CARS);
      // по всему промежутку до следующей загрузки, а не пачкой
      for (let i = 0; i < n; i++) spawnCar(road, go[i], (i * REFRESH_MS * 0.8) / n / 1000);
    }
  }
  function moveCars(dt) {
    st.cars = st.cars.filter((c) => {
      c.t += dt;
      if (c.t < 0) return true;
      const p = (c.t * CAR_SPEED) / c.road.len;
      if (p >= 1) { scene.remove(c.g); return false; }
      // по ломаной: на каком отрезке, правая сторона дороги, поворот кузова — по отрезку
      const dist = (c.back ? 1 - p : p) * c.road.len;
      const sg = c.road.segs.find((q) => dist <= q.at + q.len) || c.road.segs[c.road.segs.length - 1];
      const f = sg.len ? clamp((dist - sg.at) / sg.len, 0, 1) : 0;
      const nx = -(sg.z1 - sg.z0) / (sg.len || 1), nz = (sg.x1 - sg.x0) / (sg.len || 1), side = c.back ? -0.13 : 0.13;
      c.g.position.set(sg.x0 + (sg.x1 - sg.x0) * f + nx * side, 0.02, sg.z0 + (sg.z1 - sg.z0) * f + nz * side);
      c.g.rotation.y = sg.ry + (c.back ? Math.PI : 0);
      c.g.visible = true;
      return true;
    });
  }

  function frame(ts) {
    if (st.gone) return;
    st.raf = requestAnimationFrame(frame);
    const now = ts / 1000;
    const dt = Math.min(0.05, st.last ? now - st.last : 0.016);
    st.last = now;
    if (document.hidden) return;
    if (st.turn) stepTurn(dt);
    const busy = st.cars.length > 0;
    if (busy) moveCars(dt);
    if (busy || st.dirty) { renderer.render(scene, camera); st.dirty = false; }
  }

  resize();
  paintLabels();
  load();
  st.timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  st.raf = requestAnimationFrame(frame);

  function dispose() {
    st.gone = true;
    clearInterval(st.timer);
    cancelAnimationFrame(st.raf);
    document.removeEventListener('keydown', onKey);
    if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
    for (const x of disposables) { try { x.dispose(); } catch { /* уже освобождено */ } }
    renderer.dispose();
    try { renderer.forceContextLoss(); } catch { /* нет */ }
    el.remove();
  }
  // для тестов: что сейчас видно
  function info() {
    return { selected: st.selected, cars: st.cars.length, range: st.range, failed: st.failed, loaded: Boolean(model.st.data),
      view: st.view, turning: Boolean(st.turn), roads: roads.map((r) => ({ a: r.def.a, b: r.def.b, pts: r.pts.map(([x, z]) => [+x.toFixed(3), +z.toFixed(3)]) })),
      labels: Object.fromEntries(Object.entries(labels).filter(([, d]) => !d.hidden).map(([id, d]) => [id, { text: d.textContent, state: d.dataset.state }])) };
  }
  return { dispose, info, select };
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
