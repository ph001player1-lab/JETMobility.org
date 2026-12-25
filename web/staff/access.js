/*
 * Вкладка «Доступы» (только админ): сотрудники, роли и права по разделам.
 * Админы — из Google-таблицы (их здесь только видно). Остальных сотрудников
 * админ добавляет здесь, назначает роль, отключает. У каждой роли по каждому
 * разделу: ✏️ меняет / 👁 смотрит / — раздела не видно. Всё сохраняется сразу.
 */
(function () {
  'use strict';

  const LEVEL_ICON = { edit: '✏️', view: '👁', none: '—', on: '✅' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { data: null, failed: false, editing: null, login: null, note: null, busy: false, pick: null };

    async function load() {
      try {
        st.data = await api('/access');
        st.failed = false;
      } catch (err) {
        st.failed = ctx.errorText(err);
      }
      ctx.rerender();
    }

    /** Сообщение под разделом: ✓ сохранено / ошибка */
    function flash(kind, text) {
      st.note = { kind, text };
      ctx.rerender();
      clearTimeout(flash.timer);
      if (kind === 'ok') flash.timer = setTimeout(() => { st.note = null; ctx.rerender(); }, 2500);
    }

    async function call(path, body, okText = t('ac.saved')) {
      if (st.busy) return false;
      st.busy = true;
      try {
        await api(path, { body });
        st.data = await api('/access');
        flash('ok', okText);
        return true;
      } catch (err) {
        flash('error', t(`ac.err.${err.code}`) === `ac.err.${err.code}` ? ctx.errorText(err) : t(`ac.err.${err.code}`));
        return false;
      } finally {
        st.busy = false;
      }
    }

    const roleName = (id) => (id === 'admin' ? t('role.admin') : trRu(st.data?.roles.find((r) => r.id === id)?.name || id));

    /* ---------------------------------------------------------- Сотрудники */

    function staffForm(s) {
      // Новый сотрудник: роль выбирают сами (раньше первой в списке стоял «Админ»)
      const roles = (s.roleId ? '' : `<option value="" disabled selected>${esc(t('ac.pickRole'))}</option>`)
        + `<option value="admin"${s.roleId === 'admin' ? ' selected' : ''}>👑 ${esc(t('role.admin'))}</option>`
        + st.data.roles.map((r) => `<option value="${esc(r.id)}"${r.id === s.roleId ? ' selected' : ''}>${esc(trRu(r.name))}</option>`).join('');
      const sources = (st.data.sources || []).map((x) => `<option value="${x.id}"${x.id === s.sourceId ? ' selected' : ''}>${esc(x.name)}${x.active ? '' : ` (${esc(t('ac.f.sourceOff'))})`}</option>`).join('');
      return `
        <form class="ac-form card" data-ac-staff="${esc(s.id || '')}">
          <h4>${esc(t(s.id ? 'ac.staff.edit' : 'ac.staff.add'))}</h4>
          <div class="ac-form__grid">
            <label class="field"><span>${esc(t('ac.f.name'))}</span><input name="name" class="search" required maxlength="60" value="${esc(s.name || '')}"></label>
            <label class="field"><span>${esc(t('ac.f.email'))}</span><input name="email" type="email" class="search" value="${esc(s.email || '')}" placeholder="name@gmail.com"></label>
            <label class="field"><span>${esc(t('ac.f.role'))}</span><select name="roleId" class="search" required>${roles}</select>
              <span class="muted jr-small" data-ac-guest${s.roleId === 'guest' ? '' : ' hidden'}>👁 ${esc(t('ac.guestFixed'))}</span></label>
            <label class="field"><span>${esc(t('ac.f.whatsapp'))}</span><input name="whatsapp" class="search" inputmode="tel" value="${esc(s.whatsapp ? `+${s.whatsapp}` : '')}" placeholder="+66 6x xxx xxxx"></label>
            <label class="field"><span>${esc(t('ac.f.rate'))}</span><input name="rate" class="search" type="number" min="0" step="1" inputmode="numeric" value="${esc(s.rate ? String(s.rate) : '')}" placeholder="0"></label>
            <label class="field"><span>${esc(t('ac.f.dayRate'))}</span><input name="dayRate" class="search" type="number" min="0" step="1" inputmode="numeric" value="${esc(s.dayRate ? String(s.dayRate) : '')}" placeholder="0"></label>
            <label class="field"><span>${esc(t('ac.f.telegram'))}</span><input name="telegramId" class="search" inputmode="numeric" value="${esc(s.telegramId || '')}" placeholder="123456789"></label>
            <label class="field"><span>${esc(t('ac.f.source'))}</span>
              <select name="sourceId" class="search"><option value="">${esc(t('ac.f.sourceNone'))}</option>${sources}</select>
              <span class="ac-push ac-push--bad jr-small" data-ac-srcwarn${s.roleId === 'agent' && !s.sourceId ? '' : ' hidden'}>⚠ ${esc(t('ac.agentNoSource'))}</span></label>
            <label class="field"><span>${esc(t('ac.f.investor'))}</span><input name="investorPercent" class="search" inputmode="decimal" value="${esc(s.investorPercent ?? '')}" placeholder="${esc(t('ac.f.investorPh'))}"></label>
            <label class="field"><span>${esc(t('ac.f.negative'))}</span><select name="investorNegative" class="search">
              ${['carry', 'zero'].map((x) => `<option value="${x}"${(s.investorNegative || 'carry') === x ? ' selected' : ''}>${esc(t(`ac.neg.${x}`))}</option>`).join('')}</select></label>
          </div>
          <p class="muted jr-small">${esc(t('ac.f.hint'))}</p>
          <div class="ac-form__buttons">
            <button type="submit" class="btn btn--primary btn--small">${esc(t('ac.save'))}</button>
            <button type="button" class="btn btn--small" data-ac-cancel>${esc(t('ac.cancel'))}</button>
          </div>
        </form>`;
    }

    /**
     * «👥 Ещё один вход» — второй человек с тем же кабинетом: своя почта для кода, имя и WhatsApp.
     * Права, источник агента, доля инвестора и заявки у них общие. Админу второй вход не даётся
     */
    function loginsBlock(s) {
      if (!s?.id || s.roleId === 'admin') return '';
      const form = (x) => `
          <form class="ac-login ac-login--edit" data-ac-login="${esc(x.id || '')}" data-ac-login-of="${s.id}">
            <div class="ac-form__grid">
              <label class="field"><span>${esc(t('ac.f.name'))}</span><input name="name" class="search" required maxlength="60" value="${esc(x.name || '')}"></label>
              <label class="field"><span>${esc(t('ac.lg.email'))}</span><input name="email" type="email" class="search" required value="${esc(x.email || '')}" placeholder="name@gmail.com"></label>
              <label class="field"><span>${esc(t('ac.f.whatsapp'))}</span><input name="whatsapp" class="search" inputmode="tel" value="${esc(x.whatsapp ? `+${x.whatsapp}` : '')}" placeholder="+66 6x xxx xxxx"></label>
            </div>
            <div class="ac-form__buttons">
              <button type="submit" class="btn btn--primary btn--small">${esc(t('ac.save'))}</button>
              <button type="button" class="btn btn--small" data-ac-login-cancel>${esc(t('ac.cancel'))}</button>
            </div>
          </form>`;
      const row = (x) => (st.login === x.id ? form(x) : `
          <div class="ac-login${x.active ? '' : ' ac-login--off'}">
            <div><b>${esc(x.name)}</b><div class="muted jr-small">${esc([x.email, x.whatsapp && `WhatsApp +${x.whatsapp}`].filter(Boolean).join(' · '))}${troubleLine(x.loginTrouble)}</div></div>
            <label class="ac-switch"><input type="checkbox" data-ac-login-active="${x.id}"${x.active ? ' checked' : ''}> ${esc(t(x.active ? 'ac.active' : 'ac.inactive'))}</label>
            <span class="ac-login__links"><button type="button" class="link" data-ac-login-edit="${x.id}">${esc(t('ac.edit'))}</button>
            <button type="button" class="link ac-danger" data-ac-login-del="${x.id}">${esc(t('ac.delete'))}</button></span>
          </div>`);
      return `
        <section class="ac-logins card" data-ac-logins>
          <h4>👥 ${esc(t('ac.lg.title'))}</h4>
          <p class="muted jr-small">${esc(t('ac.lg.note', { name: s.name }))}</p>
          ${(s.logins || []).map(row).join('')}
          ${st.login === 'new' ? form({}) : s.connected ? `<button type="button" class="btn btn--small" data-ac-login-add>＋ ${esc(t('ac.lg.add'))}</button>` : `<p class="jr-small">${esc(t('ac.err.login_no_email'))}</p>`}
        </section>`;
    }

    /** Под именем: номер WhatsApp (если имя — не сам номер) и имя из WhatsApp, когда человек уже писал в группу */
    function staffSub(s) {
      const parts = [];
      if (s.whatsapp && /\p{L}/u.test(s.name)) parts.push(`WhatsApp +${s.whatsapp}`);
      if (s.waName && s.waName !== s.name) parts.push(t('ac.waName', { name: s.waName }));
      const source = s.sourceId && (st.data.sources || []).find((x) => x.id === s.sourceId);
      if (source) parts.push(t('ac.cabinetOf', { name: source.name }));
      // Агент без источника: кабинета (ссылки, клиенты, комиссия) у него нет
      const noCab = s.roleId === 'agent' && !s.sourceId ? ` <span class="ac-push ac-push--bad">⚠ ${esc(t('ac.agentNoCabinet'))}</span>` : '';
      if (s.investorPercent !== null && s.investorPercent !== undefined) parts.push(`${t('ac.investorOf', { n: s.investorPercent })} · ${t(`ac.neg.${s.investorNegative || 'carry'}`)}`);
      const push = (s.connected && s.pushFor ? pushLine(s.push) : '') + troubleLine(s.loginTrouble) + noCab;
      // Ещё входы в этот кабинет: кто и с какой почтой
      const more = (s.logins || []).map((x) => `<div class="muted jr-small ac-more${x.active ? '' : ' ac-login--off'}">👥 ${esc([x.name, x.email, x.active ? '' : t('ac.inactive')].filter(Boolean).join(' · '))}</div>`).join('');
      return (parts.length || push ? `<div class="muted jr-small">${esc(parts.join(' · '))}${push}</div>` : '') + more;
    }

    /** Вход по коду прошёл, а браузер не сохранил cookie — сотрудника тут же выкидывает из портала */
    function troubleLine(x) {
      if (!x) return '';
      return ` <span class="ac-push ac-push--bad">${esc(t('ac.loginTrouble', { browser: x.browser || '?', time: ctx.dateTime(x.at) }))}</span>`;
    }

    /** Включены ли у сотрудника уведомления на телефоне/компьютере и доходят ли они */
    function pushLine(p) {
      if (!p) return `<span class="ac-push ac-push--off">${esc(t('ac.pushNone'))}</span>`;
      // Где включены: «Samsung Internet · Android», «Chrome · Android» — у Samsung Internet свои настройки
      const bits = [t('ac.push', { n: p.devices }) + (p.apps?.length ? ` (${p.apps.join(', ')})` : '')];
      if (p.lastOk) bits.push(t('ac.pushLast', { time: ctx.dateTime(p.lastOk) }));
      const fails = p.fails > 0 ? ` <span class="ac-push--bad">${esc(t('ac.pushFails', { n: p.fails }))}</span>` : '';
      return `<span class="ac-push">${esc(bits.join(' · '))}${fails}</span>`;
    }

    function renderStaff() {
      const d = st.data;
      // «Админ» — все права; назначает и снимает только админ (последнего админа снять нельзя)
      const roleOptions = (current) => `<option value="admin"${current === 'admin' ? ' selected' : ''}>👑 ${esc(t('role.admin'))}</option>`
        + d.roles.map((r) => `<option value="${esc(r.id)}"${r.id === current ? ' selected' : ''}>${esc(trRu(r.name))}</option>`).join('');
      // Главные админы — из настроек сервера (их нельзя снять в портале)
      const admins = d.admins.map((a) => `<li>👑 <b>${esc(a.email)}</b> <span class="muted">${esc(t('ac.mainAdmin'))}</span> <span class="muted jr-small">${a.pushFor ? pushLine(a.push) : ''}${troubleLine(a.loginTrouble)}</span></li>`).join('');
      // Без почты — «не подключён»: подсвечиваем, чтобы админ видел, кому ещё нужна почта
      const rows = d.staff.map((s) => `
        <tr class="${s.active ? '' : 'ac-off'}${s.connected ? '' : ' ac-nomail'}">
          <td><b>${esc(s.name)}</b>${staffSub(s)}</td>
          <td class="ac-email">${s.connected ? esc(s.email) : `<span class="ac-badge">${esc(t('ac.notConnected'))}</span>`}</td>
          <td><select class="search ac-select" data-ac-role="${s.id}" aria-label="${esc(t('ac.f.role'))}">${roleOptions(s.roleId)}</select></td>
          <td><label class="ac-switch"><input type="checkbox" data-ac-active="${s.id}"${s.active ? ' checked' : ''}> ${esc(t(s.active ? 'ac.active' : 'ac.inactive'))}</label></td>
          <td>${s.roleId === 'admin' ? `<span class="muted jr-small">🎮 ${esc(t('ac.gameAdmin'))}</span>`
            : `<label class="ac-switch"><input type="checkbox" data-ac-game="${s.id}"${s.game !== false ? ' checked' : ''}> 🎮 ${esc(t(s.game !== false ? 'ac.gameOn' : 'ac.gameOff'))}</label>`}</td>
          <td class="ac-actions">
            ${s.investorPercent !== null && s.investorPercent !== undefined ? `<button type="button" class="link" data-ac-invest="${s.id}">📈 ${esc(t('ac.investCabinet'))}</button>` : ''}
            <button type="button" class="link" data-ac-edit="${s.id}">${esc(t('ac.edit'))}</button>
            <button type="button" class="link ac-danger" data-ac-del="${s.id}">${esc(t('ac.delete'))}</button>
          </td>
        </tr>`).join('');
      const editing = st.editing === 'new' ? staffForm({ roleId: '', active: true })
        : st.editing ? staffForm(staffById(st.editing) || {}) + loginsBlock(staffById(st.editing)) : '';
      return `
        <section class="card ac-sec">
          <h3>${esc(t('ac.staff.title'))}</h3>
          <p class="jr-counts">
            <span class="jr-count jr-count--fresh">${esc(t('ac.connected', { n: d.staff.filter((s) => s.connected && s.active).length }))}</span>
            <span class="jr-count jr-count--${d.staff.some((s) => !s.connected) ? 'late' : 'zero'}">${esc(t('ac.notConnectedN', { n: d.staff.filter((s) => !s.connected).length }))}</span>
          </p>
          <p class="muted jr-small">${esc(t('ac.staff.adminsNote'))}</p>
          <p class="muted jr-small">${esc(t('ac.gameNote'))}</p>
          <ul class="ac-admins">${admins}</ul>
          ${d.staff.length ? `<div class="table-wrap"><table class="ac-table">
            <thead><tr><th>${esc(t('ac.f.name'))}</th><th>${esc(t('ac.f.email'))}</th><th>${esc(t('ac.f.role'))}</th><th>${esc(t('ac.f.access'))}</th><th>${esc(t('ac.f.game'))}</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>` : `<p class="empty">${esc(t('ac.staff.none'))}</p>`}
          ${editing || `<button type="button" class="btn btn--small" data-ac-add>＋ ${esc(t('ac.staff.add'))}</button>`}
          <details class="ac-bulk"${st.bulkOpen ? ' open' : ''} data-ac-bulkbox>
            <summary>${esc(t('ac.bulk.title'))}</summary>
            <form data-ac-bulk>
              <p class="muted jr-small">${esc(t('ac.bulk.how'))}</p>
              <textarea name="text" class="search ac-bulk__text" rows="8" placeholder="${esc(t('ac.bulk.example'))}"></textarea>
              <button type="submit" class="btn btn--small btn--primary">${esc(t('ac.bulk.go'))}</button>
            </form>
          </details>
        </section>`;
    }

    /* --------------------------------------------------------------- Роли */

    // «Гость»: права заданы в коде сервера (только посмотреть) — здесь видно, но не поменять
    const locked = (role) => (role.fixed ? ' disabled' : '');
    const levelsOf = (role, sec) => (role.fixed ? [role.perms[sec.id] || 'none'] : sec.levels);

    function renderRoles() {
      const d = st.data;
      const head = d.roles.map((r) => `
        <th class="ac-role">
          <input class="ac-rname" data-ac-rname="${esc(r.id)}" value="${esc(r.fixed ? trRu(r.name) : r.name)}" maxlength="40" title="${esc(r.fixed ? t('ac.guestFixed') : r.name)}" aria-label="${esc(t('ac.roleName'))}"${locked(r)}>
          <div class="ac-role__meta"><span class="muted" title="${esc(t('ac.people', { n: r.staffCount }))}">👤 ${r.staffCount}</span>
            ${r.fixed ? `<span title="${esc(t('ac.guestFixed'))}">🔒</span>` : r.staffCount ? '' : `<button type="button" class="link ac-danger" data-ac-rdel="${esc(r.id)}" title="${esc(t('ac.delete'))}">🗑</button>`}</div>
        </th>`).join('');
      const body = d.sections.map((sec) => `
        <tr>
          <th class="ac-sec-name">${esc(t(`ac.s.${sec.id}`))}<div class="muted jr-small">${esc(t(`ac.h.${sec.id}`))}</div></th>
          <td class="ac-admin-cell" title="${esc(t('ac.adminFixed'))}">${LEVEL_ICON[sec.levels[0]]}</td>
          ${d.roles.map((r) => `
            <td><select class="ac-level ac-level--${r.perms[sec.id]}" data-ac-perm="${esc(r.id)}" data-ac-section="${esc(sec.id)}" aria-label="${esc(`${r.name}: ${t(`ac.s.${sec.id}`)}`)}"${r.fixed ? ` disabled title="${esc(t('ac.guestFixed'))}"` : ''}>
              ${levelsOf(r, sec).map((l) => `<option value="${l}"${r.perms[sec.id] === l ? ' selected' : ''}>${LEVEL_ICON[l]} ${esc(t(`ac.l.${l}`))}</option>`).join('')}
            </select></td>`).join('')}
        </tr>`).join('');
      return `
        <section class="card ac-sec">
          <h3>${esc(t('ac.roles.title'))}</h3>
          <p class="muted jr-small">${esc(t('ac.roles.note'))}</p>
          ${d.roles.some((r) => r.fixed) ? `<p class="muted jr-small">🔒 ${esc(t('ac.guestFixed'))}</p>` : ''}
          <div class="table-wrap ac-matrix-wrap ac-roles-desk"><table class="ac-matrix">
            <thead><tr><th></th><th class="ac-role ac-role--admin">${esc(t('role.admin'))}<div class="muted jr-small">${esc(t('ac.adminFromSheet'))}</div></th>${head}</tr></thead>
            <tbody>${body}</tbody>
          </table></div>
          ${renderRolesPhone()}
          <form class="ac-newrole" data-ac-newrole>
            <input name="name" class="search" maxlength="40" placeholder="${esc(t('ac.roles.newName'))}" required>
            <button type="submit" class="btn btn--small">＋ ${esc(t('ac.roles.add'))}</button>
          </form>
        </section>`;
    }

    /** Телефон: одна роль за раз — выбор роли сверху, у разделов крупные кнопки уровней */
    function renderRolesPhone() {
      const d = st.data;
      const role = d.roles.find((r) => r.id === st.pick) || d.roles[0];
      if (!role) return '';
      const chips = d.roles.map((r) => `<button type="button" class="chip" data-ac-pick="${esc(r.id)}" aria-pressed="${r.id === role.id}">${esc(trRu(r.name))}</button>`).join('');
      const sections = d.sections.map((sec) => `
        <li>
          <div class="ac-phone-sec"><b>${esc(t(`ac.s.${sec.id}`))}</b><div class="muted jr-small">${esc(t(`ac.h.${sec.id}`))}</div></div>
          <div class="ac-seg" role="group" aria-label="${esc(`${role.name}: ${t(`ac.s.${sec.id}`)}`)}">
            ${levelsOf(role, sec).map((l) => `<button type="button" class="ac-seg__btn ac-seg__btn--${l}" data-ac-set="${esc(role.id)}" data-ac-section="${esc(sec.id)}" data-ac-level="${l}" aria-pressed="${role.perms[sec.id] === l}"${locked(role)}>${LEVEL_ICON[l]} ${esc(t(`ac.l.${l}`))}</button>`).join('')}
          </div>
        </li>`).join('');
      return `
        <div class="ac-roles-phone">
          <p class="muted jr-small">👑 ${esc(t('role.admin'))} — ${esc(t('ac.adminFixed'))}</p>
          <div class="chips ac-rolechips">${chips}</div>
          <div class="ac-phone-role">
            <label class="field"><span>${esc(t('ac.roleName'))}</span>
              <input class="search ac-rname" data-ac-rname="${esc(role.id)}" value="${esc(role.fixed ? trRu(role.name) : role.name)}" maxlength="40"${locked(role)}></label>
            <p class="muted jr-small">${esc(t('ac.people', { n: role.staffCount }))}</p>
            <ul class="ac-phone-secs">${sections}</ul>
            ${role.fixed ? `<p class="muted jr-small">🔒 ${esc(t('ac.guestFixed'))}</p>` : role.staffCount ? '' : `<button type="button" class="btn btn--small ac-danger" data-ac-rdel="${esc(role.id)}">🗑 ${esc(t('ac.delete'))}</button>`}
          </div>
        </div>`;
    }

    /* --------------------------------------------- Роли трёх ИИ-ботов */

    /** Строка раздела или задачи роли ИИ: название, подсказка, кнопки уровней */
    function aiRow(role, id, label, hint) {
      const levels = role.levels[id] || ['view', 'none'];
      return `<li class="ac-ai__row">
          <div><b>${esc(label)}</b>${hint ? `<div class="muted jr-small">${esc(hint)}</div>` : ''}</div>
          <div class="ac-seg" role="group" aria-label="${esc(label)}">
            ${levels.map((l) => `<button type="button" class="ac-seg__btn ac-seg__btn--${l}" data-ac-ai-role="${esc(role.id)}" data-ac-ai="${esc(id)}" data-ac-level="${l}" aria-pressed="${role.perms[id] === l}">${LEVEL_ICON[l]} ${esc(t(`ac.l.${l}`))}</button>`).join('')}
          </div></li>`;
    }

    /**
     * ① бот для клиентов — разделы, только «смотрит» / «нет»; ② распознавание — задачи «работает» / «нет»;
     * ③ Помощник — потолок по всем разделам (меньшее из этой роли и роли того, кто спрашивает);
     * ④ Счетовод и ⑤ Инспектор — задачи «работает» / «нет»; 🧠 ИИ-агенты Совета — потолок, как у ③.
     * Людям эти роли не даются и не удаляются
     */
    function renderAiRoles() {
      const roles = st.data.aiRoles || (st.data.aiRole ? [st.data.aiRole] : []);
      if (!roles.length) return '';
      const card = (role) => {
        if (role.id === 'ai_bot') {
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.ai.s.${id}`), role.perms[id] === 'view' ? '' : t(`ac.ai.off.${id}`))).join('');
          return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">1</span> ${esc(t('ac.ai.title'))}</h4>
            <p class="muted jr-small">${esc(t('ac.ai.note'))}</p><ul class="ac-ai__list">${rows}</ul>
            <p class="muted jr-small">${esc(t('ac.ai.never'))}</p></div>`;
        }
        if (role.id === 'ai_docs') {
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.ai2.t.${id}`), '')).join('');
          return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">2</span> ${esc(t('ac.ai2.title'))}</h4>
            <p class="muted jr-small">${esc(t('ac.ai2.note'))}</p><ul class="ac-ai__list">${rows}</ul></div>`;
        }
        if (role.id === 'ai_ledger') {
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.ai4.t.${id}`), '')).join('');
          return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">4</span> ${esc(t('ac.ai4.title'))}</h4>
            <p class="muted jr-small">${esc(t('ac.ai4.note'))}</p><ul class="ac-ai__list">${rows}</ul>
            <p class="muted jr-small">${esc(t('ac.ai4.never'))}</p></div>`;
        }
        if (role.id === 'ai_inspector') {
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.ai5.t.${id}`), '')).join('');
          return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">5</span> ${esc(t('ac.ai5.title'))}</h4>
            <p class="muted jr-small">${esc(t('ac.ai5.note'))}</p><ul class="ac-ai__list">${rows}</ul>
            <p class="muted jr-small">${esc(t('ac.ai5.never'))}</p></div>`;
        }
        if (role.id === 'ai_dispatcher') {
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.ai6.t.${id}`), '')).join('');
          return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">6</span> ${esc(t('ac.ai6.title'))}</h4>
            <p class="muted jr-small">${esc(t('ac.ai6.note'))}</p><ul class="ac-ai__list">${rows}</ul>
            <p class="muted jr-small">${esc(t('ac.ai6.never'))}</p></div>`;
        }
        if (role.id === 'ai_analyst') {
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.ai7.t.${id}`), '')).join('');
          return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">7</span> ${esc(t('ac.ai7.title'))}</h4>
            <p class="muted jr-small">${esc(t('ac.ai7.note'))}</p><ul class="ac-ai__list">${rows}</ul>
            <p class="muted jr-small">${esc(t('ac.ai7.never'))}</p></div>`;
        }
        // 🧠 ИИ-агенты (Совет): потолок, как у ③, — только «смотрит» / «нет»
        if (role.agent) {
          const sees = role.sections.filter((id) => role.perms[id] === 'view');
          const rows = role.sections.map((id) => aiRow(role, id, t(`ac.s.${id}`), '')).join('');
          return `<div class="ac-ai__card ac-ai__card--agent" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">🧠</span> ${esc(t('ac.ag.title', { name: t(`tm.ai.head_${role.agent}`) }))}</h4>
            <p class="muted jr-small">${esc(t('ac.ag.note'))}</p>
            <p class="jr-small">👁 ${esc(t('ac.ag.sees', { list: sees.map((id) => t(`ac.s.${id}`)).join(', ') || '—' }))}</p>
            <details class="ac-ai__more"${st.aiOpen === role.id ? ' open' : ''} data-ac-ai-more><summary>${esc(t('ac.ai3.edit'))}</summary><ul class="ac-ai__list">${rows}</ul></details></div>`;
        }
        const top = (id) => (role.levels[id] || [])[0];
        const cut = role.sections.filter((id) => role.perms[id] !== top(id));
        const rows = role.sections.map((id) => aiRow(role, id, t(`ac.s.${id}`), '')).join('');
        return `<div class="ac-ai__card" data-ac-ai-card="${esc(role.id)}"><h4><span class="ac-ai__num">3</span> ${esc(t('ac.ai3.title'))}</h4>
          <p class="muted jr-small">${esc(t('ac.ai3.note'))}</p>
          <p class="jr-small">${cut.length ? `⛔ ${esc(t('ac.ai3.cut', { list: cut.map((id) => t(`ac.s.${id}`)).join(', ') }))}` : `✅ ${esc(t('ac.ai3.free'))}`}</p>
          <details class="ac-ai__more"${st.aiOpen === role.id ? ' open' : ''} data-ac-ai-more><summary>${esc(t('ac.ai3.edit'))}</summary><ul class="ac-ai__list">${rows}</ul></details></div>`;
      };
      return `
        <section class="card ac-sec ac-ai">
          <h3>${esc(t('ac.ai.rolesTitle'))}</h3>
          <p class="muted jr-small">${esc(t('ac.ai.rolesNote'))}</p>
          <div class="ac-ai__grid">${roles.map(card).join('')}</div>
          <p class="jr-small"><button type="button" class="link" data-goto="settings">⚙️ ${esc(t('ac.ai.toSettings'))} →</button></p>
        </section>`;
    }

    /* ------------------------------------------------------------ История */

    function logLine(e) {
      const d = e.details || {};
      const who = d.staff || d.role || '';
      // Кого касается — в заголовке; роль — тоже, если менялась сама роль
      const skip = (k) => k === 'staff' || (k === 'role' && e.action.startsWith('role.'));
      const value = (k, v) => (k === 'active' ? t(v === 'on' ? 'ac.active' : 'ac.inactive') : v === true ? '✎' : v);
      const parts = Object.entries(d).filter(([k]) => !skip(k))
        .map(([k, v]) => (Array.isArray(v) ? v.map((x) => x.replace(/^(\w+):/, (m, s) => `${t(`ac.s.${s}`)}:`)).join('; ') : k === 'count' ? v : `${t(`ac.k.${k}`)}: ${value(k, v)}`))
        .filter(Boolean).join(' · ');
      return `<li><span class="muted">${esc(ctx.dateTime(e.at))} · ${esc(e.by === 'system' ? t('ac.system') : e.by)}</span>
        <div><b>${esc(t(`ac.a.${e.action}`))}</b>${who ? ` — ${esc(who)}` : ''}${parts ? `<div class="muted jr-small">${esc(parts)}</div>` : ''}</div></li>`;
    }

    function render() {
      if (st.failed) return `<div class="empty">${esc(st.failed)}</div>`;
      if (!st.data) return `<div class="empty">${esc(t('app.loading'))}</div>`;
      return `
        <div class="ac">
          ${st.note ? `<p class="md-status is-${st.note.kind} ac-note" role="status">${esc(st.note.text)}</p>` : ''}
          ${renderStaff()}
          ${renderRoles()}
          ${renderAiRoles()}
          <section class="card ac-sec">
            <h3>${esc(t('ac.log.title'))}</h3>
            ${st.data.log.length ? `<ul class="ac-log">${st.data.log.map(logLine).join('')}</ul>` : `<p class="muted">${esc(t('ac.log.none'))}</p>`}
          </section>
        </div>`;
    }

    /* ------------------------------------------------------------ События */

    /** Список «Имя; Роль; Почта; WhatsApp» — добавить новых и обновить известных */
    async function bulkImport(text) {
      if (st.busy || !String(text || '').trim()) return;
      st.busy = true;
      st.bulkOpen = true;
      try {
        const r = await api('/access/import', { body: { text } });
        st.data = await api('/access');
        const errors = r.errors.map((e) => `${t('ac.bulk.line', { n: e.line })}: ${t(`ac.err.${e.error}`) === `ac.err.${e.error}` ? e.error : t(`ac.err.${e.error}`)}${e.text ? ` («${e.text}»)` : ''}`);
        flash(errors.length ? 'error' : 'ok', [t('ac.bulk.done', { added: r.added, updated: r.updated }), ...errors].join(' · '));
      } catch (err) {
        flash('error', ctx.errorText(err));
      } finally {
        st.busy = false;
      }
    }

    const staffById = (id) => st.data?.staff.find((s) => s.id === Number(id));
    const loginById = (id) => st.data?.staff.flatMap((s) => s.logins || []).find((x) => x.id === Number(id));

    function onClick(event) {
      const el = event.target;
      if (!el.closest('.ac')) return false;
      if (el.closest('[data-ac-add]')) { st.editing = 'new'; st.login = null; ctx.rerender(); return true; }
      // «Ещё один вход» в тот же кабинет
      if (el.closest('[data-ac-login-add]')) { st.login = 'new'; ctx.rerender(); return true; }
      if (el.closest('[data-ac-login-cancel]')) { st.login = null; ctx.rerender(); return true; }
      const loginEdit = el.closest('[data-ac-login-edit]');
      if (loginEdit) { st.login = Number(loginEdit.dataset.acLoginEdit); ctx.rerender(); return true; }
      const loginDel = el.closest('[data-ac-login-del]');
      if (loginDel) {
        const x = loginById(loginDel.dataset.acLoginDel);
        if (x && window.confirm(t('ac.lg.confirmDelete', { name: x.name }))) call('/access/login/delete', { id: x.id }, t('ac.deleted'));
        return true;
      }
      // Роли ИИ-ботов: раздел или задача — уровень
      const aiBtn = el.closest('[data-ac-ai]');
      if (aiBtn) {
        const ai = (st.data.aiRoles || [st.data.aiRole]).find((r) => r?.id === aiBtn.dataset.acAiRole);
        // Список разделов ③ и ИИ-агента после нажатия остаётся раскрытым
        if (ai?.id === 'ai_assistant' || ai?.agent) st.aiOpen = ai.id;
        if (ai && ai.perms[aiBtn.dataset.acAi] !== aiBtn.dataset.acLevel) call('/access/role', { id: ai.id, perms: { ...ai.perms, [aiBtn.dataset.acAi]: aiBtn.dataset.acLevel } });
        return true;
      }
      // «👁 Глазами инвестора» — его кабинет ровно таким, каким он его видит
      const invest = el.closest('[data-ac-invest]');
      if (invest) { ctx.openInvestor?.(Number(invest.dataset.acInvest)); return true; }
      if (el.closest('[data-ac-cancel]')) { st.editing = null; st.login = null; ctx.rerender(); return true; }
      const edit = el.closest('[data-ac-edit]');
      if (edit) { st.editing = Number(edit.dataset.acEdit); st.login = null; ctx.rerender(); return true; }
      const del = el.closest('[data-ac-del]');
      if (del) {
        const s = staffById(del.dataset.acDel);
        if (s && window.confirm(t('ac.confirmDelete', { name: s.name }))) call('/access/staff/delete', { id: s.id }, t('ac.deleted'));
        return true;
      }
      const pick = el.closest('[data-ac-pick]');
      if (pick) { st.pick = pick.dataset.acPick; ctx.rerender(); return true; }
      const set = el.closest('[data-ac-set]');
      if (set) {
        const role = st.data.roles.find((r) => r.id === set.dataset.acSet);
        if (role && role.perms[set.dataset.acSection] !== set.dataset.acLevel) {
          call('/access/role', { id: role.id, name: role.name, perms: { ...role.perms, [set.dataset.acSection]: set.dataset.acLevel } });
        }
        return true;
      }
      const rdel = el.closest('[data-ac-rdel]');
      if (rdel) {
        const name = roleName(rdel.dataset.acRdel);
        if (window.confirm(t('ac.confirmRoleDelete', { name }))) call('/access/role/delete', { id: rdel.dataset.acRdel }, t('ac.deleted'));
        return true;
      }
      return false;
    }

    function onChange(event) {
      const el = event.target;
      if (!el.closest('.ac')) return false;
      // Форма сотрудника: роль «Агент» без источника — подсказка под полем источника
      const staffForm = el.closest('[data-ac-staff]');
      if (staffForm && (el.name === 'roleId' || el.name === 'sourceId')) {
        const warn = staffForm.querySelector('[data-ac-srcwarn]');
        if (warn) warn.hidden = !(staffForm.elements.roleId.value === 'agent' && !staffForm.elements.sourceId.value);
        const note = staffForm.querySelector('[data-ac-guest]');
        if (note) note.hidden = staffForm.elements.roleId.value !== 'guest';
        return true;
      }
      if (el.dataset.acRole) {
        const s = staffById(el.dataset.acRole);
        if (s) call('/access/staff', { ...s, roleId: el.value });
        return true;
      }
      if (el.dataset.acActive) {
        const s = staffById(el.dataset.acActive);
        if (s) call('/access/staff', { ...s, active: el.checked });
        return true;
      }
      if (el.dataset.acLoginActive) {
        const x = loginById(el.dataset.acLoginActive);
        if (x) call('/access/login', { ...x, active: el.checked });
        return true;
      }
      if (el.dataset.acGame) {
        const s = staffById(el.dataset.acGame);
        if (s) call('/access/staff', { ...s, game: el.checked });
        return true;
      }
      if (el.dataset.acPerm) {
        const role = st.data.roles.find((r) => r.id === el.dataset.acPerm);
        if (role) call('/access/role', { id: role.id, name: role.name, perms: { ...role.perms, [el.dataset.acSection]: el.value } });
        return true;
      }
      if (el.dataset.acRname) {
        const role = st.data.roles.find((r) => r.id === el.dataset.acRname);
        const name = el.value.trim();
        if (role && name && name !== role.name) call('/access/role', { id: role.id, name, perms: role.perms });
        return true;
      }
      return false;
    }

    function onSubmit(event) {
      const form = event.target;
      if (!form.closest('.ac')) return false;
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (form.matches('[data-ac-newrole]')) {
        // Новая роль — без прав (только свои тикеты): дальше админ откроет нужные разделы
        call('/access/role', { name: data.name, perms: { tickets: 'view' } }, t('ac.roleAdded'));
        return true;
      }
      if (form.matches('[data-ac-bulk]')) {
        bulkImport(data.text);
        return true;
      }
      if (form.matches('[data-ac-login]')) {
        const id = form.dataset.acLogin ? Number(form.dataset.acLogin) : undefined;
        const old = id ? loginById(id) : null;
        call('/access/login', { ...data, id, staffId: Number(form.dataset.acLoginOf), active: old ? old.active : true }).then((ok) => {
          if (ok) { st.login = null; ctx.rerender(); }
        });
        return true;
      }
      if (form.matches('[data-ac-staff]')) {
        const id = form.dataset.acStaff ? Number(form.dataset.acStaff) : undefined;
        const old = id ? staffById(id) : null;
        if (data.roleId === 'agent' && !data.sourceId && !window.confirm(t('ac.agentNoSourceConfirm'))) return true;
        call('/access/staff', { ...data, id, sourceId: data.sourceId || null, active: old ? old.active : true }).then((ok) => {
          if (ok) { st.editing = null; ctx.rerender(); }
        });
        return true;
      }
      return false;
    }

    return { load, render, onClick, onChange, onSubmit };
  }

  window.STAFF_ACCESS = { create };
})();
