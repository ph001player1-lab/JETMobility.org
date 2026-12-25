/* «📋 Инвентаризация» парка по фото (решение владельца 25.12).
 *
 * Где: кнопка в «Парке» и в «🏠 Мой день» (и строка-напоминание по вторникам и пятницам). Прошли по салону и цеху,
 * сняли номера, загрузили все фото разом — с телефона или компьютера, можно частями и вдвоём. ИИ читает номера,
 * портал сверяет с тем, что должно стоять у нас. Сверху одна строка: «✅ Сошлось: 47 из 47» или «⚠ Не сошлось: 3»,
 * ниже — группы и подписи к каждому фото. Статусы техники не меняются; расхождения после завершения
 * Аналитик ищет в отчётах и спрашивает в рабочей группе. Сервер: server/src/inventory.js (/api/staff/inventory…).
 */
(function () {
  'use strict';

  const POLL_MS = 2500;
  const UPLOADS = 2;     // столько готовых фото отправляем одновременно; уменьшаем строго по одному — память телефона
  const TRIES = 3;       // столько раз пробуем каждое фото, прежде чем показать, что не вышло
  const RAW_MAX = 3.6e6; // телефон не смог уменьшить фото — такое (JPEG) отправляем как есть

  function create(ctx) {
    const { api, t, esc } = ctx;
    // place: открытое поле «где стоит» ({ id, a, note }); more: показать выбор из всего парка у этой таблички
    const st = { data: null, id: 0, loading: false, failed: false, timer: null, msg: null, queue: [], ready: [], waiting: 0, preparing: false, sending: 0, total: 0, sent: 0, lost: [], inputs: [], place: null, more: '', busy: false, finishing: false };
    const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '…');
    const local = (iso) => new Date(iso).toLocaleString(ctx.locale(), { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const tOr = (key, fallback) => { const v = t(key); return v === key ? fallback : v; };
    const car = (x) => `${x.model || ''} #${x.plate}`.trim();
    const src = (id, small) => `${ctx.apiBase}/inventory/photo?id=${id}${small ? '&s=1' : ''}`;
    const canUse = () => Boolean(ctx.canUse?.());

    /* ------------------------------------------------------------ Данные */

    async function load() {
      if (st.loading) return;
      st.loading = true;
      try {
        st.data = await api(`/inventory${st.id ? `?id=${st.id}` : ''}`);
        st.failed = false;
      } catch { st.failed = true; }
      st.loading = false;
      paint();
      plan();
    }
    function plan() {
      clearTimeout(st.timer);
      if (!isOpen()) return;
      const v = st.data?.view;
      if (v?.reading || working()) st.timer = setTimeout(load, POLL_MS);
      // Идущую могут дополнять вдвоём — изредка обновлять и без своих загрузок
      else if (v?.open) st.timer = setTimeout(load, 15000);
    }
    const dlgEl = () => document.getElementById('stk-modal');
    const isOpen = () => Boolean(dlgEl()?.open);

    function modalEl() {
      let dlg = dlgEl();
      if (dlg) return dlg;
      dlg = document.createElement('dialog');
      dlg.id = 'stk-modal';
      dlg.className = 'sheet stk-modal';
      dlg.addEventListener('close', () => { clearTimeout(st.timer); st.msg = null; st.place = null; st.more = ''; ctx.afterChange?.(); });
      document.body.appendChild(dlg);
      return dlg;
    }
    function open(id = 0) {
      st.id = Number(id) || 0;
      const dlg = modalEl();
      paint();
      if (!dlg.open) dlg.showModal();
      load();
    }

    /* ------------------------------------------------------------ Загрузка фото */

    const pause = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
    const why = (code, err) => Object.assign(new Error(err?.message || code), { code, cause: err });
    const working = () => Boolean(st.preparing || st.sending || st.waiting || st.queue.length || st.ready.length);

    /**
     * Выбор фото (или камера). Поле своё на каждый выбор и живёт до конца загрузки: окно перерисовывается,
     * пока сотрудник отмечает фото, и прежнее поле терялось; очищенное поле — телефон закрывает доступ к файлам
     */
    function choose(camera) {
      for (const old of st.inputs) if (!old.files?.length) old.remove();
      st.inputs = st.inputs.filter((x) => x.files?.length);
      const el = document.createElement('input');
      el.type = 'file';
      el.accept = 'image/*';
      if (camera) el.setAttribute('capture', 'environment'); else el.multiple = true;
      el.hidden = true;
      el.addEventListener('change', () => upload(el.files));
      document.body.appendChild(el);
      st.inputs.push(el);
      el.click();
    }

    /** files — выбранные файлы; again — то, что не загрузилось в прошлый раз */
    function upload(files, again = null) {
      const list = again || [...(files || [])].filter((f) => f && (/^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name || ''))).map((file) => ({ file }));
      if (!list.length) return;
      // Прошлые незагруженные — следом за новыми; к которым телефон закрыл доступ, выбирают заново
      if (!again) list.push(...st.lost.splice(0).filter((x) => reasonOf(x.err) !== 'read'));
      const max = st.data?.max || 150;
      st.msg = list.length > max ? { error: true, text: t('stk.tooMany', { n: max }) } : null;
      // Смотрели прошлую — фото идут в новую (или в ту, что уже начата)
      st.id = 0;
      for (const item of list.slice(0, max)) { item.tries = 0; (item.blob ? st.ready : st.queue).push(item); }
      st.total += Math.min(list.length, max);
      paint();
      go();
    }
    /** Два шага: уменьшаем фото строго по одному (память телефона), готовые отправляем по два */
    function go() {
      if (!st.preparing && st.queue.length) prepareAll();
      while (st.sending < UPLOADS && st.ready.length) sendAll();
      if (!working() && st.total) finished();
    }
    async function prepareAll() {
      st.preparing = true;
      while (st.queue.length) {
        const item = st.queue.shift();
        try {
          item.blob = await prepare(item.file);
          st.ready.push(item);
          if (st.sending < UPLOADS) sendAll();
        } catch (err) { failed(item, err, st.queue); }
      }
      st.preparing = false;
      go();
    }
    async function sendAll() {
      st.sending += 1;
      while (st.ready.length) {
        const item = st.ready.shift();
        try {
          const blob = item.blob;
          const r = await ctx.uploadImage('/inventory/photo', blob);
          st.sent += 1;
          if (!r.same) ctx.makeThumb(blob).then((small) => small && ctx.uploadImage(`/inventory/thumb?id=${r.id}`, small)).catch(() => { /* без маленькой копии покажем само фото */ });
        } catch (err) { failed(item, err.code || err.status ? err : why('net', err), st.ready); }
        paint();
      }
      st.sending -= 1;
      go();
    }

    /**
     * Файл → снимок для отправки. Сначала забираем файл целиком: телефон открывает доступ к выбранным фото ненадолго,
     * и прочитать их надо сразу, а не когда до них дойдёт очередь отправки
     */
    async function prepare(file) {
      let copy;
      try { copy = new File([await file.arrayBuffer()], file.name || 'photo.jpg', { type: file.type, lastModified: file.lastModified }); } catch (err) { throw why('read', err); }
      let trouble = null;
      try {
        const blob = await ctx.prepareShot(copy);
        if (blob) return blob;
      } catch (err) { trouble = err; }
      const head = new Uint8Array(await copy.slice(0, 2).arrayBuffer());
      if (head[0] === 0xff && head[1] === 0xd8 && copy.size <= RAW_MAX) return copy.slice(0, copy.size, 'image/jpeg');
      throw why('open', trouble);
    }

    /** Не вышло: ещё раз через паузу (в конец очереди), после третьей попытки — в список незагруженных с причиной */
    function failed(item, err, queue) {
      item.err = err;
      item.tries += 1;
      // Отказ сервера по делу (лишнее фото, не фото) повтор не исправит
      const final = err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
      if (final || item.tries >= TRIES) { st.lost.push(item); return; }
      st.waiting += 1;
      pause(item.tries * 1500).then(() => { st.waiting -= 1; queue.push(item); go(); });
    }
    const reasonOf = (err) => (['read', 'open', 'net'].includes(err?.code) ? err.code : err?.status >= 500 || !err?.code ? 'server' : err.code);

    async function finished() {
      const lost = st.lost;
      st.total = 0;
      st.sent = 0;
      for (const el of st.inputs) el.remove();
      st.inputs = [];
      if (lost.length) {
        const count = {};
        for (const x of lost) { const r = reasonOf(x.err); count[r] = (count[r] || 0) + 1; }
        const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
        st.msg = { error: true, text: `${t('stk.upFail', { n: lost.length })} ${tOr(`stk.why.${top}`, tOr(`stk.err.${top}`, t('stk.err.other')))}`, choose: top === 'read' };
        // Причина — в журнал сервера: без неё с телефона не видно, что помешало
        const e = lost[0].err?.cause || lost[0].err;
        api('/inventory/trouble', { method: 'POST', body: { lost: lost.length, count, error: `${e?.name || ''}: ${e?.message || ''}`, mb: Math.round(Math.max(...lost.map((x) => x.file.size || 0)) / 1e5) / 10 } }).catch(() => { /* нет связи — не важно */ });
      }
      paint();
      await load();
    }
    window.addEventListener('beforeunload', (event) => { if (working()) { event.preventDefault(); event.returnValue = ''; } });

    /* ------------------------------------------------------------ Вид */

    function paint() {
      const dlg = dlgEl();
      if (!dlg) return;
      const top = dlg.scrollTop;
      const wasOpen = [...dlg.querySelectorAll('details[data-stk-box]')].filter((x) => x.open).map((x) => x.dataset.stkBox);
      const wasShut = [...dlg.querySelectorAll('details[data-stk-box]')].filter((x) => !x.open).map((x) => x.dataset.stkBox);
      const typed = dlg.querySelector('[data-stk-note]');
      if (typed && st.place) st.place.note = typed.value;
      const focus = typed && document.activeElement === typed ? [typed.selectionStart, typed.selectionEnd] : null;
      dlg.innerHTML = html();
      for (const box of dlg.querySelectorAll('details[data-stk-box]')) {
        if (wasOpen.includes(box.dataset.stkBox)) box.open = true;
        if (wasShut.includes(box.dataset.stkBox)) box.open = false;
      }
      dlg.scrollTop = top;
      if (focus) { const el = dlg.querySelector('[data-stk-note]'); el?.focus({ preventScroll: true }); el?.setSelectionRange(...focus); }
    }

    function html() {
      const d = st.data;
      const v = d?.view;
      const old = v && !v.open;
      const head = `<div class="sheet__head"><h2>📋 ${esc(t('stk.title'))}</h2><button type="button" class="btn btn--small" data-stk-close aria-label="${esc(t('vh.close'))}">✕</button></div>`;
      const msg = st.msg ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}${st.lost.length && !working() ? ` <button type="button" class="link" ${st.msg.choose ? 'data-stk-pick="files"' : 'data-stk-again'}>↻ ${esc(t(st.msg.choose ? 'stk.pickAgain' : 'stk.sendAgain'))}</button>` : ''}</p>` : '';
      let body;
      if (st.failed && !d) body = `<p class="empty">${esc(t('app.loadFailed'))}</p>`;
      else if (!d) body = `<p class="muted">${esc(t('app.loading'))}</p>`;
      else if (!v || (old && !st.id && !recent(v))) body = `${intro(d)}${drop()}${msg}${sendingLine()}`;
      else body = `${verdict(v)}${sendingLine(v)}${v.open ? drop(true) : ''}${msg}${groups(v)}${photos(v)}${foot(v)}${old ? drop(false, true) : ''}`;
      return `<div class="sheet__body stk">${head}${body}${history(d)}</div>`;
    }
    // Только что завершённую показываем первой (сутки), потом — приглашение начать новую
    const recent = (v) => v.finishedAt && Date.now() - Date.parse(v.finishedAt) < 86400000;

    function intro(d) {
      const due = d.due ? `<p class="stk-due">⏰ ${esc(d.due.last ? t('stk.due', { day: dm(d.due.last) }) : t('stk.dueFirst'))}</p>` : '';
      return `${due}<ol class="stk-steps">${['stk.step1', 'stk.step2', 'stk.step3'].map((k) => `<li>${esc(t(k))}</li>`).join('')}</ol>
        <p class="muted jr-small">${esc(t('stk.expected', { n: d.expected }))}</p>`;
    }

    function drop(more = false, fresh = false) {
      return `<div class="stk-drop" data-stk-drop tabindex="0">
        <div class="stk-drop__bt">
          <button type="button" class="btn${fresh ? '' : ' btn--primary'}" data-stk-pick="files">🖼 ${esc(t(fresh ? 'stk.startNew' : more ? 'stk.addMore' : 'stk.pick'))}</button>
          ${fresh ? '' : `<button type="button" class="btn stk-cam" data-stk-pick="camera">📷 ${esc(t('stk.camera'))}</button>`}
        </div>
        <small class="muted">${esc(t('stk.dropHint', { n: st.data?.max || 150 }))}</small>
      </div>`;
    }

    function sendingLine(v) {
      const up = working() ? t('stk.sending', { i: Math.min(st.total, st.sent + 1), n: st.total }) : '';
      const read = v?.reading ? t('stk.reading', { i: v.photos.length - v.reading, n: v.photos.length }) : '';
      return up || read ? `<p class="stk-prog" role="status">⏳ ${esc([up, read].filter(Boolean).join(' · '))}</p>` : '';
    }

    /** Итог одной строкой */
    function verdict(v) {
      const busy = v.reading || working();
      const sub = [t('stk.photosN', { n: v.photos.length }), v.by ? t('stk.by', { name: v.by, at: local(v.at) }) : local(v.at)].join(' · ');
      let cls = 'ok', text;
      if (v.partial) { cls = 'going'; text = v.open ? `📷 ${t('stk.v.going', { n: v.found, of: v.expected })}` : `📷 ${t('stk.v.partial', { n: v.found, of: v.expected })}`; }
      else if (v.openCount) { cls = 'bad'; text = `⚠ ${t('stk.v.bad', { n: v.openCount })}`; }
      else if (busy) { cls = 'going'; text = `📷 ${t('stk.v.going', { n: v.found, of: v.expected })}`; }
      else if (v.found === v.expected) text = `✅ ${t('stk.v.ok', { n: v.found, of: v.expected })}`;
      else text = `✅ ${t('stk.v.explained', { n: v.found, of: v.expected })}`;
      const found = cls === 'bad' ? `<small>${esc(t('stk.foundOf', { n: v.found, of: v.expected }))}</small>` : '';
      return `<div class="stk-verdict stk-verdict--${cls}"><b>${esc(text)}</b>${found}<small>${esc(sub)}</small>${asked(v)}</div>`;
    }
    /** Что делает Аналитик с расхождениями после завершения */
    function asked(v) {
      if (v.open || v.partial) return v.open ? '' : `<small>${esc(t('stk.a.partial'))}</small>`;
      const left = [...v.missing, ...v.rentHere].filter((x) => !explained(x)).length;
      if (v.question?.state === 'asked' && v.question.left) return `<small>💬 ${esc(t('stk.a.asked', { n: v.question.left }))}</small>`;
      if (!left) return '';
      return v.question ? '' : `<small>🔎 ${esc(t('stk.a.soon'))}</small>`;
    }
    const explained = (x) => x.answer && x.answer.a !== 'unknown';

    /* Группы */
    function groups(v) {
      const sec = (icon, key, list, row, note = '') => (list.length ? `<section class="stk-sec"><h3>${icon} ${esc(t(key))} <span class="stk-n">${list.length}</span></h3>${note ? `<p class="muted jr-small">${esc(note)}</p>` : ''}<ul class="stk-list">${list.map(row).join('')}</ul></section>` : '');
      const box = (icon, key, list, row) => (list.length ? `<details class="stk-sec" data-stk-box="${key}"><summary>${icon} ${esc(t(key))} <span class="stk-n">${list.length}</span></summary><ul class="stk-list">${list.map(row).join('')}</ul></details>` : '');
      const sortAns = (list) => [...list].sort((a, b) => Number(explained(a)) - Number(explained(b)));
      return [
        sec('❓', 'stk.g.unsure', [...v.unsure].sort((a, b) => Number(noPlate(b)) - Number(noPlate(a))), (x) => unsureRow(v, x)),
        sec('❌', 'stk.g.missing', sortAns(v.missing), (x) => missRow(v, x), v.open && v.partial ? t('stk.g.missingGoing') : ''),
        sec('↩️', 'stk.g.over', sortAns(v.rentHere.filter((x) => x.over)), (x) => rentRow(v, x), t('stk.g.overHint')),
        sec('⚠️', 'stk.g.rentHere', sortAns(v.rentHere.filter((x) => !x.over)), (x) => rentRow(v, x), t('stk.g.rentHint')),
        sec('🚫', 'stk.g.strangers', v.strangers, (x) => strangerRow(v, x)),
        sec('🅿', 'stk.g.moved', v.moved, (x) => plainRow(x, t('stk.movedFrom', { place: x.parking || '' })), t('stk.g.movedHint')),
        box('🔧', 'stk.g.repair', v.repair || [], (x) => plainRow(x, lastText(x))),
        box('🅿', 'stk.g.external', v.external, (x) => plainRow(x, x.parking || '')),
        box('↩️', 'stk.g.late', v.late, (x) => plainRow(x, lastText(x))),
        box('✅', 'stk.g.ok', v.ok, (x) => plainRow(x, tOr(`stk.st.${x.status}`, '')))
      ].join('');
    }
    const shot = (id) => (id ? `<img class="stk-th" src="${esc(src(id, true))}" data-full="${esc(src(id))}" data-zoom loading="lazy" alt="">` : '');
    const noPhoto = '<span class="stk-th stk-th--no">?</span>';
    const lastText = (x) => (x.last && ['issue', 'return'].includes(x.last.kind) ? [t(`stk.last.${x.last.kind}`, { day: dm(x.last.at) }), x.last.by].filter(Boolean).join(' · ') : '');
    const stateText = (x) => (x.status === 'rent' ? t('stk.st.rentTo', { day: x.until ? dm(x.until) : '…' }) : tOr(`stk.st.${x.status}`, ''));
    const carLink = (x) => `<button type="button" class="link stk-car" data-stk-car="${esc(x.plate)}">${esc(car(x))}</button>`;

    function plainRow(x, sub) {
      return `<li class="stk-row">${shot(x.photos?.[0])}<div class="stk-row__m">${carLink(x)}${sub ? `<small>${esc(sub)}</small>` : ''}</div></li>`;
    }
    function answerLine(v, x) {
      const a = x.answer;
      const who = a.src === 'report' ? t('stk.an.report', { by: [a.by, a.at ? dm(a.at) : ''].filter(Boolean).join(', ') }) : a.src === 'group' ? t('stk.an.group', { by: a.by || '' }) : a.by || '';
      return `<p class="stk-ans${explained(x) ? '' : ' stk-ans--no'}">${explained(x) ? '✓' : '❔'} ${esc(tOr(`stk.an.${a.a}`, a.a))}${a.note ? `: ${esc(a.note)}` : ''}${who ? ` <small>${esc(who)}</small>` : ''}
        <button type="button" class="link" data-stk-ans="${x.vehicleId}:" aria-label="${esc(t('stk.an.clear'))}">✕</button></p>`;
    }
    const ansBtn = (x, a, icon) => `<button type="button" class="btn btn--small" data-stk-ans="${x.vehicleId}:${a}">${icon} ${esc(t(`stk.b.${a}`))}</button>`;
    function placeForm(x) {
      const p = st.place;
      if (!p || p.id !== x.vehicleId) return '';
      const list = p.a === 'other_place' && st.data.places?.length ? `<datalist id="stk-places">${st.data.places.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>` : '';
      return `<div class="stk-place"><input type="text" maxlength="120" data-stk-note value="${esc(p.note || '')}" placeholder="${esc(t(p.a === 'other_service' ? 'stk.whereService' : 'stk.wherePlace'))}"${list ? ' list="stk-places"' : ''}>${list}
        <button type="button" class="btn btn--small btn--primary" data-stk-save>${esc(t('stk.save'))}</button><button type="button" class="link" data-stk-cancel>${esc(t('stk.cancel'))}</button></div>`;
    }
    function missRow(v, x) {
      const btns = x.answer || st.place?.id === x.vehicleId ? '' : `<div class="stk-btns">${v.open ? `<button type="button" class="btn btn--small" data-stk-pick="camera">📷 ${esc(t('stk.b.shoot'))}</button>` : ''}
        ${ansBtn(x, 'other_place', '📍')}${ansBtn(x, 'other_service', '🔧')}${v.open ? '' : ansBtn(x, 'here', '✅')}${ansBtn(x, 'unknown', '❔')}</div>`;
      return `<li class="stk-row${explained(x) ? ' is-ok' : ''}">${noPhoto}<div class="stk-row__m">${carLink(x)}<small>${esc([stateText(x), lastText(x)].filter(Boolean).join(' · '))}</small>
        ${x.answer ? answerLine(v, x) : ''}${btns}${placeForm(x)}</div></li>`;
    }
    function rentRow(v, x) {
      const btns = x.answer ? '' : `<div class="stk-btns"><button type="button" class="btn btn--small" data-stk-car="${esc(x.plate)}">↩️ ${esc(t('stk.b.return'))}</button>${ansBtn(x, 'visit', '🙋')}${ansBtn(x, 'unknown', '❔')}</div>`;
      return `<li class="stk-row${explained(x) ? ' is-ok' : ''}">${shot(x.photos?.[0])}<div class="stk-row__m">${carLink(x)}<small>${esc([stateText(x), lastText(x)].filter(Boolean).join(' · '))}</small>
        ${x.answer ? answerLine(v, x) : ''}${btns}</div></li>`;
    }
    function strangerRow(v, x) {
      const back = v.open ? `<div class="stk-btns"><button type="button" class="btn btn--small" data-stk-more="${x.photo}:${x.i}">🔁 ${esc(t('stk.b.ours'))}</button></div>${allCars(x)}` : '';
      return `<li class="stk-row">${shot(x.photo)}<div class="stk-row__m"><b>${esc(x.read || x.number || t('stk.noNumber'))}</b><small>${esc([x.model, x.why === 'sold' ? t('stk.sold') : t('stk.notOurs')].filter(Boolean).join(' · '))}</small>${back}</div></li>`;
    }
    // Номера на фото не видно (сняли спереди или обрезали) — просим сразу снять сзади
    const noPlate = (x) => ['unread', 'empty', 'cut'].includes(x.why);
    /** Сомнение: номер на фото, варианты из парка, «не наша», «не считать» */
    function unsureRow(v, x) {
      const id = `${x.photo}:${x.i === null ? '' : x.i}`;
      const head = x.why === 'empty' ? t('stk.u.empty') : x.why === 'failed' ? t('stk.u.failed') : x.why === 'unread' ? t('stk.u.unread', { model: x.model || '' }) : x.why === 'cut' ? t('stk.u.cut', { n: x.read || x.number }) : x.why === 'model' ? t('stk.u.model', { n: x.number, model: x.model || '?' }) : t('stk.u.digit', { n: x.number });
      const behind = v.open && noPlate(x);
      const btns = !v.open ? '' : `<div class="stk-btns">${behind ? `<button type="button" class="btn btn--small btn--primary" data-stk-pick="camera">📷 ${esc(t('stk.b.behind'))}</button>` : ''}${x.candidates.map((c) => `<button type="button" class="btn btn--small" data-stk-set="${esc(id)}" data-stk-v="${c.vehicleId}">${esc(car(c))}</button>`).join('')}
        <button type="button" class="btn btn--small" data-stk-more="${esc(id)}">🔁 ${esc(t('stk.b.other'))}</button>
        ${x.i === null ? '' : `<button type="button" class="btn btn--small" data-stk-no="${esc(id)}">🚫 ${esc(t('stk.b.no'))}</button>`}
        <button type="button" class="btn btn--small" data-stk-skip="${esc(id)}">${esc(t('stk.b.skip'))}</button></div>${allCars(x)}`;
      return `<li class="stk-row is-ask">${shot(x.photo)}<div class="stk-row__m"><b>${esc(head.trim())}</b>${behind ? `<small>${esc(t('stk.u.behind'))}</small>` : x.candidates.length && v.open ? `<small>${esc(t('stk.u.which'))}</small>` : ''}${btns}</div></li>`;
    }
    function allCars(x) {
      const id = `${x.photo}:${x.i === null ? '' : x.i}`;
      if (st.more !== id) return '';
      return `<select class="stk-all" data-stk-all="${esc(id)}"><option value="">${esc(t('stk.chooseCar'))}</option>${st.data.cars.map((c) => `<option value="${c.id}">${esc(car(c))}</option>`).join('')}</select>`;
    }

    /* Фото с подписями */
    function photos(v) {
      if (!v.photos.length) return '';
      const cap = (p, c) => {
        if (c.status === 'ours') return `<li class="is-ours">✅ ${esc(car(c.vehicle))}<small>${esc(t('stk.c.ours'))}</small></li>`;
        if (c.status === 'not_ours') return `<li class="is-not">🚫 ${esc(c.read || c.number)}<small>${esc(c.why === 'sold' ? t('stk.sold') : t('stk.c.not'))}</small></li>`;
        if (c.status === 'skip') return `<li class="is-skip">${esc(c.read || c.number || t('stk.noNumber'))}<small>${esc(t('stk.c.skip'))}</small></li>`;
        return `<li class="is-ask">❓ ${esc(c.read || c.number || t('stk.noNumber'))}<small>${esc(t('stk.c.ask'))}</small></li>`;
      };
      const fig = (p) => {
        const wait = ['queued', 'reading'].includes(p.state);
        const lines = wait ? `<li>⏳ ${esc(t('stk.c.reading'))}</li>`
          : p.state === 'error' && !p.items.length && !p.empty ? `<li class="is-ask">⚠ ${esc(tOr(`stk.err.${p.error}`, t('stk.c.failed')))}${v.open ? `<button type="button" class="link" data-stk-reread="${p.id}">↻ ${esc(t('stk.reread'))}</button>` : ''}</li>`
            : p.items.length ? p.items.map((c) => cap(p, c)).join('') : `<li class="${p.empty ? 'is-skip' : 'is-ask'}">${p.empty ? '' : '❓ '}${esc(t('stk.u.empty'))}</li>`;
        const undo = v.open && !wait && (p.empty || p.items.some((c) => c.picked)) ? `<button type="button" class="link" data-stk-undo="${p.id}">↺ ${esc(t('stk.undo'))}</button>` : '';
        return `<figure class="stk-fig">${p.file ? shot(p.id) : noPhoto}${v.open ? `<button type="button" class="stk-x" data-stk-remove="${p.id}" aria-label="${esc(t('stk.removePhoto'))}">✕</button>` : ''}<figcaption><ul>${lines}</ul>${undo}</figcaption></figure>`;
      };
      return `<details class="stk-sec" data-stk-box="photos"${v.open ? ' open' : ''}><summary>🖼 ${esc(t('stk.photos'))} <span class="stk-n">${v.photos.length}</span></summary><div class="stk-grid" data-zoom-group>${v.photos.map(fig).join('')}</div></details>`;
    }

    function foot(v) {
      const busy = v.reading || working() || st.busy;
      if (v.open) {
        const mine = ctx.isBoss?.() || v.mine;
        return `<div class="stk-foot"><button type="button" class="btn btn--primary" data-stk-finish${busy ? ' disabled' : ''}>✓ ${esc(t('stk.finish'))}</button>
          <span class="muted jr-small">${esc(t(v.partial ? 'stk.finishPartial' : 'stk.finishNote'))}</span>${mine ? `<button type="button" class="link stk-drop-all" data-stk-drop-all>🗑 ${esc(t('stk.dropAll'))}</button>` : ''}</div>`;
      }
      return `<div class="stk-foot">${v.canReopen ? `<button type="button" class="btn" data-stk-reopen>＋ ${esc(t('stk.reopen'))}</button>` : ''}</div>`;
    }

    function history(d) {
      const list = d?.history || [];
      if (!list.length) return '';
      const line = (x) => (x.partial ? t('stk.h.partial', { n: x.found, of: x.expected }) : x.open ? t('stk.h.bad', { n: x.open, found: x.found, of: x.expected }) : t('stk.h.ok', { n: x.found, of: x.expected }));
      return `<details class="stk-sec stk-hist" data-stk-box="history"><summary>🕘 ${esc(t('stk.history'))} <span class="stk-n">${list.length}</span></summary><ul class="stk-list">${list.map((x) => `<li><button type="button" class="stk-h${d.view?.id === x.id ? ' is-on' : ''}" data-stk-show="${x.id}"><b>${x.partial ? '📷' : x.open ? '⚠' : '✅'} ${esc(local(x.at))}</b><span>${esc(line(x))}</span><small>${esc(x.by)}</small></button></li>`).join('')}</ul></details>`;
    }

    /* ------------------------------------------------------------ Действия */

    async function act(body) {
      st.busy = true;
      try {
        const r = await api('/inventory/act', { method: 'POST', body });
        if (st.data) st.data.view = r.view;
        st.msg = null;
        st.more = '';
        if (['finish', 'reopen', 'drop'].includes(body.act)) { st.busy = false; if (body.act !== 'drop') st.id = body.id; else st.id = 0; await load(); return; }
      } catch (err) {
        st.msg = { error: true, text: tOr(`stk.err.${err.code}`, t('stk.err.other')) };
      }
      st.busy = false;
      paint();
      plan();
    }
    const spot = (s) => { const [photo, ...i] = s.split(':'); return { photo: Number(photo), i: i.join(':') === '' ? null : i.join(':') }; };

    document.addEventListener('click', (event) => {
      const opener = event.target.closest('[data-stk-open]');
      if (opener) { event.preventDefault(); event.stopPropagation(); open(); return; }
      const el = event.target.closest('#stk-modal button');
      if (!el) return;
      const ds = el.dataset;
      const v = st.data?.view;
      const done = () => { event.preventDefault(); event.stopPropagation(); };
      if ('stkClose' in ds) { done(); dlgEl().close(); return; }
      if (ds.stkPick) { done(); choose(ds.stkPick === 'camera'); return; }
      if ('stkAgain' in ds) { done(); const again = st.lost; st.lost = []; st.msg = null; upload(null, again); return; }
      if (ds.stkCar) { done(); dlgEl().close(); ctx.openVehicle(ds.stkCar); return; }
      if (ds.stkShow) { done(); st.id = Number(ds.stkShow); st.place = null; load(); dlgEl().scrollTop = 0; return; }
      if (ds.stkSet) { done(); act({ act: 'pick', ...spot(ds.stkSet), vehicleId: Number(ds.stkV) }); return; }
      if (ds.stkNo) { done(); act({ act: 'no', ...spot(ds.stkNo) }); return; }
      if (ds.stkSkip) { done(); act({ act: 'skip', ...spot(ds.stkSkip) }); return; }
      if (ds.stkMore) { done(); st.more = st.more === ds.stkMore ? '' : ds.stkMore; paint(); return; }
      if (ds.stkReread) { done(); act({ act: 'reread', photo: Number(ds.stkReread) }); return; }
      if (ds.stkRemove) { done(); if (window.confirm(t('stk.removeAsk'))) act({ act: 'remove', photo: Number(ds.stkRemove) }); return; }
      if (ds.stkUndo) { done(); act({ act: 'undo', photo: Number(ds.stkUndo) }); return; }
      if (ds.stkAns) {
        done();
        const [id, a] = ds.stkAns.split(':');
        if (['other_place', 'other_service'].includes(a)) { st.place = { id: Number(id), a, note: '' }; paint(); dlgEl().querySelector('[data-stk-note]')?.focus(); return; }
        st.place = null;
        act({ act: 'answer', id: v.id, vehicleId: Number(id), a });
        return;
      }
      if ('stkSave' in ds) { done(); savePlace(); return; }
      if ('stkCancel' in ds) { done(); st.place = null; paint(); return; }
      if ('stkFinish' in ds) { done(); if (v.partial && !window.confirm(t('stk.finishAsk', { n: v.found, of: v.expected }))) return; act({ act: 'finish', id: v.id }); return; }
      if ('stkReopen' in ds) { done(); act({ act: 'reopen', id: v.id }); return; }
      if ('stkDropAll' in ds) { done(); if (window.confirm(t('stk.dropAsk'))) act({ act: 'drop', id: v.id }); }
    }, true);
    function savePlace() {
      const p = st.place;
      const note = dlgEl().querySelector('[data-stk-note]')?.value || '';
      st.place = null;
      if (p) act({ act: 'answer', id: st.data.view.id, vehicleId: p.id, a: p.a, note });
    }
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target.closest?.('[data-stk-note]')) { event.preventDefault(); savePlace(); }
    });
    document.addEventListener('change', (event) => {
      const all = event.target.closest?.('[data-stk-all]');
      if (all?.value) act({ act: 'pick', ...spot(all.dataset.stkAll), vehicleId: Number(all.value) });
    }, true);
    // Перетащить фото на поле (или в любое место окна)
    const zoneOf = (event) => (isOpen() && event.target.closest?.('#stk-modal') ? dlgEl().querySelector('[data-stk-drop]') : null);
    document.addEventListener('dragover', (event) => { const z = zoneOf(event); if (z) { event.preventDefault(); z.classList.add('is-over'); } });
    document.addEventListener('dragleave', (event) => { if (!event.relatedTarget) zoneOf(event)?.classList.remove('is-over'); });
    document.addEventListener('drop', (event) => {
      const z = zoneOf(event);
      if (!z) return;
      event.preventDefault();
      z.classList.remove('is-over');
      upload(event.dataTransfer?.files);
    });

    /** Кнопка в «Парке» и «Мой день» */
    const button = () => (canUse() ? `<button type="button" class="btn btn--small" data-stk-open>📋 ${esc(t('stk.title'))}</button>` : '');

    return { open, button, canUse };
  }

  window.STAFF_INVENTORY = { create };
})();
