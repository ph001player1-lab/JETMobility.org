/*
 * «Финансы» → Daily Report бухгалтера (сервер — server/src/finDaily.js).
 * Как её Excel: Vault, три колонки Income / Returned / Expenses из блоков (машина
 * или статья и строки с суммами), внизу суммы, Total, сейф и счёт компании.
 * Заголовки — по-английски, как в её файле, на любом языке портала.
 * В кассу идут только наличные баты; валюта и переводы — отдельно.
 * Подсказки из портала — добавить одной кнопкой; её прошлые отчёты — из Excel.
 * Её операции «＋» встают сами — строки с 🔗: сумму, валюту и способ меняют в самой
 * операции; убранная строка операции не возвращается (skip).
 * Бухгалтеру блок открыт, владельцу и админу — свёрнут (можно открыть).
 * На телефоне колонки — вкладками.
 */
(function () {
  'use strict';

  const COLS = [['income', 'Income'], ['returned', 'Returned'], ['expenses', 'Expenses']];
  const INCOME_WORDS = ['Rent', 'Deposit', 'Delivery', 'Pickup', 'Delivery+Pickup', 'Extension', 'Helmet', 'Child seat', 'Box', 'Fuel', 'Booking received', 'Left amount', 'Received', 'Cash from'];
  const RETURNED_WORDS = ['Deposit', 'Refund'];
  const OPEN_KEY = 'fin_daily_open';
  const ERR = {
    check_not_allowed: trRu('Вести отчёт может бухгалтер, владелец или админ.'),
    month_closed: trRu('Месяц закрыт — отчёт не меняется. Откройте месяц (владелец или админ).'),
    bad_amount: trRu('Сумма — числом не меньше нуля.'),
    too_many: trRu('Слишком много строк в одном блоке (до 40) или блоков (до 80).'),
    bad_day: trRu('Нельзя вести отчёт на будущий день.'),
    bad_file: trRu('Нужен её файл Excel (.xlsx) с листами «Daily Report».'),
    no_reports: trRu('В файле нет листов «Daily Report».'),
    body_too_large: trRu('Файл слишком большой (больше 15 МБ).'),
    not_saved: trRu('Сначала сохраните отчёт.')
  };
  const WA = {
    sent: () => `✓ ${trRu('Отчёт отправлен в WhatsApp-группу бухгалтера.')}`,
    off: () => trRu('Группа WhatsApp не выбрана — админ: «Настройки» → «Связь».'),
    failed: () => trRu('WhatsApp сейчас не отвечает — попробуйте ещё раз через минуту.'),
    queued: () => `⏱ ${trRu('Бот WhatsApp не на связи — отчёт уйдёт в группу сам, когда он подключится.')}`
  };
  const SHEET = {
    ok: () => `✓ ${trRu('Записано в Google-таблицу')}`,
    pending: () => `⏳ ${trRu('Пишем в Google-таблицу…')}`,
    no_access: () => `⚠ ${trRu('Нет доступа к Google-таблице — админ: «Настройки» → «Связь» → добавить робота редактором.')}`,
    not_found: () => `⚠ ${trRu('Google-таблица не найдена — админ: проверьте ссылку в «Настройках» → «Связь».')}`,
    no_robot: () => `⚠ ${trRu('На сервере нет ключа Google — запись в таблицу выключена.')}`,
    failed: () => `⚠ ${trRu('Не записалось в Google — портал повторит через 10 минут.')}`
  };

  function create(ctx) {
    const { api, esc, send } = ctx;
    const st = { day: null, data: null, drafts: {}, dirty: {}, loading: false, failed: false, msg: null, tab: 'income', open: null, sugOpen: false, saving: false, sending: false, seq: 0 };
    const fmt = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n || 0);
    const bkk = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
    const addDays = (d, n) => bkk(Date.parse(`${d}T12:00:00+07:00`) + n * 86400000);
    const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '—');
    const amountOf = (v) => {
      const s = String(v ?? '').replace(/[\s,]/g, '');
      if (!s) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : NaN;
    };
    const savedOpen = () => { try { const v = localStorage.getItem(OPEN_KEY); return v === null ? null : v === '1'; } catch { return null; } };
    const isOpen = () => (st.open !== null ? st.open : savedOpen() ?? Boolean(st.data?.openByDefault));
    const draft = () => (st.day ? st.drafts[st.day] : null);
    const editable = () => Boolean(st.data?.canEdit && !st.data?.monthClosed);
    const isCashThb = (l) => l.amount !== null && !Number.isNaN(l.amount) && l.currency === 'THB' && l.method === 'cash';

    /* ------------------------------------------------------------ Данные */

    async function load(day, { pull = false } = {}) {
      const want = day || st.day || bkk(Date.now());
      const seq = ++st.seq;
      st.loading = true;
      try {
        const data = await api(`/finance/daily?day=${want}${pull ? '&pull=1' : ''}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.day = data.day;
        if (!st.dirty[data.day] || pull) {
          st.drafts[data.day] = toDraft(data.report);
          // Операции поменялись после сохранения (или подтянули их) — отчёт надо сохранить
          if ((data.autoChanged || pull) && data.canEdit && !data.monthClosed) st.dirty[data.day] = true;
        }
        st.failed = false;
      } catch {
        if (seq === st.seq) st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
    }

    // Черновик: суммы строкой (как ввели), чтобы «1,000» и пустое не терялись при перерисовке
    const toDraft = (r) => ({
      auto: Boolean(r.auto), skip: [...(r.skip || [])],
      vault: r.vault ? String(r.vault) : '',
      income: r.income.map(groupDraft), returned: r.returned.map(groupDraft), expenses: r.expenses.map(groupDraft),
      safe: Object.entries(r.safe || {}).map(([c, v]) => ({ currency: c, amount: String(v) })),
      account: r.account === null || r.account === undefined ? '' : String(r.account)
    });
    const groupDraft = (g) => ({ title: g.title, lines: g.lines.map((l) => ({ text: l.text, amount: l.amount === null ? '' : String(l.amount), currency: l.currency, method: l.method, ...(l.ref ? { ref: l.ref } : {}) })) });
    const emptyLine = () => ({ text: '', amount: '', currency: 'THB', method: 'cash' });

    /** Черновик → отчёт для сервера и для итогов (суммы числами, пустые строки убраны) */
    function report(d) {
      const groups = (list) => list.map((g) => ({ title: g.title.trim(), lines: g.lines.map((l) => ({ text: l.text.trim(), amount: amountOf(l.amount), currency: l.currency, method: l.method, ...(l.ref ? { ref: l.ref } : {}) }))
        .filter((l) => l.text || l.amount !== null) })).filter((g) => g.title || g.lines.length);
      const safe = {};
      // Сумма не числом остаётся NaN: totals() пометит отчёт ошибкой, а не сохранит 0
      for (const s of d.safe) { const n = amountOf(s.amount); if (n || Number.isNaN(n)) safe[s.currency] = (safe[s.currency] || 0) + n; }
      return { vault: amountOf(d.vault) ?? 0, income: groups(d.income), returned: groups(d.returned), expenses: groups(d.expenses), safe, account: amountOf(d.account),
        ...(d.auto ? { auto: true } : {}), ...(d.skip?.length ? { skip: d.skip } : {}) };
    }

    function totals(r) {
      const lines = (col) => r[col].flatMap((g) => g.lines);
      const thb = (col) => lines(col).filter(isCashThb).reduce((s, l) => s + l.amount, 0);
      const other = (col) => {
        const out = {};
        for (const l of lines(col)) {
          if (l.amount === null || Number.isNaN(l.amount) || isCashThb(l)) continue;
          const key = `${l.currency}${l.method === 'transfer' ? ` (${trRu('перевод')})` : ''}`;
          out[key] = (out[key] || 0) + l.amount;
        }
        return Object.entries(out).map(([k, v]) => `${fmt(v)} ${k}`).join(' · ');
      };
      const income = thb('income');
      const returned = thb('returned');
      const expenses = thb('expenses');
      const bad = COLS.some(([c]) => lines(c).some((l) => Number.isNaN(l.amount))) || Number.isNaN(r.vault)
        || Object.values(r.safe).some((v) => Number.isNaN(v)) || Number.isNaN(r.account);
      return { vault: r.vault, income, returned, expenses, incomeSum: r.vault + income, total: r.vault + income - returned - expenses, other: { income: other('income'), returned: other('returned'), expenses: other('expenses') }, bad };
    }

    /* ------------------------------------------------------------ Экран */

    function render() {
      const today = bkk(Date.now());
      const day = st.day || today;
      const nav = `<div class="fin-jbar"><button type="button" class="btn btn--small" data-dr-step="-1" aria-label="${trRu('Назад')}">←</button>
        <input class="search fin-jdate" type="date" value="${esc(day)}" max="${esc(today)}" data-dr-date aria-label="${trRu('День')}">
        <button type="button" class="btn btn--small" data-dr-step="1" aria-label="${trRu('Вперёд')}"${day >= today ? ' disabled' : ''}>→</button></div>`;
      const open = isOpen();
      const head = `<div class="fin-rc__top"><h2 class="fin-rc__title">📒 Daily Report</h2>${nav}
        <button type="button" class="btn btn--small" data-dr-toggle aria-expanded="${open}">${open ? trRu('Свернуть') : trRu('Открыть')}</button></div>`;
      if (!st.data || st.data.day !== day) {
        return `<section class="card fin-sec fin-dr" id="fin-daily">${head}<p class="muted">${st.failed ? trRu('Не удалось загрузить отчёт. Обновите страницу.') : trRu('Загружаем…')}</p></section>`;
      }
      const d = draft();
      const r = report(d);
      const t = totals(r);
      if (!open) {
        const state = st.data.saved ? `${trRu('Total')} <b>${fmt(t.total)}</b> THB${st.data.by ? ` · ${esc(st.data.by)}` : ''}` : trRu('отчёта за этот день ещё нет');
        return `<section class="card fin-sec fin-dr fin-dr--closed" id="fin-daily">${head}<p class="jr-small">${dmy(day)} · ${state}${st.dirty[day] ? ` · <b>${trRu('не сохранено')}</b>` : ''}</p></section>`;
      }
      const ro = !editable();
      const dis = ro ? ' disabled' : '';
      const prev = st.data.prev;
      const vaultWarn = prev && prev.total !== null && Math.abs((amountOf(d.vault) || 0) - prev.total) >= 1
        ? `<span class="fin-dr__warn">⚠ ${trRu('Vault не равен Total прошлого дня')} (${dmy(prev.day)}: ${fmt(prev.total)} THB)</span>` : '';
      const tabs = `<div class="chips fin-dr__tabs" role="tablist">${COLS.map(([c, title]) => `<button type="button" class="chip" role="tab" data-dr-tab="${c}" aria-pressed="${st.tab === c}">${title} <span class="muted">${r[c].length}</span></button>`).join('')}</div>`;
      const cols = COLS.map(([c, title]) => `<div class="fin-dr__col${st.tab === c ? ' is-active' : ''}" data-dr-col="${c}">
          <div class="fin-dr__head">${title}</div>
          ${d[c].map((g, gi) => groupHtml(c, g, gi, dis)).join('')}
          ${ro ? '' : `<button type="button" class="btn btn--small fin-dr__add" data-dr-addgroup="${c}">＋ ${c === 'expenses' ? trRu('Статья') : trRu('Машина / блок')}</button>`}
        </div>`).join('');
      const safe = d.safe.map((s, i) => `<div class="fin-dr__safe-row"><input class="search fin-dr__amt" inputmode="decimal" value="${esc(s.amount)}" data-dr-f="safe:${i}:amount" aria-label="${trRu('Сумма')}"${dis}>
          <select class="search fin-dr__cur" data-dr-f="safe:${i}:currency"${dis}>${(st.data.currencies || []).filter((c) => c !== 'THB').map((c) => `<option${c === s.currency ? ' selected' : ''}>${c}</option>`).join('')}</select>
          ${ro ? '' : `<button type="button" class="icon-btn icon-btn--plain" data-dr-delsafe="${i}" aria-label="${trRu('Убрать')}">✕</button>`}</div>`).join('');
      return `<section class="card fin-sec fin-dr${st.loading ? ' fin--loading' : ''}" id="fin-daily">${head}
        ${datalists()}
        <div class="fin-dr__vault"><label><b>Vault</b> <input class="search fin-dr__amt" inputmode="decimal" value="${esc(d.vault)}" data-dr-f="vault"${dis}> THB</label>
          <span class="muted jr-small">${dmy(day)}</span> <span data-dr-vaultwarn>${vaultWarn}</span></div>
        ${ro && st.data.monthClosed ? `<p class="note">🔒 ${trRu('Месяц закрыт — отчёт только для просмотра.')}</p>` : ''}
        ${autoHtml(ro)}
        ${tabs}
        <div class="fin-dr__cols">${cols}</div>
        <div class="fin-dr__sum" data-dr-totals>${totalsHtml(t)}</div>
        <div class="fin-dr__bottom">
          <div class="fin-dr__safe"><div class="fin-dr__head">${trRu('Валюта в сейфе')}</div>${safe || `<p class="muted jr-small">${trRu('нет')}</p>`}
            ${ro ? '' : `<button type="button" class="link jr-small" data-dr-addsafe>＋ ${trRu('валюта')}</button>`}</div>
          <div class="fin-dr__acc"><label><span class="fin-dr__head">Jet Mobility Account</span>
            <span><input class="search fin-dr__amt" inputmode="decimal" value="${esc(d.account)}" data-dr-f="account" placeholder="—"${dis}> THB</span></label></div>
        </div>
        ${actionsHtml(ro)}
        ${suggestionsHtml(r, ro)}
      </section>`;
    }

    function datalists() {
      const opts = (list) => list.map((x) => `<option value="${esc(x)}"></option>`).join('');
      return `<datalist id="dr-veh">${opts(st.data.vehicles || [])}</datalist><datalist id="dr-cat">${opts(st.data.titles || [])}</datalist>
        <datalist id="dr-w-income">${opts(INCOME_WORDS)}</datalist><datalist id="dr-w-returned">${opts(RETURNED_WORDS)}</datalist>`;
    }

    function groupHtml(c, g, gi, dis) {
      const lineList = c === 'expenses' ? 'dr-veh' : `dr-w-${c}`;
      // Строка из операции «＋» (🔗): сумма, валюта и способ — из операции, менять там
      const lines = g.lines.map((l, li) => {
        const fixed = l.ref ? ' disabled' : dis;
        return `<div class="fin-dr__line${l.ref ? ' is-op' : ''}">
          ${l.ref ? `<span class="fin-dr__op" title="${esc(trRu('Из операции «＋». Сумму, валюту и способ меняют в «Операциях» — строка обновится сама.'))}">🔗</span>` : ''}
          <input class="search fin-dr__text" value="${esc(l.text)}" list="${lineList}" data-dr-f="${c}:${gi}:${li}:text" placeholder="${c === 'expenses' ? trRu('Машина или что оплатили') : 'Rent, Deposit…'}"${dis}>
          <input class="search fin-dr__amt" inputmode="decimal" value="${esc(l.amount)}" data-dr-f="${c}:${gi}:${li}:amount" placeholder="—" aria-label="${trRu('Сумма')}"${fixed}>
          <select class="search fin-dr__cur" data-dr-f="${c}:${gi}:${li}:currency" aria-label="${trRu('Валюта')}"${fixed}>${(st.data.currencies || ['THB']).map((x) => `<option${x === l.currency ? ' selected' : ''}>${x}</option>`).join('')}</select>
          <select class="search fin-dr__how" data-dr-f="${c}:${gi}:${li}:method" aria-label="${trRu('Как')}"${fixed}><option value="cash"${l.method === 'cash' ? ' selected' : ''}>${trRu('нал.')}</option><option value="transfer"${l.method === 'transfer' ? ' selected' : ''}>${trRu('перевод')}</option></select>
          ${dis ? '' : `<button type="button" class="icon-btn icon-btn--plain" data-dr-delline="${c}:${gi}:${li}" aria-label="${trRu('Убрать строку')}">✕</button>`}
        </div>`;
      }).join('');
      return `<div class="fin-dr__grp">
          <div class="fin-dr__gtitle"><input class="search" value="${esc(g.title)}" list="${c === 'expenses' ? 'dr-cat' : 'dr-veh'}" data-dr-f="${c}:${gi}:title" placeholder="${c === 'expenses' ? 'Fuel, Taxi, Workshop…' : trRu('Машина (номер)')}"${dis}>
            ${dis ? '' : `<button type="button" class="icon-btn icon-btn--plain" data-dr-delgroup="${c}:${gi}" aria-label="${trRu('Убрать блок')}">✕</button>`}</div>
          ${lines}
          ${dis ? '' : `<button type="button" class="link jr-small" data-dr-addline="${c}:${gi}">＋ ${trRu('строка')}</button>`}
        </div>`;
    }

    /** Плашка про операции «＋»: сколько строк встало само, изменились ли, кнопка для старого отчёта */
    function autoHtml(ro) {
      const d = st.data;
      if (d.auto) {
        const n = COLS.reduce((k, [c]) => k + draft()[c].reduce((m, g) => m + g.lines.filter((l) => l.ref).length, 0), 0);
        if (!n && !d.autoChanged) return '';
        return `<p class="note fin-dr__auto">🔗 ${trRu('Операции бухгалтера из «＋» встают в отчёт сами')}: <b>${n}</b> ${trRu('стр.')}
          ${trRu('Сумму меняют в «Операциях» — строка обновится; отмена операции уберёт строку.')}
          ${d.autoChanged && !ro ? `<br><b>${trRu('Операции изменились после сохранения — проверьте и сохраните отчёт.')}</b>` : ''}</p>`;
      }
      if (!d.autoPending || ro) return '';
      return `<p class="note fin-dr__auto">🔗 ${trRu('Операций бухгалтера из «＋» нет в этом отчёте')}: <b>${d.autoPending}</b>.
          <button type="button" class="btn btn--small" data-dr-pull${st.loading ? ' disabled' : ''}>🔗 ${trRu('Подтянуть мои операции')}</button>
          <span class="muted jr-small">${trRu('Строки с той же суммой в том же блоке не задвоятся.')}</span></p>`;
    }

    function totalsHtml(t) {
      const extra = (s) => (s ? ` <span class="muted">+ ${esc(s)}</span>` : '');
      return `${t.bad ? `<p class="md-status is-error">${trRu('Есть сумма не числом — поправьте (например 1500 или 1,500).')}</p>` : ''}
        <div><span>Vault</span><b>${fmt(t.vault)} THB</b></div>
        <div><span>Income</span><b>${fmt(t.income)} THB</b>${extra(t.other.income)}</div>
        <div><span>Returned</span><b>${fmt(t.returned)} THB</b>${extra(t.other.returned)}</div>
        <div><span>Expenses</span><b>${fmt(t.expenses)} THB</b>${extra(t.other.expenses)}</div>
        <div class="fin-dr__total"><span>Total</span><b>${fmt(t.total)} THB</b></div>`;
    }

    function actionsHtml(ro) {
      const sheet = st.data.sheet || {};
      const g = !st.data.saved ? '' : !sheet.configured ? `<span class="muted">${trRu('Google-таблица не подключена (админ: «Настройки» → «Связь»).')}</span>`
        : `<span class="${sheet.status === 'ok' ? 'fin-ok' : sheet.status === 'error' ? 'fin-less' : 'muted'}">${(SHEET[sheet.status === 'error' ? sheet.error : sheet.status] || SHEET.pending)()}</span>`;
      const who = st.data.saved ? `<span class="muted">${trRu('Сохранил(а)')} ${esc(st.data.by || '—')}, ${esc(ctx.dateTime(st.data.at))}${st.data.imported ? ` · ${trRu('из Excel')}` : ''}</span>` : '';
      const dirty = st.dirty[st.day] ? `<span class="fin-dr__warn">${trRu('Есть несохранённые изменения')}</span>` : '';
      // В WhatsApp — сохранённый отчёт; несохранённые правки кнопка сначала сохранит
      const canWa = st.data.canEdit && (st.data.saved || !ro);
      const wa = st.data.wa ? `<span class="fin-ok">📤 ${trRu('Отправлено в WhatsApp')}: ${esc(st.data.wa.by || '—')}, ${esc(ctx.dateTime(st.data.wa.at))}${st.data.at > st.data.wa.at ? ` · <span class="fin-dr__warn">${trRu('после этого отчёт меняли')}</span>` : ''}</span>` : '';
      return `<div class="fin-dr__actions">
          ${ro ? '' : `<button type="button" class="btn btn--primary" data-dr-save${st.saving ? ' disabled' : ''}>${st.saving ? trRu('Сохраняем…') : trRu('Сохранить отчёт')}</button>`}
          ${canWa ? `<button type="button" class="btn fin-dr__wa" data-dr-wa${st.sending || st.saving ? ' disabled' : ''}>${st.sending ? trRu('Отправляем…') : `📤 ${trRu('Отправить в WhatsApp')}`}</button>` : ''}
          ${dirty}${who}${wa}${g}
          ${ro ? '' : `<label class="btn btn--small fin-dr__import">📥 ${trRu('Импорт из Excel')}<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden data-dr-import></label>`}
        </div>
        ${st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}`;
    }

    /* ---------------------------------------------------- Подсказки */

    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const plateIn = (s) => /\((\d{2,5})\)/.exec(s || '')?.[1] || '';
    /** Подсказка уже в отчёте: в той же колонке блок с тем же заголовком (или номером) и те же суммы */
    function inReport(r, s) {
      const amounts = s.lines.filter((l) => l.amount !== null).map((l) => l.amount);
      const plate = plateIn(s.title);
      return r[s.col].some((g) => {
        const sameBlock = norm(g.title) === norm(s.title) || (plate && [g.title, ...g.lines.map((l) => l.text)].some((x) => plateIn(x) === plate));
        if (!sameBlock) return false;
        const have = g.lines.map((l) => l.amount);
        return amounts.every((a) => have.some((h) => Math.abs((h || 0) - a) < 1));
      });
    }

    function suggestionsHtml(r, ro) {
      const list = st.data.suggestions || [];
      if (!list.length) return `<p class="muted jr-small fin-dr__nosug">💡 ${trRu('Из портала за этот день подсказок нет.')}</p>`;
      const fresh = list.filter((s) => !inReport(r, s));
      const colName = Object.fromEntries(COLS);
      const items = list.map((s) => {
        const done = !fresh.includes(s);
        const lines = s.lines.map((l) => (l.amount === null ? esc(l.text) : `${esc(l.text)} <b>${fmt(l.amount)}</b> ${l.currency}${l.method === 'transfer' ? ` (${trRu('перевод')})` : ''}`)).join(' · ');
        return `<li class="${done ? 'is-done' : ''}"><div><span class="pill">${colName[s.col]}</span> <b>${esc(s.title || '—')}</b> — ${lines}
            <div class="muted jr-small">${s.src === 'portal' ? trRu('портал') : trRu('рабочая группа')} · ${esc(s.author || '—')} · ${esc(ctx.dateTime(s.at))}</div></div>
          ${done ? `<span class="fin-ok jr-small">✓ ${trRu('в отчёте')}</span>` : ro ? '' : `<button type="button" class="btn btn--small" data-dr-sug="${esc(s.id)}">＋ ${trRu('Добавить')}</button>`}</li>`;
      }).join('');
      return `<details class="fin-dr__sug"${st.sugOpen ? ' open' : ''} data-dr-sugbox>
          <summary>💡 ${trRu('Подсказки из портала')} (${fresh.length} ${trRu('новых из')} ${list.length})</summary>
          ${!ro && fresh.length > 1 ? `<button type="button" class="btn btn--small" data-dr-sugall>＋ ${trRu('Добавить все новые')}</button>` : ''}
          <ul class="fin-dr__sugs">${items}</ul>
          <p class="muted jr-small">${trRu('Суммы — в батах, как в отчётах группы и «＋ Операция». Проверьте и поправьте, если клиент платил валютой.')}</p>
        </details>`;
    }

    function addSuggestion(s) {
      const d = draft();
      const list = d[s.col];
      let g = list.find((x) => norm(x.title) === norm(s.title));
      if (!g) { g = { title: s.title, lines: [] }; list.push(g); }
      for (const l of s.lines) g.lines.push({ text: l.text, amount: l.amount === null ? '' : String(l.amount), currency: l.currency, method: l.method });
      st.dirty[st.day] = true;
    }

    /* ------------------------------------------------------ Действия */

    async function save() {
      const d = draft();
      const r = report(d);
      if (totals(r).bad) { st.msg = { kind: 'error', text: ERR.bad_amount }; ctx.rerender(); return; }
      st.saving = true;
      st.msg = null;
      ctx.rerender();
      try {
        const data = await send('/finance/daily', JSON.stringify({ day: st.day, report: r }), 'application/json');
        st.data = data;
        st.drafts[data.day] = toDraft(data.report);
        delete st.dirty[data.day];
        st.msg = { kind: 'ok', text: `✓ ${trRu('Отчёт сохранён — он теперь в «Закрытии дня» и сверке.')}` };
        ctx.onSaved?.();
        if (data.sheet?.configured) setTimeout(() => { if (!st.dirty[data.day]) load(data.day); }, 6000);
      } catch (err) {
        st.msg = { kind: 'error', text: ERR[err.code] || trRu('Не удалось сохранить. Попробуйте ещё раз.') };
      }
      st.saving = false;
      ctx.rerender();
    }

    /** «Отправить в WhatsApp»: несохранённое — сначала сохранить; уже отправляли — спросить */
    async function sendWa() {
      if (st.sending) return;
      if (!st.data.saved && !st.dirty[st.day]) { st.msg = { kind: 'error', text: ERR.not_saved }; ctx.rerender(); return; }
      if (st.dirty[st.day]) {
        await save();
        if (st.dirty[st.day]) return;
      }
      if (st.data.wa && !window.confirm(`${trRu('Этот отчёт уже отправляли в WhatsApp')} (${st.data.wa.by || '—'}, ${ctx.dateTime(st.data.wa.at)}). ${trRu('Отправить ещё раз?')}`)) return;
      st.sending = true;
      st.msg = null;
      ctx.rerender();
      try {
        const res = await send('/finance/daily/send', JSON.stringify({ day: st.day }), 'application/json');
        if (res.view?.day === st.day) st.data = res.view;
        st.msg = { kind: res.status === 'sent' || res.status === 'queued' ? 'ok' : 'error', text: (WA[res.status] || WA.failed)() };
      } catch (err) {
        st.msg = { kind: 'error', text: ERR[err.code] || WA.failed() };
      }
      st.sending = false;
      ctx.rerender();
    }

    async function importFile(file) {
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) { st.msg = { kind: 'error', text: ERR.body_too_large }; ctx.rerender(); return; }
      st.msg = { kind: 'ok', text: trRu('Загружаем файл…') };
      ctx.rerender();
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(file);
        });
        const res = await send('/finance/daily/import', JSON.stringify({ file: dataUrl }), 'application/json');
        const days = (list) => list.map(dmy).join(', ');
        const parts = [`✓ ${trRu('Добавлено дней')}: ${res.added.length}${res.added.length ? ` (${days(res.added)})` : ''}.`];
        if (res.skipped.length) parts.push(`${trRu('Уже были в портале — не трогали')}: ${days(res.skipped)}.`);
        for (const m of res.mismatch || []) parts.push(`⚠ ${dmy(m.day)}: Total ${trRu('в файле')} ${fmt(m.file)}, ${trRu('в портале')} ${fmt(m.portal)}.`);
        st.msg = { kind: res.mismatch?.length ? 'error' : 'ok', text: parts.join(' ') };
        ctx.onSaved?.();
        await load(st.day);
      } catch (err) {
        st.msg = { kind: 'error', text: ERR[err.code] || trRu('Не удалось загрузить файл.') };
        ctx.rerender();
      }
    }

    function goDay(day) {
      if (!day || day === st.day) return;
      st.msg = null;
      st.day = day;
      load(day);
      ctx.rerender();
    }

    /** Поле черновика по адресу data-dr-f: «vault», «account», «safe:0:amount», «income:1:title», «income:1:2:amount» */
    function setField(path, value) {
      const d = draft();
      const p = path.split(':');
      if (p[0] === 'vault' || p[0] === 'account') d[p[0]] = value;
      else if (p[0] === 'safe') d.safe[Number(p[1])][p[2]] = value;
      else if (p.length === 3) d[p[0]][Number(p[1])].title = value;
      else d[p[0]][Number(p[1])].lines[Number(p[2])][p[3]] = value;
      st.dirty[st.day] = true;
    }

    function refreshTotals() {
      const t = totals(report(draft()));
      const box = document.querySelector('[data-dr-totals]');
      if (box) box.innerHTML = totalsHtml(t);
      const prev = st.data.prev;
      const warn = document.querySelector('[data-dr-vaultwarn]');
      if (warn) {
        warn.innerHTML = prev && prev.total !== null && Math.abs((amountOf(draft().vault) || 0) - prev.total) >= 1
          ? `<span class="fin-dr__warn">⚠ ${trRu('Vault не равен Total прошлого дня')} (${dmy(prev.day)}: ${fmt(prev.total)} THB)</span>` : '';
      }
    }

    // После перерисовки — фокус туда, где печатали
    function focusField(path) {
      requestAnimationFrame(() => document.querySelector(`[data-dr-f="${path}"]`)?.focus());
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('#fin-daily')) return false;
      if (el.closest('[data-dr-toggle]')) {
        st.open = !isOpen();
        try { localStorage.setItem(OPEN_KEY, st.open ? '1' : '0'); } catch { /* приватный режим */ }
        ctx.rerender();
        return true;
      }
      const step = el.closest('[data-dr-step]');
      if (step) { goDay(addDays(st.day || bkk(Date.now()), Number(step.dataset.drStep))); return true; }
      const tab = el.closest('[data-dr-tab]');
      if (tab) { st.tab = tab.dataset.drTab; ctx.rerender(); return true; }
      if (!draft()) return true;
      const addGroup = el.closest('[data-dr-addgroup]');
      if (addGroup) {
        const c = addGroup.dataset.drAddgroup;
        draft()[c].push({ title: '', lines: [emptyLine()] });
        st.dirty[st.day] = true;
        ctx.rerender();
        focusField(`${c}:${draft()[c].length - 1}:title`);
        return true;
      }
      const addLine = el.closest('[data-dr-addline]');
      if (addLine) {
        const [c, gi] = addLine.dataset.drAddline.split(':');
        const g = draft()[c][Number(gi)];
        g.lines.push(emptyLine());
        st.dirty[st.day] = true;
        ctx.rerender();
        focusField(`${c}:${gi}:${g.lines.length - 1}:text`);
        return true;
      }
      const delLine = el.closest('[data-dr-delline]');
      if (delLine) {
        const [c, gi, li] = delLine.dataset.drDelline.split(':').map((x, i) => (i ? Number(x) : x));
        const [gone] = draft()[c][gi].lines.splice(li, 1);
        // Убрали строку операции — больше сама не встанет
        if (gone?.ref) draft().skip.push(gone.ref);
        st.dirty[st.day] = true;
        ctx.rerender();
        return true;
      }
      const delGroup = el.closest('[data-dr-delgroup]');
      if (delGroup) {
        const [c, gi] = delGroup.dataset.drDelgroup.split(':');
        const g = draft()[c][Number(gi)];
        if (g.lines.some((l) => l.text || l.amount) && !window.confirm(`${trRu('Убрать блок')} «${g.title || '—'}» ${trRu('со всеми строками?')}`)) return true;
        draft()[c].splice(Number(gi), 1);
        for (const l of g.lines) if (l.ref) draft().skip.push(l.ref);
        st.dirty[st.day] = true;
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-dr-addsafe]')) {
        const used = new Set(draft().safe.map((s) => s.currency));
        draft().safe.push({ currency: ['USD', 'EUR', 'RUB', 'USDT', 'CNY', 'GBP', 'AUD'].find((c) => !used.has(c)) || 'USD', amount: '' });
        st.dirty[st.day] = true;
        ctx.rerender();
        focusField(`safe:${draft().safe.length - 1}:amount`);
        return true;
      }
      const delSafe = el.closest('[data-dr-delsafe]');
      if (delSafe) { draft().safe.splice(Number(delSafe.dataset.drDelsafe), 1); st.dirty[st.day] = true; ctx.rerender(); return true; }
      const sug = el.closest('[data-dr-sug]');
      if (sug) {
        const s = (st.data.suggestions || []).find((x) => x.id === sug.dataset.drSug);
        if (s) { addSuggestion(s); st.sugOpen = true; st.tab = s.col; ctx.rerender(); }
        return true;
      }
      if (el.closest('[data-dr-sugall]')) {
        const r = report(draft());
        for (const s of (st.data.suggestions || []).filter((x) => !inReport(r, x))) addSuggestion(s);
        st.sugOpen = true;
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-dr-sugbox] > summary')) { st.sugOpen = !st.sugOpen; return false; }
      if (el.closest('[data-dr-pull]')) {
        if (st.dirty[st.day] && !window.confirm(trRu('Несохранённые правки за этот день пропадут. Подтянуть операции?'))) return true;
        st.msg = null;
        load(st.day, { pull: true });
        return true;
      }
      if (el.closest('[data-dr-save]')) { save(); return true; }
      if (el.closest('[data-dr-wa]')) { sendWa(); return true; }
      return false;
    }

    function onInput(event) {
      const f = event.target.closest?.('#fin-daily [data-dr-f]');
      if (!f || f.tagName === 'SELECT' || !draft()) return false;
      setField(f.dataset.drF, f.value);
      refreshTotals();
      return true;
    }

    function onChange(event) {
      const date = event.target.closest?.('#fin-daily [data-dr-date]');
      if (date) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(date.value)) goDay(date.value);
        return true;
      }
      const imp = event.target.closest?.('#fin-daily [data-dr-import]');
      if (imp) { importFile(imp.files?.[0]); imp.value = ''; return true; }
      const f = event.target.closest?.('#fin-daily [data-dr-f]');
      if (!f || !draft()) return false;
      setField(f.dataset.drF, f.value);
      // Валюта и «нал./перевод» меняют итоги и вид строки — перерисовать
      if (f.tagName === 'SELECT') ctx.rerender(); else refreshTotals();
      return true;
    }

    /** Перед перерисовкой: где стоит курсор (чтобы вернуть) */
    function keepFocus() {
      const el = document.activeElement;
      if (!el?.matches?.('#fin-daily [data-dr-f]') || el.tagName === 'SELECT') return;
      const path = el.dataset.drF;
      const pos = el.selectionStart;
      requestAnimationFrame(() => {
        const box = document.querySelector(`[data-dr-f="${path}"]`);
        if (!box || box === document.activeElement) return;
        box.focus();
        try { box.setSelectionRange(pos, pos); } catch { /* не текстовое поле */ }
      });
    }

    return { load, render, onClick, onInput, onChange, keepFocus, dirty: () => Boolean(st.dirty[st.day]) };
  }

  window.STAFF_FIN_DAILY = { create };
})();
