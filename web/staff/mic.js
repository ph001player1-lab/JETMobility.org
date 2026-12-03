/*
 * 🎙 Голос → текст в строке ввода (помощник, переписка с клиентом во вкладке «Боты»).
 *
 * Нажмите 🎙 — слушаю, нажмите ещё раз — готово (можно и зажать: отпустили — готово).
 * Пока слушаю — кнопка пульсирует зелёным, над строкой полоска «Слушаю» с уровнем звука.
 *
 * Чем распознаём:
 *   телефон (и браузеры без своего распознавания) — записываем голос и распознаём на
 *   нашем сервере (Whisper, как голосовые клиентов): работает в любом браузере,
 *   голос никуда не уходит; текст появляется после «готово»;
 *   компьютер — распознавание самого браузера: текст появляется сразу, пока говорите.
 * Нет ни того, ни другого — кнопки 🎙 нет.
 */
(function () {
  'use strict';

  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  const canRecord = () => Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  const touch = () => window.matchMedia('(pointer: coarse)').matches;
  const MAX_MS = 60000;   // дольше минуты не слушаем
  const HOLD_MS = 600;    // зажали дольше — отпустили = готово
  const MIMES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];

  /**
   * ctx: { api, t, esc, server: () => распознавание на сервере включено,
   *        speechLang: () => 'ru-RU', voiceLang: () => 'ru' }
   */
  function create(ctx) {
    const { t, esc } = ctx;
    let cur = null;

    const engine = () => {
      const server = ctx.server() && canRecord();
      if (server && (touch() || !Speech)) return 'server';
      return Speech ? 'speech' : null;
    };

    /** Полоска над строкой (или под ней, если строка вверху экрана) */
    function strip(form, html, kind) {
      let el = form.querySelector('.mic-live');
      if (!html) { el?.remove(); return null; }
      if (!el) {
        el = document.createElement('div');
        el.className = 'mic-live';
        el.setAttribute('role', 'status');
        form.appendChild(el);
      }
      const r = form.getBoundingClientRect();
      el.classList.toggle('mic-live--below', r.top < window.innerHeight / 2);
      el.className = el.className.replace(/\bmic-live--(on|busy|error)\b/g, '').trim() + ` mic-live--${kind}`;
      el.innerHTML = html;
      return el;
    }

    function note(form, key) {
      const el = strip(form, `${esc(t(key))}`, 'error');
      clearTimeout(form._micNote);
      form._micNote = setTimeout(() => { if (el && el.isConnected && el.classList.contains('mic-live--error')) el.remove(); }, 5000);
    }

    const LEVEL = '<span class="mic-lvl" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
    const listening = () => `<i class="mic-dot" aria-hidden="true"></i><b>${esc(t('mic.listening'))}</b>${LEVEL}<small>${esc(t('mic.tapStop'))}</small>`;

    /** Текст в поле: к уже написанному, через пробел; «input» — чтобы ожила кнопка ↑ */
    function put(ta, base, text) {
      ta.value = base + text;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }

    /** Телефон Android повторяет уже сказанное в каждом новом куске — склеиваем без повторов */
    function merge(results) {
      let s = '';
      for (let i = 0; i < results.length; i++) {
        const part = String(results[i][0].transcript || '').trim();
        if (!part) continue;
        const a = s.toLowerCase();
        const b = part.toLowerCase();
        if (a && b.startsWith(a)) s = part;
        else if (a.endsWith(b)) continue;
        else s = s ? `${s} ${part}` : part;
      }
      return s;
    }

    function begin(btn) {
      const form = btn.closest('form');
      const ta = form && form.querySelector('textarea, input[type=text]');
      if (!ta) return null;
      const c = { btn, form, ta, base: ta.value.trim() ? `${ta.value.trim()} ` : '', state: 'on', downAt: Date.now(), kind: engine() };
      cur = c;
      btn.classList.add('is-on');
      form.classList.add('is-listening');
      c.placeholder = ta.placeholder;
      ta.placeholder = t('bt.speak');
      strip(form, listening(), 'on');
      c.timer = setTimeout(() => stop(), MAX_MS);
      return c;
    }

    /** Слушание кончилось (готово, ошибка, отмена) */
    function end(c) {
      if (!c) return;
      clearTimeout(c.timer);
      c.btn.classList.remove('is-on');
      c.form.classList.remove('is-listening');
      if (c.placeholder !== undefined) c.ta.placeholder = c.placeholder;
      if (cur === c) cur = null;
    }

    /* ---------------------------------------------- Распознавание браузера */

    function startSpeech(c) {
      const rec = new Speech();
      c.rec = rec;
      rec.lang = ctx.speechLang();
      rec.interimResults = true;
      rec.continuous = true;
      let heard = false;
      rec.onresult = (e) => { heard = true; put(c.ta, c.base, merge(e.results)); };
      rec.onerror = (e) => { c.error = e.error; };
      rec.onend = () => {
        end(c);
        const err = c.error;
        if (err === 'not-allowed' || err === 'service-not-allowed') note(c.form, 'mic.denied');
        else if (err === 'audio-capture') note(c.form, 'mic.noMic');
        else if (err === 'network') note(c.form, 'mic.failed');
        else if (!heard && err !== 'aborted') note(c.form, 'mic.noSpeech');
        else strip(c.form, '');
        if (heard) c.ta.focus({ preventScroll: true });
      };
      c.stop = () => { try { rec.stop(); } catch { end(c); strip(c.form, ''); } };
      try { rec.start(); } catch { end(c); note(c.form, 'mic.failed'); }
    }

    /* ---------------------------------------------- Запись → наш сервер */

    function startServer(c) {
      // Звук для полоски уровня — создаём сразу, пока это нажатие (иначе iPhone его не включит)
      const AC = window.AudioContext || window.webkitAudioContext;
      let ac = null;
      try { ac = AC ? new AC() : null; } catch { ac = null; }
      c.stop = () => { c.wantStop = true; };
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then((stream) => {
        if (cur !== c) { stream.getTracks().forEach((tr) => tr.stop()); ac?.close?.(); return; }
        const mime = MIMES.find((m) => window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(m)) || '';
        const rec = new window.MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        const chunks = [];
        const started = Date.now();
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = () => {
          stream.getTracks().forEach((tr) => tr.stop());
          cancelAnimationFrame(c.raf);
          try { ac?.close?.(); } catch { /* уже закрыт */ }
          end(c);
          if (Date.now() - started < 700 || !chunks.length) { note(c.form, 'mic.noSpeech'); return; }
          send(c, new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' }));
        };
        c.stop = () => { if (rec.state !== 'inactive') rec.stop(); };
        rec.start(250);
        meter(c, stream, ac);
        if (c.wantStop) c.stop();
      }).catch((err) => {
        try { ac?.close?.(); } catch { /* уже закрыт */ }
        end(c);
        note(c.form, err && (err.name === 'NotAllowedError' || err.name === 'SecurityError') ? 'mic.denied' : 'mic.noMic');
      });
    }

    /** Полоска уровня звука: чем громче — тем выше столбики */
    function meter(c, stream, ac) {
      if (!ac) return;
      try {
        if (ac.state === 'suspended') ac.resume().catch(() => {});
        const an = ac.createAnalyser();
        an.fftSize = 512;
        ac.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.fftSize);
        const tick = () => {
          an.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
          const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
          const el = c.form.querySelector('.mic-live');
          if (el) el.style.setProperty('--lv', level.toFixed(2));
          c.raf = requestAnimationFrame(tick);
        };
        tick();
      } catch { /* без полоски — запись всё равно идёт */ }
    }

    async function send(c, blob) {
      strip(c.form, `<span class="mic-spin" aria-hidden="true"></span><b>${esc(t('mic.working'))}</b>`, 'busy');
      c.btn.disabled = true;
      try {
        const audio = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
          fr.onerror = reject;
          fr.readAsDataURL(blob);
        });
        const r = await ctx.api('/voice', { body: { audio, mime: blob.type, lang: ctx.voiceLang() } });
        const text = String(r.text || '').trim();
        if (!text) { note(c.form, 'mic.noSpeech'); return; }
        const base = c.ta.value.trim() ? `${c.ta.value.trim()} ` : '';
        put(c.ta, base, text);
        strip(c.form, '');
        c.ta.focus({ preventScroll: true });
      } catch (err) {
        note(c.form, err.code === 'stt_loading' ? 'mic.loading' : 'mic.failed');
      } finally {
        c.btn.disabled = false;
      }
    }

    /* ---------------------------------------------- Нажатия */

    function start(btn) {
      const c = begin(btn);
      if (!c) return;
      if (c.kind === 'server') startServer(c); else startSpeech(c);
    }

    function stop() {
      const c = cur;
      if (!c || c.state !== 'on') return;
      c.state = 'stopping';
      if (c.kind === 'speech') strip(c.form, '');
      c.stop && c.stop();
    }

    /** Повесить 🎙 на окно/строку: sel — кнопка микрофона внутри формы со строкой ввода */
    function bind(root, sel) {
      if (!engine()) return;
      root.addEventListener('pointerdown', (e) => {
        const btn = e.target.closest(sel);
        if (!btn || btn.disabled) return;
        e.preventDefault();
        if (cur) { if (cur.btn === btn) stop(); return; }
        start(btn);
      });
      // Кнопка с клавиатуры (Enter / пробел): нажали — слушаю, ещё раз — готово
      root.addEventListener('click', (e) => {
        const btn = e.target.closest(sel);
        if (!btn || e.detail !== 0 || btn.disabled) return;
        if (cur) stop(); else start(btn);
      });
      root.addEventListener('contextmenu', (e) => { if (e.target.closest(sel)) e.preventDefault(); });
    }

    // Зажали и отпустили (палец мог уйти с кнопки) — готово; короткое нажатие — слушаем дальше
    const release = () => {
      if (cur && cur.state === 'on' && cur.downAt && Date.now() - cur.downAt > HOLD_MS) stop();
      if (cur) cur.downAt = 0;
    };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', () => { if (cur) cur.downAt = 0; }, true);

    return { bind, available: () => Boolean(engine()), stop, kind: engine };
  }

  window.STAFF_MIC = { create };
})();
