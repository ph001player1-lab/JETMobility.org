/**
 * Страница /tv — экран для телевизора в офисе: видео на две трети и заявки на треть, только видео или только табло.
 * Данные и правила табло — ../monitor.js, ролик и музыка — ../tvMedia.js; вид — web/site/tv.js (заявки),
 * tvplay.js (видео, музыка и меню с пульта) и tv.css. Меню меняет только показ: в портал отсюда ничего не уходит.
 * Браузеры телевизоров старые, поэтому страница простая: без новых возможностей языка.
 * Поисковикам закрыта всегда, даже когда сам сайт откроют.
 */
import { SITE_CSP } from './common.js';
import { assetUrl, tvVersion } from './assets.js';
import { qrSvg } from '../docs/qr.js';
import { ARRIVED_TEXT } from '../botArrived.js';

export const TV_PATH = /^\/tv\/?$/i;

/** Скачанные ролик и музыка играют из памяти телевизора — это адреса blob: */
const TV_CSP = `${SITE_CSP}; media-src 'self' blob:`;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function tvPage(brand) {
  const digits = String(brand.whatsapp || '').replace(/\D/g, '');
  // Код открывает переписку с номером компании: пишет клиент, не мы
  const qr = digits ? qrSvg(`https://wa.me/${digits}?text=${encodeURIComponent(ARRIVED_TEXT)}`) : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>JET Mobility – office board</title>
<meta name="robots" content="noindex, nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/${esc(brand.assets)}/icon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/${esc(brand.assets)}/icon-192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="/${esc(brand.assets)}/apple-touch-icon.png">
<link rel="stylesheet" href="${esc(assetUrl('tv.css'))}">
</head>
<body data-v="${esc(tvVersion())}">
<div id="screen">
<div id="tv">
<div id="top"><div class="name">JET <span>Mobility</span></div><div id="note"></div><div id="clock"></div></div>
<div id="cols">
<div class="col" id="requests"><h2>Requests<span>Заявки</span></h2><div class="list"></div></div>
<div class="col" id="pickups"><h2>Pick-up today<span>Выдача сегодня</span></h2><div class="list"></div></div>
<div class="col" id="returns"><h2>Return today<span>Возврат сегодня</span></h2><div class="list"></div></div>
</div>
<div id="foot"><div id="sums"></div>${qr ? `<div id="here"><div>Are you in the office? Scan and send<span>Вы в офисе? Наведите телефон и отправьте</span></div><div class="qr">${qr}</div></div>` : ''}</div>
</div>
<div id="stage"></div>
<div id="side"><div class="head"><div class="name">JET <span>Mobility</span></div><b></b></div><div id="wait"></div><div id="plan"></div></div>
<div id="strip"></div>
<div id="playing"></div>
<div id="menu"></div>
</div>
<script src="${esc(assetUrl('tv.js'))}"></script>
<script src="${esc(assetUrl('tvplay.js'))}"></script>
</body>
</html>
`;
}

export function sendTv(req, res, brand) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': TV_CSP,
    'X-Robots-Tag': 'noindex, nofollow'
  });
  res.end(req.method === 'HEAD' ? undefined : tvPage(brand));
}
