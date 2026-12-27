/*
 * ============================================================================
 * Вкладка «Игра» — мир компании и рабочее место своей роли
 * ============================================================================
 * Живая картинка того, что происходит в портале: остров, офис, стоянки,
 * сервис, финансы, пляж. Факты — из GET /api/staff/game/state (сотрудники по
 * табелю, техника, заявки, касса, посетители сайта, события) — каждому только
 * то, что ему положено (владелец и админ — всё); маршруты машин в аренде по
 * острову — условные (GPS нет).
 * Поверх мира — рабочее место роли (GET /api/staff/game/desk): деньги сверху,
 * «Входящие», панель роли справа, приборы и кнопки внизу. Кнопки ведут в
 * разделы портала и «＋ Операция»; владелец и админ — «смотреть как» любая роль.
 * Рисуется на Canvas 2D (пиксели), модуль грузится только при открытии вкладки.
 * Только на русском (как «Маркетинг»).
 * ============================================================================
 */
(function () {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* без хранилища — не страшно */ } }
};
const reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const rnd = (a, b) => a + Math.random() * (b - a);
const ri = (a, b) => Math.floor(rnd(a, b + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function hash(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const money = (n) => `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ฿`;
const usdText = (n) => `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} $`;
const shadeCache = new Map();
function shade(hex, f) {
  const key = hex + '|' + f;
  let v = shadeCache.get(key);
  if (v) return v;
  const n = parseInt(hex.slice(1), 16);
  const c = (s) => clamp(Math.round(((n >> s) & 255) * f), 0, 255);
  v = `rgb(${c(16)},${c(8)},${c(0)})`;
  shadeCache.set(key, v);
  return v;
}

/* ---------- состояние ---------- */
const S = {
  gt: 0,            // время анимаций, секунды
  rt: 0,            // реальное время с открытия, секунды
  sim: 12 * 60,     // часы Пхукета, минуты от полуночи (настоящее время)
  offset: 0,        // поправка часов браузера по серверу, мс
  mode: 'owner',
  zoom: 2, camX: 0, camY: 0,
  intro: null,      // { t, dur, hold }
  introPending: null, titleDom: false,
  introEnd: -10,
  selected: null,
  sound: false,
  safes: { op: 0, dep: 0 },
  quietSince: 0,    // когда последний раз были клиенты или гости (реальные мс)
  anim: 'all',      // анимации: все / только важные (important) / выкл. (off) — личная настройка (задаёт админ в «Настройках»)
  labels: 'important', // таблички над техникой и людьми: только важные (по умолчанию) / все / скрыты (off) — кнопка в шапке
  lastEventAt: 0    // когда пришло последнее событие портала (реальные мс)
};
const nowMs = () => Date.now() + S.offset;
function phuketMinutes() { const d = new Date(nowMs() + 7 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60; }

/* ---------- изометрия ---------- */
const HW = 16, HH = 8;            // половина плитки 32×16
const MW = 70, MH = 60;           // карта в плитках
const OX = MH * HW + 40, OY = 110;
const WORLD_W = (MW + MH) * HW + 80, WORLD_H = (MW + MH) * HH + 170;
let dropOff = 0;                  // сдвиг вверх для интро (падение плиток и объектов)
const iso = (x, y) => [OX + (x - y) * HW, OY + (x + y) * HH - dropOff];

/* ---------- карта ---------- */
const T = { SEA: 0, SAND: 1, GRASS: 2, ROAD: 3, LOT: 4, WOOD: 5, CARPET: 6, CONC: 7, PAVE: 8, SHALLOW: 9 };
const map = new Uint8Array(MW * MH);
const tAt = (x, y) => (x < 0 || y < 0 || x >= MW || y >= MH ? T.SEA : map[y * MW + x]);
const tSet = (x, y, t) => { if (x >= 0 && y >= 0 && x < MW && y < MH) map[y * MW + x] = t; };
const tFill = (x0, y0, x1, y1, t) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tSet(x, y, t); };
const isWater = (t) => t === T.SEA || t === T.SHALLOW;
const GATES = [18, 22, 25, 28, 31, 33];   // ворота территории на восточной стороне кольца (ряд плиток x = 31)
(function buildMap() {
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
    const dx = (x + 0.5 - 33) / 32, dy = (y + 0.5 - 29) / 28;
    const n = 0.07 * Math.sin(x * 0.9 + y * 0.3) + 0.06 * Math.cos(y * 0.8 - x * 0.2);
    map[y * MW + x] = dx ** 4 + dy ** 4 < 1 - n ? T.GRASS : T.SEA;
  }
  const land = map.slice();
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
    const i = y * MW + x;
    if (land[i] === T.GRASS) {
      let shore = x >= 58;
      for (let j = -1; j <= 1 && !shore; j++) for (let k = -1; k <= 1; k++) if ((land[(y + j) * MW + x + k] ?? T.SEA) === T.SEA || y + j < 0 || y + j >= MH) shore = true;
      if (shore) map[i] = T.SAND;
    } else {
      let near = false;
      for (let j = -2; j <= 2 && !near; j++) for (let k = -2; k <= 2; k++) {
        const yy = y + j, xx = x + k;
        if (xx >= 0 && yy >= 0 && xx < MW && yy < MH && land[yy * MW + xx] === T.GRASS) near = true;
      }
      if (near) map[i] = T.SHALLOW;
    }
  }
  // кольцевая дорога, выезды «в город», к пляжу
  // кольцо — общественная дорога вокруг территории компании; внутри территории своих проездов нет — только площадки
  tFill(8, 7, 32, 7, T.ROAD); tFill(8, 36, 32, 36, T.ROAD); tFill(8, 7, 8, 36, T.ROAD); tFill(32, 7, 32, 36, T.ROAD);
  // город вокруг: дороги-кольца без тупиков в море (техника всегда на виду)
  tFill(3, 19, 7, 19, T.ROAD); tFill(22, 3, 22, 6, T.ROAD); tFill(14, 3, 40, 3, T.ROAD);
  tFill(33, 7, 50, 7, T.ROAD); tFill(33, 24, 58, 24, T.ROAD); tFill(33, 36, 40, 36, T.ROAD);
  tFill(40, 3, 40, 50, T.ROAD); tFill(50, 7, 50, 50, T.ROAD); tFill(3, 13, 3, 40, T.ROAD);
  tFill(3, 40, 50, 40, T.ROAD); tFill(14, 50, 50, 50, T.ROAD); tFill(14, 37, 14, 50, T.ROAD); tFill(26, 37, 26, 50, T.ROAD);
  // зоны компании: офис и финансы, гараж и стоянка сервиса, стоянки машин и байков
  tFill(9, 16, 18, 19, T.PAVE); tFill(19, 16, 29, 16, T.PAVE); tFill(17, 20, 18, 23, T.PAVE); tFill(11, 25, 16, 25, T.PAVE);
  tFill(11, 10, 21, 15, T.WOOD); tFill(22, 10, 28, 15, T.CARPET);
  tFill(11, 20, 16, 24, T.CONC);
  tFill(11, 26, 16, 30, T.LOT);
  tFill(19, 17, 30, 23, T.LOT);
  // стоянка байков (вдвое больше прежней) сразу за машинами — без дороги между ними; слева — свой проезд к сервису (x = 17)
  tFill(17, 24, 30, 35, T.LOT);
  // внешние парковки (у знакомых): площадка в городе у дороги к пляжу — за территорией компании
  tFill(42, 21, 49, 23, T.LOT);
  // ворота на кольцо: у каждого проезда стоянки свои; калитка для пешеходов — напротив дороги к пляжу
  for (const y of GATES) tSet(31, y, T.LOT);
  tSet(31, 24, T.PAVE);
})();

/* ---------- плитки ---------- */
const TILE = {
  [T.SAND]: { base: '#efd798', dots: ['#e3c57d', '#f7e6b4', '#e8cc88'] },
  [T.GRASS]: { base: '#5fae4b', dots: ['#6cc057', '#4f9a3e', '#78c962'] },
  [T.ROAD]: { base: '#575a61', dots: ['#4f5259', '#60636a'] },
  [T.LOT]: { base: '#686b72', dots: ['#5f6269', '#72757c'] },
  [T.WOOD]: { base: '#c99159', dots: ['#b9804a', '#d49c64'], rows: '#b47c45' },
  [T.CARPET]: { base: '#3d8b6b', dots: ['#46977a', '#357c5f'] },
  [T.CONC]: { base: '#a2a7ad', dots: ['#969ba1', '#adb2b8', '#8d9298'] },
  [T.PAVE]: { base: '#d9c7a4', dots: ['#cdb894', '#e3d3b4'], rows: '#cbb893' },
  [T.SHALLOW]: { base: 'rgba(110,215,220,.30)', dots: ['rgba(190,245,245,.35)'] }
};
const rowW = (r) => (r < 8 ? (r + 1) * 2 : (16 - r) * 2);
function makeTile(spec, seed) {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 16;
  const g = c.getContext('2d');
  for (let r = 0; r < 16; r++) {
    const w = rowW(r);
    g.fillStyle = spec.rows && r % 4 === 3 ? spec.rows : spec.base;
    g.fillRect(16 - w, r, w * 2, 1);
  }
  for (let i = 0; i < 12; i++) {
    const r = 1 + Math.floor(hash(seed, i) * 14);
    const w = rowW(r);
    const x = 16 - w + 1 + Math.floor(hash(i + 7, seed) * Math.max(1, w * 2 - 2));
    g.fillStyle = spec.dots[i % spec.dots.length];
    g.fillRect(x, r, 1, 1);
  }
  return c;
}
const tileImg = {};
for (const k of Object.keys(TILE)) tileImg[k] = [0, 1, 2, 3].map((v) => makeTile(TILE[k], Number(k) * 31 + v * 7 + 3));

/* ---------- примитивы ---------- */
let b = null; // контекст буфера пикселей (задаётся в части 3)
function setCtx(g) { b = g; }
function poly(pts, color) {
  b.fillStyle = color;
  b.beginPath();
  b.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) b.lineTo(pts[i][0], pts[i][1]);
  b.closePath();
  b.fill();
}
const up = (p, d) => [p[0], p[1] - d];
function isoBox(x, y, lx, ly, h, top, left, right, z = 0) {
  const c0 = iso(x - lx / 2, y - ly / 2), c1 = iso(x + lx / 2, y - ly / 2), c2 = iso(x + lx / 2, y + ly / 2), c3 = iso(x - lx / 2, y + ly / 2);
  poly([up(c3, z), up(c2, z), up(c2, z + h), up(c3, z + h)], left);
  poly([up(c1, z), up(c2, z), up(c2, z + h), up(c1, z + h)], right);
  poly([up(c0, z + h), up(c1, z + h), up(c2, z + h), up(c3, z + h)], top);
}
function shadowBox(x, y, lx, ly) {
  poly([iso(x - lx / 2, y - ly / 2), iso(x + lx / 2, y - ly / 2), iso(x + lx / 2, y + ly / 2), iso(x - lx / 2, y + ly / 2)], 'rgba(0,0,0,.22)');
}
function pline(g, x0, y0, x1, y1, color) {
  const n = Math.max(1, Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
  g.fillStyle = color;
  for (let i = 0; i <= n; i++) g.fillRect(Math.round(lerp(x0, x1, i / n)), Math.round(lerp(y0, y1, i / n)), 1, 1);
}
function px(x, y, w, h, color) { b.fillStyle = color; b.fillRect(Math.round(x), Math.round(y), w, h); }

/* ---------- неподвижный слой (земля) ---------- */
const stat = document.createElement('canvas');
stat.width = WORLD_W; stat.height = WORLD_H;
function forTiles(fn) {
  for (let s = 0; s <= MW + MH - 2; s++) {
    for (let x = Math.max(0, s - MH + 1); x <= Math.min(MW - 1, s); x++) fn(x, s - x);
  }
}
function drawTile(g, x, y) {
  const t = tAt(x, y);
  if (t === T.SEA) return;
  const [sx, sy] = iso(x, y);
  g.drawImage(tileImg[t][Math.floor(hash(x, y) * 4)], Math.round(sx) - 16, Math.round(sy));
}
// Разметка стоянок и проездов — для новой графики (3D): [x0, y0, x1, y1, 'w' — линия | 'y' — жёлтый пунктир]
const MARKS = [];
function buildStatic() {
  const g = stat.getContext('2d');
  const mark = !MARKS.length;
  g.clearRect(0, 0, WORLD_W, WORLD_H);
  const keep = dropOff; dropOff = 0;
  forTiles((x, y) => drawTile(g, x, y));
  // разметка дорог: пунктир по середине и тёмная кромка
  forTiles((x, y) => {
    if (tAt(x, y) !== T.ROAD) return;
    const r = (a, c) => tAt(a, c) === T.ROAD;
    const along = r(x - 1, y) || r(x + 1, y), across = r(x, y - 1) || r(x, y + 1);
    if (along && !across) { const a = iso(x + 0.3, y + 0.5), c = iso(x + 0.7, y + 0.5); pline(g, a[0], a[1], c[0], c[1], '#ebe4c8'); }
    if (across && !along) { const a = iso(x + 0.5, y + 0.3), c = iso(x + 0.5, y + 0.7); pline(g, a[0], a[1], c[0], c[1], '#ebe4c8'); }
    const edge = (p1, p2) => pline(g, p1[0], p1[1], p2[0], p2[1], '#45484e');
    if (!r(x, y - 1)) edge(iso(x, y), iso(x + 1, y));
    if (!r(x, y + 1)) edge(iso(x, y + 1), iso(x + 1, y + 1));
    if (!r(x - 1, y)) edge(iso(x, y), iso(x, y + 1));
    if (!r(x + 1, y)) edge(iso(x + 1, y), iso(x + 1, y + 1));
  });
  // разметка стоянок
  const line = (x0, y0, x1, y1) => { if (mark) MARKS.push([x0, y0, x1, y1, 'w']); const a = iso(x0, y0), c = iso(x1, y1); pline(g, a[0], a[1], c[0], c[1], '#e6e3d6'); };
  for (let i = 0; i <= 10; i++) {
    const sx = 19.6 + i * 1.15 - 0.575;
    line(sx, 17.1, sx, 18.1); line(sx, 19.7, sx, 20.7); line(sx, 21.2, sx, 22.2);
  }
  for (let i = 0; i <= 20; i++) {
    const sx = 18.9 + i * 0.55 - 0.275;
    for (const [y] of BIKE_ROWS) line(sx, y - 0.3, sx, y + 0.3);
  }
  // проезды внутри территории — пунктир, чтобы было видно, куда выезжать (это не улица)
  const dash = (x0, y0, x1, y1) => { if (mark) MARKS.push([x0, y0, x1, y1, 'y']); const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 0.7)); for (let i = 0; i < n; i += 2) { const a = iso(lerp(x0, x1, i / n), lerp(y0, y1, i / n)), c = iso(lerp(x0, x1, (i + 1) / n), lerp(y0, y1, (i + 1) / n)); pline(g, a[0], a[1], c[0], c[1], 'rgba(242,194,48,.55)'); } };
  for (const L of Object.values(LANE)) dash(L.k === 'car' ? 19.2 : 18.6, L.y, 31.9, L.y);
  dash(17.5, 25.9, 17.5, 35.9);
  for (let i = 0; i <= 5; i++) {
    const sx = 11.7 + i * 1.15 - 0.575;
    line(sx, 26.4, sx, 27.4); line(sx, 28.7, sx, 29.7);
  }
  for (const y of [16.1, 16.9, 17.7, 18.5, 19.3]) line(9.3, y, 10.6, y);
  // ковёр в шоуруме, полоса у ворот гаража, буква P
  g.globalAlpha = 0.85;
  const rug = [iso(12.1, 12.1), iso(14.3, 12.1), iso(14.3, 14.9), iso(12.1, 14.9)];
  g.fillStyle = '#b8483a'; g.beginPath(); rug.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.fill();
  g.globalAlpha = 1;
  for (let i = 0; i < 10; i++) {
    const a = iso(12 + i * 0.3, 24.85), c = iso(12.15 + i * 0.3, 24.85);
    pline(g, a[0], a[1], c[0], c[1], i % 2 ? '#2b2b2b' : '#f2c230');
  }
  g.fillStyle = 'rgba(255,255,255,.75)';
  g.font = '8px "Press Start 2P", monospace';
  const pp = iso(25.0, 19.0); g.fillText('P', pp[0] - 4, pp[1] + 4);
  dropOff = keep;
}

/* ---------- море: волны и пена ---------- */
const waves = [];
const foam = [];
(function buildSea() {
  let guard = 0;
  while (waves.length < 420 && guard++ < 9000) {
    const x = rnd(-6, MW + 4), y = rnd(-6, MH + 4);
    const t = tAt(Math.floor(x), Math.floor(y));
    if (!isWater(t)) continue;
    const [sx, sy] = iso(x, y);
    waves.push({ x: sx, y: sy, p: rnd(0, 6.28), w: ri(3, 6), s: rnd(0.6, 1.4) });
  }
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
    if (!isWater(tAt(x, y))) continue;
    const add = (ax, ay, bx, by) => foam.push({ a: iso(ax, ay), b: iso(bx, by), p: hash(x, y) * 6.28 });
    if (!isWater(tAt(x, y - 1)) && y > 0) add(x, y, x + 1, y);
    if (!isWater(tAt(x, y + 1)) && y < MH - 1) add(x, y + 1, x + 1, y + 1);
    if (!isWater(tAt(x - 1, y)) && x > 0) add(x, y, x, y + 1);
    if (!isWater(tAt(x + 1, y)) && x < MW - 1) add(x + 1, y, x + 1, y + 1);
  }
})();

/* ---------- спрайты ---------- */
const LOOK_SHOES = '#1c1a18';
// Человечек ~16 пикселей: ноги, тело, руки, голова; позы: stand, walk, sit, sad, ride, repair, cable, megaphone, phone, lie, swim
function drawPerson(a, sx, sy) {
  const L = a.look;
  sx = Math.round(sx); sy = Math.round(sy);
  const f = a.face >= 0 ? 1 : -1;
  const pose = a.pose;
  if (pose === 'lie') {
    px(sx - 8, sy - 4, 16, 1, 'rgba(0,0,0,.18)');
    px(sx - 7, sy - 7, 4, 3, L.skin); px(sx - 8, sy - 7, 2, 3, L.hair);
    px(sx - 3, sy - 7, 6, 3, L.shirt); px(sx + 3, sy - 6, 5, 2, L.skin);
    a.hit = [sx - 9, sy - 10, sx + 9, sy]; a.headY = sy - 9;
    return;
  }
  if (pose === 'swim') {
    const bob = Math.round(Math.sin(S.gt * 3 + a.seed) * 1);
    const ring = (Math.sin(S.gt * 2 + a.seed) + 1) / 2;
    b.globalAlpha = 0.35 + ring * 0.4;
    px(sx - 5, sy - 1, 11, 1, '#eafcff'); px(sx - 3, sy, 7, 1, '#eafcff');
    b.globalAlpha = 1;
    px(sx - 2, sy - 5 + bob, 5, 4, L.skin); px(sx - 2, sy - 6 + bob, 5, 2, L.hair);
    if (Math.sin(S.gt * 4 + a.seed) > 0.6) { px(sx - 5, sy - 3, 1, 2, L.skin); px(sx + 5, sy - 3, 1, 2, L.skin); }
    a.hit = [sx - 6, sy - 9, sx + 6, sy + 2]; a.headY = sy - 7;
    return;
  }
  const walking = a.moving;
  const k = walking ? Math.floor(a.step * 3) % 2 : 0;
  const sit = pose === 'sit' || pose === 'sad';
  const ride = pose === 'ride';
  if (!ride) px(sx - 3, sy - 1, 7, 2, 'rgba(0,0,0,.25)');
  let waist;
  if (ride) {
    waist = sy - 2;
    px(sx - 2, waist, 5, 2, L.pants);
  } else if (sit) {
    waist = sy - 4;
    // женская фигура — юбка и ноги без брюк
    const leg = L.body === 'f' ? L.skin : L.pants;
    px(sx - 2, waist, 5, 2, L.pants); px(sx - 2, waist + 2, 2, 2, leg); px(sx + 1, waist + 2, 2, 2, leg);
    if (L.body === 'f') px(sx - 3, waist, 7, 2, L.pants);
  } else {
    waist = sy - 5 - (walking && k ? 1 : 0);
    const leg = L.body === 'f' ? L.skin : L.pants;
    px(sx - 2, waist, 2, 5 - (k ? 1 : 0), leg); px(sx + 1, waist, 2, 5 - (k ? 0 : 1), leg);
    px(sx - 2, sy - 1 - (k ? 1 : 0), 2, 1, LOOK_SHOES); px(sx + 1, sy - 1 - (k ? 0 : 1), 2, 1, LOOK_SHOES);
    if (L.body === 'f') px(sx - 3, waist, 7, 3, L.pants);
  }
  const slump = pose === 'sad' ? 1 : 0;
  px(sx - 3, waist - 6 + slump, 7, 6 - slump, L.shirt);
  let swing = walking ? (k ? 1 : -1) : 0;
  if (pose === 'repair') swing = Math.sin(S.gt * 9 + a.seed) > 0 ? -2 : 0;
  const mouth = (pose === 'sip' || pose === 'smoke') && !walking && a.carry && mouthUp(a, S.rt);
  if (pose === 'cable' && !walking) {
    // руки подняты к стойке: по очереди вынимает и вставляет кабель
    const t = Math.sin(S.gt * 5 + a.seed) > 0 ? 1 : 0;
    px(sx - 4, waist - 8 + t, 1, 3, L.shirt); px(sx + 4, waist - 7 - t, 1, 3, L.shirt);
    px(sx - 4, waist - 10 + t, 1, 2, L.skin); px(sx + 4, waist - 9 - t, 1, 2, L.skin);
  } else if (pose === 'press' && !walking) {
    // правая рука у панели стойки: пару раз нажимает кнопку
    const t = Math.sin(S.gt * 6 + a.seed) > 0.55 ? 1 : 0;
    px(sx - 4, waist - 6, 1, 3, L.shirt); px(sx - 4, waist - 3, 1, 2, L.skin);
    px(sx + 4, waist - 8, 1, 3, L.shirt); px(sx + 4, waist - 10 + t, 1, 2, L.skin);
  } else if (mouth) {
    // рука со стаканом или сигаретой — у рта
    const hx = f > 0 ? sx + 4 : sx - 4, ox = f > 0 ? sx - 4 : sx + 4;
    px(ox, waist - 6, 1, 3, L.shirt); px(ox, waist - 3, 1, 2, L.skin);
    px(hx, waist - 6, 1, 2, L.shirt); px(hx - f, waist - 8, 1, 2, L.skin);
  } else {
    px(sx - 4, waist - 6 + slump, 1, 3, L.shirt); px(sx + 4, waist - 6 + slump, 1, 3, L.shirt);
    px(sx - 4, waist - 3 + slump + swing, 1, 2, L.skin); px(sx + 4, waist - 3 + slump - swing, 1, 2, L.skin);
  }
  const hy = waist - 11 + slump * 2;
  px(sx - 2, hy, 5, 5, L.skin);
  // волосы: короткие / средние (до подбородка) / длинные (на плечи) / без волос
  const len = L.hairLen || 'short';
  if (len === 'none') { /* голова без волос */ } else if (a.back) px(sx - 2, hy - 1, 5, len === 'long' ? 9 : len === 'medium' ? 6 : 5, L.hair);
  else {
    px(sx - 2, hy - 1, 5, 2, L.hair);
    if (len === 'long') px(f > 0 ? sx - 3 : sx + 2, hy, 2, 8, L.hair);
    else px(f > 0 ? sx - 2 : sx + 2, hy, 1, len === 'medium' ? 4 : 2, L.hair);
  }
  if (!a.back) {
    px(sx + (f > 0 ? 1 : -1), hy + 2 + slump, 1, 1, '#2a1d14');
    if (L.glasses) px(sx - 1, hy + 2, 4, 1, '#30343a');
  }
  if (L.hat) { px(sx - 3, hy - 2, 7, 2, L.hat); px(f > 0 ? sx + 2 : sx - 5, hy - 1, 4, 1, L.hat); }
  const hand = [sx + (f > 0 ? 5 : -7), waist - 4];
  if (pose === 'megaphone' && !walking) {
    const mx = sx + (f > 0 ? 4 : -9), my = hy + 2;
    px(mx, my, 6, 3, '#c9ced6'); px(f > 0 ? mx + 5 : mx - 1, my - 1, 2, 5, '#e8ecf1'); px(f > 0 ? mx - 1 : mx + 5, my + 1, 1, 1, '#3a3f47');
  } else if (pose === 'phone') {
    // телефон: стоит — у лица (снимает или говорит), идёт — в руке перед собой
    const phx = sx + (f > 0 ? 3 : -4), phy = walking ? waist - 4 : hy + 3;
    if (!walking) px(sx + (f > 0 ? 4 : -5), hy + 5, 1, 3, L.skin);
    px(phx, phy, 2, 3, '#22252b'); px(phx, phy, 2, 1, '#7fd3ff');
  } else if (mouth) drawCarry(a.carry, sx + (f > 0 ? 2 : -4), waist - 10);
  else if (a.carry) drawCarry(a.carry, hand[0], hand[1]);
  if (pose === 'repair') { px(sx + (f > 0 ? 5 : -7), waist - 5 + swing, 3, 1, '#bfc5cc'); px(sx + (f > 0 ? 7 : -7), waist - 6 + swing, 1, 3, '#bfc5cc'); }
  a.hit = [sx - 6, hy - 3, sx + 6, sy + 1];
  a.headY = hy - 2;
}
function drawCarry(kind, x, y) {
  if (kind === 'doc') { px(x, y, 3, 4, '#fbfbf6'); px(x + 1, y + 1, 1, 1, '#9aa'); px(x + 1, y + 2, 1, 1, '#9aa'); }
  else if (kind === 'tool') { px(x + 1, y - 1, 1, 5, '#b9c0c8'); px(x, y - 1, 3, 1, '#b9c0c8'); }
  else if (kind === 'bag') { px(x, y, 4, 4, '#a2702f'); px(x + 1, y - 1, 2, 1, '#8a5d25'); px(x + 1, y + 1, 2, 2, '#ffd34d'); }
  else if (kind === 'keys') { px(x, y, 2, 2, '#ffd34d'); px(x + 2, y + 1, 2, 1, '#c9ced6'); }
  else if (kind === 'receipt') { px(x, y, 2, 4, '#ffffff'); }
  else if (kind === 'phone') { px(x, y, 2, 3, '#22252b'); px(x, y, 2, 1, '#7fd3ff'); }
  else if (kind === 'cup') { px(x, y, 3, 3, '#f4f1ea'); px(x, y, 3, 1, '#6b3e1f'); px(x + 3, y + 1, 1, 1, '#f4f1ea'); }
  else if (kind === 'cig') { px(x, y + 1, 2, 1, '#f5f5f4'); px(x + 2, y + 1, 1, 1, '#f97316'); }
}

/* ---------- техника: кузов по модели и настоящий цвет ----------
 * Каждая машина и байк — из простых объёмов (низ кузова, салон, колёса, фары, окна) в своих
 * координатах: u — вдоль (вперёд), w — поперёк, h — высота в пикселях. Рисуем один раз в картинку
 * (спрайт) для кузова, цвета, направления и чёткости RES и берём из кэша — без потери скорости.
 * RES — сколько точек экрана на пиксель мира: 1–2 обычно, 4 при сильном приближении (×16 деталей). */
let RES = 1;
const HZ = 18;                                   // пикселей высоты на плитку — для колёс и света
const LIGHT = [0.267, 0.533, 0.9];               // свет: сверху-слева (как у домиков)
const ROTS = { x1: [1, 0, 0, 1], 'x-1': [-1, 0, 0, -1], y1: [0, -1, 1, 0], 'y-1': [0, 1, -1, 0] };
const VCOL = { dark: '#2a2c31', seat: '#26272b', metal: '#7d838c', chrome: '#c9ced6', glass: '#9ccbe3', case: '#3a3d44', bed: '#45484f', tire: '#17171a', hub: '#c3c8cf', clad: '#3b3d43' };
const SPR_W = 48, SPR_H = 40, SPR_OX = 24, SPR_OY = 31;
const CAR_BODY = {
  sedan: { L: 0.96, W: 0.5, wr: 2.4, wu: 0.29, ch: [2, 6.2], cab: { u: [-0.24, 0.17], tu: [-0.15, 0.06], w: 0.44, tw: 0.37, h: 4.4 }, win: 2 },
  hatchback: { L: 0.84, W: 0.48, wr: 2.3, wu: 0.26, ch: [2, 6.2], cab: { u: [-0.4, 0.14], tu: [-0.36, 0.03], w: 0.42, tw: 0.36, h: 4.6 }, win: 2 },
  crossover: { L: 0.96, W: 0.52, wr: 2.8, wu: 0.3, ch: [2.6, 7.2], clad: true, rails: true, cab: { u: [-0.38, 0.15], tu: [-0.33, 0.04], w: 0.46, tw: 0.4, h: 4.2 }, win: 2 },
  suv: { L: 0.98, W: 0.54, wr: 3, wu: 0.31, ch: [2.8, 8], clad: true, rack: true, spare: true, cab: { u: [-0.47, 0.13], tu: [-0.46, 0.06], w: 0.5, tw: 0.45, h: 4.6 }, win: 3 },
  minivan: { L: 1.0, W: 0.52, wr: 2.5, wu: 0.33, ch: [2.2, 7], cab: { u: [-0.48, 0.3], tu: [-0.47, 0.1], w: 0.48, tw: 0.43, h: 5.6 }, win: 3 },
  pickup: { L: 1.04, W: 0.52, wr: 2.9, wu: 0.33, ch: [2.6, 7], clad: true, bed: true, cab: { u: [-0.06, 0.24], tu: [-0.05, 0.14], w: 0.48, tw: 0.42, h: 4.4 }, win: 1 }
};
const BIKE_BODY = {
  scooter: { L: 0.5, wr: 2.1, wu: 0.19, seat: 7, parts: [
    { u: [-0.08, 0.11], w: 0.13, h: [1.7, 2.7], c: 'body' },
    { u: [-0.25, -0.02], tu: [-0.23, -0.04], w: 0.16, tw: 0.14, h: [2.4, 6], c: 'body', tail: true },
    { u: [-0.23, -0.01], w: 0.12, h: [6, 7], c: 'seat' },
    { u: [0.1, 0.18], tu: [0.12, 0.17], w: 0.16, tw: 0.13, h: [1.9, 7.4], c: 'body', head: true },
    { u: [0.145, 0.175], w: 0.04, h: [7.4, 9], c: 'dark' },
    { u: [0.14, 0.18], w: 0.24, h: [9, 9.8], c: 'dark' }] },
  moto: { L: 0.62, wr: 2.6, wu: 0.24, seat: 6.6, parts: [
    { u: [-0.09, 0.1], w: 0.12, h: [2, 4.6], c: 'metal' },
    { u: [0, 0.16], tu: [0.02, 0.14], w: 0.15, tw: 0.1, h: [4.6, 7.1], c: 'body' },
    { u: [-0.2, 0], w: 0.12, h: [4.8, 6.6], c: 'seat' },
    { u: [-0.3, -0.2], tu: [-0.29, -0.21], w: 0.1, tw: 0.08, h: [4.6, 6.6], c: 'body', tail: true },
    { u: [0.17, 0.21], w: 0.06, h: [2.6, 8], c: 'chrome' },
    { u: [0.21, 0.25], w: 0.07, h: [6.2, 7.6], c: 'dark', head: true },
    { u: [0.16, 0.19], w: 0.26, h: [8, 8.8], c: 'dark' }] },
  bigbike: { L: 0.72, wr: 3.1, wu: 0.29, seat: 7.8, parts: [
    { u: [-0.12, 0.14], w: 0.16, h: [2.4, 5.4], c: 'metal' },
    { u: [0, 0.21], tu: [0.02, 0.18], w: 0.19, tw: 0.13, h: [5.4, 8.6], c: 'body' },
    { u: [-0.24, 0], w: 0.14, h: [5.8, 7.8], c: 'seat' },
    { u: [-0.36, -0.24], tu: [-0.35, -0.25], w: 0.13, tw: 0.1, h: [5.4, 8], c: 'body', tail: true },
    { u: [-0.34, -0.12], w: [-0.17, -0.1], h: [3.4, 6.6], c: 'case' },
    { u: [-0.34, -0.12], w: [0.1, 0.17], h: [3.4, 6.6], c: 'case' },
    { u: [0.21, 0.26], w: 0.07, h: [3, 9.2], c: 'chrome' },
    { u: [0.22, 0.27], tu: [0.2, 0.25], w: 0.12, tw: 0.1, h: [9.2, 12], c: 'glass' },
    { u: [0.26, 0.3], w: 0.08, h: [7.2, 8.8], c: 'dark', head: true },
    { u: [0.2, 0.23], w: 0.3, h: [9, 9.8], c: 'dark' }] }
};
const BODY_OF = { car: 'sedan', scooter: 'scooter', moto: 'moto' };
const bodyOf = (v) => (v.type === 'car' ? (CAR_BODY[v.body] ? v.body : 'sedan') : (BIKE_BODY[v.body] ? v.body : BODY_OF[v.type] || 'scooter'));
/** Окна на длинной стороне: n штук со стойками между ними */
function winSpans(n) {
  const out = [], gap = 0.05, a0 = 0.07, a1 = 0.93, w = (a1 - a0 - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) out.push([a0 + i * (w + gap), a0 + i * (w + gap) + w]);
  return out;
}
/** Модель: коробки (с сужением кверху), наклейки на гранях (окна, фары), колёса */
const MODELS = new Map();
function vehModel(body) {
  if (MODELS.has(body)) return MODELS.get(body);
  const parts = [];
  const box = (o) => {
    const [w0, w1] = Array.isArray(o.w) ? o.w : [-o.w / 2, o.w / 2];
    const tw = o.tw === undefined ? null : Array.isArray(o.tw) ? o.tw : [-o.tw / 2, o.tw / 2];
    const p = { u0: o.u[0], u1: o.u[1], w0, w1, h0: o.h[0], h1: o.h[1], tu0: (o.tu || o.u)[0], tu1: (o.tu || o.u)[1], tw0: tw ? tw[0] : w0, tw1: tw ? tw[1] : w1, c: o.c, dec: o.dec || [] };
    if (o.head) p.dec.push({ f: 'u1', s: [0.2, 0.8], t: o.c === 'body' ? [0.68, 0.9] : [0.15, 0.85], c: '#fff4b8' });
    if (o.tail) p.dec.push({ f: 'u0', s: [0.25, 0.75], t: [0.55, 0.85], c: '#e0322a' });
    parts.push(p);
    return p;
  };
  let m;
  const car = CAR_BODY[body];
  if (car) {
    const { L, W } = car, hw = W / 2, [c0, c1] = car.ch;
    const dec = [
      { f: 'u1', s: [0.06, 0.25], t: [0.5, 0.86], c: '#fff4b8' }, { f: 'u1', s: [0.75, 0.94], t: [0.5, 0.86], c: '#fff4b8' },
      { f: 'u1', s: [0.31, 0.69], t: [0.3, 0.72], c: '#24262b' },
      { f: 'u0', s: [0.05, 0.22], t: [0.55, 0.86], c: '#d42a22' }, { f: 'u0', s: [0.78, 0.95], t: [0.55, 0.86], c: '#d42a22' },
      { f: 'u0', s: [0.38, 0.62], t: [0.22, 0.52], c: '#f4f1e6' }
    ];
    if (car.clad) dec.push({ f: 'w', s: [0, 1], t: [0, 0.32], c: VCOL.clad }, { f: 'u1', s: [0, 1], t: [0, 0.2], c: VCOL.clad }, { f: 'u0', s: [0, 1], t: [0, 0.2], c: VCOL.clad });
    if (car.spare) dec.push({ f: 'u0', e: [0.5, 0.6, 0.27, 0.46], c: VCOL.tire, c2: '#8a9098' });
    if (car.bed) dec.push({ f: 'top', s: [0.02, (car.cab.u[0] + L / 2) / L], t: [0.08, 0.92], c: VCOL.bed });
    box({ u: [-L / 2, L / 2], tu: [-L / 2 + 0.01, L / 2 - 0.03], w: W, tw: W - 0.024, h: [c0, c1], c: 'body', dec });
    const cb = car.cab;
    const cdec = winSpans(car.win).map((s) => ({ f: 'w', s, t: [0.14, 0.9], c: 'glass' }));
    cdec.push({ f: 'u1', s: [0.08, 0.92], t: [0.1, 0.92], c: 'glass' });
    cdec.push({ f: 'u0', s: [0.1, 0.9], t: car.bed ? [0.38, 0.9] : [0.14, 0.9], c: 'glass' });
    box({ u: cb.u, tu: cb.tu, w: cb.w, tw: cb.tw, h: [c1, c1 + cb.h], c: 'body', dec: cdec });
    const roof = c1 + cb.h;
    if (car.rack) { box({ u: [cb.tu[0] + 0.02, cb.tu[1] - 0.01], w: [-cb.tw / 2, -cb.tw / 2 + 0.03], h: [roof, roof + 0.9], c: 'dark' }); box({ u: [cb.tu[0] + 0.02, cb.tu[1] - 0.01], w: [cb.tw / 2 - 0.03, cb.tw / 2], h: [roof, roof + 0.9], c: 'dark' }); }
    if (car.rails) { box({ u: [cb.tu[0] + 0.03, cb.tu[1] - 0.02], w: [-cb.tw / 2 + 0.01, -cb.tw / 2 + 0.035], h: [roof, roof + 0.6], c: 'chrome' }); box({ u: [cb.tu[0] + 0.03, cb.tu[1] - 0.02], w: [cb.tw / 2 - 0.035, cb.tw / 2 - 0.01], h: [roof, roof + 0.6], c: 'chrome' }); }
    if (car.bed) {
      const bu1 = cb.u[0] - 0.005;
      box({ u: [-L / 2 + 0.01, bu1], w: [-hw, -hw + 0.035], h: [c1, c1 + 2], c: 'body' });
      box({ u: [-L / 2 + 0.01, bu1], w: [hw - 0.035, hw], h: [c1, c1 + 2], c: 'body' });
      box({ u: [-L / 2, -L / 2 + 0.035], w: [-hw + 0.035, hw - 0.035], h: [c1, c1 + 2], c: 'body', dec: [{ f: 'u0', s: [0.35, 0.65], t: [0.3, 0.7], c: '#f4f1e6' }] });
    }
    const wheels = [];
    for (const su of [-1, 1]) for (const sw of [-1, 1]) wheels.push({ u: su * car.wu, w: sw * (hw + 0.012), side: sw, r: car.wr, bike: false });
    m = { parts, wheels, L, W, top: roof + (car.rack ? 1 : 0) };
  } else {
    const bk = BIKE_BODY[body] || BIKE_BODY.scooter;
    for (const o of bk.parts) box(o);
    m = { parts, wheels: [{ u: -bk.wu, w: 0, r: bk.wr, bike: true }, { u: bk.wu, w: 0, r: bk.wr, bike: true }], L: bk.L, W: 0.2, seat: bk.seat, top: Math.max(...parts.map((p) => p.h1)) };
  }
  for (const wl of m.wheels) {
    const rt = wl.r / HZ, th = wl.bike ? 0.035 : 0.03;
    parts.push({ wheel: wl, u0: wl.u - rt, u1: wl.u + rt, w0: wl.bike ? -th : wl.side > 0 ? wl.w - 0.012 : wl.w - th + 0.012, w1: wl.bike ? th : wl.side > 0 ? wl.w + th - 0.012 : wl.w + 0.012, h0: 0, h1: wl.r * 2 });
  }
  // Колёса машины снаружи кузова — сортировка их правильно разведёт
  for (const p of parts) if (p.wheel && !p.wheel.bike) { if (p.wheel.side > 0) p.w0 = Math.max(p.w0, m.W / 2); else p.w1 = Math.min(p.w1, -m.W / 2); }
  MODELS.set(body, m);
  return m;
}
/**
 * Что рисовать раньше: −1 — A, 1 — B, 0 — всё равно (не перекрываются на экране).
 * Разделены по высоте, вдоль или поперёк — дальнее раньше; если оси «спорят», детали
 * на экране не пересекаются. Пересекаются сами (колесо в арке) — нижнее, потом дальнее.
 */
function drawOrder(A, B, vu, vw) {
  const e = 1e-6;
  let r = 0;
  const vote = (v) => { r = r === 0 ? v : r === v ? r : 2; };
  if (A.h1 <= B.h0 + e) vote(-1); else if (B.h1 <= A.h0 + e) vote(1);
  if (A.u1 <= B.u0 + e) vote(vu > 0 ? -1 : 1); else if (B.u1 <= A.u0 + e) vote(vu > 0 ? 1 : -1);
  if (A.w1 <= B.w0 + e) vote(vw > 0 ? -1 : 1); else if (B.w1 <= A.w0 + e) vote(vw > 0 ? 1 : -1);
  if (r === 2) return 0;
  if (r) return r;
  if (A.h0 !== B.h0) return A.h0 < B.h0 ? -1 : 1;
  return (A.u0 + A.u1) * vu + (A.w0 + A.w1) * vw <= (B.u0 + B.u1) * vu + (B.w0 + B.w1) * vw ? -1 : 1;
}
function orderParts(parts, vu, vw) {
  const left = parts.slice(), out = [];
  while (left.length) {
    let i = left.findIndex((p) => left.every((q) => q === p || drawOrder(q, p, vu, vw) !== -1));
    if (i < 0) i = 0;
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}
const SPR = new Map();
function vehSprite(body, color, dir, sgn, R) {
  const key = `${body}|${color}|${dir}${sgn}|${R}`;
  let spr = SPR.get(key);
  if (spr) return spr;
  if (SPR.size > 900) SPR.clear();
  const m = vehModel(body);
  const [ra, rb, rc, rd] = ROTS[`${dir}${sgn > 0 ? 1 : -1}`] || ROTS.x1;
  // В своих координатах: где зритель (дальнее рисуем раньше)
  const vu = ra + rc > 0 ? 1 : -1, vw = rb + rd > 0 ? 1 : -1;
  const P = (q) => { const dx = ra * q[0] + rb * q[1], dy = rc * q[0] + rd * q[1]; return [((dx - dy) * HW + SPR_OX) * R, ((dx + dy) * HH - q[2] + SPR_OY) * R]; };
  const area = (pts) => { let s = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], c = pts[(i + 1) % pts.length]; s += a[0] * c[1] - c[0] * a[1]; } return s / 2; };
  const ref = Math.sign(area([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]].map(P)));
  const light = (q) => {
    const a = q[0], b1 = q[1], c = q[2];
    const e1 = [(b1[0] - a[0]) * HZ, (b1[1] - a[1]) * HZ, b1[2] - a[2]], e2 = [(c[0] - a[0]) * HZ, (c[1] - a[1]) * HZ, c[2] - a[2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1; n = n.map((x) => x / len);
    const nx = ra * n[0] + rb * n[1], ny = rc * n[0] + rd * n[1];
    return clamp(0.5 + 0.6 * Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + n[2] * LIGHT[2]), 0.45, 1.12);
  };
  const body0 = document.createElement('canvas');
  body0.width = SPR_W * R; body0.height = SPR_H * R;
  const g = body0.getContext('2d');
  const fill = (pts, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]); g.closePath(); g.fill(); };
  const lerp2 = (a, c, t) => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
  const Q = (f, s, t) => lerp2(lerp2(f[0], f[1], s), lerp2(f[3], f[2], s), t);
  const colOf = (c) => (c === 'body' ? color : VCOL[c] || c);
  const ellipse = (cx, cw, ch, r, col, wOff = 0) => {
    const pts = [];
    for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2; pts.push(P([cx + Math.cos(a) * r / HZ, cw + wOff, ch + Math.sin(a) * r])); }
    fill(pts, col);
  };
  for (const p of orderParts(m.parts, vu, vw)) {
    if (p.wheel) {
      const wl = p.wheel;
      if (wl.bike) {
        for (const o of [-0.03, 0, 0.03]) ellipse(wl.u, 0, wl.r, wl.r, VCOL.tire, o * -vw);
        ellipse(wl.u, 0, wl.r, wl.r * 0.42, VCOL.hub, 0.035 * vw);
      } else {
        const near = wl.side * vw > 0;
        // Дальние колёса — чуть под кузовом: видна только нижняя часть
        const pw = near ? wl.w : wl.w - wl.side * 0.13;
        ellipse(wl.u, pw - wl.side * 0.03, wl.r, wl.r, VCOL.tire);
        ellipse(wl.u, pw, wl.r, wl.r, VCOL.tire);
        if (near) { ellipse(wl.u, wl.w + wl.side * 0.004, wl.r, wl.r * 0.52, VCOL.hub); ellipse(wl.u, wl.w + wl.side * 0.006, wl.r, wl.r * 0.18, '#5b6068'); }
      }
      continue;
    }
    const B = [[p.u0, p.w0, p.h0], [p.u1, p.w0, p.h0], [p.u1, p.w1, p.h0], [p.u0, p.w1, p.h0]];
    const T = [[p.tu0, p.tw0, p.h1], [p.tu1, p.tw0, p.h1], [p.tu1, p.tw1, p.h1], [p.tu0, p.tw1, p.h1]];
    const faces = { w0: [B[0], B[1], T[1], T[0]], u1: [B[1], B[2], T[2], T[1]], w1: [B[2], B[3], T[3], T[2]], u0: [B[3], B[0], T[0], T[3]], top: [T[0], T[1], T[2], T[3]] };
    const base = colOf(p.c);
    for (const name of ['w0', 'u1', 'w1', 'u0', 'top']) {
      const q = faces[name], pts = q.map(P);
      const a = area(pts);
      if (Math.abs(a) < 0.05 * R * R || Math.sign(a) !== ref) continue;
      const f = light(q);
      fill(pts, shade(base, f));
      if (R >= 2) { g.strokeStyle = shade(base, f * 0.8); g.lineWidth = 0.3 * R; g.lineJoin = 'round'; g.stroke(); }
      for (const d of p.dec) {
        if (d.f !== name && !(d.f === 'w' && (name === 'w0' || name === 'w1'))) continue;
        if (d.e) {
          const [cs, ct, rs, rt] = d.e, ring = [], hub = [];
          for (let i = 0; i < 18; i++) { const an = (i / 18) * Math.PI * 2; ring.push(Q(pts, cs + Math.cos(an) * rs, ct + Math.sin(an) * rt)); hub.push(Q(pts, cs + Math.cos(an) * rs * 0.45, ct + Math.sin(an) * rt * 0.45)); }
          fill(ring, shade(d.c, f)); fill(hub, shade(d.c2, f));
          continue;
        }
        const quad = [Q(pts, d.s[0], d.t[0]), Q(pts, d.s[1], d.t[0]), Q(pts, d.s[1], d.t[1]), Q(pts, d.s[0], d.t[1])];
        if (d.c === 'glass') {
          fill(quad, shade(VCOL.glass, clamp(f * 0.95, 0.5, 1.05)));
          // блик на стекле
          const sw = (d.s[1] - d.s[0]);
          fill([Q(pts, d.s[0] + sw * 0.18, d.t[1]), Q(pts, d.s[0] + sw * 0.34, d.t[1]), Q(pts, d.s[0] + sw * 0.2, d.t[0]), Q(pts, d.s[0] + sw * 0.04, d.t[0])], 'rgba(255,255,255,.35)');
        } else fill(quad, d.c.startsWith('#') ? shade(d.c, d.c === '#fff4b8' || d.c === '#d42a22' || d.c === '#e0322a' ? 1 : f) : d.c);
      }
    }
  }
  // Тёмный контур по силуэту — комикс-стиль, техника читается на любом фоне
  const sil = document.createElement('canvas');
  sil.width = body0.width; sil.height = body0.height;
  const sg = sil.getContext('2d');
  sg.drawImage(body0, 0, 0);
  sg.globalCompositeOperation = 'source-in';
  sg.fillStyle = 'rgba(22,20,26,.92)'; sg.fillRect(0, 0, sil.width, sil.height);
  spr = document.createElement('canvas');
  spr.width = body0.width; spr.height = body0.height;
  const og = spr.getContext('2d');
  const t = Math.max(1, Math.round(R / 2));
  for (const [ox, oy] of [[-t, 0], [t, 0], [0, -t], [0, t], [-t, -t], [t, -t], [-t, t], [t, t]]) og.drawImage(sil, ox, oy);
  og.drawImage(body0, 0, 0);
  SPR.set(key, spr);
  return spr;
}
/** d3 — новая графика: сама техника уже в 3D, здесь только седок и куда нажимать */
function drawVehicle(v, d3) {
  if (v.hidden) return;
  const x = v.x + v.ox, y = v.y + v.oy, z = v.z || 0, ax = v.dir === 'x';
  const body = bodyOf(v), m = vehModel(body);
  const p = iso(x, y);
  if (!d3) {
    const L = m.L + 0.08, W = (v.type === 'car' ? m.W : 0.16) + 0.08;
    if (!z || v.type !== 'car') shadowBox(x, y, ax ? L : W, ax ? W : L);
    const spr = vehSprite(body, v.color, ax ? 'x' : 'y', v.sgn || 1, RES);
    const sx = Math.round((p[0] - SPR_OX) * RES) / RES, sy = Math.round((p[1] - z - SPR_OY) * RES) / RES;
    b.drawImage(spr, sx, sy, SPR_W, SPR_H);
  }
  if (v.rider) {
    v.rider.pose = 'ride';
    v.rider.face = (ax ? 1 : -1) * (v.sgn || 1);
    v.rider.back = (v.sgn || 1) < 0;
    if (d3) setCtx(NULL_CTX);
    try { drawPerson(v.rider, p[0], p[1] - Math.round(m.seat - 2.5) - z); } finally { if (d3) setCtx(BUF_CTX); }
  }
  const h = v.type === 'car' ? Math.round(m.top) + 3 : 13;
  v.hit = [p[0] - 13, p[1] - h - z - 4, p[0] + 13, p[1] + 4];
  v.headY = p[1] - h - z;
  v.sx = p[0];
}
function drawPalm(o) {
  const [sx, sy] = iso(o.x, o.y);
  px(sx - 4, sy - 1, 9, 2, 'rgba(0,0,0,.2)');
  const hgt = o.h || 20;
  for (let i = 0; i < hgt; i++) px(sx + Math.round(Math.sin((i / hgt) * 1.3) * 3 * o.lean), sy - i, 2, 1, i % 3 ? '#8b5a2b' : '#73491f');
  const tx = sx + Math.round(Math.sin(1.3) * 3 * o.lean), ty = sy - hgt;
  const sway = Math.sin(S.rt * 1.3 + o.seed) * 0.12;
  for (let f = 0; f < 6; f++) {
    const a = (f / 6) * Math.PI * 2 + sway + o.seed;
    for (let j = 1; j < 9; j++) {
      const fx = tx + Math.cos(a) * j, fy = ty + Math.sin(a) * j * 0.45 + j * j * 0.07;
      px(fx, fy, 2, 1, j % 2 ? '#3f9b3a' : '#2f7d2c');
    }
  }
  px(tx - 1, ty + 1, 2, 2, '#6b4a1e'); px(tx + 1, ty + 2, 2, 2, '#5c3f19');
}
function drawTree(o) {
  const [sx, sy] = iso(o.x, o.y);
  px(sx - 5, sy - 1, 11, 2, 'rgba(0,0,0,.2)');
  px(sx, sy - 7, 2, 7, '#7a4f26');
  const r = 6;
  for (let y = -r; y <= r; y++) {
    const w = Math.round(Math.sqrt(r * r - y * y) * 1.2);
    px(sx + 1 - w, sy - 13 + y, w * 2, 1, y < -2 ? '#5cb84c' : y < 2 ? '#4aa23c' : '#3c8a31');
  }
}
function drawHouse(o) {
  const { x, y, c, roof } = o;
  shadowBox(x + 0.1, y + 0.1, 1.4, 1.4);
  isoBox(x, y, 1.3, 1.3, 12, c, shade(c, 0.9), shade(c, 0.76));
  const c1 = up(iso(x + 0.65, y - 0.65), 12), c2 = up(iso(x + 0.65, y + 0.65), 12), c3 = up(iso(x - 0.65, y + 0.65), 12);
  const apex = up(iso(x, y), 22);
  poly([c3, c2, apex], shade(roof, 1));
  poly([c1, c2, apex], shade(roof, 0.78));
  const d = iso(x, y + 0.65);
  px(d[0] - 1, d[1] - 6, 3, 5, '#5a3b22');
  const w1 = iso(x + 0.65, y - 0.2);
  px(w1[0] + 1, w1[1] - 9, 3, 3, (S.sim > 18 * 60 + 30 || S.sim < 6 * 60) ? '#ffe28a' : '#8fd0ea');
}
function drawUmbrella(o) {
  const [sx, sy] = iso(o.x, o.y);
  px(sx, sy - 14, 1, 14, '#e8e3d8');
  for (let r = 0; r < 5; r++) {
    const w = 3 + r * 2;
    for (let i = -w; i < w; i++) px(sx + i, sy - 19 + r, 1, 1, Math.floor((i + 20) / 3) % 2 ? o.c : '#fbfbf6');
  }
}
function drawTumble(o) {
  const [sx, sy] = iso(o.x, o.y);
  const bounce = Math.round(Math.abs(Math.sin(o.ph * 2.2)) * 4);
  const a0 = o.ph * 3;
  px(sx - 3, sy - 1, 7, 1, 'rgba(0,0,0,.18)');
  for (let i = 0; i < 14; i++) {
    const a = a0 + (i / 14) * Math.PI * 2;
    const r = 3.5 + (i % 3) * 0.6;
    px(sx + Math.cos(a) * r, sy - 5 - bounce + Math.sin(a) * r * 0.9, 1, 1, i % 2 ? '#a07a3e' : '#7d5c2a');
  }
  px(sx - 1, sy - 6 - bounce, 2, 2, '#8a6a33');
}

/* =====================================================================
 * Мир: стены, дверь, гараж, пляж, город, дороги
 * ===================================================================== */
const objs = [];
function addObj(o) { if (o.depth === undefined) o.depth = o.x + o.y; objs.push(o); return o; }

/* ---------- стены (каждый отрезок — свой объект, чтобы правильно перекрывать людей) ---------- */
const OFFICE = { L: '#f1e6cf', R: '#dccbad', cap: '#a8916b' };
const GARAGE_C = { L: '#cdd2d8', R: '#b0b6bd', cap: '#80868d' };
function wall(x0, y0, x1, y1, h, color, cap, depth, extra = {}) {
  return addObj({
    x: (x0 + x1) / 2, y: (y0 + y1) / 2, depth, h, color, cap, ...extra,
    k3: { t: 'wall', x0, y0, x1, y1, h, color, cap, window: Boolean(extra.window) },
    draw(o) {
      const p1 = iso(x0, y0), p2 = iso(x1, y1);
      poly([p1, p2, up(p2, o.h), up(p1, o.h)], o.color);
      poly([up(p1, o.h), up(p2, o.h), up(p2, o.h + 2), up(p1, o.h + 2)], o.cap);
      if (o.window) {
        const night = S.sim > 18 * 60 + 30 || S.sim < 6 * 60;
        const a = [lerp(p1[0], p2[0], 0.22), lerp(p1[1], p2[1], 0.22)], c = [lerp(p1[0], p2[0], 0.78), lerp(p1[1], p2[1], 0.78)];
        poly([up(a, 9), up(c, 9), up(c, o.h - 6), up(a, o.h - 6)], night ? '#ffe08a' : '#9fd3ea');
        poly([up(a, 9), up(c, 9), up(c, 10), up(a, 10)], o.cap);
      }
    }
  });
}
// офис (x 11–21) и финансы (x 22–28): задние стены высокие, передние — низкие (разрез, как в «домиках»)
for (let x = 11; x <= 28; x++) wall(x, 10, x + 1, 10, 30, OFFICE.L, OFFICE.cap, x + 10.45, { window: x === 18 });
for (let y = 10; y <= 15; y++) wall(11, y, 11, y + 1, 30, OFFICE.R, OFFICE.cap, 11 + y + 0.45, { window: y === 12 });
for (let x = 11; x <= 28; x++) if (x !== 16) wall(x, 16, x + 1, 16, 7, OFFICE.L, OFFICE.cap, x + 16.5);
for (let y = 10; y <= 15; y++) wall(29, y, 29, y + 1, 7, OFFICE.R, OFFICE.cap, 29 + y + 0.5);
// гараж
for (let x = 11; x <= 16; x++) wall(x, 20, x + 1, 20, 22, GARAGE_C.L, GARAGE_C.cap, x + 20.45, { window: x === 14 });
for (let y = 20; y <= 24; y++) wall(11, y, 11, y + 1, 22, GARAGE_C.R, GARAGE_C.cap, 11 + y + 0.45);
for (const x of [11, 15, 16]) wall(x, 25, x + 1, 25, 7, GARAGE_C.L, GARAGE_C.cap, x + 25.5);
for (const y of [20, 22, 23, 24]) wall(17, y, 17, y + 1, 7, GARAGE_C.R, GARAGE_C.cap, 17 + y + 0.5);

/* ---------- дверь офиса (стеклянная, раздвижная) ---------- */
const DOOR = { out: [16.5, 16.75], in: [16.5, 15.3], open: 0, hold: 0 };
addObj({
  x: 16.5, y: 16, depth: 32.5, k3: { t: 'door' },
  draw() {
    const p1 = iso(16, 16), p2 = iso(17, 16), mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const o = DOOR.open;
    const l2 = [lerp(mid[0], p1[0], o * 0.85), lerp(mid[1], p1[1], o * 0.85)];
    const r1 = [lerp(mid[0], p2[0], o * 0.85), lerp(mid[1], p2[1], o * 0.85)];
    b.globalAlpha = 0.7;
    poly([p1, l2, up(l2, 22), up(p1, 22)], '#a9dcef');
    poly([r1, p2, up(p2, 22), up(r1, 22)], '#a9dcef');
    b.globalAlpha = 1;
    poly([up(p1, 22), up(p2, 22), up(p2, 26), up(p1, 26)], OFFICE.cap);
    px(p1[0], p1[1] - 26, 2, 26, '#8d7a5a'); px(p2[0] - 2, p2[1] - 26, 2, 26, '#8d7a5a');
  }
});

/* ---------- серверная в дальнем углу офиса (x 11–12.8, y 10–12.1) ----------
 * Стены офиса — её задние стены; к залу — стеклянные стенки и дверь с табличкой «СЕРВЕРНАЯ» (SERVER), крыши нет.
 * Внутри: три стойки с огоньками, кабельный лоток, стол с монитором, кондиционер, ИБП. Первый админ работает здесь:
 * сидит за компьютером, время от времени подходит к стойке — нажимает пару кнопок или переключает кабель — и снова
 * садится. Дверь закрыта: открывается, когда кто-то проходит, и когда владелец или админ нажимает на неё —
 * тогда «город модулей» (части системы и связи). */
const SRV = { x0: 11, x1: 12.8, y0: 10, y1: 12.1, d0: 12.0, d1: 12.7, h: 22, open: 0, hold: 0, hit: null, sx: 0, headY: 0 };
const SRV_DOOR = [(SRV.d0 + SRV.d1) / 2, SRV.y1];        // середина двери
const SRV_RACKS = [11.4, 11.92, 12.44];                   // стойки у задней стены, лицом в комнату
const SRV_RACK = { y: 10.3, lx: 0.46, ly: 0.42, h: 24 };
const SRV_SEAT = [11.64, 11.55];                          // стул у стола: админ сидит лицом к монитору (спиной к нам)
const SRV_FRONT = 10.8;                                   // перед стойками: здесь админ нажимает кнопки
const srvText = () => trRu('СЕРВЕРНАЯ');
const inServerP = (p) => p[0] > SRV.x0 && p[0] < SRV.x1 && p[1] > SRV.y0 && p[1] < SRV.y1;
const inServer = (a) => inServerP([a.x, a.y]);
const srvHash = (a, b2, c) => { const v = Math.sin(a * 127.1 + b2 * 311.7 + c * 74.7) * 43758.5453; return v - Math.floor(v); };
function srvLine(p, q, color) { pline(b, p[0], p[1], q[0], q[1], color); }
// пол, стол, кондиционер, ИБП — до стоек и людей
addObj({ x: 11.9, y: 11, depth: 20.5, k3: { t: 'server', x0: SRV.x0, x1: SRV.x1, y0: SRV.y0, y1: SRV.y1, d0: SRV.d0, d1: SRV.d1, h: SRV.h, racks: SRV_RACKS, rack: SRV_RACK, text: srvText() }, draw() {
  const { x0, x1, y0, y1 } = SRV;
  // фальшпол: светлые плиты с сеткой
  poly([iso(x0, y0), iso(x1, y0), iso(x1, y1), iso(x0, y1)], '#c9ced5');
  b.globalAlpha = 0.45;
  for (let x = x0 + 0.6; x < x1; x += 0.6) srvLine(iso(x, y0), iso(x, y1), '#9aa3ad');
  for (let y = y0 + 0.6; y < y1; y += 0.6) srvLine(iso(x0, y), iso(x1, y), '#9aa3ad');
  b.globalAlpha = 1;
  // кабели по полу — от стоек к столу
  srvLine(up(iso(11.2, 10.55), 0.5), up(iso(11.35, 11.1), 0.5), '#2563eb');
  srvLine(up(iso(11.25, 10.55), 0.5), up(iso(11.42, 11.1), 0.5), '#eab308');
  // стол у левой стены: монитор смотрит в комнату
  isoBox(11.33, 11.55, 0.42, 0.85, 6, '#e5e7eb', '#cfd4da', '#b8bec6');
  isoBox(11.2, 11.55, 0.05, 0.36, 6, '#1f2329', '#181b20', '#262a31', 6);
  const s0 = iso(11.225, 11.4), s1 = iso(11.225, 11.7);
  poly([up(s0, 7), up(s1, 7), up(s1, 11.5), up(s0, 11.5)], Math.sin(S.rt * 1.3) > -0.6 ? '#38bdf8' : '#0ea5e9');
  for (let i = 0; i < 3; i++) srvLine(up(iso(11.226, 11.43), 8 + i * 1.2), up(iso(11.226, 11.43 + 0.12 + 0.08 * ((i + 1) % 3)), 8 + i * 1.2), '#e0f2fe');
  isoBox(11.45, 11.55, 0.12, 0.3, 0.5, '#374151', '#2b3038', '#22262c', 6);                  // клавиатура
  isoBox(11.74, 11.55, 0.28, 0.28, 3, '#3e4552', '#343a46', '#2b313b');                     // стул
  // кондиционер на левой стене и ИБП в углу у стекла
  isoBox(11.14, 11.15, 0.14, 0.62, 4, '#f8fafc', '#e2e8f0', '#cbd5e1', 24);
  srvLine(up(iso(11.215, 10.9), 24.8), up(iso(11.215, 11.4), 24.8), '#94a3b8');
  isoBox(12.55, 11.75, 0.28, 0.3, 7, '#374151', '#2b3038', '#1f2329');
  const u = iso(12.55, 11.9);
  px(u[0] - 3, u[1] - 5, 1, 1, Math.sin(S.rt * 2) > 0 ? '#4ade80' : '#166534');
} });
// стойки: огоньки мигают, сверху лоток с кабелями, спереди — патч-корды
SRV_RACKS.forEach((rx, ri) => addObj({ x: rx, y: SRV_RACK.y, k3: null, draw() {
  const { y, lx, ly, h } = SRV_RACK;
  isoBox(rx, y, lx, ly, h, '#2b3038', '#1a1e24', '#23282f');
  const fy = y + ly / 2 + 0.005, a = iso(rx - lx / 2 + 0.04, fy), c = iso(rx + lx / 2 - 0.04, fy);
  const at = (u, z) => up([lerp(a[0], c[0], u), lerp(a[1], c[1], u)], z);
  const tick = Math.floor(S.rt * 4);
  for (let row = 0; row < 6; row++) {
    const z = 3 + row * 3.3;
    srvLine(at(0, z - 1), at(1, z - 1), '#2f353e');                                              // юниты
    for (let k = 0; k < 4; k++) {
      const v = srvHash(ri * 7 + row, k, tick + (row + k) % 3);
      const p = at(0.12 + k * 0.22, z);
      px(p[0], p[1], 1, 1, v < 0.18 ? '#1f2937' : v < 0.85 ? '#4ade80' : '#fbbf24');
    }
  }
  // патч-корды: петли сверху вниз
  ['#3b82f6', '#facc15', '#ef4444', '#22c55e'].forEach((col, k) => {
    const u = 0.15 + k * 0.23, p = at(u, 21), q = at(u + 0.05, 15);
    srvLine(p, q, col);
  });
  // лоток над стойкой с жгутом кабелей
  isoBox(rx, y, lx + 0.06, 0.22, 1, '#9ca3af', '#7c838c', '#6b7280', h + 3);
  srvLine(up(iso(rx - lx / 2, y), h + 4.2), up(iso(rx + lx / 2 + 0.03, y), h + 4.2), '#2563eb');
  srvLine(up(iso(rx - lx / 2, y + 0.06), h + 4.2), up(iso(rx + lx / 2 + 0.03, y + 0.06), h + 4.2), '#f59e0b');
  for (const col of ['#2563eb', '#f59e0b']) { const p = up(iso(rx + (col === '#2563eb' ? -0.1 : 0.1), y), h + 3); px(p[0], p[1], 1, 3, col); }
} }));
// кабель в руках у админа: от стойки к рукам (когда он переключает кабель)
addObj({ x: 11.92, y: SRV_FRONT - 0.2, k3: null, draw() {
  const a = srvAdmin();
  if (!a || a.moving || a.pose !== 'cable' || !inServer(a)) return;
  const p = up(iso(a.x + 0.05, SRV_RACK.y + SRV_RACK.ly / 2), 15);
  const q = up(iso(a.x + 0.1, a.y - 0.05), 13 + (Math.sin(S.gt * 5 + a.seed) > 0 ? 1 : 0));
  srvLine(p, [(p[0] + q[0]) / 2, Math.max(p[1], q[1]) + 3], '#facc15');
  srvLine([(p[0] + q[0]) / 2, Math.max(p[1], q[1]) + 3], q, '#facc15');
} });
// стеклянная стенка: стойки, рама сверху и снизу, стекло с бликом
function srvGlass(p0, p1, h) {
  const a = iso(p0[0], p0[1]), c = iso(p1[0], p1[1]);
  b.globalAlpha = 0.2; poly([a, c, up(c, h), up(a, h)], '#bfe6f5'); b.globalAlpha = 0.35;
  const m0 = [lerp(a[0], c[0], 0.25), lerp(a[1], c[1], 0.25)], m1 = [lerp(a[0], c[0], 0.4), lerp(a[1], c[1], 0.4)];
  poly([up(m0, h * 0.35), up(m1, h * 0.75), up(m1, h * 0.85), up(m0, h * 0.45)], '#ffffff');
  b.globalAlpha = 1;
  poly([a, c, up(c, 1.5), up(a, 1.5)], '#6b7280');
  poly([up(a, h), up(c, h), up(c, h + 1.5), up(a, h + 1.5)], '#6b7280');
  px(a[0] - 0.5, a[1] - h, 1, h, '#4b5563'); px(c[0] - 0.5, c[1] - h, 1, h, '#4b5563');
}
addObj({ x: 11.5, y: SRV.y1, depth: 23.6, k3: null, draw() { srvGlass([SRV.x0, SRV.y1], [SRV.d0, SRV.y1], SRV.h); } });
addObj({ x: SRV.x1, y: 10.5, depth: 23.3, k3: null, draw() { srvGlass([SRV.x1, SRV.y0], [SRV.x1, 11.05], SRV.h); } });
addObj({ x: SRV.x1, y: 11.6, depth: 24.4, k3: null, draw() { srvGlass([SRV.x1, 11.05], [SRV.x1, SRV.y1], SRV.h); } });
// дверь: закрыта; открывается наружу, в зал. Над ней — табличка
addObj({
  x: SRV_DOOR[0], y: SRV.y1, depth: 24.45, k3: null, hit2d: true,
  draw() {
    const y = SRV.y1, H2 = 19, a = iso(SRV.d0, y), c = iso(SRV.d1, y), e = iso(SRV.x1, y);
    srvGlass([SRV.d1, y], [SRV.x1, y], SRV.h);
    // фрамуга над дверью и косяки
    b.globalAlpha = 0.2; poly([up(a, H2), up(c, H2), up(c, SRV.h), up(a, SRV.h)], '#bfe6f5'); b.globalAlpha = 1;
    poly([up(a, SRV.h), up(c, SRV.h), up(c, SRV.h + 1.5), up(a, SRV.h + 1.5)], '#6b7280');
    poly([up(a, H2), up(c, H2), up(c, H2 + 1), up(a, H2 + 1)], '#4b5563');
    px(a[0] - 1, a[1] - H2, 2, H2, '#4b5563'); px(c[0] - 1, c[1] - H2, 2, H2, '#4b5563');
    // полотно: петли слева, открывается в зал
    const ang = SRV.open * 1.35, L = SRV.d1 - SRV.d0 - 0.04;
    const h0 = iso(SRV.d0 + 0.02, y + 0.01), h1 = iso(SRV.d0 + 0.02 + L * Math.cos(ang), y + 0.01 + L * Math.sin(ang));
    // стеклянное полотно в раме (сквозь него видно админа за компьютером)
    b.globalAlpha = 0.28; poly([h0, h1, up(h1, H2 - 0.5), up(h0, H2 - 0.5)], '#bfe6f5'); b.globalAlpha = 1;
    poly([h0, h1, up(h1, 2.5), up(h0, 2.5)], '#4b5563');
    poly([up(h0, H2 - 1.5), up(h1, H2 - 1.5), up(h1, H2 - 0.5), up(h0, H2 - 0.5)], '#4b5563');
    px(h0[0] - 0.5, h0[1] - H2 + 0.5, 1, H2 - 0.5, '#4b5563'); px(h1[0] - 0.5, h1[1] - H2 + 0.5, 1, H2 - 0.5, '#4b5563');
    const hd = [lerp(h0[0], h1[0], 0.85), lerp(h0[1], h1[1], 0.85)];
    px(hd[0], hd[1] - 11, 1, 5, '#e5e7eb');                                                      // ручка
    // табличка над дверью — на раме
    const mid = iso(SRV_DOOR[0], y), text = srvText();
    b.font = 'bold 5px sans-serif';
    const w = Math.ceil(b.measureText(text).width) + 5;
    const x0 = Math.round(mid[0] - w / 2), y0 = Math.round(mid[1] - SRV.h - 8);
    px(x0, y0, w, 7, '#1d4ed8');
    b.fillStyle = '#fff'; b.textAlign = 'center';
    b.fillText(text, mid[0], y0 + 5.5);
    b.textAlign = 'left';
    SRV.sx = mid[0]; SRV.headY = y0 - 2;
    SRV.hit = [Math.min(a[0], x0) - 2, y0 - 2, Math.max(e[0], x0 + w) + 2, Math.max(a[1], c[1]) + 2];
  }
});

/* ---------- вывеска сервиса ---------- */
function sign(x, y, depth, text, bg, fg, h) {
  return addObj({
    x, y, depth, k3: { t: 'sign', x, y, text, bg, fg, h },
    draw() {
      const [sx, sy] = iso(x, y);
      b.font = '8px "Press Start 2P", monospace';
      const w = Math.ceil(b.measureText(text).width) + 8;
      px(sx - w / 2 + 2, sy - h + 2, w, 13, 'rgba(0,0,0,.25)');
      px(sx - w / 2, sy - h, w, 13, bg);
      b.fillStyle = fg; b.fillText(text, Math.round(sx - w / 2 + 4), Math.round(sy - h + 10));
      px(sx - w / 2 + 6, sy - h + 13, 1, 6, '#555'); px(sx + w / 2 - 7, sy - h + 13, 1, 6, '#555');
    }
  });
}
sign(14, 20, 36.6, trRu('СЕРВИС'), '#3a2a1d', '#ffb26b', 40);

/* ---------- мебель и предметы ---------- */
function box(x, y, lx, ly, h, c, z = 0, depth) {
  return addObj({ x, y, depth, k3: { t: 'box', x, y, lx, ly, h, c, z }, draw() { isoBox(x, y, lx, ly, h, c, shade(c, 0.84), shade(c, 0.7), z); } });
}
// Столы у задней стены: за столом — место сотрудника, перед ним — стул клиента
const DESK_X = [13.9, 16.1, 18.3];
const DESK_VIA = [13.2, 15.0, 17.2];   // слева от первого стола — проход вдоль стекла серверной
const DESKS = {};
function desk(id, x, y) {
  DESKS[id] = { x, y, on: false };
  addObj({
    x, y, k3: { t: 'desk', id, x, y },
    draw() {
      isoBox(x, y, 0.9, 0.45, 6, '#c58d55', '#a87442', '#8e6136');
      isoBox(x, y - 0.12, 0.34, 0.07, 6, '#2b2f36', '#24282e', '#1d2126', 6);
      const p = iso(x + 0.17, y - 0.12);
      if (DESKS[id].on) px(p[0] - 1, p[1] - 12, 1, 4, Math.sin(S.rt * 7) > -0.3 ? '#8fe1ff' : '#5fb7d6');
      const q2 = iso(x - 0.3, y + 0.05);
      px(q2[0], q2[1] - 8, 3, 2, '#fbfbf6');
    }
  });
}
DESK_X.forEach((x, i) => { desk(`d${i + 1}`, x, 11.3); box(x, 12.15, 0.32, 0.3, 3, '#3e4552').k3 = { t: 'chair', x, y: 12.15 }; });
desk('fd', 24.4, 13.0);
box(21.6, 10.45, 0.5, 0.3, 13, '#8a6a46').k3 = { t: 'cabinet', x: 21.6, y: 10.45 };   // шкаф с документами
box(22.05, 11.95, 0.2, 3.9, 8, '#efe7d6').k3 = { t: 'partition', x: 22.05, y: 11.95, ly: 3.9 };   // стойка финансов
addObj({ x: 11.75, y: 13.6, depth: 24.8, k3: { t: 'sofa', x: 11.8, y: 13.6 }, draw() {   // диван для клиентов (рисуется под теми, кто сидит)
  isoBox(11.8, 13.6, 0.5, 1.5, 4, '#c0563d', '#a8472f', '#8f3c28');
  isoBox(11.5, 13.6, 0.14, 1.5, 9, '#c0563d', '#a8472f', '#8f3c28');
} });
// Робот у входа (Консультант ①) и другие ИИ-сотрудники — роботы, см. «ИИ-сотрудники: роботы» ниже
for (const [x, y] of [[11.4, 15.4]]) addObj({ x, y, k3: { t: 'plant', x, y }, draw() {
  isoBox(x, y, 0.22, 0.22, 4, '#b5651d', '#9c561a', '#844816');
  const [sx, sy] = iso(x, y);
  for (let i = 0; i < 9; i++) px(sx - 4 + (i % 3) * 3, sy - 12 + Math.floor(i / 3) * 2 - (i % 2), 3, 2, i % 2 ? '#3f9b3a' : '#2f7d2c');
} });
// в шоуруме техники-украшений нет: в игре только настоящая техника из «Парка» (не путает при инвентаризации)

// Финансы: два больших сейфа с монетами и суммой над ними
const SAFES_OBJ = {};
const SAFES = {
  op: { x: 23.4, y: 11.0, title: trRu('Касса: приход сегодня'), note: trRu('Наличные, полученные сегодня (аренда, доплаты) — из «Финансов».') },
  dep: { x: 25.5, y: 11.0, title: trRu('Залоговая касса'), note: trRu('Залоги клиентов на руках сейчас — из «Финансов».') }
};
for (const id of ['op', 'dep']) {
  const s = SAFES[id];
  SAFES_OBJ[id] = addObj({
    x: s.x, y: s.y, kind: 'safe', id, k3: { t: 'safe', id, x: s.x, y: s.y }, hit2d: true,
    draw(o) {
      isoBox(s.x, s.y, 0.93, 0.75, 21, '#6b7480', '#5a626d', '#4b525c');
      const f = iso(s.x, s.y + 0.375);
      px(f[0] - 8, f[1] - 18, 16, 12, '#7d8792'); px(f[0] - 2, f[1] - 15, 4, 4, '#e3e7ec'); px(f[0] - 1, f[1] - 14, 2, 2, '#9aa3ad'); px(f[0] + 4, f[1] - 12, 3, 1, '#3a3f45');
      const t = up(iso(s.x, s.y), 21);
      const amount = S.safes[id] || 0;
      const n = amount > 0 ? clamp(Math.round(amount / 8000), 1, 14) : 0;
      for (let i = 0; i < n; i++) {
        px(t[0] - 9, t[1] - 3 - i * 2, 7, 2, i % 2 ? '#d9a92b' : '#f2c94c');
        if (i < n - 3) px(t[0] + 2, t[1] - 2 - i * 2, 7, 2, i % 2 ? '#f2c94c' : '#d9a92b');
      }
      o.hit = [t[0] - 16, t[1] - 8 - 2 * n, t[0] + 16, f[1] + 2];
      o.headY = t[1] - 6 - 2 * n;
      o.sx = t[0];
    }
  });
}
// Экран на стене финансовой комнаты: прибыль за сегодня и за месяц (цифры — подписью рядом, ⚠ — если не было сверки)
const TV = { x0: 26.25, x1: 28.55, hit: null, sx: 0, headY: 0 };
addObj({
  x: 27.4, y: 10, depth: 38.6, k3: { t: 'tv', x0: TV.x0, x1: TV.x1 }, hit2d: true,
  draw() {
    const p1 = iso(TV.x0, 10), p2 = iso(TV.x1, 10);
    poly([up(p1, 9), up(p2, 9), up(p2, 25), up(p1, 25)], '#1c1f24');
    poly([up(p1, 10.5), up(p2, 10.5), up(p2, 23.5), up(p1, 23.5)], '#0f2f45');
    // мини-график на экране: столбики прибыли по дням (последние 10)
    const days = (finInfo && finInfo.profit && finInfo.profit.days) || [];
    const last = days.slice(-10);
    const max = Math.max(1, ...last.map((d) => Math.abs(d.profit)));
    last.forEach((d, k) => {
      const u = (k + 0.6) / 10.5;
      const bx = lerp(p1[0], p2[0], u), by = lerp(p1[1], p2[1], u);
      const h = Math.max(1, Math.round((Math.abs(d.profit) / max) * 9));
      px(bx, by - 12 - h, 2, h, d.profit >= 0 ? '#4ee07a' : '#ff6b5e');
    });
    if (!last.length) { const m = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2]; px(m[0] - 4, m[1] - 18, 8, 2, Math.sin(S.rt * 3) > 0 ? '#4ee07a' : '#2f8f55'); }
    const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    TV.sx = mid[0]; TV.headY = mid[1] - 27;
    TV.hit = [Math.min(p1[0], p2[0]) - 2, Math.min(p1[1], p2[1]) - 27, Math.max(p1[0], p2[0]) + 2, Math.max(p1[1], p2[1]) - 7];
  }
});

// Табло посетителей сайта над входом: сколько сейчас на сайте (наведите — откуда)
const COUNTER = { n: 0, sources: [], hit: null };
addObj({
  x: 16.5, y: 16, depth: 32.6, k3: { t: 'counter', x: 16.5, y: 16 }, hit2d: true,
  draw() {
    const p = iso(16.5, 16);
    const text = String(COUNTER.n);
    b.font = '8px "Press Start 2P", monospace';
    const w = Math.max(30, Math.ceil(b.measureText(text).width) + 20);
    const x0 = Math.round(p[0] - w / 2), y0 = Math.round(p[1] - 48);
    px(x0 + 2, y0 + 2, w, 13, 'rgba(0,0,0,.3)');
    px(x0, y0, w, 13, '#10202e'); px(x0, y0, w, 1, '#3d5a73');
    // человечек
    px(x0 + 4, y0 + 3, 3, 3, '#7dff9b'); px(x0 + 3, y0 + 7, 5, 4, '#7dff9b');
    b.fillStyle = COUNTER.n ? '#7dff9b' : '#4f6b5a';
    b.fillText(text, x0 + 12, y0 + 11);
    px(p[0] - 1, y0 + 13, 2, 6, '#555');
    COUNTER.hit = [x0 - 2, y0 - 2, x0 + w + 2, y0 + 16];
    COUNTER.sx = p[0]; COUNTER.headY = y0;
  }
});

// гараж: подъёмник, стеллаж, шины, ящик
const LIFT = { x: 13.4, y: 21.7, v: null, h: 0, target: 0 };
box(12.75, 21.2, 0.12, 0.12, 20, '#d4a72c'); box(14.05, 21.2, 0.12, 0.12, 20, '#d4a72c');
addObj({ x: LIFT.x, y: LIFT.y - 0.01, k3: { t: 'lift', x: LIFT.x, y: LIFT.y }, draw() { isoBox(LIFT.x, LIFT.y, 1.1, 0.62, 2, '#cfa22a', '#b38b22', '#99761c', LIFT.h); } });
addObj({ x: 11.25, y: 21.6, k3: { t: 'shelf', x: 11.25, y: 21.6 }, draw() {
  isoBox(11.25, 21.6, 0.15, 1.6, 16, '#7c5a3a', '#6a4c31', '#5a4029');
  const p = iso(11.33, 21.2);
  const cols = ['#e74c3c', '#3498db', '#f1c40f', '#bdc3c7', '#2ecc71'];
  for (let i = 0; i < 5; i++) px(p[0] + i * 3, p[1] - 12 + i, 2, 4, cols[i]);
} });
box(16.3, 24.45, 0.35, 0.35, 6, '#262629').k3 = { t: 'tires', x: 16.3, y: 24.45 }; box(16.3, 24.45, 0.35, 0.35, 3, '#38383c', 6).k3 = null;
box(16.25, 20.6, 0.4, 0.25, 5, '#c0392b');
/* ---------- кофе и курилка у боковой двери сервиса (снаружи, у восточной стены) ----------
 * Кофейный аппарат, урна-пепельница, скамейка. Сюда иногда выходят админ, механик и менеджер — это просто жизнь
 * на карте, не факт из портала: статус в «Команде» не меняется, любое настоящее дело зовёт их обратно. */
const CHILL = {
  machine: [17.22, 22.35], use: [17.6, 22.36], urn: [17.3, 22.95], bench: [17.21, 23.6],
  spots: [[17.55, 22.55], [18.25, 22.6], [17.6, 23.35]], mid: [17.8, 22.83], brew: 0, busyTill: 0
};
addObj({ x: CHILL.machine[0], y: CHILL.machine[1], k3: { t: 'chill', machine: CHILL.machine, urn: CHILL.urn, bench: CHILL.bench }, draw() {
  const [x, y] = CHILL.machine, brewing = S.gt < CHILL.brew;
  isoBox(x, y, 0.26, 0.4, 15, '#3a3f47', '#2b2f36', '#23272e');
  // лицевая сторона смотрит на восток (+x): фирменная полоса, экранчик, ниша с подставкой для стакана
  const at = (v, z) => up(iso(x + 0.133, y - 0.2 + v * 0.4), z);
  const face = (v0, v1, z0, z1, c) => poly([at(v0, z0), at(v1, z0), at(v1, z1), at(v0, z1)], c);
  face(0.08, 0.92, 12.6, 14, '#f97316');
  face(0.2, 0.55, 9.4, 11.4, brewing ? '#fde68a' : '#7dd3fc');
  const led = at(0.75, 10.4);
  px(led[0], led[1], 1, 1, brewing ? '#f97316' : '#4ade80');
  face(0.25, 0.75, 2.4, 7.6, '#111318');
  face(0.28, 0.72, 2.4, 3, '#9ca3af');
  if (brewing) { const c = at(0.5, 3); px(c[0] - 1, c[1] - 2, 2, 2, '#f4f1ea'); }
} });
addObj({ x: CHILL.urn[0], y: CHILL.urn[1], k3: null, draw() {
  const [x, y] = CHILL.urn;
  isoBox(x, y, 0.13, 0.13, 9, '#c3c8cf', '#9aa1a9', '#7d838c');
  const t = up(iso(x, y), 9);
  px(t[0] - 1, t[1] - 1, 3, 1, '#57534e');
} });
addObj({ x: CHILL.bench[0], y: CHILL.bench[1], k3: null, draw() {
  const [x, y] = CHILL.bench;
  for (const dy of [-0.33, 0.33]) isoBox(x, y + dy, 0.18, 0.06, 4, '#4b5563', '#374151', '#1f2937');
  isoBox(x, y, 0.22, 0.8, 1, '#c08a4a', '#a8743a', '#8f622f', 4);
} });
// гаражные ворота: балка над проёмом
addObj({ x: 13.5, y: 25, depth: 38.6, k3: { t: 'beam' }, draw() {
  const p1 = iso(12, 25), p2 = iso(15, 25);
  poly([up(p1, 18), up(p2, 18), up(p2, 22), up(p1, 22)], GARAGE_C.cap);
  px(p1[0], p1[1] - 22, 2, 22, '#80868d'); px(p2[0] - 2, p2[1] - 22, 2, 22, '#80868d');
} });
// будка выдачи у въезда
addObj({ x: 31.45, y: 20.1, k3: { t: 'booth', x: 31.45, y: 20.1 }, draw() {
  isoBox(31.45, 20.1, 0.6, 0.45, 9, '#f4efe4', '#ddd6c6', '#c7c0b0');
  isoBox(31.45, 20.1, 0.8, 0.62, 2, '#e74c3c', '#c0392b', '#a93226', 12);
} });

/* ---------- дороги: граф ---------- */
// Кольцо вокруг территории компании (общественная дорога), ворота к проездам стоянок (R1–R6), к сервису — от узла G на южной стороне
// и город вокруг: кольца и улицы. Тупиков в море нет — техника всегда на виду.
const RN = {
  A: [8.5, 7.5], N: [22.5, 7.5], B: [32.5, 7.5], R1: [32.5, 18.9], R2: [32.5, 22.95], E: [32.5, 24.5], R3: [32.5, 25.85], R4: [32.5, 28.55],
  R5: [32.5, 31.25], R6: [32.5, 33.95], C: [32.5, 36.5], K: [26.5, 36.5], G: [17.5, 36.5], S: [14.5, 36.5], D: [8.5, 36.5], Wn: [8.5, 19.5],
  N3: [22.5, 3.5], NW3: [14.5, 3.5], NE3: [40.5, 3.5], B2: [40.5, 7.5], B3: [50.5, 7.5], E2: [40.5, 24.5], E3: [50.5, 24.5], BX: [58.5, 24.5],
  C2: [40.5, 36.5], W3n: [3.5, 13.5], W3: [3.5, 19.5], W40: [3.5, 40.5], S4: [14.5, 40.5], M40: [26.5, 40.5], E40: [40.5, 40.5], F40: [50.5, 40.5],
  S5: [14.5, 50.5], M50: [26.5, 50.5], E50: [40.5, 50.5], F50: [50.5, 50.5]
};
const RE = {
  A: ['N', 'Wn'], N: ['A', 'B', 'N3'], B: ['N', 'R1', 'B2'], R1: ['B', 'R2'], R2: ['R1', 'E'], E: ['R2', 'R3', 'E2'], R3: ['E', 'R4'], R4: ['R3', 'R5'],
  R5: ['R4', 'R6'], R6: ['R5', 'C'], C: ['R6', 'K', 'C2'], K: ['C', 'G', 'M40'], G: ['K', 'S'], S: ['G', 'D', 'S4'], D: ['S', 'Wn'], Wn: ['D', 'A', 'W3'],
  N3: ['N', 'NW3', 'NE3'], NW3: ['N3'], NE3: ['N3', 'B2'], B2: ['B', 'NE3', 'B3', 'E2'], B3: ['B2', 'E3'], E2: ['E', 'B2', 'E3', 'C2'], E3: ['E2', 'B3', 'BX', 'F40'],
  BX: ['E3'], C2: ['C', 'E2', 'E40'], W3n: ['W3'], W3: ['W3n', 'Wn', 'W40'], W40: ['W3', 'S4'], S4: ['S', 'W40', 'M40', 'S5'], M40: ['K', 'S4', 'E40', 'M50'],
  E40: ['C2', 'M40', 'F40', 'E50'], F40: ['E3', 'E40', 'F50'], S5: ['S4', 'M50'], M50: ['M40', 'S5', 'E50'], E50: ['E40', 'M50', 'F50'], F50: ['F40', 'E50']
};
function bfs(graph, from, to) {
  if (from === to) return [from];
  const prev = { [from]: null }, q = [from];
  while (q.length) {
    const n = q.shift();
    for (const m of graph[n]) if (!(m in prev)) { prev[m] = n; if (m === to) { const out = [m]; let c = n; while (c) { out.unshift(c); c = prev[c]; } return out; } q.push(m); }
  }
  return [from];
}
const EDGES = [];
for (const [a, list] of Object.entries(RE)) for (const c of list) if (a < c) EDGES.push([a, c]);
// катается по кольцу и улицам; на территорию компании заезжает только по делу (через свои ворота)
const CRUISE_EDGES = EDGES;

/* ---------- город: дома вдоль улиц (у каждого — место для машины) и природа ---------- */
const inYard = (x, y) => x > 7.2 && x < 33.8 && y > 6.2 && y < 37.8;
const palmAt = (x, y, h, lean, seed) => addObj({ x, y, h, lean, seed, k3: { t: 'palm', x, y, h, lean, seed }, draw: drawPalm });
const HOUSES = [];
(function town() {
  const ROOF = ['#c0392b', '#d35400', '#16a085', '#2c3e50', '#8e44ad', '#b9770e'];
  const WALLS = ['#f6f1e7', '#fdebd0', '#e8f6f3', '#fef9e7', '#f2f3f4', '#fadbd8'];
  const grassAround = (x, y) => {
    for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) if (tAt(Math.floor(x + k * 0.7), Math.floor(y + j * 0.7)) !== T.GRASS) return false;
    return true;
  };
  let i = 0;
  for (const [a, c] of EDGES) {
    const A = RN[a], C = RN[c];
    const L = dist(A, C);
    if (L < 3) continue;
    const ux = (C[0] - A[0]) / L, uy = (C[1] - A[1]) / L, nx = -uy, ny = ux;
    for (let s = 1.8; s < L - 1.4; s += 2.8) {
      for (const side of [1, -1]) {
        const rx = A[0] + ux * s, ry = A[1] + uy * s;
        const hx = rx + nx * side * 2.0, hy = ry + ny * side * 2.0;
        if (inYard(hx, hy) || !grassAround(hx, hy) || HOUSES.some((h) => Math.hypot(h.x - hx, h.y - hy) < 2.4)) continue;
        const spot = [rx + nx * side * 0.95, ry + ny * side * 0.95];
        if (tAt(Math.floor(spot[0]), Math.floor(spot[1])) !== T.GRASS) continue;
        HOUSES.push({ x: hx, y: hy, c: WALLS[i % WALLS.length], roof: ROOF[i++ % ROOF.length], edge: [a, c], road: [rx, ry], spot, dir: Math.abs(ux) > Math.abs(uy) ? 'x' : 'y', v: null, owner: null });
      }
    }
  }
  for (const h of HOUSES) addObj({ x: h.x, y: h.y, c: h.c, roof: h.roof, k3: { t: 'house', x: h.x, y: h.y, c: h.c, roof: h.roof }, draw: drawHouse });
  const nearRoad = (x, y) => { for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) if (tAt(Math.floor(x) + k, Math.floor(y) + j) === T.ROAD) return true; return false; };
  for (let y = 1; y < MH - 1; y += 2.2) for (let x = 1; x < MW - 1; x += 2.2) {
    const jx = x + hash(Math.round(x * 10), Math.round(y * 10)) * 1.3, jy = y + hash(Math.round(y * 10), Math.round(x * 10)) * 1.3;
    const t = tAt(Math.floor(jx), Math.floor(jy));
    if (inYard(jx, jy) || nearRoad(jx, jy) || HOUSES.some((h) => Math.hypot(h.x - jx, h.y - jy) < 1.6)) continue;
    const r = hash(Math.round(jx * 7), Math.round(jy * 5));
    if (t === T.SAND && jx > 57 && r < 0.3) palmAt(jx, jy, 17 + Math.floor(r * 30), r > 0.15 ? 1 : -1, r * 9);
    else if (t === T.GRASS && r < 0.22) addObj({ x: jx, y: jy, k3: { t: 'tree', x: jx, y: jy }, draw: drawTree });
    else if (t === T.GRASS && r < 0.36) palmAt(jx, jy, 16 + Math.floor(r * 20), r > 0.3 ? -1 : 1, r * 9);
  }
  for (const [x, y] of [[30.5, 10.2], [30.7, 12.9], [30.4, 15.0], [9.8, 23.4], [9.6, 26.8], [9.8, 29.8], [10.2, 32.4], [12.9, 33.5], [15.3, 32.2], [10.6, 34.9], [14.2, 35.0]]) {
    palmAt(x, y, 17 + Math.floor(hash(x * 7, y) * 8), hash(y, x) > 0.5 ? 1 : -1, x);
  }
})();

// пляж на восточном берегу: зонтики, шезлонги, места для купания
const BEACH = [];
for (const [x, y, c] of [[60.5, 12.8, '#e74c3c'], [61.0, 16.4, '#2e86de'], [60.6, 20.6, '#f39c12'], [61.2, 28.2, '#16a085'], [60.8, 32.4, '#8e44ad'], [61.0, 36.6, '#e67e22']]) {
  addObj({ x, y, k3: { t: 'umbrella', x, y, c }, draw() { drawUmbrella({ x, y, c }); } });
  box(x - 0.6, y + 0.4, 0.75, 0.3, 2, '#f3efe6');
  BEACH.push({ p: [x - 0.6, y + 0.35], kind: 'lie', who: null });
}
for (const p of [[66.3, 17.5], [66.6, 22.5], [66.4, 28.5], [66.1, 33.5]]) BEACH.push({ p, kind: 'swim', who: null });

/* ---------- пешеходные точки ---------- */
const WN = {
  DO: [16.5, 16.75], CW: [10.3, 18.4], CE: [17.8, 16.9], GS: [17.75, 21.3], LW: [18.5, 18.9], CWl: [18.5, 22.95], DWW: [17.8, 23.6], CF: [17.72, 22.4],
  GAS: [17.5, 25.6], GA: [13.5, 25.6], S1: [31.35, 18.9], BK: [31.4, 21.0], S2: [31.35, 23.4], GT: [31.35, 24.5], MK: [31.4, 26.5],
  BL1: [31.35, 25.85], BL2: [31.35, 28.55], BL3: [31.35, 31.25], BL4: [31.35, 33.95],
  BW1: [18.35, 25.85], BW2: [18.35, 28.55], BW3: [18.35, 31.25], BW4: [18.35, 33.95], RX: [33.6, 24.5], BE: [58.9, 24.5]
};
const WE = {
  DO: ['CW', 'CE'], CW: ['DO'], CE: ['DO', 'GS', 'LW'], GS: ['CE', 'LW', 'CWl', 'DWW', 'CF'], LW: ['CE', 'GS', 'S1'], CWl: ['GS', 'DWW', 'S2'],
  DWW: ['GS', 'CWl', 'GAS', 'BW1', 'CF'], CF: ['GS', 'DWW'], GAS: ['DWW', 'GA', 'BW1'], GA: ['GAS'], S1: ['LW', 'BK'], BK: ['S1', 'S2'], S2: ['BK', 'CWl', 'GT'],
  GT: ['S2', 'MK', 'RX', 'BL1'], MK: ['GT', 'BL1'], BL1: ['GT', 'MK', 'BL2', 'BW1'], BL2: ['BL1', 'BL3', 'BW2'], BL3: ['BL2', 'BL4', 'BW3'], BL4: ['BL3', 'BW4'],
  BW1: ['DWW', 'GAS', 'BL1', 'BW2'], BW2: ['BW1', 'BL2', 'BW3'], BW3: ['BW2', 'BL3', 'BW4'], BW4: ['BW3', 'BL4'],
  RX: ['GT', 'BE'], BE: ['RX']
};
const zoneOf = (p) => (p[0] >= 11 && p[0] < 29 && p[1] >= 10 && p[1] < 16 ? 'office'
  : p[0] >= 11 && p[0] < 17 && p[1] >= 20 && p[1] < 25 ? 'garage'
    : p[0] >= 58.5 ? 'beach' : 'out');
function nearestWN(p) {
  let best = 'DO', bd = Infinity;
  for (const [k, q] of Object.entries(WN)) { const d = dist(p, q); if (d < bd) { bd = d; best = k; } }
  return best;
}

function deskGap(x) {
  let best = DESK_VIA[0];
  for (const v of [...DESK_VIA, 19.2]) if (Math.abs(v - x) < Math.abs(best - x)) best = v;
  return best;
}
// Внутри офиса ходим через проход (y = 12.65), а не сквозь столы и стойку
function officeToAisle(p) {
  const pts = [];
  // из серверной — через её дверь прямо в проход
  if (inServerP(p)) return [[SRV_DOOR[0], 11.75], [SRV_DOOR[0], 12.65]];
  if (p[0] > 21.9) { if (p[1] < 14.2) pts.push([23.0, p[1]]); pts.push([22.8, 14.75], [21.6, 15.1]); }
  else if (p[1] < 11.15) { const x = deskGap(p[0]); pts.push([x, 10.95], [x, 12.65]); }
  else if (p[1] < 12.4) pts.push([p[0] + 0.6 > 21.4 ? p[0] - 0.6 : p[0] + 0.6, 12.65]);
  return pts;
}
function officeOut(from) { return [...officeToAisle(from), DOOR.in.slice(), DOOR.out.slice()]; }
function officeIn(to, via) { return [DOOR.in.slice(), ...officeToAisle(to).reverse(), ...(via ? [via.slice()] : []), to.slice()]; }

function walkRoute(from, to, via) {
  // внутри серверной: от стула к стойке и обратно — в обход стола
  if (inServerP(from) && inServerP(to)) return [[11.98, 11.22], ...(via ? [via.slice()] : []), to.slice()];
  const zf = zoneOf(from), zt = zoneOf(to);
  if (zf === zt && zf !== 'out') {
    const inner = zf === 'office' ? [...officeToAisle(from), ...officeToAisle(to).reverse()] : [];
    return [...inner, ...(via ? [via.slice()] : []), to.slice()];
  }
  const pts = [];
  let start;
  if (zf === 'office') { pts.push(...officeOut(from)); start = 'DO'; }
  else if (zf === 'garage') { pts.push([16.4, 21.3], WN.GS.slice()); start = 'GS'; }
  else if (zf === 'beach') { pts.push(WN.BE.slice()); start = 'BE'; }
  else start = nearestWN(from);
  let end, tail;
  if (zt === 'office') { end = 'DO'; tail = officeIn(to, via); }
  else if (zt === 'garage') { end = 'GS'; tail = [[16.4, 21.3], ...(via ? [via.slice()] : []), to.slice()]; }
  else if (zt === 'beach') { end = 'BE'; tail = [to.slice()]; }
  else { end = nearestWN(to); tail = [to.slice()]; }
  const mid = bfs(WE, start, end).map((n) => WN[n].slice());
  if (zf === 'out' && mid.length && dist(from, mid[0]) < 0.2) mid.shift();
  return [...pts, ...mid, ...tail];
}

/* ---------- техника ---------- */
// Стоянки: у каждого вида — свои места, с запасом: машины 30 (3 ряда), скутеры 100 и мотоциклы 60 (8 рядов байков).
// Каждый ряд выходит на свой проезд (lane) внутри территории, проезды — через свои ворота на кольцо.
const LANE = {
  AB: { y: 18.9, node: 'R1', k: 'car' }, C: { y: 22.95, node: 'R2', k: 'car' },
  B1: { y: 25.85, node: 'R3' }, B2: { y: 28.55, node: 'R4' }, B3: { y: 31.25, node: 'R5' }, B4: { y: 33.95, node: 'R6' }
};
// ряды байков: спина к спине по два, лицом к своему проезду (первый ряд — к проезду машин)
const BIKE_ROWS = [[24.05, 'C'], [24.95, 'B1'], [26.75, 'B1'], [27.65, 'B2'], [29.45, 'B2'], [30.35, 'B3'], [32.15, 'B3'], [33.05, 'B4']];
const SLOTS = { car: [], moto: [], scooter: [] };
for (const [y, lane] of [[17.6, 'AB'], [20.2, 'AB'], [21.7, 'C']]) for (let i = 0; i < 10; i++) SLOTS.car.push({ x: 19.6 + i * 1.15, y, lane, v: null });
{
  let k = 0;
  for (const [y, lane] of BIKE_ROWS) for (let i = 0; i < 20; i++) (k++ < 100 ? SLOTS.scooter : SLOTS.moto).push({ x: 18.9 + i * 0.55, y, lane, v: null });
}
// Сервис: подъёмник, 3 места в гараже и стоянка сервиса на 10 мест перед ним
const GWAIT = [{ x: 15.7, y: 21.0, dir: 'y' }, { x: 15.7, y: 23.5, dir: 'y' }, { x: 12.1, y: 23.9, dir: 'x' }]
  .concat([26.9, 29.2].flatMap((y) => [0, 1, 2, 3, 4].map((i) => ({ x: 11.7 + i * 1.15, y, dir: 'y', row: 'L' }))))
  .map((g) => ({ ...g, v: null }));
// Внешние парковки (у знакомых): площадка в городе у дороги E2–E3, два ряда. Техника одного места — рядом
const EXT = [];
for (let i = 0; i < 8; i++) EXT.push({ x: 42.5 + i * 0.95, y: 23.35, v: null });
for (let i = 0; i < 7; i++) EXT.push({ x: 42.97 + i * 0.95, y: 22.15, v: null });
const EXT_ROAD_Y = 24.5;
const STAFFPARK = [[9.95, 16.5], [9.95, 17.3], [9.95, 18.1], [9.95, 18.9], [10.75, 16.5], [10.75, 17.3], [10.75, 18.1], [10.75, 18.9], [9.95, 19.6], [10.75, 19.6]]
  .map((p) => ({ x: p[0], y: p[1], v: null }));
const VEH = [];
const VEH_BY_ID = new Map();
// Цвет из карточки «Парка»: #hex или слово (рус., англ., тайский); оттенки — раньше основных
const COLOR_WORDS = [
  [/т[её]мно[-\s]?син|navy|dark blue|น้ำเงินเข้ม|กรมท่า/i, '#1f3a66'], [/т[её]мно[-\s]?сер|графит|dark gr[ae]y|graphite|gunmetal|เทาเข้ม/i, '#4b5058'],
  [/т[её]мно[-\s]?зел|dark green|เขียวเข้ม/i, '#25553a'], [/т[её]мно[-\s]?красн|бордо|вишн|maroon|burgundy|wine|เลือดหมู/i, '#7d1f2a'],
  [/светло[-\s]?син|голуб|light blue|sky|ฟ้า/i, '#6fa8dc'], [/светло[-\s]?зел|салат|lime|เขียวอ่อน/i, '#8bc34a'],
  [/серебр|silver|metallic|เงิน|บรอนซ์เงิน/i, '#c3c8ce'], [/золот|gold|champagne|шампан|ทอง/i, '#c9a64a'], [/бронз|bronze|copper|медн|ทองแดง/i, '#9c6b3c'],
  [/крем|cream|ivory|ครีม/i, '#efe6cf'], [/беж|beige|sand|песоч|เบจ/i, '#d9c7a3'], [/жемчуж|pearl|มุก/i, '#f2efe8'],
  [/бел|white|ขาว/i, '#ecebe6'], [/ч[её]рн|black|ดำ/i, '#2b2d31'], [/красн|red|แดง/i, '#c0392b'], [/син|blue|น้ำเงิน/i, '#2f6db5'],
  [/сер|grey|gray|сталь|steel|เทา/i, '#8e969f'], [/зел|green|เขียว/i, '#3c8d2f'], [/ж[её]лт|yellow|เหลือง/i, '#f1c40f'], [/оранж|orange|ส้ม/i, '#e67e22'],
  [/розов|pink|ชมพู/i, '#f4a6b7'], [/корич|brown|шокол|น้ำตาล/i, '#7a4f2a'], [/бирюз|teal|turq|мят|mint|เขียวมิ้นท์/i, '#16a085'], [/фиол|сирен|purple|violet|ม่วง/i, '#8e44ad']];
const PALETTE = ['#ecebe6', '#c0392b', '#9aa3ad', '#2f6db5', '#3b3f45', '#d7263d', '#1f4e8c', '#7ac2b0', '#f4a6b7', '#2d2d2d', '#8a5a2b'];
function colorOf(c) {
  const raw = String(c.color || '').trim();
  const hex = raw.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
  if (hex) { const h = hex[1]; return `#${(h.length === 3 ? h.split('').map((x) => x + x).join('') : h).toLowerCase()}`; }
  for (const [re, col] of COLOR_WORDS) if (re.test(raw)) return col;
  return PALETTE[Math.floor(hash(Number(c.id) * 7 || 1, 3) * PALETTE.length)];
}
const SPEED = { car: 1.9, moto: 2.1, scooter: 1.6 };
function newVehicle(c) {
  const v = {
    id: c.id, model: c.model || trRu('Техника'), type: c.type, body: c.body || null, color: colorOf(c), plate: c.plate || '',
    x: RN.E[0], y: RN.E[1], ox: 0, oy: 0, dir: 'y', sgn: 1, z: 0, path: [], cb: null, node: null, prev: null,
    speed: SPEED[c.type] || 1.6, status: c.status, slot: null, gspot: null, err: null,
    cruise: false, mode: null, atHouse: null, park: 0, hidden: false, rider: null, claim: false, data: c
  };
  VEH.push(v); VEH_BY_ID.set(c.id, v);
  return v;
}
function removeVehicle(v) {
  leaveSlot(v); leaveGarage(v); leaveExt(v);
  if (v.atHouse) v.atHouse.v = null;
  if (v.homeH && v.homeH.owner === v) v.homeH.owner = null;
  const i = VEH.indexOf(v); if (i >= 0) VEH.splice(i, 1);
  VEH_BY_ID.delete(v.id);
}
const slotsFor = (v) => SLOTS[v.type] || SLOTS.scooter;
const freeSlot = (v) => slotsFor(v).find((s) => !s.v) || null;
function parkAt(v, s) { v.slot = s; s.v = v; v.x = s.x; v.y = s.y; v.dir = s.dir || 'y'; v.sgn = 1; v.ox = 0; v.oy = 0; v.path = []; v.hidden = false; v.cruise = false; }
function leaveSlot(v) { if (v.slot) { v.slot.v = null; v.slot = null; } }
/* --- внешняя парковка: где стоит, когда свободна (из «Парка»); знакомый днём иногда катается --- */
const extOf = (v) => (v.data && v.data.parking) || null;
function freeExt(v) {
  const free = EXT.filter((s) => !s.v);
  if (!free.length) return null;
  const pid = extOf(v) ? extOf(v).id : null;
  const mine = EXT.filter((s) => s.v && s.v !== v && extOf(s.v) && extOf(s.v).id === pid);
  if (!mine.length) {
    // новое место — подальше от чужих
    const taken = EXT.filter((s) => s.v);
    if (!taken.length) return free[0];
    return free.slice().sort((a, b) => Math.min(...taken.map((t) => Math.abs(t.x - b.x))) - Math.min(...taken.map((t) => Math.abs(t.x - a.x))))[0];
  }
  const cx = mine.reduce((a, s) => a + s.x, 0) / mine.length;
  return free.slice().sort((a, b) => Math.abs(a.x - cx) - Math.abs(b.x - cx))[0];
}
function leaveExt(v) { if (v.ext) { v.ext.v = null; v.ext = null; } if (v.mode === 'ext' || v.mode === 'toExt' || v.mode === 'friend') v.mode = null; }
function parkExt(v, s) {
  leaveSlot(v); leaveGarage(v);
  if (v.atHouse) { v.atHouse.v = null; v.atHouse = null; }
  if (v.ext && v.ext !== s) v.ext.v = null;
  v.ext = s; s.v = v; v.mode = 'ext'; v.x = s.x; v.y = s.y; v.dir = 'y'; v.sgn = 1; v.ox = 0; v.oy = 0;
  v.path = []; v.cb = null; v.cruise = false; v.hidden = false; v.rider = null;
}
function routeToExt(v, s) {
  const pa = bfs(RE, v.node || 'E', 'E2'), pc = bfs(RE, v.node || 'E', 'E3');
  const nodes = (pa.length <= pc.length ? pa : pc).slice(1).map((n) => RN[n].slice());
  return [...nodes, [s.x, EXT_ROAD_Y], [s.x, s.y]];
}
function routeFromExt(v) {
  const s = v.ext;
  const [k, o] = Math.random() < 0.5 ? ['E2', 'E3'] : ['E3', 'E2'];
  v.node = k; v.prev = o;
  return [[s ? s.x : v.x, EXT_ROAD_Y], RN[k].slice()];
}
// Знакомый поехал по делам на нашей технике (она свободна и стоит у него)
function friendDrive(v) {
  const pts = routeFromExt(v);
  leaveExt(v);
  v.mode = 'friend'; v.friendUntil = S.gt + rnd(40, 120); v.cruise = false;
  v.path = pts; v.cb = () => { v.cruise = true; cruiseNext(v); };
}
// Вернуться на свою внешнюю парковку (место занимаем сразу)
function backToExt(v) {
  const s = freeExt(v);
  if (!s) { placeVehicle(v); return; }
  s.v = v; v.ext = s; v.mode = 'toExt'; v.cruise = false;
  v.path = routeToExt(v, s); v.cb = () => parkExt(v, s);
}
function leaveGarage(v) {
  if (v.gspot) { v.gspot.v = null; v.gspot = null; }
  if (LIFT.v === v) { LIFT.v = null; LIFT.target = 0; }
}
function setCruise(v, from, to) {
  v.cruise = true; v.mode = 'cruise'; v.prev = from; v.node = to; v.path = [RN[to].slice()]; v.cb = () => cruiseNext(v);
}
/* --- дома на острове: на ночь техника в аренде стоит у «своего» дома, днём иногда заезжает к любому --- */
// У каждой машины своё «время сна»: вечером уезжает к дому, утром выезжает (часы Пхукета)
function isNight(v) {
  if (v.sleepAt === undefined) { v.sleepAt = (20.5 + hash(Number(v.id) || 1, 11) * 3) * 60; v.wakeAt = (6.5 + hash(Number(v.id) || 1, 13) * 3) * 60; }
  return S.sim >= v.sleepAt || S.sim < v.wakeAt;
}
function homeHouse(v) {
  if (v.homeH && v.homeH.owner === v) return v.homeH;
  const free = HOUSES.filter((h) => !h.owner);
  const h = free.length ? free[Math.floor(hash(Number(v.id) || 7, 5) * free.length)] : pick(HOUSES);
  if (!h.owner) h.owner = v;
  v.homeH = h;
  return h;
}
const spotFree = (h, v) => !h.v || h.v === v;
// Встать у дома сразу (первая загрузка ночью, техника без места на стоянке)
function parkAtHouse(v, h, why) {
  if (!spotFree(h, v)) h = HOUSES.find((x) => !x.v) || h;
  if (v.atHouse && v.atHouse !== h) v.atHouse.v = null;
  h.v = v; v.atHouse = h; v.mode = 'house'; v.houseWhy = why; v.cruise = false; v.path = []; v.cb = null;
  v.x = h.spot[0]; v.y = h.spot[1]; v.dir = h.dir; v.sgn = 1; v.ox = 0; v.oy = 0; v.hidden = false;
  v.until = why === 'visit' ? S.gt + rnd(25, 90) : null;
}
// Доехать до дома: от узла дороги — до ближайшего конца улицы, по улице к дому, к месту у дома
function goHouse(v, h, why) {
  if (!spotFree(h, v)) return false;
  const [a, c] = h.edge;
  const pa = bfs(RE, v.node, a), pc = bfs(RE, v.node, c);
  const nodes = (pa.length <= pc.length ? pa : pc).slice(1).map((n) => RN[n].slice());
  h.v = v; v.atHouse = h; v.mode = 'toHouse'; v.houseWhy = why; v.cruise = false;
  v.path = [...nodes, h.road.slice(), h.spot.slice()];
  v.cb = () => parkAtHouse(v, h, why);
  return true;
}
// Уехать от дома на улицу: fn — что дальше (по умолчанию кататься)
function leaveHouse(v, fn) {
  const h = v.atHouse;
  if (!h) { if (fn) fn(); return; }
  h.v = null; v.atHouse = null;
  const [k, o] = Math.random() < 0.5 ? h.edge : [h.edge[1], h.edge[0]];
  v.mode = 'cruise'; v.node = k; v.prev = o;
  v.path = [h.road.slice(), RN[k].slice()];
  v.cb = fn || (() => { v.cruise = true; cruiseNext(v); });
}
function cruiseNext(v) {
  const n = v.node;
  if (!v.cruise) return;
  if (v.mode === 'friend' && (S.gt > v.friendUntil || isNight(v) || v.status !== 'free' || !extOf(v))) {
    if (v.status === 'free' || v.status === 'reserve') { if (extOf(v)) backToExt(v); else { v.mode = null; v.cruise = false; placeVehicle(v); } return; }
    v.mode = null;
  }
  if (v.status === 'rent' && isNight(v) && goHouse(v, homeHouse(v), 'night')) return;
  if (n === 'BX' && !v.beachDone) { v.beachDone = true; v.park = S.gt + rnd(5, 14); return; }
  v.beachDone = false;
  if (v.status === 'rent' && Math.random() < 0.1) {
    const free = HOUSES.filter((h) => !h.v && !h.owner);
    if (free.length && goHouse(v, pick(free), 'visit')) return;
  }
  const opts = RE[n].filter((m) => m !== v.prev);
  const next = pick(opts.length ? opts : RE[n]);
  v.prev = n; v.node = next; v.path = [RN[next].slice()]; v.cb = () => cruiseNext(v);
}
// Машина в аренде «катается» по острову (маршрут условный) или стоит у дома
function startCruise(v, randomPlace) {
  leaveSlot(v); leaveGarage(v); leaveExt(v);
  v.hidden = false; v.park = 0; v.z = 0;
  if (randomPlace) {
    if (isNight(v)) { parkAtHouse(v, homeHouse(v), 'night'); return; }
    const [a, c] = pick(CRUISE_EDGES);
    const t = Math.random();
    v.x = lerp(RN[a][0], RN[c][0], t); v.y = lerp(RN[a][1], RN[c][1], t);
    setCruise(v, a, c);
  } else setCruise(v, v.prev || 'R2', v.node || 'E');
}
// перехватить технику у «катания по острову»: fn вызовется, когда она доедет до узла дороги
function takeControl(v, fn) {
  v.cruise = false;
  // стоит на внешней парковке — сначала выезжает на дорогу
  if (v.mode === 'ext' && v.ext) { const pts = routeFromExt(v); leaveExt(v); v.path = pts; v.cb = fn; return; }
  if (v.mode === 'friend' || v.mode === 'toExt') leaveExt(v);
  if (v.mode === 'toHouse' && v.atHouse) { const h = v.atHouse, why = v.houseWhy; v.cb = () => { parkAtHouse(v, h, why); leaveHouse(v, fn); }; return; }
  if (v.mode === 'house' && v.atHouse) { leaveHouse(v, fn); return; }
  if (v.park) { v.park = 0; fn(); return; }
  if (v.path.length && v.node) { v.cb = fn; return; }
  if (!v.node) { v.node = 'E'; v.x = RN.E[0]; v.y = RN.E[1]; }
  fn();
}
function routeToSlot(v, s) {
  const L = LANE[s.lane];
  return [...bfs(RE, v.node || 'E', L.node).slice(1).map((n) => RN[n].slice()), [s.x, L.y], [s.x, s.y]];
}
function routeFromSlot(v) {
  const s = v.slot;
  const L = LANE[s ? s.lane : 'C'];
  v.node = L.node;
  v.prev = pick(RE[L.node]);
  return [[s ? s.x : v.x, L.y], [31.6, L.y], RN[L.node].slice()];
}
// гараж: въезд и выезд по своему проезду сервиса (x = 17.5) через ворота к узлу G на кольце
function routeFromGarage(v) {
  let pts;
  if (LIFT.v === v) pts = [[LIFT.x, 23.3], [13.5, 25.4], [17.5, 25.5]];
  else if (v.gspot && v.gspot.row === 'L') pts = [[v.x, 28.05], [17.5, 28.05]];
  else pts = [[v.x, Math.min(v.y + 0.6, 24.6)], [13.5, 25.4], [17.5, 25.5]];
  v.node = 'G'; v.prev = null;
  return [...pts, [17.5, 35.6], RN.G.slice()];
}
function routeToGarage(v, spot) {
  const nodes = bfs(RE, v.node || 'E', 'G').slice(1).map((n) => RN[n].slice());
  if (spot.row === 'L') return [...nodes, [17.5, 35.6], [17.5, 28.05], [spot.x, 28.05], [spot.x, spot.y]];
  return [...nodes, [17.5, 35.6], [17.5, 25.5], [13.5, 25.4], [spot.x, Math.min(spot.y + 0.6, 24.6)], [spot.x, spot.y]];
}
function nearPoint(v) {
  const s = v.slot;
  if (!s) return [v.x + 0.6, v.y + 0.4];
  return [s.x + (v.type === 'car' ? 0.6 : 0.27), LANE[s.lane].y];
}
// Сразу поставить технику туда, где она по статусу (первая загрузка, большие изменения).
// Ничего не прячем: нет места на стоянке или в сервисе — встаёт у дома на острове
function placeVehicle(v) {
  v.claim = false; v.rider = null; v.path = []; v.cb = null; v.cruise = false; v.hidden = false; v.park = 0; v.z = 0; v.sparks = false;
  if (v.status === 'rent') { if (v.atHouse) { v.atHouse.v = null; v.atHouse = null; } startCruise(v, true); return; }
  if (v.atHouse) { v.atHouse.v = null; v.atHouse = null; }
  // свободна или в брони, место — внешняя парковка: стоит там (у знакомого)
  if (v.status !== 'service' && extOf(v)) {
    if (v.ext) { parkExt(v, v.ext); return; }
    const se = freeExt(v);
    if (se) { parkExt(v, se); return; }
  }
  leaveExt(v);
  v.mode = null;
  if (v.status === 'service') {
    leaveSlot(v);
    if (v.gspot || LIFT.v === v) return;
    const g = GWAIT.find((x) => !x.v);
    if (g) { g.v = v; v.gspot = g; v.x = g.x; v.y = g.y; v.dir = g.dir; return; }
    parkAtHouse(v, HOUSES.find((h) => !h.v) || HOUSES[0], 'overflow'); return;
  }
  leaveGarage(v);
  if (v.slot) { v.x = v.slot.x; v.y = v.slot.y; return; }
  const s2 = freeSlot(v);
  if (s2) parkAt(v, s2); else parkAtHouse(v, HOUSES.find((h) => !h.v) || HOUSES[0], 'overflow');
}
// Площадка внешних парковок: синяя вывеска и подписи мест над техникой каждого места
sign(45.9, 21.15, 67.0, trRu('P  ПАРКОВКА'), '#1f4e8c', '#ffffff', 34);
addObj({ x: 45.9, y: 21.05, depth: 66.95, draw() {
  const groups = new Map();
  for (const s of EXT) {
    const p = s.v && extOf(s.v);
    if (!p) continue;
    const g = groups.get(p.id) || { name: p.name, x: s.x };
    g.x = Math.min(g.x, s.x);
    groups.set(p.id, g);
  }
  b.font = '7px monospace';
  for (const g of groups.values()) {
    const [sx, sy] = iso(g.x - 0.3, 21.4);
    const text = String(g.name).slice(0, 16);
    const w = Math.ceil(b.measureText(text).width) + 6;
    px(sx - 3, sy - 21, w, 10, 'rgba(255,255,255,.88)');
    b.fillStyle = '#1f4e8c'; b.fillText(text, Math.round(sx), Math.round(sy - 13));
  }
} });

/* ---------- люди ---------- */
const PEOPLE = [];
let pid = 0;
function newPerson(o) {
  const a = {
    id: ++pid, kind: 'staff', name: '', g: 'm', look: null, x: 0, y: 0, path: [], speed: 1.25, speedMul: 1,
    face: 1, back: false, pose: 'stand', moving: false, step: 0, seed: rnd(0, 6), carry: null, bubble: null,
    tasks: [], present: false, hidden: false, busy: null, wanted: false, lastAct: 0, wallet: 0, state: 'off', ...o
  };
  PEOPLE.push(a);
  return a;
}

/* ---------- сотрудники: вид, места, скутеры ---------- */
const STAFF = new Map(); // id сотрудника в портале → персонаж
const ROLE_SHIRT = { manager: '#2f6fd0', owner: '#c9a227', admin: '#5b3fd1', finance: '#2e9a6a', service: '#e57a1e', marketing: '#8e44ad', delivery: '#17a2a2' };
const ROLE_RU = { manager: trRu('менеджер'), owner: trRu('владелец'), admin: trRu('админ'), finance: trRu('финансист'), service: trRu('сервис'), marketing: trRu('маркетинг'), delivery: trRu('выдача и приём') };
const ROLE_ICON = { manager: '🧑‍💼', owner: '👑', admin: '🛡️', finance: '🧮', service: '🔧', marketing: '📣', delivery: '🔑' };
const SKINS = ['#e0ac7e', '#c68a5e', '#f1c9a5', '#efc29a', '#b97a52', '#f3c7a1', '#8d5a3b'];
const HAIRS = ['#1b1410', '#0e0b09', '#7a4a22', '#c9a15a', '#3b2a1a', '#16100c', '#5a3a1a'];
const BIKES = ['#f2c14e', '#27ae60', '#e84393', '#e67e22', '#9b59b6', '#16a085', '#c0392b', '#2980b9'];
const staffList = () => [...STAFF.values()];
// Владелец и админ сидят в офисе вместе с менеджерами и принимают клиентов так же
const officeRole = (r) => r === 'manager' || r === 'owner' || r === 'admin';
// Конфигуратор внешности (кнопка «Роль · Имя» вверху): палитры кожи, волос и одежды
const AV_SKIN = ['#f6d7bf', '#f1c9a5', '#e8b48c', '#e0ac7e', '#c68a5e', '#a86d47', '#8d5a3b', '#5e3a26'];
const AV_HAIR = ['#0e0b09', '#3b2a1a', '#7a4a22', '#a0522d', '#c9a15a', '#e6cf8b', '#f3e7c0', '#9aa0a6'];
const AV_SHIRT = ['#2f6fd0', '#c9a227', '#5b3fd1', '#2e9a6a', '#e57a1e', '#8e44ad', '#17a2a2', '#e84393', '#c0392b', '#f2f2f2', '#2b2f3a', '#f1c40f'];
const AV_LEN = ['short', 'medium', 'long', 'none'];
/** Вид человечка: настроенный в конфигураторе (s.avatar), остальное — подбирает игра по номеру сотрудника */
function lookFor(s) {
  const h = (k) => Math.floor(hash(Number(s.id) * 13 + k, 7) * 1000);
  const av = s.avatar || {};
  const body = av.body === 'f' ? 'f' : 'm';
  const shirt = av.shirt || ROLE_SHIRT[s.role] || ROLE_SHIRT.manager;
  return {
    body, skin: av.skin || SKINS[h(1) % SKINS.length], hair: av.hair || HAIRS[h(2) % HAIRS.length],
    hairLen: AV_LEN.includes(av.hairLen) ? av.hairLen : body === 'f' ? 'long' : 'short',
    shirt, pants: s.role === 'service' ? shirt : '#2b2f3a', hat: s.role === 'service' ? '#2b3a55' : null, glasses: s.role === 'finance'
  };
}
function assignHomes() {
  const groups = {};
  // Первый админ работает в серверной (дальний угол офиса): за компьютером, спиной к нам; иногда — к стойке, на кофе или в курилку
  const srvA = staffList().filter((a) => a.role === 'admin').sort((p, q) => p.sid - q.sid)[0] || null;
  if (srvA) srvA.home = { p: SRV_SEAT.slice(), pose: 'sit', face: -1, back: true, server: true };
  for (const a of staffList().sort((p, q) => p.sid - q.sid)) if (a !== srvA) (groups[officeRole(a.role) ? 'manager' : a.role] ||= []).push(a);
  (groups.manager || []).forEach((a, i) => {
    if (i < DESK_X.length) { const x = DESK_X[i]; a.home = { p: [x, 10.8], via: [deskGap(x), 10.95], pose: 'sit', face: i % 2 ? -1 : 1, desk: `d${i + 1}`, client: [x, 12.2] }; }
    else { const x = 19.1 + ((i - 3) % 2) * 0.6; a.home = { p: [x, 13.75], pose: 'stand', face: 1, client: [x, 14.95] }; }   // за стойкой ресепшн
  });
  (groups.finance || []).forEach((a, i) => {
    a.home = i === 0 ? { p: [24.4, 12.45], via: [23.0, 12.45], pose: 'sit', face: 1, desk: 'fd', client: [24.4, 13.75] } : { p: [25.6 + (i - 1) * 0.5, 14.4], pose: 'stand', face: 1, client: [25.6 + (i - 1) * 0.5, 14.9] };
  });
  (groups.service || []).forEach((a, i) => { a.home = { p: i === 0 ? [12.55, 22.45] : [14.7, 24.0 - i * 0.55], pose: 'stand', face: 1 }; });
  (groups.marketing || []).forEach((a, i) => { a.home = { p: [31.4, 26.5 + i * 0.4], pose: 'megaphone', face: 1 }; });
  // выдача и приём — в офисе, у шкафа с документами (между столами менеджеров и стойкой финансов); у будки никого не держим
  (groups.delivery || []).forEach((a, i) => { a.home = { p: [20.3 + (i % 2) * 0.6, 11.4 + Math.floor(i / 2) * 0.55], pose: 'stand', face: -1 }; });
}
// Скутер сотрудника: на работе — на стоянке сотрудников, вне смены — у его дома на острове
function staffBike(a) {
  let v = VEH.find((x) => x.staffOf === a);
  if (v) return v;
  v = { id: `bike${a.sid}`, model: `${trRu('скутер:')} ${a.name}`, type: 'scooter', color: BIKES[a.sid % BIKES.length], plate: '', x: 0, y: 0, ox: 0, oy: 0,
    dir: 'x', sgn: 1, z: 0, path: [], cb: null, node: null, prev: null, speed: 1.9, status: 'staff', staffOf: a, slot: null, pslot: null, atHouse: null, hidden: false, rider: null };
  VEH.push(v);
  return v;
}
function staffHouse(a) {
  if (a.house && a.house.owner === a) return a.house;
  const free = HOUSES.filter((h) => !h.owner);
  const h = free.length ? free[Math.floor(hash(Number(a.sid) * 3 + 1, 17) * free.length)] : HOUSES[0];
  if (!h.owner) h.owner = a;
  a.house = h;
  return h;
}
function bikeToPark(v) {
  if (v.atHouse) { v.atHouse.v = null; v.atHouse = null; }
  if (!v.pslot) { const slot = STAFFPARK.find((s) => !s.v); if (slot) { slot.v = v; v.pslot = slot; } }
  if (v.pslot) { v.x = v.pslot.x; v.y = v.pslot.y; } v.dir = 'x'; v.mode = null; v.path = [];
}
function bikeToHouse(v, a) {
  if (v.pslot) { v.pslot.v = null; v.pslot = null; }
  parkAtHouse(v, staffHouse(a), 'home');
}
function dropStaffBike(a) {
  const v = VEH.find((x) => x.staffOf === a);
  if (!v) return;
  if (v.pslot) v.pslot.v = null;
  if (v.atHouse) v.atHouse.v = null;
  if (a.house && a.house.owner === a) a.house.owner = null;
  VEH.splice(VEH.indexOf(v), 1);
}
function placeStaff(a) {
  const v = staffBike(a);
  if (a.present) {
    a.state = 'work'; a.hidden = false; a.x = a.home.p[0]; a.y = a.home.p[1]; a.pose = a.home.pose; a.face = a.home.face; a.path = [];
    bikeToPark(v);
  } else { a.state = 'off'; a.hidden = true; a.path = []; bikeToHouse(v, a); if (a.home.desk) DESKS[a.home.desk].on = false; }
}
// маршрут от дома (по улице до узла) к узлу target и обратно
function houseToNode(h, target) {
  const pa = bfs(RE, h.edge[0], target), pc = bfs(RE, h.edge[1], target);
  return [h.road.slice(), ...(pa.length <= pc.length ? pa : pc).map((n) => RN[n].slice())];
}

/* ---------- лента, пузыри, эффекты ---------- */
const FEED = [];
const clockStr = (m = S.sim) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const timeOf = (iso) => { const d = new Date(Date.parse(iso) + 7 * 3600000); return Number.isFinite(d.getTime()) ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : clockStr(); };
// Лента — за 48 часов: вчерашние и более ранние события — с датой
const bkkDayOf = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
function stampOf(at) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return clockStr();
  const d = bkkDayOf(ms);
  if (d === bkkDayOf(nowMs())) return timeOf(at);
  return d === bkkDayOf(nowMs() - 86400000) ? `${trRu('вчера')} ${timeOf(at)}` : `${d.slice(8, 10)}.${d.slice(5, 7)} ${timeOf(at)}`;
}
function feed(text, src, icon, at) {
  const item = { time: at ? stampOf(at) : clockStr(), text, src, icon, at };
  FEED.unshift(item);
  if (FEED.length > 500) FEED.pop();
  feedAdd(item);
}
function bubble(a, text, sec = 2.6) { if (a && S.anim !== 'off') a.bubble = { text, until: S.rt + sec }; }
const FX = [], FLY = [], FLOAT = [];
function anchor(e, lift = 16) {
  if (e.hit) return [(e.hit[0] + e.hit[2]) / 2, (e.headY ?? e.hit[1]) + 2];
  const p = iso(e.x, e.y); return [p[0], p[1] - lift];
}
function flyCoins(from, to, n, onEnd) {
  if (S.anim === 'off') { if (onEnd) onEnd(); return; }
  for (let i = 0; i < n; i++) FLY.push({ kind: 'coin', a: from, b: to, t: -i * 0.07, dur: 0.85, h: 22, onEnd: i === n - 1 ? onEnd : null });
  sound('coin');
}
function flyIcon(icon, from, to, onEnd, dur = 1.6) { if (S.anim === 'off') { if (onEnd) onEnd(); return; } FLY.push({ kind: 'icon', icon, a: from, b: to, t: 0, dur, h: 40, onEnd }); }
function floatText(at, text, color) { if (S.anim !== 'off') FLOAT.push({ at, text, color, t: 0, dur: 2.2 }); }
function burst(p, colors, n = 14, spread = 1.4) {
  if (S.anim === 'off') return;
  for (let i = 0; i < (reduced ? n / 3 : n); i++) FX.push({ x: p[0], y: p[1], vx: rnd(-30, 30) * spread, vy: rnd(-60, -15) * spread, life: 0, max: rnd(0.4, 0.8), c: pick(colors), g: 140 });
}
const doorPoint = () => { const p = iso(DOOR.out[0], DOOR.out[1]); return [p[0], p[1] - 12]; };

/* ---------- библиотека анимаций ----------
 * Короткие (1–2 с) и только по настоящим событиям портала. У каждого своя настройка: все / только важные / выкл.
 * (кнопка 🎬 в шапке игры; админ — «Настройки» → «Вид портала»). Важные — деньги, ошибки, клиенты агентов,
 * оплаты инвесторам, новые заявки. Много событий сразу — очередь: сначала ошибки, потом деньги; одинаковые
 * склеиваются («×3»). Клики идут сквозь анимации — они никогда не мешают работать.
 *   agent   — агент привёз клиента: синяя машина агента, клиент с табличкой «№…» идёт в офис и ждёт на диване;
 *             заявку взяли — садится к тому, кто взял; комиссия начислена — монеты «+฿» агенту;
 *   safe    — деньги в сейф: пачка наличных (или монеты) летит в кассу, «×3» — несколько сразу;
 *   invest  — монеты инвестору: оплата аренды его техники, «+฿» над машиной (видит инвестор);
 *   lift    — ремонт на подъёмнике: искры, пока механик отмечает ремонт в портале;
 *   courier — курьер уехал / вернулся: доставка или забор у клиента, по дороге за край карты (только тот, кто отметил);
 *   photo   — вспышка фото: у маркетолога новый пост (новый источник в «Маркетинге»);
 *   bot     — бот отвечает: клиент написал боту — пузырь чата над роботом у входа;
 *   alarm   — тревога: просрочка, «нужен ремонт», ошибка во «Входящих», заявка ждёт 20 минут — красная табличка;
 *   rest    — отдых: 15 минут без дел — кофе, 45 — пляж (кнопки «☕ Перерыв» нет — решение владельца);
 *   act     — дело у техники: вспышки фото, «🔍» осмотр, «🔧» ремонт, клиент у стойки (сама фигурка идёт туда всегда).
 * Только факты: каждое действие человека на карте — то, что он сам отметил в портале или в группе.
 */
const ANIMS = {
  alarm: { pri: 0, important: true }, safe: { pri: 1, important: true }, invest: { pri: 1, important: true },
  agent: { pri: 2, important: true }, request: { pri: 2, important: true },
  lift: { pri: 3 }, server: { pri: 3 }, courier: { pri: 3 }, photo: { pri: 3 }, bot: { pri: 3 }, robot: { pri: 3 }, doc: { pri: 3 }, misc: { pri: 3 }, owner: { pri: 4 }, rest: { pri: 4 }, pause: { pri: 4 }, act: { pri: 3 }
};
const ANIM_MODES = { all: ['🎬', trRu('Анимации: все')], important: ['⭐', trRu('Анимации: только важные')], off: ['⏸', trRu('Анимации: выкл.')] };
// Таблички: все → скрыть → только важные (сотрудники, ошибки и предупреждения) → все
const LABEL_MODES = { all: ['🏷️', trRu('Таблички: все')], off: ['🚫', trRu('Таблички: скрыты')], important: ['⚠️', trRu('Таблички: только важные')] };
const LABEL_NEXT = { all: 'off', off: 'important', important: 'all' };
function animOn(name) { return S.anim === 'all' || (S.anim === 'important' && Boolean(ANIMS[name] && ANIMS[name].important)); }
const AQ = [], ANIM_LOG = [];
let aqAt = 0, aqSeq = 0;
/** В очередь: key — что склеивать (такое же событие ещё ждёт → «×N»), item — данные события */
function anim(name, key, item, run) {
  if (!animOn(name)) return false;
  const same = key ? AQ.find((q) => q.name === name && q.key === key) : null;
  if (same) { same.items.push(item); return true; }
  // очередь переполнена — выбрасываем самое неважное и старое
  if (AQ.length >= 40) {
    let worst = 0;
    for (let i = 1; i < AQ.length; i++) if (AQ[i].pri >= AQ[worst].pri) worst = i;
    if (AQ[worst].pri < ANIMS[name].pri) return false;
    AQ.splice(worst, 1);
  }
  AQ.push({ name, key, items: [item], run, pri: ANIMS[name].pri, seq: aqSeq++ });
  return true;
}
function pumpAnims() {
  if (!AQ.length || S.rt < aqAt) return;
  let best = 0;
  for (let i = 1; i < AQ.length; i++) if (AQ[i].pri < AQ[best].pri || (AQ[i].pri === AQ[best].pri && AQ[i].seq < AQ[best].seq)) best = i;
  const q = AQ.splice(best, 1)[0];
  ANIM_LOG.push({ name: q.name, n: q.items.length }); if (ANIM_LOG.length > 60) ANIM_LOG.shift();
  if (animOn(q.name)) { try { q.run(q.items); } catch (e) { console.warn('anim', q.name, e); } }
  aqAt = S.rt + (AQ.length > 8 ? 0.3 : 0.7);
}
const xN = (items) => (items.length > 1 ? ` ×${items.length}` : '');
const sumThb = (items) => items.reduce((n, x) => n + (Number(x.thb) || 0), 0);
const hereStaff = (id) => { const a = id ? STAFF.get(id) : null; return a && a.present && !a.hidden ? a : null; };

/* --- тревога: красная табличка мигает над техникой, человеком или у входа --- */
const ALARMS = [];
function alarmAt(target, text) {
  const k = target && (target.id || target.sid) ? target : null;
  const old = ALARMS.find((x) => x.target === target && k);
  if (old) { old.until = S.rt + 6; return; }
  ALARMS.push({ target, text: text || '', until: S.rt + 6 });
  sound('alarm');
}
function alarmPoint(al) {
  const e = al.target;
  if (!e) return doorPoint();
  if (e.hidden || e.present === false || e.gone) return null;
  if (e.hit) return [(e.hit[0] + e.hit[2]) / 2, (e.headY ?? e.hit[1]) - 4];
  return up(iso(e.x, e.y), 22);
}
function drawAlarm(al) {
  const p = alarmPoint(al);
  if (!p) return;
  const [rx, ry] = scr(p);
  const z = clamp(S.zoom, 1.2, 3);
  const on = Math.sin(S.rt * 11) > -0.25;
  const ph = (S.rt * 1.5) % 1;
  // кольцо — у самой машины (человека), табличка — над его подписью, чтобы её не закрывать
  ctx.strokeStyle = `rgba(239,68,68,${(0.75 * (1 - ph)).toFixed(3)})`; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(rx, ry + 6 * z, (5 + ph * 12) * z, (2.5 + ph * 6) * z, 0, 0, Math.PI * 2); ctx.stroke();
  const e = al.target;
  const co = e ? CALLOUTS.find((c) => c.key === (e.sid ? `s${e.sid}` : `v${e.id}`)) : null;
  const cx = co ? co.x + co.w / 2 : rx, cy = co ? co.y - 2 : ry;
  const w = 11 * z, h = 11 * z, y0 = cy - h - 4 * z;
  ctx.fillStyle = 'rgba(0,0,0,.35)'; roundRect(cx - w / 2 + 1.5, y0 + 1.5, w, h, 2.5 * z); ctx.fill();
  ctx.fillStyle = on ? '#ef4444' : '#7f1d1d'; roundRect(cx - w / 2, y0, w, h, 2.5 * z); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = `900 ${Math.round(8.5 * z)}px system-ui, sans-serif`;
  ctx.fillText('!', cx, y0 + h * 0.82);
  if (al.text && z >= 1.5) {
    ctx.font = '700 11px system-ui, sans-serif';
    const tw = ctx.measureText(al.text).width + 10;
    ctx.fillStyle = on ? 'rgba(185,28,28,.95)' : 'rgba(127,29,29,.95)'; roundRect(cx - tw / 2, y0 - 19, tw, 16, 4); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(al.text, cx, y0 - 7);
  }
  ctx.textAlign = 'left';
}

/* --- вспышка фото у маркетолога --- */
const FLASH = [];
function drawFlash(f) {
  const [sx, sy] = scr(f.at);
  const u = clamp(f.t / 0.6, 0, 1);
  const r = (14 + u * 50) * Math.max(1, S.zoom / 2);
  const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
  g.addColorStop(0, `rgba(255,255,255,${(0.95 * (1 - u)).toFixed(3)})`);
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = `rgba(255,240,200,${(1 - u).toFixed(3)})`; ctx.lineWidth = 2;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2, r0 = r * 0.35, r1 = r * (0.55 + (i % 2) * 0.25);
    ctx.beginPath(); ctx.moveTo(sx + Math.cos(a) * r0, sy + Math.sin(a) * r0); ctx.lineTo(sx + Math.cos(a) * r1, sy + Math.sin(a) * r1); ctx.stroke();
  }
}

/* --- ИИ-сотрудники: роботы ---
 * ИИ-агенты — как люди, но роботы (белый корпус, тёмный визор, полоса цвета отдела, вещь отдела в руках);
 * ИИ-боты — машины по своей работе; скрипт-боты — механизмы (это код, без лица).
 * Стоят на своих местах: на пляж, перерыв и домой не ходят. Двигаются только по фактам —
 * тем же записям, что в журнале «Персонала» (state.robots.events). Нет записи — стоят.
 * ИИ-агентов сервер присылает только владельцу и админу. */
const DEPT_COLOR = { mkt: '#ec4899', sales: '#f59e0b', fin: '#22c55e', hr: '#a855f7', svc: '#3b82f6', log: '#14b8a6' };
const DEPT_RU = { mkt: trRu('Маркетинг'), sales: trRu('Продажи'), fin: trRu('Финансы'), hr: trRu('Персонал'), svc: trRu('Сервис'), log: trRu('Логистика') };
const ROBOT_INFO = {
  head_mkt: { name: trRu('Маркетолог'), icon: '📣', p: [15.25, 16.8] },
  head_sales: { name: trRu('Продажник'), icon: '💼', p: [19.6, 12.05] },
  head_fin: { name: trRu('Казначей'), icon: '💰', p: [24.45, 11.2] },
  head_hr: { name: trRu('Кадровик'), icon: '🗂️', p: [11.45, 12.5] },
  head_svc: { name: trRu('Механик'), icon: '🔧', p: [15.6, 23.3] },
  head_log: { name: trRu('Логист'), icon: '🗺️', p: [12.55, 17.5] },
  client: { name: trRu('Консультант'), icon: '💬', p: [18.15, 15.35] },
  docs: { name: trRu('Сканер'), icon: '📄', p: [19.45, 10.55] },
  assistant: { name: trRu('Наставник'), icon: '🎓', p: [17.2, 12.95], fly: true },
  ledger: { name: trRu('Счетовод'), icon: '🧾', p: [26.6, 12.45] },
  inspector: { name: trRu('Инспектор'), icon: '🔦', p: [15.6, 22.0] },
  dispatcher: { name: trRu('Диспетчер'), icon: '📡', p: [11.6, 16.95] },
  analyst: { name: trRu('Аналитик'), icon: '🔎', p: [13.05, 12.6] },   // у двери серверной, рядом с Кадровиком (не внутри)
  guard: { name: trRu('Охранник'), icon: '🛡️', p: [15.65, 15.3] },
  observer: { name: trRu('Наблюдатель'), icon: '📹', p: [11.25, 11.85] }
};
const ROBOT_ORDER = Object.keys(ROBOT_INFO);
const ROBOT_N = ['', '①', '②', '③', '④', '⑤', '⑥', '⑦'];
const TIER_RU = { head: trRu('ИИ-агент'), bot: trRu('ИИ-бот'), script: trRu('скрипт-бот') };
const RUG_C = [13.2, 13.5];                 // ковёр у дивана: сюда агенты собираются на «Спросить всех»
const ROBOTS = new Map();                   // id → робот
const RSEEN = new Set();                    // события роботов, которые уже показали
const ROBO = { held: 0, kmwarn: new Set(), link: 'off', gather: null, money: null };
const robotName = (r) => `${ROBOT_INFO[r.id].name}${r.n ? ` ${ROBOT_N[r.n] || ''}` : ''}`;
const robotLit = (r) => r.status === 'active';
function robotSay(r, text, sec = 2.6) { if (r && S.anim !== 'off') r.bubble = { text, until: S.rt + sec }; }
/** Мир прислал роботов: кто есть, их состояние и что сделали; silent — первая загрузка (только запомнить) */
function applyRobots(R, silent) {
  if (!R) { ROBOTS.clear(); ROBO.held = 0; ROBO.kmwarn = new Set(); ROBO.money = null; return; }
  ROBO.held = (R.guard && R.guard.held) || 0;
  // Деньги на ИИ — сервер присылает только владельцу и админу (не в «смотреть как»)
  ROBO.money = R.money || null;
  ROBO.kmwarn = new Set((R.kmwarn || []).map(plateKey));
  ROBO.link = (R.observer && R.observer.link) || 'off';
  const ids = new Set();
  for (const x of R.list || []) {
    const info = ROBOT_INFO[x.id];
    if (!info) continue;
    ids.add(x.id);
    let r = ROBOTS.get(x.id);
    if (!r) {
      r = { id: x.id, x: info.p[0], y: info.p[1], home: info.p, fly: Boolean(info.fly), path: [], speed: info.fly ? 1.5 : 1.05, dirx: 0, diry: 0,
        moving: false, step: 0, seed: rnd(0, 6), look: null, bubble: null, hit: null, headY: 0, co: null, wait: null, q: [], fx: {}, err: false, card: null };
      ROBOTS.set(x.id, r);
    }
    Object.assign(r, { tier: x.tier, dept: x.dept, n: x.n || null, status: x.status, budget: Boolean(x.budget), money: x.money || null });
    // приостановили посреди дела — сразу на место
    if (!robotLit(r) && (r.co || r.path.length)) { r.co = null; r.wait = null; r.q = []; r.path = []; r.x = r.home[0]; r.y = r.home[1]; r.look = null; }
  }
  for (const id of [...ROBOTS.keys()]) if (!ids.has(id)) ROBOTS.delete(id);
  const fresh = (R.events || []).filter((e) => !RSEEN.has(e.id)).sort((p, q) => String(p.at).localeCompare(String(q.at)));
  for (const e of fresh) {
    RSEEN.add(e.id);
    const r = ROBOTS.get(e.robot);
    if (!r) continue;
    // ❗ над Консультантом — с ошибки ИИ до следующего удачного ответа
    if (e.robot === 'client') r.err = e.act === 'error' ? true : e.act === 'reply' ? false : r.err;
    if (!silent) robotEvent(r, e);
  }
}
/** Дело робота: генератор шагов (как у людей); одно за другим, не больше трёх в очереди */
function robotDo(r, make) { if (r.q.length < 3) r.q.push(make); }
const rGo = (r, to) => { r.path = r.fly ? [to.slice()] : walkRoute([r.x, r.y], to); return () => !r.path.length; };
/** Куда подойти к сотруднику: к его столу со стороны клиента; в серверную не заходим — к её двери */
function nearStaff(a) {
  if (!a || !a.present || a.hidden || zoneOf([a.x, a.y]) !== 'office') return null;
  if (inServerP([a.x, a.y])) return [SRV_DOOR[0], 12.65];
  if (a.home && a.home.client && Math.hypot(a.x - a.home.p[0], a.y - a.home.p[1]) < 0.3) return a.home.client.slice();
  return [a.x + 0.4, a.y + 0.45];
}
/** Подойти (подлететь) к точке, сделать дело на виду и вернуться на место */
function robotVisit(r, to, lookAt, icon, fx) {
  robotDo(r, function* () {
    yield rGo(r, to);
    r.look = lookAt;
    robotSay(r, icon, 2.8);
    if (fx) r.fx[fx] = S.rt + 3;
    yield wait(3);
    r.look = null;
    yield rGo(r, r.home);
  });
}
/** Что видно в Игре на каждое действие (таблица из утверждённого предложения) */
function robotEvent(r, e) {
  if (!robotLit(r) || !animOn('robot')) return;
  if (r.id === 'client') {
    if (e.act === 'reply') r.fx[e.channel === 'telegram' ? 'tg' : 'wa'] = S.rt + 2.5;
    else if (e.act === 'error') robotSay(r, `❗ ${trRu('ошибка ИИ')}`, 3);
  } else if (r.id === 'guard') {
    robotSay(r, e.act === 'held' ? `✋ ${trRu('остановил диалог')}` : e.act === 'released' ? `✅ ${trRu('пропустил')}` : `⛔ ${trRu('заблокировал')}`, 3);
  } else if (r.id === 'inspector' && e.act === 'km') {
    const v = e.plate ? VEH.find((x) => !x.hidden && !x.temp && plateKey(x.plate) === plateKey(e.plate)) : null;
    if (v && (v.slot || v.gspot) && !v.path.length) robotVisit(r, nearPoint(v), [v.x, v.y], `🛞 ${trRu('пробег')}`, 'torch');
    else { robotSay(r, `🛞 ${trRu('пробег')}`); r.fx.torch = S.rt + 3; }
  } else if ((r.id === 'docs' || r.id === 'assistant') && e.act === 'task') {
    const a = e.forId ? STAFF.get(e.forId) : null, to = nearStaff(a);
    const icon = r.id === 'docs' ? '📄' : '💬';
    if (to) robotVisit(r, to, [a.x, a.y], icon, 'work');
    else { robotSay(r, icon); r.fx.work = S.rt + 3; }
  } else if (r.id === 'ledger') { robotSay(r, '🧾'); r.fx.work = S.rt + 3; }
  else if (r.id === 'dispatcher') { robotSay(r, '🗺️'); r.fx.work = S.rt + 3; }
  else if (r.id === 'analyst') { robotSay(r, '🔎'); r.fx.work = S.rt + 3; }
  else if (r.id === 'inspector') { robotSay(r, '📝'); r.fx.torch = S.rt + 2; }
  else if (r.tier === 'head' && e.act === 'council') {
    if (e.batch) councilGather(e.batch);
    robotSay(r, '💬', 3);
  }
}
/** «Спросить всех» в «Совете»: агенты идут к ковру у дивана, встают в круг, потом расходятся */
function councilGather(batch) {
  if (ROBO.gather === batch) return;
  ROBO.gather = batch;
  const list = [...ROBOTS.values()].filter((r) => r.tier === 'head' && robotLit(r));
  list.forEach((r, i) => {
    const ang = (i / list.length) * Math.PI * 2;
    const spot = [RUG_C[0] + Math.cos(ang) * 0.75, RUG_C[1] + Math.sin(ang) * 0.62];
    robotDo(r, function* () {
      yield rGo(r, spot);
      r.look = RUG_C;
      yield wait(9);
      r.look = null;
      yield rGo(r, r.home);
    });
  });
}
/** Наблюдатель: сообщение в рабочей группе — мигает огонёк камеры */
function observerBlink() { const r = ROBOTS.get('observer'); if (r && robotLit(r) && animOn('robot')) r.fx.led = S.rt + 1.2; }
function updateRobots(dt) {
  for (const r of ROBOTS.values()) {
    if (!r.co && r.q.length) { r.co = r.q.shift()(); r.wait = null; }
    if (r.co && (!r.wait || r.wait())) {
      const it = r.co.next();
      if (it.done) { r.co = null; r.wait = null; } else r.wait = it.value || null;
    }
    if (r.path.length) {
      const moved = moveAlong(r, dt, r.speed);
      r.moving = moved > 0;
      r.step += moved * 2.4;
    } else r.moving = false;
  }
}
const robotNear = (x, y, d) => [...ROBOTS.values()].some((r) => !r.fly && Math.hypot(r.x - x, r.y - y) < d);
/** Куда смотрит робот: идёт — по ходу; занят делом — на то, чем занят; иначе — на нас (к камере) */
function robotHeading(r) {
  if (r.moving && (r.dirx || r.diry)) return [r.dirx || 0, r.diry || 0];
  if (r.look) { const dx = r.look[0] - r.x, dy = r.look[1] - r.y, L = Math.hypot(dx, dy); if (L > 0.05) return [dx / L, dy / L]; }
  return r.id === 'guard' ? [0, 1] : [0.7071, 0.7071];
}
/** Роботы для 3D: вид, где стоят, куда смотрят, что светится */
function robots3d() {
  const out = [];
  for (const r of ROBOTS.values()) {
    const h = robotHeading(r), fx = {};
    for (const [k, until] of Object.entries(r.fx)) if (until > S.rt) fx[k] = true;
    out.push({ id: r.id, tier: r.tier, dept: r.dept, x: r.x, y: r.y, hx: h[0], hy: h[1], moving: r.moving, step: r.step, seed: r.seed,
      off: !robotLit(r), budget: r.budget, stop: r.id === 'guard' && ROBO.held > 0, link: r.id === 'observer' ? ROBO.link : null, fx });
  }
  return out;
}
/** Старая графика (2D): простые значки роботов; в 3D — только где робот на экране (нажатия, пузыри) */
function drawRobot(r, sx, sy) {
  sx = Math.round(sx); sy = Math.round(sy);
  const off = !robotLit(r), acc = DEPT_COLOR[r.dept] || '#94a3b8';
  const glow = off ? '#3a3f47' : r.budget ? '#facc15' : acc;
  const W = off ? '#b9bec6' : '#f3f5f8', W2 = off ? '#a3a9b1' : '#d5dbe2', W3 = off ? '#8d939b' : '#b8c0ca', D = '#2b3039', V = '#0d1117';
  const blink = (k) => r.fx[k] > S.rt && Math.sin(S.rt * 18) > 0;
  const { x, y } = r;
  shadowBox(x, y, 0.3, 0.3);
  let top = sy - 14;
  if (r.tier === 'head') {
    const k = r.moving ? Math.floor(r.step * 2) % 2 : 0;
    px(sx - 2, sy - 5, 2, 5 - k, W2); px(sx + 1, sy - 5, 2, 5 - (1 - k), W2);
    px(sx - 3, sy - 11, 7, 6, W); px(sx, sy - 10, 1, 4, off ? W3 : acc);
    px(sx - 4, sy - 10, 1, 4, W2); px(sx + 4, sy - 10, 1, 4, W2);
    px(sx - 3, sy - 17, 7, 5, W); px(sx - 2, sy - 16, 5, 2, V);
    px(sx - 1, sy - 16, 1, 1, glow); px(sx + 1, sy - 16, 1, 1, glow);
    px(sx + 1, sy - 19, 1, 2, D); px(sx + 1, sy - 20, 1, 1, glow);
    top = sy - 21;
  } else if (r.id === 'guard') {
    const stop = ROBO.held > 0;
    px(sx - 1, sy - 12, 3, 12, '#3a414c'); px(sx - 1, sy - 6, 3, 1, '#facc15');
    px(sx - 1, sy - 14, 3, 2, off ? '#3a3f47' : stop ? '#ef4444' : '#22c55e');
    if (stop) for (let i = 0; i < 5; i++) px(sx + 2 + i * 2, sy - 8, 2, 1, i % 2 ? '#ef4444' : '#ffffff');
    else for (let i = 0; i < 4; i++) px(sx + 2 + i, sy - 9 - i * 2, 1, 2, i % 2 ? '#ef4444' : '#ffffff');
    top = sy - 15;
  } else if (r.id === 'observer') {
    px(sx, sy - 15, 1, 15, '#7b828c');
    px(sx - 3, sy - 17, 3, 3, W); px(sx + 1, sy - 17, 3, 3, W);
    const led = off || ROBO.link !== 'ok' ? (off ? '#3a3f47' : '#f59e0b') : blink('led') ? '#bbf7d0' : '#25D366';
    px(sx - 3, sy - 16, 1, 1, led); px(sx + 3, sy - 16, 1, 1, led);
    top = sy - 18;
  } else {
    const fy = r.fly ? Math.round(Math.sin(S.gt * 2 + r.seed) * 1.5) - 8 : 0;
    const body = { client: [0.2, 0.18, 8], docs: [0.28, 0.28, 6], assistant: [0.22, 0.22, 6], ledger: [0.26, 0.2, 7], inspector: [0.24, 0.36, 5], dispatcher: [0.2, 0.18, 8] }[r.id] || [0.22, 0.22, 7];
    isoBox(x, y, body[0], body[1], body[2], W, W2, W3, -fy);
    const hy = sy - body[2] + fy;
    if (r.id === 'client') {
      px(sx - 4, hy - 6, 9, 6, W); px(sx - 3, hy - 5, 7, 4, V); px(sx - 2, hy - 4, 4, 2, '#ffffff');
      px(sx - 5, hy - 4, 1, 1, blink('wa') ? '#bbf7d0' : off ? '#3a3f47' : '#25D366'); px(sx + 5, hy - 4, 1, 1, blink('tg') ? '#bae6fd' : off ? '#3a3f47' : '#2AABEE');
      top = hy - 7;
    } else {
      px(sx - 2, hy - 4, 5, 3, W); px(sx - 1, hy - 3, 3, 1, V);
      px(sx - 1, hy - 3, 1, 1, glow); px(sx + 1, hy - 3, 1, 1, glow);
      if (r.id === 'docs') px(sx - 3, hy + 1, 7, 1, blink('work') ? '#bfdbfe' : off ? '#3a3f47' : '#60a5fa');
      if (r.id === 'ledger') px(sx - 1, hy - 7, 3, 3, blink('work') ? '#ffffff' : '#fbfbf6');
      if (r.id === 'dispatcher') px(sx + 3, hy - 6, 4, 2, blink('work') ? '#ccfbf1' : off ? '#3a3f47' : '#5eead4');
      // ⑦ Аналитик: лупа у головы (ярче, когда сверяет)
      if (r.id === 'analyst') { px(sx + 3, hy - 6, 3, 3, blink('work') ? '#fef9c3' : off ? '#3a3f47' : '#facc15'); px(sx + 4, hy - 5, 1, 1, '#ffffff'); px(sx + 5, hy - 3, 2, 1, W); }
      if (r.id === 'inspector') px(sx + 2, hy - 2, 2, 2, blink('torch') ? '#ffffff' : off ? '#3a3f47' : '#fde68a');
      if (r.id === 'assistant') px(sx - 3, hy + 1, 7, 1, glow);
      top = hy - (r.id === 'ledger' || r.id === 'dispatcher' ? 8 : 5);
    }
  }
  r.hit = [sx - 7, top - 1, sx + 7, sy + 2];
  r.headY = top;
}
/** Поверх картинки: пузыри роботов, ⏸ (приостановлен), 💸 (кончился лимит), ❗ (ошибка ИИ), ⚠️ над машиной со странным пробегом */
function robotsOverlay() {
  ctx.textAlign = 'center';
  for (const r of ROBOTS.values()) {
    if (!r.hit) continue;
    const head = scr([(r.hit[0] + r.hit[2]) / 2, r.headY]);
    if (r.bubble && r.bubble.until > S.rt) { ctx.textAlign = 'left'; drawBubble(head[0], head[1], r.bubble.text, true); ctx.textAlign = 'center'; continue; }
    const mark = !robotLit(r) ? '⏸' : r.budget ? '💸' : r.err ? '❗' : '';
    if (!mark) continue;
    ctx.font = '13px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
    ctx.fillText(mark, head[0], head[1] - 3);
  }
  if (ROBO.kmwarn.size && ROBOTS.has('inspector')) {
    ctx.font = '15px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
    for (const v of VEH) {
      if (v.hidden || !v.hit || !ROBO.kmwarn.has(plateKey(v.plate))) continue;
      const p = scr([(v.hit[0] + v.hit[2]) / 2, v.hit[1]]);
      ctx.fillText('⚠️', p[0], p[1] - 4 - Math.abs(Math.sin(S.rt * 2.5)) * 3);
    }
  }
  ctx.textAlign = 'left';
}
/* карточка робота: что сделал сегодня — с сервера (по правам смотрящего) */
const ROBOT_ACT = {
  reply: trRu('ответил клиенту'), error: trRu('ошибка ИИ'), held: trRu('остановил диалог'), released: trRu('пропустил диалог'), blocked: trRu('заблокировал собеседника'),
  km: trRu('записал пробег'), council: trRu('ответил в «Совете»')
};
const ROBOT_TASK = { docs: trRu('распознал для сотрудника'), assistant: trRu('ответил сотруднику'), ledger: trRu('нашёл деньги в сообщении'),
  inspector: trRu('разобрал заметку о технике'), dispatcher: trRu('разобрал сообщения курьеров'), analyst: trRu('сверил данные') };
const robotActRu = (r, act) => (act === 'task' ? ROBOT_TASK[r.id] || trRu('задача ИИ') : ROBOT_ACT[act] || act);
async function loadRobotCard(r) {
  const p = new URLSearchParams({ id: r.id });
  if (DESK.as) p.set('as', DESK.as);
  if (DESK.as && DESK.who) p.set('who', String(DESK.who));
  r.card = { loading: true };
  try {
    const res = await fetch(`/api/staff/game/robot?${p}`, { credentials: 'same-origin', cache: 'no-store' });
    r.card = res.ok ? await res.json() : { failed: true };
  } catch (err) { r.card = { failed: true }; }
  if (S.selected && S.selected.kind === 'robot' && S.selected.e === r && card) card.innerHTML = cardHtml(S.selected);
}
function robotCardHtml(r, x) {
  const info = ROBOT_INFO[r.id], c = r.card;
  const st = !robotLit(r) ? [trRu('приостановлен'), 'pause'] : r.budget ? [trRu('кончился лимит на месяц'), 'warn'] : [trRu('работает'), 'free'];
  const sub = `${TIER_RU[r.tier] || ''}${r.dept && DEPT_RU[r.dept] ? ` · ${DEPT_RU[r.dept]}` : ''}`;
  let body = '';
  if (!c || c.loading) body = `<p class="gm-empty">${trRu('Загружаю…')}</p>`;
  else if (c.failed) body = `<p class="gm-empty">${trRu('Не удалось загрузить — попробуйте ещё раз.')}</p>`;
  else {
    const counts = Object.entries(c.counts || {}).map(([act, n]) => `<dt>${esc(robotActRu(r, act))}</dt><dd><b>${n}</b></dd>`).join('');
    const extra = [];
    if (c.observer) {
      extra.push(`<dt>${trRu('Связь')}</dt><dd>${esc({ ok: trRu('на связи'), wait: trRu('ждём связи'), lost: trRu('нет связи'), off: trRu('не подключён') }[c.observer.link] || c.observer.link)}</dd>`,
        `<dt>${trRu('Сообщений групп сегодня')}</dt><dd><b>${c.observer.today}</b></dd>`);
    }
    if (c.guard) extra.push(`<dt>${trRu('Ждут вашего решения')}</dt><dd><b>${c.guard.held}</b></dd>`);
    if (c.kmwarn !== undefined) extra.push(`<dt>${trRu('Странный пробег')}</dt><dd><b>${c.kmwarn}</b></dd>`);
    if (c.cost) extra.push(`<dt>${trRu('Расход ИИ')}</dt><dd>$${Number(c.cost.todayUsd || 0).toFixed(2)} ${trRu('сегодня')} · $${Number(c.cost.monthUsd || 0).toFixed(2)} ${trRu('за месяц')}</dd>`);
    const last = (c.last || []).map((e) => {
      const who = e.forId && STAFF.get(e.forId) ? ` · ${esc(STAFF.get(e.forId).name)}` : '';
      const ch = e.channel ? ` · ${e.channel === 'telegram' ? 'Telegram' : 'WhatsApp'}` : '';
      return `<li>${esc(hm(e.at))} — ${esc(robotActRu(r, e.act))}${e.plate ? ` · ${esc(e.plate)}` : ''}${ch}${who}</li>`;
    }).join('');
    const none = `<dt>${trRu('Сегодня')}</dt><dd>${trRu('действий пока нет')}</dd>`;
    body = `<dl>${counts || none}${extra.join('')}</dl>${last ? `<h4 class="gm-rh">${trRu('Последние действия')}</h4><ul class="gm-rlast">${last}</ul>` : ''}`;
  }
  const team = Boolean(portal && portal.hasTab('team') && portal.openTeamMember);
  const acts = [
    team ? `<button type="button" class="gm-act" data-gm-robot-open="${esc(r.id)}">🪪 ${trRu('Открыть в «Персонале»')}</button>` : '',
    team && r.tier === 'head' && portal.askCouncil ? `<button type="button" class="gm-act" data-gm-robot-ask="${esc(r.dept)}">💬 ${trRu('Спросить в «Совете»')}</button>` : ''
  ].join('');
  return `${x}<div class="gm-sub">${esc(sub)}</div><h2>${info.icon} ${esc(robotName(r))}</h2>
    <span class="gm-pill gm-${st[1]}">${esc(st[0])}</span>${body}${acts ? `<div class="gm-vacts">${acts}</div>` : ''}
    <div class="gm-note2">${trRu('Робот двигается только по записям портала — тем же, что в журнале «Персонала». Нет записи — стоит на месте.')}</div>`;
}
/** Доллары для расхода на ИИ: $12, $3.40 */
const aiUsd = (v) => { const n = Math.round((Number(v) || 0) * 100) / 100; return `$${n % 1 ? n.toFixed(2) : String(n)}`; };
/** 80 % лимита и больше — оранжевый, лимит кончился — красный (лимит 0 — своего нет) */
const aiLevel = (spent, limit) => (limit > 0 ? (spent >= limit ? 'bad' : spent >= limit * 0.8 ? 'warn' : '') : '');
/** Колонки «Лимит/мес» и «Потрачено» ($): скрипт-ботам ИИ не нужен — «—»; без своего лимита — «общий» */
function robotMoneyCells(r) {
  const m = r.money;
  if (!m) return '<td class="gm-rm">—</td><td class="gm-rm">—</td>';
  const limit = Number(m.limitUsd) || 0;
  const spent = Number(m.monthUsd) || 0;
  const level = aiLevel(spent, limit);
  return `<td class="gm-rm">${limit > 0 ? aiUsd(limit) : esc(trRu('общий'))}</td><td class="gm-rm${level ? ` gm-${level}` : ''}">${aiUsd(spent)}</td>`;
}
/** Строка в шапке панели: весь расход на ИИ за месяц из общего лимита («Настройки») */
function robotsMoneyLine() {
  const m = ROBO.money;
  if (!m) return '';
  const limit = Number(m.limitUsd) || 0;
  const level = aiLevel(Number(m.monthUsd) || 0, limit);
  const of = limit > 0 ? trRu('из {limit} общего лимита', { limit: aiUsd(limit) }) : trRu('общего лимита нет');
  return `<br>💰 ${trRu('ИИ за месяц:')} <b class="gm-rmt${level ? ` gm-${level}` : ''}">${aiUsd(m.monthUsd)}</b> ${esc(of)}`;
}
/** Блок слева у владельца и админа: ИИ-сотрудники — строкой на каждого; нажатие — к роботу и его карточка */
function robotsTable() {
  const list = ROBOT_ORDER.map((id) => ROBOTS.get(id)).filter(Boolean);
  if (!list.length) return '';
  const pay = Boolean(ROBO.money);
  const rows = list.map((r) => {
    const st = !robotLit(r) ? [trRu('приостановлен'), 'idle'] : r.budget ? [trRu('нет лимита'), 'warn'] : r.co || r.q.length ? [trRu('занят делом'), 'info'] : [trRu('на месте'), 'ok'];
    const name = `<i style="background:${DEPT_COLOR[r.dept] || '#94a3b8'}"></i>${ROBOT_INFO[r.id].icon} ${esc(robotName(r))}`;
    const tier = esc(TIER_RU[r.tier] || '');
    // С деньгами тип — мелкой строкой под именем (колонка не влезает в блок), на телефоне его нет
    const who = pay ? `<td>${name}<small class="gm-rtier">${tier}</small></td>` : `<td>${name}</td><td>${tier}</td>`;
    return `<tr data-gm-robot="${esc(r.id)}">${who}<td class="gm-ust gm-${st[1]}">${esc(st[0])}</td>${pay ? robotMoneyCells(r) : ''}</tr>`;
  }).join('');
  const head = pay ? `<thead><tr><th></th><th></th><th class="gm-rm">${esc(trRu('Лимит/мес'))}</th><th class="gm-rm">${esc(trRu('Потрачено'))}</th></tr></thead>` : '';
  return `<table class="gm-tt gm-rtt${pay ? ' gm-rtt--pay' : ''}">${head}<tbody>${rows}</tbody></table>`;
}

/* --- 1. агент привёз клиента --- */
const AGENT_WAIT = new Map(); // № заявки → клиент агента (ждёт на диване, пока заявку не возьмут)
const SOFA = [{ p: [12.0, 13.28], who: null }, { p: [12.0, 13.92], who: null }];   // на подушках дивана
const seatFree = (s) => !s.who || s.who.gone || !s.who.present;
const AGENT_LOOK = { skin: '#e0ac7e', hair: '#1b1410', shirt: '#2f6fd0', pants: '#2c3e50' };
function agentArrive(items) {
  const e = items[0];
  const v = { id: `agent${e.requestId}`, model: trRu('машина агента'), type: 'car', body: 'sedan', color: '#2f6fd0', plate: '', x: RN.E3[0], y: RN.E3[1], ox: 0, oy: 0,
    dir: 'x', sgn: -1, z: 0, path: [], cb: null, node: null, prev: null, speed: 1.9, status: 'agent', temp: true, hidden: false, rider: null, claim: true };
  VEH.push(v);
  play('agentCar', [], () => agentScene(v, e, items.length));
}
function* agentScene(v, e, n) {
  yield drive(v, [RN.E2.slice(), [34.6, 24.5]]);
  v.dir = 'x'; v.sgn = -1;
  const tag = `№${e.requestId}${n > 1 ? ` ×${n}` : ''}`;
  const ag = newPerson({ kind: 'agentp', name: trRu('Агент'), look: AGENT_LOOK, present: true, x: 34.45, y: 24.95, speed: 1.1, req: e.requestId });
  const c = newClient({ x: 34.1, y: 24.15, req: e.requestId });
  bubble(ag, '👋', 2.6); bubble(c, tag, 90);
  AGENT_WAIT.set(e.requestId, c);
  const seat = SOFA.find(seatFree) || SOFA[0];
  seat.who = c;
  const w = walk(c, walkRoute([c.x, c.y], seat.p));
  yield wait(1.6);
  bubble(ag, '🙂', 1.6);
  yield wait(1.2);
  removePerson(ag);
  play('agentAway', [], function* () {
    yield drive(v, [RN.E2.slice(), RN.E3.slice()]);
    const i = VEH.indexOf(v); if (i >= 0) VEH.splice(i, 1);
  });
  yield w;
  c.pose = 'sit'; c.face = 1; c.back = false;
  const until = S.gt + 180;
  while (!c.taken && S.gt < until) { bubble(c, tag, 3.2); yield wait(3); }
  if (seat.who === c) seat.who = null;
  c.pose = 'stand';
  AGENT_WAIT.delete(e.requestId);
  const m = c.taken && deskOf(c.taker) && c.taker.home.client ? c.taker : null;
  if (m && m.present && !m.hidden) {
    yield walk(c, walkRoute([c.x, c.y], m.home.client));
    c.pose = 'sit'; c.back = true; c.face = 1;
    for (let i = 0; i < 2; i++) { bubble(c, '💬', 1.4); yield wait(1.4); bubble(m, '💬', 1.4); yield wait(1.4); }
    floatText(anchor(c, 12), trRu('✓ в работе'), '#7fd3ff');
    yield wait(0.8);
    c.pose = 'stand'; c.back = false;
  } else bubble(c, c.taken ? '✅' : '⏳', 2);
  yield walk(c, walkRoute([c.x, c.y], WN.GT));
  yield walk(c, [ENTRY]);
  removePerson(c);
}
function agentCoins(items) {
  const gate = up(iso(34.2, 24.5), 10);
  flyCoins(anchor(SAFES_OBJ.op, 0), gate, Math.min(9, 4 + items.length));
  floatText(gate, `+${money(sumThb(items))} 🤝${xN(items)}`, '#7dff9b');
}

/* --- 2. деньги в сейф --- */
function safeAnim(items) {
  const e = items[0];
  const id = /deposit|залог/i.test(e.kind || '') ? 'dep' : 'op';
  const safe = anchor(SAFES_OBJ[id], 0);
  const a = hereStaff(e.staffId);
  const who = a ? anchor(a, 8) : doorPoint();
  const sum = sumThb(items);
  if (e.dir === 'out') { flyCoins(safe, who, 5); floatText(safe, `−${money(sum)}${xN(items)}`, '#ff8a80'); return; }
  if (!e.method || e.method === 'cash') {
    flyIcon(items.length > 1 ? '💵💵' : '💵', who, safe, () => { burst(safe, ['#7dff9b', '#f2c94c', '#ffffff'], 10); sound('coin'); }, 1.1);
  } else flyCoins(who, safe, 5);
  floatText(who, `+${money(sum)}${xN(items)}`, '#7dff9b');
  if (a) bubble(a, '💰', 1.4);
}

/* --- 3. монеты инвестору: над его машиной --- */
function investAnim(items) {
  const v = vehByPlate(items[0].plate);
  if (!v || v.hidden || !v.hit) return;
  const p = [v.sx, v.headY];
  for (let i = 0; i < 5; i++) FLY.push({ kind: 'coin', a: [p[0] + rnd(-6, 6), p[1] + 8], b: [p[0] + rnd(-4, 4), p[1] - 16], t: -i * 0.12, dur: 0.9, h: 10, onEnd: null });
  floatText([p[0], p[1] - 6], `+฿${xN(items)}`, '#ffd34d');
  sound('coin');
}

/* --- 5. курьер: доставка или забор у клиента — за край карты и обратно --- */
const COURIER_END = ['NW3', 'W40', 'S5', 'F50', 'BX'];
function courierAnim(items) {
  const e = items[0];
  // курьер отдыхает — его позовут (с пляжа или с перерыва), потом поедет
  const list = staffList().filter((x) => x.role === 'delivery' && present(x) && ['work', 'rest', 'break', 'wait', 'roam', 'act'].includes(x.state) && !queued(x));
  const a = list.find((x) => e.staffId && x.sid === e.staffId);
  if (!a) return;
  play('courier', [a], () => courierTrip(a, e, items.length));
}
function* courierTrip(a, e, n) {
  const pickup = e.kind === 'pickup_task' || e.kind === 'return';
  const v = staffBike(a);
  if (!v.pslot) bikeToPark(v);
  const slot = v.pslot;
  bubble(a, `🛵 ${pickup ? trRu('забрать технику') : trRu('доставка')}${n > 1 ? ` ×${n}` : ''}`, 2.4);
  yield walk(a, walkRoute([a.x, a.y], [v.x + 0.55, v.y + 0.2]));
  a.hidden = true; v.rider = a;
  const route = [[9.6, v.y], [9.3, 19.5], ...bfs(RE, 'Wn', pick(COURIER_END)).map((k) => RN[k].slice())];
  yield drive(v, route);
  v.hidden = true;
  yield wait(rnd(12, 22));
  v.hidden = false;
  yield drive(v, [...route.slice(0, -1).reverse(), slot ? [slot.x, slot.y] : [9.95, 16.5]]);
  v.rider = null; v.dir = 'x'; v.sgn = 1;
  a.hidden = false; a.x = v.x + 0.55; a.y = v.y + 0.2;
  bubble(a, pickup ? '🔑' : '✅', 2);
  yield walk(a, walkRoute([a.x, a.y], a.home.p, a.home.via));
  a.pose = a.home.pose; a.face = a.home.face;
}

/* --- 7. вспышка фото: новый пост у маркетолога --- */
function photoFlash(items) {
  const mk = staffList().find((x) => x.role === 'marketing' && x.present && !x.hidden);
  const at = mk ? anchor(mk, 8) : doorPoint();
  FLASH.push({ at, t: 0 });
  if (mk) bubble(mk, `📸 ${trRu('новый пост')}${xN(items)}`, 2.8);
  floatText([at[0], at[1] - 8], `✨ ${String(items[0].name || '').slice(0, 24)}`, '#ffd6ff');
  sound('blip');
}

/* --- 8. бот отвечает клиенту --- */
function botReply(items) {
  guestChat(items[0].channel);
  later(1.3, () => {
    if (S.anim === 'off') return;
    robotSay(ROBOTS.get('client'), `💬 ${trRu('бот ответил')}${xN(items)}`, 2.8);
    sound('blip');
  });
}

/* --- 10. перерыв: на диван в офисе или на шезлонг --- */
function* takeBreak(a) {
  a.state = 'break';
  if (a.home.desk) DESKS[a.home.desk].on = false;
  const sofa = SOFA.find(seatFree);
  const lounger = BEACH.filter((x) => x.kind === 'lie' && !x.who);
  const spot = sofa || (lounger.length ? pick(lounger) : null);
  if (spot) spot.who = a;
  a.pose = 'stand';
  bubble(a, '☕', 2);
  if (spot) yield stroll(a, walkRoute([a.x, a.y], spot.p));
  a.pose = spot && spot.kind === 'lie' ? 'lie' : 'sit'; a.face = 1; a.back = false;
  yield () => a.wanted || !a.present || !a.onBreak;
  if (spot && spot.who === a) spot.who = null;
  a.pose = 'stand';
  if (!a.present) return;
  bubble(a, '💪', 1.5);
  yield stroll(a, walkRoute([a.x, a.y], a.home.p, a.home.via), 1.6);
  a.pose = a.home.pose; a.face = a.home.face; a.state = 'work';
}

/* ---------- сценарии ---------- */
const RUN = [], QUEUE = [];
// Эти сцены уступают человека любой другой: отдых, перерыв, ожидание, прогулка с телефоном, дело у техники
const SOFT_SCENES = new Set(['rest', 'break', 'idle', 'roam', 'act', 'rack', 'pause', 'fix', 'stroll']);
// Просто жизнь на карте, не факт из портала: в «Команде» за них статус не показываем
const DECOR_SCENES = new Set(['rack', 'pause', 'fix', 'stroll']);
function play(name, need, make) { QUEUE.push({ name, need: [...new Set(need.filter(Boolean))], make }); }
function tryStart() {
  for (let i = 0; i < QUEUE.length; i++) {
    const q = QUEUE[i];
    if (q.need.every((a) => !a.busy)) {
      QUEUE.splice(i--, 1);
      const sc = { name: q.name, actors: q.need, gen: q.make(), wait: null };
      q.need.forEach((a) => { a.busy = sc; a.wanted = false; });
      RUN.push(sc);
    } else q.need.forEach((a) => { if (a.busy && SOFT_SCENES.has(a.busy.name)) a.wanted = true; });
  }
}
function stepScenarios() {
  for (let i = 0; i < RUN.length; i++) {
    const sc = RUN[i];
    for (let guard = 0; guard < 10; guard++) {
      if (sc.wait && !sc.wait()) break;
      let r;
      try { r = sc.gen.next(); } catch (e) { console.warn('scenario', sc.name, e); r = { done: true }; }
      if (r.done) { sc.actors.forEach((a) => { if (a.busy === sc) a.busy = null; }); RUN.splice(i--, 1); break; }
      sc.wait = r.value || null;
    }
  }
}
const wait = (sec) => { const end = S.gt + sec; return () => S.gt >= end; };
// Анимации выключены — сотрудники и их скутеры сразу на месте (без прогулок)
const jump = (e, pts) => { const p = pts[pts.length - 1]; if (p) { e.x = p[0]; e.y = p[1]; } e.path = []; return () => true; };
const walk = (a, pts, mul = 1) => { if (S.anim === 'off' && a.kind === 'staff') return jump(a, pts); a.path = pts.map((p) => p.slice()); a.speedMul = mul; return () => !a.path.length; };
const drive = (v, pts) => { if (S.anim === 'off' && v.staffOf) return jump(v, pts); v.cb = null; v.path = pts.map((p) => p.slice()); return () => !v.path.length; };
// Перерыв и отдых — «не важные» анимации: при «только важные» человек сразу на диване или шезлонге
const stroll = (a, pts, mul = 1) => (animOn('rest') ? walk(a, pts, mul) : jump(a, pts));
const both = (...ws) => () => ws.every((w) => w());
const flag = () => { const f = { done: false }; f.wait = () => f.done; return f; };

const present = (a) => a && a.present && a.state !== 'leaving' && a.state !== 'off';
const managers = () => staffList().filter((a) => officeRole(a.role) && present(a));
/** Кто разбирает новые заявки: менеджеры на месте (нет их — админ и владелец на месте) */
function salesTeam() {
  const sales = managers().filter((a) => a.role === 'manager');
  return (sales.length ? sales : managers()).sort((p, q) => p.sid - q.sid);
}
/** За стол с клиентом садится только тот, кто действительно оформил (офисная роль и на месте) */
const deskOf = (who) => (who && officeRole(who.role) && present(who) ? who : null);
const queued = (a) => QUEUE.some((q) => q.need.includes(a));
const CLIENT_LOOKS = [
  { skin: '#f1c9a5', hair: '#d9b25a', shirt: '#f39c12', pants: '#3b6ea5' }, { skin: '#e0ac7e', hair: '#1b1410', shirt: '#ffffff', pants: '#2c3e50' },
  { skin: '#c68a5e', hair: '#2d1d12', shirt: '#e84393', pants: '#34495e' }, { skin: '#f5d0b0', hair: '#8b4b23', shirt: '#00b894', pants: '#dfe6e9' },
  { skin: '#8d5a3b', hair: '#111111', shirt: '#fdcb6e', pants: '#2d3436' }, { skin: '#f3c7a1', hair: '#e8e1c4', shirt: '#74b9ff', pants: '#636e72' }
];
const ENTRY = [36.5, 24.6];
function newClient(extra = {}) {
  return newPerson({ kind: 'client', name: trRu('Клиент'), look: pick(CLIENT_LOOKS), speed: 1.15, present: true, x: ENTRY[0], y: ENTRY[1], ...extra });
}
function removePerson(a) { a.gone = true; const i = PEOPLE.indexOf(a); if (i >= 0) PEOPLE.splice(i, 1); }
// точки в зале офиса: не у двери серверной и не лицом в стену
const SHOWROOM = [[14.3, 14.3], [15.2, 13.3], [16.6, 13.8], [13.7, 13.6], [17.3, 14.3]];
const ROOM_MID = { x: 15.6, y: 13.6 };   // середина зала — туда и смотрят

/* --- приход и уход (отметки в группе WhatsApp, как табель) --- */
function* arrive(a) {
  a.present = true; a.state = 'arriving'; a.hidden = true;
  // едет из дома на острове на своём скутере
  const v = staffBike(a);
  if (!v.atHouse) bikeToHouse(v, a);
  const h = v.atHouse;
  h.v = null; v.atHouse = null; v.mode = null;
  const slot = STAFFPARK.find((s) => !s.v) || STAFFPARK[0];
  slot.v = v; v.pslot = slot; v.rider = a;
  yield drive(v, [...houseToNode(h, 'Wn'), [9.3, 19.5], [9.6, slot.y], [slot.x, slot.y]]);
  v.rider = null; v.dir = 'x'; v.sgn = 1;
  a.hidden = false; a.x = slot.x + 0.55; a.y = slot.y + 0.2; a.pose = 'stand';
  bubble(a, '👋');
  yield wait(0.6);
  if (a.role === 'service') {
    yield walk(a, walkRoute([a.x, a.y], [11.75, 21.3]));
    bubble(a, '🔧'); a.carry = 'tool'; yield wait(0.8);
  } else {
    yield walk(a, walkRoute([a.x, a.y], DOOR.out));
    a.back = true; bubble(a, '🚪', 1.2); DOOR.hold = S.gt + 1.6; sound('ding');
    yield wait(0.9);
    yield walk(a, [DOOR.in, [19.2, 11.2]]);
    a.back = true; yield wait(0.7);
    if (a.role === 'marketing') { bubble(a, '📣'); a.pose = 'megaphone'; } else a.carry = 'doc';
  }
  yield walk(a, walkRoute([a.x, a.y], a.home.p, a.home.via));
  a.carry = null; a.pose = a.home.pose; a.face = a.home.face; a.back = false;
  a.state = 'work';
  feed(`${a.name} ${trRu('на рабочем месте')}`, trRu('анимация прихода'), '💼');
}
function* leave(a) {
  a.state = 'leaving';
  if (a.home.desk) DESKS[a.home.desk].on = false;
  bubble(a, '👋');
  // уезжает домой: скутер остаётся у дома на острове до следующей смены
  const v = staffBike(a);
  if (v.atHouse) bikeToPark(v);
  yield walk(a, walkRoute([a.x, a.y], [v.x + 0.55, v.y + 0.2]));
  a.hidden = true; v.rider = a;
  if (v.pslot) { v.pslot.v = null; v.pslot = null; }
  const h = staffHouse(a);
  h.v = v;
  yield drive(v, [[9.6, v.y], [9.3, 19.5], ...houseToNode(h, 'Wn').reverse(), h.spot.slice()]);
  v.rider = null;
  parkAtHouse(v, h, 'home');
  a.hidden = true; a.state = 'off';
}
/* --- «не на связи»: 45 минут без действий — санук, на пляж (очередь задач видна над головой) --- */
const BEACH_SPOTS = () => BEACH;
function* rest(a) {
  a.state = 'rest';
  const spots = BEACH.filter((s) => !s.who);
  const spot = spots.length ? pick(spots) : BEACH[0];
  spot.who = a;
  if (a.home.desk) DESKS[a.home.desk].on = false;
  a.pose = 'stand';
  yield stroll(a, walkRoute([a.x, a.y], spot.p));
  a.pose = spot.kind === 'swim' ? 'swim' : 'lie';
  if (spot.kind === 'swim') sound('splash');
  yield () => a.wanted || !a.present;
  spot.who = null;
  a.pose = 'stand';
  if (!a.present) return;
  bubble(a, '🏃', 1.5);
  yield stroll(a, walkRoute([a.x, a.y], a.home.p, a.home.via), 2.2);
  a.pose = a.home.pose; a.face = a.home.face; a.state = 'work';
}

/* --- «живой» персонаж: режим по работе в портале (сервер: mode, act, live) ---
 * pc — за своим местом; phone — с телефоном ходит по территории; still и work — на своём месте;
 * wait — 15 минут без действий: кофе на диване или в шоуруме; away — 45 минут: «не на связи», пляж.
 * Дело (act) — фото техники, осмотр повреждений, ремонт, клиент у стойки — важнее режима:
 * не меньше 20 секунд и не дольше 3 минут, потом персонаж возвращается к своему режиму. */
// Куда человек идёт «по режиму». Есть задачи в очереди — на пляж не уходит и на диване не сидит: ждёт у своего места
// (механик — в сервисе, админ — в серверной), иногда кофе и курилка с коллегами, прогулка по парковке и офису.
// На пляж — только без дел и без задач. Механик и без задач не сидит на диване: его место — в сервисе
function wantState(a) {
  const m = modeOf(a), q = a.tasks.length > 0;
  if (m === 'away') return q ? 'work' : 'rest';
  if (m === 'wait') return q || a.role === 'service' ? 'work' : 'wait';
  if (m === 'phone') return 'roam';
  return 'work';
}
const ACT_MIN_S = 20, ACT_FACT_S = 26, ACT_MAX_S = 180;
function modeOf(a) {
  if (a.mode) return a.mode;
  // сервер без режима (старая версия): по времени без действий
  const idle = idleMin(a);
  return idle === null ? 'work' : idle >= 45 ? 'away' : idle >= 15 ? 'wait' : 'work';
}
function* waitScene(a) {
  a.state = 'wait';
  if (a.home.desk) DESKS[a.home.desk].on = false;
  const sofa = SOFA.find(seatFree);
  if (sofa) sofa.who = a;
  a.pose = 'stand'; a.carry = 'cup';
  bubble(a, '☕', 2);
  yield stroll(a, walkRoute([a.x, a.y], sofa ? sofa.p : pick(SHOWROOM)));
  a.pose = sofa ? 'sit' : 'stand'; a.face = 1; a.back = false;
  if (!sofa) faceTo(a, ROOM_MID);
  yield () => a.wanted || !a.present || wantState(a) !== 'wait';
  if (sofa && sofa.who === a) sofa.who = null;
  a.pose = 'stand'; a.carry = null;
  if (!a.present) return;
  // ещё дольше без дел — сразу на пляж, не заходя на своё место; иначе — снова за работу (на место идёт сам)
  if (!a.wanted && wantState(a) === 'rest') { a.restAt = nowMs(); yield* rest(a); return; }
  a.state = 'work';
}
function roamPoints(a) {
  const pts = VEH.filter((v) => v.slot && !v.claim && !v.hidden && !v.path.length).slice(0, 40).map(nearPoint);
  if (a.role === 'service') pts.push([11.75, 21.3], [12.6, 21.3]);
  pts.push(DOOR.out.slice(), ...SHOWROOM.slice(0, 3));
  return pts;
}
// Идти, пока не позвали: позвали (дело, уход, режим сменился) — останавливается сразу, а не в конце пути
function* walkUntil(a, pts, mul, stop) {
  const done = walk(a, pts, mul);
  yield () => done() || stop();
  if (stop()) a.path = [];
}
function* roam(a) {
  a.state = 'roam';
  if (a.home.desk) DESKS[a.home.desk].on = false;
  a.pose = 'phone';
  bubble(a, '📱', 1.6);
  const stop = () => a.wanted || !a.present || modeOf(a) !== 'phone';
  for (let i = 0; i < 40 && !stop(); i++) {
    yield* walkUntil(a, walkRoute([a.x, a.y], pick(roamPoints(a))), 0.75, stop);
    if (stop()) break;
    a.pose = 'phone';
    if (Math.random() < 0.45) bubble(a, pick(['📱', '💬', '📋', '👍']), 1.6);
    const until = S.gt + rnd(6, 12);
    yield () => S.gt >= until || stop();
  }
  a.pose = 'stand';
  if (a.present) a.state = 'work';
}

/* --- админ в серверной: сидит за компьютером; время от времени — к стойке, иногда — на кофе или в курилку ---
 * Подход к стойке — когда он на месте (за ПК, портал открыт или работает вне портала). Кофе и курилка — только
 * когда он не печатает в портале прямо сейчас и у него нет задач; с ним идут свободные механик и менеджер
 * (тоже без задач и не за порталом). Анимации «только важные» или выключены — сидит на месте. */
function srvRoutine(a, m) {
  if (a.srvNext === undefined) { a.srvNext = S.gt + rnd(8, 20); a.pauseNext = S.gt + rnd(90, 200); }
  const mayPause = a.pauseKind || (['work', 'still'].includes(m) && !a.tasks.length) || IDLE_MODES.includes(m);
  if (S.gt >= a.pauseNext && animOn('pause') && mayPause && (a.pauseKind || pauseFree())) {
    a.pauseNext = S.gt + rnd(360, 600);
    startPause(a, a.pauseKind);
    a.pauseKind = null;
    return;
  }
  if (S.gt >= a.srvNext && animOn('server')) {
    a.srvNext = S.gt + rnd(25, 60);
    play('rack', [a], () => rackScene(a));
  }
}
function* rackScene(a) {
  a.state = 'rack';
  const stop = () => a.wanted || !a.present || !a.onShift;
  const rx = pick(SRV_RACKS);
  a.pose = 'stand';
  yield* walkUntil(a, walkRoute([a.x, a.y], [rx, SRV_FRONT]), 0.8, stop);
  if (!stop()) {
    // лицом к стойке: обычно нажимает пару кнопок, иногда переключает кабель (искры у разъёма)
    a.face = 1; a.back = true;
    const cable = Math.random() < 0.3;
    a.pose = cable ? 'cable' : 'press';
    const until = S.gt + (cable ? rnd(3, 5) : rnd(2.2, 3.6));
    yield () => S.gt >= until || stop();
  }
  a.pose = 'stand';
  if (a.state === 'rack') a.state = 'work';   // на стул вернётся сам (updatePerson)
}
/* --- механик в гараже: его место — в сервисе. Время от времени — к технике в ремонте (статус «в сервисе»):
 * ключ в руке, искры на подъёмнике; иначе — к стеллажу с инструментом или к шинам. Чинит только то, что
 * действительно в сервисе: свободную технику не трогает. Анимации «только важные» или выключены — стоит на месте. */
const MECH_SPOTS = [
  { p: [11.7, 21.3], look: { x: 11.25, y: 21.3 }, pose: 'press', icon: ['🔧', '🔩'] },    // стеллаж: берёт инструмент
  { p: [15.9, 24.5], look: { x: 16.3, y: 24.45 }, pose: 'repair', icon: ['🛞', '🔧'] }     // шины
];
function mechRoutine(a, m) {
  if (a.fixNext === undefined) { a.fixNext = S.gt + rnd(3, 8); a.pauseNext = S.gt + rnd(120, 260); }
  if (S.gt < a.fixNext) return;
  // давно без действий в портале: иногда сам зовёт коллег на кофе или в курилку, иногда проходит по парковке
  if (IDLE_MODES.includes(m) && animOn('pause') && S.gt >= a.pauseNext && pauseFree()) {
    a.pauseNext = S.gt + rnd(300, 540); a.fixNext = S.gt + rnd(5, 12);
    startPause(a);
    return;
  }
  if (!animOn('lift')) return;
  a.fixNext = S.gt + rnd(5, 12);   // столько стоит у своего места между делами
  if (IDLE_MODES.includes(m) && animOn('pause') && Math.random() < 0.12) { play('stroll', [a], () => strollScene(a, true)); return; }
  play('fix', [a], () => fixScene(a));
}
/* --- давно без действий в портале, но есть задачи: у своего места, иногда кофе и курилка с коллегами,
 * иногда проходит по парковке или по офису и возвращается. Просто жизнь на карте: в «Команде» статус не меняется --- */
const IDLE_MODES = ['wait', 'away'];
const PLAN_MS = 60 * 60000;   // выдача или возврат по плану ближе часа — задача у выдачи и приёма
function hangRoutine(a) {
  if (a.hangNext === undefined) a.hangNext = S.gt + rnd(8, 20);
  if (S.gt < a.hangNext || !animOn('pause')) return;
  a.hangNext = S.gt + rnd(30, 60);
  if (Math.random() < 0.35 && pauseFree()) startPause(a);
  else play('stroll', [a], () => strollScene(a));
}
function* strollScene(a, lotOnly) {
  a.state = 'stroll';
  if (a.home.desk) DESKS[a.home.desk].on = false;
  const stop = () => a.wanted || !a.present || !a.onShift;
  const office = !lotOnly && Math.random() < 0.5;
  const pts = office ? SHOWROOM : LOT_SPOTS;
  a.pose = 'stand';
  try {
    for (const p of [...pts].sort(() => Math.random() - 0.5).slice(0, 2)) {
      yield* walkUntil(a, walkRoute([a.x, a.y], p), 0.75, stop);
      if (stop()) break;
      faceTo(a, office ? ROOM_MID : { x: p[0], y: p[1] - 1 });
      if (Math.random() < 0.3) bubble(a, pick(['🙂', '👀', '📱']), 1.4);
      const until = S.gt + rnd(3, 6);
      yield () => S.gt >= until || stop();
      if (stop()) break;
    }
  } finally {
    a.pose = 'stand';
    if (a.state === 'stroll') a.state = 'work';   // на своё место вернётся сам (updatePerson)
  }
}
function* fixScene(a) {
  a.state = 'fix';
  const stop = () => a.wanted || !a.present || !a.onShift;
  const cars = VEH.filter((v) => v.status === 'service' && !v.staffOf && !v.hidden && !v.claim && !v.path.length && (LIFT.v === v || v.gspot));
  try {
    a.pose = 'stand';
    if (cars.length && Math.random() < 0.7) {
      // техника в ремонте: на подъёмнике — чаще
      const v = LIFT.v && cars.includes(LIFT.v) && Math.random() < 0.6 ? LIFT.v : pick(cars);
      a.fixV = v;
      yield* walkUntil(a, walkRoute([a.x, a.y], besideVeh(v, Math.floor(rnd(0, 3)))), 0.8, stop);
      if (stop()) return;
      faceTo(a, v); a.carry = 'tool'; a.pose = 'repair';
      bubble(a, '🔧', 1.6);
      const until = S.gt + rnd(9, 18);
      while (S.gt < until && !stop()) {
        yield wait(rnd(2.5, 4));
        if (!stop() && Math.random() < 0.3) bubble(a, pick(['🔧', '🔩', '🛠️']), 1.4);
      }
    } else {
      const sp = pick(MECH_SPOTS);
      yield* walkUntil(a, walkRoute([a.x, a.y], sp.p), 0.8, stop);
      if (stop()) return;
      faceTo(a, sp.look); a.pose = sp.pose;
      if (Math.random() < 0.5) bubble(a, pick(sp.icon), 1.4);
      const until = S.gt + rnd(3, 6);
      yield () => S.gt >= until || stop();
      if (sp.pose === 'press') a.carry = 'tool';   // взял ключ со стеллажа — с ним и вернётся
    }
  } finally {
    a.fixV = null; a.pose = 'stand';
    if (a.state === 'fix') a.state = 'work';   // на своё место вернётся сам (updatePerson)
    if (a.carry === 'tool') later(rnd(4, 8), () => { if (a.state === 'work' && a.carry === 'tool') a.carry = null; });
  }
}
function pauseCrew(a) {
  // с кем выйти: кто на своём месте и не работает в портале прямо сейчас. С задачами — только если давно без
  // действий (тогда он и так ждёт); у механика в очереди почти всегда техника — это не повод не выйти.
  // Кто просто «живёт» на карте (чинит, гуляет, у стойки) или идёт к своему месту — тоже свободен:
  // сцену прервёт сам планировщик
  const decor = (x) => x.busy && ['rack', 'fix', 'stroll'].includes(x.busy.name) && x.state === x.busy.name;
  const free = (x) => x !== a && present(x) && !queued(x) && !x.onBreak
    && ((x.state === 'work' && !x.busy) || decor(x))
    && !['pc', 'phone', 'break'].includes(modeOf(x)) && (x.role === 'service' || !x.tasks.length || IDLE_MODES.includes(modeOf(x)));
  const crew = [a];
  const others = staffList().filter(free);
  const mech = a.role !== 'service' ? others.find((x) => x.role === 'service') : null;
  if (mech) crew.push(mech);
  const rest = others.filter((x) => !crew.includes(x));
  if (rest.length) crew.push(pick(rest.filter((x) => x.role === 'manager').length ? rest.filter((x) => x.role === 'manager') : rest));
  return crew;
}
// В уголке у сервиса — одна компания за раз, и не подряд
const pauseFree = () => S.gt >= (CHILL.next || 0) && !RUN.some((sc) => sc.name === 'pause') && !QUEUE.some((q) => q.name === 'pause');
function startPause(a, kind) {
  const crew = pauseCrew(a);
  CHILL.next = S.gt + rnd(150, 300);
  play('pause', crew, () => pauseScene(kind || pick(['coffee', 'smoke']), crew));
}
const faceMid = (x) => faceTo(x, { x: CHILL.mid[0], y: CHILL.mid[1] });
// Кофе: по очереди к аппарату (1,6 секунды наливает), со стаканом — обратно к своим
function coffeeStep(p) {
  const x = p.x;
  if (p.step === 0 && S.gt >= p.at && S.gt >= CHILL.busyTill) { CHILL.busyTill = S.gt + 3.6; x.pose = 'stand'; p.w = walk(x, [CHILL.use.slice()], 0.8); p.step = 1; }
  else if (p.step === 1 && p.w()) { x.face = -1; x.back = true; CHILL.brew = S.gt + 1.6; p.t = S.gt + 1.6; p.step = 2; }
  else if (p.step === 2 && S.gt >= p.t) { x.carry = 'cup'; p.w = walk(x, [p.spot.slice()], 0.8); p.step = 3; }
  else if (p.step === 3 && p.w()) { faceMid(x); x.pose = 'sip'; p.step = 4; }
}
function* pauseScene(kind, crew) {
  const stop = () => crew.some((x) => x.wanted || !x.present || !x.onShift);
  for (const x of crew) { x.state = 'pause'; x.pose = 'stand'; x.carry = null; if (x.home.desk) DESKS[x.home.desk].on = false; }
  bubble(crew[0], kind === 'smoke' ? '🚬' : '☕', 2);
  const legs = crew.map((x, i) => walk(x, [...walkRoute([x.x, x.y], WN.CF), CHILL.spots[i].slice()], 0.9));
  yield () => stop() || legs.every((w) => w());
  if (!stop()) {
    // курят не все: кто-то берёт кофе
    const plan = crew.map((x, i) => ({ x, spot: CHILL.spots[i], step: 0, w: null, t: 0, at: S.gt + 0.4 + i * 1.2,
      smoke: kind === 'smoke' && (i === 0 || Math.random() < 0.7) }));
    for (const p of plan) { faceMid(p.x); if (p.smoke) { p.x.carry = 'cig'; p.x.pose = 'smoke'; p.step = 4; } }
    const until = S.gt + rnd(40, 60);
    while (!stop() && S.gt < until) {
      for (const p of plan) coffeeStep(p);
      if (crew.length > 1 && Math.random() < 0.025) bubble(pick(crew), pick(['😄', '💬', '👍', '😂', '🙂']), 1.6);
      yield wait(0.2);
    }
  }
  // обратно на свои места — сами (updatePerson), стаканчик и окурок — в урну
  for (const x of crew) { x.path = []; x.carry = null; x.pose = 'stand'; if (x.state === 'pause') x.state = 'work'; }
}

/* --- дело у техники и у стойки (act): что человек делает прямо сейчас --- */
const ACT_DONE = new Map();   // сотрудник → дело, которое уже показали
const SHOTS = new Map();      // госномер → когда снимали (фото выдачи и приёма — вспышки в сцене)
const recentShots = (v) => Math.abs(nowMs() - (SHOTS.get(plateKey(v.plate)) || 0)) < 10 * 60000;
function actVehicle(act) {
  const v = act.plate ? VEH.find((x) => plateKey(x.plate) === plateKey(act.plate))
    : act.vehicleId ? VEH.find((x) => x.data && x.data.vehicleId === act.vehicleId) : null;
  // подойти можно только к технике на территории: стоянка, гараж, подъёмник
  return v && !v.hidden && !v.claim && !v.path.length && (v.slot || v.gspot || LIFT.v === v) ? v : null;
}
function besideVeh(v, k = 0) {
  const p = v.slot ? nearPoint(v) : [v.x + 0.55, v.y + 0.35];
  const d = [0, 0.3, -0.3][k % 3];
  return v.slot ? [p[0] + d, p[1]] : [p[0] + d, p[1] + d / 2];
}
function faceTo(a, v) {
  const dx = v.x - a.x, dy = v.y - a.y;
  a.face = dx - dy >= 0 ? 1 : -1; a.back = dx + dy < -0.2;
}
const actFlash = (at) => { if (animOn('act')) FLASH.push({ at, t: 0 }); };
function startAct(a, act) {
  // Только факт (запись в базе): открытая «＋ Операция» — ещё не дело, человек остаётся на месте
  if (!act || !act.fact || ACT_DONE.get(a.sid) === act.id) return;
  if (!a.onShift || !present(a) || ['queued', 'arriving', 'leaving', 'off'].includes(a.state)) return;
  ACT_DONE.set(a.sid, act.id);
  // игру открыли позже: факт старше 2 минут уже закончился
  if (act.fact && nowMs() - Date.parse(act.at) > 2 * 60000) return;
  play('act', [a], () => actScene(a, act));
}
function* actScene(a, act) {
  const start = S.gt;
  a.state = 'act'; a.actNow = act;
  if (a.home.desk) DESKS[a.home.desk].on = false;
  // время дела — с момента, когда дошёл до места (more.here()): факт — около 25 секунд;
  // намерение (открыта «＋ Операция») — пока открыта, не меньше 20 секунд; всё вместе — не дольше 3 минут
  let t0 = null;
  const more = () => {
    if (!a.present || a.wanted || S.gt - start > ACT_MAX_S) return false;
    const t = t0 === null ? 0 : S.gt - t0;
    if (t < ACT_MIN_S) return true;
    return act.fact ? t < ACT_FACT_S : Boolean(a.act && a.act.id === act.id);
  };
  more.here = () => { if (t0 === null) t0 = S.gt; };
  try {
    if (act.kind === 'counter') yield* counterAct(a, act, more);
    else if (act.kind === 'service') yield* serviceAct(a, actVehicle(act), more);
    else yield* vehicleAct(a, act, actVehicle(act), more);
  } finally {
    a.actNow = null; a.carry = null;
    if (a.pose === 'phone' || a.pose === 'repair') a.pose = 'stand';
    if (a.state === 'act') a.state = 'work';
  }
}
// Фото и осмотр: идёт к технике, снимает со вспышкой, обходит её; повреждение — «🔍» и красная надпись
function* vehicleAct(a, act, v, more) {
  const damage = act.kind === 'damage';
  bubble(a, act.fact ? (damage ? '⚠️' : '📸') : '📋', 2);
  // техники на территории нет (в аренде, у знакомого) — снимает у входа
  yield walk(a, walkRoute([a.x, a.y], v ? besideVeh(v) : DOOR.out.slice()), 1.3);
  more.here();
  a.pose = 'phone';
  if (damage) floatText(anchor(v || a, 10), `⚠ ${trRu('повреждение')}${act.plate ? ` ${act.plate}` : ''}`, '#ff8a80');
  let k = 0;
  while (more()) {
    if (v) faceTo(a, v);
    if (damage && k % 2 === 0) bubble(a, '🔍', 1.6);
    actFlash(v ? anchor(v, 6) : anchor(a, 6));
    yield wait(rnd(2.4, 3.6));
    k++;
    if (v && k % 3 === 0 && more()) { yield walk(a, [besideVeh(v, k / 3)], 0.6); a.pose = 'phone'; }
  }
}
// Ремонт: механик — у техники с ключом; остальные (расход на ремонт) — с чеком у гаража
function* serviceAct(a, v, more) {
  const mech = a.role === 'service';
  bubble(a, '🔧', 2);
  yield walk(a, walkRoute([a.x, a.y], v ? besideVeh(v) : [11.75, 21.3]), 1.3);
  more.here();
  a.carry = mech ? 'tool' : 'receipt';
  if (v) faceTo(a, v);
  a.pose = mech ? 'repair' : 'phone';
  while (more()) {
    if (animOn('act') && Math.random() < 0.35) bubble(a, pick(mech ? ['🔧', '🔩', '🛠️'] : ['🧾', '📸', '🔧']), 1.6);
    yield wait(rnd(3, 5));
  }
}
// Бронь: клиент садится к столу (без стола — встреча в шоуруме), разговор, клиент уходит
function* counterAct(a, act, more) {
  const desk = a.home && a.home.client;
  const place = desk ? a.home.p : SHOWROOM[0];
  bubble(a, act.fact ? '📅' : '📋', 2);
  yield walk(a, walkRoute([a.x, a.y], place, desk ? a.home.via : undefined), 1.3);
  a.pose = desk ? a.home.pose : 'stand'; a.face = desk ? a.home.face : 1; a.back = false;
  if (a.home.desk) DESKS[a.home.desk].on = true;
  const c = newClient({ x: DOOR.out[0], y: DOOR.out[1] });
  bubble(c, '🙋', 2);
  yield walk(c, walkRoute([c.x, c.y], desk || [place[0] + 0.5, place[1] + 0.2]));
  if (desk) { c.pose = 'sit'; c.back = true; c.face = 1; }
  more.here();
  bubble(a, '🙂', 1.6); bubble(c, pick(['📅?', '🛵?', '🚗?']), 2);
  let k = 0;
  while (more()) {
    yield wait(rnd(3.5, 5));
    if (animOn('act')) bubble(k % 2 ? c : a, pick(k % 2 ? ['👍', '🤔', '🙂', '💬'] : ['📅', '💬', '✍️', '🧾']), 1.8);
    k++;
  }
  c.pose = 'stand'; c.back = false; bubble(c, '🙏', 1.6);
  play('clientOut', [], function* () { yield walk(c, walkRoute([c.x, c.y], ENTRY)); removePerson(c); });
}

/* --- выдача: клиент смотрит технику, договор за столом, ключи у стоянки, уезжает --- */
function* visit(c) {
  S.quietSince = nowMs();
  for (let i = 0; i < 2; i++) {
    yield walk(c, walkRoute([c.x, c.y], pick(SHOWROOM)));
    bubble(c, pick(['🤔', '😍', '📸', '🛵?'])); yield wait(rnd(1.2, 2.2));
  }
}
function* issueDesk(m, v, c, who) {
  yield walk(c, walkRoute([c.x, c.y], m.home.client));
  c.pose = 'sit'; c.back = true; c.face = 1;
  bubble(m, '🙂'); bubble(c, v.type === 'car' ? '🚗?' : '🛵?');
  yield wait(1.4);
  bubble(m, '✍️'); m.carry = 'doc'; yield wait(1.6);
  const p = iso(m.home.client[0], m.home.client[1] - 0.6);
  burst([p[0], p[1] - 10], ['#ffd34d', '#ffffff', '#4ee07a'], 18);
  floatText([p[0], p[1] - 16], trRu('✓ договор'), '#7dff9b');
  sound('stamp');
  m.carry = null; m.pose = 'sit';
  yield wait(1);
  c.pose = 'stand'; c.back = false;
}
function* issueScene(v, who) {
  v.claim = true;
  const c = newClient({ name: v.data?.client || trRu('Клиент') });
  yield* visit(c);
  const m = deskOf(who);
  if (m) {
    const done = flag();
    play('issueDesk', [m], function* () { yield* issueDesk(m, v, c, who); done.done = true; });
    yield done.wait;
  }
  // ключи у техники отдаёт тот, кто оформил выдачу (никто не отметил — клиент забирает сам); снимали — вспышки фото
  const helper = who && present(who) ? who : null;
  const near = nearPoint(v);
  if (helper && v.slot) {
    const got = flag();
    play('keys', [helper], function* () {
      yield walk(helper, walkRoute([helper.x, helper.y], [near[0] + 0.35, near[1] + 0.2]));
      if (recentShots(v)) { helper.pose = 'phone'; faceTo(helper, v); for (let i = 0; i < 2; i++) { actFlash(anchor(v, 6)); yield wait(0.8); } helper.pose = 'stand'; }
      bubble(helper, '🔑'); helper.carry = 'keys'; yield wait(1); helper.carry = null; got.done = true;
    });
    yield walk(c, walkRoute([c.x, c.y], near));
    yield got.wait;
  } else if (v.slot) yield walk(c, walkRoute([c.x, c.y], near));
  else yield walk(c, walkRoute([c.x, c.y], WN.GT));
  c.carry = 'keys'; bubble(c, '😎'); yield wait(0.6);
  c.hidden = true; c.carry = null;
  if (v.type !== 'car') v.rider = c;
  let pts;
  if (v.slot) { pts = routeFromSlot(v); leaveSlot(v); }
  else if (v.gspot || LIFT.v === v) { pts = routeFromGarage(v); leaveGarage(v); }
  else if (v.atHouse) { const h = v.atHouse; h.v = null; v.atHouse = null; v.mode = null; v.node = h.edge[0]; v.prev = h.edge[1]; pts = [h.road.slice(), RN[h.edge[0]].slice()]; }
  else { v.node = 'R2'; v.prev = 'R1'; pts = [[31.6, 22.95], RN.R2.slice()]; }
  v.z = 0;
  yield drive(v, pts);
  v.claim = false;
  if (v.status === 'rent') startCruise(v, false); else placeVehicle(v);
  removePerson(c);
}
/* --- возврат: техника заезжает, осмотр, акт за столом, залог из сейфа клиенту --- */
function* returnScene(v, who) {
  v.claim = true;
  const ready = flag();
  takeControl(v, () => { ready.done = true; });
  yield ready.wait;
  const s = v.slot || freeSlot(v);
  if (!s) { v.claim = false; placeVehicle(v); return; }
  s.v = v; v.slot = s;
  yield drive(v, routeToSlot(v, s));
  v.dir = s.dir || 'y'; v.ox = 0; v.oy = 0; v.cruise = false;
  const np = nearPoint(v);
  const c = newClient({ name: v.data?.client || trRu('Клиент'), x: np[0], y: np[1] });
  if (v.rider) { c.look = v.rider.look; v.rider = null; }
  bubble(c, '🙋', 3);
  // осматривает тот, кто принял возврат (никто не отметил — без осмотра и акта); снимали — вспышки фото
  const helper = who && present(who) ? who : null;
  if (helper) {
    const seen = flag();
    play('inspect', [helper], function* () {
      yield walk(helper, walkRoute([helper.x, helper.y], [np[0] + 0.3, np[1]]));
      faceTo(helper, v);
      bubble(helper, '🔍', 2);
      if (recentShots(v)) { helper.pose = 'phone'; for (let i = 0; i < 3; i++) { actFlash(anchor(v, 6)); yield wait(0.9); } helper.pose = 'stand'; } else yield wait(1.5);
      bubble(helper, '👍'); seen.done = true;
    });
    yield seen.wait;
  }
  const m = deskOf(who);
  if (m) {
    const done = flag();
    play('returnDesk', [m], function* () {
      yield walk(c, walkRoute([c.x, c.y], m.home.client));
      c.pose = 'sit'; c.back = true;
      bubble(m, '✍️'); m.carry = 'doc'; yield wait(1.6);
      const p = iso(m.home.client[0], m.home.client[1] - 0.6);
      burst([p[0], p[1] - 10], ['#ffd34d', '#ffffff', '#7fd3ff'], 14); sound('stamp');
      floatText([p[0], p[1] - 16], trRu('✓ акт'), '#7fd3ff');
      flyCoins(anchor(SAFES_OBJ.dep, 0), anchor(c, 10), 5);
      m.carry = null; m.pose = 'sit';
      yield wait(1);
      done.done = true;
    });
    yield done.wait;
  }
  c.pose = 'stand'; c.back = false; bubble(c, '🙏');
  v.claim = false;
  if (v.status !== 'free' && v.status !== 'reserve') placeVehicle(v);
  yield walk(c, walkRoute([c.x, c.y], WN.GT));
  yield walk(c, [ENTRY]);
  removePerson(c);
}
/* --- внешняя парковка: знакомый отдаёт технику клиенту; клиент возвращает её знакомому --- */
function* issueExtScene(v) {
  v.claim = true;
  const p = extOf(v);
  if (v.ext) {
    const at = iso(v.x, v.y);
    floatText([at[0], at[1] - 18], `🔑 ${p ? p.name : ''}`, '#ffd34d');
    sound('blip');
    yield wait(1.2);
    const pts = routeFromExt(v);
    leaveExt(v);
    yield drive(v, pts);
  } else if (v.mode === 'friend' || v.mode === 'toExt') { leaveExt(v); }
  v.claim = false;
  if (v.status === 'rent') startCruise(v, false); else placeVehicle(v);
}
function* returnExtScene(v) {
  v.claim = true;
  const ready = flag();
  takeControl(v, () => { ready.done = true; });
  yield ready.wait;
  const s = freeExt(v);
  if (!s || !extOf(v)) { v.claim = false; placeVehicle(v); return; }
  s.v = v; v.ext = s; v.mode = 'toExt'; v.cruise = false;
  if (v.rider) v.rider = null;
  yield drive(v, routeToExt(v, s));
  parkExt(v, s);
  const at = iso(v.x, v.y);
  floatText([at[0], at[1] - 18], `🅿 ${extOf(v) ? extOf(v).name : ''}`, '#7fd3ff');
  v.claim = false;
  if (v.status !== 'free' && v.status !== 'reserve') placeVehicle(v);
}
// Место стоянки сменили в «Парке»: перегнать со стоянки компании на внешнюю парковку или обратно
function* moveHomeScene(v) {
  v.claim = true;
  if (v.slot) { const pts = routeFromSlot(v); leaveSlot(v); yield drive(v, pts); }
  else { const ready = flag(); takeControl(v, () => { ready.done = true; }); yield ready.wait; }
  v.cruise = false;
  if (v.status === 'free' || v.status === 'reserve') {
    if (extOf(v)) {
      const s = freeExt(v);
      if (s) { s.v = v; v.ext = s; v.mode = 'toExt'; yield drive(v, routeToExt(v, s)); parkExt(v, s); }
      else placeVehicle(v);
    } else {
      const s = freeSlot(v);
      if (s) { s.v = v; v.slot = s; yield drive(v, routeToSlot(v, s)); v.dir = s.dir || 'y'; v.ox = 0; v.oy = 0; }
      else placeVehicle(v);
    }
  } else placeVehicle(v);
  v.claim = false;
}
/* --- сервис: техника едет в гараж; на подъёмнике — искры, пока статус «в ремонте» --- */
function* serviceIn(v) {
  v.claim = true;
  const spot = GWAIT.find((g) => !g.v);
  if (!spot) { v.claim = false; placeVehicle(v); return; }
  spot.v = v; v.gspot = spot;
  if (v.slot) { const pts = routeFromSlot(v); leaveSlot(v); yield drive(v, pts); }
  else { const ready = flag(); takeControl(v, () => { ready.done = true; }); yield ready.wait; }
  v.cruise = false;
  if (v.rider) v.rider = null;
  yield drive(v, routeToGarage(v, spot));
  v.dir = spot.dir; v.ox = 0; v.oy = 0; v.claim = false;
}
function* serviceOut(v) {
  v.claim = true; v.sparks = false;
  if (LIFT.v === v) { LIFT.target = 0; yield () => LIFT.h < 0.4; }
  const pts = routeFromGarage(v);
  leaveGarage(v);
  yield drive(v, pts);
  v.claim = false;
  if (v.status === 'rent') { startCruise(v, false); return; }
  // из ремонта — к знакомому, если стоит на внешней парковке
  if (extOf(v)) {
    const se = freeExt(v);
    if (se) { se.v = v; v.ext = se; v.mode = 'toExt'; v.claim = true; yield drive(v, routeToExt(v, se)); parkExt(v, se); v.claim = false; return; }
  }
  const s = freeSlot(v);
  if (!s) { placeVehicle(v); return; }
  s.v = v; v.slot = s;
  yield drive(v, routeToSlot(v, s));
  v.dir = s.dir || 'y'; v.ox = 0; v.oy = 0;
}
function* toLift(v) {
  v.claim = true;
  LIFT.v = v; LIFT.target = 0; // подъёмник занят сразу, чтобы вторая машина не поехала туда же
  const pre = v.gspot && v.gspot.row === 'L' ? [[v.x, 28.05], [17.5, 28.05], [17.5, 25.5], [13.5, 25.4]] : [[v.x, Math.min(v.y + 0.5, 24.5)]];
  yield drive(v, [...pre, [LIFT.x + 0.4, 23.2], [LIFT.x, LIFT.y]]);
  if (v.gspot) { v.gspot.v = null; v.gspot = null; }
  LIFT.target = 6; v.dir = 'x'; v.ox = 0; v.oy = 0; v.claim = false;
}

/* --- гости: посетители сайта прямо сейчас (без имён). Гуляют по парковке у техники, проходят по офису,
 * присаживаются на диван (один гость за раз — второе место сотрудникам); пишут боту — идут с телефоном
 * к стойке ресепшн; заявка с сайта — подходят к офису. В серверную и к стенам не ходят --- */
const GUESTS = [];
const LOT_SPOTS = [[21.2, 18.9], [24.6, 18.9], [27.4, 18.9], [22.0, 22.95], [26.0, 22.95], [23.4, 24.5], [21.0, 27.45]];
const CHAT_SPOTS = [[18.95, 14.95], [19.45, 14.95], [19.95, 14.95]].map((p) => ({ p, who: null }));   // перед стойкой ресепшн
const CHAT_VIA = [17.7, 14.7];   // от двери — мимо робота-бота
function spawnGuest(source) {
  const g = newPerson({ kind: 'guest', name: trRu('Гость'), source: source || '', look: pick(CLIENT_LOOKS), present: true, x: ENTRY[0], y: ENTRY[1], speed: rnd(0.95, 1.3), where: 'lot' });
  GUESTS.push(g);
  play('guest', [g], () => guestLife(g));
  return g;
}
function* guestLife(g) {
  const stop = () => g.gone || g.job || g.leaving;
  const go = (to, via) => { const w = walk(g, walkRoute([g.x, g.y], to, via)); return () => stop() || w(); };
  const pause = (a, b) => { const t = wait(rnd(a, b)); return () => stop() || t(); };
  let next = null;   // после прохода по офису — снова на парковку
  while (!g.gone) {
    if (g.job) {   // пока выполняет — занят: второе сообщение боту достанется другому гостю
      const job = g.job; g.job = null; g.doing = true;
      try { yield* job(); } finally { g.doing = false; }
      continue;
    }
    if (g.leaving) break;
    const r = next === 'lot' ? 1 : Math.random();
    next = null;
    const sofa = SOFA.find(seatFree);
    const guestSits = SOFA.some((x) => !seatFree(x) && x.who.kind === 'guest');
    const inOffice = GUESTS.filter((x) => x !== g && !x.gone && x.where === 'office').length;
    if (r < 0.22 && sofa && !guestSits) {
      // присесть на диван
      sofa.who = g; g.where = 'office';
      try {
        yield go(sofa.p);
        if (!stop()) {
          g.pose = 'sit'; g.face = 1; g.back = false;
          if (Math.random() < 0.5) bubble(g, pick(['📱', '😌', '🤔']));
          yield pause(8, 18);
        }
      } finally { g.pose = 'stand'; if (sofa.who === g) sofa.who = null; }
    } else if (r < 0.5 && inOffice < 3) {
      // проход по офису: две точки в зале, смотрит в зал
      g.where = 'office';
      for (const p of [...SHOWROOM].sort(() => Math.random() - 0.5).slice(0, 2)) {
        yield go(p);
        if (stop()) break;
        faceTo(g, ROOM_MID);
        if (Math.random() < 0.4) bubble(g, pick(['🤔', '👀', '😍']));
        yield pause(1.5, 3.5);
        if (stop()) break;
      }
      next = 'lot';
    } else {
      // прогулка по парковке: подходит к технике, разглядывает
      g.where = 'lot';
      yield go(pick(LOT_SPOTS));
      if (stop()) continue;
      if (Math.random() < 0.35) bubble(g, pick(['🤔', '😍', '📸', '🛵?', '🚗?']));
      yield pause(2.5, 6);
    }
  }
  if (g.gone) return;
  g.where = 'lot';
  const w2 = walk(g, walkRoute([g.x, g.y], WN.GT));
  yield () => g.gone || w2();
  yield walk(g, [ENTRY]);
  const i = GUESTS.indexOf(g); if (i >= 0) GUESTS.splice(i, 1);
  removePerson(g);
}
// Заявка с сайта: посетитель подходит к офису — «оставил заявку» (ни к кому не садится: заявку ещё никто не взял)
function guestRequest() {
  const g = GUESTS.find((x) => !x.job && !x.doing && !x.leaving && !x.gone) || spawnGuest('');
  g.job = function* () {
    g.where = 'office';
    yield walk(g, walkRoute([g.x, g.y], [16.5, 13.2]));
    bubble(g, trRu('📝 заявка'), 3);
    yield wait(3.2);
  };
}
// Посетитель пишет боту: достаёт телефон («💬 WhatsApp» / «✈️ Telegram») и идёт к стойке ресепшн
function guestChat(channel) {
  const icon = /tele|tg/i.test(channel) ? '✈️ Telegram' : '💬 WhatsApp';
  const free = GUESTS.filter((x) => !x.job && !x.doing && !x.leaving && !x.gone);
  if (!free.length) return;
  const g = free.sort((p, q) => dist([p.x, p.y], DOOR.in) - dist([q.x, q.y], DOOR.in))[0];   // кто ближе к офису
  g.job = function* () {
    g.carry = 'phone'; bubble(g, icon, 4);
    const spot = CHAT_SPOTS.find(seatFree);
    if (!spot) { yield wait(3); g.carry = null; return; }
    spot.who = g; g.where = 'office';
    try {
      const w = walk(g, walkRoute([g.x, g.y], spot.p, CHAT_VIA));
      yield () => g.gone || g.leaving || w();
      if (!g.gone && !g.leaving) {
        faceTo(g, { x: spot.p[0], y: 14.3 });
        bubble(g, icon, 3);
        const t = wait(rnd(8, 14));   // переписывается с ботом
        yield () => g.gone || t();
      }
    } finally { if (spot.who === g) spot.who = null; g.carry = null; }
  };
}

/* =====================================================================
 * Связь с порталом, обновление мира, отрисовка, панель, карточки
 * ===================================================================== */
let root = null, stage = null, cv = null, ctx = null;
const buf = document.createElement('canvas');
setCtx(buf.getContext('2d'));
let cssW = 800, cssH = 600, DPR = 1, running = false, started = false;

/* ---------- звук (выключен, пока не нажали 🔊) ---------- */
let AC = null;
function sound(kind) {
  if (!S.sound || !AC) return;
  const P = { coin: [988, 1480, 'square', 0.1], ding: [1046, 784, 'triangle', 0.3], stamp: [160, 70, 'square', 0.14], blip: [660, 990, 'square', 0.07], splash: [420, 120, 'sawtooth', 0.2], alarm: [880, 440, 'square', 0.28] }[kind] || [440, 440, 'square', 0.1];
  const t = AC.currentTime, o = AC.createOscillator(), g = AC.createGain();
  o.type = P[2]; o.frequency.setValueAtTime(P[0], t); o.frequency.exponentialRampToValueAtTime(P[1], t + P[3]);
  g.gain.setValueAtTime(0.045, t); g.gain.exponentialRampToValueAtTime(0.0001, t + P[3] + 0.05);
  o.connect(g); g.connect(AC.destination); o.start(t); o.stop(t + P[3] + 0.07);
}
const LATER = [];
function later(sec, fn) { LATER.push({ at: S.gt + sec, fn }); }

/* ---------- данные портала → мир ---------- */
const KIND_RU = { booking: trRu('бронь'), cancel: trRu('отмена брони'), issue: trRu('выдача'), return: trRu('возврат'), pickup_task: trRu('забрать технику'), change_task: trRu('замена'), changed: trRu('замена'), reschedule: trRu('перенос'), extension: trRu('продление'), payment: trRu('оплата'), service: trRu('сервис') };
const STATUS_RU = { rent: trRu('в аренде'), free: trRu('свободна'), reserve: trRu('бронь'), service: trRu('в ремонте') };
const STATUS_ACT = { rent: trRu('Выдача'), free: trRu('Возврат'), reserve: trRu('Бронь'), service: trRu('В ремонт') };
const CH_RU = { site: trRu('с сайта'), web: trRu('с сайта'), telegram: trRu('из Telegram'), tg: trRu('из Telegram'), whatsapp: trRu('из WhatsApp'), wa: trRu('из WhatsApp'), wabot: trRu('из WhatsApp'), agent: trRu('от агента'), partner: trRu('от партнёра') };
const CH_ICON = { site: '✉️', web: '✉️', telegram: '✈️', tg: '✈️', whatsapp: '💬', wa: '💬', wabot: '💬', agent: '🤝', partner: '🤝' };
const DOC_RU = { contract: trRu('договор'), act: trRu('акт'), addendum: trRu('дополнение'), receipt: trRu('квитанция') };
const PAY_RU = { cash: trRu('наличные'), transfer: trRu('перевод'), card: trRu('карта') };
const CAT_RU = { fuel: trRu('топливо'), repair: trRu('ремонт'), wash: trRu('мойка'), delivery: trRu('доставка, такси'), office: trRu('офис'), insurance: trRu('страховка'), tax: trRu('налоги'), ads: trRu('реклама'),
  it: 'IT', salary: trRu('зарплата'), overtime: trRu('переработки'), owners: trRu('выплата владельцу'), refunds: trRu('возврат'), vehicles: trRu('покупка техники'), personal: trRu('личные'), other: trRu('прочее'),
  rent: trRu('аренда'), extras: trRu('доп. услуги'), deposit: trRu('залог'), damage: trRu('ущерб') };
const TYPE_RU = { car: trRu('Автомобиль'), scooter: trRu('Скутер'), moto: trRu('Мотоцикл') };
const TYPE_ICON = { car: '🚗', scooter: '🛵', moto: '🏍' };
const plateKey = (p) => String(p || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const recentWho = new Map();   // госномер → { id: staffId, at }: кто последним что-то сделал с техникой (по ленте)
// Исполнитель — только если отметился недавно: иначе старый исполнитель «присвоил» бы себе новый возврат
const WHO_FRESH_MS = 30 * 60000;
const SEEN = new Set();
const chatSeen = new Map();
let REQ = [];
const reqSeen = new Set();
const reqTaken = new Set();
let cursor = null, lastSync = 0, firstSync = true, siteInfo = { online: 0, sources: [] }, chatInfo = { active: 0, byChannel: {} }, finInfo = null, carsData = [];
let syncError = null;
const finSource = () => (finInfo && finInfo.source) || 'report';

const MEDIA_RU = { issue: trRu('выдача'), return: trRu('возврат'), swap: trRu('замена'), service: trRu('сервис'), expense: trRu('расход'), extend: trRu('продление'), other: trRu('прочее') };
function eventText(e) {
  const who = e.who ? ` · ${e.who}` : '';
  if (e.type === 'status') {
    const v = [...VEH_BY_ID.values()].find((x) => plateKey(x.plate) === plateKey(e.plate));
    return [`${STATUS_ACT[e.status] || e.status}: ${v ? v.model : ''} (${e.plate})${who}${e.cancelled ? trRu(' · отменено') : ''}`, trRu('Парк: статус'), { rent: '🔑', free: '↩️', reserve: '🔖', service: '🔧' }[e.status] || '🚗'];
  }
  if (e.type === 'shift_start') return [`${e.who || trRu('Сотрудник')}: ${trRu('отметка «на месте»')}`, trRu('группа WhatsApp → табель'), '📲'];
  if (e.type === 'shift_end') return [`${e.who || trRu('Сотрудник')}: ${trRu('отметка «ушёл»')}`, trRu('группа WhatsApp → табель'), '🏁'];
  if (e.type === 'group') return [`${trRu('Группа:')} ${KIND_RU[e.kind] || e.kind}${e.plates.length ? ` ${e.plates.join(', ')}` : ''}${who}`, trRu('рабочая группа WhatsApp'), '📲'];
  if (e.type === 'doc') return [`${DOC_RU[e.kind] || trRu('Документ')}${e.number ? ` №${e.number}` : ''}${who}`, trRu('Документы'), '✍️'];
  if (e.type === 'money' && e.thb === undefined) return [`${trRu('Оплата аренды вашей техники')}${e.plate ? ` (${e.plate})` : ''}`, trRu('Инвестор'), '🪙'];
  if (e.type === 'money') return [`${e.dir === 'out' ? trRu('Выдали') : trRu('Приход')} ${money(e.thb)}${e.method ? ` (${PAY_RU[e.method] || e.method})` : ''}${who}`, trRu('Финансы · «＋ Операция»'), e.dir === 'out' ? '💵' : '💰'];
  if (e.type === 'expense') return [`${trRu('Расход')} ${money(e.thb)}${e.category ? ` — ${CAT_RU[e.category] || e.category}` : ''}${who}`, trRu('Финансы · чек'), '🧾'];
  if (e.type === 'request') return [`${trRu('Новая заявка')} ${CH_RU[e.channel] || e.channel}${e.what ? `: ${e.what}` : ''}`, trRu('Заявки'), CH_ICON[e.channel] || '📨'];
  if (e.type === 'request_taken') return [`${trRu('Заявку взяли в работу')}${who}`, trRu('Заявки'), '✅'];
  if (e.type === 'commission') return [`${trRu('Комиссия агенту')} ${money(e.thb)}${e.requestId ? ` · ${trRu('заявка')} №${e.requestId}` : ''}`, trRu('Агенты'), '🤝'];
  if (e.type === 'post') return [`${trRu('Новый пост / источник:')} ${e.name || ''}`, trRu('Маркетинг'), '📸'];
  if (e.type === 'chat') return [`${trRu('Клиент пишет боту')} ${/tele|tg/i.test(e.channel) ? trRu('в Telegram') : trRu('в WhatsApp')}`, trRu('клиентский бот'), '💬'];
  if (e.type === 'photo') return [`${trRu('Фото техники')}${e.plate ? ` ${e.plate}` : ''}${e.n > 1 ? ` ×${e.n}` : ''}${MEDIA_RU[e.kind] ? ` · ${MEDIA_RU[e.kind]}` : ''}${who}`, trRu('Парк · фотоархив'), '📸'];
  if (e.type === 'reply') return [`${trRu('Ответ клиенту')} ${/tele|tg/i.test(e.channel) ? trRu('в Telegram') : trRu('в WhatsApp')}${e.n > 1 ? ` ×${e.n}` : ''}${who}`, trRu('Боты · чат из портала'), '💬'];
  if (e.type === 'stage') return [`${trRu('Сделка')} №${e.requestId}: ${STAGE_RU[e.stage] || e.stage}${who}`, trRu('Заявки · этап'), '📊'];
  if (e.type === 'check') {
    const v = [...VEH_BY_ID.values()].find((x) => String(x.plate || '').replace(/\D/g, '') === String(e.plate || ''));
    const side = e.side === 'ws' ? 'WS' : e.side === 'none' ? trRu('WS ошибается') : (CHECK_SIDE[e.side] || CHECK_SIDE.portal).toLowerCase();
    return [`${trRu('Проверка статуса')}: ${v ? `${v.model} (${v.plate})` : e.plate} — ${e.side === 'none' ? side : `${trRu('верно:')} ${side}`} → ${STATUS_RU[e.status] || e.status}${who}`, trRu('Парк · проверка статуса'), '🔍'];
  }
  return [e.type, '', '•'];
}
function playEvent(e) {
  const a = hereStaff(e.staffId);
  if (e.type === 'doc' && a) {
    anim('doc', null, e, () => {
      bubble(a, '✍️');
      const p = anchor(a, 10);
      burst([p[0], p[1] + 4], ['#ffd34d', '#ffffff', '#4ee07a'], 12);
      floatText([p[0], p[1] - 4], `✓ ${DOC_RU[e.kind] || trRu('документ')}`, '#7dff9b');
      sound('stamp');
    });
  } else if (e.type === 'money') {
    // инвестор: оплата аренды его техники — монеты над машиной; остальным — деньги летят в сейф
    if (e.mine && e.plate) anim('invest', plateKey(e.plate), e, investAnim);
    else if (e.thb !== undefined) anim('safe', `${/deposit|залог/i.test(e.kind || '') ? 'dep' : 'op'}:${e.dir}`, e, safeAnim);
  } else if (e.type === 'expense') {
    anim('misc', null, e, () => {
      const from = a ? anchor(a, 8) : doorPoint();
      const fin = staffList().find((x) => x.role === 'finance' && x.present && !x.hidden);
      flyIcon('🧾', from, fin ? anchor(fin, 8) : anchor(SAFES_OBJ.op, 0), null, 1.4);
      floatText(from, `−${money(e.thb)}`, '#ff8a80');
      if (a) bubble(a, '📸');
    });
  } else if (e.type === 'request' && /agent|partner/i.test(e.channel || '')) {
    anim('agent', `req${e.requestId}`, e, agentArrive);
  } else if (e.type === 'request_taken') {
    // клиент агента ждёт на диване — идёт к тому, кто взял заявку
    const c = AGENT_WAIT.get(e.requestId);
    if (c && !c.gone) { c.taken = true; c.taker = a; }
    if (a) anim('misc', null, e, () => bubble(a, trRu('✅ взял заявку'), 2.6));
  } else if (e.type === 'commission') {
    anim('agent', 'commission', e, agentCoins);
  } else if (e.type === 'group') {
    if (e.trip) anim('courier', `trip:${e.kind}`, e, courierAnim);
    if (a) anim('misc', null, e, () => bubble(a, '📲', 2));
  } else if (e.type === 'post') {
    anim('photo', 'post', e, photoFlash);
  } else if (e.type === 'chat') {
    anim('bot', `chat:${e.channel}`, e, botReply);
  }
}
// Перегон в сервис и из сервиса: пока сцена ждёт очереди — машина помечена, второй раз не ставим
function toService(v) { if (S.anim === 'off') { placeVehicle(v); return; } v.queuedMove = true; play('svcIn', [], () => { v.queuedMove = false; return serviceIn(v); }); }
function fromService(v) { if (S.anim === 'off') { placeVehicle(v); return; } v.queuedMove = true; play('svcOut', [], () => { v.queuedMove = false; return serviceOut(v); }); }
/**
 * Порядок на стоянках (раз в несколько секунд): техника «в ремонте» стоит только на парковке
 * сервиса или на подъёмнике — не на парковке компании; вышла из ремонта — уезжает из сервиса.
 * Нужно, если статус сменился, пока машина была занята в другой сцене (её как раз возвращали).
 */
function moveHome(v) { if (S.anim === 'off') { placeVehicle(v); return; } v.queuedMove = true; play('moveHome', [], () => { v.queuedMove = false; return moveHomeScene(v); }); }
function reconcileVehicles() {
  for (const v of VEH_BY_ID.values()) {
    if (v.claim || v.queuedMove) continue;
    // место стоянки сменили: свободная техника переезжает на внешнюю парковку или обратно к компании
    const parked = v.status === 'free' || v.status === 'reserve';
    if (parked && extOf(v) && v.slot && EXT.some((s) => !s.v)) { moveHome(v); continue; }
    if (parked && !extOf(v) && (v.ext || v.mode === 'friend') && v.mode !== 'toExt') { moveHome(v); continue; }
    const inService = Boolean(v.gspot) || LIFT.v === v;
    if (v.status === 'service' && !inService && (v.slot || GWAIT.some((g) => !g.v))) toService(v);
    else if (v.status !== 'service' && inService) fromService(v);
  }
}
function transition(v, from, to, who) {
  // анимации выключены — техника сразу на новом месте
  if (S.anim === 'off') { placeVehicle(v); return; }
  if (to === 'service') { toService(v); return; }
  if (from === 'service') { fromService(v); return; }
  // на внешней парковке: знакомый отдаёт технику клиенту, клиент возвращает её знакомому
  if (to === 'rent' && (v.ext || v.mode === 'friend' || v.mode === 'toExt')) { play('issueExt', [], () => issueExtScene(v)); return; }
  // Выдача и возврат — сценой с клиентом, только когда известно, кто это отметил. Статус сменился сам
  // (по расписанию, из другой системы) — людей не рисуем: техника просто встаёт на своё место
  if (to === 'rent' && v.slot && who) { play('issue', [], () => issueScene(v, who)); return; }
  if (from === 'rent' && (to === 'free' || to === 'reserve') && extOf(v)) { play('returnExt', [], () => returnExtScene(v)); return; }
  if (from === 'rent' && (to === 'free' || to === 'reserve') && who) { play('return', [], () => returnScene(v, who)); return; }
  placeVehicle(v);
}
function applyState(st) {
  S.offset = Date.parse(st.now) - Date.now();
  if (st.scope) {
    const was = scope.full;
    scope = st.scope;
    if (was !== scope.full && root) { DESK.key = ''; renderDesk(); }
  }
  const gap = lastSync && Date.now() - lastSync > 120000;
  const silent = firstSync || gap;
  lastSync = Date.now();
  cursor = st.cursor;
  // 1) события: лента и «кто это сделал»
  const fresh = (st.events || []).filter((e) => !SEEN.has(e.id));
  if (fresh.length && !silent) S.lastEventAt = nowMs();
  const moneyNow = fresh.some((e) => e.type === 'money');
  for (const e of fresh) {
    SEEN.add(e.id);
    if (e.type === 'chat') {
      const last = chatSeen.get(e.key) || 0;
      chatSeen.set(e.key, Date.parse(e.at));
      if (Date.parse(e.at) - last < 10 * 60000) { if (!silent) playEvent(e); continue; }
    }
    if ((e.type === 'status' || e.type === 'group') && e.staffId) for (const p of e.plates || [e.plate]) recentWho.set(plateKey(p), { id: e.staffId, at: Date.parse(e.at) || nowMs() });
    if (e.type === 'group' && !silent) observerBlink();
    if (e.type === 'photo' && e.plate) SHOTS.set(plateKey(e.plate), Date.parse(e.at));
    const [text, src, icon] = eventText(e);
    feed(text, src, icon, e.at);
    if (!silent) emoEvent(e, fresh);
    if (!silent) playEvent(e);
    // открыли игру сразу после заявки агента (5 минут) — клиент всё равно приезжает и ждёт, пока её возьмут
    else if (firstSync && e.type === 'request' && /agent|partner/i.test(e.channel || '') && nowMs() - Date.parse(e.at) < 5 * 60000
      && !fresh.some((x) => x.type === 'request_taken' && x.requestId === e.requestId)) playEvent(e);
  }
  // 2) сотрудники (на смене — по табелю группы)
  const ids = new Set();
  let homesDirty = false;
  for (const s of st.staff || []) {
    ids.add(s.id);
    let a = STAFF.get(s.id);
    if (!a) {
      a = newPerson({ kind: 'staff', sid: s.id, name: s.name, role: s.role, look: lookFor(s), present: false, state: 'off', hidden: true, fresh: true });
      a.avKey = JSON.stringify(s.avatar || null);
      STAFF.set(s.id, a); homesDirty = true;
    }
    if (a.role !== s.role) { a.role = s.role; a.look = lookFor(s); homesDirty = true; }
    // Внешность поменяли в конфигураторе (здесь или на другом устройстве)
    const avKey = JSON.stringify(s.avatar || null);
    if (a.avKey !== avKey) { a.avKey = avKey; a.look = lookFor(s); }
    a.name = isGuestView() ? trRu(s.name) : s.name; a.roleName = isGuestView() ? trRu(s.roleName) : s.roleName; a.since = s.since; a.left = s.left; a.remote = Boolean(s.remote);
    const la = s.lastAction ? Date.parse(s.lastAction) : null;
    if (a.state === 'rest' && la && la > (a.restAt || 0)) a.wanted = true;
    a.lastAction = la;
    a.onShift = s.present;
    // «живой» режим и дело — с сервера (по работе в портале); режим сменился — уходит с дивана, пляжа, прогулки
    a.mode = s.mode || null; a.act = s.act || null; a.live = s.live || null;
    if (['rest', 'wait', 'roam'].includes(a.state) && a.state !== wantState(a)) a.wanted = true;
    // «☕ Перерыв»: что-то сделал после начала — перерыв закончился
    a.onBreak = s.onBreak && !(la && la > Date.parse(s.onBreak)) ? s.onBreak : null;
  }
  for (const [id, a] of STAFF) if (!ids.has(id)) { removePerson(a); dropStaffBike(a); STAFF.delete(id); homesDirty = true; }
  if (homesDirty) assignHomes();
  for (const a of staffList()) {
    if (silent || a.fresh) { a.fresh = false; if (!a.busy) { a.present = a.onShift; placeStaff(a); } }
    else if (a.onShift && a.state === 'off' && !a.busy && !queued(a)) { a.state = 'queued'; play('arrive', [a], () => arrive(a)); }
    else if (!a.onShift && ['work', 'rest', 'break', 'wait', 'roam', 'act', 'rack', 'pause', 'fix', 'stroll'].includes(a.state)) {
      if (a.state !== 'work') a.wanted = true;
      play('leave', [a], function* () { yield* leave(a); a.present = false; dropStaffBike(a); });
    }
    // «☕ Перерыв» — идёт на диван или шезлонг
    if (a.onBreak && a.onShift && a.state === 'work' && !a.busy && !queued(a)) play('break', [a], () => takeBreak(a));
    // дело у техники или у стойки (фото, повреждение, ремонт, бронь)
    else if (a.act && !a.onBreak) startAct(a, a.act);
  }
  // 2б) ИИ-сотрудники — роботы (после людей: Сканер и Наставник подходят к сотруднику)
  applyRobots(st.robots || null, silent);
  // 3) техника
  carsData = st.cars || [];
  const carIds = new Set();
  for (const c of carsData) {
    carIds.add(c.id);
    let v = VEH_BY_ID.get(c.id);
    if (!v) { v = newVehicle(c); placeVehicle(v); continue; }
    v.data = c; v.model = c.model || v.model; v.plate = c.plate || v.plate;
    // Цвет и кузов поменяли в «Парке» — картинка меняется сразу
    v.color = colorOf(c); v.body = c.body || v.body;
    const wasErr = v.err ? v.err.text : null;
    v.err = c.overdue ? { level: 'error', text: trRu('Срок аренды прошёл — возврат не отмечен') } : c.needsRepair ? { level: 'warning', text: trRu('Нужен ремонт') } : null;
    // новая просрочка или «нужен ремонт» — тревога над машиной
    if (!silent && v.synced && v.err && v.err.text !== wasErr) anim('alarm', `veh${v.id}`, v, () => alarmAt(v, c.overdue ? trRu('просрочка') : trRu('нужен ремонт')));
    v.synced = true;
    if (v.status === c.status) continue;
    const old = v.status;
    v.status = c.status;
    if (silent) { if (!v.claim) placeVehicle(v); continue; }
    if (v.claim) continue;
    // Кто сделал — только по факту (лента портала или группы). Статус сменился сам (кончился срок аренды,
    // сверка с таблицей) — сцена без сотрудников: не приписываем действие тому, кто просто свободен в офисе
    const w = recentWho.get(plateKey(c.plate));
    const whoId = w && nowMs() - w.at < WHO_FRESH_MS ? w.id : null;
    transition(v, old, c.status, whoId ? STAFF.get(whoId) : null);
  }
  for (const v of [...VEH_BY_ID.values()]) if (!carIds.has(v.id)) removeVehicle(v);
  // 4) заявки: новые — письмо к менеджеру; с сайта — гость садится к менеджеру
  REQ = (st.requests || []).filter((r) => r.status === 'new');
  // уже ждут дольше 20 минут, когда открыли игру (или после перерыва связи) — без тревоги
  if (silent) for (const r of REQ) if (nowMs() - Date.parse(r.at) > 20 * 60000) LATE_SEEN.add(r.id);
  for (const r of st.requests || []) {
    if (r.status === 'new' && !reqSeen.has(r.id)) {
      reqSeen.add(r.id);
      if (!silent) anim('request', `rq${r.id}`, r, () => {
        // Уведомление получают все, кто разбирает заявки, — письмо летит к каждому (никого нет — к двери офиса)
        const icon = CH_ICON[r.channel] || '📨';
        const to = salesTeam().filter((a) => !a.hidden).slice(0, 4);
        const from = [S.camX + 30 / S.zoom, S.camY + 30 / S.zoom];
        if (!to.length) flyIcon(icon, from, () => doorPoint(), () => sound('ding'));
        to.forEach((m, i) => flyIcon(icon, from, () => anchor(m, 2), () => { bubble(m, '❗', 1.4); if (!i) sound('ding'); }));
        if (/site|web/.test(r.channel)) guestRequest();
        const mk = staffList().find((x) => x.role === 'marketing' && x.present && !x.hidden && !x.busy);
        if (mk) bubble(mk, '🎉', 1.6);
      });
    }
    if (r.status === 'taken') reqTaken.add(r.id);
  }
  // 5) деньги: два «сейфа» — все операционные и все залоги (офис + на руках у сотрудников), монеты при изменении
  if (st.finance && !st.finance.hidden) {
    const was = { ...S.safes };
    S.safes = { op: st.finance.cashToday || 0, dep: st.finance.depositsHeld || 0 };
    // сейф изменился без движения денег в ленте (например, сверка «Финансов») — монеты сами по себе
    if (!silent && finInfo && !moneyNow) {
      for (const id of ['op', 'dep']) {
        const d = S.safes[id] - was[id];
        if (Math.abs(d) >= 1) anim('safe', `delta:${id}`, { d }, () => { if (d > 0) flyCoins(doorPoint(), anchor(SAFES_OBJ[id], 0), 5); else flyCoins(anchor(SAFES_OBJ[id], 0), doorPoint(), 4); floatText(anchor(SAFES_OBJ[id], 0), `${d > 0 ? '+' : '−'}${money(Math.abs(d))}`, d > 0 ? '#7dff9b' : '#ff8a80'); });
      }
    }
    finInfo = st.finance;
    renderSide();
  } else if (st.finance) {
    // Деньги компании этой роли не видны («смотреть как» менеджера и т. п.): сейфы пустые, без монет и подписей
    const had = finInfo !== null || S.safes.op || S.safes.dep;
    finInfo = null;
    S.safes = { op: 0, dep: 0 };
    if (had) renderSide();
  }
  // 6) сайт и боты: гости в шоуруме = посетители сайта сейчас
  siteInfo = st.site || siteInfo;
  chatInfo = st.chats || chatInfo;
  COUNTER.n = siteInfo.online; COUNTER.sources = siteInfo.sources || [];
  syncGuests();
  firstSync = false;
  syncError = null;
}
function syncGuests() {
  const target = Math.min(24, siteInfo.online || 0);
  const live = GUESTS.filter((g) => !g.leaving && !g.gone);
  const labels = [];
  for (const s of siteInfo.sources || []) for (let i = 0; i < s.n; i++) labels.push(s.name);
  if (live.length < target) for (let i = live.length; i < target; i++) later((i - live.length) * 0.8, () => { if (GUESTS.filter((g) => !g.leaving && !g.gone).length < Math.min(24, siteInfo.online || 0)) spawnGuest(labels[i] || ''); });
  else for (const g of live.slice(target)) g.leaving = true;
}
let pollTimer = null;
// Вкладка скрыта — сервер не опрашиваем (раз в 30 с только проверяем, не вернулись ли)
const HIDDEN_CHECK_MS = 30000;
async function poll() {
  clearTimeout(pollTimer);
  if (!running) return;
  if (document.hidden) { pollTimer = setTimeout(poll, HIDDEN_CHECK_MS); return; }
  try {
    // «Смотреть как» — мир тоже глазами выбранной роли
    const qs = new URLSearchParams();
    if (cursor) qs.set('since', cursor);
    if (DESK.as) qs.set('as', DESK.as);
    if (DESK.as && DESK.who) qs.set('who', String(DESK.who));
    const pulseHeader = window.STAFF_PULSE ? { 'X-Staff-Pulse': window.STAFF_PULSE.header() } : {};
    const res = await fetch(`/api/staff/game/state${qs.toString() ? `?${qs}` : ''}`, { credentials: 'same-origin', cache: 'no-store', headers: pulseHeader });
    if (res.status === 401 || res.status === 403) { syncError = trRu('Нет доступа к «Игре».'); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    applyState(await res.json());
  } catch (err) {
    syncError = trRu('Нет связи с порталом — повторю через несколько секунд.');
  }
  if (running) pollTimer = setTimeout(poll, firstSync ? 3000 : 6000);
}

// Вернулись на вкладку — сразу свежие данные (после долгой паузы мир догоняет без анимаций)
document.addEventListener('visibilitychange', () => { if (!document.hidden && running) { poll(); pollDesk(); } });

/* ---------- обновление мира ---------- */
function moveAlong(e, dt, speed) {
  let d = speed * dt, moved = 0;
  while (d > 1e-6 && e.path.length) {
    const [tx, ty] = e.path[0];
    const dx = tx - e.x, dy = ty - e.y, L = Math.hypot(dx, dy);
    if (L > 1e-6) { e.dirx = dx / L; e.diry = dy / L; }
    if (L <= d) { e.x = tx; e.y = ty; d -= L; moved += L; e.path.shift(); }
    else { e.x += (dx / L) * d; e.y += (dy / L) * d; moved += d; d = 0; }
  }
  return moved;
}
const mechanicWorking = (v) => staffList().some((a) => a.role === 'service' && a.present && !a.hidden
  && ((a.state === 'act' && a.actNow && a.actNow.kind === 'service') || (a.state === 'fix' && a.fixV === v && a.pose === 'repair' && !a.moving)));
function updateVehicle(v, dt) {
  // у дома: в аренде — утром (или после короткой остановки) снова на дороги
  if (v.mode === 'house' && v.atHouse && !v.claim && v.status === 'rent' && !v.staffOf && dt > 0) {
    if ((v.houseWhy === 'visit' && S.gt > v.until) || (v.houseWhy === 'night' && !isNight(v)) || v.houseWhy === 'overflow') leaveHouse(v);
  }
  if (v.park && S.gt > v.park) { v.park = 0; cruiseNext(v); }
  // свободна и стоит у знакомого, а он ею пользуется — днём иногда уезжает по делам и возвращается
  if (v.mode === 'ext' && v.ext && !v.claim && !v.queuedMove && v.status === 'free' && dt > 0) {
    const p = extOf(v);
    if (p && p.inUse && !isNight(v)) {
      if (!v.extNext) v.extNext = S.gt + rnd(20, 120);
      else if (S.gt > v.extNext) { v.extNext = 0; friendDrive(v); }
    }
  }
  if (v.path.length && !v.hidden) {
    moveAlong(v, dt, v.speed);
    if (Math.abs(v.dirx || 0) > Math.abs(v.diry || 0)) { v.dir = 'x'; v.sgn = Math.sign(v.dirx) || 1; }
    else { v.dir = 'y'; v.sgn = Math.sign(v.diry) || 1; }
    if (!v.path.length && v.cb) { const cb = v.cb; v.cb = null; cb(); }
  }
  const onRoad = tAt(Math.floor(v.x), Math.floor(v.y)) === T.ROAD && v.path.length > 0;
  const tx = onRoad ? (v.diry || 0) * 0.2 : 0, ty = onRoad ? -(v.dirx || 0) * 0.2 : 0;
  const k = Math.min(1, dt * 6);
  v.ox += (tx - v.ox) * k; v.oy += (ty - v.oy) * k;
  v.z = LIFT.v === v && Math.hypot(v.x - LIFT.x, v.y - LIFT.y) < 0.05 ? LIFT.h + 2 : 0;
  v.sparks = LIFT.v === v && v.status === 'service' && LIFT.h > 5 && mechanicWorking(v);
  if (v.sparks && animOn('lift') && Math.random() < (reduced ? 0.15 : 0.6) && dt > 0) {
    const p = up(iso(LIFT.x + 0.25, LIFT.y + 0.3), LIFT.h + 6);
    FX.push({ x: p[0], y: p[1], vx: rnd(-45, 45), vy: rnd(-70, -20), life: 0, max: rnd(0.25, 0.5), c: pick(['#fff6a8', '#ffd34d', '#ff9f1a', '#ffffff']), g: 220 });
  }
}
const atHome = (a) => a.home && Math.hypot(a.x - a.home.p[0], a.y - a.home.p[1]) < 0.06;
function updatePerson(a, dt) {
  if (!a.present || a.hidden) { a.moving = false; return; }
  if (a.path.length) {
    if (['sit', 'sad', 'lie', 'repair', 'cable', 'press', 'sip', 'smoke'].includes(a.pose)) a.pose = 'stand';
    const moved = moveAlong(a, dt, a.speed * (a.speedMul || 1));
    a.moving = moved > 0;
    a.step += moved * 2.4;
    const sx = (a.dirx || 0) - (a.diry || 0);
    if (Math.abs(sx) > 0.05) a.face = sx > 0 ? 1 : -1;
    a.back = (a.dirx || 0) + (a.diry || 0) < -0.2;
  } else a.moving = false;
  if (a.kind !== 'staff' || a.busy || a.state !== 'work') return;
  // пора на пляж (без задач и давно без дел) — идёт туда сразу, не заходя на своё место
  if (!atHome(a) && !queued(a) && wantState(a) === 'rest') { a.restAt = nowMs(); play('rest', [a], () => rest(a)); return; }
  if (!a.path.length && !atHome(a)) { a.path = walkRoute([a.x, a.y], a.home.p, a.home.via); return; }
  if (a.path.length) return;
  a.pose = a.role === 'service' ? 'stand' : a.home.pose;
  a.face = a.home.face; a.back = Boolean(a.home.back);
  if (a.home.desk) DESKS[a.home.desk].on = true;
  if (queued(a)) return;
  // механик сам ставит на подъёмник следующую технику из очереди
  if (a.role === 'service' && !LIFT.v) {
    const w = VEH.find((v) => v.gspot && v.status === 'service' && !v.claim && !v.path.length);
    if (w) { play('toLift', [], () => toLift(w)); return; }
  }
  // режим: 45 минут без дел — пляж, 15 — кофе на диване, портал с телефона — ходит по территории.
  // Есть задачи — ждёт у своего места (wantState); механик работает в гараже
  const m = modeOf(a), want = wantState(a);
  if (want === 'rest') { a.restAt = nowMs(); play('rest', [a], () => rest(a)); }
  else if (want === 'wait') play('idle', [a], () => waitScene(a));
  else if (want === 'roam') play('roam', [a], () => roam(a));
  else if (a.home.server) srvRoutine(a, m);
  else if (a.role === 'service') mechRoutine(a, m);
  else if (IDLE_MODES.includes(m)) hangRoutine(a);
}
/** Админ у стойки: нажал кнопку — мигнул огонёк; переключает кабель — короткая вспышка искр у разъёма (как у механика) */
function srvLife(dt) {
  const a = srvAdmin();
  if (!dt || !a || !a.present || a.hidden || a.moving || !inServer(a) || !animOn('server')) return;
  const at = (z) => up(iso(a.x + 0.05, SRV_RACK.y + SRV_RACK.ly / 2), z);
  if (a.pose === 'press') {
    const tap = Math.sin(S.gt * 6 + a.seed) > 0.55;
    if (tap && !a.tapped) {
      const p = at(rnd(11, 15));
      for (let i = 0; i < 2; i++) FX.push({ x: p[0] + rnd(-2, 2), y: p[1], vx: rnd(-5, 5), vy: rnd(-10, -3), life: 0, max: 0.35, c: pick(['#4ade80', '#bbf7d0', '#ffffff']), g: 0 });
    }
    a.tapped = tap;
  } else if (a.pose === 'cable' && S.gt >= (SRV.zapAt || 0)) {
    SRV.zapAt = S.gt + rnd(1.2, 2.4);
    const p = at(17);
    for (let i = 0; i < (reduced ? 2 : 6); i++) FX.push({ x: p[0], y: p[1], vx: rnd(-30, 30), vy: rnd(-50, -10), life: 0, max: rnd(0.2, 0.45), c: pick(['#e0f2fe', '#7dd3fc', '#fef08a', '#ffffff']), g: 200 });
  }
}
// Рука у рта (затяжка, глоток): около 1,3 секунды каждые 4,5 секунды — одинаково в 2D и 3D
const mouthUp = (a, t) => (t * 0.22 + (a.seed || 0)) % 1 < 0.28;
/** Кофе и курилка: дымок после затяжки, пар над стаканом и над аппаратом, пока наливает */
function chillFx(dt) {
  if (!dt || !animOn('pause')) return;
  if (S.gt < CHILL.brew && Math.random() < dt * 6) {
    const p = up(iso(CHILL.machine[0] + 0.14, CHILL.machine[1]), 7);
    FX.push({ x: p[0] + rnd(-1, 1), y: p[1], vx: rnd(-3, 3), vy: rnd(-14, -8), life: 0, max: 0.9, c: '#f8fafc', g: 0, a: 0.7 });
  }
  for (const a of PEOPLE) {
    if (!a.present || a.hidden || a.moving || (a.pose !== 'smoke' && a.pose !== 'sip')) continue;
    const upNow = mouthUp(a, S.rt), f = a.face >= 0 ? 1 : -1, base = iso(a.x, a.y);
    if (a.pose === 'smoke' && a.wasUp && !upNow) {
      for (let i = 0; i < (reduced ? 2 : 4); i++) FX.push({ x: base[0] + f * 3 + rnd(-1, 1), y: base[1] - 13, vx: f * rnd(3, 9) + rnd(-2, 2), vy: rnd(-10, -3), life: 0, max: rnd(1.3, 1.9), c: pick(['#e5e7eb', '#d1d5db', '#f3f4f6']), g: -3, s: 2, a: 0.75 });
    }
    a.wasUp = upNow;
    if (a.pose === 'sip' && !upNow && Math.random() < dt * 0.8) FX.push({ x: base[0] + f * 5, y: base[1] - 11, vx: rnd(-2, 2), vy: rnd(-8, -5), life: 0, max: 0.8, c: '#ffffff', g: 0, a: 0.6 });
  }
}
const TUMBLE = { x: 11.6, y: 15.2, ph: 0, active: false };
const LATE_SEEN = new Set();
function updateWorld(dt) {
  S.rt += dt;
  S.sim = phuketMinutes();
  const drop = Boolean(S.intro && S.intro.t < S.intro.dur);   // мир падает на место — стоит; под надписью уже живёт
  const t = drop ? 0 : dt;
  S.gt += t;
  DOOR.open += ((PEOPLE.some((p) => p.present && !p.hidden && Math.hypot(p.x - 16.5, p.y - 16) < 0.95) || robotNear(16.5, 16, 0.95) || S.gt < DOOR.hold ? 1 : 0) - DOOR.open) * Math.min(1, dt * 8);
  // дверь серверной: открыта, пока кто-то проходит или владелец/админ входит в «город модулей»
  SRV.open += ((PEOPLE.some((p) => p.present && !p.hidden && Math.hypot(p.x - SRV_DOOR[0], p.y - SRV_DOOR[1]) < 0.7) || S.gt < SRV.hold ? 1 : 0) - SRV.open) * Math.min(1, dt * 6);
  srvLife(t);
  chillFx(t);
  LIFT.h += (LIFT.target - LIFT.h) * Math.min(1, t * 3);
  for (const v of VEH) updateVehicle(v, drop ? dt * 0.8 : t);
  if (drop) return;
  // задачи над головами: не взятая заявка — у всех менеджеров на месте (её видят все; нет менеджеров — у админа и владельца),
  // техника в ремонте — у всех механиков на месте. Никого не назначаем сами
  const ms = salesTeam();
  for (const a of staffList()) a.tasks = [];
  for (const r of REQ) for (const a of ms) a.tasks.push({ kind: 'req', id: r.id, icon: CH_ICON[r.channel] || '📨', what: `${trRu('Заявка')} ${CH_RU[r.channel] || r.channel}${r.what ? `: ${r.what}` : ''}`, at: r.at, late: nowMs() - Date.parse(r.at) > 20 * 60000 });
  const mechs = staffList().filter((a) => a.role === 'service' && a.present);
  for (const v of VEH) if (v.status === 'service' && !v.staffOf) for (const a of mechs) a.tasks.push({ kind: 'svc', icon: '🔧', what: `${v.model} (${v.plate})`, late: false });
  // выдача или возврат по плану в ближайший час — у всех, кто выдаёт и принимает (на месте)
  const dlv = staffList().filter((a) => a.role === 'delivery' && a.present);
  for (const v of VEH) {
    const pl = v.data && v.data.plan;
    if (!pl || v.staffOf || Math.abs(Date.parse(pl.at) - nowMs()) > PLAN_MS) continue;
    for (const a of dlv) a.tasks.push({ kind: 'plan', icon: pl.kind === 'pickup' ? '🔑' : '↩️', what: `${pl.kind === 'pickup' ? trRu('выдача') : trRu('возврат')} ${hm(pl.at)} · ${v.model}${v.plate ? ` (${v.plate})` : ''}`, late: false });
  }
  for (const a of PEOPLE.slice()) updatePerson(a, t);
  updateRobots(t);
  if (!firstSync && S.rt - (S.fixT || 0) > 3) { S.fixT = S.rt; reconcileVehicles(); }
  // заявка ждёт дольше 20 минут — тревога над всеми, у кого она в очереди (один раз на заявку)
  for (const r of REQ) {
    if (LATE_SEEN.has(r.id) || nowMs() - Date.parse(r.at) <= 20 * 60000) continue;
    LATE_SEEN.add(r.id);
    if (firstSync) continue;
    for (const a of ms) if (!a.hidden) anim('alarm', `late${r.id}:${a.sid}`, a, () => alarmAt(a, trRu('заявка ждёт')));
  }
  pumpAnims();
  tryStart();
  stepScenarios();
  for (let i = 0; i < LATER.length; i++) if (S.gt >= LATER[i].at) { const f = LATER[i].fn; LATER.splice(i--, 1); f(); }
  const clients = PEOPLE.some((p) => p.kind === 'client' || p.kind === 'guest');
  if (clients || REQ.length) S.quietSince = nowMs();
  TUMBLE.active = !clients && managers().length > 0 && nowMs() - S.quietSince > 20 * 60000;
  if (TUMBLE.active) {
    TUMBLE.ph += t * 1.4;
    const u = (Math.sin(TUMBLE.ph * 0.35) + 1) / 2;
    TUMBLE.x = lerp(11.5, 21.6, u); TUMBLE.y = lerp(15.3, 12.7, u);
  }
}
function updateFx(dt) {
  for (let i = 0; i < FX.length; i++) { const p = FX[i]; p.life += dt; p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; if (p.life > p.max) FX.splice(i--, 1); }
  for (let i = 0; i < FLY.length; i++) { const f = FLY[i]; f.t += dt; if (f.t >= f.dur) { FLY.splice(i--, 1); if (f.onEnd) f.onEnd(); } }
  for (let i = 0; i < FLOAT.length; i++) { const f = FLOAT[i]; f.t += dt; if (f.t > f.dur) FLOAT.splice(i--, 1); }
  for (let i = 0; i < FLASH.length; i++) { FLASH[i].t += dt; if (FLASH[i].t > 0.6) FLASH.splice(i--, 1); }
  for (let i = 0; i < ALARMS.length; i++) if (ALARMS[i].until < S.rt) ALARMS.splice(i--, 1);
}
function flyPos(f) {
  const u = clamp(f.t / f.dur, 0, 1);
  const bb = typeof f.b === 'function' ? f.b() : f.b;
  const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
  return [lerp(f.a[0], bb[0], e), lerp(f.a[1], bb[1], e) - Math.sin(u * Math.PI) * f.h];
}

/* ---------- отрисовка ---------- */
function nightAlpha() {
  const h = S.sim / 60;
  if (h >= 18.5) return clamp((h - 18.5) / 2.5, 0, 1) * 0.38;
  if (h < 6) return 0.38;
  if (h < 7) return (7 - h) * 0.38;
  return 0;
}
function introDrop(x, y, kind) {
  const p = Math.min(1, S.intro.t / S.intro.dur);
  const d = clamp(Math.hypot(x - 20, y - 17) / 24, 0, 1);
  const start = kind === 'tile' ? d * 0.42 : 0.36 + d * 0.3;
  const local = clamp((p - start) / 0.2, 0, 1);
  if (local <= 0) return null;
  return (1 - (1 - Math.pow(1 - local, 3))) * 70;
}
/* ---------- новая графика (3D): загрузка по кнопке 3D/2D, выключение, данные для кадра ----------
 * game3d.js и three.js грузятся только здесь — во вкладке «Игра» и только если выбрана новая графика.
 * Нет WebGL, файл не загрузился, видеокарта сбросилась — сама возвращается старая графика (2D). */
const G3 = { want: store.get('gm.gfx') !== '2d', state: 'off', mod: null, why: '', cam: '', busyAt: 0, skipped: 0, token: 0 };
// Телефон: в 3D, пока карту не трогают, — 30 кадров в секунду (меньше греется и садится батарея);
// палец на экране, камера едет или идёт заставка — снова плавно
const PHONE = Boolean((window.matchMedia && matchMedia('(pointer: coarse)').matches) || Math.min(screen.width || 9999, screen.height || 9999) < 700);
const NULL_CTX = (() => { const c = document.createElement('canvas'); c.width = 1; c.height = 1; return c.getContext('2d'); })();
const BUF_CTX = buf.getContext('2d');
let frameDt = 1 / 60;
function webglOk() {
  try { const c = document.createElement('canvas'); return Boolean(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}
function world3d() {
  // в 3D офис — светлый, как в первом макете (белые стены, светлый карниз)
  return { MW, MH, map, T, OX, OY, marks: MARKS, wallFix: { [OFFICE.R]: '#f4f1ea', [OFFICE.L]: '#f4f1ea', [OFFICE.cap]: '#e2dbcf', [GARAGE_C.R]: GARAGE_C.L },
    items: objs.filter((o) => o.k3).map((o) => o.k3), vehModel, VCOL };
}
/* Загрузка 3D: файл, сборка мира, шейдеры — страница бывает занята по секунде и больше. Всё это время
 * поверх — заставка загрузки (её анимация — только CSS, браузер рисует её сам, она не замирает).
 * Мир показываем и роняем на место, когда 3D уже собран и первый кадр нарисован под заставкой. */
function start3d() {
  if (!G3.want || G3.state !== 'off' || !stage) return;
  if (!webglOk()) { G3.state = 'failed'; G3.why = 'webgl'; gfxButton(); introGo(false); return; }
  G3.state = 'loading';
  const tk = ++G3.token;
  const alive = () => tk === G3.token && G3.want && G3.state === 'loading' && stage;
  gfxButton();
  splashStep(1, trRu('Загружаем 3D-графику…'));
  import(`./${window.STAFF_GAME_FILES ? window.STAFF_GAME_FILES.g3d : 'game3d.js?v=10'}`).then(async (m) => {
    if (!alive()) return;
    splashStep(2, trRu('Строим мир…'));
    await paint();   // сначала надпись на экране, потом сборка (она занимает страницу)
    if (!alive()) return;
    G3.mod = m.create3d({ stage, before: cv, world: world3d(), onLost: () => fail3d('lost') });
    G3.mod.resize(cssW, cssH, DPR);
    splashStep(3, trRu('Готовим свет и тени…'));
    await paint();
    if (G3.mod.warm) await G3.mod.warm();
    if (!alive() || !G3.mod) return;
    G3.mod.frame(view3d());   // первый кадр — ещё под заставкой: что не успело — докомпилируется здесь
    await paint();
    if (!alive() || !G3.mod) return;
    G3.state = 'on';
    stage.classList.add('gm-3d');
    gfxButton();
    splashReveal(Boolean(S.introPending));
    introGo(true);
  }).catch((err) => { if (tk === G3.token) fail3d(String((err && err.message) || err).slice(0, 200)); });
}
function stop3d() {
  G3.token++;
  if (G3.mod) { try { G3.mod.dispose(); } catch (e) { /* уже освобождено */ } }
  G3.mod = null;
  if (stage) stage.classList.remove('gm-3d');
  if (SPLASH.on) splashOut();
  introGo(false);
}
function fail3d(why) {
  stop3d();
  G3.state = 'failed'; G3.why = why;
  gfxButton();
  gameToast(`⚠️ ${trRu('3D не запустилась — включена старая графика')}`);
}
function setGfx(want) {
  G3.want = want;
  store.set('gm.gfx', want ? '3d' : '2d');
  if (want) { G3.state = 'off'; start3d(); } else { stop3d(); G3.state = 'off'; }
  gfxButton();
}

/* ---------- заставка загрузки ---------- */
// свой пиксельный скутер с водителем (прямоугольники 20×14)
const SPLASH_BIKE = `<svg viewBox="0 0 20 14" shape-rendering="crispEdges">${[
  [9, 0, 3, 1, '#f5f5f4'], [8, 1, 4, 2, '#f5f5f4'], [11, 1, 1, 1, '#1f2937'],
  [8, 3, 3, 4, '#3b82f6'], [11, 4, 3, 1, '#e0b48a'], [13, 2, 3, 1, '#111827'],
  [14, 3, 2, 6, '#f97316'], [16, 4, 1, 2, '#fde68a'], [5, 7, 3, 1, '#111827'], [8, 7, 4, 2, '#1f2937'],
  [4, 8, 4, 3, '#f97316'], [8, 9, 8, 2, '#f97316'], [3, 8, 1, 1, '#ef4444'],
  [4, 11, 4, 3, '#111827'], [5, 12, 2, 1, '#9ca3af'], [14, 11, 4, 3, '#111827'], [15, 12, 2, 1, '#9ca3af']
].map(([x, y, w, h, c]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`).join('')}</svg>`;
const SPLASH = { on: false, n: 0 };
const paint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
function splashEl() { return root && root.querySelector('[data-gm-splash]'); }
function splashStep(n, text) {
  const el = splashEl();
  if (!el || !stage) return;
  if (!SPLASH.on) {
    SPLASH.on = true; SPLASH.n++;
    el.classList.remove('gm-splash--reveal', 'gm-splash--out');
    // на низком экране (телефон боком) — мельче и выше: внизу строка помощника
    el.style.setProperty('--gm-ts', `${Math.round(clamp(Math.min(cssW / 13, cssH / 11), 16, 46))}px`);
    el.style.setProperty('--gm-ty', cssH < 520 ? '22%' : '36%');
    el.hidden = false;
    stage.classList.add('gm-loading');
  }
  el.dataset.step = String(n);
  const s = el.querySelector('[data-gm-splash-step]');
  if (s) s.textContent = text;
}
// 3D готов: фон и полоска загрузки тают; надпись остаётся до конца заставки (keepTitle) или тает вместе с ними
function splashReveal(keepTitle) {
  const el = splashEl();
  SPLASH.on = false;
  if (stage) stage.classList.remove('gm-loading');
  if (!el || el.hidden) return;
  if (!keepTitle) { splashOut(); return; }
  S.titleDom = true;
  el.classList.add('gm-splash--reveal');
}
function splashOut() {
  const el = splashEl();
  SPLASH.on = false;
  if (stage) stage.classList.remove('gm-loading');
  if (!el || el.hidden) return;
  el.classList.add('gm-splash--out');
  const n = ++SPLASH.n;
  setTimeout(() => { if (n === SPLASH.n) { el.hidden = true; el.classList.remove('gm-splash--reveal', 'gm-splash--out'); } }, 700);
}
function gfxButton() {
  const btn = root && root.querySelector('[data-gm-act="gfx"]');
  if (!btn) return;
  btn.textContent = G3.state === 'loading' ? '…' : G3.state === 'on' ? '3D' : '2D';
  btn.setAttribute('aria-pressed', String(G3.state === 'on'));
}
/** Куда смотрит человек в 3D: идёт — по ходу; за столом — к столу; иначе — как в 2D (лицом/спиной, влево/вправо) */
function heading3d(a) {
  if (a.moving && (a.dirx || a.diry)) return [a.dirx || 0, a.diry || 0];
  if ((a.pose === 'sit' || a.pose === 'sad') && a.home && a.home.desk && atHome(a)) return [0, 1];
  const f = a.face >= 0;
  return a.back ? (f ? [0, -1] : [-1, 0]) : (f ? [1, 0] : [0, 1]);
}
/** Люди для 3D: вид, поза, вещь в руке; седок — на своей технике */
function people3d() {
  const out = [];
  const put = (a, pose, extra) => {
    const L = a.look || {}, h = heading3d(a);
    out.push({ id: a.id, x: a.x, y: a.y, hx: h[0], hy: h[1], pose, moving: Boolean(a.moving), step: a.step || 0, seed: a.seed || 0, carry: a.carry || null,
      skin: L.skin, hair: L.hair, hairLen: L.hairLen || 'short', body: L.body || 'm', shirt: L.shirt, pants: L.pants, hat: L.hat || null, glasses: Boolean(L.glasses),
      desk: Boolean(a.home && pose === 'sit' && atHome(a) && (a.home.server || (a.home.desk && DESKS[a.home.desk].on))), ...extra });
  };
  for (const a of PEOPLE) if (a.present && !a.hidden) put(a, isWater(tAt(Math.floor(a.x), Math.floor(a.y))) ? 'swim' : a.pose);
  for (const v of VEH) if (!v.hidden && v.rider) put(v.rider, 'ride', { ride: v.id, moving: false });
  return out;
}
/** Что нужно 3D в этом кадре: камера, время Пхукета, двери, подъёмник, сейфы, экраны, техника, люди */
function view3d() {
  const desks = {};
  for (const id of Object.keys(DESKS)) desks[id] = DESKS[id].on;
  const days = (finInfo && finInfo.profit && finInfo.profit.days) || [];
  return { camX: S.camX, camY: S.camY, zoom: S.zoom, w: cssW, h: cssH, dt: frameDt, rt: S.rt, sim: S.sim,
    intro: S.intro ? Math.min(1, S.intro.t / S.intro.dur) : null, door: DOOR.open, sdoor: SRV.open, lift: LIFT.h, desks, safes: S.safes,
    counter: COUNTER.n, tv: days.slice(-10).map((d) => d.profit), robots: robots3d(),
    veh: VEH.filter((v) => !v.hidden).map((v) => ({ id: v.id, body: bodyOf(v), color: v.color, x: v.x + v.ox, y: v.y + v.oy, z: v.z || 0, dir: v.dir, sgn: v.sgn || 1 })),
    people: people3d() };
}
/** В 3D сейфы, экран прибыли, табло и робот рисуются там; здесь только считаем, куда нажимать */
function hits3d() {
  setCtx(NULL_CTX);
  try { for (const o of objs) if (o.hit2d) o.draw(o); } finally { setCtx(BUF_CTX); }
}
/** Старая графика: море с волнами, земля (готовая картинка или падающие плитки в заставке), пена */
function drawGround2d(cx, cy, bw, bh, vis) {
  for (const w of waves) {
    if (!vis(w.x, w.y, 10)) continue;
    const a = (Math.sin(S.rt * w.s + w.p) + 1) / 2;
    b.globalAlpha = 0.15 + a * 0.45; b.fillStyle = '#8fe0ee';
    b.fillRect(Math.round(w.x + Math.sin(S.rt * 0.5 + w.p) * 3), Math.round(w.y), w.w, 1);
  }
  b.globalAlpha = 1;
  if (S.intro) {
    forTiles((x, y) => {
      const off = introDrop(x, y, 'tile');
      if (off === null) return;
      dropOff = off; b.globalAlpha = clamp(1 - off / 70, 0.2, 1);
      drawTile(b, x, y);
    });
    dropOff = 0; b.globalAlpha = 1;
  } else b.drawImage(stat, 0, 0);
  b.fillStyle = '#f2fdff';
  for (const f of foam) {
    if (!vis(f.a[0], f.a[1], 20)) continue;
    const a = (Math.sin(S.rt * 1.6 + f.p) + 1) / 2;
    if (a < 0.35) continue;
    b.globalAlpha = a * 0.7;
    for (const t of [0.2, 0.5, 0.8]) b.fillRect(Math.round(lerp(f.a[0], f.b[0], t)), Math.round(lerp(f.a[1], f.b[1], t) + Math.sin(S.rt * 2 + f.p) * 1.2), 2, 1);
  }
  b.globalAlpha = 1;
}
function render() {
  const z = S.zoom;
  const d3 = G3.state === 'on' && G3.mod;
  if (d3) G3.mod.frame(view3d());
  // Чёткость: сколько точек на пиксель мира (не больше, чем на экране; ×4 по стороне — при сильном приближении)
  RES = clamp(Math.floor(z * DPR + 0.01), 1, z >= 3 ? 4 : 2);
  const bw = Math.ceil(cssW / z) + 2, bh = Math.ceil(cssH / z) + 2;
  const pw = bw * RES, ph = bh * RES;
  if (buf.width !== pw || buf.height !== ph) { buf.width = pw; buf.height = ph; }
  const cx = Math.floor(S.camX), cy = Math.floor(S.camY);
  b.setTransform(1, 0, 0, 1, 0, 0);
  b.imageSmoothingEnabled = false;
  // В 3D земля, море и здания — на холсте под этим; здесь только техника, люди, подписи
  if (d3) b.clearRect(0, 0, pw, ph);
  else { b.fillStyle = '#17698c'; b.fillRect(0, 0, pw, ph); }
  b.setTransform(RES, 0, 0, RES, -cx * RES, -cy * RES);
  const vis = (sx, sy, m = 90) => sx > cx - m && sx < cx + bw + m && sy > cy - m && sy < cy + bh + m;
  if (!d3) drawGround2d(cx, cy, bw, bh, vis);
  else hits3d();
  const list = [];
  for (const o of objs) { if (d3 && o.k3 !== undefined) continue; const p = iso(o.x, o.y); if (vis(p[0], p[1])) list.push({ d: o.depth, o }); }
  for (const v of VEH) if (!v.hidden) list.push({ d: v.x + v.y + (LIFT.v === v ? 0.3 : 0), v });
  for (const a of PEOPLE) if (a.present && !a.hidden) list.push({ d: a.x + a.y + 0.02, a });
  for (const r of ROBOTS.values()) list.push({ d: r.x + r.y + (r.fly ? 0.3 : 0.02), r });
  if (TUMBLE.active) list.push({ d: TUMBLE.x + TUMBLE.y, t: TUMBLE });
  list.sort((p, q) => p.d - q.d);
  for (const it of list) {
    const e = it.o || it.v || it.a || it.r || it.t;
    if (S.intro) { const off = introDrop(e.x, e.y, 'obj'); if (off === null) continue; dropOff = off; }
    if (it.o) it.o.draw(it.o);
    else if (it.v) drawVehicle(it.v, d3);
    else if (it.a) {
      const p = iso(it.a.x, it.a.y);
      const keep = it.a.pose;
      if (isWater(tAt(Math.floor(it.a.x), Math.floor(it.a.y)))) it.a.pose = 'swim';
      // в 3D человек нарисован там; здесь только где он на экране (нажатия, пузыри)
      if (d3) setCtx(NULL_CTX);
      try { drawPerson(it.a, p[0], p[1]); } finally { if (d3) setCtx(BUF_CTX); }
      it.a.pose = keep;
    } else if (it.r) {
      // в 3D робот нарисован там; здесь только где он на экране
      const p = iso(it.r.x, it.r.y);
      if (d3) setCtx(NULL_CTX);
      try { drawRobot(it.r, p[0], p[1]); } finally { if (d3) setCtx(BUF_CTX); }
    } else drawTumble(it.t);
    dropOff = 0;
  }
  dropOff = 0;
  if (!S.intro) {
    // очередь задач — цифрой на табличке человека (стопок над головой нет)
    for (const f of FLY) {
      if (f.t < 0 || f.kind !== 'coin') continue;
      const [x, y] = flyPos(f);
      px(x - 2, y - 2, 4, 4, '#f2c94c'); px(x - 2, y - 2, 2, 1, '#fff6c8'); px(x + 1, y + 1, 1, 1, '#b8871f');
    }
    for (const p of FX) { b.globalAlpha = clamp(1 - p.life / p.max, 0, 1) * (p.a || 1); px(p.x, p.y, p.s || 1, p.s || 1, p.c); }
    b.globalAlpha = 1;
    const sel = S.selected && S.selected.e;
    if (sel && sel.x !== undefined && !sel.hidden && sel.present !== false) {
      const r = 0.42 + Math.sin(S.rt * 5) * 0.06;
      const pts = [iso(sel.x - r, sel.y - r), iso(sel.x + r, sel.y - r), iso(sel.x + r, sel.y + r), iso(sel.x - r, sel.y + r)];
      b.strokeStyle = '#ffd38a'; b.lineWidth = 1; b.beginPath(); pts.forEach((p, i) => (i ? b.lineTo(p[0], p[1]) : b.moveTo(p[0], p[1]))); b.closePath(); b.stroke();
    }
  }
  drawVeil();
  const night = nightAlpha();
  if (night > 0) {
    // В 3D ночь делает свет сцены; здесь темнеют только техника и люди поверх
    if (d3) b.globalCompositeOperation = 'source-atop';
    b.fillStyle = `rgba(18,22,64,${night})`; b.fillRect(cx, cy, bw, bh);
    b.globalCompositeOperation = 'source-over';
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const k = z * DPR;
  ctx.drawImage(buf, 0, 0, pw, ph, Math.round(-(S.camX - cx) * k), Math.round(-(S.camY - cy) * k), Math.round(bw * k), Math.round(bh * k));
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  overlay();
}
const scr = (p) => [(p[0] - S.camX) * S.zoom, (p[1] - S.camY) * S.zoom];
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawBubble(sx, sy, text, dark) {
  ctx.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  const w = Math.ceil(ctx.measureText(text).width) + 14, h = 21;
  const x = Math.round(sx - w / 2), y = Math.round(sy - h - 7);
  ctx.fillStyle = dark ? 'rgba(20,24,32,.92)' : 'rgba(255,255,255,.96)';
  roundRect(x, y, w, h, 8); ctx.fill();
  ctx.beginPath(); ctx.moveTo(sx - 4, y + h); ctx.lineTo(sx + 4, y + h); ctx.lineTo(sx, y + h + 5); ctx.closePath(); ctx.fill();
  ctx.fillStyle = dark ? '#ffe7b0' : '#1d1b16';
  ctx.fillText(text, x + 7, y + 15);
}
// Вращающееся ⚠ поверх подписи (как над машинами), в пикселях экрана
function warnOverlay(cx, cy) {
  const z = Math.max(1.5, S.zoom);
  const w = Math.abs(Math.cos(S.rt * 3)) * 8 + 1;
  const bob = Math.sin(S.rt * 4) * z;
  for (let r = 0; r < 8; r++) {
    const ww = Math.max(1, ((r + 1) / 8) * w);
    ctx.fillStyle = r === 7 ? '#b38712' : '#ffc21a';
    ctx.fillRect(Math.round(cx - (ww * z) / 2), Math.round(cy - 9 * z + r * z + bob), Math.ceil(ww * z), Math.ceil(z));
  }
  if (w > 4) { ctx.fillStyle = '#2a1a10'; ctx.fillRect(Math.round(cx - z / 2), Math.round(cy - 6 * z + bob), Math.ceil(z), Math.ceil(3 * z)); ctx.fillRect(Math.round(cx - z / 2), Math.round(cy - 2 * z + bob), Math.ceil(z), Math.ceil(z)); }
}
/* ---------- подписи-комиксы: над техникой, сотрудниками, сейфами и экраном прибыли ----------
 * Белая рамка с контуром и хвостиком, сверху крупно (номер, имя, сейф), ниже мелко (модель, роль,
 * сумма), слева полоска цвета статуса. Видны всегда; отдалили — меньше и в одну строку.
 * Наложились — подпись уходит выше или вбок (с линией к своему объекту); нажатие — карточка. */
const CALLOUTS = [];
const CO_PREF = new Map();
const TW = new Map();
const CO_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const ST_STRIPE = { free: '#22c55e', rent: '#f05a28', reserve: '#3b82f6', service: '#f59e0b' };
const CO_TRY = [[0, 0], [0, 1], [0.62, 0], [-0.62, 0], [0, 2], [0.62, 1], [-0.62, 1], [1.24, 0], [-1.24, 0], [0, 3], [0.62, 2], [-0.62, 2], [0, 4]];
function textW(font, text) {
  const k = `${font}|${text}`;
  let w = TW.get(k);
  if (w === undefined) { ctx.font = font; w = ctx.measureText(text).width; if (TW.size > 5000) TW.clear(); TW.set(k, w); }
  return w;
}
/** Длинную модель — в две строки примерно поровну (чтобы рамка была ближе к 16:9) */
function wrap2(font, text, max) {
  if (textW(font, text) <= max || !/\s/.test(text)) return [text];
  const words = text.split(/[ \t\n]+/);
  let best = [text], bw = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), c = words.slice(i).join(' ');
    const w = Math.max(textW(font, a), textW(font, c));
    if (w < bw) { bw = w; best = [a, c]; }
  }
  return best;
}
const signMoney = (n) => `${n < 0 ? '−' : '+'}${money(Math.abs(n))}`;
function calloutItems() {
  const out = [], sel = S.selected && S.selected.e;
  // Режим табличек: выбранное — всегда; «только важные» — сотрудники, техника с ошибками и предупреждениями
  const want = (on, important) => on || S.labels === 'all' || (S.labels === 'important' && important);
  const investor = isOutsider() && deskRole() === 'investor';
  const near = (x, y) => x > -160 && x < cssW + 160 && y > -80 && y < cssH + 200;
  for (const v of VEH) {
    if (v.hidden || !v.hit || v.staffOf || v.temp) continue;
    if (investor && !(v.data && v.data.mine)) continue;
    const [ax, ay] = scr([v.sx, v.headY]);
    if (!near(ax, ay) || !want(sel === v, Boolean(v.err))) continue;
    out.push({ key: `v${v.id}`, ax, ay, l1: v.plate || '—', l2: v.model || '', stripe: ST_STRIPE[v.status] || '#94a3b8', veh: true,
      prio: sel === v ? 0 : v.err ? 3 : v.path.length ? 4 : 5, pick: { kind: 'veh', e: v }, warn: v.err ? v.err.level : null, on: sel === v });
  }
  for (const a of staffList()) {
    if (!a.present || a.hidden || !a.hit) continue;
    const inS = inServer(a);
    const [ax, ay] = scr([(a.hit[0] + a.hit[2]) / 2, a.headY]);
    const late = a.tasks.some((t) => t.late);
    if (!near(ax, ay) || !want(sel === a, true)) continue;   // сотрудники — и в «только важные»
    const role = String(ROLE_RU[a.role] || a.roleName || '').toLowerCase();
    out.push({ key: `s${a.sid}`, ax, ay, l1: shortName(a), l2: inS ? `${role} · ${trRu('в серверной').replace(/ /g, '\u00a0')}` : isGuestView() ? '' : role, stripe: ROLE_SHIRT[a.role] || '#64748b',
      prio: sel === a ? 0 : 1, pick: { kind: 'person', e: a }, badge: a.tasks.length, warn: late ? 'error' : null, owner: a, on: sel === a, gold: a.role === 'owner' });
  }
  for (const id of finInfo ? ['op', 'dep'] : []) {
    const o = SAFES_OBJ[id]; if (!o.hit || !want(sel === o, false)) continue;
    const [ax, ay] = scr([o.sx, o.headY]);
    out.push({ key: `safe${id}`, ax, ay, l1: `${id === 'op' ? '💰' : '🔒'} ${trRu('Сейф')}`, l2: [id === 'op' ? (finSource() === 'ai' ? trRu('операционный') : trRu('приход сегодня')) : trRu('залоги'), money(S.safes[id])], big2: true,
      stripe: '#c9a227', prio: 2, pick: { kind: 'safe', id, e: o }, on: sel === o });
  }
  const pf = finInfo && finInfo.profit;
  if (pf && TV.hit && want(sel === TV, !(finInfo.audit && finInfo.audit.done))) {
    const [ax, ay] = scr([TV.sx, TV.headY]);
    out.push({ key: 'tv', ax, ay, l1: `📺 ${trRu('Прибыль')}`, l2: `${trRu('сегодня')} ${signMoney(pf.today.profit)} · ${trRu('месяц')} ${signMoney(pf.total.profit)}`,
      stripe: pf.total.profit < 0 ? '#ef4444' : '#22c55e', prio: 2, pick: { kind: 'profit', e: TV }, warn: finInfo.audit && finInfo.audit.done ? null : 'warning', owner: TV, on: sel === TV });
  }
  return out;
}
/** Размер рамки: полная (2–3 строки, около 16:9) или короткая (одна строка) */
function calloutSize(c, s, compact) {
  const f1 = `800 ${Math.round(11.5 * s)}px ${CO_FONT}`, f2 = `${c.big2 ? 800 : 600} ${Math.round(10.5 * s)}px ${CO_FONT}`;
  const pad = Math.round(5 * s), strip = Math.max(3, Math.round(4 * s)), lh1 = Math.round(13 * s), lh2 = Math.round(12 * s);
  c.f1 = f1; c.f2 = f2; c.pad = pad; c.strip = strip; c.lh1 = lh1; c.lh2 = lh2; c.compact = compact;
  if (compact || !c.l2) { c.lines = []; c.w = Math.ceil(textW(f1, c.l1)) + pad * 2 + strip; c.h = lh1 + pad + 2; return; }
  const w1 = textW(f1, c.l1);
  const fl = `600 ${Math.round(10.5 * s)}px ${CO_FONT}`;
  if (Array.isArray(c.l2)) {
    // Готовые строки (сейф: вид и сумма — сумма жирная)
    c.lines = c.l2;
    c.w = Math.ceil(Math.max(w1, ...c.lines.map((l, i) => textW(i === c.lines.length - 1 ? f2 : fl, l)))) + pad * 2 + strip;
    c.h = lh1 + lh2 * c.lines.length + pad * 2 - 2;
    return;
  }
  // Модель в одну строку или в две — что ближе к 16:9
  let best = null;
  for (const lines of [[c.l2], wrap2(f2, c.l2, Math.max(w1, 40 * s))]) {
    const w = Math.ceil(Math.max(w1, ...lines.map((l) => textW(f2, l)))) + pad * 2 + strip;
    const h0 = lh1 + lh2 * lines.length + pad * 2 - 2;
    const h = Math.round(Math.max(h0, Math.min(h0 + 6, (w * 9) / 16)));
    const score = Math.abs(Math.log(w / h / (16 / 9)));
    if (!best || score < best.score - 0.05) best = { lines, w, h, score };
  }
  c.lines = best.lines; c.w = best.w; c.h = best.h;
}
function calloutLayout(items) {
  // Мельче при отдалении; у техники ещё мельче — чтобы подписи не закрывали саму технику
  const z = S.zoom, s = clamp(0.72 + (z - 1) * 0.22, 0.72, 1), sv = clamp(0.66 + (z - 1) * 0.15, 0.66, 0.94);
  const compactAll = z < 1.5;
  items.sort((p, q) => p.prio - q.prio || q.ay - p.ay);
  // Занятые места — по клеткам 64×64, чтобы проверка была быстрой при сотне подписей
  const grid = new Map();
  const cells = (r, fn) => { for (let gx = Math.floor(r[0] / 64); gx <= Math.floor(r[2] / 64); gx++) for (let gy = Math.floor(r[1] / 64); gy <= Math.floor(r[3] / 64); gy++) if (fn(`${gx},${gy}`)) return true; return false; };
  const busy = (r) => cells(r, (k) => (grid.get(k) || []).some((p) => r[0] < p[2] + 2 && r[2] > p[0] - 2 && r[1] < p[3] + 2 && r[3] > p[1] - 2));
  const take = (r) => cells(r, (k) => { if (!grid.has(k)) grid.set(k, []); grid.get(k).push(r); return false; });
  const rectAt = (c, i) => {
    const [fx, row] = CO_TRY[i];
    const x = Math.round(c.ax - c.w / 2 + fx * (c.w + 4)), y = Math.round(c.ay - 6 - c.h - row * (c.h + 4));
    return [x, y, x + c.w, y + c.h];
  };
  for (const c of items) {
    const pref = CO_PREF.get(c.key) || { i: 0, t: S.rt, compact: false };
    let placed = null;
    for (const compact of c.veh && !compactAll && c.prio > 0 ? [false, true] : [c.veh && compactAll && c.prio > 0]) {
      calloutSize(c, c.veh ? sv : s, compact);
      // Сначала прежнее место (подпись не прыгает); через секунду — пробуем вернуть на место
      const order = [pref.i !== 0 && S.rt - pref.t > 1.2 ? 0 : pref.i, ...CO_TRY.keys()];
      for (const i of order) { const r = rectAt(c, i); if (!busy(r)) { placed = { r, i }; break; } }
      if (placed) break;
    }
    if (!placed) { placed = { r: rectAt(c, 0), i: 0 }; c.faded = true; }
    if (placed.i !== pref.i) CO_PREF.set(c.key, { i: placed.i, t: S.rt }); else if (!CO_PREF.has(c.key)) CO_PREF.set(c.key, pref);
    [c.x, c.y] = placed.r;
    take(placed.r);
  }
  if (CO_PREF.size > 3000) CO_PREF.clear();
}
function drawCallout(c) {
  const { x, y, w, h } = c;
  ctx.globalAlpha = c.faded ? 0.45 : 1;
  const tx = clamp(c.ax, x + 7, x + w - 7);
  const ink = c.on ? '#ff8547' : '#1d1b16';
  // Хвостик (или линия, если подпись ушла в сторону)
  if (c.ay - (y + h) > 12 || Math.abs(c.ax - tx) > 4) {
    ctx.strokeStyle = 'rgba(20,18,24,.8)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(tx, y + h); ctx.lineTo(c.ax, c.ay); ctx.stroke();
    ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(c.ax, c.ay, 2, 0, 7); ctx.fill();
  } else {
    ctx.beginPath(); ctx.moveTo(tx - 4, y + h - 1); ctx.lineTo(c.ax, c.ay); ctx.lineTo(tx + 4, y + h - 1); ctx.closePath();
    ctx.fillStyle = '#fffdf6'; ctx.fill(); ctx.strokeStyle = ink; ctx.lineWidth = 1.3; ctx.stroke();
  }
  ctx.fillStyle = 'rgba(0,0,0,.3)'; roundRect(x + 2, y + 2, w, h, 3); ctx.fill();
  ctx.fillStyle = c.gold ? '#fff6dc' : '#fffdf6'; roundRect(x, y, w, h, 3); ctx.fill();
  ctx.strokeStyle = ink; ctx.lineWidth = c.on ? 2.4 : 1.4; ctx.stroke();
  ctx.fillStyle = c.stripe; ctx.fillRect(x + 1.5, y + 1.5, c.strip, h - 3);
  ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  const tx0 = x + c.strip + c.pad - 1;
  ctx.font = c.f1; ctx.fillStyle = '#15130e';
  ctx.fillText(c.l1, tx0, y + (c.lines.length ? c.pad - 1 : Math.round((h - c.lh1) / 2) + 1));
  if (c.lines.length) {
    const top = y + c.pad - 1 + c.lh1 + Math.max(0, Math.round((h - (c.lh1 + c.lh2 * c.lines.length + c.pad * 2 - 2)) / 2));
    c.lines.forEach((l, i) => {
      const money2 = c.big2 && i === c.lines.length - 1;
      ctx.font = money2 || !c.big2 ? c.f2 : c.f2.replace(/^800 /, '600 ');
      ctx.fillStyle = money2 ? '#0f5132' : '#4a4538';
      ctx.fillText(l, tx0, top + i * c.lh2);
    });
  }
  ctx.textBaseline = 'alphabetic';
  if (c.badge) {
    const bx = x + w - 1, by = y + 1, r = 7;
    ctx.fillStyle = '#e74c3c'; ctx.beginPath(); ctx.arc(bx, by, r, 0, 7); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = `800 10px ${CO_FONT}`; ctx.textAlign = 'center'; ctx.fillText(String(c.badge), bx, by + 3.5); ctx.textAlign = 'left';
  }
  ctx.globalAlpha = 1;
  if (c.warn) warnOverlay(c.badge ? x + w - 16 : x + w - 2, y + 4);
}
function callouts() {
  CALLOUTS.length = 0;
  TV.labelRect = null;
  if (S.noLabels) return;   // только для снимков карты в тестах
  const items = calloutItems();
  calloutLayout(items);
  // Важные — поверх: рисуем от неважных к важным
  for (let i = items.length - 1; i >= 0; i--) {
    const c = items[i];
    drawCallout(c);
    CALLOUTS.push(c);
    if (c.owner) c.owner.labelTop = c.y - 2;
    if (c.owner === TV) TV.labelRect = [c.x, c.y, c.x + c.w, c.y + c.h];
  }
}
/** Подпись под пальцем или мышью — сверху вниз (последняя нарисованная — сверху) */
function calloutAt(mx, my) {
  for (let i = CALLOUTS.length - 1; i >= 0; i--) {
    const c = CALLOUTS[i];
    if (mx >= c.x - 2 && mx <= c.x + c.w + 2 && my >= c.y - 2 && my <= c.y + c.h + 4) return c;
  }
  return null;
}
function overlay() {
  const z = S.zoom;
  if (!S.intro) {
    ctx.textAlign = 'left';
    for (const mk of staffList()) {
      if (mk.role !== 'marketing' || !mk.present || mk.hidden || mk.pose !== 'megaphone' || mk.moving || !mk.hit) continue;
      const [sx, sy] = scr([mk.hit[2] + 4, mk.headY + 5]);
      ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.5;
      for (let i = 0; i < 3; i++) {
        const ph = (S.rt * 1.4 + i / 3) % 1;
        ctx.globalAlpha = 1 - ph;
        ctx.beginPath(); ctx.arc(sx, sy, 4 + ph * 16 * Math.max(1, z / 2), -0.7, 0.7); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    // подписи-комиксы: техника, сотрудники, сейфы, экран прибыли — всегда, без наложений
    callouts();
    veilLabels();
    // пузыри — над подписью
    for (const a of PEOPLE) {
      if (!a.present || a.hidden || !a.hit) continue;
      const head = scr([(a.hit[0] + a.hit[2]) / 2, a.headY]);
      let top = head[1];
      if (a.kind === 'staff' && a.labelTop !== undefined) top = a.labelTop + 2;
      else if (a.kind === 'guest' && z >= 2.5 && a.source) {
        ctx.font = '600 10px system-ui, sans-serif'; ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.fillText(a.source, head[0], head[1] - 3); ctx.textAlign = 'left';
        top -= 12;
      }
      if (a.bubble && a.bubble.until > S.rt) drawBubble(head[0], top, a.bubble.text, a.role === 'marketing');
    }
    robotsOverlay();
    for (const f of FLASH) drawFlash(f);
    for (const al of ALARMS) drawAlarm(al);
    ctx.font = '18px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
    ctx.textAlign = 'center';
    for (const f of FLY) {
      if (f.kind !== 'icon' || f.t < 0) continue;
      const [sx, sy] = scr(flyPos(f));
      ctx.fillText(f.icon, sx, sy);
    }
    for (const f of FLOAT) {
      const [sx, sy] = scr(f.at);
      ctx.globalAlpha = clamp(1.4 - f.t / f.dur, 0, 1);
      ctx.font = '800 14px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillText(f.text, sx + 1, sy - f.t * 20 + 1);
      ctx.fillStyle = f.color; ctx.fillText(f.text, sx, sy - f.t * 20);
    }
    ctx.globalAlpha = 1; ctx.textAlign = 'left';
  }
  const p = S.intro ? Math.min(1, S.intro.t / S.intro.dur) : 1 + (S.rt - S.introEnd) / 0.7;
  if (p > 0.45 && p < 2 && !S.titleDom) {
    const alpha = p <= 1 ? clamp((p - 0.45) / 0.15, 0, 1) : clamp(2 - p, 0, 1) * (p < 1.9 ? 1 : 0);
    const size = Math.round(clamp(cssW / 13, 16, 46));
    ctx.globalAlpha = alpha;
    ctx.textAlign = 'center';
    const cx0 = cssW / 2, cy0 = cssH * 0.36;
    ctx.fillStyle = 'rgba(8,14,24,.55)';
    roundRect(cx0 - size * 6.2, cy0 - size * 1.15, size * 12.4, size * 2.35, 14); ctx.fill();
    const word = 'GAME MODE';
    const shown = p <= 1 ? Math.max(1, Math.ceil(clamp((p - 0.48) / 0.3, 0, 1) * word.length)) : word.length;
    ctx.font = `${size}px "Press Start 2P", monospace`;
    ctx.fillStyle = '#7a2c0c'; ctx.fillText(word.slice(0, shown), cx0 + 4, cy0 + 4);
    ctx.fillStyle = '#ff8547'; ctx.fillText(word.slice(0, shown), cx0, cy0);
    ctx.font = `${Math.max(7, Math.round(size / 3.6))}px "Press Start 2P", monospace`;
    ctx.fillStyle = '#ffe7b0'; ctx.fillText('JET MOBILITY · PHUKET', cx0, cy0 + size * 0.85);
    ctx.globalAlpha = 1; ctx.textAlign = 'left';
  }
}

/* ---------- камера и ввод ---------- */
function clampCam() {
  const vw = cssW / S.zoom, vh = cssH / S.zoom;
  S.camX = clamp(S.camX, -vw * 0.4, WORLD_W - vw * 0.6);
  S.camY = clamp(S.camY, -vh * 0.4, WORLD_H - vh * 0.6);
}
function centerOn(x, y) { const p = iso(x, y); S.camX = p[0] - cssW / S.zoom / 2; S.camY = p[1] - cssH / S.zoom / 2; clampCam(); }
function zoomAt(mx, my, nz) {
  nz = clamp(nz, 1, 4);
  const wx = S.camX + mx / S.zoom, wy = S.camY + my / S.zoom;
  S.zoom = nz; S.camX = wx - mx / nz; S.camY = wy - my / nz; clampCam();
}
function resize() {
  if (!stage) return;
  const r = stage.getBoundingClientRect();
  if (!r.width) return;
  cssW = r.width; cssH = r.height;
  DPR = Math.min(window.devicePixelRatio || 1, 2.5);
  cv.width = Math.round(cssW * DPR); cv.height = Math.round(cssH * DPR);
  if (G3.mod) G3.mod.resize(cssW, cssH, DPR);
  clampCam();
  fitHud();
  layoutHud();
  // Другая высота окна — заново решаем, что справа, что слева
  if (root) { DESK.key = ''; panelKey = ''; renderPanel(); renderDesk(); }
}
const pointers = new Map();
let drag = null, pinch = null;
function wireCanvas() {
  cv.addEventListener('pointerdown', (e) => {
    if (S.intro) { skipIntro(); return; }
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pointers.size === 1) drag = { x: e.offsetX, y: e.offsetY, cam: [S.camX, S.camY], moved: false };
    else if (pointers.size === 2) { const [p1, p2] = [...pointers.values()]; pinch = { d: Math.max(20, dist(p1, p2)), z: S.zoom }; drag = null; }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) { if (e.pointerType === 'mouse') hover(e.offsetX, e.offsetY); return; }
    pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pinch && pointers.size >= 2) {
      const [p1, p2] = [...pointers.values()];
      zoomAt((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, pinch.z * dist(p1, p2) / pinch.d);
    } else if (drag) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) { drag.moved = true; cv.classList.add('gm-dragging'); tipHide(); }
      if (drag.moved) { S.camX = drag.cam[0] - dx / S.zoom; S.camY = drag.cam[1] - dy / S.zoom; clampCam(); }
    }
  });
  const end = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (drag && !drag.moved && e.type === 'pointerup') clickAt(e.offsetX, e.offsetY);
    if (!pointers.size) { drag = null; pinch = null; cv.classList.remove('gm-dragging'); }
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('pointerleave', tipHide);
  cv.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, S.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
}
const inside = (h, wx, wy) => h && wx >= h[0] && wx <= h[2] && wy >= h[1] && wy <= h[3];
function pickAt(mx, my) {
  const co = calloutAt(mx, my);
  if (co) return co.pick;
  const wx = S.camX + mx / S.zoom, wy = S.camY + my / S.zoom;
  let best = null, bd = -Infinity;
  for (const v of VEH) if (!v.hidden && !v.temp && inside(v.hit, wx, wy) && v.x + v.y > bd) { best = v.staffOf ? { kind: 'person', e: v.staffOf } : { kind: 'veh', e: v }; bd = v.x + v.y; }
  if (inside(SRV.hit, wx, wy)) { best = { kind: 'server', e: SRV }; bd = 24.5; }
  for (const a of PEOPLE) if (a.present && !a.hidden && inside(a.hit, wx, wy) && a.x + a.y + 0.5 > bd) { best = { kind: 'person', e: a }; bd = a.x + a.y + 0.5; }
  for (const r of ROBOTS.values()) if (inside(r.hit, wx, wy) && r.x + r.y + 0.5 > bd) { best = { kind: 'robot', e: r }; bd = r.x + r.y + 0.5; }
  for (const id of finInfo ? ['op', 'dep'] : []) if (inside(SAFES_OBJ[id].hit, wx, wy)) { best = { kind: 'safe', id, e: SAFES_OBJ[id] }; bd = 99; }
  if (finInfo && inside(TV.hit, wx, wy) || (TV.labelRect && mx >= TV.labelRect[0] && mx <= TV.labelRect[2] && my >= TV.labelRect[1] - 22 && my <= TV.labelRect[3])) { best = { kind: 'profit', e: TV }; bd = 150; }
  if (inside(COUNTER.hit, wx, wy)) best = { kind: 'counter', e: COUNTER };
  return best;
}
function clickAt(mx, my) {
  const best = pickAt(mx, my);
  if (best && best.kind === 'server') { closeCard(); openServer(); return; }
  if (best) openCard(best); else closeCard();
}
/* подсказка у табло посетителей: откуда пришли */
let tipEl = null;
function sourcesHtml() {
  const list = COUNTER.sources || [];
  return list.length ? list.map((s) => `<li><span>${esc(s.name)}</span><b>${s.n}</b></li>`).join('') : ('<li><span>' + trRu('сейчас никого') + '</span></li>');
}
function hover(mx, my) {
  const wx = S.camX + mx / S.zoom, wy = S.camY + my / S.zoom;
  const overTv = inside(TV.hit, wx, wy) || (TV.labelRect && mx >= TV.labelRect[0] && mx <= TV.labelRect[2] && my >= TV.labelRect[1] - 22 && my <= TV.labelRect[3]);
  if (overTv && finInfo && finInfo.profit) {
    cv.style.cursor = 'help';
    tipEl.innerHTML = `<b>${trRu('Прибыль')}</b><small>${auditNote()}</small><ul><li><span>${trRu('сегодня')}</span><b>${esc(signedMoney(finInfo.profit.today.profit))}</b></li><li><span>${esc(monthRu(finInfo.profit.month))}</span><b>${esc(signedMoney(finInfo.profit.total.profit))}</b></li></ul><small>${trRu('Без залогов. Нажмите — подробно.')}</small>`;
    tipEl.hidden = false;
    tipEl.style.left = `${Math.min(mx + 14, cssW - 250)}px`;
    tipEl.style.top = `${Math.max(8, my - 10)}px`;
    return;
  }
  if (inside(SRV.hit, wx, wy) && (pickAt(mx, my) || {}).kind === 'server') {
    cv.style.cursor = 'pointer';
    tipEl.innerHTML = `<b>🖥 ${trRu('Серверная')}</b><small>${cityAllowed() ? trRu('Здесь работает админ. Внутри — «город модулей»: части системы, связи и настоящие вызовы. Нажмите — войти.') : trRu('Вход только для владельца и админа.')}</small>`;
    tipEl.hidden = false;
    tipEl.style.left = `${Math.min(mx + 14, cssW - 250)}px`;
    tipEl.style.top = `${Math.max(8, my - 10)}px`;
    return;
  }
  if (!inside(COUNTER.hit, wx, wy)) { tipHide(); cv.style.cursor = pickAt(mx, my) ? 'pointer' : ''; return; }
  cv.style.cursor = 'help';
  tipEl.innerHTML = `<b>${trRu('На сайте сейчас:')} ${COUNTER.n}</b><small>${trRu('Открывали страницы за последние 5 минут. Откуда пришли:')}</small><ul>${sourcesHtml()}</ul>`;
  tipEl.hidden = false;
  tipEl.style.left = `${Math.min(mx + 14, cssW - 250)}px`;
  tipEl.style.top = `${Math.max(8, my - 10)}px`;
}
function tipHide() { if (tipEl) tipEl.hidden = true; }

/* ---------- интро ---------- */
// Заставка ждёт, пока мир готов к показу (в 3D — пока он загрузится и соберётся), и только тогда мир падает на место.
// Только при первом входе и короткая (мир падает 0,6 с, надпись висит ещё 0,5 с); дальше — сразу в игру
function startIntro(seen) {
  if (reduced || seen) { S.introEnd = S.rt - 5; return; }
  S.introPending = { first: true };
  stage.classList.add('gm-intro');
}
// dom — надпись «GAME MODE» уже на экране (с заставки загрузки), холст её не рисует.
// hold — надпись висит ещё полсекунды после того, как мир собрался; мир под ней уже живёт (нажатие — пропустить)
function introGo(dom) {
  const p = S.introPending;
  if (!p) return;
  S.introPending = null;
  S.titleDom = Boolean(dom);
  S.intro = { t: 0, dur: 0.6, hold: 0.5 };
}
function endIntro() {
  S.intro = null; S.introEnd = S.rt;
  stage.classList.remove('gm-intro');
  if (S.titleDom) splashOut();
  try { localStorage.setItem('gm.introSeen', '1'); } catch (e) { /* без хранилища — не страшно */ }
}
function skipIntro() { if (S.intro) S.intro.t = S.intro.dur + S.intro.hold; }

/* ---------- карточки ---------- */
let card = null, cardTimer = 0;
const DOING = { arrive: trRu('идёт на работу'), leave: trRu('уходит домой'), rest: trRu('отдыхает'), issueDesk: trRu('оформляет договор'), returnDesk: trRu('принимает возврат'),
  keys: trRu('отдаёт ключи'), inspect: trRu('осматривает технику'), toLift: trRu('ставит на подъёмник'),
  courier: trRu('в дороге: доставка или забор'), break: trRu('на перерыве'),
  idle: trRu('ждёт'), roam: trRu('с телефоном по территории'), act: trRu('занят техникой'), clientOut: trRu('провожает клиента') };
const hm = (iso) => (iso ? timeOf(iso) : '');
function idleMin(a) { const s = a.lastAction || (a.since ? Date.parse(a.since) : null); return s ? Math.max(0, Math.round((nowMs() - s) / 60000)) : null; }
function unitStatus(a) {
  if (a.state === 'off' || (!a.present && a.state !== 'queued')) {
    // Вне рабочего времени работает в портале не из сети офиса — дома или в дороге
    if (a.remote) return [`📱 ${trRu('на связи вне офиса')}${a.live && a.live.active ? ` · ${trRu('работает в портале')}` : ''}`, 'info'];
    return a.left ? [`${trRu('ушёл в')} ${hm(a.left)}`, ''] : [trRu('не на смене'), ''];
  }
  if (a.state === 'queued' || a.state === 'arriving') return [trRu('идёт на работу'), 'info'];
  if (a.state === 'leaving') return [trRu('уходит'), ''];
  if (a.state === 'break') return [`☕ ${trRu('перерыв')}${a.onBreak ? ` · ${ageStr(Math.max(0, Math.round((nowMs() - Date.parse(a.onBreak)) / 60000)))}` : ''}${a.tasks.length ? ` · ${trRu('очередь')} ${a.tasks.length}` : ''}`, a.tasks.length ? 'warn' : 'ok'];
  const queue = a.tasks.length ? ` · ${trRu('очередь')} ${a.tasks.length}` : '';
  if (a.state === 'rest') return [`🏖 ${trRu('не на связи')} · ${ageStr(idleMin(a))} ${trRu('без дел')}${queue}`, a.tasks.length ? 'warn' : 'ok'];
  if (a.state === 'wait') return [`☕ ${trRu('ждёт')} · ${ageStr(idleMin(a))} ${trRu('без дел')}${queue}`, a.tasks.length ? 'warn' : 'ok'];
  if (a.state === 'roam') return [`📱 ${trRu('работает в портале с телефона')}`, 'info'];
  // ждёт у своего места (есть задачи) или механик в сервисе: сколько без действий в портале — тоже факт
  const im = modeOf(a);
  if (IDLE_MODES.includes(im) && ['work', 'fix', 'stroll', 'rack', 'pause'].includes(a.state)) {
    const head = a.role === 'service' ? `🔧 ${trRu('в сервисе')}` : im === 'away' ? `⏳ ${trRu('не на связи')}` : `☕ ${trRu('ждёт')}`;
    return [`${head} · ${ageStr(idleMin(a))} ${trRu('без дел')}${queue}`, a.tasks.length ? 'warn' : 'ok'];
  }
  if (a.state === 'act' && a.actNow) return [actText(a.actNow), 'info'];
  if (a.busy && !DECOR_SCENES.has(a.busy.name)) return [DOING[a.busy.name] || trRu('занят'), 'info'];
  if (a.live && a.live.active) return [a.live.dev === 'phone' ? `📱 ${trRu('работает в портале с телефона')}` : `💻 ${trRu('работает в портале с ПК')}`, 'ok'];
  return [trRu('на месте'), 'ok'];
}
/* Только факты: что точно видно по порталу — то и показано на карте */
const ACT_ICON = { photo: '📸', damage: '⚠️', service: '🔧', counter: '📅' };
const ACT_RU = { photo: trRu('фотографирует технику'), damage: trRu('фиксирует повреждение'), service: trRu('ремонт и ТО'), counter: trRu('бронь: клиент у стойки') };
const OP_RU = { booking: trRu('бронь'), issue: trRu('выдача'), return: trRu('возврат'), swap: trRu('замена'), extend: trRu('продление'), service: trRu('ремонт'),
  expense: trRu('расход'), income: trRu('приход'), deposit_refund: trRu('возврат залога'), payout: trRu('выплата') };
const vehLabel = (vehicleId) => { const v = vehicleId ? VEH.find((x) => x.data && x.data.vehicleId === vehicleId) : null; return v ? ` ${v.plate || v.model}` : ''; };
function actText(act) {
  const plate = act.plate ? ` ${act.plate}` : vehLabel(act.vehicleId);
  return `${ACT_ICON[act.kind] || '•'} ${ACT_RU[act.kind] || act.kind}${plate}`;
}
function liveFacts(a) {
  const out = [];
  const L = a.live;
  const dev = L ? (L.dev === 'phone' ? '📱' : '💻') : '';
  if (L && L.active) out.push(`${dev} ${L.dev === 'phone' ? trRu('работает в портале с телефона') : trRu('работает в портале с ПК')}${L.tab && portal && portal.tabName ? ` · «${portal.tabName(L.tab)}»` : ''}`);
  else if (L) out.push(`${dev} ${trRu('портал: последнее касание')} ${ageStr(Math.round(L.idleSec / 60))} ${trRu('назад')}`);
  if (L && L.op) out.push(`📋 ${trRu('открыта «＋ Операция»:')} ${OP_RU[L.op.kind] || L.op.kind}${vehLabel(L.op.vehicleId)}`);
  if (a.act && a.act.fact) out.push(`${ACT_ICON[a.act.kind] || '•'} ${ACT_RU[a.act.kind] || a.act.kind}${a.act.plate ? ` ${a.act.plate}` : ''} · ${timeOf(a.act.at)}`);
  return out;
}
/** Кнопки в карточке машины — по её статусу и правам: бронь, выдача, возврат, продление, ремонт, «Парк» */
function vehActs(e) {
  const vid = e.data && e.data.vehicleId;
  if (portal && isGuestView()) return portal.hasTab('fleet') ? `<div class="gm-vacts"><button type="button" class="gm-act" data-gm-vact="fleet">🅿️ ${trRu('В «Парке»')}</button></div>` : '';
  if (!portal || isOutsider() || !vid) return '';
  const list = [];
  const op = (kind, icon, label) => { if (portal.mayOp(kind)) list.push(`<button type="button" class="gm-act" data-gm-vact="${kind}">${icon} ${esc(label)}</button>`); };
  if (e.status === 'free') { op('booking', '📅', trRu('Бронь')); op('issue', '🔑', trRu('Выдать')); op('service', '🔧', trRu('В ремонт')); }
  if (e.status === 'reserve') op('issue', '🔑', trRu('Выдать'));
  if (e.status === 'rent') { op('return', '↩️', trRu('Принять возврат')); op('extend', '⏩', trRu('Продлить')); }
  if (e.status === 'service') { op('service', '🔧', trRu('Ремонт и ТО')); op('expense', '🧾', trRu('Расход на ремонт')); }
  if (portal.hasTab('fleet')) list.push(`<button type="button" class="gm-act" data-gm-vact="fleet">🅿️ ${trRu('В «Парке»')}</button>`);
  return list.length ? `<div class="gm-vacts">${list.join('')}</div>` : '';
}
function vehAction(kind) {
  const sel = S.selected;
  const vid = sel && sel.kind === 'veh' && sel.e.data && sel.e.data.vehicleId;
  if (portal && kind === 'fleet' && sel && sel.kind === 'veh') return portal.openTarget({ tab: 'fleet', q: sel.e.plate });
  if (!portal || !vid) return;
  if (kind === 'issue') return portal.newContract({ vehicleId: vid });
  return portal.openOp(kind, { vehicleId: vid });
}
function cardHtml(sel) {
  const x = ('<button type="button" class="gm-x" data-gm-close aria-label="' + trRu('Закрыть') + '">×</button>');
  const e = sel.e;
  if (sel.kind === 'veh') {
    const st = statusRu(e.status);
    const ext = extOf(e);
    const where = e.ext && e.mode === 'ext' ? `${trRu('внешняя парковка:')} ${ext ? ext.name : ''}` : e.mode === 'friend' ? `${trRu('знакомый катается')} (${ext ? ext.name : ''})` : e.mode === 'toExt' ? trRu('едет на внешнюю парковку') : e.slot ? trRu('стоянка компании') : e.gspot ? (e.gspot.row === 'L' ? trRu('стоянка сервиса') : trRu('в гараже')) : LIFT.v === e ? trRu('на подъёмнике в сервисе') : e.park ? trRu('у пляжа')
      : e.mode === 'house' ? ({ night: trRu('стоит у дома на ночь'), visit: trRu('заехал к дому'), overflow: trRu('у дома — стоянка заполнена') }[e.houseWhy] || trRu('у дома')) : e.mode === 'toHouse' ? (e.houseWhy === 'night' ? trRu('едет домой на ночь') : trRu('едет к дому')) : trRu('едет по острову');
    // Гостю — модель, номер и свободна ли; где стоит техника и чей статус — внутреннее
    if (isGuestView()) return `${x}<div class="gm-sub">${TYPE_RU[e.type] || trRu('Техника')} · ${esc(e.plate)}</div><h2>${TYPE_ICON[e.type] || '🚗'} ${esc(e.model)}</h2>
      <span class="gm-pill gm-${e.status}">${esc(st)}</span>${vehActs(e)}`;
    const d = e.data || {};
    return `${x}<div class="gm-sub">${TYPE_RU[e.type] || trRu('Техника')} · ${esc(e.plate)}</div><h2>${TYPE_ICON[e.type] || '🚗'} ${esc(e.model)}</h2>
      <span class="gm-pill gm-${e.status}">${esc(st)}</span>${e.err ? `<span class="gm-pill gm-${e.err.level === 'error' ? 'bad' : 'warn'}">⚠ ${esc(e.err.text)}</span>` : ''}
      <dl>${d.client ? `<dt>${d.holderKind === 'reserve' ? trRu('Бронь') : trRu('Клиент')}</dt><dd>${esc(d.client)}</dd>` : ''}${d.until ? `<dt>${trRu('До')}</dt><dd>${esc(String(d.until).slice(0, 10))}</dd>` : ''}
      <dt>${trRu('Где')}</dt><dd>${esc(where)}</dd>${ext && (ext.person || ext.phone) ? `<dt>${trRu('У кого')}</dt><dd>${esc([ext.person, ext.phone].filter(Boolean).join(' · '))}</dd>` : ''}</dl>
      ${vehActs(e)}
      <div class="gm-note2">${e.status === 'rent' ? trRu('Маршрут по острову условный — GPS-трекеров нет. ') : ''}${trRu('Статус — из «Парка».')}</div>`;
  }
  if (sel.kind === 'safe') {
    const s = SAFES[sel.id];
    const ai = finSource() === 'ai';
    if (!ai) return `${x}<div class="gm-sub">${trRu('Финансы · сейф')}</div><h2>🔒 ${esc(s.title)}</h2><dl><dt>${trRu('Сейчас')}</dt><dd><b>${money(S.safes[sel.id])}</b></dd></dl><div class="gm-note2">${esc(s.note)}</div>`;
    const office = finInfo.office ? finInfo.office[sel.id] : null;
    const hand = finInfo.onHand ? finInfo.onHand[sel.id] : null;
    const title = sel.id === 'op' ? trRu('Все операционные деньги') : trRu('Все залоги');
    return `${x}<div class="gm-sub">${trRu('Финансы · сейф')}</div><h2>${sel.id === 'op' ? '💰' : '🔒'} ${esc(title)}</h2>
      <dl><dt>${trRu('Всего')}</dt><dd><b>${money(S.safes[sel.id])}</b></dd>${office !== null ? `<dt>${trRu('В сейфе офиса')}</dt><dd>${money(office)}</dd>` : ''}${hand !== null ? `<dt>${trRu('На руках у сотрудников')}</dt><dd>${money(hand)}</dd>` : ''}</dl>
      <div class="gm-note2">${trRu('Один «сейф» в игре — это все такие деньги компании: и в офисе, и у сотрудников с собой (у курьера в кармане может быть и аренда, и залог). По «ИИ-кассе» — сообщения группы и «＋ Операция»; это тест, сверяйте с «Финансами».')}</div>`;
  }
  if (sel.kind === 'robot') return robotCardHtml(e, x);
  if (sel.kind === 'profit') return `${x}<div class="gm-sub">${trRu('Финансы · экран в бухгалтерии')}</div><h2>📈 ${trRu('Прибыль')}</h2>${profitHtml()}`;
  if (sel.kind === 'counter') {
    return `${x}<div class="gm-sub">${trRu('Табло у входа')}</div><h2>👥 ${trRu('На сайте сейчас:')} ${COUNTER.n}</h2><ul class="gm-src">${sourcesHtml()}</ul>
      <div class="gm-note2">${trRu('Посетители jetmobility.org и kokoncar.com, открывавшие страницы за последние 5 минут (без имён и адресов). Столько же гостей гуляет по шоуруму.')}</div>`;
  }
  if (e.kind === 'guest') return `${x}<div class="gm-sub">${trRu('Посетитель сайта')}</div><h2>🧳 ${trRu('Гость')}</h2><p>${trRu('Смотрит сайт прямо сейчас')}${e.source ? ` · ${trRu('пришёл:')} ${esc(e.source)}` : ''}. ${trRu('Без имени и контактов.')}</p>`;
  if (e.kind === 'agentp') return `${x}<div class="gm-sub">${trRu('Агент')}</div><h2>🤝 ${trRu('Агент привёз клиента')}</h2><p>${trRu('Заявка')} №${esc(e.req)}. ${trRu('Без имени и контактов.')}</p>`;
  if (e.kind === 'client' && e.req) return `${x}<div class="gm-sub">${trRu('Клиент агента')}</div><h2>🧍 ${trRu('Заявка')} №${esc(e.req)}</h2><p>${e.taken ? trRu('Заявку взяли в работу.') : trRu('Ждёт, пока заявку возьмут в работу (кнопка «Взять» во «Входящих»).')}</p>`;
  if (e.kind === 'client') return `${x}<div class="gm-sub">${trRu('Клиент')}</div><h2>🧍 ${esc(e.name)}</h2><p>${trRu('Анимация выдачи или возврата по статусу техники.')}</p>`;
  if (isGuestView()) {
    return `${x}<div class="gm-sub">${trRu('Команда')}</div><h2>${ROLE_ICON[e.role] || '🙂'} ${esc(e.name)}</h2><span class="gm-pill gm-ok">${e.present ? trRu('на месте') : trRu('не на смене')}</span>`;
  }
  const [st, cls] = unitStatus(e);
  const idle = idleMin(e);
  const tasks = e.tasks.map((t) => `<li>${t.icon} ${esc(t.what)}${t.late ? ' ⚠' : ''}</li>`).join('');
  return `${x}<div class="gm-sub">${esc(e.roleName || ROLE_RU[e.role] || '')}</div><h2>${ROLE_ICON[e.role] || '🙂'} ${esc(e.name)}</h2>
    <span class="gm-pill gm-${cls || 'off'}">${esc(st)}</span>
    <dl>${e.since ? `<dt>${trRu('На месте с')}</dt><dd>${hm(e.since)}</dd>` : ''}${e.left ? `<dt>${trRu('Ушёл')}</dt><dd>${hm(e.left)}</dd>` : ''}
    <dt>${trRu('Последнее действие')}</dt><dd>${e.lastAction ? `${timeOf(new Date(e.lastAction).toISOString())}${idle !== null ? ` (${ageStr(idle)} ${trRu('назад')})` : ''}` : trRu('сегодня не было')}</dd>
    <dt>${trRu('Очередь')}</dt><dd>${e.tasks.length || trRu('пусто')}</dd>
    ${e.kind === 'staff' && e.present ? `<dt>${trRu('Факт')}</dt><dd>${liveFacts(e).map(esc).join('<br>') || esc(trRu('портала сейчас не видно'))}</dd>` : ''}</dl>${tasks ? `<ul>${tasks}</ul>` : ''}
    ${e.kind === 'staff' && mayGiveTask() ? `<div class="gm-vacts"><button type="button" class="gm-act gm-act--task" data-gm-task="${e.sid}">📝 ${trRu('Дать задачу')}</button></div>` : ''}
    <div class="gm-note2">${trRu('На смене — отметка «на месте» или любое сообщение в группе WhatsApp (и просто фото), или любое действие сегодня в портале: статусы, документы, деньги, заявки, задачи, фото техники, ответы клиентам, «＋ Операция», работа в открытом портале. Отметка «ушёл» — смена закончена. Ушёл и по факту: 2 часа без единого действия, после 19:00 — 30 минут. До 10:00 и после 19:00, если в «Настройках» задана сеть офиса, работа в портале не из сети офиса — «📱 на связи вне офиса».')}<br>${trRu('Игра показывает только факты из портала: выдачу, возврат, фото, ремонт, бронь на карте делает тот, кто это отметил. Никто не отметил — людей в сцене нет. Работает в портале с ПК — на своём месте, с телефона — ходит с телефоном по территории. 15 минут без действий — ждёт с кофе, 45 минут — «не на связи» (пляж). Владелец и админ видны час после каждого своего действия.')}<br>${trRu('Есть задачи в очереди — на пляж не уходит и на диване не сидит: ждёт у своего места (механик — в сервисе, админ — в серверной), иногда пьёт кофе и курит с коллегами, гуляет по парковке и офису. На пляж — только без дел и без задач. Механик всегда в сервисе: чинит технику со статусом «в сервисе», ходит к стеллажу с инструментом и к шинам. Свободную технику не трогает.')}<br>${trRu('Выдача и приём — в офисе, у шкафа с документами. Выдача или возврат по плану в ближайший час — их задача: на пляж не уходят.')}</div>`;
}
/* ---------- задачи (внутренние заявки) из игры ---------- */
// Давать задачи может любой сотрудник (как «＋ Задача» в «Заявках»), кроме агента и инвестора
const mayGiveTask = () => Boolean(portal && portal.newTask && portal.canTask && portal.canTask()) && !isOutsider();
function giveTask(sid) {
  if (!mayGiveTask()) return;
  portal.newTask({
    staffId: sid || null,
    // Поставили — персонаж исполнителя (если он в игре) говорит «новая задача»
    onSaved: (r) => { const a = r && r.staffId ? STAFF.get(r.staffId) : null; if (a && a.present && !a.hidden) bubble(a, `📝 ${trRu('Новая задача!')}`, 5); }
  });
}
function openCard(sel) {
  if (sel.kind === 'robot') loadRobotCard(sel.e);
  S.selected = sel; card.innerHTML = cardHtml(sel); card.classList.add('gm-open'); cardTimer = S.rt; tipHide();
}
function closeCard() { S.selected = null; if (card) card.classList.remove('gm-open'); }

/* ---------- прибыль: экран в бухгалтерии, карточка, график ---------- */
const MONTHS_RU = [trRu('январь'), trRu('февраль'), trRu('март'), trRu('апрель'), trRu('май'), trRu('июнь'), trRu('июль'), trRu('август'), trRu('сентябрь'), trRu('октябрь'), trRu('ноябрь'), trRu('декабрь')];
const MONTHS_GEN = [trRu('января'), trRu('февраля'), trRu('марта'), trRu('апреля'), trRu('мая'), trRu('июня'), trRu('июля'), trRu('августа'), trRu('сентября'), trRu('октября'), trRu('ноября'), trRu('декабря')];
const monthRu = (ym) => (ym ? `${MONTHS_RU[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : '');
const dayRu = (d) => `${Number(d.slice(8, 10))} ${MONTHS_GEN[Number(d.slice(5, 7)) - 1]}`;
const signedMoney = (n) => `${n < 0 ? '−' : '+'}${money(Math.abs(n))}`;
function auditNote() {
  const a = finInfo && finInfo.audit;
  if (!a) return '';
  if (a.done) return `✅ ${trRu('Сверено бухгалтерией:')} ${esc(dayRu(new Date(Date.parse(a.last) + 7 * 3600000).toISOString().slice(0, 10)))}.`;
  return `⚠ ${trRu('Данные за')} ${esc(monthRu(a.month))} ${trRu('не прошли проверку бухгалтерией')}${a.last ? ` (${trRu('последняя сверка')} — ${esc(dayRu(new Date(Date.parse(a.last) + 7 * 3600000).toISOString().slice(0, 10)))})` : trRu(' — сверок ещё не было')}. ${trRu('Надо проверить.')}`;
}
/** Доля инвесторов в прибыли — приходит только владельцу и админу; расходы больше доли — «+» */
const invShare = (n) => (n ? ` ${n > 0 ? '−' : '+'} ${trRu('доля инвесторов')} ${money(Math.abs(n))}` : '');
function profitHtml() {
  const p = finInfo && finInfo.profit;
  if (!p) return ('<p>' + trRu('Данных о прибыли пока нет.') + '</p>');
  const row = (title, v) => `<dt>${title}</dt><dd><b style="color:${v.profit < 0 ? '#ff8a80' : '#7dff9b'}">${signedMoney(v.profit)}</b><br><small>${trRu('выручка')} ${money(v.revenue)} − ${trRu('расходы')} ${money(v.expenses)}${invShare(v.investors)}${v.expensesKnown ? '' : trRu(' (расходов не внесено)')}</small></dd>`;
  return `<dl>${row(trRu('Сегодня'), p.today)}${row(esc(monthRu(p.month)), p.total)}</dl>
    <div class="gm-note2">${auditNote()}<br>${trRu('Прибыль = выручка (аренда, доплаты, ущерб) − операционные расходы, как в «Финансах». Залоги не входят.')}</div>`;
}
/* ---------- блоки владельца и админа слева: прибыль по дням и парк; сворачиваются ---------- */
const FOLD = {};
function foldShut(id, byDefault) {
  if (!(id in FOLD)) {
    let v = null;
    try { v = localStorage.getItem(`gm.fold.${id}`); } catch (e) { /* без хранилища */ }
    FOLD[id] = v ? v === 'shut' : Boolean(byDefault);
  }
  return FOLD[id];
}
function setFold(id, shut) {
  FOLD[id] = shut;
  try { localStorage.setItem(`gm.fold.${id}`, shut ? 'shut' : 'open'); } catch (e) { /* без хранилища */ }
}
/** Раздел с заголовком-кнопкой: нажал — свернулся до одной строки, нажал ещё раз — развернулся */
function fold(id, title, body, extra = '', byDefault = false) {
  const shut = foldShut(id, byDefault);
  return `<section class="gm-fold${shut ? ' gm-shut' : ''}"><h4><button type="button" class="gm-foldb" data-gm-fold="${id}" aria-expanded="${!shut}"><span class="gm-caret" aria-hidden="true">${shut ? '▸' : '▾'}</span>${title}</button>${shut ? '' : extra}</h4>${shut ? '' : body}</section>`;
}
const bossView = () => ['owner', 'admin'].includes(deskRole()) && scope.full;
function chartHtml(p) {
  const W = 300, H = 120, pad = 18;
  const days = p.days;
  const max = Math.max(1, ...days.map((d) => Math.abs(d.profit)));
  const hasNeg = days.some((d) => d.profit < 0);
  const zero = hasNeg ? H / 2 + 6 : H - 14;
  const scale = (hasNeg ? H / 2 - 14 : H - 30) / max;
  const step = (W - pad - 4) / Math.max(days.length, 1);
  const bw = Math.max(2, Math.min(12, step - 2));
  const bars = days.map((d, i) => {
    const h = Math.max(1, Math.abs(d.profit) * scale);
    const x0 = pad + i * step + (step - bw) / 2;
    const y0 = d.profit >= 0 ? zero - h : zero;
    const label = Number(d.day.slice(8, 10));
    return `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${d.profit >= 0 ? '#4ee07a' : '#ff6b5e'}"><title>${esc(dayRu(d.day))}: ${trRu('прибыль')} ${esc(signedMoney(d.profit))} (${trRu('выручка')} ${esc(money(d.revenue))}, ${trRu('расходы')} ${esc(money(d.expenses))}${d.investors ? `, ${trRu('доля инвесторов')} ${esc(money(d.investors))}` : ''})</title></rect>`
      + (label === 1 || label % 5 === 0 || i === days.length - 1 ? `<text x="${(x0 + bw / 2).toFixed(1)}" y="${H - 2}" text-anchor="middle">${label}</text>` : '');
  }).join('');
  const done = finInfo.audit && finInfo.audit.done;
  return `<div class="gm-chart-sum">${trRu('за месяц')} <b style="color:${p.total.profit < 0 ? '#ff8a80' : '#7dff9b'}">${esc(signedMoney(p.total.profit))}</b> · ${trRu('сегодня')} ${esc(signedMoney(p.today.profit))}${done ? '' : (' · <span class="gm-chart-warn" title="' + trRu('Данные за месяц не прошли проверку бухгалтерией') + '">⚠ ' + trRu('не сверено') + '</span>')}</div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${trRu('Прибыль по дням за')} ${esc(monthRu(p.month))}">
      <line x1="${pad}" x2="${W - 2}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.25)" />
      <text x="2" y="${(zero - max * scale + 8).toFixed(1)}">${esc(shortMoney(max))}</text>${hasNeg ? `<text x="2" y="${(zero + max * scale).toFixed(1)}">−${esc(shortMoney(max))}</text>` : ''}
      ${bars}
    </svg>`;
}
const TYPES_ROWS = [['scooter', trRu('Скутеры')], ['moto', trRu('Мотоциклы')], ['car', trRu('Автомобили')]];
/** Парк — те же цифры, что на вкладке «Обзор» */
function fleetTable() {
  const count = (type, status) => carsData.filter((c) => (!type || c.type === type) && (!status || c.status === status)).length;
  const cells = (t) => `<td><b>${count(t)}</b></td><td>${count(t, 'free')}</td><td>${count(t, 'rent')}</td><td>${count(t, 'service')}</td><td>${count(t, 'reserve')}</td>`;
  return `<table class="gm-fleet"><thead><tr><th></th><th>${trRu('всего')}</th><th>${trRu('своб.')}</th><th>${trRu('аренда')}</th><th>${trRu('ремонт')}</th><th>${trRu('бронь')}</th></tr></thead>
    <tbody>${TYPES_ROWS.map(([t, l]) => `<tr><td>${l}</td>${cells(t)}</tr>`).join('')}</tbody><tfoot><tr><td>${trRu('Итого')}</td>${cells(null)}</tr></tfoot></table>`;
}
let sideKey = '';
/** Блоки слева: что роль держит слева (прибыль и парк у админа, задачи дня у менеджера) и что не влезло справа */
function renderSide() {
  const box = root && root.querySelector('[data-gm-side]');
  if (!box) return;
  DESK.parts = deskParts();
  const paint = () => {
    const html = DESK.parts.filter(isLeft).map((p) => partHtml(p, true)).join('');
    if (html === sideKey) return;
    sideKey = html;
    box.innerHTML = html;
    box.hidden = !html;
  };
  paint();
  const fitKey = `${sideKey}|${cssW}|${cssH}`;
  if (fitKey === sideFit) { placeAlert(); return; }
  // Слева тоже без прокрутки: не влезло, а окно широкое — блоки во вторую колонку;
  // всё равно не влезло — самые длинные списки в открытых блоках короче (не меньше 2 строк)
  box.classList.remove('gm-2col');
  const over = () => overflows(box) || box.scrollWidth > box.clientWidth + 1;
  if (!box.hidden && over() && (isFree() ? box.offsetWidth >= LAY_2COL : cssW >= 1100)) box.classList.add('gm-2col');
  for (let i = 0; i < 40 && !box.hidden && over(); i++) {
    const longest = DESK.parts.filter((p) => isLeft(p) && !foldShut(p.id, smallHud()) && limOf(p) > 2).sort((x, y) => limOf(y) - limOf(x))[0];
    if (!longest) break;
    FIT.lim[longest.id] = limOf(longest) - 1;
    paint();
  }
  sideFit = `${sideKey}|${cssW}|${cssH}`;
  placeAlert();
}
let sideFit = '';
const shortMoney = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}${trRu('м')}` : n >= 1000 ? `${Math.round(n / 1000)}${trRu('к')}` : String(Math.round(n)));

/* ---------- панель справа: команда, парк, сайт, касса; лента ---------- */
let panelTab = 'desk', panelKey = '';
const TEAM_ORDER = { manager: 1, owner: 0, finance: 2, service: 3, delivery: 4, marketing: 5 };
/** Короткое имя — первое слово; у кого-то ещё такое же первое слово («Nic» и «Nic Jet») — имя целиком */
function shortName(a) {
  const first = (n) => String(n || '').split(/\s+/)[0].toLowerCase();
  return staffList().some((b) => b !== a && first(b.name) === first(a.name)) ? a.name : a.name.split(/\s+/)[0];
}
const teamSorted = () => staffList().sort((p, q) => (q.present ? 1 : 0) - (p.present ? 1 : 0) || (TEAM_ORDER[p.role] ?? 9) - (TEAM_ORDER[q.role] ?? 9) || p.name.localeCompare(q.name));
/** Команда одной таблицей (у владельца — вместо фигурок): кто, роль, чем занят; lim — сколько строк (на месте — первыми) */
function teamTable(lim = Infinity) {
  const list = teamSorted();
  const here = list.filter((a) => a.present && a.state !== 'leaving').length;
  const n = Math.min(list.length, lim);
  const rows = list.slice(0, n).map((a) => {
    const [st, cls] = unitStatus(a);
    return `<tr class="${a.present ? '' : 'gm-away'}" data-gm-unit="${a.sid}"><td><i style="background:${a.look.shirt}"></i>${esc(a.name)}</td><td>${esc(ROLE_RU[a.role] || '')}</td><td class="gm-ust gm-${cls || 'off'}">${esc(st)}</td><td>${a.tasks.length ? `📨${a.tasks.length}` : ''}</td></tr>`;
  }).join('') + (n < list.length ? `<tr class="gm-away"><td colspan="4" class="gm-more">${moreRow(list.length - n)}: ${esc(list.slice(n).map(shortName).join(', '))}</td></tr>` : '');
  return { here, total: list.length, html: rows ? `<table class="gm-tt"><tbody>${rows}</tbody></table>` : `<p class="gm-empty">${trRu('Сотрудников в «Доступах» нет')}</p>` };
}
/** Вкладка «Команда»: compact — кого нет на месте, одной строкой; extras — сколько доп. разделов показать */
function teamHtml({ compact = false, extras = 9, rows = false } = {}) {
  const list = teamSorted();
  const here = list.filter((a) => a.present && a.state !== 'leaving').length;
  const unit = (a) => {
    const [st, cls] = unitStatus(a);
    const extra = a.tasks.length ? `📨${a.tasks.length}` : '';
    return `<li class="gm-unit${a.present ? '' : ' gm-away'}" data-gm-unit="${a.sid}"><i style="background:${a.look.shirt}"></i>
      <div><b>${esc(a.name)}</b> <small>${esc(ROLE_RU[a.role] || '')}</small><span class="gm-ust gm-${cls || 'off'}">${esc(st)}${a.since && a.present ? ` · ${trRu('с')} ${hm(a.since)}` : ''}</span></div>${extra ? `<span class="gm-ux">${extra}</span>` : ''}</li>`;
  };
  const away = list.filter((a) => !a.present);
  // Работают в портале вне офиса (вне рабочего времени, не из сети офиса) — отдельной строкой
  const names = (xs) => xs.map((a) => `<span data-gm-unit="${a.sid}">${esc(shortName(a))}</span>`).join(', ');
  const gone = away.filter((a) => !a.remote), remoteNow = away.filter((a) => a.remote);
  const awayLine = `<div>${gone.length ? `<small>${trRu('Нет на месте:')}</small> ${names(gone)}` : ''}${remoteNow.length ? `${gone.length ? '<br>' : ''}<small>📱 ${trRu('На связи вне офиса:')}</small> ${names(remoteNow)}` : ''}</div>`;
  const units = (compact ? list.filter((a) => a.present) : list).map(unit).join('')
    + (compact && away.length ? `<li class="gm-unit gm-away gm-awayline">${awayLine}</li>` : '');
  // Совсем мало места — одной строкой на человека (как таблица у админа), отсутствующие — строкой ниже
  if (rows) {
    const here2 = list.filter((a) => a.present);
    const table = teamTable(here2.length).html.replace(/<tr class="gm-away">[\s\S]*?<\/tr>(?=<\/tbody>)/, '');
    return `<section><h4>${trRu('Команда · на месте')} ${here} ${trRu('из')} ${list.length}</h4>${here2.length ? table : ''}${away.length ? `<div class="gm-awayline">${awayLine}</div>` : ''}</section>`;
  }
  const src = (siteInfo.sources || []).slice(0, 4).map((s2) => `${esc(s2.name)} ${s2.n}`).join(', ');
  const more = [
    scope.full || scope.requests ? `<section><h4>${trRu('Сайт и боты')}</h4><p>🌐 ${trRu('На сайте сейчас:')} <b>${siteInfo.online || 0}</b>${src ? ` <small>(${src})</small>` : ''}<br>💬 ${trRu('Пишут ботам (10 мин):')} <b>${chatInfo.active || 0}</b><br>📨 ${trRu('Новых заявок:')} <b>${REQ.length}</b></p></section>` : '',
    `<section><h4>${trRu('Парк — как в «Обзоре»')}</h4>${fleetTable()}</section>`,
    finInfo && finInfo.short ? balanceSection(finInfo.short) : '',
    finInfo && !finInfo.short ? `<section><h4>${trRu('Касса')}${finSource() === 'ai' ? trRu(' · ИИ-касса (тест)') : ''}</h4><p>${finSource() === 'ai'
      ? `💰 ${trRu('Операционные:')} <b>${money(S.safes.op)}</b> <small>(${trRu('в офисе')} ${money(finInfo.office.op)}, ${trRu('у сотрудников')} ${money(finInfo.onHand.op)})</small><br>🔒 ${trRu('Залоги:')} <b>${money(S.safes.dep)}</b> <small>(${trRu('в офисе')} ${money(finInfo.office.dep)}, ${trRu('у сотрудников')} ${money(finInfo.onHand.dep)})</small>`
      : `💰 ${trRu('Приход наличными сегодня:')} <b>${money(S.safes.op)}</b><br>🔒 ${trRu('Залоги на руках:')} <b>${money(S.safes.dep)}</b>`}</p></section>` : '',
    finInfo && finInfo.profit ? `<section><h4>${trRu('Прибыль')}${finInfo.audit && finInfo.audit.done ? '' : trRu(' · ⚠ не сверено')}</h4><p>📈 ${trRu('Сегодня:')} <b>${signedMoney(finInfo.profit.today.profit)}</b><br>📅 ${esc(monthRu(finInfo.profit.month))}: <b>${signedMoney(finInfo.profit.total.profit)}</b></p></section>` : ''
  ].filter(Boolean);
  return `<section><h4>${trRu('Команда · на месте')} ${here} ${trRu('из')} ${list.length}</h4><ul class="gm-units">${units || ('<li class="gm-empty">' + trRu('Сотрудников в «Доступах» нет') + '</li>')}</ul></section>${more.slice(0, extras).join('')}`;
}
/** Владелец и админ: итоги баланса коротко — как 4-е сообщение в Telegram в 19:30 (вместо двух касс) */
function balanceSection(s) {
  const usd = (n) => (s.usd ? usdText(n / s.usd) : money(n));
  const flow = (n) => `${n > 0 ? '+' : ''}${money(n)}`;
  const link = portal && portal.openTarget ? ` <button type="button" class="gm-link" data-gm-act="balance">${trRu('подробно')} →</button>` : '';
  return `<section><h4>💼 ${trRu('Баланс')} <small>${trRu('предварительно')}</small>${link}</h4><p>`
    + `💵 ${trRu('Свободные деньги:')} <b>${money(s.free)}</b>${s.usd ? ` <small>(${usd(s.free)})</small>` : ''}<br>`
    + `🏛 ${trRu('Собственный капитал:')} <b>${money(s.equity)}</b>${s.usd ? ` <small>(${usd(s.equity)})</small>` : ''}<br>`
    + `<small>${trRu('Деньги')} ${money(s.money)} · ${trRu('дебиторка')} ${money(s.recv)}${s.old ? ` (⚠ >30 ${trRu('дн')}: ${money(s.old)})` : ''}<br>${trRu('Пассивы')} ${money(s.liab)} · ${trRu('техника')} ${money(s.vehicles)}</small><br>`
    + `📈 ${trRu('Поток сегодня:')} <b>${flow(s.today?.change || 0)}</b> <small>(${trRu('от работы')} ${flow(s.today?.work || 0)})</small><br>`
    + `📅 ${trRu('Поток за месяц:')} <b>${flow(s.month?.change || 0)}</b> <small>(${trRu('тот же период раньше')} ${flow(s.before?.change || 0)})</small>`
    + `${s.loansDue ? `<br>🏦 ${trRu('Кредиты к оплате до конца месяца:')} <b>${money(s.loansDue)}</b>` : ''}</p></section>`;
}
/** «Команда» без прокрутки: не влезло — отсутствующие одной строкой, потом доп. разделы снизу прочь */
function renderPanel() {
  if (panelTab !== 'team') return;
  const full = teamHtml();
  if (full === panelKey) return;
  panelKey = full;
  const box = root.querySelector('[data-gm-team]');
  box.innerHTML = full;
  if (!docked() || !overflows(box)) return;
  box.innerHTML = teamHtml({ compact: true });
  for (let extras = 3; extras >= 0 && overflows(box); extras--) box.innerHTML = teamHtml({ compact: true, extras });
  if (overflows(box)) box.innerHTML = teamHtml({ rows: true });
}
function feedLi(item) {
  const li = document.createElement('li');
  li.innerHTML = `<time>${esc(item.time)}</time>${esc(item.icon)} ${esc(item.text)}<small>${esc(item.src)}</small>`;
  return li;
}
function feedAdd(item) {
  if (!root) return;
  const list = root.querySelector('[data-gm-feed]');
  list.prepend(feedLi(item));
  while (list.children.length > 500) list.lastChild.remove();
}
function setPanelTab(tab) {
  panelTab = tab;
  root.querySelectorAll('.gm-ptabs [data-gm-ptab]').forEach((b2) => b2.setAttribute('aria-pressed', String(b2.dataset.gmPtab === tab)));
  root.querySelector('[data-gm-desk]').hidden = tab !== 'desk';
  root.querySelector('[data-gm-team]').hidden = tab !== 'team';
  root.querySelector('[data-gm-feed]').hidden = tab !== 'feed';
  root.querySelector('[data-gm-feedhead]').hidden = tab !== 'feed';
  panelKey = ''; DESK.key = ''; renderPanel(); renderDesk();
}

/* ---------- журнал игры: все события за любой период (владелец и админ) ---------- */
const LOG = { from: null, to: null, kind: '', data: null, busy: false, error: null };
const LOG_KINDS = [['', trRu('все события')], ['status', trRu('🚗 Парк: статусы')], ['group', trRu('📲 группа WhatsApp')], ['doc', trRu('✍️ документы')], ['money', trRu('💰 деньги и расходы')], ['request', trRu('📨 заявки и чаты')]];
const logKindOf = (e) => (e.type === 'shift_start' || e.type === 'shift_end' ? 'group' : e.type === 'expense' ? 'money' : ['request_taken', 'chat'].includes(e.type) ? 'request' : e.type);
const bkkToday = () => bkkDayOf(nowMs());
const dayShift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dmyOf = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const WD = [trRu('вс'), trRu('пн'), trRu('вт'), trRu('ср'), trRu('чт'), trRu('пт'), trRu('сб')];
function logHtml() {
  const t = bkkToday();
  const presets = [['today', trRu('Сегодня'), t, t], ['yesterday', trRu('Вчера'), dayShift(t, -1), dayShift(t, -1)], ['7', trRu('7 дней'), dayShift(t, -6), t], ['30', trRu('30 дней'), dayShift(t, -29), t]];
  const chips = presets.map(([id, label, f, to]) => `<button type="button" class="gm-chip" data-gm-logp="${f}|${to}" aria-pressed="${LOG.from === f && LOG.to === to}">${label}</button>`).join('');
  let body = '';
  if (LOG.busy) body = ('<p class="gm-log-note">' + trRu('Загружаю…') + '</p>');
  else if (LOG.error) body = `<p class="gm-log-note">${esc(LOG.error)}</p>`;
  else if (LOG.data) {
    const list = LOG.data.events.filter((e) => !LOG.kind || logKindOf(e) === LOG.kind);
    const days = new Map();
    for (const e of list) {
      const d = bkkDayOf(Date.parse(e.at));
      if (!days.has(d)) days.set(d, []);
      days.get(d).push(e);
    }
    body = list.length ? [...days].map(([d, items]) => `<h4>${dmyOf(d)} · ${WD[new Date(`${d}T00:00:00Z`).getUTCDay()]} <small>${items.length}</small></h4><ol class="gm-feed">${items.map((e) => {
      const [text, src, icon] = eventText(e);
      return `<li><time>${esc(timeOf(e.at))}</time>${esc(icon)} ${esc(text)}<small>${esc(src)}</small></li>`;
    }).join('')}</ol>`).join('') : ('<p class="gm-log-note">' + trRu('За этот период событий нет.') + '</p>');
    body = `<p class="gm-log-note">${trRu('Событий:')} <b>${list.length}</b>${LOG.data.more ? trRu(' — показаны последние 3 000, выберите период короче') : ''}</p>${body}`;
  }
  return `<div class="gm-log-head"><b>📜 ${trRu('Журнал игры')}</b><button type="button" class="gm-logx" data-gm-act="log-close" aria-label="${trRu('Закрыть')}">✕</button></div>
    <div class="gm-log-bar">${chips}
      <label>${trRu('с')} <input type="date" data-gm-logfrom value="${esc(LOG.from || t)}" max="${t}"></label>
      <label>${trRu('по')} <input type="date" data-gm-logto value="${esc(LOG.to || t)}" max="${t}"></label>
      <button type="button" class="gm-chip gm-chip--go" data-gm-act="log-load">${trRu('Показать')}</button>
      <select data-gm-logkind aria-label="${trRu('Что показать')}">${LOG_KINDS.map(([id, label]) => `<option value="${id}"${LOG.kind === id ? ' selected' : ''}>${label}</option>`).join('')}</select>
    </div>
    <div class="gm-log-list" data-gm-loglist>${body}</div>`;
}
function renderLog() {
  const box = root.querySelector('[data-gm-log]');
  if (!box.hidden) box.innerHTML = logHtml();
}
async function loadLog(from, to) {
  LOG.from = from; LOG.to = to; LOG.busy = true; LOG.error = null; renderLog();
  try {
    const res = await fetch(`/api/staff/game/log?from=${from}&to=${to}`, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    LOG.data = await res.json();
  } catch (err) {
    LOG.data = null;
    LOG.error = trRu('Не удалось загрузить журнал. Попробуйте ещё раз.');
  }
  LOG.busy = false; renderLog();
}
function openLog() {
  const box = root.querySelector('[data-gm-log]');
  box.hidden = false;
  if (!LOG.data) { const t = bkkToday(); loadLog(t, t); } else renderLog();
}
function closeLog() { root.querySelector('[data-gm-log]').hidden = true; }

/* ---------- конфигуратор внешности: своя (каждому), любая (владельцу и админу) ---------- */
const AV = { list: null, me: null, all: false, id: null, draft: null, busy: false, note: '' };
const AV_LEN_LABEL = { short: trRu('Короткие'), medium: trRu('Средние'), long: trRu('Длинные'), none: trRu('Без волос') };
async function openAvatar() {
  const box = root.querySelector('[data-gm-av]');
  box.hidden = false;
  AV.note = ''; AV.list = null;
  renderAvatar();
  try {
    const r = await portal.avatars();
    AV.list = r.list; AV.me = r.me; AV.all = r.all;
    pickAvatar(AV.list.some((x) => x.id === AV.id) ? AV.id : r.me || (r.list[0] && r.list[0].id) || null);
  } catch (err) {
    AV.list = []; AV.note = trRu('Не загрузилось — попробуйте ещё раз');
  }
  renderAvatar();
}
function closeAvatar() { root.querySelector('[data-gm-av]').hidden = true; }
/** Выбрать сотрудника: черновик — его нынешний вид (настроенный или подобранный игрой) */
function pickAvatar(id) {
  AV.id = id; AV.note = '';
  const s = AV.list.find((x) => x.id === id);
  if (!s) { AV.draft = null; return; }
  const L = lookFor({ id: s.id, role: s.role, avatar: s.avatar });
  AV.draft = { body: L.body, skin: L.skin, hair: L.hair, hairLen: L.hairLen, shirt: (s.avatar && s.avatar.shirt) || '' };
}
/** Человечек для предпросмотра (спереди) */
function avatarSvg(d, role) {
  const L = lookFor({ id: AV.id, role, avatar: { ...d, shirt: d.shirt || undefined } });
  const f = L.body === 'f', leg = f ? L.skin : L.pants;
  const back = L.hairLen === 'long' ? `<rect x="16" y="7" width="28" height="33" rx="7" fill="${L.hair}"/>`
    : L.hairLen === 'medium' ? `<rect x="17" y="7" width="26" height="22" rx="7" fill="${L.hair}"/>` : '';
  const top = L.hairLen === 'none' ? '' : `<path d="M19 17 Q19 5 30 5 Q41 5 41 17 L41 13 Q36 9 30 10 Q24 9 19 13 Z" fill="${L.hair}"/><rect x="19" y="6" width="22" height="7" rx="3.5" fill="${L.hair}"/>`;
  return `<svg viewBox="0 0 60 84" class="gm-av-doll" role="img" aria-label="${esc(trRu('Внешность'))}">
    <ellipse cx="30" cy="81" rx="15" ry="2.5" fill="rgba(0,0,0,.25)"/>
    ${back}
    <rect x="22" y="52" width="7" height="25" rx="2" fill="${leg}"/><rect x="31" y="52" width="7" height="25" rx="2" fill="${leg}"/>
    <rect x="20" y="76" width="9" height="4" rx="2" fill="#1c1a18"/><rect x="31" y="76" width="9" height="4" rx="2" fill="#1c1a18"/>
    ${f ? `<path d="M20 48 L40 48 L44 63 L16 63 Z" fill="${L.pants}"/>` : `<rect x="21" y="48" width="18" height="7" fill="${L.pants}"/>`}
    <rect x="27" y="25" width="6" height="6" fill="${L.skin}"/>
    <rect x="18" y="29" width="24" height="22" rx="5" fill="${L.shirt}"/>
    <rect x="12" y="30" width="6" height="18" rx="3" fill="${L.shirt}"/><rect x="42" y="30" width="6" height="18" rx="3" fill="${L.shirt}"/>
    <circle cx="15" cy="50" r="3" fill="${L.skin}"/><circle cx="45" cy="50" r="3" fill="${L.skin}"/>
    <rect x="20" y="8" width="20" height="20" rx="7" fill="${L.skin}"/>
    <rect x="24.5" y="16" width="2.4" height="3.2" rx="1" fill="#2a1d14"/><rect x="33" y="16" width="2.4" height="3.2" rx="1" fill="#2a1d14"/>
    <path d="M26.5 23 Q30 25.5 33.5 23" stroke="#8a4b3a" stroke-width="1.2" fill="none" stroke-linecap="round"/>
    ${top}
  </svg>`;
}
function renderAvatar() {
  const box = root && root.querySelector('[data-gm-av]');
  if (!box || box.hidden) return;
  const head = `<div class="gm-log-head"><b>🎨 ${trRu('Внешность в игре')}</b><button type="button" class="gm-logx" data-gm-act="av-close" aria-label="${trRu('Закрыть')}">✕</button></div>`;
  if (!AV.list) { box.innerHTML = `${head}<p class="gm-av-note">${trRu('Загружаю…')}</p>`; return; }
  const s = AV.list.find((x) => x.id === AV.id);
  if (!s || !AV.draft) { box.innerHTML = `${head}<p class="gm-av-note">${esc(AV.note || trRu('Нет персонажа в игре'))}</p>`; return; }
  const d = AV.draft;
  const sw = (key, value, color, label) => `<button type="button" class="gm-av-sw" data-gm-avset="${key}|${value}" aria-pressed="${d[key] === value}" title="${esc(label || value)}" aria-label="${esc(label || value)}" style="--c:${color}"></button>`;
  const chip = (key, value, label) => `<button type="button" class="gm-chip gm-av-chip" data-gm-avset="${key}|${value}" aria-pressed="${d[key] === value}">${esc(label)}</button>`;
  const roleShirt = ROLE_SHIRT[s.role] || ROLE_SHIRT.manager;
  const who = AV.all && AV.list.length > 1
    ? `<label class="gm-av-who">${trRu('Кого настраиваем')} <select data-gm-avwho>${AV.list.map((x) => `<option value="${x.id}"${x.id === AV.id ? ' selected' : ''}>${esc(x.name)}${x.id === AV.me ? ` (${esc(trRu('я'))})` : ''}</option>`).join('')}</select></label>` : '';
  box.innerHTML = `${head}${who}
    <div class="gm-av-body">
      <div class="gm-av-prev">${avatarSvg(d, s.role)}<span>${esc(s.name)}</span></div>
      <div class="gm-av-opts">
        <div class="gm-av-row"><small>${trRu('Фигура')}</small><div>${chip('body', 'm', trRu('Мужская'))}${chip('body', 'f', trRu('Женская'))}</div></div>
        <div class="gm-av-row"><small>${trRu('Кожа')}</small><div>${AV_SKIN.map((c) => sw('skin', c, c)).join('')}</div></div>
        <div class="gm-av-row"><small>${trRu('Волосы')}</small><div>${AV_HAIR.map((c) => sw('hair', c, c)).join('')}</div></div>
        <div class="gm-av-row"><small>${trRu('Длина волос')}</small><div>${AV_LEN.map((k) => chip('hairLen', k, AV_LEN_LABEL[k])).join('')}</div></div>
        <div class="gm-av-row"><small>${trRu('Одежда')}</small><div>${sw('shirt', '', roleShirt, trRu('Цвет роли'))}${AV_SHIRT.filter((c) => c !== roleShirt).map((c) => sw('shirt', c, c)).join('')}</div></div>
      </div>
    </div>
    <div class="gm-av-foot">
      <button type="button" class="gm-chip gm-chip--go" data-gm-act="av-save"${AV.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button>
      <button type="button" class="gm-chip" data-gm-act="av-auto"${AV.busy || !s.avatar ? ' disabled' : ''} title="${esc(trRu('Как было: внешность подбирает игра'))}">${trRu('Как подберёт игра')}</button>
      <span class="gm-av-note" role="status">${esc(AV.note)}</span>
    </div>`;
}
async function saveAvatar(reset) {
  const s = AV.list && AV.list.find((x) => x.id === AV.id);
  if (!s || AV.busy) return;
  const d = AV.draft;
  const avatar = reset ? null : { body: d.body, skin: d.skin, hair: d.hair, hairLen: d.hairLen, ...(d.shirt ? { shirt: d.shirt } : {}) };
  AV.busy = true; AV.note = ''; renderAvatar();
  try {
    const r = await portal.saveAvatar(s.id, avatar);
    s.avatar = r.avatar || null;
    // человечек меняется сразу, не дожидаясь обновления мира
    const a = STAFF.get(s.id);
    if (a) { a.look = lookFor({ id: s.id, role: a.role, avatar: s.avatar }); a.avKey = JSON.stringify(s.avatar); }
    pickAvatar(s.id);
    AV.note = `✓ ${trRu('Сохранено')}`;
  } catch (err) {
    AV.note = trRu('Не сохранилось — попробуйте ещё раз');
  }
  AV.busy = false;
  renderAvatar();
}
let hudT = 0;
/* ---------- рабочее место роли: верхняя строка, «Входящие», панель, приборы (сервер — gameDesk.js) ---------- */
let portal = null;   // что игра может в портале (staff.js): разделы, «＋ Операция», взять заявку
const DESK = { data: null, as: null, who: null, error: null, timer: null, period: 'day', key: '' };
// Что из мира видно роли (сервер присылает с миром): деньги, заявки, «посторонний» (агент, инвестор)
let scope = { full: true, cash: true, requests: true, outsider: false, me: null };
const DESK_TITLE = { owner: trRu('Владелец'), admin: trRu('Админ'), manager: trRu('Менеджер'), finance: trRu('Финансист'), service: trRu('Сервис'),
  delivery: trRu('Курьер'), agent: trRu('Агент'), investor: trRu('Инвестор'), marketing: trRu('Маркетолог'), viewer: trRu('Просмотр'), guest: trRu('Гость') };
const DESK_COLOR = { owner: '#c9a227', admin: '#c9a227', manager: '#2f6fd0', finance: '#2e9a6a', service: '#e57a1e', delivery: '#17a2a2',
  agent: '#d6453d', investor: '#3ccf6e', marketing: '#8e44ad', viewer: '#8b9097', guest: '#8b9097' };
const STAGE_RU = { new: trRu('новые'), work: trRu('в работе'), booked: trRu('бронь'), confirmed: trRu('подтв.'), rent: trRu('в аренде'), done: trRu('готово'), lost: trRu('потеряно') };
const LOST_RU = { expensive: trRu('дорого'), no_vehicle: trRu('нет техники'), no_answer: trRu('не ответили'), changed_mind: trRu('передумали'), no_show: trRu('не пришёл'), other: trRu('другое') };
const CH_SHORT = { site: trRu('сайт'), web: trRu('сайт'), telegram: 'Telegram', tg: 'Telegram', whatsapp: 'WhatsApp', wa: 'WhatsApp', wabot: 'WhatsApp', agent: trRu('агент'), partner: trRu('партнёр') };
const deskRole = () => (DESK.data ? DESK.data.role : null);
// Роль «Гость»: карта, техника (свободна или занята) и фигурки с должностью — без имён, денег и действий
const isGuestView = () => Boolean(scope.guest);
const statusRu = (status) => (isGuestView() && status === 'rent' ? trRu('занята') : STATUS_RU[status] || status);
const isOutsider = () => scope.outsider || ['agent', 'investor'].includes(deskRole());

/** Минуты по-человечески: «4 мин», «2 ч 5 мин» */
function ageStr(min) {
  if (min === null || min === undefined) return '—';
  if (min < 60) return `${min} ${trRu('мин')}`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} ${trRu('ч')} ${m} ${trRu('мин')}` : `${h} ${trRu('ч')}`;
}
const hhmm = (iso) => timeOf(iso);
const dmShort = (d) => (d ? `${Number(String(d).slice(8, 10))}.${String(d).slice(5, 7)}` : '');
const carStr = (x) => [x.model, x.plate].filter(Boolean).join(' ');

const NO_ONE = { no_agents: trRu('Агентов в портале пока нет — смотреть некого.'), no_investors: trRu('Инвесторов в портале пока нет — смотреть некого.') };
async function pollDesk() {
  clearTimeout(DESK.timer);
  if (!running) return;
  if (document.hidden) { DESK.timer = setTimeout(pollDesk, HIDDEN_CHECK_MS); return; }
  const p = new URLSearchParams({ lang: window.STAFF_LANG || 'en' });
  if (DESK.as) p.set('as', DESK.as);
  if (DESK.who) p.set('who', String(DESK.who));
  try {
    const res = await fetch(`/api/staff/game/desk?${p}`, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      // Агентов или инвесторов в портале нет — остаёмся на прежнем экране и говорим почему
      const j = await res.json().catch(() => ({}));
      if (NO_ONE[j.error] && DESK.as) {
        DESK.note = NO_ONE[j.error]; DESK.noteUntil = Date.now() + 10000;
        const d = DESK.data;
        DESK.as = d && d.viewAs && d.role !== DESK.as ? d.role : null;
        DESK.who = DESK.as && d.who ? d.who.id : null;
        resyncWorld();
        return pollDesk();
      }
      throw new Error(`HTTP ${res.status}`);
    }
    DESK.data = await res.json();
    DESK.error = null;
    // новая ошибка во «Входящих» — тревога: над машиной, если ошибка про неё, иначе у входа в офис
    const errs = (DESK.data.inbox || []).filter((x) => x.kind === 'error' && x.level === 'error');
    const keys = errs.map((x) => `${x.code || x.title}|${x.plate || ''}`);
    if (DESK.errKeys) errs.forEach((x, i) => {
      if (DESK.errKeys.has(keys[i])) return;
      emo('error', { key: 'error' });
      const v = x.plate ? vehByPlate(x.plate) : null;
      anim('alarm', v ? `veh${v.id}` : `err${keys[i]}`, x, () => alarmAt(v, v ? trRu('просрочка') : String(inboxText(x)[2] || trRu('ошибка')).slice(0, 28)));
    });
    DESK.errKeys = new Set(keys);
    emoDesk(DESK.data);
    if (DESK.data.who) DESK.who = DESK.data.who.id;
  } catch (err) {
    DESK.error = trRu('Рабочее место не загрузилось — повторю через минуту.');
  }
  renderDesk();
  if (running) DESK.timer = setTimeout(pollDesk, DESK.error ? 60000 : 20000);
}
function setViewAs(role) {
  // Другая роль — своя расстановка: режим расстановки закрываем без сохранения
  if (LAY.edit) layExit();
  const d = DESK.data;
  DESK.as = d && role === d.own ? null : role;
  DESK.who = null;
  DESK.key = '';
  DESK.errKeys = null;
  EMO.taskKeys = null; EMO.waitSeen = null;
  ALERT.seen = null;
  pollDesk();
  resyncWorld();
}
/** Другая роль в «смотреть как» — мир заново и без анимаций: лента, деньги, люди — как у этой роли */
function resyncWorld() {
  firstSync = true; cursor = null;
  SEEN.clear(); FEED.length = 0;
  if (root) root.querySelector('[data-gm-feed]').innerHTML = '';
  poll();
}

/* --- верхняя строка: кто я, «смотреть как», деньги --- */
function meHtml() {
  const d = DESK.data;
  const role = d ? d.role : null;
  const title = role ? DESK_TITLE[role] || role : trRu('Игра');
  // Нажать — настроить внешность своего человечка (владелец и админ — любого)
  if (isGuestView()) return `<span class="gm-logo">JET</span><span class="gm-role"><i style="background:${DESK_COLOR.guest}"></i>${esc(title)}</span>`;
  return `<span class="gm-logo">JET</span><button type="button" class="gm-role" data-gm-act="avatar" title="${esc(trRu('Настроить внешность'))}"><i style="background:${DESK_COLOR[role] || '#8b9097'}"></i>${esc(title)}${d && !d.viewAs && d.me.name ? ` · ${esc(d.me.name.split(/\s+/)[0])}` : ''}</button>`;
}
function asHtml() {
  const d = DESK.data;
  if (!d || !d.boss) return '';
  const pill = (role, label) => `<button type="button" class="gm-as" data-gm-as="${role}" aria-pressed="${d.role === role || (role === d.own && !d.viewAs)}">${esc(label)}</button>`;
  const who = d.who && d.who.list.length > 1
    ? `<select class="gm-who" data-gm-who aria-label="${trRu('Кого смотреть')}">${d.who.list.map((x) => `<option value="${x.id}"${x.id === d.who.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : '';
  // Не влезает в строку — вместо ряда кнопок одна «👁 Я ▾» со списком (fitHud)
  const now = d.viewAs ? DESK_TITLE[d.role] || d.role : trRu('Я');
  return `<button type="button" class="gm-as gm-asdd" data-gm-open="as" aria-haspopup="true">👁 ${esc(now)} ▾</button><span class="gm-asl">${trRu('Смотреть как:')}</span>${pill(d.own, trRu('Я'))}${d.roles.filter((r) => r !== 'owner').map((r) => pill(r, DESK_TITLE[r])).join('')}${who}`;
}
const MONEY_LABEL = { free: trRu('Свободные деньги'), equity: trRu('Собственный капитал'), cash: trRu('Касса'), deps: trRu('Залоги'), wallet: trRu('На руках'), walletOp: trRu('У меня на руках'), walletDep: trRu('Залоги на руках'), repairToday: trRu('Ремонт сегодня'), adsToday: trRu('Реклама сегодня'),
  income: trRu('Мой доход за месяц'), today: trRu('сегодня'), balance: trRu('К выплате') };
function moneyHtml() {
  const d = DESK.data;
  if (!d || !d.money.length) return '';
  // Свободные деньги и капитал (владелец, админ) — в батах, доллары в подсказке
  return d.money.map((m) => `<span class="gm-m"${m.usd !== undefined && m.usd !== null ? ` title="${esc(usdText(m.usd))}"` : ''}><small>${esc(m.k === 'balance' && deskRole() === 'investor' ? trRu('За прошлые месяцы') : MONEY_LABEL[m.k] || m.k)}</small><b class="${m.k === 'income' ? 'gm-big' : ''}">${m.v === null || m.v === undefined ? '—' : (m.k === 'today' && m.v > 0 ? '+' : '') + money(m.v)}</b></span>`).join('');
}

/* --- «Входящие»: одна очередь на всё --- */
// Номер карточки брони или аренды: « · А-0412»
const dealNo = (x) => (x.dealCard?.num && portal?.dealNo ? ` · ${portal.dealNo(x.dealCard)}` : '');
// Проверка статуса: чья версия в портале — отчёт группы, событие портала или карточка (ремонт)
const CHECK_SIDE = { group: trRu('Группа'), portal: trRu('Портал'), card: trRu('Карточка'), ws: 'WS', none: trRu('Портал') };
/** Версия статуса в карточке проверки: статус, даты, клиент, кто и когда */
function checkVersion(title, v) {
  if (!v) return '';
  const dates = v.from || v.to ? ` · ${dmShort(v.from)}${v.to ? ` → ${dmShort(v.to)}` : ''}` : '';
  const who = v.by || v.at ? `<small>${esc([v.by, v.at ? `${dmShort(String(v.at).slice(0, 10))} ${hhmm(v.at)}` : ''].filter(Boolean).join(' · '))}</small>` : '';
  return `<div class="gm-ck-v"><small>${esc(title)}</small><b><span class="gm-pill gm-${esc(v.status)}">${esc(STATUS_RU[v.status] || v.status)}</span>${esc(dates)}${v.client ? ` · 👤 ${esc(v.client)}` : ''}</b>${who}</div>`;
}
/** Карточка проверки (выпадает из «Входящих»): обе версии и выбор, что верно */
function checkHtml(x) {
  const side = x.wsOnly ? '' : CHECK_SIDE[x.portal.side] || CHECK_SIDE.portal;
  const btn = (choice, label, cls = '') => `<button type="button" class="gm-ck-btn${cls}" data-gm-check="${x.vehicleId}:${choice}">${esc(label)}</button>`;
  const choose = !x.can ? `<small>${trRu('Выбрать могут владелец, админ и менеджер')}</small>`
    : x.wsOnly ? btn('ws', `✓ ${trRu('Верно: WS')}`, ' gm-ck-ok') + btn('portal', `✗ ${trRu('WS ошибается')}`, ' gm-ck-no')
      : btn('portal', `✓ ${trRu('Верно:')} ${side.toLowerCase()}`, ' gm-ck-ok') + btn('ws', `✓ ${trRu('Верно: WS')}`, ' gm-ck-ok');
  return `<small>🔍 ${trRu('Проверка статуса')} · ${esc(carStr(x))}</small>
    <div class="gm-ck">
      ${x.wsOnly ? `<p>${trRu('В WS')} ${esc(STATUS_RU[x.ws.status] || x.ws.status)}, ${trRu('в группе отчёта нет')}</p>` : checkVersion(side, x.portal)}
      ${checkVersion(trRu('Автопрокат (WS)'), x.ws)}
      ${x.dateCheck ? `<p>${esc(x.dateCheck.kind === 'ws_longer' ? trRu('В Автопрокате продлено до {date} — внесите продление', { date: dmShort(x.dateCheck.wsUntil) }) : trRu('Разная дата возврата: портал — до {p}, Автопрокат — до {w}', { p: dmShort(x.dateCheck.portalUntil), w: dmShort(x.dateCheck.wsUntil) }))}</p>` : ''}
      ${x.age !== null && x.age !== undefined ? `<small>${trRu('Не совпадает уже')} ${esc(ageStr(x.age))} ${trRu('рабочего времени')}</small>` : ''}
      <div class="gm-ck-b">${choose}<button type="button" class="gm-ck-btn" data-gm-checkopen="${esc(x.plate)}">${trRu('Открыть карточку')}</button></div>
    </div>`;
}
/** Выбор в карточке проверки: сохранить, что верно, и убрать карточку */
async function saveCheck(vehicleId, choice, btn) {
  if (!portal || !portal.checkStatus) return;
  btn.disabled = true;
  try {
    await portal.checkStatus(vehicleId, choice);
    sound('ding');
    gameToast(`✓ ${trRu('Сохранено: статус проверен')}`);
  } catch (err) {
    gameToast(`⚠️ ${trRu('Не вышло')}: ${err.code || err.message || ''}`);
  }
  DESK.key = '';
  pollDesk();
}
function inboxText(x) {
  const car = carStr(x);
  if (x.kind === 'error') {
    if (x.code === 'overdue') return ['❗', '#d6453d', trRu('Срок аренды прошёл'), car];
    if (x.code === 'recon') return ['≠', '#d6453d', trRu('Расхождение в сверке'), `${trRu('строк:')} ${x.n}`];
    if (x.code === 'service_due') return ['🛠', '#e5a50a', trRu('Пора на ТО'), car];
    return [x.level === 'error' ? '❗' : '⚠', x.level === 'error' ? '#d6453d' : '#e5a50a', x.title, x.detail];
  }
  if (x.kind === 'request') {
    const dates = x.from ? ` · ${dmShort(x.from)}${x.to ? `–${dmShort(x.to)}` : ''}` : '';
    return ['📨', '#ff8547', `${x.question ? trRu('Вопрос') : trRu('Заявка')} №${x.id} · ${CH_SHORT[x.channel] || x.channel}`, `${x.what || trRu('без модели')}${dates} · ${trRu('ждёт')} ${ageStr(x.age)}`];
  }
  if (x.kind === 'check') {
    return ['🔍', '#d6453d', `${trRu('Проверка статуса')} · ${car}`, x.wsOnly
      ? `${trRu('В WS')} ${STATUS_RU[x.ws.status] || x.ws.status}, ${trRu('в группе отчёта нет')}`
      : x.dateCheck ? `${CHECK_SIDE[x.portal.side] || CHECK_SIDE.portal}: ${trRu('до')} ${dmShort(x.dateCheck.portalUntil)} · WS: ${trRu('до')} ${dmShort(x.dateCheck.wsUntil)}`
        : `${CHECK_SIDE[x.portal.side] || CHECK_SIDE.portal}: ${STATUS_RU[x.portal.status] || x.portal.status} · WS: ${STATUS_RU[x.ws.status] || x.ws.status}`];
  }
  if (x.kind === 'task') return ['🗂', '#6d4bd8', x.title, `${trRu('от')} ${x.from || '—'}${x.due ? ` · ${trRu('срок')} ${dmShort(x.due)}` : ''}`];
  if (x.kind === 'pickup') return ['🔑', '#1f8f84', `${x.allDay ? trRu('Сегодня') : hhmm(x.at)} · ${trRu('выдача')}${dealNo(x)}`, `${car}${x.client ? ` · ${x.client}` : ''}`];
  if (x.kind === 'return' && x.late) return ['↩️', '#d6453d', `${trRu('Возврат опаздывает')}${dealNo(x)} · ${ageStr(x.lateMin)}`, `${trRu('был в')} ${hhmm(x.at)} · ${car}${x.client ? ` · ${x.client}` : ''}`];
  if (x.kind === 'return') return ['↩️', '#2f6fd0', `${hhmm(x.at)} · ${trRu('возврат')}${dealNo(x)}`, `${car}${x.client ? ` · ${x.client}` : ''}`];
  if (x.kind === 'repair') return ['🔧', '#e57a1e', trRu('Нужен ремонт'), car];
  if (x.kind === 'silent') {
    const head = x.by ? `${trRu('Заявка')} #${x.id}: ${x.by} ${trRu('ещё не написал(а) клиенту')}` : `${trRu('Клиент ждёт')}: ${trRu(x.question ? 'вопрос' : 'заявка')} #${x.id}`;
    return ['⏰', '#d6453d', head, `${x.what || '—'}${x.from ? ` · ${dmShort(x.from)}${x.to ? `–${dmShort(x.to)}` : ''}` : ''} · ${trRu('без ответа')} ${ageStr(x.minutes)}`];
  }
  if (x.kind === 'snatched') {
    const dates = x.from ? ` · ${dmShort(x.from)}${x.to ? `–${dmShort(x.to)}` : ''}` : '';
    return ['⛔', '#d6453d', `${trRu('Заявка')} #${x.id}: ${trRu('вариант заняли')}`, `${x.what || '—'}${dates} · ${x.bot ? trRu('бот уже предложил') : `${trRu('похожих свободных')}: ${x.alts}`}`];
  }
  if (x.kind === 'ws_ask') {
    const what = (x.ask || []).map((a) => trRu(a === 'helmets' ? 'шлемы' : 'место выдачи')).join(', ');
    return ['❓', '#e5a50a', `${trRu('Уточнить у клиента')}: ${what}`, `${car}${x.from ? ` · ${dmShort(x.from)}${x.to ? `–${dmShort(x.to)}` : ''}` : ''}${x.client ? ` · ${x.client}` : ''}`];
  }
  if (x.kind === 'inventory') return ['📋', '#1f8f84', trRu('Инвентаризация парка'), x.last ? `${trRu('прошлая')} ${dmShort(x.last)}` : trRu('сфотографируйте номера')];
  if (x.code === 'no_role') return ['ℹ️', '#8b9097', trRu('Ваша роль ещё не настроена для игры'), trRu('Попросите админа указать её в «Доступах»')];
  if (x.code === 'accrued') return ['＋', '#3ccf6e', `${trRu('Начислено')} ${money(x.sum)}`, x.what || ''];
  if (x.code === 'leads') return ['📈', '#ff8547', trRu('Новые заявки по вашей ссылке'), `${x.n} ${trRu('сегодня')}`];
  if (x.code === 'balance') return ['💰', '#ffd38a', deskRole() === 'investor' ? trRu('По расчёту за прошлые месяцы') : trRu('К выплате'), money(x.sum)];
  if (x.code === 'repair') return ['🔧', '#e57a1e', trRu('Ваша машина в ремонте'), car];
  if (x.code === 'rented') return ['🛵', '#3ccf6e', trRu('Ваша машина в аренде'), `${car}${x.until ? ` · ${trRu('до')} ${dmShort(x.until)}` : ''}`];
  return ['•', '#8b9097', x.title || '', x.detail || ''];
}
function inboxHtml() {
  const d = DESK.data;
  if (isGuestView()) return '';
  if (DESK.error && !d) return `<div class="gm-in gm-in--empty">${esc(DESK.error)}</div>`;
  if (!d) return '';
  if (DESK.note && Date.now() < DESK.noteUntil) return `<div class="gm-in gm-in--empty">ℹ️ ${esc(DESK.note)}</div>${inboxList(d)}`;
  return inboxList(d);
}
function inboxList(d) {
  if (!d.inbox.length) return `<div class="gm-in gm-in--empty">✓ ${trRu('Входящих нет')}</div>`;
  // Последней — «🔔 ещё N ▾»: что не влезло в строку, уходит в список (fitHud)
  return d.inbox.map((x, i) => {
    const [icon, color, title, sub] = inboxText(x);
    const hot = x.urgent || (x.kind === 'error' && x.level === 'error');
    return `<button type="button" class="gm-in${hot ? ' gm-hot' : ''}" data-gm-in="${i}" title="${esc(`${title} — ${sub}`)}">
      <i style="background:${color}">${icon}</i><span><b>${esc(title)}</b><small>${esc(sub)}</small></span>${x.take ? `<span class="gm-take" data-gm-take="${x.id}">${trRu('Взять')}</span>` : ''}</button>`;
  }).join('') + `<button type="button" class="gm-inmore" data-gm-open="inbox" aria-haspopup="true" hidden></button>`;
}
function vehByPlate(plate) {
  const k = plateKey(plate);
  return k ? VEH.find((v) => plateKey(v.plate) === k) || null : null;
}
function focusVehicle(plate) {
  const v = vehByPlate(plate);
  if (!v) return false;
  if (!v.hidden) centerOn(v.x, v.y);
  openCard({ kind: 'veh', e: v });
  return true;
}
async function inboxClick(x) {
  if (!portal) return;
  if (x.kind === 'request') return portal.openRequest ? portal.openRequest(x.id) : portal.openRequests(x.question ? 'all' : 'new');
  if (x.kind === 'silent' || x.kind === 'snatched') return portal.openRequest ? portal.openRequest(x.id) : portal.openRequests('all');
  if (x.kind === 'task') return portal.openRequests('all');
  if (x.kind === 'inventory') return portal.openInventory && portal.openInventory();
  if (x.kind === 'error' && x.target) return portal.openTarget(x.target);
  if (x.code === 'recon') return portal.hasTab('finance') && portal.setTab('finance');
  // Выдача и возврат — карточка брони или аренды (там «Принять возврат», «Выдать»), машина — в центре карты
  if ((x.kind === 'return' || x.kind === 'pickup') && x.dealCard && portal.openDeal) {
    const v = x.plate ? vehByPlate(x.plate) : null;
    if (v && !v.hidden) centerOn(v.x, v.y);
    return portal.openDeal(x.dealCard.id);
  }
  if (x.plate && focusVehicle(x.plate)) return;
  if (x.kind === 'info') { if (deskRole() === 'agent' && portal.hasTab('cabinet')) portal.setTab('cabinet'); else if (deskRole() === 'investor' && portal.hasTab('invest')) portal.setTab('invest'); }
}
async function takeRequest(id, btn) {
  if (!portal) return;
  btn.textContent = '…';
  try {
    await portal.takeRequest(id);
    sound('ding');
  } catch (err) {
    btn.textContent = err.code === 'already_taken' ? trRu('Уже взяли') : trRu('Не вышло');
  }
  DESK.key = '';
  pollDesk();
}

/* --- панель роли --- */
function sec(title, body, extra = '') { return `<section><h4>${title}${extra}</h4>${body}</section>`; }
function bars(list, color) {
  const max = Math.max(1, ...list.map((x) => x.amount));
  return `<div class="gm-bars">${list.map((x) => `<span><i style="height:${Math.max(4, Math.round((x.amount / max) * 46))}px;background:${color}"></i><small>${esc(monthRu(x.month).slice(0, 3))}</small></span>`).join('')}</div>`;
}
function stagePill(stage) { return `<span class="gm-pill gm-st-${stage}">${esc(STAGE_RU[stage] || stage)}</span>`; }
function planLi(x) {
  return `<li class="gm-li${x.done ? ' gm-done' : ''}" data-gm-plate="${esc(x.plate)}"><time>${x.allDay ? trRu('день') : hhmm(x.at)}</time>${x.kind === 'pickup' ? '🔑' : '↩️'} ${x.kind === 'pickup' ? trRu('выдача') : trRu('возврат')}${esc(dealNo(x))} · ${esc(carStr(x))}${x.client ? ` · <small>${esc(x.client)}</small>` : ''}${x.done ? ' ✓' : ''}</li>`;
}
/*
 * Рабочее место — разделами. Справа — то, что влезает без прокрутки; не влезло — уходит
 * в блоки слева (как «Прибыль» и «Парк» у админа), длинные списки укорачиваются («и ещё N»).
 * part(id, заголовок, тело, опции): body(lim) — html (lim — сколько строк списка показать,
 * n — длина списка); left — сразу слева; keep — не уносить влево; prio — чем больше,
 * тем дольше остаётся справа; note — подсказка (не влезла — не показываем); fold — заголовок
 * сворачивает раздел; bare — без заголовка.
 */
const part = (id, title, body, o = {}) => ({ id, title, body: typeof body === 'function' ? body : () => body, ...o });
const FIT = { left: new Set(), drop: new Set(), lim: {}, lvl: {} };
const limOf = (p) => (FIT.lim[p.id] ?? p.n ?? 0);
const moreRow = (n) => `${trRu('и ещё')} ${n}`;
/** Список: первые lim строк и «и ещё N» */
function ul(items, lim, empty) {
  if (!items.length) return `<ul class="gm-list"><li class="gm-empty">${empty}</li></ul>`;
  const n = Math.min(items.length, lim ?? items.length);
  return `<ul class="gm-list">${items.slice(0, n).join('')}${n < items.length ? `<li class="gm-empty gm-more">${moreRow(items.length - n)}</li>` : ''}</ul>`;
}
/** Строки таблицы: последние lim (свежие) и «и ещё N» сверху */
function rowsLim(rows, lim, cols, empty) {
  if (!rows.length) return `<tr><td colspan="${cols}" class="gm-empty">${empty}</td></tr>`;
  const n = Math.min(rows.length, lim ?? rows.length);
  return `${n < rows.length ? `<tr><td colspan="${cols}" class="gm-empty gm-more">${moreRow(rows.length - n)}</td></tr>` : ''}${rows.slice(rows.length - n).join('')}`;
}
/*
 * Мини-CRM на рабочем месте — у менеджера, админа и владельца одинаково, как доска «Заявки»:
 * плитки этапов (нажал — ниже заявки этого этапа), строка воронки за период, «Мои / Все»,
 * карточки (нажал — открылась заявка, у новых — «✋ Беру»): все заявки этапа, список прокручивается.
 * Плитки — что есть сейчас; «заверш.» и «отказ» — за выбранный период (день, неделя, месяц).
 */
const CRM_TILES = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent', 'done', 'lost', 'all'];
const CRM_OPEN = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent'];
const CRM_RU = { new: trRu('новые'), work: trRu('в работе'), b2b: 'B2B', booked: trRu('бронь'), confirmed: trRu('подтв.'), rent: trRu('в аренде'), done: trRu('заверш.'), lost: trRu('отказ'), all: trRu('все') };
const CRM_HEAD = { new: trRu('Новые'), work: trRu('В работе'), b2b: trRu('🏢 B2B — сотрудничество'), booked: trRu('Бронь'), confirmed: trRu('Подтверждены'), rent: trRu('В аренде'), done: trRu('Завершены'), lost: trRu('Отказы'), all: trRu('Все заявки') };
const CRM_SORT = { new: trRu('сначала давние'), work: trRu('сначала зависшие'), b2b: trRu('сначала зависшие'), booked: trRu('ближайшая выдача — сверху'), confirmed: trRu('ближайшая выдача — сверху'),
  rent: trRu('ближайший возврат — сверху'), done: trRu('сначала свежие'), lost: trRu('сначала свежие'), all: '' };
const PER_RU = { day: trRu('За день'), week: trRu('За неделю'), month: trRu('За месяц') };
const CRM = { tile: null, mine: store.get('gm.crm.mine') === '1', shown: '' };
// что сейчас в списке: тот же этап, «Мои/Все» и период — прокрутка списка остаётся на месте при обновлении данных
const crmView = () => `${CRM.tile}|${CRM.mine}|${DESK.period}|${JOB.tile}|${JOB.mine}`;
// «В работе» без движения дольше суток — зависла (красным и сверху); новая ждёт дольше 10 мин — красным
const STALE_MIN = 24 * 60;
const WAIT_MIN = 10;
const CRM_ORDER = Object.fromEntries(CRM_TILES.map((k, i) => [k, i]));
const tms = (d) => { const t = Date.parse(d || ''); return Number.isFinite(t) ? t : Infinity; };
/** День «ГГГГ-ММ-ДД» по Пхукету: дата как есть, время — переводим */
const dayKey = (d) => (!d ? '' : String(d).length <= 10 ? String(d) : bkkDayOf(Date.parse(d)));
function idleStr(min) {
  if (min < 60) return `${min} ${trRu('мин')}`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} ${trRu('ч')}`;
  return `${Math.floor(min / 1440)} ${trRu('дн.')}`;
}
function crmSort(a, b) {
  if (a.stage !== b.stage) return CRM_ORDER[a.stage] - CRM_ORDER[b.stage];
  if (a.stage === 'new') return b.age - a.age;
  if (a.stage === 'work' || a.stage === 'b2b') return b.idle - a.idle;
  if (a.stage === 'booked' || a.stage === 'confirmed') return tms(a.from) - tms(b.from);
  if (a.stage === 'rent') return tms(a.end) - tms(b.end);
  return tms(b.closed) - tms(a.closed);
}
/** Заявки, которые сейчас на плитках: «Мои» (свои и новые) или все; завершённые и отказы — за период */
function crmPool(c) {
  const mine = CRM.mine && c.mineToggle;
  const since = Date.parse(c.since[DESK.period] || c.since.day);
  return c.items.filter((x) => (!mine || x.mine || x.stage === 'new') && (CRM_OPEN.includes(x.stage) || tms(x.closed) >= since));
}
/** Справа в карточке: сколько ждёт, сколько без движения, когда выдача или возврат */
function crmMark(x, c) {
  const bad = (t) => `<span class="gm-crm-m gm-bad">⚠ ${t}</span>`, warn = (t) => `<span class="gm-crm-m gm-warn">${t}</span>`, dim = (t) => `<small class="gm-crm-m">${t}</small>`;
  if (x.stage === 'new') return x.age >= WAIT_MIN ? bad(`${trRu('ждёт')} ${ageStr(x.age)}`) : dim(ageStr(x.age));
  if (x.stage === 'work') return x.idle >= STALE_MIN ? bad(`${idleStr(x.idle)} ${trRu('без движения')}`) : dim(idleStr(x.idle));
  if (x.stage === 'b2b') return dim(idleStr(x.idle));
  if (x.stage === 'booked' || x.stage === 'confirmed') {
    const d = dayKey(x.from);
    if (!d) return '';
    return d < c.today ? bad(`${trRu('выдача была')} ${dmShort(d)}`) : d === c.today ? warn(trRu('выдача сегодня')) : dim(`${trRu('выдача')} ${dmShort(d)}`);
  }
  if (x.stage === 'rent') {
    const d = dayKey(x.end);
    if (!d) return '';
    const late = String(x.end).length > 10 ? Date.parse(x.end) < nowMs() : d < c.today;
    return late ? bad(trRu('возврат просрочен')) : d === c.today ? warn(trRu('возврат сегодня')) : dim(`${trRu('до')} ${dmShort(d)}`);
  }
  if (x.stage === 'done') return dim(`${trRu('вернули')} ${dmShort(dayKey(x.closed))}`);
  return dim(`✖ ${esc(LOST_RU[x.lost] || LOST_RU.other)}`);
}
function crmCard(x, c, tile) {
  const dates = x.from ? ` · ${dmShort(dayKey(x.from))}${x.to ? `–${dmShort(dayKey(x.to))}` : ''}` : '';
  const what = x.q ? `💬 ${trRu('вопрос')}` : esc(x.what || trRu('без модели'));
  const hot = (x.stage === 'new' && x.age >= WAIT_MIN) || (x.stage === 'work' && x.idle >= STALE_MIN);
  const take = x.stage === 'new' && c.canTake ? `<button type="button" class="gm-take" data-gm-take="${x.id}">✋ ${trRu('Беру')}</button>` : '';
  return `<li class="gm-crmc${hot ? ' gm-hotc' : ''}" data-gm-rq="${x.id}">
    <div class="gm-crmc1"><b>№${x.id}</b><small>${esc(CH_SHORT[x.ch] || x.ch || '')}${x.client ? ` · ${esc(x.client)}` : ''}</small>${tile === 'all' ? stagePill(x.stage) : ''}<span class="gm-sp"></span>${crmMark(x, c)}</div>
    <div class="gm-crmc2"><span>${what}${dates}${x.prepaid ? ` · <small>${trRu('предоплата')} ${money(x.prepaid)}</small>` : ''}${x.by ? ` <small>· ${esc(x.by)}</small>` : ''}</span>${take}</div></li>`;
}
/** Карточки этапа: все, список прокручивается (без страниц) */
function crmList(list, c, tile, head = true) {
  const rows = list.map((x) => crmCard(x, c, tile)).join('');
  return `${head ? `<div class="gm-crm-lh"><span>${CRM_HEAD[tile]} · ${list.length}</span><small>${CRM_SORT[tile]}</small></div>` : ''}
    <ul class="gm-list gm-crm-list">${rows || `<li class="gm-empty">${trRu('Заявок на этом этапе нет')}</li>`}</ul>`;
}
function crmPart(c) {
  const pool = crmPool(c);
  const counts = { all: pool.length };
  CRM_TILES.forEach((k) => { if (k !== 'all') counts[k] = 0; });
  pool.forEach((x) => { counts[x.stage] = (counts[x.stage] || 0) + 1; });
  const tile = CRM_TILES.includes(CRM.tile) ? CRM.tile : counts.new ? 'new' : 'work';
  const list = pool.filter((x) => tile === 'all' || x.stage === tile).sort(crmSort);
  const mineOn = CRM.mine && c.mineToggle;
  const fs = (mineOn && c.funnel.mine) || c.funnel.all;
  const f = fs[DESK.period] || fs.day;
  const tiles = CRM_TILES.map((k) => {
    const per = k === 'done' || k === 'lost';
    return `<button type="button" class="gm-crm-t${counts[k] ? ' gm-has' : ''}${k === 'new' && counts.new ? ' gm-hot' : ''}${per ? ' gm-per' : ''}" data-gm-crm-tile="${k}" aria-pressed="${k === tile}"${per ? ` title="${trRu('за выбранный период')}"` : ''}><b>${counts[k]}</b><small>${CRM_RU[k]}</small></button>`;
  }).join('');
  const seg = ['day', 'week', 'month'].map((k) => `<button type="button" data-gm-period="${k}" aria-pressed="${DESK.period === k}">${{ day: trRu('день'), week: trRu('неделя'), month: trRu('месяц') }[k]}</button>`).join('');
  const stat = `<div class="gm-crm-stat" title="${trRu('Накопительно за выбранный период')}">${PER_RU[DESK.period] || PER_RU.day}: ${trRu('пришло')} <b>${f.counts.new}</b> · ${trRu('взяли')} <b>${f.counts.work}</b> · ${trRu('брони')} <b>${f.counts.booked}</b> · ${trRu('выдано')} <b>${f.counts.rent}</b>${f.conv === null ? '' : ` · <b>${f.conv}%</b> ${trRu('в бронь')}`}</div>`;
  // «Мои / Все» — у всех, по умолчанию «Все»; в «смотреть как» «Мои» не нажать (свои у каждого)
  const tog = c.mineToggle || c.mineShow ? `<span class="gm-seg"><button type="button" data-gm-crm-mine="1" aria-pressed="${mineOn}"${c.mineToggle ? '' : ` disabled title="${trRu('В «смотреть как» — у каждого сотрудника свои заявки')}"`}>${trRu('Мои')}</button><button type="button" data-gm-crm-mine="0" aria-pressed="${!mineOn}">${trRu('Все')}</button></span>` : '';
  const bar = `<div class="gm-crm-bar"><h4>${trRu('Заявки')}</h4>${tog}<span class="gm-seg">${seg}</span></div>`;
  // Список заявок занимает всё место до низа панели и прокручивается. Совсем тесно — без строки воронки,
  // без заголовка списка, плитки ниже (fitDesk)
  return part('crm', '', (lim, lvl = 0) => `<div class="gm-crm">${bar}<div class="gm-crm-tiles${lvl >= 3 ? ' gm-tight' : ''}">${tiles}</div>${lvl < 1 ? stat : ''}${crmList(list, c, tile, lvl < 2)}</div>`, { keep: true, bare: true, shrink: 3 });
}
function bossParts(p) {
  const fin = finInfo && finInfo.profit;
  return [
    ...(bossView() ? [
      part('chart', `📈 ${trRu('Прибыль по дням')}${fin ? ` · ${esc(monthRu(fin.month))}` : ''}`, () => (fin ? chartHtml(fin) : `<p class="gm-empty">${trRu('Данных о прибыли пока нет.')}</p>`), { left: true }),
      part('fleet', `🅿️ ${trRu('Парк — как в «Обзоре»')}`, () => fleetTable(), { left: true })
    ] : []),
    crmPart(p.crm),
    // Команда — во вкладке «👥 Команда»; боты — блоком слева
    part('bots', `🤖 ${trRu('ИИ-сотрудники')}`, () => `<p>💬 ${trRu('Пишут ботам сейчас:')} <b>${p.bots.chats}</b><br>⏳ ${trRu('Ждут ответа человека:')} <b>${p.bots.attention}</b><br>✨ ${trRu('Вопросов Наставнику сегодня:')} <b>${p.bots.asked}</b>${robotsMoneyLine()}</p>${robotsTable()}`, { left: true })
  ];
}
function managerParts(p) {
  const done = p.today.filter((x) => x.done).length;
  return [
    crmPart(p.crm),
    // Задачи на сегодня (выдачи и возвраты) и парк — отдельными блоками слева, как у админа
    part('m.today', `📋 ${trRu('Задачи на сегодня')}`, (lim) => ul(p.today.map(planLi), lim, trRu('Выдач и возвратов сегодня нет')),
      { left: true, n: p.today.length, extra: p.today.length ? ` <small>${done} ${trRu('из')} ${p.today.length}</small>` : '' }),
    part('fleet', `🅿️ ${trRu('Парк — как в «Обзоре»')}`, () => fleetTable(), { left: true })
  ];
}

/*
 * Мини-CRM механика — как у менеджера, но по заявкам «🔧 Сервис»: плитки этапов (Новые → Принял →
 * В работе → Запчасти → Готово), «Мои / Все», карточки (нажал — открылась заявка, у новых — «✋ Принял»).
 * Заявки сами ставит портал (ТО, ремонт, подготовка к выдаче) и сотрудники.
 */
const JOB_TILES = ['new', 'accepted', 'work', 'parts', 'done', 'all'];
const JOB_OPEN = ['new', 'accepted', 'work', 'parts'];
const JOB_RU = { new: trRu('новые'), accepted: trRu('принял'), work: trRu('в работе'), parts: trRu('запчасти'), done: trRu('готово'), all: trRu('все') };
const JOB_HEAD = { new: trRu('Новые'), accepted: trRu('Принятые'), work: trRu('В работе'), parts: trRu('Ждут запчасти'), done: trRu('Готово за неделю'), all: trRu('Все заявки') };
const JOB_SORT = { new: trRu('сначала давние'), accepted: trRu('сначала срочные'), work: trRu('сначала срочные'), parts: trRu('сначала давние'), done: trRu('сначала свежие'), all: '' };
const JOB_ICON = { maintenance: '🛢', repair: '🔧', prep: '🧽', task: '🗂', parts: '🛒' };
const JOB_ORDER = Object.fromEntries(JOB_TILES.map((k, i) => [k, i]));
const JOB_PRIO = { urgent: 0, high: 1, normal: 2 };
const JOB = { tile: null, mine: store.get('gm.jobs.mine') === '1' };
// Новая заявка механику ждёт дольше часа — красным
const JOB_WAIT_MIN = 60;
function jobTitle(x) {
  const i = x.info || {};
  if (x.kind === 'maintenance') return i.level === 'due' ? trRu('ТО: пора') : trRu('ТО скоро');
  if (x.kind === 'repair') return i.state === 'in_repair' ? trRu('В ремонте') : trRu('Нужен ремонт');
  if (x.kind === 'prep') return `${trRu('Подготовка к выдаче')} ${dmShort(String(i.pickup || x.due || '').slice(0, 10))}`;
  return x.title || '—';
}
function jobSort(a, b) {
  if (a.stage !== b.stage) return JOB_ORDER[a.stage] - JOB_ORDER[b.stage];
  if (a.stage === 'done' || a.stage === 'lost') return tms(b.closed) - tms(a.closed);
  return (b.overdue - a.overdue) || (JOB_PRIO[a.priority] - JOB_PRIO[b.priority]) || (b.age - a.age);
}
/** «Мои» — мои и новые никому не назначенные; отменённые не показываем */
function jobPool(c) {
  const mine = JOB.mine && c.mineToggle;
  return c.items.filter((x) => x.stage !== 'lost' && (!mine || x.mine || (x.stage === 'new' && !x.by)));
}
function jobMark(x, c) {
  const bad = (t) => `<span class="gm-crm-m gm-bad">⚠ ${t}</span>`, warn = (t) => `<span class="gm-crm-m gm-warn">${t}</span>`, dim = (t) => `<small class="gm-crm-m">${t}</small>`;
  const due = x.due ? String(x.due).slice(0, 10) : '';
  if (x.stage === 'done') return dim(`✓ ${dmShort(x.closed ? bkkDayOf(Date.parse(x.closed)) : '')}`);
  if (x.overdue) return bad(`${trRu('срок был')} ${dmShort(due)}`);
  if (x.stage === 'new') return x.age >= JOB_WAIT_MIN ? bad(`${trRu('ждёт')} ${idleStr(x.age)}`) : dim(idleStr(x.age));
  if (due === c.today) return warn(trRu('срок сегодня'));
  if (x.idle >= STALE_MIN) return bad(`${idleStr(x.idle)} ${trRu('без движения')}`);
  return due ? dim(`${trRu('до')} ${dmShort(due)}`) : dim(idleStr(x.idle));
}
function jobCard(x, c, tile) {
  const hot = x.overdue || (x.stage === 'new' && x.age >= JOB_WAIT_MIN) || x.priority === 'urgent';
  const car = x.plate ? `${esc(x.model || '')}${x.model ? ' · ' : ''}${esc(x.plate)}` : '';
  const take = x.stage === 'new' && c.lead ? `<button type="button" class="gm-take" data-gm-jtake="${x.id}">✋ ${trRu('Принял')}</button>` : '';
  return `<li class="gm-crmc${hot ? ' gm-hotc' : ''}" data-gm-job="${x.id}">
    <div class="gm-crmc1"><b>${JOB_ICON[x.kind] || ''} ${esc(trRu('С-'))}${x.id}</b><small>${car}</small>${tile === 'all' ? `<span class="gm-pill">${esc(JOB_RU[x.stage] || x.stage)}</span>` : ''}<span class="gm-sp"></span>${jobMark(x, c)}</div>
    <div class="gm-crmc2"><span>${x.priority === 'urgent' ? '🔥 ' : x.priority === 'high' ? '❗ ' : ''}${esc(jobTitle(x))}${x.by ? ` <small>· ${esc(x.by)}</small>` : ''}</span>${take}</div></li>`;
}
function jobsPart(c, canOpen) {
  if (!c) return part('jobs', trRu('Заявки сервиса'), `<p class="gm-empty">${trRu('Заявки не загрузились — обновите страницу.')}</p>`, { keep: true });
  const pool = jobPool(c);
  const counts = { all: pool.length };
  JOB_TILES.forEach((k) => { if (k !== 'all') counts[k] = 0; });
  pool.forEach((x) => { counts[x.stage] = (counts[x.stage] || 0) + 1; });
  const tile = JOB_TILES.includes(JOB.tile) ? JOB.tile : counts.new ? 'new' : counts.work ? 'work' : counts.accepted || !counts.parts ? 'accepted' : 'parts';
  const list = pool.filter((x) => tile === 'all' || x.stage === tile).sort(jobSort);
  const mineOn = JOB.mine && c.mineToggle;
  const tiles = JOB_TILES.map((k) => `<button type="button" class="gm-crm-t${counts[k] ? ' gm-has' : ''}${k === 'new' && counts.new ? ' gm-hot' : ''}${k === 'done' ? ' gm-per' : ''}" data-gm-job-tile="${k}" aria-pressed="${k === tile}"${k === 'done' ? ` title="${trRu('за неделю')}"` : ''}><b>${counts[k]}</b><small>${JOB_RU[k]}</small></button>`).join('');
  const late = pool.filter((x) => x.overdue).length;
  const stat = `<div class="gm-crm-stat">${trRu('Открытых:')} <b>${pool.filter((x) => JOB_OPEN.includes(x.stage)).length}</b>${late ? ` · <span class="gm-bad">${trRu('просрочено:')} <b>${late}</b></span>` : ''} · ${trRu('готово за неделю:')} <b>${counts.done}</b></div>`;
  const tog = c.mineToggle ? `<span class="gm-seg"><button type="button" data-gm-job-mine="1" aria-pressed="${mineOn}">${trRu('Мои')}</button><button type="button" data-gm-job-mine="0" aria-pressed="${!mineOn}">${trRu('Все')}</button></span>` : '';
  const open = canOpen ? `<button type="button" class="gm-crm-open" data-gm-jobs-tab title="${trRu('Открыть вкладку «🔧 Сервис»')}">↗</button>` : '';
  const bar = `<div class="gm-crm-bar"><h4>🔧 ${trRu('Заявки сервиса')}</h4>${tog}${open}</div>`;
  const rows = list.map((x) => jobCard(x, c, tile)).join('');
  const listHtml = (head) => `${head ? `<div class="gm-crm-lh"><span>${JOB_HEAD[tile]} · ${list.length}</span><small>${JOB_SORT[tile]}</small></div>` : ''}
    <ul class="gm-list gm-crm-list">${rows || `<li class="gm-empty">${trRu('Заявок на этом этапе нет')}</li>`}</ul>`;
  return part('jobs', '', (lim, lvl = 0) => `<div class="gm-crm">${bar}<div class="gm-crm-tiles gm-jobs${lvl >= 3 ? ' gm-tight' : ''}">${tiles}</div>${lvl < 1 ? stat : ''}${listHtml(lvl < 2)}</div>`, { keep: true, bare: true, shrink: 3 });
}
async function acceptJob(id, btn) {
  if (!portal || !portal.serviceStage) return;
  btn.textContent = '…';
  try {
    await portal.serviceStage(id, 'accepted');
    sound('ding');
  } catch (err) {
    btn.textContent = err.code === 'not_allowed' ? trRu('Уже приняли') : trRu('Не вышло');
  }
  DESK.key = '';
  pollDesk();
}

/* --- Новая заявка — крупной плашкой сверху: менеджеру сразу, админу и владельцу — если 15 мин никто не взял --- */
const ALERT = { seen: null, hidden: new Set() };
const CH_BG = { whatsapp: '#25d366', wa: '#25d366', wabot: '#25d366', telegram: '#2aa3e0', tg: '#2aa3e0', site: '#ff8547', web: '#ff8547', agent: '#6d4bd8', partner: '#6d4bd8' };
function alertList() {
  const p = DESK.data && DESK.data.panel;
  // Механику — новые заявки сервиса (свои и никому не назначенные)
  if (p && p.kind === 'service') {
    const j = p.jobs;
    if (!j || !j.lead) return [];
    return j.items.filter((x) => x.stage === 'new' && (x.mine || !x.by)).sort((a, b) => (b.overdue - a.overdue) || (JOB_PRIO[a.priority] - JOB_PRIO[b.priority]) || (b.age - a.age))
      .map((x) => ({ ...x, id: `j${x.id}`, jobId: x.id }));
  }
  const c = p && (p.kind === 'boss' || p.kind === 'manager') ? p.crm : null;
  if (!c) return [];
  return c.items.filter((x) => x.stage === 'new' && (p.kind === 'manager' || x.age >= c.alertMin)).sort((a, b) => b.age - a.age);
}
function renderAlert() {
  const el = root.querySelector('[data-gm-alert]');
  const list = alertList();
  const ids = list.map((x) => x.id);
  // Звук — когда появилась новая (при первой загрузке — тихо)
  if (ALERT.seen && ids.some((id) => !ALERT.seen.has(id))) { sound('ding'); later(0.35, () => sound('ding')); }
  ALERT.seen = new Set(ids);
  const show = list.filter((x) => !ALERT.hidden.has(x.id));
  if (!show.length) { el.hidden = true; el.innerHTML = ''; return; }
  if (show[0].jobId) { jobAlert(el, show); return; }
  const c = DESK.data.panel.crm, x = show[0], late = x.age >= c.alertMin;
  const dates = x.from ? ` · ${dmShort(dayKey(x.from))}${x.to ? ` – ${dmShort(dayKey(x.to))}` : ''}` : '';
  const what = x.q ? `💬 ${trRu('вопрос клиента')}` : esc(x.what || trRu('без модели'));
  const sub = [esc(CH_SHORT[x.ch] || x.ch || ''), x.client ? esc(x.client) : '', late ? trRu('никто не взял') : trRu('ждёт менеджера'), show.length > 1 ? `${trRu('ещё новых:')} ${show.length - 1}` : ''].filter(Boolean).join(' · ');
  el.classList.toggle('gm-alert--late', late);
  el.innerHTML = `<div class="gm-al-ic" style="background:${CH_BG[x.ch] || '#ff8547'}">${CH_ICON[x.ch] || '📨'}</div>
    <div class="gm-al-tx" data-gm-rq="${x.id}"><div class="gm-al-h">${late ? `⏰ ${trRu('Ждёт')} ${ageStr(x.age)}` : `🔔 ${trRu('Новая заявка')}`} <span>№${x.id}</span></div>
      <div class="gm-al-m">${what}${dates}</div><div class="gm-al-s">${sub}</div></div>
    <div class="gm-al-bt">${c.canTake ? `<button type="button" class="gm-take" data-gm-take="${x.id}">✋ ${trRu('Беру')}</button>` : ''}<button type="button" class="gm-al-open" data-gm-rq="${x.id}">${trRu('Открыть')}</button></div>
    <button type="button" class="gm-al-x" data-gm-alert-x title="${trRu('Скрыть — покажу снова, когда придёт новая')}" aria-label="${trRu('Скрыть')}">✕</button>`;
  el.hidden = false;
}
/** Плашка новой заявки сервиса — механику */
function jobAlert(el, show) {
  const x = show[0], late = x.age >= JOB_WAIT_MIN;
  const car = x.plate ? `${esc(x.model || '')}${x.model ? ' · ' : ''}${esc(x.plate)}` : '';
  const sub = [x.from ? `${trRu('от')} ${esc(x.from)}` : trRu('портал'), x.due ? `${trRu('срок')} ${dmShort(String(x.due).slice(0, 10))}` : '', show.length > 1 ? `${trRu('ещё новых:')} ${show.length - 1}` : ''].filter(Boolean).join(' · ');
  el.classList.toggle('gm-alert--late', late || x.overdue);
  el.innerHTML = `<div class="gm-al-ic" style="background:${DESK_COLOR.service}">${JOB_ICON[x.kind] || '🔧'}</div>
    <div class="gm-al-tx" data-gm-job="${x.jobId}"><div class="gm-al-h">${late ? `⏰ ${trRu('Ждёт')} ${ageStr(x.age)}` : `🔔 ${trRu('Новая заявка механику')}`} <span>${esc(trRu('С-'))}${x.jobId}</span></div>
      <div class="gm-al-m">${x.priority === 'urgent' ? '🔥 ' : x.priority === 'high' ? '❗ ' : ''}${esc(jobTitle(x))}${car ? ` · ${car}` : ''}</div><div class="gm-al-s">${sub}</div></div>
    <div class="gm-al-bt"><button type="button" class="gm-take" data-gm-jtake="${x.jobId}">✋ ${trRu('Принял')}</button><button type="button" class="gm-al-open" data-gm-job="${x.jobId}">${trRu('Открыть')}</button></div>
    <button type="button" class="gm-al-x" data-gm-alert-x title="${trRu('Скрыть — покажу снова, когда придёт новая')}" aria-label="${trRu('Скрыть')}">✕</button>`;
  el.hidden = false;
}
/** Плашка — посередине между блоками слева и панелью справа (не влезает — по центру поверх) */
function placeAlert() {
  const el = root && root.querySelector('[data-gm-alert]');
  if (!el || el.hidden) return;
  el.style.left = ''; el.style.width = ''; el.style.transform = '';
  if (smallHud()) return;
  const sr = stage.getBoundingClientRect();
  const side = root.querySelector('[data-gm-side]');
  const panel = root.querySelector('[data-gm-panel]');
  const l = side && !side.hidden && side.offsetWidth ? side.getBoundingClientRect().right - sr.left + 10 : 10;
  const r = panel && docked() && panel.offsetWidth ? panel.getBoundingClientRect().left - sr.left - 10 : sr.width - 10;
  const w = Math.min(540, r - l);
  if (w < 360) return;
  el.style.left = `${Math.round(l + (r - l - w) / 2)}px`; el.style.width = `${Math.round(w)}px`; el.style.transform = 'none';
}

function financeParts(p) {
  const row = (x) => `<tr><td>${esc(x.title || '')}${x.plates && x.plates.length ? ` <small>${esc(x.plates.join(', '))}</small>` : ''}</td><td>${money(x.sum)}</td></tr>`;
  const st = { ok: trRu('сверено, всё совпало'), diff: trRu('есть расхождения'), no_report: trRu('отчёта бухгалтера за сегодня ещё нет'), parsed: trRu('отчёт получен, сверяю') }[p.status] || p.status;
  const list = (id, title, items, prio) => part(id, title, (lim) => `<table class="gm-rep"><tbody>${rowsLim(items.map(row), lim, 2, trRu('пока нет'))}</tbody></table>`, { n: items.length, prio });
  return [
    part('f.sum', `${trRu('Отчёт дня')} · ${esc(dayRu(p.day))}`, `<table class="gm-rep"><tbody><tr><td>${trRu('Приход')}</td><td>${money(p.totals.income)}</td></tr><tr><td>${trRu('Возвраты')}</td><td>${money(p.totals.returned)}</td></tr><tr><td>${trRu('Расходы')}</td><td>${money(p.totals.expenses)}</td></tr></tbody></table>
      <p class="gm-recon${p.diff ? ' gm-bad' : ''}">${p.diff ? '≠' : '✓'} ${trRu('Сверка с порталом:')} ${esc(st)}${p.diff ? ` · ${trRu('строк с разницей:')} ${p.diff}` : ''}</p>`,
    { keep: true, extra: ` <small>${trRu('заполняется сам из портала')}</small>` }),
    list('f.in', trRu('Приход'), p.income, 2),
    list('f.ret', trRu('Возвраты'), p.returned, 1),
    list('f.exp', trRu('Расходы'), p.expenses, 1)
  ];
}
function serviceParts(p) {
  const rep = p.repairs.map((r) => `<li class="gm-li" data-gm-plate="${esc(r.plate)}">${r.needs ? '⚠' : '🔧'} <b>${esc(carStr(r))}</b> ${r.needs ? `<span class="gm-pill gm-warn">${trRu('нужен ремонт')}</span>` : `<span class="gm-pill gm-service">${trRu('в ремонте')}</span>`}${r.since ? ` <small>${trRu('с')} ${dmShort(bkkDayOf(Date.parse(r.since)))}</small>` : ''}</li>`);
  const to = p.maintenance.map((m) => `<li class="gm-li" data-gm-plate="${esc(m.plate)}">🛠 ${esc(carStr(m))} · <small>${m.kmLeft !== null ? (m.kmLeft <= 0 ? trRu('пора') : `${trRu('через')} ${m.kmLeft} ${trRu('км')}`) : ''}${m.date ? ` ${dmShort(m.date)}` : ''}</small></li>`);
  return [
    // Заявки сервиса — мини-CRM справа; техника в сервисе, ТО и возвраты — блоками слева
    jobsPart(p.jobs, p.canOpen),
    part('s.rep', `🔧 ${trRu('Техника в сервисе')}`, (lim) => ul(rep, lim, trRu('Всё на ходу')), { left: true, n: rep.length }),
    part('s.to', `🛢 ${trRu('Скоро ТО')}`, (lim) => ul(to, lim, trRu('Ближайших ТО нет (или не внесён пробег)')), { left: true, n: to.length, prio: 1 }),
    part('s.ret', `↩️ ${trRu('Возвраты сегодня — осмотр')}`, (lim) => ul(p.returns.map(planLi), lim, trRu('Возвратов сегодня нет')), { left: true, n: p.returns.length }),
    part('s.note', '', `<p class="gm-note2">${trRu('Деньги компании и клиентские заявки этой роли не видны.')}</p>`, { note: true, bare: true })
  ];
}
function deliveryParts(p) {
  const done = p.route.filter((x) => x.done).length;
  return [part('d.route', trRu('Маршрут дня'), (lim) => ul(p.route.map(planLi), lim, trRu('Выдач и возвратов сегодня нет')), { keep: true, n: p.route.length, extra: ` <small>${done} ${trRu('из')} ${p.route.length}</small>` })];
}
function marketingParts(p) {
  const rows = p.sources.map((s) => `<tr><td>${esc(s.name)}</td><td>${s.leads} → ${s.booked}</td><td>${s.cost && s.leads ? money(Math.round(s.cost / s.leads)) : '—'}</td></tr>`);
  return [
    part('mk.src', trRu('Источники · неделя'), (lim) => `<table class="gm-fleet"><thead><tr><th></th><th>${trRu('заявки → брони')}</th><th>${trRu('заявка стоит')}</th></tr></thead><tbody>${rows.length ? rows.slice(0, lim).join('') + (lim < rows.length ? `<tr><td colspan="3" class="gm-empty gm-more">${moreRow(rows.length - lim)}</td></tr>` : '') : `<tr><td colspan="3" class="gm-empty">${trRu('Заявок за неделю нет')}</td></tr>`}</tbody></table>`, { keep: true, n: rows.length }),
    part('mk.asks', trRu('Что спрашивают чаще'), (lim) => ul(p.asks.map((a) => `<li class="gm-li">${esc(a.what)} · <b>${a.n}</b></li>`), lim, '—'), { n: p.asks.length }),
    part('mk.note', '', `<p class="gm-note2">${trRu('Потеряли «дорого» за неделю:')} ${p.lostExpensive}. ${trRu('Деньги компании и касса этой роли не видны.')}</p>`, { note: true, bare: true })
  ];
}
function agentParts(p) {
  const cl = p.clients.map((c) => `<li class="gm-li"><b>${esc(c.name || '—')}</b> · ${esc(c.what || '')} ${stagePill(c.stage === 'rental' ? 'rent' : c.stage === 'taken' ? 'work' : c.stage)}${c.earned ? ` <b class="gm-plus">+${money(c.earned)}</b>` : ''}${c.waiting ? ` <small>${trRu('ждёт')} ${money(c.waiting)}</small>` : ''}</li>`);
  return [
    part('a.inc', `${trRu('Мой доход')} · ${esc(monthRu(bkkToday().slice(0, 7)))}`, `<div class="gm-hero"><b>${money(p.income)}</b>${bars(p.byMonth, '#d6453d')}</div>
      <p>${trRu('Аренд в этом месяце:')} <b>${p.rentals}</b> · ${trRu('ждёт начисления:')} <b>${money(p.pending)}</b> · ${trRu('к выплате:')} <b>${money(p.balance)}</b></p>`, { keep: true }),
    part('a.cl', trRu('Мои клиенты'), (lim) => ul(cl, lim, trRu('Клиентов пока нет — поделитесь ссылкой из кабинета')), { n: cl.length }),
    part('a.note', '', `<p class="gm-note2">${trRu('Переходов по вашей ссылке за 30 дней:')} ${p.visits}. ${trRu('Служебная зона (сотрудники, сейфы, касса) агенту не видна.')}</p>`, { note: true, bare: true })
  ];
}
function investorParts(p) {
  const st = (s) => `<span class="gm-pill gm-${s}">${esc(STATUS_RU[s] || s)}</span>`;
  const cars = p.cars.map((c) => `<li class="gm-li" data-gm-plate="${esc(c.plate)}"><b>${esc(carStr(c))}</b> ${st(c.status)}<br><small>${trRu('аренда')} ${money(c.revenue)} · ${trRu('ваша доля')} <b class="gm-plus">${money(c.amount)}</b>${c.until && c.status === 'rent' ? ` · ${trRu('до')} ${dmShort(c.until)}` : ''}</small></li>`);
  return [
    part('i.inc', `${trRu('Мой доход')} · ${esc(monthRu(bkkToday().slice(0, 7)))}`, `<div class="gm-hero"><b>${money(p.expected)}</b>${bars(p.byMonth, '#3ccf6e')}</div><p>${trRu('По расчёту за прошлые месяцы:')} <b>${money(p.balance)}</b></p>`, { keep: true }),
    part('i.cars', trRu('Мои машины'), (lim) => ul(cars, lim, '—'), { n: cars.length }),
    part('i.note', '', `<p class="gm-note2">${trRu('Видны только ваши машины — остальное в тени.')}</p>`, { note: true, bare: true })
  ];
}
function deskParts() {
  const d = DESK.data;
  if (!d) return [part('load', '', `<p class="gm-note2">${esc(DESK.error || trRu('загружаю…'))}</p>`, { keep: true, bare: true })];
  const p = d.panel;
  if (p.kind === 'viewer') return [part('viewer', trRu('Просмотр'), `<p>${trRu('Вы видите мир компании: технику, стоянки, офис. Рабочее место появится, когда админ укажет вашу роль в «Доступах».')}</p>`, { keep: true })];
  if (p.kind === 'guest') {
    return [part('guest', trRu('Парк'), `<p>${trRu('Всего техники:')} <b>${p.total}</b> · ${trRu('свободно:')} <b class="gm-plus">${p.free}</b> · ${trRu('занято:')} <b>${p.total - p.free}</b></p>
      <p class="gm-note2">${trRu('Гостевой просмотр: карта, техника и команда. Нажмите на машину — модель, номер и свободна ли она.')}</p>`, { keep: true })];
  }
  const make = { boss: bossParts, manager: managerParts, finance: financeParts, service: serviceParts, delivery: deliveryParts, marketing: marketingParts, agent: agentParts, investor: investorParts }[p.kind];
  return make ? make(p) : [];
}
const isLeft = (p) => Boolean(p.left) || FIT.left.has(p.id);
const onRight = (p) => !isLeft(p) && !FIT.drop.has(p.id);
const smallHud = () => cssW < 760 || cssH < 520;
function partHtml(p, side = false) {
  const body = p.body(limOf(p), FIT.lvl[p.id] || 0);
  if (side) return `<div class="gm-box gm-sblock">${fold(p.id, p.title, body, p.extra || '', smallHud())}</div>`;
  if (p.bare) return body;
  return p.fold ? fold(p.id, p.title, body, p.extra || '') : sec(p.title, body, p.extra || '');
}
/** Панель справа видна всё время (на телефоне — отдельным окном по 🧰: там можно листать) */
function docked() { const t = root && root.querySelector('.gm-ptoggle'); return !t || getComputedStyle(t).display === 'none'; }
const overflows = (box) => box.scrollHeight > box.clientHeight + 1;
function paintDesk() {
  const box = root.querySelector('[data-gm-desk]');
  // мини-CRM: список заявок прокручивается; при обновлении — там же, где был (сменили этап или период — сверху)
  const was = box.querySelector('.gm-crm-list');
  const top = was && CRM.shown === crmView() ? was.scrollTop : 0;
  box.innerHTML = DESK.parts.filter(onRight).map((p) => partHtml(p)).join('');
  CRM.shown = crmView();
  const list = box.querySelector('.gm-crm-list');
  box.classList.toggle('gm-desk--crm', Boolean(list));
  if (list && top) list.scrollTop = top;
}
/** Рабочее место без прокрутки: подсказки — прочь, разделы — влево, длинные списки — короче */
function fitDesk() {
  const box = root.querySelector('[data-gm-desk]');
  if (box.hidden || !docked()) return;
  for (let i = 0; i < 80 && overflows(box); i++) {
    const right = DESK.parts.filter(onRight);
    const note = right.filter((p) => p.note).pop();
    if (note) { FIT.drop.add(note.id); paintDesk(); continue; }
    const movable = right.filter((p) => !p.keep);
    if (movable.length) {
      FIT.left.add(movable.reduce((a, b) => ((b.prio || 0) <= (a.prio || 0) ? b : a)).id);
      paintDesk(); continue;
    }
    const longest = right.filter((p) => limOf(p) > 1).sort((a, b) => limOf(b) - limOf(a))[0];
    // Список уже короткий (2 строки) — сначала убираем второстепенное в разделе (shrink — сколько ступеней)
    const shrink = right.find((p) => p.shrink && (FIT.lvl[p.id] || 0) < p.shrink && (!longest || limOf(longest) <= 2));
    if (shrink) { FIT.lvl[shrink.id] = (FIT.lvl[shrink.id] || 0) + 1; paintDesk(); continue; }
    if (!longest) break;
    FIT.lim[longest.id] = limOf(longest) - 1;
    paintDesk();
  }
}

/* --- приборы внизу и кнопки действий --- */
function dial(pct, label, sub, color = '#ff8547') {
  const v = clamp(Number(pct) || 0, 0, 100);
  const a = Math.PI * (1 - v / 100);
  const x = 30 + 24 * Math.cos(a), y = 32 - 24 * Math.sin(a);
  return `<div class="gm-g gm-g--dial"><svg viewBox="0 0 60 36" width="60" height="36" aria-hidden="true"><path d="M6 32 A24 24 0 0 1 54 32" fill="none" stroke="rgba(255,255,255,.15)" stroke-width="5" stroke-linecap="round"/>
    <path d="M6 32 A24 24 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round"/><line x1="30" y1="32" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#f4efe4" stroke-width="1.5"/></svg>
    <span><b>${esc(String(pct === null || pct === undefined ? '—' : `${pct}%`))}</b><small>${esc(label)}</small>${sub ? `<small>${esc(sub)}</small>` : ''}</span></div>`;
}
const num = (label, value, sub, cls = '', title = '') => `<div class="gm-g"${title ? ` title="${esc(title)}"` : ''}><small>${esc(label)}</small><b class="${cls}">${esc(value)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
/** «Прибыль за месяц»: второй строкой выручка, при наведении — выручка − расходы = прибыль */
function profitMonthHtml(g) {
  const parts = [];
  if (g.rev !== undefined && g.rev !== null) parts.push(`${trRu('выручка')} ${money(g.rev)}`);
  if (g.today !== undefined) parts.push(`${trRu('сегодня')} ${signedMoney(g.today)}`);
  const title = g.rev !== undefined && g.rev !== null && g.exp !== undefined && g.exp !== null
    ? `${trRu('Выручка')} ${money(g.rev)} − ${trRu('расходы')} ${money(g.exp)}${invShare(g.inv)} = ${trRu('прибыль')} ${money(g.v)}` : '';
  return num(trRu('Прибыль за месяц'), signedMoney(g.v), parts.join(' · '), g.v < 0 ? 'gm-neg' : 'gm-pos', title);
}
const moneyOr = (v) => (v === null || v === undefined ? '—' : money(v));
function gaugeHtml(g) {
  switch (g.k) {
    case 'occupancy': return dial(g.v, trRu('парк занят'), `${g.n} ${trRu('из')} ${g.of}`);
    case 'busy': return dial(g.v, trRu('мои машины заняты'), `${g.n} ${trRu('из')} ${g.of}`, '#3ccf6e');
    case 'onLine': return dial(g.of ? Math.round((g.v / g.of) * 100) : 0, trRu('на ходу'), `${g.v} ${trRu('из')} ${g.of}`, '#3ccf6e');
    case 'route': return dial(g.of ? Math.round((g.v / g.of) * 100) : 0, trRu('выдачи и возвраты'), `${g.v} ${trRu('из')} ${g.of}`, '#17a2a2');
    case 'conv': return dial(g.v, trRu('из заявки в бронь'), '', '#ff8547');
    case 'revenueToday': return num(trRu('Выручка сегодня'), money(g.v));
    case 'profitMonth': return profitMonthHtml(g);
    case 'profitToday': return num(trRu('Прибыль сегодня'), signedMoney(g.v), '', g.v < 0 ? 'gm-neg' : 'gm-pos');
    case 'safeOp': return num(trRu('Сейф 1 · касса'), money(g.v));
    case 'safeDep': return num(trRu('Сейф 2 · залоги'), money(g.v));
    case 'lamps': return `<div class="gm-g gm-g--lamps"><span class="gm-l${g.errors ? ' gm-l--bad' : ''}"><i></i>${trRu('ошибки')} ${g.errors}</span><span class="gm-l${g.overdue ? ' gm-l--bad' : ''}"><i></i>${trRu('просрочено')} ${g.overdue}</span>${g.botsOk === undefined ? '' : g.botsOk ? `<span class="gm-l gm-l--ok"><i></i>${trRu('боты работают')}</span>` : `<span class="gm-l gm-l--bad"><i></i>${trRu('боты: сбой')}</span>`}</div>`;
    case 'answer': return num(trRu('Ответ клиенту'), g.v === null ? '—' : ageStr(g.v), trRu('цель — до 10 мин'), g.v !== null && g.v > 10 ? 'gm-neg' : 'gm-pos');
    case 'bookedToday': return num(trRu('Брони и аренды сегодня'), `${g.v} · ${g.rent ?? 0}`, `${trRu('брони')} ${g.v} · ${trRu('аренды')} ${g.rent ?? 0}`);
    case 'free': return num(trRu('Свободно сейчас'), `${g.car + g.scooter + g.moto}`, `🚗 ${g.car} · 🛵 ${g.scooter} · 🏍 ${g.moto}`);
    case 'ahead': return aheadHtml(g);
    case 'inRepair': return num(trRu('В ремонте'), `${g.v}`);
    case 'needsRepair': return num(trRu('Нужен ремонт'), `${g.v}`, '', g.v ? 'gm-neg' : '');
    case 'serviceSoon': return num(trRu('Скоро ТО'), `${g.v}`);
    case 'wallet': return num(trRu('Деньги на руках'), moneyOr(g.v), g.dep ? `${trRu('и залоги')} ${money(g.dep)}` : g.v ? trRu('сдать в кассу') : '');
    case 'leadsToday': return num(trRu('Заявок сегодня'), `${g.v}`);
    case 'costPerBooking': return num(trRu('Бронь стоит'), moneyOr(g.v));
    case 'today': return num(trRu('Сегодня заработал'), `+${money(g.v)}`, '', 'gm-pos');
    case 'percent': return num(trRu('Моя ставка'), g.v === null || g.v === undefined ? '—' : `${g.v}%`);
    case 'income': return num(trRu('Доход за месяц'), money(g.v), '', 'gm-pos');
    case 'balance': return num(deskRole() === 'investor' ? trRu('За прошлые месяцы') : trRu('К выплате'), money(g.v));
    default: return '';
  }
}
/* План на завтра и послезавтра (выдачи и возвраты, как «ближайшие 48 ч» в «Обзоре»): нажал строку — карточка брони или аренды */
const AHEAD_RU = [trRu('Завтра'), trRu('Послезавтра')];
const wdOf = (day) => WD[new Date(`${day}T00:00:00Z`).getUTCDay()];
// В узком блоке — модель без марки («Click 160» вместо «Honda Click 160»); полное название — в подсказке и в списке
const shortModel = (m) => { const w = String(m || '').trim().split(/\s+/); return w.length > 1 ? w.slice(1).join(' ') : w[0] || ''; };
const aheadLine = (x, short = false) => `<time>${x.allDay ? trRu('день') : hhmm(x.at)}</time>${x.kind === 'pickup' ? '🔑' : '↩️'} <span>${esc((short ? shortModel(x.model) : x.model) || x.plate || '')}${x.client ? ` <small>· ${esc(x.client)}</small>` : ''}</span>`;
/** Выдачи и возвраты в одно время — одной группой (порядок — по времени): [{ key, idx: [номера строк] }] */
function aheadGroups(items) {
  const out = [];
  items.forEach((x, i) => {
    const key = `${x.kind}|${x.allDay ? 'day' : hhmm(x.at)}`;
    const g = out.find((y) => y.key === key);
    if (g) g.idx.push(i); else out.push({ key, idx: [i] });
  });
  return out;
}
/** Итог дня в заголовке: «🔑 3 ↩ 7» */
function aheadTotals(items) {
  const n = (k) => items.filter((x) => x.kind === k).length;
  return items.length ? `<span class="gm-ah-tot" title="${esc(`${trRu('выдач')} ${n('pickup')} · ${trRu('возвратов')} ${n('return')}`)}">🔑 ${n('pickup')} ↩ ${n('return')}</span>` : '';
}
function aheadHtml(g) {
  const col = (d, di) => {
    // Одно время — одна строка: первая машина (нажать — её карточка) и «+4 ▾» — остальные этого времени
    const groups = aheadGroups(d.items);
    const show = groups.length > 3 ? groups.slice(0, 2) : groups;
    const rows = show.map((gr) => {
      const i = gr.idx[0], x = d.items[i];
      return `<div class="gm-ah-r"><button type="button" class="gm-ah-i" data-gm-ahead="${di}:${i}" title="${esc(`${x.kind === 'pickup' ? trRu('выдача') : trRu('возврат')} · ${carStr(x)}${x.client ? ` · ${x.client}` : ''}`)}">${aheadLine(x, true)}</button>${gr.idx.length > 1
        ? `<button type="button" class="gm-ah-plus" data-gm-open="aheadg" data-gm-ahk="${di}|${esc(gr.key)}" aria-haspopup="true">+${gr.idx.length - 1} ▾</button>` : ''}</div>`;
    }).join('');
    const rest = groups.slice(show.length).reduce((s2, gr) => s2 + gr.idx.length, 0);
    const more = rest ? `<button type="button" class="gm-ah-more" data-gm-open="ahead">${trRu('и ещё')} ${rest} ▾</button>` : '';
    // Итог дня сразу за «Завтра» — при нехватке места обрезается дата, а не итог.
    // Узкий блок: «Послезавтра» — только заголовок и «🔑 0 ↩ 1 ▾» (весь план — списком), место — «Завтра» (CSS)
    return `<div class="gm-ah-col"><small><b>${AHEAD_RU[di]}</b> ${aheadTotals(d.items)}<span class="gm-ah-date"> · ${esc(wdOf(d.day))} ${dmShort(d.day)}</span></small>${rows || `<span class="gm-ah-none">${trRu('выдач и возвратов нет')}</span>`}${more}${di
      ? `<button type="button" class="gm-ah-sum" data-gm-open="ahead" aria-haspopup="true">${esc(wdOf(d.day))} ${dmShort(d.day)}<br>${d.items.length ? `🔑 ${d.items.filter((x) => x.kind === 'pickup').length} ↩ ${d.items.filter((x) => x.kind === 'return').length}` : '—'} ▾</button>` : ''}</div>`;
  };
  return `<div class="gm-g gm-g--ahead" aria-label="${trRu('План на 2 дня')}">${g.days.map(col).join('')}</div>`;
}
const aheadItem = (key) => {
  const [di, i] = String(key).split(':').map(Number);
  const g = DESK.data && DESK.data.gauges.find((x) => x.k === 'ahead');
  return (g && g.days[di] && g.days[di].items[i]) || null;
};
// Кнопки рабочего места: [ключ, подпись, что сделать]; показываем только то, что можно этому сотруднику
const tabAct = (tab, icon, label) => ({ id: `tab:${tab}`, icon, label, ok: () => portal && portal.hasTab(tab), run: () => portal.setTab(tab) });
const opAct = (kind, icon, label) => ({ id: `op:${kind}`, icon, label, ok: () => portal && portal.mayOp(kind), run: () => (kind === 'issue' ? portal.newContract() : portal.openOp(kind)) });
const ACTIONS = {
  boss: [{ id: 'task', icon: '📝', label: trRu('Поставить задачу'), big: true, ok: () => mayGiveTask(), run: () => giveTask(null) }, tabAct('finance', '💰', trRu('Финансы')), tabAct('requests', '📨', trRu('Заявки')), tabAct('overview', '🧭', trRu('Обзор')),
    { id: 'log', icon: '📜', label: trRu('Журнал игры'), ok: () => scope.full, run: () => openLog() }, tabAct('access', '🔐', trRu('Доступы')), tabAct('settings', '⚙️', trRu('Настройки'))],
  manager: [opAct('booking', '📅', trRu('Новая бронь')), opAct('issue', '🔑', trRu('Выдать')), opAct('return', '↩️', trRu('Принять возврат')), opAct('extend', '⏩', trRu('Продлить')),
    tabAct('requests', '📨', trRu('Заявки')), tabAct('fleet', '🅿️', trRu('Свободная техника'))],
  finance: [opAct('income', '➕', trRu('Приход')), opAct('expense', '➖', trRu('Расход')), opAct('deposit_refund', '🔒', trRu('Вернуть залог')), opAct('payout', '💸', trRu('Выплата')),
    tabAct('finance', '📒', trRu('Журнал денег'))],
  service: [tabAct('service', '🛠', trRu('Заявки сервиса')), opAct('service', '🔧', trRu('Ремонт и ТО')), opAct('expense', '🧾', trRu('Расход на ремонт')), tabAct('fleet', '🅿️', trRu('Парк'))],
  delivery: [opAct('issue', '🔑', trRu('Выдал клиенту')), opAct('return', '↩️', trRu('Забрал технику')), opAct('income', '💵', trRu('Получил деньги')), tabAct('docs', '📄', trRu('Документы'))],
  marketing: [tabAct('marketing', '📣', trRu('Маркетинг')), opAct('expense', '🧾', trRu('Расход на рекламу')), tabAct('price', '🏷', trRu('Цены'))],
  agent: [tabAct('cabinet', '🤝', trRu('Кабинет агента'))],
  investor: [tabAct('invest', '📈', trRu('Кабинет инвестора'))],
  guest: [tabAct('fleet', '🅿️', trRu('Парк')), tabAct('calendar', '🗓', trRu('Календарь')), tabAct('price', '🏷', trRu('Цены'))],
  viewer: [tabAct('overview', '🧭', trRu('Обзор')), tabAct('requests', '📨', trRu('Заявки'))]
};
const actionsFor = (role) => (ACTIONS[role === 'owner' || role === 'admin' ? 'boss' : role] || []).filter((a) => { try { return a.ok(); } catch (e) { return false; } });
function dashHtml() {
  const d = DESK.data;
  if (!d) return '';
  const acts = actionsFor(d.role).map((a) => `<button type="button" class="gm-act${a.big ? ' gm-act--big' : ''}" data-gm-do="${esc(a.id)}"><span>${a.icon}</span>${esc(a.label)}</button>`).join('');
  // «☰ Ещё ▾» — кнопки, которые не влезли в строку (fitHud)
  return `<div class="gm-gauges">${d.gauges.map(gaugeHtml).join('')}</div><div class="gm-acts">${acts}<button type="button" class="gm-act gm-more" data-gm-open="more" aria-haspopup="true" hidden>☰ ${trRu('Ещё')} ▾</button></div>`;
}

/* ---------- расстановка блоков (компьютер): своя у сотрудника, стандарт роли — от админа и владельца ----------
 * Кнопка ✥ — режим расстановки: блоки тянут мышью, угол ◢ — размер, края прилипают к краям игры и к соседям.
 * Раскладка { W, H, b: { блок: [x, y, w, h] } } — в точках при экране W×H; на другом экране каждая сторона
 * блока держится за ближний край игры (панель от верха до низа так и останется на всю высоту).
 * Своя раскладка — для роли, которую смотрю; нет своей — стандарт роли; нет и его — обычная. На телефоне — обычная. */
const LAY_BLOCKS = ['top', 'inbox', 'panel', 'side', 'dash'];
const LAY_SEL = { top: '.gm-top', inbox: '[data-gm-inbox]', panel: '[data-gm-panel]', side: '[data-gm-side]', dash: '[data-gm-dash]' };
const LAY_RESIZE = { top: '', inbox: 'x', panel: 'xy', side: 'xy', dash: 'x' };
const LAY_MIN = { top: [120, 30], inbox: [200, 36], panel: [260, 220], side: [240, 120], dash: [320, 60] };
const LAY_TITLE = { top: trRu('Часы и кнопки'), inbox: trRu('Входящие'), panel: trRu('Рабочее место'), side: trRu('Блоки слева'), dash: trRu('Приборы и кнопки') };
const LAY_PROPS = ['left', 'right', 'top', 'bottom', 'width', 'height', 'maxHeight'];
const LAY = { edit: false, draft: null, drag: null, busy: false };
const LAY_2COL = 660; // блоки слева шире — в две колонки

const layOn = () => Boolean(root) && !smallHud() && docked();
const laySaved = () => { const l = DESK.data && DESK.data.layout; return l ? l.mine || l.role || null : null; };
const layCurrent = () => (LAY.edit ? LAY.draft : laySaved());
const isFree = () => Boolean(root) && root.classList.contains('gm-free');
const layEl = (id) => root.querySelector(LAY_SEL[id]);
const layShown = (el) => Boolean(el) && el.offsetParent !== null && el.offsetWidth > 0 && el.offsetHeight > 0;

/** Где стоит блок на этом экране: стороны — от ближнего края игры (как было при сохранении) */
function layPlace(l, id) {
  const [x, y, w, h] = l.b[id];
  const map = (a, S, S2) => (a <= S / 2 ? a : S2 - (S - a));
  const [mw, mh] = LAY_MIN[id];
  const out = {};
  let x1 = map(x, l.W, cssW), x2 = map(x + w, l.W, cssW), y1 = map(y, l.H, cssH), y2 = map(y + h, l.H, cssH);
  if (LAY_RESIZE[id].includes('x')) {
    const ww = clamp(x2 - x1, mw, Math.max(mw, cssW - 8));
    x1 = clamp(x1, 4, Math.max(4, cssW - ww - 4));
    Object.assign(out, { left: x1, width: ww });
  } else if (x + w / 2 <= l.W / 2) out.left = clamp(x1, 4, Math.max(4, cssW - mw));
  else out.right = clamp(cssW - x2, 4, Math.max(4, cssW - mw));
  if (LAY_RESIZE[id].includes('y')) {
    const hh = clamp(y2 - y1, mh, Math.max(mh, cssH - 8));
    y1 = clamp(y1, 4, Math.max(4, cssH - hh - 4));
    out.top = y1;
    // Блоки слева — по содержимому, но не выше заданного; в режиме расстановки — вся отведённая высота
    // Широкие (две колонки) — высота нужна точная, иначе колонки не разложатся
    if (id === 'side') { out.maxHeight = hh; if (LAY.edit || out.width >= LAY_2COL) out.height = hh; } else out.height = hh;
  } else if (y + h / 2 <= l.H / 2) out.top = clamp(y1, 4, Math.max(4, cssH - mh));
  else out.bottom = clamp(cssH - y2, 4, Math.max(4, cssH - mh));
  return out;
}
/** Блока нет в раскладке (старая раскладка) — часы и «Входящие» на обычных местах */
function layFallback(id) {
  if (id === 'top') return { left: 10, top: 10 };
  if (id === 'inbox') return { left: 10, top: 56, width: Math.max(200, cssW - 360) };
  return null;
}
function applyLayout() {
  if (!root) return;
  const on = layOn();
  if (!on && LAY.edit) layExit();
  const l = on ? layCurrent() : null;
  root.classList.toggle('gm-free', Boolean(l));
  root.classList.toggle('gm-laying', LAY.edit);
  for (const id of LAY_BLOCKS) {
    const el = layEl(id);
    if (!el) continue;
    const pos = l ? (l.b[id] ? layPlace(l, id) : layFallback(id)) : null;
    for (const k of LAY_PROPS) el.style[k] = pos ? (pos[k] !== undefined ? `${Math.round(pos[k])}px` : k === 'maxHeight' ? 'none' : 'auto') : '';
  }
  const btn = root.querySelector('[data-gm-act="layout"]');
  if (btn) { btn.hidden = !on || isGuestView(); btn.setAttribute('aria-pressed', String(LAY.edit)); }
  if (LAY.edit) paintGrabs();
}

/** Где блоки стоят сейчас (точки игры); скрытый блок — по раскладке или на обычном месте */
function layMeasure() {
  const sr = stage.getBoundingClientRect();
  const headh = parseFloat(stage.style.getPropertyValue('--gm-headh')) || 112;
  const dashh = parseFloat(stage.style.getPropertyValue('--gm-dashh')) || 116;
  const prev = LAY.draft || laySaved();
  const b = {};
  for (const id of LAY_BLOCKS) {
    const el = layEl(id);
    if (layShown(el)) {
      const r = el.getBoundingClientRect();
      let h = r.height;
      // Блоки слева: место под них — до приборов (обычная расстановка) или сколько отвели
      if (id === 'side') h = Math.max(h, isFree() ? parseFloat(el.style.maxHeight) || 0 : cssH - (r.top - sr.top) - dashh);
      b[id] = [r.left - sr.left, r.top - sr.top, r.width, h].map((v) => Math.max(0, Math.round(v)));
    } else if (prev && prev.b[id]) {
      const p = layPlace(prev, id);
      b[id] = [p.left ?? 10, p.top ?? 10, p.width ?? LAY_MIN[id][0], p.height ?? p.maxHeight ?? LAY_MIN[id][1]].map((v) => Math.max(0, Math.round(v)));
    } else {
      const def = {
        top: [10, 10, 400, 38], inbox: [10, 56, Math.max(200, cssW - 360), 44], panel: [cssW - 330, 10, 320, cssH - 10 - dashh],
        side: [10, headh, 330, Math.max(120, cssH - headh - dashh)], dash: [10, cssH - 102, Math.max(320, cssW - 102), 92]
      }[id];
      b[id] = def.map((v) => Math.max(0, Math.round(v)));
    }
  }
  return { W: Math.round(cssW), H: Math.round(cssH), b };
}

/** Рамки поверх блоков в режиме расстановки: за рамку тянут, за угол ◢ — размер */
function paintGrabs() {
  const layer = root.querySelector('[data-gm-laylayer]');
  if (!layer) return;
  if (!layer.childElementCount) {
    layer.innerHTML = LAY_BLOCKS.map((id) => `<div class="gm-grab" data-gm-grab="${id}"><span>⠿ ${esc(LAY_TITLE[id])}</span>${LAY_RESIZE[id] ? `<i data-gm-size="${id}" title="${esc(trRu('Потяните — размер'))}"></i>` : ''}</div>`).join('');
  }
  const sr = stage.getBoundingClientRect();
  for (const g of layer.children) {
    const id = g.dataset.gmGrab;
    const el = layEl(id);
    let box;
    if (layShown(el)) { const r = el.getBoundingClientRect(); box = [r.left - sr.left, r.top - sr.top, r.width, r.height]; }
    else box = LAY.draft && LAY.draft.b[id] ? LAY.draft.b[id] : [10, 10, 200, 60];
    g.classList.toggle('gm-grab--empty', !layShown(el));
    Object.assign(g.style, { left: `${Math.round(box[0])}px`, top: `${Math.round(box[1])}px`, width: `${Math.round(Math.max(box[2], 60))}px`, height: `${Math.round(Math.max(box[3], 30))}px` });
  }
}
function paintLayBar() {
  const bar = root.querySelector('[data-gm-laybar]');
  if (!bar) return;
  bar.hidden = !LAY.edit;
  if (!LAY.edit) return;
  const d = DESK.data || {};
  const roleName = ROLE_RU[d.role] || (d.role === 'agent' ? trRu('агент') : d.role === 'investor' ? trRu('инвестор') : d.role || '');
  const hasRole = Boolean(d.layout && d.layout.role);
  bar.innerHTML = `<b>✥ ${trRu('Расстановка блоков')}</b><span>${trRu('Тяните блок мышью, угол ◢ — размер. Блоки прилипают к краям и друг к другу.')}</span>
    <div class="gm-laybar__b">
      <button type="button" class="gm-act gm-act--big" data-gm-lay="done" ${LAY.busy ? 'disabled' : ''}>✓ ${trRu('Готово')}</button>
      <button type="button" class="gm-act" data-gm-lay="reset" ${LAY.busy ? 'disabled' : ''}>↺ ${trRu('Как было')}</button>
      ${d.boss ? `<button type="button" class="gm-act" data-gm-lay="role" ${LAY.busy ? 'disabled' : ''} title="${esc(trRu('Эту расстановку увидят все с этой ролью, пока не расставят по-своему'))}">💾 ${trRu('Стандарт для роли')} «${esc(roleName)}»</button>` : ''}
      ${d.boss && hasRole ? `<button type="button" class="gm-act" data-gm-lay="unrole" ${LAY.busy ? 'disabled' : ''}>🗑 ${trRu('Убрать стандарт роли')}</button>` : ''}
      <button type="button" class="gm-act" data-gm-lay="cancel" ${LAY.busy ? 'disabled' : ''}>${trRu('Отмена')}</button>
    </div>`;
}
function layEnter() {
  if (!layOn() || LAY.edit) return;
  LAY.draft = layMeasure();
  LAY.edit = true;
  closeMenu();
  applyLayout();
  // Высота блоков слева в режиме расстановки — вся отведённая: пересчитать рамки
  LAY.draft = layMeasure();
  applyLayout();
  paintLayBar();
}
function layExit() {
  LAY.edit = false; LAY.draft = null; LAY.drag = null;
  const layer = root && root.querySelector('[data-gm-laylayer]');
  if (layer) layer.innerHTML = '';
  if (root) { root.classList.remove('gm-laying'); paintLayBar(); }
  layRefit();
}
/** После перестановки — заново подогнать содержимое блоков под их размер */
function layRefit() {
  if (!root) return;
  DESK.key = ''; panelKey = ''; sideFit = '';
  renderPanel(); renderDesk();
}
async function laySave(action) {
  const d = DESK.data;
  if (!d || !portal || LAY.busy) return;
  if (action === 'cancel') { layExit(); return; }
  LAY.busy = true; paintLayBar();
  try {
    let r = null;
    if (action === 'done') r = await portal.saveLayout(d.role, layMeasure());
    if (action === 'reset') r = await portal.saveLayout(d.role, null);
    if (action === 'role') { const l = layMeasure(); await portal.saveLayout(d.role, l); r = await portal.saveRoleLayout(d.role, l); }
    if (action === 'unrole') r = await portal.saveRoleLayout(d.role, null);
    if (r && r.layout) d.layout = r.layout;
    gameToast({ done: `✓ ${trRu('Расстановка сохранена')}`, reset: `↺ ${trRu('Обычная расстановка')}`, role: `💾 ${trRu('Стандарт роли сохранён')}`, unrole: `🗑 ${trRu('Стандарт роли убран')}` }[action]);
    LAY.busy = false;
    if (action === 'unrole') { paintLayBar(); return; }
    layExit();
  } catch (err) {
    LAY.busy = false; paintLayBar();
    gameToast(`⚠️ ${trRu('Не сохранилось — попробуйте ещё раз')}`);
  }
}
/** Прилипание: к краям игры (отступ 10) и к соседним блокам (вровень или через 8) */
function laySnap(id, x, y, w, h) {
  const others = LAY_BLOCKS.filter((k) => k !== id && layShown(layEl(k)) && LAY.draft.b[k]).map((k) => LAY.draft.b[k]);
  const pick = (cands, a) => cands.reduce((best, c) => (Math.abs(c - a) < Math.abs(best - a) ? c : best), Infinity) - a;
  const fit = (d1, d2) => [d1, d2].filter((d) => Math.abs(d) <= 10).sort((p, q) => Math.abs(p) - Math.abs(q))[0] || 0;
  const dx = fit(pick([10, ...others.flatMap(([bx, , bw]) => [bx, bx + bw + 8])], x), pick([cssW - 10, ...others.flatMap(([bx, , bw]) => [bx + bw, bx - 8])], x + w));
  const dy = fit(pick([10, ...others.flatMap(([, by, , bh]) => [by, by + bh + 8])], y), pick([cssH - 10, ...others.flatMap(([, by, , bh]) => [by + bh, by - 8])], y + h));
  return [x + dx, y + dy];
}
function wireLayout() {
  const layer = root.querySelector('[data-gm-laylayer]');
  layer.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('[data-gm-grab]');
    if (!g || !LAY.edit) return;
    e.preventDefault();
    LAY.draft = layMeasure();
    const id = g.dataset.gmGrab;
    LAY.drag = { id, size: Boolean(e.target.closest('[data-gm-size]')), sx: e.clientX, sy: e.clientY, r: LAY.draft.b[id].slice() };
    layer.setPointerCapture(e.pointerId);
    g.classList.add('gm-grab--on');
  });
  layer.addEventListener('pointermove', (e) => {
    const d = LAY.drag;
    if (!d) return;
    let [x, y, w, h] = d.r;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (d.size) {
      if (LAY_RESIZE[d.id].includes('x')) w = clamp(w + dx, LAY_MIN[d.id][0], cssW - x - 4);
      if (LAY_RESIZE[d.id].includes('y')) h = clamp(h + dy, LAY_MIN[d.id][1], cssH - y - 4);
      // Правый и нижний край тоже прилипают — к краю игры и к соседям
      const others = LAY_BLOCKS.filter((k) => k !== d.id && layShown(layEl(k)) && LAY.draft.b[k]).map((k) => LAY.draft.b[k]);
      const near = (a, cands) => { const c = cands.reduce((best, v) => (Math.abs(v - a) < Math.abs(best - a) ? v : best), Infinity); return Math.abs(c - a) <= 10 ? c : a; };
      if (LAY_RESIZE[d.id].includes('x')) w = near(x + w, [cssW - 10, ...others.flatMap(([bx, , bw]) => [bx + bw, bx - 8])]) - x;
      if (LAY_RESIZE[d.id].includes('y')) h = near(y + h, [cssH - 10, ...others.flatMap(([, by, , bh]) => [by + bh, by - 8])]) - y;
    } else {
      x = clamp(x + dx, 0, Math.max(0, cssW - w));
      y = clamp(y + dy, 0, Math.max(0, cssH - h));
      [x, y] = laySnap(d.id, x, y, w, h);
      x = clamp(x, 0, Math.max(0, cssW - w));
      y = clamp(y, 0, Math.max(0, cssH - h));
    }
    LAY.draft = { ...LAY.draft, W: Math.round(cssW), H: Math.round(cssH), b: { ...LAY.draft.b, [d.id]: [x, y, w, h].map(Math.round) } };
    applyLayout();
  });
  const end = () => {
    if (!LAY.drag) return;
    const g = layer.querySelector('.gm-grab--on');
    if (g) g.classList.remove('gm-grab--on');
    LAY.drag = null;
    layRefit();
    LAY.draft = layMeasure();
    paintGrabs();
  };
  layer.addEventListener('pointerup', end);
  layer.addEventListener('pointercancel', end);
  root.querySelector('[data-gm-laybar]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-gm-lay]');
    if (b) laySave(b.dataset.gmLay);
  });
}

/** Панель, карточка и кнопки масштаба — под верхней строкой и «Входящими» (они могут переноситься) */
function layoutHud() {
  if (!root) return;
  applyLayout();
  const head = root.querySelector('[data-gm-head]');
  const dash = root.querySelector('[data-gm-dash]');
  let top, low;
  if (isFree()) {
    // Блоки расставлены сотрудником: «шапка» — нижний край часов и «Входящих», если они наверху; низ — приборы, если они внизу
    const sr = stage.getBoundingClientRect();
    const rel = (el) => { if (!layShown(el)) return null; const r = el.getBoundingClientRect(); return { top: r.top - sr.top, bottom: r.bottom - sr.top }; };
    const ups = [rel(layEl('top')), rel(layEl('inbox'))].filter((r) => r && r.top < cssH * 0.35);
    top = Math.round(ups.length ? Math.max(...ups.map((r) => r.bottom)) + 8 : 10);
    const dr = rel(dash);
    low = dr && dr.top > cssH / 2 ? Math.round(cssH - dr.top + 8) : 16;
  } else {
    top = Math.round(head.offsetTop + head.offsetHeight + 8);
    // Сколько снизу занимают приборы — блоки слева и панель на телефоне кончаются выше
    low = dash && dash.offsetHeight ? Math.round(stage.clientHeight - dash.offsetTop + 8) : 16;
  }
  stage.style.setProperty('--gm-headh', `${top}px`);
  // Строка помощника (она вне игры) на телефоне — сразу над приборами
  document.body.style.setProperty('--gm-dashb', `${low}px`);
  // …и блоки слева («Прибыль по дням», «Парк») кончаются выше неё
  const asb = document.body.classList.contains('gm-full') ? document.getElementById('as-dockbar') : null;
  const asr = asb && asb.offsetParent !== null ? asb.getBoundingClientRect() : null;
  stage.style.setProperty('--gm-dashh', `${asr && asr.top > stage.clientHeight / 2 ? Math.round(stage.clientHeight - asr.top + 6) : low}px`);
}
/* --- Без горизонтальной прокрутки: что не влезло в строку — в выпадающий список --- */
/** Прячет с конца ряда то, что не влезает; more — кнопка списка (её подпись — label(сколько спрятано)) */
function fitRow(row, items, more, label, keep = 1) {
  if (!row) return;
  items.forEach((x) => x.classList.remove('gm-off'));
  if (more) more.hidden = true;
  const over = () => row.scrollWidth > row.clientWidth + 1;
  if (!over()) return;
  if (more) { more.hidden = false; more.textContent = label(1); }
  let n = 0;
  for (let i = items.length - 1; i >= keep && over(); i--) {
    items[i].classList.add('gm-off'); n++;
    if (more) more.textContent = label(n);
  }
  if (more && !n) more.hidden = true;
}
function fitHud() {
  if (!root) return;
  const as = root.querySelector('[data-gm-asbar]');
  if (as && !as.hidden) {
    as.classList.remove('gm-compact');
    // Не влезает сама или переносит часы и кнопки на вторую строку — одна кнопка «👁 … ▾»
    const row = [...as.parentElement.children].filter((x) => x.offsetParent !== null && !x.matches('.gm-toast, .gm-grow'));
    const wraps = row.some((x) => x.offsetTop > row[0].offsetTop + 4);
    // Блоки расставлены — строка с часами короткая: «👁 … ▾» всегда
    if (as.scrollWidth > as.clientWidth + 1 || wraps || isFree()) as.classList.add('gm-compact');
  }
  const inbox = root.querySelector('[data-gm-inbox]');
  fitRow(inbox, [...inbox.querySelectorAll('.gm-in[data-gm-in]')], inbox.querySelector('[data-gm-open="inbox"]'), (n) => `🔔 ${trRu('ещё')} ${n} ▾`);
  const acts = root.querySelector('.gm-acts');
  if (acts) fitRow(acts, [...acts.querySelectorAll('.gm-act[data-gm-do]:not(.gm-act--big)')], acts.querySelector('[data-gm-open="more"]'), () => `☰ ${trRu('Ещё')} ▾`, 0);
  // Приборы: что не влезло — просто не показываем (они есть в «Обзоре» и на рабочем месте)
  const g = root.querySelector('.gm-gauges');
  if (g) {
    // План на 2 дня важнее остальных приборов: ставим его третьим, чтобы не влезшее пряталось после него
    const kids = [...g.children];
    const ah = kids.find((x) => x.classList.contains('gm-g--ahead'));
    if (ah) { kids.splice(kids.indexOf(ah), 1); kids.splice(Math.min(2, kids.length), 0, ah); }
    fitRow(g, kids, null, null);
  }
  if (MENU.kind) fillMenu();
}
const MENU = { kind: null, anchor: null, vehicleId: null, aheadKey: null };
function fillMenu() {
  const m = root.querySelector('[data-gm-menu]');
  let html = '';
  if (MENU.kind === 'as') {
    html = `<small>${trRu('Смотреть как')}</small>${[...root.querySelectorAll('[data-gm-asbar] .gm-as[data-gm-as]')]
      .map((x) => `<button type="button" data-gm-as="${esc(x.dataset.gmAs)}" aria-pressed="${x.getAttribute('aria-pressed')}">${esc(x.textContent)}</button>`).join('')}`;
  } else if (MENU.kind === 'more') {
    html = [...root.querySelectorAll('.gm-acts .gm-off[data-gm-do]')].map((x) => `<button type="button" data-gm-do="${esc(x.dataset.gmDo)}">${x.innerHTML}</button>`).join('');
  } else if (MENU.kind === 'ahead') {
    const g = DESK.data && DESK.data.gauges.find((x) => x.k === 'ahead');
    html = g ? g.days.map((d, di) => `<small>${AHEAD_RU[di]} · ${esc(wdOf(d.day))} ${dmShort(d.day)} ${aheadTotals(d.items)}</small>${d.items.map((x, i) => `<button type="button" class="gm-ah-i" data-gm-ahead="${di}:${i}">${aheadLine(x)}</button>`).join('') || `<small>${trRu('выдач и возвратов нет')}</small>`}`).join('') : '';
  } else if (MENU.kind === 'aheadg') {
    // «+4 ▾»: все машины этого времени (нажать — карточка брони или аренды)
    const g = DESK.data && DESK.data.gauges.find((x) => x.k === 'ahead');
    const ak = String(MENU.aheadKey || '');
    const di = Number(ak.slice(0, ak.indexOf('|')));
    const key = ak.slice(ak.indexOf('|') + 1);
    const d = g && g.days[di];
    const gr = d ? aheadGroups(d.items).find((x) => x.key === key) : null;
    html = gr ? `<small>${AHEAD_RU[di]} · ${esc(wdOf(d.day))} ${dmShort(d.day)} · ${gr.idx.length}</small>${gr.idx.map((i) => `<button type="button" class="gm-ah-i" data-gm-ahead="${di}:${i}">${aheadLine(d.items[i])}</button>`).join('')}` : '';
  } else if (MENU.kind === 'inbox') {
    html = [...root.querySelectorAll('[data-gm-inbox] .gm-off[data-gm-in]')].map((x) => x.outerHTML.replace(/\bgm-off\b/, '')).join('');
  } else if (MENU.kind === 'check') {
    // Проверку уже сделали (или WS внесли) — карточки во «Входящих» больше нет: список закрывается
    const x = DESK.data && DESK.data.inbox.find((i) => i.kind === 'check' && i.vehicleId === MENU.vehicleId);
    html = x ? checkHtml(x) : '';
  }
  if (!html) { closeMenu(); return; }
  m.innerHTML = html;
}
function openMenu(kind, btn) {
  const m = root.querySelector('[data-gm-menu]');
  if (MENU.kind === kind) { closeMenu(); return; }
  MENU.kind = kind;
  fillMenu();
  if (!MENU.kind) return;
  // Рядом с кнопкой: у кнопок внизу — над ней, у кнопок вверху — под ней
  const sr = stage.getBoundingClientRect(), br = btn.getBoundingClientRect();
  m.hidden = false;
  m.style.width = kind === 'inbox' || kind === 'ahead' || kind === 'aheadg' || kind === 'check' ? `${Math.min(kind === 'check' ? 340 : 320, sr.width - 16)}px` : '';
  const w = m.offsetWidth;
  const low = br.top - sr.top > sr.height / 2;
  const left = clamp(low ? br.right - sr.left - w : br.left - sr.left, 8, sr.width - w - 8);
  m.style.left = `${left}px`;
  m.style.top = low ? '' : `${br.bottom - sr.top + 6}px`;
  m.style.bottom = low ? `${sr.bottom - br.top + 6}px` : '';
  // Снизу не заходим под строку «Вопрос помощнику» (на телефоне она над приборами) — список прокручивается
  const dock = document.querySelector('.as-dockbar');
  const dr = dock && dock.getClientRects().length ? dock.getBoundingClientRect() : null;
  const floor = !low && dr && dr.top > br.bottom && dr.left < sr.right && dr.right > sr.left ? Math.min(sr.bottom, dr.top) : sr.bottom;
  m.style.maxHeight = `${Math.max(120, low ? br.top - sr.top - 14 : floor - br.bottom - 14)}px`;
  btn.setAttribute('aria-expanded', 'true');
}
function closeMenu() {
  if (!root || !MENU.kind) return;
  MENU.kind = null;
  root.querySelector('[data-gm-menu]').hidden = true;
  root.querySelectorAll('[data-gm-open][aria-expanded]').forEach((x) => x.removeAttribute('aria-expanded'));
}
/** Перерисовать рабочее место (по ключу — чтобы не сбивать наведение и фокус без нужды) */
function renderDesk() {
  if (!root) return;
  const d = DESK.data;
  const note = DESK.note && Date.now() < DESK.noteUntil ? DESK.note : '';
  const key = JSON.stringify([d, DESK.error, note, DESK.period, scope.full, panelTab, CRM.tile, CRM.mine, JOB.tile, JOB.mine, [...ALERT.hidden]]);
  if (key === DESK.key) return;
  DESK.key = key;
  const role = d ? d.role : '';
  stage.dataset.gmRole = role;
  stage.classList.toggle('gm-outsider', isOutsider());
  root.querySelector('[data-gm-me]').innerHTML = meHtml();
  const as = root.querySelector('[data-gm-asbar]');
  as.innerHTML = asHtml(); as.hidden = !as.innerHTML;
  const m = root.querySelector('[data-gm-money]');
  m.innerHTML = moneyHtml(); m.hidden = !m.innerHTML;
  root.querySelector('[data-gm-inbox]').innerHTML = inboxHtml();
  root.querySelector('[data-gm-dash]').innerHTML = dashHtml();
  renderAlert();
  // Вкладки панели: «Рабочее место» у всех, «Команда» и «Лента» — у сотрудников (не у агента и инвестора)
  root.querySelector('[data-gm-ptab="desk"]').textContent = `${DESK_TITLE[role] ? '🧰 ' : ''}${trRu('Рабочее место')}`;
  root.querySelectorAll('[data-gm-ptab="team"], [data-gm-ptab="feed"]').forEach((b2) => { b2.hidden = isOutsider(); });
  if (isOutsider() && panelTab !== 'desk') setPanelTab('desk');
  root.querySelector('[data-gm-act="log"]').hidden = !scope.full;
  root.querySelector('[data-gm-act="emo"]').hidden = isGuestView();   // сценки — по событиям портала, гость их не получает
  root.querySelectorAll('[data-gm-act="finance"]').forEach((b2) => { b2.hidden = !scope.cash || isOutsider(); });
  DESK.parts = deskParts();
  const refit = panelTab === 'desk';
  if (refit) {
    // Подгонка заново: что влезает справа, что уходит в блоки слева
    FIT.left.clear(); FIT.drop.clear(); FIT.lim = {}; FIT.lvl = {}; sideKey = '';
    paintDesk();
  }
  fitHud();
  layoutHud();
  // Высота панели известна только после раскладки верхней строки и приборов
  if (refit) fitDesk();
  renderSide();
}
function deskClick(e) {
  const take = e.target.closest('[data-gm-take]');
  if (take) { e.stopPropagation(); takeRequest(Number(take.dataset.gmTake), take); return true; }
  const jt = e.target.closest('[data-gm-jtake]');
  if (jt) { e.stopPropagation(); acceptJob(Number(jt.dataset.gmJtake), jt); return true; }
  const jtile = e.target.closest('[data-gm-job-tile]');
  if (jtile) { JOB.tile = jtile.dataset.gmJobTile; renderDesk(); return true; }
  const jm = e.target.closest('[data-gm-job-mine]');
  if (jm) { JOB.mine = jm.dataset.gmJobMine === '1'; store.set('gm.jobs.mine', JOB.mine ? '1' : '0'); renderDesk(); return true; }
  if (e.target.closest('[data-gm-jobs-tab]')) { if (portal && portal.hasTab('service')) portal.setTab('service'); return true; }
  const job = e.target.closest('[data-gm-job]');
  if (job && portal) { if (portal.openServiceJob) portal.openServiceJob(Number(job.dataset.gmJob)); else if (portal.hasTab('service')) portal.setTab('service'); return true; }
  const ck = e.target.closest('[data-gm-check]');
  if (ck) { const [vid, choice] = ck.dataset.gmCheck.split(':'); saveCheck(Number(vid), choice, ck); return true; }
  const cko = e.target.closest('[data-gm-checkopen]');
  if (cko) { if (portal && portal.openVehicle) portal.openVehicle(cko.dataset.gmCheckopen); return true; }
  const inb = e.target.closest('[data-gm-in]');
  if (inb) {
    const x = DESK.data && DESK.data.inbox[Number(inb.dataset.gmIn)];
    // Проверка статуса — карточка с выбором прямо у «Входящих» (из списка «ещё N» — у кнопки списка)
    if (x && x.kind === 'check') {
      const anchor = inb.closest('[data-gm-menu]') ? root.querySelector('[data-gm-inbox] [data-gm-open="inbox"]') || inb : inb;
      MENU.vehicleId = x.vehicleId;
      openMenu('check', anchor.offsetParent ? anchor : root.querySelector('[data-gm-inbox]'));
      return true;
    }
    if (x) inboxClick(x);
    return true;
  }
  const as = e.target.closest('[data-gm-as]');
  if (as) { setViewAs(as.dataset.gmAs); return true; }
  const fb = e.target.closest('[data-gm-fold]');
  if (fb) { setFold(fb.dataset.gmFold, !foldShut(fb.dataset.gmFold)); DESK.key = ''; sideKey = ''; renderDesk(); return true; }
  const per = e.target.closest('[data-gm-period]');
  if (per) { DESK.period = per.dataset.gmPeriod; renderDesk(); return true; }
  const ct = e.target.closest('[data-gm-crm-tile]');
  if (ct) { CRM.tile = ct.dataset.gmCrmTile; renderDesk(); return true; }
  const cm = e.target.closest('[data-gm-crm-mine]');
  if (cm) { CRM.mine = cm.dataset.gmCrmMine === '1'; store.set('gm.crm.mine', CRM.mine ? '1' : '0'); renderDesk(); return true; }
  const ax = e.target.closest('[data-gm-alert-x]');
  if (ax) { alertList().forEach((x) => ALERT.hidden.add(x.id)); renderDesk(); return true; }
  const ah = e.target.closest('[data-gm-ahead]');
  if (ah) { const x = aheadItem(ah.dataset.gmAhead); if (x) inboxClick(x); return true; }
  const act = e.target.closest('[data-gm-do]');
  if (act) { const a = actionsFor(deskRole()).find((x) => x.id === act.dataset.gmDo); if (a) a.run(); return true; }
  const rq = e.target.closest('[data-gm-rq]');
  if (rq && portal) { if (portal.openRequest) portal.openRequest(Number(rq.dataset.gmRq)); else portal.openRequests('all'); return true; }
  const pl = e.target.closest('[data-gm-plate]');
  if (pl) { focusVehicle(pl.dataset.gmPlate); return true; }
  return false;
}

/* --- тень для агента и инвестора: служебная зона и чужая техника --- */
function drawVeil() {
  if (!isOutsider() || isGuestView() || S.intro) return;
  const role = deskRole();
  b.save();
  if (role === 'agent') {
    // Офис, сейфы и гараж — «служебная зона»
    // Силуэт зоны со стенами: верх и бока подняты на высоту стен
    for (const [x0, y0, x1, y1] of [[11, 10, 29, 16], [11, 20, 17, 25]]) {
      const [T, R, B, L] = [iso(x0, y0), iso(x1, y0), iso(x1, y1), iso(x0, y1)];
      const hgt = 44;
      b.fillStyle = 'rgba(8,12,20,.74)';
      b.beginPath();
      b.moveTo(T[0], T[1] - hgt); b.lineTo(R[0], R[1] - hgt); b.lineTo(R[0], R[1]); b.lineTo(B[0], B[1]); b.lineTo(L[0], L[1]); b.lineTo(L[0], L[1] - hgt);
      b.closePath(); b.fill();
    }
  } else {
    // Инвестор: всё в тени, кроме своих машин
    const W = buf.width / RES, H = buf.height / RES, cx = Math.floor(S.camX), cy = Math.floor(S.camY);
    b.fillStyle = 'rgba(8,12,20,.5)';
    b.beginPath();
    b.rect(cx, cy, W, H);
    for (const v of VEH) {
      if (v.hidden || !(v.data && v.data.mine)) continue;
      const p = iso(v.x, v.y);
      b.moveTo(p[0] + 34, p[1] - 6);
      b.arc(p[0], p[1] - 6, 34, 0, Math.PI * 2, true);
    }
    b.fill('evenodd');
  }
  b.restore();
}
function veilLabels() {
  if (!isOutsider() || S.intro || deskRole() !== 'agent') return;
  const p = scr(iso(20, 13));
  ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(12,18,28,.9)'; roundRect(p[0] - 92, p[1] - 30, 184, 22, 8); ctx.fill();
  ctx.fillStyle = '#b9b2a5'; ctx.fillText(trRu('служебная зона'), p[0], p[1] - 15); ctx.textAlign = 'left';
}

function hud() {
  root.querySelector('[data-gm-clock]').textContent = clockStr();
  const syncEl = root.querySelector('[data-gm-sync]');
  syncEl.textContent = syncError || (firstSync ? trRu('загружаю…') : '');
  syncEl.hidden = !syncEl.textContent;
  renderPanel();
  renderDesk(); renderSide();
  if (S.selected && card.classList.contains('gm-open') && S.rt - cardTimer > 1 && !card.contains(document.activeElement)) {
    const sel = S.selected;
    if (sel.kind === 'person' && sel.e.gone) return closeCard();
    card.innerHTML = cardHtml(sel); cardTimer = S.rt;
  }
}

/* ---------- «город модулей» за дверью серверной (владелец и админ) ----------
 * Отдельный 3D-модуль поверх игры; пока он открыт, карта игры не рисуется (мир живёт дальше). */
const CITY = { open: false, mod: null, loading: false };
const cityAllowed = () => Boolean(portal && portal.can && portal.can('server.view') && portal.schemeModel && window.STAFF_SCHEME);
const srvAdmin = () => staffList().find((x) => x.home && x.home.server) || null;
function srvAdminHere() {
  const a = srvAdmin();
  return a && a.present && !a.hidden && inServer(a) ? shortName(a) : null;
}
/** Нажали на дверь серверной: владельцу и админу дверь открывается — и внутрь, в «город модулей»; остальным — закрыто */
function openServer() {
  if (CITY.open || CITY.loading) return;
  if (!cityAllowed()) { gameToast(`🔒 ${trRu('Серверная — только для владельца и админа')}`); return; }
  SRV.hold = S.gt + 1.4;
  setTimeout(enterCity, S.anim === 'off' ? 0 : 450);
}
function enterCity() {
  if (CITY.open || CITY.loading) return;
  if (!cityAllowed()) { gameToast(`🔒 ${trRu('Серверная — только для владельца и админа')}`); return; }
  if (!webglOk()) { gameToast(`⚠️ ${trRu('Город модулей работает только в 3D — открываю «Схему»')}`); portal.setTab('scheme'); return; }
  CITY.loading = true;
  gameToast(`🚪 ${trRu('Заходим в серверную…')}`);
  import('./gamecity.js?v=3').then((m) => {
    CITY.loading = false;
    if (!root || !root.isConnected) return;
    closeMenu(); closeCard();
    CITY.mod = m.createCity({
      host: root.querySelector('.gm-stage') || root, model: portal.schemeModel(),
      onExit: exitCity,
      onTab: (tab) => { exitCity(); portal.setTab(tab); },
      adminHere: srvAdminHere
    });
    CITY.open = true;
    root.classList.add('gm-incity'); document.body.classList.add('gm-incity');
  }).catch((err) => { CITY.loading = false; gameToast(`⚠️ ${trRu('Серверная не открылась')}: ${String((err && err.message) || err).slice(0, 80)}`); });
}
function exitCity() {
  if (CITY.mod) { try { CITY.mod.dispose(); } catch (e) { /* уже закрыт */ } }
  CITY.mod = null; CITY.open = false;
  if (root) root.classList.remove('gm-incity');
  document.body.classList.remove('gm-incity');
  // вышли из двери — камера на серверную, дверь за спиной закрывается
  SRV.hold = S.gt + 0.8;
  centerOn(SRV_DOOR[0], 11.6);
}

/* ---------- «эмоциональный режим»: сценки с персонажами поверх блоков (emo.js) ----------
 * Переключатель в шапке вместо «к офису»; выбор хранится у каждого сотрудника (личные настройки).
 * Только настоящие события: новая заявка, заявку взяли, задача мне, заявка ждёт 15 / 40 / 60 мин, новая ошибка,
 * выдача, возврат. Одна сценка за раз; событий много — показываем самое важное, лишние не копятся.
 * Частота — как у анимаций: все / только важные / выкл.; на телефоне — короче и мельче. */
const EMO = { mode: 'standard', mod: null, loading: false, failed: false, queue: [], playing: null, log: [], taskKeys: null, waitSeen: null, dbg: 0 };
const EMO_PRI = { error: 0, new: 1, task: 2, taken: 3, done: 4, issue: 5, wait: 6 };
const EMO_IMPORTANT = { error: true, new: true, task: true, done: true };
const EMO_TTL = 90e3;     // не успели показать за полторы минуты — уже не новость
const emoOn = () => EMO.mode === 'emotional' && S.anim !== 'off';
function setEmoMode(mode, save) {
  EMO.mode = mode === 'emotional' ? 'emotional' : 'standard';
  const btn = root && root.querySelector('[data-gm-act="emo"]');
  if (btn) { btn.setAttribute('aria-pressed', String(EMO.mode === 'emotional')); btn.textContent = EMO.mode === 'emotional' ? '🎭' : '📋'; }
  if (EMO.mode === 'emotional') emoLoad();
  else { EMO.queue.length = 0; if (EMO.mod) EMO.mod.stop(); }
  if (!save) return;
  gameToast(EMO.mode === 'emotional' ? `🎭 ${trRu('Эмоциональный режим: сценки по настоящим событиям портала')}` : `📋 ${trRu('Стандартный режим')}`);
  if (portal && portal.setEmoMode) portal.setEmoMode(EMO.mode).catch(() => {});
}
function emoLoad() {
  if (EMO.mod || EMO.loading || EMO.failed || !root) return;
  EMO.loading = true;
  import('./emo.js?v=1').then((m) => {
    EMO.loading = false;
    if (!root) return;
    EMO.mod = m.createEmo({ host: root.querySelector('.gm-stage') || root, phone: PHONE });
    emoPump();
  }).catch(() => { EMO.loading = false; EMO.failed = true; });
}
/** В очередь: key — одно и то же событие (новая заявка → её взяли: остаётся последнее) */
function emo(kind, data = {}) {
  if (!emoOn() || (S.anim === 'important' && !EMO_IMPORTANT[kind])) return false;
  const key = data.key || kind;
  const i = EMO.queue.findIndex((q) => q.key === key);
  if (i >= 0) EMO.queue.splice(i, 1);
  EMO.queue.push({ kind, key, data, at: Date.now() });
  EMO.queue.sort((a, b) => EMO_PRI[a.kind] - EMO_PRI[b.kind] || a.at - b.at);
  if (EMO.queue.length > 3) EMO.queue.length = 3;
  emoPump();
  return true;
}
function emoPump() {
  if (EMO.playing || !EMO.queue.length || !emoOn()) return;
  if (!EMO.mod) { emoLoad(); return; }
  if (document.hidden || CITY.open || !root || !root.isConnected) return;
  const now = Date.now();
  const fresh = EMO.queue.filter((q) => now - q.at <= EMO_TTL);
  EMO.queue.length = 0;
  EMO.queue.push(...fresh);
  const q = EMO.queue.shift();
  if (!q) return;
  EMO.playing = q.kind;
  EMO.log.push(q.kind); if (EMO.log.length > 30) EMO.log.shift();
  EMO.mod.play(q.kind, q.data, emoWhere(q.data)).then(() => { EMO.playing = null; setTimeout(emoPump, 400); });
}
/** Где сейчас блоки — прямоугольники относительно сцены игры (невидимое — null) */
function emoWhere(d = {}) {
  const stage = root.querySelector('.gm-stage');
  const sr = stage.getBoundingClientRect();
  const rel = (el) => {
    if (!el || el.closest('[hidden]')) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const o = { left: r.left - sr.left, top: r.top - sr.top, width: r.width, height: r.height };
    o.right = o.left + o.width; o.bottom = o.top + o.height;
    return o.right < 0 || o.left > sr.width || o.bottom < 0 || o.top > sr.height ? null : o;
  };
  const q = (sel) => rel(root.querySelector(sel));
  const panel = q('[data-gm-panel]');
  // плитка или карточка в прокрутке панели — только если видна в её окне
  const inPanel = (sel) => { const r = q(sel); return r && panel && r.top >= panel.top - 2 && r.bottom <= panel.bottom + 2 ? r : null; };
  const tile = {};
  for (const k of ['new', 'work', 'rent', 'done']) tile[k] = inPanel(`[data-gm-panel] [data-gm-crm-tile="${k}"]`);
  // «Входящие»: от первой до последней видимой плашки
  const ins = [...root.querySelectorAll('[data-gm-inbox] .gm-in')].map(rel).filter(Boolean);
  const inbox = ins.length ? ins.reduce((a, b) => { const o = { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) }; o.width = o.right - o.left; o.height = o.bottom - o.top; return o; }) : null;
  let door = null;
  if (SRV.hit) {
    const cr = root.querySelector('.gm-cv').getBoundingClientRect();
    const p = scr([SRV.sx, SRV.hit[3]]);
    door = { x: cr.left - sr.left + p[0], y: cr.top - sr.top + p[1] };
  }
  return {
    W: sr.width, H: sr.height, panel, tile, inbox, door,
    head: q('.gm-top'), dash: q('[data-gm-dash]'), list: q('[data-gm-panel] .gm-crm-list'),
    card: d.id ? inPanel(`[data-gm-panel] [data-gm-rq="${d.id}"]`) : null,
    lamps: q('[data-gm-dash] .gm-g--lamps'),
    money: scope.cash ? q('[data-gm-money]') : null   // деньги в сценке — только тем, кому они видны
  };
}
const crmItem = (id) => (DESK.data && DESK.data.panel && DESK.data.panel.crm ? DESK.data.panel.crm.items.find((x) => x.id === id) : null);
function emoCard(id, ch, what) {
  const x = crmItem(id);
  return { id, no: `№${id}`, ch: `${CH_SHORT[ch] || ch || ''}${x && x.client ? ` · ${x.client}` : ''}`, what: (x && x.what) || what || trRu('без модели') };
}
/** События ленты → сценки (зовётся до playEvent: у машины ещё прежний статус) */
function emoEvent(e, batch) {
  if (!emoOn()) return;
  if (e.type === 'request') emo('new', { key: `rq${e.requestId}`, ...emoCard(e.requestId, e.channel, e.what) });
  else if (e.type === 'request_taken') emo('taken', { key: `rq${e.requestId}`, ...emoCard(e.requestId, e.channel, '') });
  else if (e.type === 'status' && !e.cancelled && e.status === 'rent') emo('issue', { key: `veh${plateKey(e.plate)}` });
  else if (e.type === 'status' && !e.cancelled && e.status === 'free') {
    const v = vehByPlate(e.plate);
    if (v && v.status !== 'rent') return;    // из ремонта или снятая бронь — это не возврат
    // деньги этой машины в той же пачке событий — монеты в кассу (только если деньги видны)
    const thb = scope.cash ? batch.filter((m) => m.type === 'money' && m.dir !== 'out' && m.plate && plateKey(m.plate) === plateKey(e.plate)).reduce((n, m) => n + (Number(m.thb) || 0), 0) : 0;
    emo('done', { key: `veh${plateKey(e.plate)}`, thb, thbText: thb ? `+${money(thb)}` : '' });
  }
}
/** Рабочее место обновилось: новая задача мне, заявка ждёт 15 / 40 / 60 минут */
function emoDesk(d) {
  const tasks = (d.inbox || []).filter((x) => x.kind === 'task');
  if (EMO.taskKeys) {
    const nt = tasks.find((x) => !EMO.taskKeys.has(String(x.id)));
    if (nt) emo('task', { key: `task${nt.id}`, to: d.role === 'service' ? 'mech' : 'manager',
      paper: [`${trRu('Задача')}${nt.from ? ` · ${trRu('от')} ${nt.from}` : ''}`, nt.title || '', nt.due ? `${trRu('срок')} ${dmShort(nt.due)}` : ''] });
  }
  EMO.taskKeys = new Set(tasks.map((x) => String(x.id)));
  const c = d.panel && d.panel.crm;
  const waiting = c ? c.items.filter((x) => x.stage === 'new') : [];
  const lvl = (age) => (age >= 60 ? 3 : age >= 40 ? 2 : age >= 15 ? 1 : 0);
  const seen = EMO.waitSeen;
  if (seen) {
    let best = null;
    for (const x of waiting) {
      const l = lvl(x.age);
      if (l > (seen.get(x.id) || 0) && (!best || l > best.l || (l === best.l && x.age > best.x.age))) best = { x, l };
    }
    if (best) emo('wait', { key: `wait${best.x.id}`, id: best.x.id, level: best.l, ageText: `${trRu('ждёт')} ${ageStr(best.x.age)}` });
  }
  EMO.waitSeen = new Map(waiting.map((x) => [x.id, Math.max(lvl(x.age), (seen && seen.get(x.id)) || 0)]));
}

/* ---------- кадр ---------- */
let last = 0, looping = false;
/** Телефон в 3D и всё спокойно — этот кадр пропускаем (рисуем через один) */
function calmPhone(now) {
  if (!PHONE || G3.state !== 'on' || S.intro || pointers.size || !last) return false;
  const cam = `${S.camX.toFixed(1)},${S.camY.toFixed(1)},${S.zoom.toFixed(3)}`;
  if (cam !== G3.cam) { G3.cam = cam; G3.busyAt = now; }
  return now - G3.busyAt > 1.5 && now - last < 1 / 30 - 0.004;
}
function frame(ts) {
  if (!root || !root.isConnected) { looping = false; running = false; clearTimeout(pollTimer); clearTimeout(DESK.timer); if (CITY.open) exitCity(); return; }
  requestAnimationFrame(frame);
  const now = ts / 1000;
  if (calmPhone(now)) { G3.skipped++; return; }
  const raw = last ? now - last : 0.016;
  const dt = Math.min(0.05, raw);
  last = now;
  frameDt = dt;
  if (document.hidden) return;
  // заставка идёт по настоящим часам: на медленном телефоне (мало кадров) она не растягивается
  if (S.intro) { S.intro.t += Math.min(0.25, raw); if (S.intro.t >= S.intro.dur + S.intro.hold) endIntro(); }
  updateWorld(dt);
  updateFx(dt);
  if (CITY.open) return;   // в серверной карта игры не рисуется
  if (SPLASH.on) return;   // под заставкой загрузки рисовать нечего — не отнимаем время у сборки 3D
  render();
  if (S.rt - hudT > 0.5) { hudT = S.rt; hud(); if (EMO.queue.length && !EMO.playing) emoPump(); }
}

/* ---------- сборка и подключение к вкладке ---------- */
const TEMPLATE = `
  <div class="gm-stage">
    <canvas class="gm-cv" aria-label="${trRu('Мир компании: офис и шоурум, стоянки, сервис, финансы, пляж, дороги острова')}"></canvas>
    <div class="gm-hud gm-head" data-gm-head>
    <div class="gm-top">
      <div class="gm-box gm-me" data-gm-me><span class="gm-logo">JET</span></div>
      <div class="gm-box gm-asbar" data-gm-asbar hidden></div>
      <div class="gm-box gm-money" data-gm-money hidden></div>
      <div class="gm-box gm-clock"><b data-gm-clock>--:--</b><span data-gm-sync hidden></span></div>
      <button type="button" class="gm-box gm-ico gm-emo" data-gm-act="emo" aria-pressed="false" title="${trRu('Режим: стандартный или эмоциональный — сценки с персонажами по настоящим событиям портала')}" aria-label="${trRu('Режим: стандартный или эмоциональный — сценки с персонажами по настоящим событиям портала')}">📋</button>
      <button type="button" class="gm-box gm-ico" data-gm-act="finance" title="${trRu('К финансам')}" aria-label="${trRu('К финансам')}" hidden>💰</button>
      <button type="button" class="gm-box gm-ico" data-gm-act="labels" title="${trRu('Таблички: только важные')}" aria-label="${trRu('Таблички: только важные')}">⚠️</button>
      <button type="button" class="gm-box gm-ico gm-gfx" data-gm-act="gfx" aria-pressed="false" title="${trRu('Графика: новая (3D) или старая (2D)')}" aria-label="${trRu('Графика: новая (3D) или старая (2D)')}">2D</button>
      <button type="button" class="gm-box gm-ico" data-gm-act="sound" aria-pressed="false" title="${trRu('Звук')}" aria-label="${trRu('Звук')}">🔇</button>
      <button type="button" class="gm-box gm-ico" data-gm-act="layout" aria-pressed="false" title="${trRu('Расставить блоки')}" aria-label="${trRu('Расставить блоки')}" hidden>✥</button>
      <div class="gm-grow"></div>
      <div class="gm-toast" data-gm-toast hidden></div>
    </div>
    <div class="gm-inbox" data-gm-inbox aria-label="${trRu('Входящие')}"></div>
    </div>
    <div class="gm-hud gm-side" data-gm-side hidden></div>
    <div class="gm-hud gm-alert" data-gm-alert role="alert" hidden></div>
    <aside class="gm-hud gm-box gm-panel" data-gm-panel>
      <div class="gm-ptabs"><button type="button" data-gm-ptab="desk" aria-pressed="true">${trRu('Рабочее место')}</button><button type="button" data-gm-ptab="team" aria-pressed="false">👥 ${trRu('Команда')}</button><button type="button" data-gm-ptab="feed" aria-pressed="false">📜 ${trRu('Лента')}</button></div>
      <div class="gm-team gm-desk" data-gm-desk></div>
      <div class="gm-team" data-gm-team hidden></div>
      <div class="gm-feedhead" data-gm-feedhead hidden><span>${trRu('за 48 часов')}</span><button type="button" class="gm-chip" data-gm-act="log" hidden>📜 ${trRu('Весь журнал')}</button></div>
      <ol class="gm-feed" data-gm-feed hidden></ol>
    </aside>
    <div class="gm-hud gm-box gm-dash" data-gm-dash></div>
    <div class="gm-hud gm-laylayer" data-gm-laylayer></div>
    <div class="gm-hud gm-box gm-laybar" data-gm-laybar role="dialog" aria-label="${trRu('Расстановка блоков')}" hidden></div>
    <div class="gm-hud gm-box gm-menu" data-gm-menu role="menu" hidden></div>
    <div class="gm-hud gm-box gm-log" data-gm-log role="dialog" aria-label="${trRu('Журнал игры')}" hidden></div>
    <div class="gm-hud gm-box gm-log gm-av" data-gm-av role="dialog" aria-label="${trRu('Внешность в игре')}" hidden></div>
    <div class="gm-hud gm-box gm-card" data-gm-card role="dialog" aria-label="${trRu('Карточка')}"></div>
    <div class="gm-tip" data-gm-tip hidden></div>
    <div class="gm-hud gm-zoom">
      <button type="button" class="gm-box gm-ptoggle" data-gm-act="panel" aria-label="${trRu('Панель роли')}">🧰</button>
    </div>
    <button type="button" class="gm-skip" data-gm-act="skip">${trRu('Пропустить')} ▸</button>
    <div class="gm-splash" data-gm-splash data-step="0" hidden>
      <div class="gm-splash__bg" aria-hidden="true"><i class="gm-splash__sea"></i></div>
      <div class="gm-splash__title"><b>GAME MODE</b><span>JET MOBILITY · PHUKET</span></div>
      <div class="gm-splash__load" role="status">
        <div class="gm-splash__road" aria-hidden="true"><i class="gm-splash__dash"></i><i class="gm-splash__wind"></i><span class="gm-splash__bike">${SPLASH_BIKE}</span></div>
        <div class="gm-splash__steps" aria-hidden="true"><i></i><i></i><i></i></div>
        <div class="gm-splash__step" data-gm-splash-step></div>
      </div>
    </div>
    <div class="gm-rotate" role="dialog" aria-label="${trRu('Поверните телефон')}">
      <div class="gm-rotate__ico" aria-hidden="true">📱</div>
      <b>${trRu('Поверните телефон')}</b>
      <span>${trRu('Игра откроется на весь экран')}</span>
      <button type="button" class="gm-box" data-gm-act="rotate-stay">${trRu('Играть вертикально')}</button>
      <button type="button" class="gm-rotate__no" data-gm-act="rotate-cancel">${trRu('Отмена')}</button>
    </div>
  </div>`;
function build() {
  root = document.createElement('div');
  root.className = 'gm';
  root.innerHTML = TEMPLATE;
  stage = root.querySelector('.gm-stage');
  cv = root.querySelector('.gm-cv');
  ctx = cv.getContext('2d');
  card = root.querySelector('[data-gm-card]');
  tipEl = root.querySelector('[data-gm-tip]');
  wireCanvas();
  wireLayout();
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-gm-logkind]')) { LOG.kind = e.target.value; renderLog(); }
    if (e.target.matches('[data-gm-avwho]')) { pickAvatar(Number(e.target.value) || null); renderAvatar(); return; }
    if (e.target.matches('[data-gm-who]')) { DESK.who = Number(e.target.value) || null; DESK.key = ''; pollDesk(); resyncWorld(); }
  });
  root.addEventListener('click', (e) => {
    const op = e.target.closest('[data-gm-open]');
    if (op) {
      // «+4 ▾» в плане на 2 дня: другая группа — переключить список, та же — закрыть
      if (op.dataset.gmAhk) { if (MENU.kind === 'aheadg' && MENU.aheadKey !== op.dataset.gmAhk) closeMenu(); MENU.aheadKey = op.dataset.gmAhk; }
      openMenu(op.dataset.gmOpen, op);
      return;
    }
    // Любое нажатие закрывает список (нажатие по пункту списка ниже ещё сработает)
    closeMenu();
    if (e.target.closest('[data-gm-close]')) { closeCard(); return; }
    const va = e.target.closest('[data-gm-vact]');
    if (va) { vehAction(va.dataset.gmVact); return; }
    const gt = e.target.closest('[data-gm-task]');
    if (gt) { giveTask(Number(gt.dataset.gmTask) || null); return; }
    if (deskClick(e)) return;
    const tabBtn = e.target.closest('[data-gm-ptab]');
    if (tabBtn) { setPanelTab(tabBtn.dataset.gmPtab); return; }
    const avset = e.target.closest('[data-gm-avset]');
    if (avset && AV.draft) { const [key, value] = avset.dataset.gmAvset.split('|'); AV.draft[key] = value; AV.note = ''; renderAvatar(); return; }
    const logp = e.target.closest('[data-gm-logp]');
    if (logp) { const [f, t] = logp.dataset.gmLogp.split('|'); loadLog(f, t); return; }
    const rob = e.target.closest('[data-gm-robot]');
    if (rob) {
      const r = ROBOTS.get(rob.dataset.gmRobot);
      if (!r) return;
      centerOn(r.x, r.y);
      openCard({ kind: 'robot', e: r });
      if (cssW < 760) root.querySelector('[data-gm-panel]').classList.remove('gm-open');
      return;
    }
    const ro = e.target.closest('[data-gm-robot-open]');
    if (ro && portal && portal.openTeamMember) { const r = ROBOTS.get(ro.dataset.gmRobotOpen); portal.openTeamMember(`${r && r.tier === 'script' ? 'script' : 'ai'}:${ro.dataset.gmRobotOpen}`); return; }
    const ra = e.target.closest('[data-gm-robot-ask]');
    if (ra && portal && portal.askCouncil) { portal.askCouncil(ra.dataset.gmRobotAsk); return; }
    const unit = e.target.closest('[data-gm-unit]');
    if (unit) {
      const a = STAFF.get(Number(unit.dataset.gmUnit)) || STAFF.get(unit.dataset.gmUnit);
      if (!a) return;
      if (a.present && !a.hidden) centerOn(a.x, a.y);
      openCard({ kind: 'person', e: a });
      if (cssW < 760) root.querySelector('[data-gm-panel]').classList.remove('gm-open');
      return;
    }
    const act = e.target.closest('[data-gm-act]');
    if (!act) return;
    const k = act.dataset.gmAct;
    if (k === 'skip') skipIntro();
    else if (k === 'emo') setEmoMode(EMO.mode === 'emotional' ? 'standard' : 'emotional', true);
    else if (k === 'layout') { if (LAY.edit) layExit(); else layEnter(); }
    else if (k === 'finance') { if (S.zoom < 2) zoomAt(cssW / 2, cssH / 2, 2); centerOn(26.5, 13.4); }
    else if (k === 'balance') { if (portal && portal.openTarget) portal.openTarget({ tab: 'finance' }); }
    else if (k === 'panel') root.querySelector('[data-gm-panel]').classList.toggle('gm-open');
    else if (k === 'rotate-cancel') { if (portal && portal.exitFull) portal.exitFull(); }
    else if (k === 'rotate-stay') { document.body.classList.add('gm-portrait-ok'); try { localStorage.setItem('gm.portraitOk', '1'); } catch (err) { /* без хранилища */ } }
    else if (k === 'log') openLog();
    else if (k === 'avatar') { if (portal && portal.avatars) openAvatar(); }
    else if (k === 'av-close') closeAvatar();
    else if (k === 'av-save') saveAvatar(false);
    else if (k === 'av-auto') saveAvatar(true);
    else if (k === 'log-close') closeLog();
    else if (k === 'log-load') {
      const f = root.querySelector('[data-gm-logfrom]').value;
      const t = root.querySelector('[data-gm-logto]').value;
      if (f && t) loadLog(f <= t ? f : t, f <= t ? t : f);
    }
    else if (k === 'gfx') {
      const on = G3.state !== 'on' && G3.state !== 'loading';
      setGfx(on);
      gameToast(on ? `🧊 ${trRu('Новая графика (3D)')}` : `🗺️ ${trRu('Старая графика (2D)')}`);
    }
    else if (k === 'labels') {
      // все → скрыть → только важные → все; сохраняется в личных настройках
      setLabelsMode(LABEL_NEXT[S.labels] || 'important', true);
      if (portal && portal.setLabelsMode) portal.setLabelsMode(S.labels).catch(() => {});
    }
    else if (k === 'sound') {
      S.sound = !S.sound;
      if (S.sound && !AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (err) { S.sound = false; } }
      if (AC && AC.state === 'suspended') AC.resume();
      act.textContent = S.sound ? '🔊' : '🔇'; act.setAttribute('aria-pressed', String(S.sound));
      sound('blip');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (!root.isConnected || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
    if (S.intro) { skipIntro(); return; }
    if (CITY.open) { if (e.key === 'Escape') exitCity(); return; }
    if (e.key === 'Escape') { if (LAY.edit) layExit(); else if (MENU.kind) closeMenu(); else if (!root.querySelector('[data-gm-av]').hidden) closeAvatar(); else if (!root.querySelector('[data-gm-log]').hidden) closeLog(); else closeCard(); }
    else if (e.key === '+' || e.key === '=') zoomAt(cssW / 2, cssH / 2, S.zoom * 1.35);
    else if (e.key === '-') zoomAt(cssW / 2, cssH / 2, S.zoom / 1.35);
  });
  if ('ResizeObserver' in window) new ResizeObserver(resize).observe(stage);
  else window.addEventListener('resize', resize);
}
/** Режим анимаций — из личных настроек (их задаёт админ в «Настройках» → «Вид портала») */
function setAnimMode(mode) {
  S.anim = ANIM_MODES[mode] ? mode : 'all';
  if (S.anim === 'off') { EMO.queue.length = 0; if (EMO.mod) EMO.mod.stop(); }
  if (S.anim === 'off') { AQ.length = 0; FLY.length = 0; FX.length = 0; FLOAT.length = 0; FLASH.length = 0; for (const a of PEOPLE) a.bubble = null; for (const r of ROBOTS.values()) r.bubble = null; }
}
/** Таблички: кнопка 🏷️ в шапке; toast — коротко показать, что выбрано */
function setLabelsMode(mode, toast) {
  S.labels = LABEL_MODES[mode] ? mode : 'important';
  if (!root) return;
  const btn = root.querySelector('[data-gm-act="labels"]');
  const [icon, label] = LABEL_MODES[S.labels];
  if (btn) { btn.textContent = icon; btn.title = label; btn.setAttribute('aria-label', label); btn.dataset.mode = S.labels; }
  if (toast) gameToast(`${icon} ${label}`);
}
/** Короткая надпись под шапкой (что выбрали кнопкой) */
function gameToast(text) {
  const t = root && root.querySelector('[data-gm-toast]');
  if (!t) return;
  t.textContent = text; t.hidden = false;
  clearTimeout(gameToast.timer);
  gameToast.timer = setTimeout(() => { t.hidden = true; }, 1800);
}
function mount(view, api) {
  if (api) portal = api;
  try { if (localStorage.getItem('gm.portraitOk') === '1') document.body.classList.add('gm-portrait-ok'); } catch (e) { /* без хранилища */ }
  if (!root) build();
  if (root.parentNode !== view) { view.innerHTML = ''; view.append(root); }
  setAnimMode(portal && portal.animMode ? portal.animMode() : S.anim);
  setLabelsMode(portal && portal.labelsMode ? portal.labelsMode() : S.labels, false);
  setEmoMode(portal && portal.emoMode ? portal.emoMode() : EMO.mode, false);
  resize();
  layoutHud();
  if (!started) {
    started = true;
    buildStatic();
    if (document.fonts && document.fonts.load) document.fonts.load('8px "Press Start 2P"').then(buildStatic).catch(() => {});
    S.zoom = cssW >= 1250 ? 2 : cssW >= 700 ? 1.5 : 1;
    if (cssW >= 1000) centerOn(24, 21.5); else if (cssW >= 700) centerOn(21, 20); else centerOn(18, 16);
    let seen = false;
    try { seen = localStorage.getItem('gm.introSeen') === '1'; } catch (e) { /* без хранилища */ }
    startIntro(seen);
    S.quietSince = nowMs();
  }
  if (!running) { running = true; poll(); pollDesk(); }
  start3d();
  if (G3.state !== 'loading') introGo(false);   // 2D или 3D уже готов — мир падает сразу
  gfxButton();
  renderSide();
  if (!looping) { looping = true; last = 0; requestAnimationFrame(frame); }
}
// для тестов: где сейчас техника (без личных данных)
const debugState = () => ({
  houses: HOUSES.length, gt: S.gt, splash: SPLASH.on, introPending: Boolean(S.introPending), intro: S.intro ? Math.round(S.intro.t * 100) / 100 : null,
  vehicles: VEH.map((v) => ({ id: v.id, status: v.status, staff: Boolean(v.staffOf), mode: v.mode || null, why: v.houseWhy || null, hidden: Boolean(v.hidden),
    slot: Boolean(v.slot), garage: Boolean(v.gspot) || LIFT.v === v, ext: Boolean(v.ext), parking: extOf(v) ? extOf(v).id : null,
    x: v.x, y: v.y, tile: tAt(Math.floor(v.x), Math.floor(v.y)), body: v.staffOf ? null : bodyOf(v), color: v.color })),
  res: RES, zoom: S.zoom,
  gfx: { want: G3.want, state: G3.state, why: G3.why, phone: PHONE, skipped: G3.skipped, info: G3.mod ? G3.mod.info() : null },
  callouts: CALLOUTS.map((c) => ({ key: c.key, x: c.x, y: c.y, w: c.w, h: c.h, faded: Boolean(c.faded), compact: Boolean(c.compact), l1: c.l1, lines: c.lines })),
  bubbles: PEOPLE.filter((a) => a.bubble && a.bubble.until > S.rt).map((a) => ({ sid: a.sid || null, kind: a.kind, text: a.bubble.text })),
  anim: S.anim, labels: S.labels, anims: ANIM_LOG.slice(), queue: AQ.map((q) => ({ name: q.name, n: q.items.length })), alarms: ALARMS.map((al) => al.text),
  bot: (() => { const r = ROBOTS.get('client'); return r && r.bubble && r.bubble.until > S.rt ? r.bubble.text : null; })(),
  robots: [...ROBOTS.values()].map((r) => ({ id: r.id, x: Math.round(r.x * 100) / 100, y: Math.round(r.y * 100) / 100, status: r.status, budget: r.budget, moving: r.moving, busy: Boolean(r.co || r.q.length), bubble: r.bubble && r.bubble.until > S.rt ? r.bubble.text : null, hit: r.hit, err: r.err })),
  robo: { held: ROBO.held, kmwarn: [...ROBO.kmwarn], link: ROBO.link },
  flashes: FLASH.length, fly: FLY.length,
  people: PEOPLE.filter((a) => a.present && !a.hidden).map((a) => ({ kind: a.kind, sid: a.sid || null, state: a.state, pose: a.pose, busy: a.busy ? a.busy.name : null, x: +a.x.toFixed(2), y: +a.y.toFixed(2), req: a.req || null, ...(a.tasks ? { tasks: a.tasks.map((t) => t.kind) } : {}),
    ...(a.kind === 'staff' && a.look ? { look: { body: a.look.body, hairLen: a.look.hairLen, skin: a.look.skin, hair: a.look.hair, shirt: a.look.shirt } } : {}) })),
  temp: VEH.filter((v) => v.temp).map((v) => ({ id: v.id, x: +v.x.toFixed(2), y: +v.y.toFixed(2) })),
  safes: { ...S.safes }, money: Boolean(finInfo),
  server: { door: SRV.hit, open: SRV.open, admin: srvAdminHere() },
  guests: GUESTS.filter((g) => !g.gone).map((g) => ({ x: +g.x.toFixed(2), y: +g.y.toFixed(2), pose: g.pose, where: g.where, carry: g.carry || null, moving: Boolean(g.moving), leaving: Boolean(g.leaving) })),
    chill: { brew: S.gt < CHILL.brew, at: PEOPLE.filter((a) => a.present && !a.hidden && a.state === 'pause').map((a) => ({ name: a.name, pose: a.pose, carry: a.carry || null, moving: Boolean(a.moving) })) }, city: CITY.open && CITY.mod ? CITY.mod.info() : null,
  emo: { mode: EMO.mode, ready: Boolean(EMO.mod), playing: EMO.mod ? EMO.mod.kind() : null, queue: EMO.queue.map((q) => q.kind), log: EMO.log.slice() }
});
// focus — открыть карточку машины по номеру (для тестов и ссылок из портала)
window.STAFF_GAME = { mount, debugState, debugEmo: (kind, data) => emo(kind, { key: `dbg${++EMO.dbg}`, ...(data || {}) }), debugEmoStill: (kind, data, k) => (EMO.mod ? EMO.mod.still(kind, { key: 'still', ...(data || {}) }, emoWhere(data || {}), k) : false), debugCity: (open) => (open ? enterCity() : exitCity()), debugServerPoint: () => { const h = SRV.hit; return h ? scr([(h[0] + h[2]) / 2, (h[1] + h[3]) / 2]) : null; }, debugRobotPoint: (id) => { const r = ROBOTS.get(id), h = r && r.hit; return h ? scr([(h[0] + h[2]) / 2, (h[1] + h[3]) / 2]) : null; }, debugSrv: (what, kind) => { const a = srvAdmin(); if (!a) return false; if (what === 'rack') a.srvNext = 0; else { a.pauseNext = 0; a.pauseKind = kind || 'smoke'; } return true; }, focus: (plate) => focusVehicle(plate), debugView: (x, y, z, clean) => { S.zoom = clamp(z || S.zoom, 1, 4); S.noLabels = Boolean(clean); centerOn(x, y); }, debugTile: (x, y) => tAt(x, y), debugSprite: (body, color, dir, sgn, r) => vehSprite(body, color, dir, sgn, r).toDataURL() };
})();
