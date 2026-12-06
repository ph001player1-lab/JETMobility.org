/*
 * «Игра» → «Эмоциональный режим»: короткие сценки поверх блоков и карточек заявок.
 * Только по настоящим событиям портала (решает game.js), одна сценка за раз, 2–4 секунды.
 * Персонажи — своя рисовка (SVG): клиент, менеджер, механик, админ. Слой не ловит нажатия:
 * кнопки под персонажами работают как обычно. Персонажи стоят у краёв блоков, на карте.
 *
 * createEmo({ host, phone }) → { play(kind, data, R), still(kind, data, R, k), stop, dispose, busy, kind }
 *   kind: new | taken | task | wait | error | issue | done
 *   R — где сейчас блоки (прямоугольники относительно сцены игры), считает game.js
 */

/* ---------- персонажи ---------- */
const ROLES = {
  client: { shirt: '#14b8a6', dots: '#ccfbf1', pants: '#1e3a5f', skin: '#f2c9a0', hair: '#8b5a2b', hat: 'sun' },
  manager: { shirt: '#f97316', collar: '#ffffff', pants: '#2b2f3a', skin: '#d9a273', hair: '#1f2937', badge: true },
  mech: { shirt: '#1e3a8a', pants: '#1e3a8a', skin: '#c68b5a', hair: '#111827', hat: 'cap', overall: true },
  admin: { shirt: '#7c3aed', pants: '#2b2f3a', skin: '#e8b98f', hair: '#5b3a1e', glasses: true }
};
const INK = '#1f2937';
function face(mood, r) {
  const e = [];
  const eye = (x) => (mood === 'closed' || mood === 'wai'
    ? `<path d="M${x - 4} -100 q4 -5 8 0" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
    : `<circle cx="${x}" cy="-101" r="3.4" fill="${INK}"/><circle cx="${x + 1.2}" cy="-102.2" r="1.1" fill="#fff"/>`);
  e.push(eye(-8), eye(8));
  e.push({
    sad: '<path d="M-13 -109 l8 -3 M13 -109 l-8 -3" stroke="#3b2a1a" stroke-width="2.4" stroke-linecap="round"/>',
    shock: '<path d="M-13 -112 q4 -4 8 -1 M13 -112 q-4 -4 -8 -1" stroke="#3b2a1a" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    worried: '<path d="M-13 -108 l8 -4 M13 -108 l-8 -4" stroke="#3b2a1a" stroke-width="2.4" stroke-linecap="round"/>'
  }[mood] || '<path d="M-13 -109 h8 M5 -109 h8" stroke="#3b2a1a" stroke-width="2.2" stroke-linecap="round"/>');
  e.push({
    joy: '<path d="M-7 -91 q7 9 14 0 z" fill="#7f1d1d"/>',
    happy: '<path d="M-6 -91 q6 6 12 0" stroke="#7f1d1d" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    wai: '<path d="M-5 -91 q5 4 10 0" stroke="#7f1d1d" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    closed: '<path d="M-5 -91 q5 4 10 0" stroke="#7f1d1d" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    neutral: '<path d="M-5 -90 h10" stroke="#7f1d1d" stroke-width="2.4" stroke-linecap="round"/>',
    worried: '<path d="M-5 -89 q5 -3 10 0" stroke="#7f1d1d" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    sad: '<path d="M-6 -88 q6 -6 12 0" stroke="#7f1d1d" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    shock: '<ellipse cx="0" cy="-90" rx="4" ry="5" fill="#7f1d1d"/>'
  }[mood] || '');
  if (mood === 'joy' || mood === 'wai' || mood === 'happy') e.push('<circle cx="-13" cy="-94" r="3" fill="#f87171" opacity=".45"/><circle cx="13" cy="-94" r="3" fill="#f87171" opacity=".45"/>');
  if (r.glasses) e.push(`<rect x="-14" y="-106" width="11" height="9" rx="2" fill="none" stroke="${INK}" stroke-width="1.8"/><rect x="3" y="-106" width="11" height="9" rx="2" fill="none" stroke="${INK}" stroke-width="1.8"/><path d="M-3 -102 h6" stroke="${INK}" stroke-width="1.8"/>`);
  return e.join('');
}
// рука от плеча (sx, sy) под углом a (0 — вниз, 90 — вперёд, 180 — вверх)
const arm = (sx, sy, a, color, skin, item = '') => `<g transform="translate(${sx} ${sy}) rotate(${-a})"><rect x="-6" y="-2" width="12" height="30" rx="6" fill="${color}"/><circle cx="0" cy="31" r="6.5" fill="${skin}"/>${item}</g>`;
export const KEYS = '<g transform="translate(0 36)"><circle r="6" fill="none" stroke="#9ca3af" stroke-width="2.5"/><rect x="-2" y="4" width="4" height="13" fill="#d1d5db"/><rect x="2" y="12" width="4" height="3" fill="#d1d5db"/><rect x="-9" y="-2" width="7" height="9" rx="2" fill="#f97316"/></g>';
export const WRENCH = '<g transform="translate(0 30) rotate(20)"><rect x="-2.5" y="0" width="5" height="26" rx="2" fill="#9ca3af"/><path d="M-7 26 h14 v6 h-4 v-3 h-6 v3 h-4 z" fill="#9ca3af"/></g>';
export const SCROLL = '<g transform="translate(0 34) rotate(90)"><rect x="-4" y="-16" width="26" height="32" rx="3" fill="#fef3c7" stroke="#b45309" stroke-width="2"/><rect x="-7" y="-19" width="6" height="38" rx="3" fill="#d97706"/><path d="M4 -8 h12 M4 -2 h12 M4 4 h9" stroke="#b45309" stroke-width="1.6"/></g>';

/** Фигурка: role, x, y (ступни), s, pose, mood, flip (смотрит влево), lean (наклон, °), item (в руке) */
export function person(o) {
  const r = ROLES[o.role] || ROLES.client;
  const { x = 0, y = 0, s = 1, pose = 'stand', mood = 'happy', flip = false, lean = 0, step = 0 } = o;
  const p = [];
  const sitting = pose === 'sit' || pose === 'sitchin' || pose === 'ride';
  const walking = pose === 'walk' || pose === 'pull' || step;
  const sw = 14 * (step ? Math.sin(step) : 1);
  p.push(sitting
    ? `<rect x="-17" y="-34" width="32" height="13" rx="5" fill="${r.pants}"/><rect x="${pose === 'ride' ? 8 : 6}" y="-34" width="12" height="30" rx="5" fill="${r.pants}"/><rect x="-2" y="-34" width="12" height="30" rx="5" fill="${r.pants}" opacity=".9"/><rect x="-4" y="-6" width="18" height="7" rx="3" fill="#111827"/><rect x="6" y="-6" width="18" height="7" rx="3" fill="#111827"/>`
    : walking
      ? `<g transform="rotate(${sw.toFixed(1)} -8 -34)"><rect x="-15" y="-34" width="13" height="34" rx="5" fill="${r.pants}"/><rect x="-17" y="-6" width="19" height="7" rx="3" fill="#111827"/></g><g transform="rotate(${(-sw).toFixed(1)} 8 -34)"><rect x="2" y="-34" width="13" height="34" rx="5" fill="${r.pants}"/><rect x="0" y="-6" width="19" height="7" rx="3" fill="#111827"/></g>`
      : `<rect x="-16" y="-34" width="13" height="34" rx="5" fill="${r.pants}"/><rect x="3" y="-34" width="13" height="34" rx="5" fill="${r.pants}"/><rect x="-18" y="-6" width="17" height="7" rx="3" fill="#111827"/><rect x="1" y="-6" width="17" height="7" rx="3" fill="#111827"/>`);
  p.push(`<g transform="translate(0 ${sitting ? 4 : 0})">`);
  p.push(`<rect x="-24" y="-80" width="48" height="50" rx="10" fill="${r.shirt}"/>`);
  if (r.dots) for (const [dx, dy] of [[-14, -70], [8, -66], [-4, -52], [14, -44], [-16, -42], [2, -74]]) p.push(`<circle cx="${dx}" cy="${dy}" r="2.6" fill="${r.dots}"/>`);
  if (r.collar) p.push(`<path d="M-9 -80 l9 9 l9 -9 z" fill="${r.collar}"/><text x="0" y="-48" transform="${flip ? 'scale(-1 1)' : ''}" font-size="9" font-weight="900" fill="#fff" text-anchor="middle" font-family="Inter,system-ui,sans-serif">JET</text>`);
  if (r.badge) p.push('<rect x="8" y="-72" width="11" height="7" rx="1.5" fill="#fff"/>');
  if (r.overall) p.push('<rect x="-14" y="-62" width="28" height="22" rx="4" fill="#1d4ed8"/><circle cx="-10" cy="-70" r="2.4" fill="#fbbf24"/><circle cx="10" cy="-70" r="2.4" fill="#fbbf24"/>');
  if (o.role === 'client') p.push('<path d="M-17 -80 v40 M17 -80 v40" stroke="#7c2d12" stroke-width="4" opacity=".75"/>');
  const C = r.shirt, K = r.skin, it = o.item || '';
  const A = {
    stand: [arm(-24, -74, -12, C, K), arm(24, -74, 12, C, K)],
    wave: [arm(-24, -74, -12, C, K), arm(24, -74, 155, C, K)],
    wai: [`<path d="M-22 -72 q-6 18 12 16 M22 -72 q6 18 -12 16" stroke="${C}" stroke-width="12" fill="none" stroke-linecap="round"/><rect x="-6" y="-80" width="12" height="24" rx="6" fill="${K}"/><path d="M0 -79 v21" stroke="#00000033" stroke-width="1.2"/>`],
    pull: [arm(-24, -74, 75, C, K), arm(24, -74, 95, C, K)],
    give: [arm(-24, -74, -12, C, K), arm(24, -74, 92, C, K, it)],
    receive: [arm(-24, -74, 70, C, K), arm(24, -74, 80, C, K, it)],
    headgrab: [`<path d="M-22 -74 q-14 -14 -10 -36 M22 -74 q14 -14 10 -36" stroke="${C}" stroke-width="12" fill="none" stroke-linecap="round"/><circle cx="-24" cy="-108" r="6.5" fill="${K}"/><circle cx="24" cy="-108" r="6.5" fill="${K}"/>`],
    sit: [arm(-24, -74, 30, C, K), `<path d="M22 -72 q8 14 -10 14" stroke="${C}" stroke-width="12" fill="none" stroke-linecap="round"/><circle cx="8" cy="-58" r="6" fill="${K}"/><rect x="3" y="-62" width="10" height="7" rx="2" fill="#111827"/><circle cx="8" cy="-58.5" r="2.4" fill="#fde68a"/>`],
    sitchin: [arm(-24, -74, 20, C, K), `<path d="M22 -72 q10 4 -6 -14" stroke="${C}" stroke-width="12" fill="none" stroke-linecap="round"/><circle cx="12" cy="-86" r="6.5" fill="${K}"/>`],
    walk: [arm(-24, -74, -25, C, K), arm(24, -74, 25, C, K, it)],
    hold: [arm(-24, -74, 60, C, K), arm(24, -74, 70, C, K, it)],
    point: [arm(-24, -74, -12, C, K, it), arm(24, -74, 120, C, K)],
    ride: [arm(-24, -74, 70, C, K), arm(24, -74, 78, C, K)],
    salute: [arm(-24, -74, -12, C, K), `<path d="M22 -72 q14 -18 -4 -34" stroke="${C}" stroke-width="12" fill="none" stroke-linecap="round"/><circle cx="14" cy="-108" r="6.5" fill="${K}"/>`]
  }[pose] || [];
  const tilt = pose === 'wai' ? 'translate(0 5)' : pose === 'sitchin' ? 'rotate(8 0 -84)' : '';
  const head = [`<g transform="${tilt}">`, `<rect x="-22" y="-124" width="44" height="44" rx="11" fill="${K}"/>`];
  if (r.hat === 'sun') head.push('<ellipse cx="0" cy="-121" rx="34" ry="7" fill="#e7d3a1"/><rect x="-19" y="-140" width="38" height="20" rx="8" fill="#e7d3a1"/><rect x="-19" y="-126" width="38" height="5" fill="#ea580c"/>');
  else if (r.hat === 'cap') head.push(`<rect x="-23" y="-132" width="46" height="16" rx="7" fill="${r.shirt}"/><rect x="0" y="-121" width="30" height="6" rx="3" fill="${r.shirt}"/>`);
  else head.push(`<path d="M-23 -108 v-8 q0 -12 12 -12 h22 q12 0 12 12 v4 q-10 -8 -24 -6 q-14 2 -22 10 z" fill="${r.hair}"/>`);
  head.push(face(mood, r), '</g>');
  if (pose === 'wai') p.push(head.join(''), ...A); else p.push(...A, head.join(''));
  p.push('</g>');
  const shadow = `<ellipse cx="0" cy="2" rx="${pose === 'ride' ? 46 : 26}" ry="5" fill="#000" opacity=".22"/>`;
  let back = '', front = '';
  if (pose === 'ride') {   // скутер
    back = '<circle cx="-34" cy="-12" r="13" fill="#111827"/><circle cx="-34" cy="-12" r="5" fill="#9ca3af"/><path d="M-50 -30 q0 -16 20 -16 h30 q8 0 8 10 v10 z" fill="#e11d48"/><rect x="-40" y="-52" width="44" height="10" rx="5" fill="#111827"/>';
    front = '<rect x="-14" y="-12" width="52" height="8" rx="4" fill="#be123c"/><path d="M30 -8 l14 -52" stroke="#e11d48" stroke-width="16" stroke-linecap="round"/><circle cx="46" cy="-12" r="13" fill="#111827"/><circle cx="46" cy="-12" r="5" fill="#9ca3af"/><path d="M40 -64 l8 -10 h12" stroke="#111827" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="52" cy="-56" r="5" fill="#fde68a"/>';
  }
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${flip ? -s : s} ${s})">${shadow}<g transform="rotate(${lean.toFixed(1)})">${back}${p.join('')}${front}</g></g>`;
}

/* ---------- мелочи: карточка заявки, искры, монеты, «+1» ---------- */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cut = (v, n) => { const t = String(v || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
function reqCard(x, y, w, d, a = 1) {
  const h = Math.round(w * 0.3), f1 = Math.max(9, w * 0.075), f2 = Math.max(8, w * 0.066);
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})" opacity="${a.toFixed(2)}"><rect width="${w}" height="${h}" rx="${h * 0.2}" fill="#1f2735" stroke="#f97316" stroke-width="1.4"/><rect width="4" height="${h}" rx="2" fill="#f97316"/>
    <text x="${w * 0.06}" y="${h * 0.42}" font-size="${f1}" font-weight="800" fill="#fff" font-family="Inter,system-ui,sans-serif">${esc(d.no)} <tspan font-weight="500" fill="#94a3b8" font-size="${f2}">${esc(cut(d.ch, 26))}</tspan></text>
    <text x="${w * 0.06}" y="${h * 0.8}" font-size="${f2}" fill="#e2e8f0" font-family="Inter,system-ui,sans-serif">${esc(cut(d.what, 30))}</text></g>`;
}
const sparkle = (x, y, sc = 1, c = '#fbbf24') => `<path transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${sc.toFixed(2)})" d="M0 -10 L2.5 -2.5 L10 0 L2.5 2.5 L0 10 L-2.5 2.5 L-10 0 L-2.5 -2.5 Z" fill="${c}"/>`;
const coin = (x, y, sc = 1) => `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${sc})"><ellipse rx="9" ry="9" fill="#f2c94c" stroke="#b7791f" stroke-width="2"/><text y="4" font-size="10" font-weight="900" fill="#92400e" text-anchor="middle" font-family="Inter,system-ui,sans-serif">฿</text></g>`;
const zap = (x, y, sc, a) => `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${sc})" opacity="${a.toFixed(2)}"><path d="M0 0 l6 -14 l3 8 l8 -16" stroke="#fde047" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="17" cy="-22" r="3" fill="#fb923c"/></g>`;
const lines = (x, y, dir, sc) => [0, 1, 2].map((i) => `<path d="M${x.toFixed(1)} ${(y + i * 11 * sc).toFixed(1)} h${(dir * (26 - i * 5) * sc).toFixed(1)}" stroke="#cbd5e1" stroke-width="${3 * sc}" stroke-linecap="round" opacity="${0.8 - i * 0.2}"/>`).join('');
const glow = (r, a, c = '#fbbf24') => (r && a > 0.01 ? `<rect x="${(r.left - 4).toFixed(1)}" y="${(r.top - 4).toFixed(1)}" width="${(r.width + 8).toFixed(1)}" height="${(r.height + 8).toFixed(1)}" rx="10" fill="none" stroke="${c}" stroke-width="3" opacity="${a.toFixed(2)}"/>` : '');
const plus = (x, y, text, a, sz = 18, c = '#fbbf24') => (a > 0.01 ? `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${sz}" font-weight="900" fill="${c}" stroke="#111827" stroke-width="3" paint-order="stroke" text-anchor="middle" opacity="${a.toFixed(2)}" font-family="Inter,system-ui,sans-serif">${esc(text)}</text>` : '');
function tag(x, y, text, a, sz = 12) {
  if (a <= 0.01) return '';
  const w = Math.round(text.length * sz * 0.58 + 14);
  return `<g opacity="${a.toFixed(2)}"><rect x="${(x - w / 2).toFixed(1)}" y="${(y - sz - 6).toFixed(1)}" width="${w}" height="${sz + 10}" rx="${(sz + 10) / 2}" fill="#111827" stroke="#f87171" stroke-width="1.5"/><text x="${x.toFixed(1)}" y="${(y - 3).toFixed(1)}" font-size="${sz}" font-weight="800" fill="#fecaca" text-anchor="middle" font-family="Inter,system-ui,sans-serif">${esc(text)}</text></g>`;
}

/* ---------- время ---------- */
const lerp = (a, b, k) => a + (b - a) * k;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const seg = (k, a, b) => clamp((k - a) / (b - a), 0, 1);
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) ** 2) / 2);
const fade = (k, inEnd = 0.08, outStart = 0.9) => seg(k, 0, inEnd) * (1 - seg(k, outStart, 1));
const mid = (r) => (r ? [r.left + r.width / 2, r.top + r.height / 2] : null);

/* ---------- сценки ----------
 * c: { W, H, s, phone, R, d, edge, floor(y), cardW }
 * draw(k, t) → SVG; k — доля сценки (0…1), t — секунды от начала */
const SCENES = {
  // 1. Новая заявка: клиент приносит карточку к «Новым», карточка встаёт на место, клиент делает вай
  new(c) {
    const { s, R, d } = c;
    const row = R.card || R.tile.new || R.list;
    const to = R.tile.new || R.card || R.list || R.panel;
    const fy = c.floor(row ? row.bottom + 10 : c.H * 0.55);
    const x1 = c.edge - 44 * s, x0 = x1 - (c.phone ? 150 : 240);
    const cw = c.cardW;
    return { dur: 3.4, draw(k, t) {
      const out = [];
      const wk = ease(seg(k, 0, 0.42));
      const x = lerp(x0, x1, wk);
      const going = k < 0.42;
      const fly = ease(seg(k, 0.42, 0.66));
      // карточка: в руках у клиента → в «Новые»
      if (k < 0.7) {
        const hx = Math.min(x + 30 * s, c.edge - cw), hy = fy - 112 * s;
        const tw = to ? Math.min(to.width, cw) : cw * 0.6;
        const tx = to ? to.left + (to.width - tw) / 2 : hx, ty = to ? to.top + to.height / 2 - tw * 0.15 : hy;
        const w = lerp(cw, tw, fly);
        const cx = lerp(hx, tx, fly), cy = lerp(hy, ty, fly) - Math.sin(fly * Math.PI) * 40 * s;
        out.push(reqCard(cx, cy, w, d, 1 - seg(k, 0.62, 0.7)));
      }
      out.push(glow(to, seg(k, 0.6, 0.7) * (0.6 + 0.4 * Math.sin(t * 8))));
      const tm = mid(to);
      if (tm) out.push(plus(tm[0], to.top - 6 - 16 * seg(k, 0.66, 1), '+1', seg(k, 0.66, 0.72) * (1 - seg(k, 0.95, 1))));
      const pose = going ? 'pull' : k < 0.66 ? 'wave' : 'wai';
      out.push(person({ role: 'client', x, y: fy - (going ? Math.abs(Math.sin(t * 11)) * 4 * s : 0), s, pose, mood: k < 0.66 ? 'joy' : 'wai', step: going ? t * 11 : 0 }));
      if (k > 0.66) for (const [dx, dy, ph] of [[-46, -128, 0], [42, -138, 1.7], [50, -70, 3.1]]) out.push(sparkle(x + dx * s, fy + dy * s, s * (0.6 + 0.4 * Math.abs(Math.sin(t * 6 + ph)))));
      return out.join('');
    } };
  },
  // 2. Заявку взяли: менеджер подходит, берёт карточку, она уезжает в «в работе» +1
  taken(c) {
    const { s, R, d } = c;
    const row = R.card || R.tile.new || R.list;
    const to = R.tile.work || R.card || R.list || R.panel;
    const fy = c.floor(row ? row.bottom + 10 : c.H * 0.55);
    const xc = c.edge - 40 * s, xm = xc - 96 * s, x0 = xm - (c.phone ? 130 : 210);
    const cw = c.cardW * 0.72;
    return { dur: 3.4, draw(k, t) {
      const out = [];
      const wk = ease(seg(k, 0, 0.32));
      const x = lerp(x0, xm, wk);
      const walking = k < 0.32;
      // карточка: у клиента → у менеджера → в «в работе»
      if (k < 0.76) {
        const cH = [xc - 30 * s - cw, fy - 96 * s], mH = [xm + 30 * s, fy - 96 * s];
        const pass = ease(seg(k, 0.34, 0.5)), fly = ease(seg(k, 0.52, 0.74));
        let px = lerp(cH[0], mH[0] - cw * 0.3, pass), py = lerp(cH[1], mH[1], pass);
        let w = cw;
        if (to && fly > 0) {
          const tw = Math.min(to.width, cw);
          px = lerp(px, to.left + (to.width - tw) / 2, fly); py = lerp(py, to.top + to.height / 2 - tw * 0.15, fly) - Math.sin(fly * Math.PI) * 30 * s;
          w = lerp(cw, tw, fly);
        }
        out.push(reqCard(px, py, w, d, 1 - seg(k, 0.7, 0.76)));
      }
      out.push(glow(to, seg(k, 0.68, 0.76) * (0.6 + 0.4 * Math.sin(t * 8))));
      const tm = mid(to);
      if (tm) out.push(plus(tm[0], to.top - 6 - 16 * seg(k, 0.74, 1), '+1', seg(k, 0.74, 0.8) * (1 - seg(k, 0.95, 1))));
      const ca = 1 - seg(k, 0.78, 0.9);
      if (ca > 0.01) out.push(`<g opacity="${ca.toFixed(2)}">${person({ role: 'client', x: xc, y: fy, s, flip: true, pose: k < 0.34 ? 'hold' : k < 0.5 ? 'give' : 'wave', mood: 'joy' })}</g>`);
      out.push(person({ role: 'manager', x, y: fy - (walking ? Math.abs(Math.sin(t * 11)) * 4 * s : 0), s, pose: walking ? 'walk' : k < 0.52 ? 'receive' : k < 0.76 ? 'stand' : 'wave', mood: walking ? 'happy' : 'joy', step: walking ? t * 11 : 0 }));
      return out.join('');
    } };
  },
  // 3. Задача: админ выходит из «Staff only» со свитком, вручает — свиток разворачивается в карточку задачи
  task(c) {
    const { s, R, d } = c;
    const box = R.inbox || R.head;
    const fy = c.floor((box ? box.bottom : c.H * 0.3) + 150 * s);
    const xr = clamp(box ? box.left + Math.min(box.width, 280) + 70 * s : c.W * 0.4, 60 * s, c.edge - 60 * s);
    const xa1 = xr - 92 * s;
    const start = R.door && R.door.x > -20 && R.door.x < c.W + 20 && R.door.y > 0 && R.door.y < c.H ? R.door : { x: -50, y: fy };
    const pw = c.phone ? 170 : 240, ph = c.phone ? 52 : 66;
    const px = box ? clamp(box.left, 8, c.W - pw - 8) : xr - pw / 2, py = box ? box.bottom + 8 : fy - 220 * s;
    return { dur: 3.9, draw(k, t) {
      const out = [];
      const wk = ease(seg(k, 0, 0.4));
      const ax = lerp(start.x, xa1, wk), ay = lerp(start.y, fy, wk);
      const walking = k < 0.4;
      // свиток летит к «Входящим» и разворачивается
      const fly = ease(seg(k, 0.56, 0.7)), open = ease(seg(k, 0.68, 0.8));
      if (k >= 0.56 && k < 0.98) {
        if (open <= 0) {
          const sx = lerp(xr - 30 * s, px + 10, fly), sy = lerp(fy - 100 * s, py + ph / 2, fly) - Math.sin(fly * Math.PI) * 40 * s;
          out.push(`<g transform="translate(${sx.toFixed(1)} ${sy.toFixed(1)}) scale(${(s * 1.4).toFixed(2)})">${SCROLL}</g>`);
        } else {
          const w = lerp(18, pw, open), a = 1 - seg(k, 0.93, 0.98);
          out.push(`<g opacity="${a.toFixed(2)}"><rect x="${px}" y="${py}" width="${w.toFixed(1)}" height="${ph}" rx="8" fill="#fef3c7" stroke="#b45309" stroke-width="2"/><rect x="${(px - 4).toFixed(1)}" y="${py - 3}" width="8" height="${ph + 6}" rx="4" fill="#d97706"/><rect x="${(px + w - 4).toFixed(1)}" y="${py - 3}" width="8" height="${ph + 6}" rx="4" fill="#d97706"/>`);
          if (open > 0.85) {
            const f = c.phone ? 10 : 12;
            (d.paper || []).slice(0, 3).forEach((line, i) => out.push(`<text x="${px + 12}" y="${py + f + 6 + i * (f + 5)}" font-size="${i ? f - 1 : f}" font-weight="${i ? 500 : 800}" fill="${i ? '#78350f' : '#7c2d12'}" font-family="Inter,system-ui,sans-serif">${esc(cut(line, c.phone ? 26 : 36))}</text>`));
          }
          out.push('</g>');
        }
      }
      // кому задача — стоит и ждёт, потом «принял»
      const ra = seg(k, 0, 0.12);
      out.push(`<g opacity="${ra.toFixed(2)}">${person({ role: d.to || 'manager', x: xr, y: fy, s, flip: true, pose: k < 0.42 ? 'stand' : k < 0.58 ? 'receive' : k < 0.8 ? 'stand' : 'salute', mood: k < 0.8 ? 'happy' : 'joy' })}</g>`);
      if (k > 0.8) out.push(sparkle(xr + 34 * s, fy - 140 * s, s * (0.6 + 0.4 * Math.abs(Math.sin(t * 6)))));
      const aa = 1 - seg(k, 0.84, 0.96);
      if (aa > 0.01) out.push(`<g opacity="${aa.toFixed(2)}">${person({ role: 'admin', x: ax, y: ay - (walking ? Math.abs(Math.sin(t * 11)) * 4 * s : 0), s, flip: start.x > xa1, pose: walking ? 'walk' : k < 0.58 ? 'give' : 'stand', mood: 'happy', item: k < 0.56 ? SCROLL : '', step: walking ? t * 11 : 0 })}</g>`);
      return out.join('');
    } };
  },
  // 4. Долгое ожидание: клиент на лавке у своей карточки; 15 мин — на часы, 40 — подпёр щёку, 1 ч+ — тучка
  wait(c) {
    const { s, R, d } = c;
    const row = R.card || R.tile.new || R.list;
    const lvl = d.level || 1;
    // над головой — подпись (и тучка): место под ними, чтобы не залезать на верхнюю панель
    const fy = c.floor(row ? row.bottom + 8 : c.H * 0.55, (lvl >= 3 ? 196 : 150) + 34 / s);
    const xb = c.edge - 70 * s;
    return { dur: 3.2, draw(k, t) {
      const a = fade(k, 0.12, 0.86);
      const out = [`<g opacity="${a.toFixed(2)}">`];
      // лавка
      out.push(`<rect x="${(xb - 60 * s).toFixed(1)}" y="${(fy - 30 * s).toFixed(1)}" width="${(120 * s).toFixed(1)}" height="${(9 * s).toFixed(1)}" rx="${3 * s}" fill="#a16207"/><rect x="${(xb - 50 * s).toFixed(1)}" y="${(fy - 22 * s).toFixed(1)}" width="${(7 * s).toFixed(1)}" height="${(22 * s).toFixed(1)}" fill="#78350f"/><rect x="${(xb + 43 * s).toFixed(1)}" y="${(fy - 22 * s).toFixed(1)}" width="${(7 * s).toFixed(1)}" height="${(22 * s).toFixed(1)}" fill="#78350f"/>`);
      const sway = lvl > 1 ? Math.sin(t * 2.2) * 2 : 0;
      out.push(person({ role: 'client', x: xb, y: fy - 4 * s, s, pose: lvl === 1 ? 'sit' : 'sitchin', mood: lvl === 1 ? 'neutral' : lvl === 2 ? 'worried' : 'sad', lean: sway }));
      if (lvl >= 3) {
        const cx = xb, cy = fy - 168 * s;
        out.push(`<g fill="#64748b"><ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${32 * s}" ry="${13 * s}"/><ellipse cx="${(cx - 16 * s).toFixed(1)}" cy="${(cy - 8 * s).toFixed(1)}" rx="${16 * s}" ry="${12 * s}"/><ellipse cx="${(cx + 12 * s).toFixed(1)}" cy="${(cy - 11 * s).toFixed(1)}" rx="${18 * s}" ry="${14 * s}"/></g>`);
        for (let i = 0; i < 4; i++) {
          const ph = ((t * 1.6 + i * 0.27) % 1);
          out.push(`<path d="M${(cx - 22 * s + i * 14 * s).toFixed(1)} ${(cy + 12 * s + ph * 26 * s).toFixed(1)} l${-2 * s} ${6 * s}" stroke="#93c5fd" stroke-width="${2 * s + 0.6}" stroke-linecap="round" opacity="${(1 - ph).toFixed(2)}"/>`);
        }
      }
      if (d.ageText) out.push(tag(xb, fy - (lvl >= 3 ? 196 : 150) * s, d.ageText, 1, c.phone ? 10 : 12));
      out.push('</g>');
      return out.join('');
    } };
  },
  // 5. Ошибка: механик у блока «ошибки» — искры, хватается за голову, показывает ключом «вот, открой»
  error(c) {
    const { s, R } = c;
    const L = R.lamps || R.inbox;
    const fy = L ? clamp(L.top - 2, 150 * s, c.H - 4) : c.floor(c.H * 0.6);
    const x = L ? clamp(L.right + 34 * s, 40 * s, c.W - 40 * s) : c.edge - 60 * s;
    return { dur: 3.4, draw(k, t) {
      const out = [];
      const a = fade(k, 0.1, 0.9);
      const burst = seg(k, 0.25, 0.62);
      out.push(glow(L, (k > 0.22 ? 0.55 + 0.45 * Math.sin(t * 10) : 0) * (1 - seg(k, 0.9, 1)), '#ef4444'));
      if (L && burst > 0 && burst < 1) {
        for (let i = 0; i < 4; i++) {
          const ph = (burst * 2.4 + i * 0.31) % 1;
          out.push(zap(L.left + (0.2 + 0.2 * i) * L.width, L.top - 4 - ph * 26 * s, s * 1.1, 1 - ph));
        }
      }
      const pose = k < 0.25 ? 'stand' : k < 0.62 ? 'headgrab' : 'point';
      out.push(`<g opacity="${a.toFixed(2)}">${person({ role: 'mech', x, y: fy, s, flip: true, pose, mood: k < 0.25 ? 'neutral' : k < 0.62 ? 'shock' : 'worried', item: pose === 'point' ? WRENCH : '' })}</g>`);
      return out.join('');
    } };
  },
  // 6. Выдача: менеджер отдаёт ключи, клиент садится на скутер и уезжает за край — «в аренде» +1
  issue(c) {
    const { s, R } = c;
    const row = R.card || R.tile.rent || R.list;
    const to = R.tile.rent;
    const fy = c.floor(row ? row.bottom + 10 : c.H * 0.6);
    const xc = c.edge - 46 * s, xm = xc - 100 * s;
    return { dur: 3.6, draw(k, t) {
      const out = [];
      const ride = ease(seg(k, 0.46, 0.9));
      const x = lerp(xc, -120, ride * ride);
      out.push(glow(to, seg(k, 0.55, 0.62) * (0.6 + 0.4 * Math.sin(t * 8))));
      const tm = mid(to);
      if (tm) out.push(plus(tm[0], to.top - 6 - 16 * seg(k, 0.6, 1), '+1', seg(k, 0.6, 0.66) * (1 - seg(k, 0.95, 1))));
      const ma = 1 - seg(k, 0.86, 0.98);
      out.push(`<g opacity="${ma.toFixed(2)}">${person({ role: 'manager', x: xm, y: fy, s, pose: k < 0.2 ? 'give' : k < 0.46 ? 'stand' : 'wave', mood: 'joy', item: k < 0.18 ? KEYS : '' })}</g>`);
      if (k < 0.3) out.push(sparkle(xm + 52 * s, fy - 96 * s, s * (0.5 + 0.4 * Math.abs(Math.sin(t * 7)))));
      if (k < 0.3) out.push(person({ role: 'client', x: xc, y: fy, s, flip: true, pose: 'receive', mood: 'joy', item: k >= 0.18 ? KEYS : '' }));
      else if (x > -100) {
        if (ride > 0.02) out.push(lines(x + 60 * s, fy - 46 * s, 1, s * 1.3));
        out.push(person({ role: 'client', x, y: fy - (ride > 0 ? Math.abs(Math.sin(t * 16)) * 2 * s : 0), s, flip: true, pose: 'ride', mood: 'joy' }));
      }
      return out.join('');
    } };
  },
  // 7. Завершено: клиент возвращает ключи, вай; монеты в кассу (если деньги видны), «заверш.» +1
  done(c) {
    const { s, R, d } = c;
    const row = R.card || R.tile.done || R.list;
    const to = R.tile.done;
    const fy = c.floor(row ? row.bottom + 10 : c.H * 0.6);
    const xm = c.edge - 46 * s, xc = xm - 100 * s;
    const cash = d.thb && R.money ? R.money : null;
    return { dur: 3.9, draw(k, t) {
      const out = [];
      const a = fade(k, 0.08, 0.9);
      out.push(glow(to, seg(k, 0.6, 0.66) * (0.6 + 0.4 * Math.sin(t * 8))));
      const tm = mid(to);
      if (tm) out.push(plus(tm[0], to.top - 6 - 16 * seg(k, 0.64, 1), '+1', seg(k, 0.64, 0.7) * (1 - seg(k, 0.95, 1))));
      out.push(`<g opacity="${a.toFixed(2)}">`);
      out.push(person({ role: 'client', x: xc, y: fy, s, pose: k < 0.3 ? 'give' : k < 0.75 ? 'wai' : 'wave', mood: k < 0.3 ? 'happy' : k < 0.75 ? 'wai' : 'joy', item: k < 0.18 ? KEYS : '' }));
      out.push(person({ role: 'manager', x: xm, y: fy, s, flip: true, pose: k < 0.3 ? 'receive' : 'stand', mood: k < 0.3 ? 'happy' : 'closed', item: k >= 0.18 && k < 0.3 ? KEYS : '' }));
      if (k > 0.3 && k < 0.75) out.push(sparkle((xc + xm) / 2, fy - 130 * s, s * (0.6 + 0.4 * Math.abs(Math.sin(t * 6)))));
      out.push('</g>');
      // монеты летят в кассу — только если деньги этому сотруднику видны (решает game.js)
      if (cash) {
        const [mx, my] = mid(cash);
        for (let i = 0; i < 3; i++) {
          const f = ease(seg(k, 0.5 + i * 0.06, 0.74 + i * 0.06));
          if (f <= 0 || f >= 1) continue;
          const sx = xc + 10 * s, sy = fy - 90 * s;
          out.push(coin(lerp(sx, mx, f), lerp(sy, my, f) - Math.sin(f * Math.PI) * 60 * s, c.phone ? 0.8 : 1));
        }
        out.push(plus(mx, cash.bottom + 18 + 8 * (1 - seg(k, 0.78, 0.86)), d.thbText || '', seg(k, 0.78, 0.84) * (1 - seg(k, 0.96, 1)), c.phone ? 13 : 16, '#4ade80'));
      }
      return out.join('');
    } };
  }
};
export const SCENE_KINDS = Object.keys(SCENES);

export function createEmo({ host, phone }) {
  const el = document.createElement('div');
  el.className = 'emo';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  host.append(el);
  const svg = el.firstChild;
  let cur = null, raf = 0;

  function stop() {
    cancelAnimationFrame(raf);
    svg.innerHTML = '';
    if (cur) { const r = cur.resolve; cur = null; r(false); }
  }
  /** Сценка под размеры сцены: { sc, dur } (или null) */
  function build(kind, data, R) {
    if (!SCENES[kind]) return null;
    const W = Math.max(1, R.W), H = Math.max(1, R.H);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', String(W)); svg.setAttribute('height', String(H));
    const s = phone ? 0.34 : 0.5;
    const bottom = (R.dash ? R.dash.top : H) - 4;
    const c = {
      W, H, s, phone, R, d: data || {},
      // правый край свободного места: панель, а на телефоне без панели — кнопки ✕ и ＋ у края
      edge: R.panel ? R.panel.left - 6 : W - (phone ? 72 : 16),
      floor: (y, room = 144) => clamp(y, Math.min((R.head ? R.head.bottom : 0) + room * s, bottom), bottom),
      cardW: phone ? 118 : 168
    };
    const sc = SCENES[kind](c);
    return { sc, dur: sc.dur * (phone ? 0.75 : 1) };
  }
  /** Сыграть сценку; R — прямоугольники блоков (относительно сцены). Готово → true, прервали → false */
  function play(kind, data, R) {
    stop();
    const b = build(kind, data, R);
    if (!b) return Promise.resolve(false);
    const { sc, dur } = b;
    return new Promise((resolve) => {
      cur = { kind, resolve };
      const t0 = performance.now();
      const step = (now) => {
        if (!cur) return;
        const t = (now - t0) / 1000, k = Math.min(1, t / dur);
        svg.innerHTML = sc.draw(k, t);
        if (k < 1) { raf = requestAnimationFrame(step); return; }
        svg.innerHTML = '';
        cur = null;
        resolve(true);
      };
      raf = requestAnimationFrame(step);
    });
  }
  /** Один неподвижный кадр сценки (k от 0 до 1) — для проверки картинки; убирает stop() */
  function still(kind, data, R, k) {
    stop();
    const b = build(kind, data, R);
    svg.innerHTML = b ? b.sc.draw(clamp(k, 0, 1), k * b.dur) : '';
    return Boolean(b);
  }
  function dispose() { stop(); el.remove(); }
  return { play, still, stop, dispose, busy: () => Boolean(cur), kind: () => (cur ? cur.kind : null) };
}
