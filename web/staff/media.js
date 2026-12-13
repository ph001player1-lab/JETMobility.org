/**
 * Фото и видео из рабочей группы (Аналитик, «Журнал группы»), решение владельца 13.12:
 * видео — кадр со значком ▶, по нажатию играет поверх страницы (тот же просмотр, что у фото);
 * счётчик — сколько на самом деле фото и видео; если файла нет — честно почему.
 * window.WaMedia.tiles(files, esc) → плитки; .counts(photos, videos) → «📷 2 · 🎬 1»;
 * .missing(reason, t) → строка «почему нет» или ''.
 */
(() => {
  const url = (id) => `/api/staff/journal/media?id=${encodeURIComponent(String(id))}`;
  const isVideo = (m) => String(m?.mime || '').startsWith('video/');
  const tiles = (files, esc) => (files || []).map((m) => (isVideo(m)
    ? `<button type="button" class="wa-vid" data-video="${esc(url(m.id))}" aria-label="▶"><video preload="metadata" muted playsinline src="${esc(url(m.id))}#t=0.3"></video><span class="wa-vid__play" aria-hidden="true">▶</span></button>`
    : `<img data-zoom src="${esc(url(m.id))}" alt="" loading="lazy">`)).join('');
  const counts = (photos, videos) => [photos ? `📷 ${photos}` : '', videos ? `🎬 ${videos}` : ''].filter(Boolean).join(' · ');
  // Почему файла нет: выгрузка чата, срок хранения, нет права, не дошёл до портала
  const missing = (reason, t) => (reason ? t(`wm.missing.${reason}`) : '');
  window.WaMedia = { tiles, counts, missing, isVideo, url };
})();
