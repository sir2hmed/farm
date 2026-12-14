import { makeT } from './i18n.js';

/* ---------- basics ---------- */
const root = document.getElementById('app');
let lang = localStorage.getItem('lang') || (navigator.language?.startsWith('ar') ? 'ar' : 'en');
let t = makeT(lang);
let me = null;
let renderId = 0;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n1 = (n, d = 1) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: d });
const today = () => new Date().toISOString().slice(0, 10);
const can = (p) => !!me && me.perms.includes(p);
const TYPES = ['irrigation', 'fertilizing', 'pruning', 'pollination', 'pest_control', 'inspection', 'other'];
const STATUSES = ['healthy', 'attention', 'infested', 'dead'];
const CATS = ['labor', 'utilities', 'fertilizer', 'pest_control', 'equipment', 'other'];
const ROLES = ['admin', 'manager', 'supervisor', 'worker'];

function applyLang() {
  t = makeT(lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.title = t('app');
}
applyLang();

async function api(method, path, body, csv) {
  let res;
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = csv ? 'text/csv' : 'application/json';
    opts.body = csv ? body : JSON.stringify(body ?? {});
  }
  try { res = await fetch('/api' + path, opts); } catch { const e = new Error('offline'); e.code = 'offline'; e.network = true; throw e; }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const e = new Error(data?.error || 'error'); e.code = data?.error || 'generic'; e.status = res.status;
    if (res.status === 401 && path !== '/login' && path !== '/me') { me = null; location.hash = '#/login'; }
    throw e;
  }
  return data;
}
const errText = (e) => { const k = 'err_' + (e.code || 'generic'); return t(k) === k ? t('err_generic') : t(k); };

const opts = (list, sel, label) => list.map((v) => `<option value="${esc(v)}"${String(v) === String(sel ?? '') ? ' selected' : ''}>${esc(label(v))}</option>`).join('');
const farmOpts = (sel, any) => (any ? `<option value="">${esc(t('all_farms'))}</option>` : '') +
  me.farms.map((f) => `<option value="${f.id}"${String(f.id) === String(sel ?? '') ? ' selected' : ''}>${esc(f.name)}</option>`).join('');
const field = (label, input) => `<label class="f"><span>${esc(label)}</span>${input}</label>`;
const chip = (kind, key) => `<span class="chip s-${esc(kind)}">${esc(t(key))}</span>`;
const statusChip = (s) => chip(s, 'status_' + s);
const empty = () => `<p class="muted">${esc(t('empty'))}</p>`;

/* ---------- actions registry (event delegation; no inline handlers because of CSP) ---------- */
const actions = {}; const forms = {}; const changes = {};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) { e.preventDefault(); actions[el.dataset.act](el, e); }
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el, e);
});
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const fn = forms[form.dataset.form]; if (!fn) return;
  const errEl = form.querySelector('.err'); if (errEl) errEl.hidden = true;
  const btn = form.querySelector('button.primary'); if (btn) btn.disabled = true;
  try { await fn(Object.fromEntries(new FormData(form)), form); }
  catch (err) { if (errEl) { errEl.textContent = errText(err); errEl.hidden = false; } }
  finally { if (btn) btn.disabled = false; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function showModal(title, inner) {
  closeModal();
  const d = document.createElement('div');
  d.className = 'modal-bg'; d.id = 'modal';
  d.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><h2>${esc(title)}</h2>${inner}</div>`;
  document.body.appendChild(d);
  d.querySelector('input:not([type=hidden]):not([type=checkbox]),select')?.focus();
}
function closeModal() { document.getElementById('modal')?.remove(); }
actions['close-modal'] = closeModal;
const formButtons = () => `<p class="err" hidden></p><div class="actions"><button type="button" class="btn" data-act="close-modal">${esc(t('cancel'))}</button><button class="btn primary">${esc(t('save'))}</button></div>`;
const done = () => { closeModal(); route(); };

/* ---------- router ---------- */
const NAV = [
  ['dashboard', 'nav_dashboard', ['dashboard.view']], ['trees', 'nav_trees', ['trees.view']], ['map', 'nav_map', ['trees.view']],
  ['care', 'nav_care', ['tasks.view']], ['harvest', 'nav_harvest', ['harvest.view']],
  ['costs', 'nav_costs', ['costs.view', 'inventory.view']], ['users', 'nav_users', ['users.manage']],
];
const allowed = (perms) => perms.some(can);

async function route() {
  const id = ++renderId;
  if (!me) { try { me = await api('GET', '/me'); } catch { me = null; } }
  const parts = (location.hash.slice(2) || '').split('/').filter(Boolean);
  if (!me) { if (parts[0] !== 'login') { location.hash = '#/login'; return; } return renderLogin(); }
  const home = me.role === 'worker' ? '/w/tasks' : '/dashboard';
  if (!parts.length || parts[0] === 'login') { location.hash = '#' + home; return; }
  const isW = parts[0] === 'w';
  if (me.role === 'worker' && !isW && parts[0] !== 'account') { location.hash = '#' + home; return; }
  try {
    let html;
    if (isW) {
      if (!can('treatments.log')) { location.hash = '#' + home; return; }
      flushQueue();
      const screen = { tasks: wTasks, log: wLog, mine: wMine, done: wDone, account: null }[parts[1]];
      if (!screen) { location.hash = '#/w/tasks'; return; }
      html = await screen();
      if (id !== renderId) return;
      root.innerHTML = workerShell(parts[1], html);
    } else {
      const name = parts[0];
      const nav = NAV.find((n) => n[0] === name);
      let fn;
      if (name === 'trees' && parts[1]) fn = () => treeDetail(parts[1]);
      else fn = { dashboard, trees, map: mapScreen, care, harvest, costs, users, account }[name];
      if (!fn || (nav && !allowed(nav[2]))) { location.hash = '#' + home; return; }
      root.innerHTML = shell(name, '<p class="muted">' + esc(t('loading')) + '</p>');
      html = await fn();
      if (id !== renderId) return;
      root.innerHTML = shell(name, html);
    }
    window.scrollTo(0, 0);
  } catch (e) {
    if (id !== renderId || e.status === 401) return;
    root.innerHTML = shell('', `<p class="err">${esc(errText(e))}</p>`);
  }
}
window.addEventListener('hashchange', route);

function shell(active, html) {
  const links = NAV.filter((n) => allowed(n[2])).map((n) => `<a href="#/${n[0]}" class="${n[0] === active ? 'on' : ''}">${esc(t(n[1]))}</a>`).join('');
  return `<div class="shell"><aside class="side">
    <div class="brand"><span class="logo">🌴</span>${esc(t('app'))}</div>
    <nav class="nav">${links}</nav>
    <div class="foot"><div class="who">${esc(me.name)}</div><div class="muted">${esc(t('role_' + me.role))}</div>
    <div class="links"><button class="link" data-act="lang">${esc(t('language'))}</button><a class="link" href="#/account">${esc(t('nav_account'))}</a><button class="link" data-act="logout">${esc(t('sign_out'))}</button></div></div>
  </aside><main class="main">${html}</main></div>`;
}
actions.lang = () => { lang = lang === 'ar' ? 'en' : 'ar'; localStorage.setItem('lang', lang); applyLang(); route(); };
actions.logout = async () => { try { await api('POST', '/logout'); } catch { /* ignore */ } me = null; location.hash = '#/login'; };
actions['open-tree'] = (el) => { location.hash = '#/trees/' + el.dataset.id; };

/* ---------- login ---------- */
function renderLogin() {
  root.innerHTML = `<div class="login"><form class="login-card" data-form="login" autocomplete="on">
    <div class="brand"><span class="logo">🌴</span>${esc(t('app'))}</div>
    <p class="tag">${esc(t('tagline'))}</p>
    ${field(t('email_or_phone'), '<input name="identifier" autocomplete="username" required autofocus>')}
    ${field(t('password_or_pin'), '<input name="secret" type="password" autocomplete="current-password" required>')}
    <p class="err" hidden></p>
    <button class="btn primary block">${esc(t('sign_in'))}</button>
    <p class="muted small">${esc(t('login_hint'))}</p>
    <p><button type="button" class="link" data-act="lang">${esc(t('language'))}</button></p></form></div>`;
}
forms.login = async (d) => { await api('POST', '/login', d); me = null; location.hash = '#/'; route(); };

/* ---------- dashboard ---------- */
async function dashboard() {
  const d = await api('GET', '/dashboard');
  const tot = STATUSES.slice(0, 3).reduce((a, s) => a + d.by_status[s], 0) || 1;
  const bar = STATUSES.slice(0, 3).map((s) => `<i class="s-${s}" style="width:${(d.by_status[s] / tot) * 100}%"></i>`).join('');
  const legend = STATUSES.map((s) => `<span><span class="dotk s-${s}"></span>${esc(t('status_' + s))} <b>${n1(d.by_status[s], 0)}</b></span>`).join('');
  const alerts = [
    ...d.alerts_infested.map((a) => `<div class="alert red">${esc(t('alert_infested', { n: a.n, farm: a.farm, block: a.block || '-' }))}</div>`),
    ...d.alerts_stock.map((a) => `<div class="alert">${esc(t('alert_stock', { item: a.item, qty: n1(a.qty), unit: a.unit || '', level: n1(a.reorder_level) }))}</div>`),
  ].join('') || `<p class="muted">${esc(t('no_alerts'))}</p>`;
  const farms = d.farms.map((f) => `<tr><td><b>${esc(f.name)}</b><div class="muted small">${esc(f.location)}</div></td><td class="num">${n1(f.trees, 0)}</td>
    <td class="num">${f.trees ? n1((f.healthy / f.trees) * 100, 0) : 0}%</td><td class="num">${n1(f.attention + f.infested, 0)}</td><td class="num">${n1(f.open_tasks, 0)}</td></tr>`).join('');
  const week = d.week_tasks.map((k) => `<tr><td>${esc(k.title)}<div class="muted small">${esc(k.farm_name)}</div></td><td>${chip('n', 'type_' + k.type)}</td>
    <td class="num ${k.due && k.due < today() ? 'red' : ''}">${esc(k.due || '')}</td></tr>`).join('');
  return `<div class="head"><h1>${esc(t('overview'))}</h1><div class="tools">${can('trees.edit') ? `<a class="btn primary" href="#/trees">${esc(t('add_tree'))}</a>` : ''}</div></div>
  <div class="grid g4">
    <div class="card kpi"><div class="l">${esc(t('kpi_total'))}</div><div class="v">${n1(d.trees_total, 0)}</div><div class="s">${esc(t('farms'))}: ${d.farms.length}</div></div>
    <div class="card kpi"><div class="l">${esc(t('kpi_healthy'))}</div><div class="v">${n1(d.healthy_pct)}%</div><div class="s">${esc(t('n_of', { a: n1(d.by_status.healthy, 0), b: n1(d.trees_total, 0) }))}</div></div>
    <div class="card kpi"><div class="l">${esc(t('kpi_open'))}</div><div class="v">${n1(d.open_tasks, 0)}</div><div class="s ${d.overdue_tasks ? 'red' : ''}">${esc(t('overdue_n', { n: d.overdue_tasks }))}</div></div>
    <div class="card kpi"><div class="l">${esc(t('kpi_harvest'))}</div><div class="v">${n1(d.harvest_kg, 0)} <small>${esc(t('kg'))}</small></div><div class="s">${esc(t('kg_per_tree', { n: d.avg_kg_per_tree }))}</div></div>
  </div>
  <div class="grid g2 mt">
    <div class="card"><h2>${esc(t('tree_health'))}</h2><div class="bar">${bar}</div><div class="legend">${legend}</div>
      <h2 class="mt">${esc(t('needs_attention'))}</h2>${alerts}</div>
    <div class="card"><h2>${esc(t('this_week'))}</h2>${week ? `<div class="tw"><table><tbody>${week}</tbody></table></div>` : empty()}
      <p><a href="#/care">${esc(t('open_care'))}</a></p></div>
  </div>
  <div class="card mt"><h2>${esc(t('farms'))}</h2><div class="tw"><table><thead><tr><th>${esc(t('farm'))}</th><th>${esc(t('trees_count'))}</th><th>${esc(t('healthy'))}</th><th>${esc(t('needs_attention'))}</th><th>${esc(t('open_tasks'))}</th></tr></thead><tbody>${farms}</tbody></table></div></div>`;
}

/* ---------- tree registry ---------- */
const tq = { q: '', farm_id: '', variety: '', status: '', page: 1 };
const VARIETIES = ['Khalas', 'Sukkary', 'Ajwa', 'Medjool', 'Barhi', 'Sagai', 'Khunaizi', 'Safawi'];
async function trees() {
  const qs = new URLSearchParams({ page: tq.page, per_page: 25 });
  for (const k of ['q', 'farm_id', 'variety', 'status']) if (tq[k]) qs.set(k, tq[k]);
  const d = await api('GET', '/trees?' + qs);
  const rows = d.items.map((r) => {
    const [lt, ld] = (r.last_treatment || '|').split('|');
    return `<tr class="click" data-act="open-tree" data-id="${r.id}"><td><b>${esc(r.code)}</b></td><td>${esc(r.farm_name)}</td><td>${esc(r.block)}</td><td>${esc(r.variety)}</td>
    <td class="num">${r.planted_year ? esc(t('years', { n: new Date().getFullYear() - r.planted_year })) : ''}</td>
    <td>${lt ? esc(t('type_' + lt)) + `<div class="muted small num">${esc(ld)}</div>` : ''}</td><td>${statusChip(r.status)}</td></tr>`;
  }).join('');
  const a = (d.page - 1) * d.per_page + 1; const b = Math.min(d.page * d.per_page, d.total);
  const pages = Math.max(1, Math.ceil(d.total / d.per_page));
  return `<div class="head"><h1>${esc(t('nav_trees'))}</h1><div class="tools">
    ${can('trees.edit') ? `<button class="btn" data-act="import-csv">${esc(t('import_csv'))}</button><button class="btn primary" data-act="tree-new">${esc(t('add_tree'))}</button>` : ''}</div></div>
  <div class="card"><form class="filters" data-form="tree-filter">
    <input name="q" value="${esc(tq.q)}" placeholder="${esc(t('search_ph'))}" aria-label="${esc(t('search'))}">
    <select name="farm_id" aria-label="${esc(t('farm'))}">${farmOpts(tq.farm_id, true)}</select>
    <input name="variety" list="vars" value="${esc(tq.variety)}" placeholder="${esc(t('any_variety'))}" aria-label="${esc(t('variety'))}">
    <datalist id="vars">${VARIETIES.map((v) => `<option value="${v}">`).join('')}</datalist>
    <select name="status" aria-label="${esc(t('status'))}"><option value="">${esc(t('any_status'))}</option>${opts(STATUSES, tq.status, (s) => t('status_' + s))}</select>
    <button class="btn primary">${esc(t('search'))}</button></form>
  ${rows ? `<div class="tw"><table><thead><tr><th>${esc(t('code'))}</th><th>${esc(t('farm'))}</th><th>${esc(t('block'))}</th><th>${esc(t('variety'))}</th><th>${esc(t('age'))}</th><th>${esc(t('last_treatment'))}</th><th>${esc(t('status'))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty()}
  <div class="pager"><span class="muted small">${d.total ? esc(t('showing', { a, b, n: n1(d.total, 0) })) : ''}</span><span>
    <button class="btn sm" data-act="page" data-p="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>${esc(t('prev'))}</button>
    <button class="btn sm" data-act="page" data-p="${d.page + 1}" ${d.page >= pages ? 'disabled' : ''}>${esc(t('next'))}</button></span></div></div>`;
}
forms['tree-filter'] = async (d) => { Object.assign(tq, { q: d.q.trim(), farm_id: d.farm_id, variety: d.variety.trim(), status: d.status, page: 1 }); route(); };
actions.page = (el) => { if (!el.disabled) { tq.page = Number(el.dataset.p); route(); } };
actions['tree-new'] = () => treeForm();

function treeForm(tree) {
  const v = tree || {};
  showModal(tree ? t('edit_tree') : t('new_tree'), `<form data-form="tree-save" data-id="${tree ? tree.id : ''}">
    <div class="row">${field(t('code'), `<input name="code" value="${esc(v.code)}" required maxlength="40">`)}
    ${field(t('farm'), `<select name="farm_id" required>${farmOpts(v.farm_id || me.farms[0]?.id)}</select>`)}</div>
    <div class="row">${field(t('block'), `<input name="block" value="${esc(v.block)}" maxlength="40">`)}
    ${field(t('variety'), `<input name="variety" list="vars2" value="${esc(v.variety)}" maxlength="40"><datalist id="vars2">${VARIETIES.map((x) => `<option value="${x}">`).join('')}</datalist>`)}</div>
    <div class="row">${field(t('planted'), `<input name="planted_year" type="number" min="1900" max="2100" value="${esc(v.planted_year)}">`)}
    ${field(t('status'), `<select name="status">${opts(STATUSES, v.status || 'healthy', (s) => t('status_' + s))}</select>`)}</div>
    <div class="row">${field(t('lat'), `<input name="lat" type="number" step="any" min="-90" max="90" value="${esc(v.lat)}">`)}
    ${field(t('lng'), `<input name="lng" type="number" step="any" min="-180" max="180" value="${esc(v.lng)}">`)}</div>
    ${field(t('notes'), `<textarea name="notes" maxlength="1000">${esc(v.notes)}</textarea>`)}${formButtons()}</form>`);
}
forms['tree-save'] = async (d, form) => {
  const id = form.dataset.id;
  if (id) await api('PUT', '/trees/' + id, d); else await api('POST', '/trees', d);
  done();
};
actions['import-csv'] = () => showModal(t('import_csv'), `<form data-form="csv-import"><p class="muted small">${esc(t('csv_help'))}</p>
  ${field(t('csv_choose'), '<input type="file" name="file" accept=".csv,text/csv" required>')}<p class="ok-msg" hidden id="csvres"></p>${formButtons()}</form>`);
forms['csv-import'] = async (d, form) => {
  const file = form.querySelector('input[type=file]').files[0];
  if (!file) return;
  const r = await api('POST', '/trees/import', await file.text(), true);
  const el = document.getElementById('csvres');
  el.textContent = t('csv_result', { created: r.created, skipped: r.skipped, errors: r.error_count }); el.hidden = false;
  route();
};

async function treeDetail(id) {
  const tr = await api('GET', '/trees/' + encodeURIComponent(id));
  const hist = tr.treatments.map((x) => `<tr><td class="num">${esc((x.at || '').slice(0, 10))}</td><td>${esc(t('type_' + x.type))}</td><td>${esc(x.product)}${x.amount ? ` <span class="muted small">${n1(x.amount)} ${esc(x.unit)}</span>` : ''}</td><td>${esc(x.user_name)}</td></tr>`).join('');
  const max = Math.max(1, ...tr.harvest_by_season.map((h) => h.kg));
  const hv = tr.harvest_by_season.map((h) => `<div class="hbar"><span>${esc(h.season)}</span><span class="t"><i style="width:${(h.kg / max) * 100}%"></i></span><b>${n1(h.kg)}</b></div>`).join('');
  return `<div class="head"><div><a href="#/trees">${esc(t('back'))}</a><h1>${esc(tr.code)} ${statusChip(tr.status)}</h1></div>
    <div class="tools">${can('treatments.log') ? `<button class="btn" data-act="tree-treat" data-id="${tr.id}" data-code="${esc(tr.code)}">${esc(t('log_treatment'))}</button>` : ''}
    ${can('trees.edit') ? `<button class="btn primary" data-act="tree-edit" data-id="${tr.id}">${esc(t('edit'))}</button>` : ''}</div></div>
  <div class="grid g2"><div class="card"><h2>${esc(t('tree_profile'))}</h2><table><tbody>
    <tr><th>${esc(t('farm'))}</th><td>${esc(tr.farm_name)}</td></tr><tr><th>${esc(t('block'))}</th><td>${esc(tr.block)}</td></tr>
    <tr><th>${esc(t('variety'))}</th><td>${esc(tr.variety)}</td></tr><tr><th>${esc(t('planted'))}</th><td>${esc(tr.planted_year)}</td></tr>
    <tr><th>${esc(t('location'))}</th><td class="num">${tr.lat != null ? esc(tr.lat + ', ' + tr.lng) : ''}</td></tr><tr><th>${esc(t('notes'))}</th><td>${esc(tr.notes)}</td></tr></tbody></table></div>
  <div class="card"><h2>${esc(t('yield_season'))}</h2>${hv || empty()}</div></div>
  <div class="card mt"><h2>${esc(t('care_history'))}</h2>${hist ? `<div class="tw"><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('treatment'))}</th><th>${esc(t('product'))}</th><th>${esc(t('done_by'))}</th></tr></thead><tbody>${hist}</tbody></table></div>` : empty()}</div>`;
}
actions['tree-edit'] = async (el) => { treeForm(await api('GET', '/trees/' + el.dataset.id)); };
actions['tree-treat'] = (el) => treatForm(el.dataset.code);

/* ---------- treatment form (desktop modal) ---------- */
function treatForm(code) {
  showModal(t('log_treatment'), `<form data-form="treat-save">
    ${field(t('code'), `<input name="tree_code" value="${esc(code)}" required>`)}
    <div class="row">${field(t('treatment'), `<select name="type">${opts(TYPES, 'inspection', (x) => t('type_' + x))}</select>`)}
    ${field(t('condition'), `<select name="condition"><option value=""></option>${opts(STATUSES, '', (s) => t('status_' + s))}</select>`)}</div>
    <div class="row">${field(t('product'), '<input name="product" maxlength="80">')}${field(t('amount'), '<input name="amount" type="number" step="any" min="0">')}${field(t('unit'), '<input name="unit" maxlength="20">')}</div>
    ${field(t('notes'), '<textarea name="notes"></textarea>')}${formButtons()}</form>`);
}
forms['treat-save'] = async (d) => { await api('POST', '/treatments', d); done(); };

/* ---------- map ---------- */
let mapFarm = '';
async function mapScreen() {
  const pts = await api('GET', '/trees/map' + (mapFarm ? '?farm_id=' + mapFarm : ''));
  let svg = `<p class="muted" style="padding:24px">${esc(t('map_empty'))}</p>`;
  if (pts.length) {
    const W = 900, H = 560, P = 24;
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    const sx = Math.max((maxLng - minLng) * k, 1e-6), sy = Math.max(maxLat - minLat, 1e-6);
    const sc = Math.min((W - 2 * P) / sx, (H - 2 * P) / sy);
    const ox = (W - sx * sc) / 2, oy = (H - sy * sc) / 2;
    const r = pts.length > 3000 ? 2 : pts.length > 500 ? 3 : 4.5;
    const dots = pts.map((p) => `<circle class="dot s-${esc(p.status)}" cx="${(ox + (p.lng - minLng) * k * sc).toFixed(1)}" cy="${(H - oy - (p.lat - minLat) * sc).toFixed(1)}" r="${r}" data-act="open-tree" data-id="${p.id}"><title>${esc(p.code)}</title></circle>`).join('');
    svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('nav_map'))}">${dots}</svg>`;
  }
  return `<div class="head"><h1>${esc(t('nav_map'))}</h1><div class="tools"><select data-change="map-farm" aria-label="${esc(t('farm'))}">${farmOpts(mapFarm, true)}</select></div></div>
  <div class="card"><div class="mapbox">${svg}</div><div class="legend">${STATUSES.map((s) => `<span><span class="dotk s-${s}"></span>${esc(t('status_' + s))}</span>`).join('')}<span class="muted">${esc(t('map_note'))}</span></div></div>`;
}
changes['map-farm'] = (el) => { mapFarm = el.value; route(); };

/* ---------- care ---------- */
let careFarm = '';
async function care() {
  const q = careFarm ? '?farm_id=' + careFarm : '';
  const [tasks, log] = await Promise.all([api('GET', '/tasks' + q), api('GET', '/treatments' + q)]);
  const col = (st) => {
    const items = tasks.filter((k) => k.status === st).map((k) => `<div class="task"><div class="t">${esc(k.title)}</div>
      <div class="m"><span>${chip('n', 'type_' + k.type)}</span><span>${esc(k.farm_name)}${k.block ? ' · ' + esc(k.block) : ''}</span>
      <span class="${k.overdue ? 'red' : ''}">${k.due ? esc(t('due')) + ': ' + esc(k.due) : ''}${k.overdue ? ' · ' + esc(t('overdue')) : ''}</span>
      <span>${esc(k.assignee_name || t('unassigned'))}</span></div>
      ${st === 'scheduled' ? `<button class="btn sm" data-act="task-set" data-id="${k.id}" data-st="in_progress">${esc(t('start'))}</button> ` : ''}
      ${st !== 'done' ? `<button class="btn sm primary" data-act="task-set" data-id="${k.id}" data-st="done">${esc(t('mark_done'))}</button>` : ''}</div>`).join('');
    return `<div class="col"><h3>${esc(t('tstatus_' + st))} (${tasks.filter((k) => k.status === st).length})</h3>${items}</div>`;
  };
  const rows = log.map((x) => `<tr><td class="num">${esc((x.at || '').slice(0, 10))}</td><td>${esc(x.tree_code || '')}</td><td>${esc(x.farm_name)}</td><td>${esc(t('type_' + x.type))}</td><td>${esc(x.product)}</td><td>${esc(x.user_name)}</td></tr>`).join('');
  return `<div class="head"><h1>${esc(t('nav_care'))}</h1><div class="tools"><select data-change="care-farm" aria-label="${esc(t('farm'))}">${farmOpts(careFarm, true)}</select>
    ${can('tasks.manage') ? `<button class="btn primary" data-act="task-new">${esc(t('new_task'))}</button>` : ''}
    ${can('treatments.log') ? `<button class="btn" data-act="tree-treat" data-code="">${esc(t('log_treatment'))}</button>` : ''}</div></div>
  <div class="board">${col('scheduled')}${col('in_progress')}${col('done')}</div>
  <div class="card mt"><h2>${esc(t('treatment_log'))}</h2>${rows ? `<div class="tw"><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('code'))}</th><th>${esc(t('farm'))}</th><th>${esc(t('treatment'))}</th><th>${esc(t('product'))}</th><th>${esc(t('done_by'))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty()}</div>`;
}
changes['care-farm'] = (el) => { careFarm = el.value; route(); };
actions['task-set'] = async (el) => { await api('PATCH', '/tasks/' + el.dataset.id, { status: el.dataset.st }); route(); };
actions['task-new'] = async () => {
  const people = await api('GET', '/assignees');
  showModal(t('new_task'), `<form data-form="task-save">
    ${field(t('task_title'), '<input name="title" required maxlength="200">')}
    <div class="row">${field(t('farm'), `<select name="farm_id" required>${farmOpts(careFarm || me.farms[0]?.id)}</select>`)}${field(t('block'), '<input name="block" maxlength="40">')}</div>
    <div class="row">${field(t('type'), `<select name="type">${opts(TYPES, 'irrigation', (x) => t('type_' + x))}</select>`)}${field(t('due'), '<input type="date" name="due">')}</div>
    <div class="row">${field(t('assignee'), `<select name="assigned_user_id"><option value="">${esc(t('unassigned'))}</option>${people.map((p) => `<option value="${p.id}">${esc(p.name)} (${esc(t('role_' + p.role))})</option>`).join('')}</select>`)}${field(t('tree_count'), '<input type="number" name="tree_count" min="0">')}</div>
    ${formButtons()}</form>`);
};
forms['task-save'] = async (d) => { await api('POST', '/tasks', d); done(); };

/* ---------- harvest ---------- */
let season = new Date().getFullYear();
async function harvest() {
  const d = await api('GET', '/harvest/summary?season=' + season);
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const by = Object.fromEntries(d.by_month.map((m) => [m.month, m.kg]));
  const mx = Math.max(1, ...Object.values(by));
  const cols = months.map((m) => `<div title="${n1(by[m] || 0)}"><i style="height:${((by[m] || 0) / mx) * 100}%"></i>${esc(t('m' + m))}</div>`).join('');
  const hb = (list, label) => { const m = Math.max(1, ...list.map((x) => x.kg)); return list.length ? list.map((x) => `<div class="hbar"><span>${esc(label(x))}</span><span class="t"><i style="width:${(x.kg / m) * 100}%"></i></span><b>${n1(x.kg, 0)}</b></div>`).join('') : empty(); };
  const years = [0, 1, 2].map((i) => new Date().getFullYear() - i);
  return `<div class="head"><h1>${esc(t('nav_harvest'))}</h1><div class="tools"><select data-change="season" aria-label="${esc(t('season'))}">${opts(years, season, String)}</select>
    ${can('harvest.log') ? `<button class="btn primary" data-act="harvest-new">${esc(t('record_harvest'))}</button>` : ''}</div></div>
  <div class="grid g4"><div class="card kpi"><div class="l">${esc(t('total_harvest'))}</div><div class="v">${n1(d.total_kg, 0)} <small>${esc(t('kg'))}</small></div></div>
    <div class="card kpi"><div class="l">${esc(t('avg_tree'))}</div><div class="v">${n1(d.avg_kg_per_tree)} <small>${esc(t('kg'))}</small></div></div>
    <div class="card kpi"><div class="l">${esc(t('trees_count'))}</div><div class="v">${n1(d.trees, 0)}</div></div></div>
  <div class="card mt"><h2>${esc(t('by_month'))}</h2><div class="cols">${cols}</div></div>
  <div class="grid g3 mt"><div class="card"><h2>${esc(t('by_variety'))}</h2>${hb(d.by_variety, (x) => x.variety || t('unknown'))}</div>
    <div class="card"><h2>${esc(t('by_grade'))}</h2>${hb(d.by_grade, (x) => (x.grade ? t('grade_' + x.grade) : t('no_grade')))}</div>
    <div class="card"><h2>${esc(t('by_farm'))}</h2>${hb(d.by_farm, (x) => x.farm)}</div></div>`;
}
changes.season = (el) => { season = Number(el.value); route(); };
actions['harvest-new'] = () => showModal(t('record_harvest'), `<form data-form="harvest-save">
  <div class="row">${field(t('farm'), `<select name="farm_id">${farmOpts(me.farms[0]?.id)}</select>`)}${field(t('tree_optional'), '<input name="tree_code">')}</div>
  <div class="row">${field(t('harvest_kg'), '<input name="kg" type="number" step="any" min="0" required>')}${field(t('grade'), `<select name="grade"><option value=""></option>${opts(['A', 'B', 'C'], '', (g) => t('grade_' + g))}</select>`)}${field(t('date'), `<input type="date" name="date" value="${today()}">`)}</div>
  ${formButtons()}</form>`);
forms['harvest-save'] = async (d) => { if (!d.tree_code) delete d.tree_code; await api('POST', '/harvests', d); done(); };

/* ---------- costs and inventory ---------- */
async function costs() {
  const [e, inv] = await Promise.all([
    can('costs.view') ? api('GET', '/expenses') : null,
    can('inventory.view') ? api('GET', '/inventory') : [],
  ]);
  let out = `<div class="head"><h1>${esc(t('nav_costs'))}</h1><div class="tools">
    ${can('costs.edit') ? `<button class="btn" data-act="expense-new">${esc(t('add_expense'))}</button>` : ''}
    ${can('inventory.edit') ? `<button class="btn primary" data-act="item-new">${esc(t('add_item'))}</button>` : ''}</div></div>`;
  if (e) {
    const mx = Math.max(1, ...e.by_category.map((c) => c.amount));
    const rows = e.items.map((x) => `<tr><td class="num">${esc(x.date)}</td><td>${esc(x.farm_name)}</td><td>${esc(t('cat_' + x.category))}</td><td>${esc(x.note)}</td><td class="num"><b>${n1(x.amount, 2)}</b></td></tr>`).join('');
    out += `<div class="grid g4"><div class="card kpi"><div class="l">${esc(t('spend_year'))}</div><div class="v">${n1(e.total, 0)} <small>${esc(t('currency'))}</small></div></div>
      <div class="card kpi"><div class="l">${esc(t('cost_per_tree'))}</div><div class="v">${n1(e.per_tree)} <small>${esc(t('currency'))}</small></div></div></div>
    <div class="grid g2 mt"><div class="card"><h2>${esc(t('by_category'))}</h2>${e.by_category.map((c) => `<div class="hbar"><span>${esc(t('cat_' + c.category))}</span><span class="t"><i style="width:${(c.amount / mx) * 100}%"></i></span><b>${n1(c.amount, 0)}</b></div>`).join('') || empty()}</div>
    <div class="card"><h2>${esc(t('expenses'))}</h2>${rows ? `<div class="tw"><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('farm'))}</th><th>${esc(t('category'))}</th><th>${esc(t('note'))}</th><th>${esc(t('amount'))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty()}</div></div>`;
  }
  if (can('inventory.view')) {
    const rows = inv.map((i) => `<tr><td><b>${esc(i.item)}</b></td><td>${esc(i.farm_name)}</td><td class="num">${n1(i.qty)} ${esc(i.unit)}</td><td class="num">${n1(i.reorder_level)}</td>
      <td>${i.low ? chip('attention', 'reorder') : chip('healthy', 'ok')}</td>${can('inventory.edit') ? `<td><button class="btn sm" data-act="item-edit" data-id="${i.id}" data-name="${esc(i.item)}" data-qty="${i.qty}">${esc(t('update_stock'))}</button></td>` : ''}</tr>`).join('');
    out += `<div class="card mt"><h2>${esc(t('inventory'))}</h2>${rows ? `<div class="tw"><table><thead><tr><th>${esc(t('item'))}</th><th>${esc(t('farm'))}</th><th>${esc(t('in_stock'))}</th><th>${esc(t('reorder_at'))}</th><th>${esc(t('status'))}</th>${can('inventory.edit') ? '<th></th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>` : empty()}</div>`;
  }
  return out;
}
actions['expense-new'] = () => showModal(t('add_expense'), `<form data-form="expense-save">
  <div class="row">${field(t('farm'), `<select name="farm_id">${farmOpts(me.farms[0]?.id)}</select>`)}${field(t('category'), `<select name="category">${opts(CATS, 'labor', (c) => t('cat_' + c))}</select>`)}</div>
  <div class="row">${field(t('amount') + ' (' + t('currency') + ')', '<input name="amount" type="number" step="any" min="0" required>')}${field(t('date'), `<input type="date" name="date" value="${today()}">`)}</div>
  ${field(t('note'), '<input name="note" maxlength="300">')}${formButtons()}</form>`);
forms['expense-save'] = async (d) => { await api('POST', '/expenses', d); done(); };
actions['item-new'] = () => showModal(t('add_item'), `<form data-form="item-save">
  <div class="row">${field(t('item'), '<input name="item" required maxlength="80">')}${field(t('farm'), `<select name="farm_id">${farmOpts(me.farms[0]?.id)}</select>`)}</div>
  <div class="row">${field(t('quantity'), '<input name="qty" type="number" step="any" min="0" value="0">')}${field(t('unit'), '<input name="unit" maxlength="20">')}${field(t('reorder_at'), '<input name="reorder_level" type="number" step="any" min="0" value="0">')}</div>
  ${formButtons()}</form>`);
forms['item-save'] = async (d) => { await api('POST', '/inventory', d); done(); };
actions['item-edit'] = (el) => showModal(el.dataset.name, `<form data-form="item-update" data-id="${esc(el.dataset.id)}">
  ${field(t('quantity'), `<input name="qty" type="number" step="any" min="0" required value="${esc(el.dataset.qty)}">`)}${formButtons()}</form>`);
forms['item-update'] = async (d, form) => { await api('PUT', '/inventory/' + form.dataset.id, { qty: d.qty }); done(); };

/* ---------- users ---------- */
async function users() {
  const [list, farms] = await Promise.all([api('GET', '/users'), api('GET', '/farms')]);
  window.__farms = farms; window.__users = list;
  const fname = Object.fromEntries(farms.map((f) => [f.id, f.name]));
  const rows = list.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="muted small">${esc(u.email || u.phone || '')}</div></td><td>${esc(t('role_' + u.role))}</td><td>${esc(u.crew)}</td>
    <td>${u.role === 'admin' ? esc(t('all_farms')) : esc(u.farm_ids.map((i) => fname[i]).filter(Boolean).join(', '))}</td>
    <td>${u.active ? chip('healthy', 'active') : chip('dead', 'inactive')}</td><td class="num small">${esc(u.last_login || t('never'))}</td>
    <td><button class="btn sm" data-act="user-edit" data-id="${u.id}">${esc(t('edit'))}</button></td></tr>`).join('');
  const yn = (v) => (v === true ? t('yes') : v === false ? t('no') : v);
  const M = [['p_view', true, true, true, true], ['p_edit', true, true, true, false], ['p_log', true, true, true, true], ['p_tasks', true, true, true, false],
    ['p_costs', true, true, false, false], ['p_stock', true, true, t('view_only'), false], ['p_users', true, false, false, false]];
  return `<div class="head"><h1>${esc(t('nav_users'))}</h1><div class="tools"><button class="btn primary" data-act="user-new">${esc(t('add_user'))}</button></div></div>
  <div class="card"><div class="tw"><table><thead><tr><th>${esc(t('name'))}</th><th>${esc(t('role'))}</th><th>${esc(t('crew'))}</th><th>${esc(t('farms_access'))}</th><th>${esc(t('status'))}</th><th>${esc(t('last_login'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>
  <div class="card mt"><h2>${esc(t('perms_title'))}</h2><div class="tw"><table><thead><tr><th></th>${ROLES.map((r) => `<th>${esc(t('role_' + r))}</th>`).join('')}</tr></thead><tbody>
  ${M.map((r) => `<tr><td>${esc(t(r[0]))}</td>${r.slice(1).map((v) => `<td>${esc(yn(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
  <p class="muted small">${ROLES.map((r) => esc(t('role_' + r)) + ': ' + esc(t('roledesc_' + r))).join(' · ')}</p></div>`;
}
function userForm(u) {
  const v = u || { role: 'worker', farm_ids: [], active: true };
  showModal(u ? t('edit') + ': ' + u.name : t('add_user'), `<form data-form="user-save" data-id="${u ? u.id : ''}">
    <div class="row">${field(t('name'), `<input name="name" value="${esc(v.name)}" required>`)}${field(t('role'), `<select name="role">${opts(ROLES, v.role, (r) => t('role_' + r))}</select>`)}</div>
    <div class="row">${field(t('email'), `<input name="email" type="email" value="${esc(v.email)}">`)}${field(t('phone'), `<input name="phone" inputmode="tel" value="${esc(v.phone)}">`)}</div>
    <p class="muted small">${esc(t('email_or_phone_hint'))}</p>
    ${field(t('crew'), `<input name="crew" maxlength="40" value="${esc(v.crew)}">`)}
    ${field(u ? t('secret_keep') : t('secret_new'), `<input name="secret" autocomplete="new-password" ${u ? '' : 'required'}>`)}
    <div class="f"><span class="small"><b>${esc(t('farms_access'))}</b></span><div class="checks">${window.__farms.map((f) => `<label><input type="checkbox" name="farm" value="${f.id}" ${v.farm_ids.includes(f.id) ? 'checked' : ''}>${esc(f.name)}</label>`).join('')}</div></div>
    ${u ? `<div class="checks"><label><input type="checkbox" name="active" ${v.active ? 'checked' : ''}>${esc(t('active'))}</label></div>` : ''}${formButtons()}</form>`);
}
actions['user-new'] = () => userForm();
actions['user-edit'] = (el) => userForm(window.__users.find((x) => String(x.id) === el.dataset.id));
forms['user-save'] = async (d, form) => {
  const id = form.dataset.id;
  const body = { name: d.name, role: d.role, email: d.email, phone: d.phone, crew: d.crew,
    farm_ids: [...form.querySelectorAll('input[name=farm]:checked')].map((c) => Number(c.value)) };
  if (d.secret) body.secret = d.secret;
  if (id) { body.active = form.querySelector('input[name=active]').checked; await api('PUT', '/users/' + id, body); } else await api('POST', '/users', body);
  done();
};

/* ---------- account ---------- */
async function account() {
  return `<div class="head"><h1>${esc(t('nav_account'))}</h1></div><div class="card" style="max-width:480px"><p class="muted">${esc(t('signed_in_as'))} <b>${esc(me.name)}</b> (${esc(t('role_' + me.role))})</p>
  <h2>${esc(t('change_password'))}</h2><form data-form="pw">${field(t('current_password'), '<input name="current" type="password" autocomplete="current-password" required>')}
  ${field(t('new_password'), '<input name="next" type="password" autocomplete="new-password" required>')}<p class="err" hidden></p><p class="ok-msg" id="pwok" hidden>${esc(t('password_changed'))}</p>
  <button class="btn primary">${esc(t('save'))}</button></form></div>`;
}
forms.pw = async (d, form) => { await api('POST', '/me/password', d); form.reset(); document.getElementById('pwok').hidden = false; };

/* ---------- worker mobile view ---------- */
const wstate = { task: null, result: null, tasks: [] };
function workerShell(active, html) {
  const nav = [['tasks', 'nav_tasks'], ['log', 'nav_log'], ['mine', 'nav_mylogs']];
  const pending = queue().length;
  return `<div class="wrap"><header class="whead"><div class="top"><span class="brand" style="color:#fff;font-size:16px"><span class="logo" style="background:rgba(255,255,255,.2)">🌴</span>${esc(t('app'))}</span>
    <span><button class="link" data-act="lang">${esc(t('language'))}</button> · <button class="link" data-act="logout">${esc(t('sign_out'))}</button></span></div>
    <h1>${esc(t('hello', { name: me.name }))}</h1>${pending ? `<div class="small">${esc(t('pending', { n: pending }))}</div>` : ''}</header>
    <main class="wbody">${html}</main>
    <nav class="wnav">${nav.map((n) => `<a href="#/w/${n[0]}" class="${n[0] === (active === 'done' ? 'log' : active) ? 'on' : ''}">${esc(t(n[1]))}</a>`).join('')}</nav></div>`;
}
async function wTasks() {
  const tasks = await api('GET', '/tasks');
  wstate.tasks = tasks;
  const open = tasks.filter((k) => k.status !== 'done');
  return `<h2 style="margin-bottom:12px">${esc(t('my_tasks'))}</h2>` + (open.length ? open.map((k) => `<div class="wtask"><div class="t">${esc(k.title)}</div>
    <div class="m">${chip('n', 'type_' + k.type)} ${esc(k.farm_name)}${k.block ? ' · ' + esc(k.block) : ''}${k.due ? ` · <span class="${k.overdue ? 'red' : ''}">${esc(k.due)}</span>` : ''}${k.tree_count ? ' · ' + esc(t('tree_count')) + ' ' + k.tree_count : ''}</div>
    <div class="row"><button class="btn primary" data-act="w-start" data-id="${k.id}">${esc(t('log_treatment'))}</button>
    <button class="btn" data-act="task-done" data-id="${k.id}">${esc(t('mark_done'))}</button></div></div>`).join('') : `<p class="muted">${esc(t('no_tasks'))}</p>`);
}
actions['w-start'] = (el) => { wstate.task = wstate.tasks.find((k) => String(k.id) === el.dataset.id) || null; wstate.result = null; location.hash = '#/w/log'; };
actions['task-done'] = async (el) => { await api('PATCH', '/tasks/' + el.dataset.id, { status: 'done' }); route(); };

async function wLog() {
  const k = wstate.task;
  const scan = 'BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia;
  return `<h2 style="margin-bottom:12px">${esc(t('log_treatment'))}</h2>
  ${k ? `<div class="banner"><b>${esc(k.title)}</b><br><span class="muted">${esc(k.farm_name)}${k.block ? ' · ' + esc(k.block) : ''}</span> <button class="link" data-act="w-clear-task">✕</button></div>` : ''}
  <form data-form="w-log" autocomplete="off">
    <label class="f"><span>${esc(t('code'))}</span><div class="row end" style="flex-wrap:nowrap"><input name="tree_code" id="wcode" placeholder="${esc(t('tree_code_ph'))}" style="flex:1 1 auto" autocapitalize="characters" ${k ? '' : 'required'}>
      <button type="button" class="btn" data-act="w-find" style="flex:0 0 auto">${esc(t('find'))}</button>${scan ? `<button type="button" class="btn" data-act="w-scan" style="flex:0 0 auto">${esc(t('scan_qr'))}</button>` : ''}</div></label>
    <p class="ok-msg" id="wfound" hidden></p>
    <p class="small"><b>${esc(t('what_did_you_do'))}</b></p>
    <div class="types">${TYPES.map((x) => `<label><input type="radio" name="type" value="${x}" ${x === (k?.type || 'inspection') ? 'checked' : ''}>${esc(t('type_' + x))}</label>`).join('')}</div>
    <div class="row">${field(t('product'), '<input name="product" maxlength="80">')}${field(t('amount'), '<input name="amount" type="number" step="any" min="0" inputmode="decimal">')}</div>
    ${field(t('condition'), `<select name="condition"><option value=""></option>${opts(STATUSES, '', (s) => t('status_' + s))}</select>`)}
    ${field(t('notes'), '<textarea name="notes" maxlength="1000"></textarea>')}
    <input type="hidden" name="lat"><input type="hidden" name="lng">
    <p><button type="button" class="btn sm" data-act="w-loc">📍 ${esc(t('add_location'))}</button> <span class="ok-msg" id="wloc" hidden>${esc(t('location_added'))}</span></p>
    <p class="err" hidden></p><button class="btn primary block" style="min-height:48px">${esc(t('save_treatment'))}</button></form>`;
}
actions['w-clear-task'] = () => { wstate.task = null; route(); };
actions['w-find'] = async () => {
  const code = document.getElementById('wcode').value.trim(); const out = document.getElementById('wfound');
  if (!code) return;
  try { const r = await api('GET', '/trees/lookup?code=' + encodeURIComponent(code)); out.textContent = t('tree_found', { code: r.code, farm: r.farm_name }); out.className = 'ok-msg'; }
  catch (e) { out.textContent = errText(e); out.className = 'err'; }
  out.hidden = false;
};
actions['w-loc'] = () => navigator.geolocation?.getCurrentPosition((p) => {
  const f = document.querySelector('form[data-form=w-log]');
  f.lat.value = p.coords.latitude.toFixed(6); f.lng.value = p.coords.longitude.toFixed(6); document.getElementById('wloc').hidden = false;
}, () => {}, { enableHighAccuracy: true, timeout: 10000 });
let scanStream = null;
actions['w-scan'] = async () => {
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch { return; }
  const o = document.createElement('div'); o.className = 'scan'; o.id = 'scan';
  o.innerHTML = `<video playsinline muted></video><button class="btn" data-act="w-scan-stop">${esc(t('close'))}</button>`;
  document.body.appendChild(o);
  const v = o.querySelector('video'); v.srcObject = scanStream; await v.play().catch(() => {});
  const det = new BarcodeDetector({ formats: ['qr_code'] });
  const tick = async () => {
    if (!document.getElementById('scan')) return;
    try {
      const r = await det.detect(v);
      if (r.length) {
        let val = r[0].rawValue.trim();
        try { const u = new URL(val); val = u.searchParams.get('code') || u.pathname.split('/').filter(Boolean).pop() || val; } catch { /* plain code */ }
        document.getElementById('wcode').value = val; actions['w-scan-stop'](); actions['w-find'](); return;
      }
    } catch { /* keep trying */ }
    setTimeout(tick, 400);
  };
  tick();
};
actions['w-scan-stop'] = () => { scanStream?.getTracks().forEach((x) => x.stop()); scanStream = null; document.getElementById('scan')?.remove(); };

const queue = () => { try { return JSON.parse(localStorage.getItem('pt_queue') || '[]'); } catch { return []; } };
const saveQueue = (q) => localStorage.setItem('pt_queue', JSON.stringify(q));
let flushing = false;
async function flushQueue() {
  if (flushing) return; flushing = true;
  try {
    let q = queue();
    while (q.length) {
      try { await api('POST', '/treatments', q[0]); } catch (e) { if (e.network) break; }
      q = q.slice(1); saveQueue(q);
    }
  } finally { flushing = false; }
}
window.addEventListener('online', flushQueue);
forms['w-log'] = async (d) => {
  const body = { ...d, task_id: wstate.task?.id };
  if (!body.tree_code) { delete body.tree_code; body.farm_id = wstate.task?.farm_id; }
  for (const k of ['lat', 'lng', 'amount', 'condition', 'product', 'notes']) if (body[k] === '') delete body[k];
  try { await api('POST', '/treatments', body); wstate.result = 'online'; }
  catch (e) {
    if (!e.network) throw e;
    saveQueue([...queue(), body]); wstate.result = 'offline';
  }
  wstate.task = null; location.hash = '#/w/done'; route();
};
async function wDone() {
  const off = wstate.result === 'offline';
  return `<div class="done"><div class="tick">✓</div><h2>${esc(t('saved'))}</h2><p class="muted">${esc(off ? t('saved_offline') : t('saved_online'))}</p>
  <p><a class="btn primary block" href="#/w/log">${esc(t('log_another'))}</a></p><p><a class="btn block" href="#/w/tasks">${esc(t('back_tasks'))}</a></p></div>`;
}
async function wMine() {
  const rows = await api('GET', '/treatments');
  return `<h2 style="margin-bottom:12px">${esc(t('nav_mylogs'))}</h2>` + (rows.length ? rows.map((x) => `<div class="wtask"><div class="t">${esc(t('type_' + x.type))}${x.tree_code ? ' · ' + esc(x.tree_code) : ''}</div>
    <div class="m">${esc((x.at || '').slice(0, 16))} · ${esc(x.farm_name)}${x.product ? ' · ' + esc(x.product) : ''}</div></div>`).join('') : empty());
}

route();
