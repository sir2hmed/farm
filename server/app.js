import fs from 'node:fs';
import path from 'node:path';
import { hashPassword, verifyPassword, signToken, readToken, can, PERMS, parseCookies } from './auth.js';

export const TYPES = ['irrigation', 'fertilizing', 'pruning', 'pollination', 'pest_control', 'inspection', 'other'];
export const STATUSES = ['healthy', 'attention', 'infested', 'dead'];
const TASK_STATUS = ['scheduled', 'in_progress', 'done'];
const GRADES = ['A', 'B', 'C'];
const CATEGORIES = ['labor', 'utilities', 'fertilizer', 'pest_control', 'equipment', 'other'];
const ROLES = ['admin', 'manager', 'supervisor', 'worker'];
const SESSION_DAYS = 14;

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const bad = (code = 'invalid') => new HttpError(400, code);
const today = () => new Date().toISOString().slice(0, 10);

// ---- tiny validators (throw 400 on bad input) ----
const str = (v, { max = 200, required = false } = {}) => {
  if (v === undefined || v === null || v === '') { if (required) throw bad('required'); return null; }
  const s = String(v).trim();
  if (!s && required) throw bad('required');
  if (s.length > max) throw bad('too_long');
  return s || null;
};
const num = (v, { min = -1e12, max = 1e12, required = false } = {}) => {
  if (v === undefined || v === null || v === '') { if (required) throw bad('required'); return null; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad('invalid_number');
  return n;
};
const int = (v, o) => { const n = num(v, o); return n === null ? null : Math.trunc(n); };
const oneOf = (v, list, { required = false } = {}) => {
  if (v === undefined || v === null || v === '') { if (required) throw bad('required'); return null; }
  if (!list.includes(v)) throw bad('invalid_choice');
  return v;
};
const date = (v, { required = false } = {}) => {
  const s = str(v, { max: 10, required });
  if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad('invalid_date');
  return s;
};
const normPhone = (s) => String(s || '').replace(/[^\d]/g, '');
const normEmail = (s) => String(s || '').trim().toLowerCase();

function checkSecret(role, secret) {
  const s = String(secret || '');
  if (role === 'worker') { if (!/^\d{4,12}$/.test(s)) throw bad('pin_4_to_12_digits'); }
  else if (s.length < 8) throw bad('password_min_8');
  return s;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

export function createApp({ db, secret, secureCookie = false, publicDir }) {
  const attempts = new Map(); // login throttling

  // ---------- helpers bound to db ----------
  const farmIds = (user) => (user.role === 'admin' ? null
    : db.all('SELECT farm_id FROM user_farms WHERE user_id = ?', user.id).map((r) => r.farm_id));
  const scope = (user, col = 'farm_id') => {
    const ids = user.farms;
    if (ids === null) return { sql: '1=1', params: [] };
    if (!ids.length) return { sql: '0=1', params: [] };
    return { sql: `${col} IN (${ids.map(() => '?').join(',')})`, params: ids };
  };
  const assertFarm = (user, farmId) => {
    if (!farmId) throw bad('farm_required');
    if (user.farms !== null && !user.farms.includes(farmId)) throw new HttpError(403, 'forbidden_farm');
    if (!db.get('SELECT 1 x FROM farms WHERE id = ?', farmId)) throw new HttpError(404, 'farm_not_found');
  };
  const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, crew: u.crew });

  function findTree(user, body) {
    let t = null;
    if (body.tree_id) t = db.get('SELECT * FROM trees WHERE id = ?', int(body.tree_id));
    else if (body.tree_code) t = db.get('SELECT * FROM trees WHERE code = ?', String(body.tree_code).trim());
    if ((body.tree_id || body.tree_code) && !t) throw new HttpError(404, 'tree_not_found');
    if (t) assertFarm(user, t.farm_id);
    return t;
  }

  // ---------- route table ----------
  const routes = [];
  const route = (method, pattern, perm, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, perm, handler });
  };

  // ---------- auth ----------
  route('POST', '/api/login', 'public', ({ body, req, setCookie }) => {
    const ident = String(body.identifier || '').trim();
    const secretIn = String(body.secret || '');
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '';
    const key = `${ip}|${ident.toLowerCase()}`;
    const a = attempts.get(key) || { n: 0, reset: Date.now() + 15 * 60e3 };
    if (Date.now() > a.reset) { a.n = 0; a.reset = Date.now() + 15 * 60e3; }
    if (a.n >= 8) throw new HttpError(429, 'too_many_attempts');
    const user = ident.includes('@')
      ? db.get('SELECT * FROM users WHERE email = ?', normEmail(ident))
      : db.get('SELECT * FROM users WHERE phone = ?', normPhone(ident));
    const ok = user && user.active && verifyPassword(secretIn, user.pw_hash);
    if (!ok) { a.n++; attempts.set(key, a); throw new HttpError(401, 'invalid_credentials'); }
    attempts.delete(key);
    db.run("UPDATE users SET last_login = datetime('now') WHERE id = ?", user.id);
    setCookie('pt', signToken(secret, user.id, SESSION_DAYS * 86400), SESSION_DAYS * 86400);
    return { user: publicUser(user) };
  });
  route('POST', '/api/logout', 'public', ({ setCookie }) => { setCookie('pt', '', 0); return { ok: true }; });
  route('GET', '/api/me', 'auth', ({ user }) => ({
    ...publicUser(user),
    farms: db.all(`SELECT id, name FROM farms WHERE ${scope(user, 'id').sql} ORDER BY name`, ...scope(user, 'id').params),
    perms: [...PERMS[user.role]],
  }));
  route('POST', '/api/me/password', 'auth', ({ user, body }) => {
    const full = db.get('SELECT pw_hash FROM users WHERE id = ?', user.id);
    if (!verifyPassword(String(body.current || ''), full.pw_hash)) throw new HttpError(401, 'invalid_credentials');
    db.run('UPDATE users SET pw_hash = ? WHERE id = ?', hashPassword(checkSecret(user.role, body.next)), user.id);
    return { ok: true };
  });

  // ---------- farms ----------
  route('GET', '/api/farms', 'auth', ({ user }) => {
    const s = scope(user, 'f.id');
    return db.all(`SELECT f.id, f.name, f.location,
      (SELECT COUNT(*) FROM trees t WHERE t.farm_id = f.id AND t.status != 'dead') trees
      FROM farms f WHERE ${s.sql} ORDER BY f.name`, ...s.params);
  });
  route('POST', '/api/farms', 'farms.manage', ({ body }) => {
    const r = db.run('INSERT INTO farms (name, location) VALUES (?, ?)', str(body.name, { required: true }), str(body.location));
    return { id: Number(r.lastInsertRowid) };
  });
  route('PUT', '/api/farms/:id', 'farms.manage', ({ params, body }) => {
    db.run('UPDATE farms SET name = ?, location = ? WHERE id = ?', str(body.name, { required: true }), str(body.location), int(params.id));
    return { ok: true };
  });

  // ---------- users (admin) ----------
  const userRow = (u) => ({
    ...publicUser(u), active: !!u.active, last_login: u.last_login,
    farm_ids: db.all('SELECT farm_id FROM user_farms WHERE user_id = ?', u.id).map((r) => r.farm_id),
  });
  const setFarms = (uid, ids) => {
    db.run('DELETE FROM user_farms WHERE user_id = ?', uid);
    for (const id of [...new Set((ids || []).map(Number))]) {
      if (db.get('SELECT 1 x FROM farms WHERE id = ?', id)) db.run('INSERT INTO user_farms (user_id, farm_id) VALUES (?, ?)', uid, id);
    }
  };
  route('GET', '/api/users', 'users.manage', () => db.all('SELECT * FROM users ORDER BY role, name').map(userRow));
  route('POST', '/api/users', 'users.manage', ({ body }) => {
    const role = oneOf(body.role, ROLES, { required: true });
    const email = body.email ? normEmail(body.email) : null;
    const phone = body.phone ? normPhone(body.phone) : null;
    if (!email && !phone) throw bad('email_or_phone_required');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('invalid_email');
    try {
      const r = db.run('INSERT INTO users (name, email, phone, pw_hash, role, crew) VALUES (?,?,?,?,?,?)',
        str(body.name, { required: true }), email, phone, hashPassword(checkSecret(role, body.secret)), role, str(body.crew, { max: 40 }));
      setFarms(Number(r.lastInsertRowid), body.farm_ids);
      return { id: Number(r.lastInsertRowid) };
    } catch (e) { if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'already_exists'); throw e; }
  });
  route('PUT', '/api/users/:id', 'users.manage', ({ params, body, user }) => {
    const id = int(params.id);
    const cur = db.get('SELECT * FROM users WHERE id = ?', id);
    if (!cur) throw new HttpError(404, 'not_found');
    const role = body.role !== undefined ? oneOf(body.role, ROLES, { required: true }) : cur.role;
    const active = body.active !== undefined ? (body.active ? 1 : 0) : cur.active;
    if ((cur.role === 'admin' && (role !== 'admin' || !active)) &&
      db.get("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id != ?", id).n === 0) throw bad('last_admin');
    if (id === user.id && !active) throw bad('cannot_deactivate_self');
    const email = body.email !== undefined ? (body.email ? normEmail(body.email) : null) : cur.email;
    const phone = body.phone !== undefined ? (body.phone ? normPhone(body.phone) : null) : cur.phone;
    if (!email && !phone) throw bad('email_or_phone_required');
    const pw = body.secret ? hashPassword(checkSecret(role, body.secret)) : cur.pw_hash;
    try {
      db.run('UPDATE users SET name=?, email=?, phone=?, role=?, crew=?, active=?, pw_hash=? WHERE id=?',
        body.name !== undefined ? str(body.name, { required: true }) : cur.name, email, phone, role,
        body.crew !== undefined ? str(body.crew, { max: 40 }) : cur.crew, active, pw, id);
    } catch (e) { if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'already_exists'); throw e; }
    if (body.farm_ids) setFarms(id, body.farm_ids);
    return { ok: true };
  });

  // ---------- trees ----------
  const treeFields = (body, user, partial = false) => {
    const f = {};
    const take = (k, fn) => { if (!partial || body[k] !== undefined) f[k] = fn(body[k]); };
    take('code', (v) => str(v, { max: 40, required: true }));
    take('farm_id', (v) => int(v, { required: true }));
    take('block', (v) => str(v, { max: 40 }));
    take('variety', (v) => str(v, { max: 40 }));
    take('planted_year', (v) => int(v, { min: 1900, max: 2100 }));
    take('status', (v) => oneOf(v, STATUSES) || 'healthy');
    take('lat', (v) => num(v, { min: -90, max: 90 }));
    take('lng', (v) => num(v, { min: -180, max: 180 }));
    take('notes', (v) => str(v, { max: 1000 }));
    if (f.farm_id) assertFarm(user, f.farm_id);
    return f;
  };
  route('GET', '/api/trees', 'trees.view', ({ user, query }) => {
    const s = scope(user, 't.farm_id');
    const w = [s.sql]; const p = [...s.params];
    if (query.farm_id) { w.push('t.farm_id = ?'); p.push(int(query.farm_id)); }
    if (query.variety) { w.push('t.variety = ?'); p.push(query.variety); }
    if (oneOf(query.status, STATUSES)) { w.push('t.status = ?'); p.push(query.status); }
    if (query.q) { w.push('(t.code LIKE ? OR t.block LIKE ?)'); p.push(`%${query.q}%`, `%${query.q}%`); }
    const per = Math.min(int(query.per_page, { min: 1, max: 200 }) || 25, 200);
    const page = Math.max(int(query.page, { min: 1 }) || 1, 1);
    const where = w.join(' AND ');
    const total = db.get(`SELECT COUNT(*) n FROM trees t WHERE ${where}`, ...p).n;
    const items = db.all(`SELECT t.*, f.name farm_name,
        (SELECT type || '|' || date(at) FROM treatments x WHERE x.tree_id = t.id ORDER BY at DESC, id DESC LIMIT 1) last_treatment,
        (SELECT kg FROM harvests h WHERE h.tree_id = t.id ORDER BY date DESC, id DESC LIMIT 1) last_kg
      FROM trees t JOIN farms f ON f.id = t.farm_id WHERE ${where}
      ORDER BY t.code LIMIT ? OFFSET ?`, ...p, per, (page - 1) * per);
    return { items, total, page, per_page: per };
  });
  route('GET', '/api/trees/map', 'trees.view', ({ user, query }) => {
    const s = scope(user, 'farm_id');
    const farm = int(query.farm_id);
    return db.all(`SELECT id, code, block, variety, status, lat, lng FROM trees
      WHERE ${s.sql} ${farm ? 'AND farm_id = ?' : ''} AND lat IS NOT NULL AND lng IS NOT NULL LIMIT 20000`,
    ...s.params, ...(farm ? [farm] : []));
  });
  route('GET', '/api/trees/lookup', 'trees.view', ({ user, query }) => {
    const t = db.get('SELECT t.*, f.name farm_name FROM trees t JOIN farms f ON f.id = t.farm_id WHERE t.code = ?', String(query.code || '').trim());
    if (!t) throw new HttpError(404, 'tree_not_found');
    assertFarm(user, t.farm_id);
    return t;
  });
  route('GET', '/api/trees/:id', 'trees.view', ({ user, params }) => {
    const t = db.get('SELECT t.*, f.name farm_name FROM trees t JOIN farms f ON f.id = t.farm_id WHERE t.id = ?', int(params.id));
    if (!t) throw new HttpError(404, 'not_found');
    assertFarm(user, t.farm_id);
    t.treatments = db.all(`SELECT x.*, u.name user_name FROM treatments x JOIN users u ON u.id = x.user_id
      WHERE x.tree_id = ? ORDER BY x.at DESC, x.id DESC LIMIT 50`, t.id);
    t.harvest_by_season = db.all('SELECT season, ROUND(SUM(kg), 1) kg FROM harvests WHERE tree_id = ? GROUP BY season ORDER BY season', t.id);
    return t;
  });
  route('POST', '/api/trees', 'trees.edit', ({ user, body }) => {
    const f = treeFields(body, user);
    try {
      const r = db.run(`INSERT INTO trees (code, farm_id, block, variety, planted_year, status, lat, lng, notes)
        VALUES (?,?,?,?,?,?,?,?,?)`, f.code, f.farm_id, f.block, f.variety, f.planted_year, f.status, f.lat, f.lng, f.notes);
      return { id: Number(r.lastInsertRowid) };
    } catch (e) { if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'code_exists'); throw e; }
  });
  route('PUT', '/api/trees/:id', 'trees.edit', ({ user, params, body }) => {
    const cur = db.get('SELECT * FROM trees WHERE id = ?', int(params.id));
    if (!cur) throw new HttpError(404, 'not_found');
    assertFarm(user, cur.farm_id);
    const f = { ...cur, ...treeFields(body, user, true) };
    try {
      db.run(`UPDATE trees SET code=?, farm_id=?, block=?, variety=?, planted_year=?, status=?, lat=?, lng=?, notes=? WHERE id=?`,
        f.code, f.farm_id, f.block, f.variety, f.planted_year, f.status, f.lat, f.lng, f.notes, cur.id);
    } catch (e) { if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'code_exists'); throw e; }
    return { ok: true };
  });
  route('POST', '/api/trees/import', 'trees.edit', ({ user, body }) => {
    const rows = parseCsv(String(body.csv || ''));
    if (rows.length < 2) throw bad('empty_csv');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    for (const need of ['code', 'farm']) if (!head.includes(need)) throw bad(`missing_column_${need}`);
    const idx = (k) => head.indexOf(k);
    const farms = db.all('SELECT id, name FROM farms');
    let created = 0, skipped = 0; const errors = [];
    db.tx(() => {
      rows.slice(1).forEach((r, i) => {
        if (r.every((c) => !c.trim())) return;
        const get = (k) => (idx(k) >= 0 ? r[idx(k)]?.trim() : '');
        try {
          const farm = farms.find((f) => f.name.toLowerCase() === get('farm').toLowerCase());
          if (!farm) throw bad('unknown_farm');
          assertFarm(user, farm.id);
          const f = treeFields({ code: get('code'), farm_id: farm.id, block: get('block'), variety: get('variety'),
            planted_year: get('planted_year'), status: get('status') || 'healthy', lat: get('lat'), lng: get('lng') }, user);
          if (db.get('SELECT 1 x FROM trees WHERE code = ?', f.code)) { skipped++; return; }
          db.run('INSERT INTO trees (code, farm_id, block, variety, planted_year, status, lat, lng) VALUES (?,?,?,?,?,?,?,?)',
            f.code, f.farm_id, f.block, f.variety, f.planted_year, f.status, f.lat, f.lng);
          created++;
        } catch (e) { errors.push({ line: i + 2, error: e.code || e.message }); }
      });
    });
    return { created, skipped, errors: errors.slice(0, 50), error_count: errors.length };
  });

  // ---------- tasks ----------
  const taskSelect = `SELECT k.*, f.name farm_name, u.name assignee_name FROM tasks k
    JOIN farms f ON f.id = k.farm_id LEFT JOIN users u ON u.id = k.assigned_user_id`;
  route('GET', '/api/tasks', 'tasks.view', ({ user, query }) => {
    const s = scope(user, 'k.farm_id'); const w = [s.sql]; const p = [...s.params];
    if (user.role === 'worker') { w.push('k.assigned_user_id = ?'); p.push(user.id); }
    if (oneOf(query.status, TASK_STATUS)) { w.push('k.status = ?'); p.push(query.status); }
    if (query.farm_id) { w.push('k.farm_id = ?'); p.push(int(query.farm_id)); }
    return db.all(`${taskSelect} WHERE ${w.join(' AND ')} ORDER BY k.status = 'done', k.due IS NULL, k.due, k.id LIMIT 300`, ...p)
      .map((t) => ({ ...t, overdue: t.status !== 'done' && !!t.due && t.due < today() }));
  });
  const assignee = (user, id, farmId) => {
    if (!id) return null;
    const u = db.get('SELECT id, role FROM users WHERE id = ? AND active = 1', int(id));
    if (!u) throw bad('invalid_assignee');
    if (u.role !== 'admin' && !db.get('SELECT 1 x FROM user_farms WHERE user_id = ? AND farm_id = ?', u.id, farmId)) throw bad('assignee_not_in_farm');
    return u.id;
  };
  route('POST', '/api/tasks', 'tasks.manage', ({ user, body }) => {
    const farmId = int(body.farm_id, { required: true }); assertFarm(user, farmId);
    const type = oneOf(body.type, TYPES, { required: true });
    const r = db.run('INSERT INTO tasks (farm_id, block, type, title, due, tree_count, assigned_user_id, created_by) VALUES (?,?,?,?,?,?,?,?)',
      farmId, str(body.block, { max: 40 }), type, str(body.title, { required: true }), date(body.due),
      int(body.tree_count, { min: 0 }), assignee(user, body.assigned_user_id, farmId), user.id);
    return { id: Number(r.lastInsertRowid) };
  });
  route('PATCH', '/api/tasks/:id', 'tasks.view', ({ user, params, body }) => {
    const t = db.get('SELECT * FROM tasks WHERE id = ?', int(params.id));
    if (!t) throw new HttpError(404, 'not_found');
    assertFarm(user, t.farm_id);
    if (user.role === 'worker') {
      if (t.assigned_user_id !== user.id) throw new HttpError(403, 'forbidden');
      db.run('UPDATE tasks SET status = ? WHERE id = ?', oneOf(body.status, TASK_STATUS, { required: true }), t.id);
      return { ok: true };
    }
    if (!can(user, 'tasks.manage')) throw new HttpError(403, 'forbidden');
    db.run('UPDATE tasks SET status = ?, due = ?, assigned_user_id = ?, title = ? WHERE id = ?',
      body.status !== undefined ? oneOf(body.status, TASK_STATUS, { required: true }) : t.status,
      body.due !== undefined ? date(body.due) : t.due,
      body.assigned_user_id !== undefined ? assignee(user, body.assigned_user_id, t.farm_id) : t.assigned_user_id,
      body.title !== undefined ? str(body.title, { required: true }) : t.title, t.id);
    return { ok: true };
  });

  // People a task can be assigned to: active users who work on the caller's farms.
  route('GET', '/api/assignees', 'tasks.manage', ({ user }) => {
    const s = user.farms === null ? null : scope(user, 'uf.farm_id');
    const rows = s
      ? db.all(`SELECT DISTINCT u.id, u.name, u.role FROM users u JOIN user_farms uf ON uf.user_id = u.id
          WHERE u.active = 1 AND ${s.sql} ORDER BY u.name`, ...s.params)
      : db.all('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name');
    return rows.map((u) => ({ ...u, farm_ids: db.all('SELECT farm_id FROM user_farms WHERE user_id = ?', u.id).map((r) => r.farm_id) }));
  });

  // ---------- treatments (care log) ----------
  route('GET', '/api/treatments', 'trees.view', ({ user, query }) => {
    const s = scope(user, 'x.farm_id'); const w = [s.sql]; const p = [...s.params];
    if (user.role === 'worker') { w.push('x.user_id = ?'); p.push(user.id); }
    if (query.tree_id) { w.push('x.tree_id = ?'); p.push(int(query.tree_id)); }
    if (query.farm_id) { w.push('x.farm_id = ?'); p.push(int(query.farm_id)); }
    return db.all(`SELECT x.*, t.code tree_code, f.name farm_name, u.name user_name FROM treatments x
      LEFT JOIN trees t ON t.id = x.tree_id JOIN farms f ON f.id = x.farm_id JOIN users u ON u.id = x.user_id
      WHERE ${w.join(' AND ')} ORDER BY x.at DESC, x.id DESC LIMIT 100`, ...p);
  });
  route('POST', '/api/treatments', 'treatments.log', ({ user, body }) => {
    const tree = findTree(user, body);
    const farmId = tree ? tree.farm_id : int(body.farm_id, { required: true });
    assertFarm(user, farmId);
    const type = oneOf(body.type, TYPES, { required: true });
    const condition = oneOf(body.condition, STATUSES);
    let taskId = int(body.task_id);
    if (taskId) {
      const k = db.get('SELECT * FROM tasks WHERE id = ?', taskId);
      if (!k) throw new HttpError(404, 'task_not_found');
      assertFarm(user, k.farm_id);
      if (user.role === 'worker' && k.assigned_user_id !== user.id) throw new HttpError(403, 'forbidden');
      if (k.status === 'scheduled') db.run("UPDATE tasks SET status = 'in_progress' WHERE id = ?", k.id);
    }
    const id = db.tx(() => {
      const r = db.run(`INSERT INTO treatments (tree_id, farm_id, task_id, type, product, amount, unit, condition, notes, lat, lng, user_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, tree ? tree.id : null, farmId, taskId, type, str(body.product, { max: 80 }),
      num(body.amount, { min: 0 }), str(body.unit, { max: 20 }), condition, str(body.notes, { max: 1000 }),
      num(body.lat, { min: -90, max: 90 }), num(body.lng, { min: -180, max: 180 }), user.id);
      if (tree && condition) db.run('UPDATE trees SET status = ? WHERE id = ?', condition, tree.id);
      return Number(r.lastInsertRowid);
    });
    return { id };
  });

  // ---------- harvest ----------
  route('POST', '/api/harvests', 'harvest.log', ({ user, body }) => {
    const tree = findTree(user, body);
    const farmId = tree ? tree.farm_id : int(body.farm_id, { required: true });
    assertFarm(user, farmId);
    const d = date(body.date) || today();
    const r = db.run('INSERT INTO harvests (tree_id, farm_id, season, kg, grade, date, user_id) VALUES (?,?,?,?,?,?,?)',
      tree ? tree.id : null, farmId, int(body.season) || Number(d.slice(0, 4)), num(body.kg, { min: 0, max: 100000, required: true }),
      oneOf(body.grade, GRADES), d, user.id);
    return { id: Number(r.lastInsertRowid) };
  });
  route('GET', '/api/harvest/summary', 'harvest.view', ({ user, query }) => {
    const season = int(query.season) || new Date().getFullYear();
    const s = scope(user, 'h.farm_id'); const base = `FROM harvests h LEFT JOIN trees t ON t.id = h.tree_id WHERE h.season = ? AND ${s.sql}`;
    const p = [season, ...s.params];
    const ts = scope(user, 'farm_id');
    const trees = db.get(`SELECT COUNT(*) n FROM trees WHERE status != 'dead' AND ${ts.sql}`, ...ts.params).n;
    const total = db.get(`SELECT COALESCE(SUM(h.kg),0) kg ${base}`, ...p).kg;
    return {
      season, total_kg: total, trees, avg_kg_per_tree: trees ? Math.round((total / trees) * 10) / 10 : 0,
      by_month: db.all(`SELECT substr(h.date, 6, 2) month, ROUND(SUM(h.kg),1) kg ${base} GROUP BY month ORDER BY month`, ...p),
      by_variety: db.all(`SELECT COALESCE(t.variety, '') variety, ROUND(SUM(h.kg),1) kg, COUNT(DISTINCT t.id) trees ${base} GROUP BY variety ORDER BY kg DESC`, ...p),
      by_grade: db.all(`SELECT COALESCE(h.grade, '') grade, ROUND(SUM(h.kg),1) kg ${base} GROUP BY grade ORDER BY grade`, ...p),
      by_farm: db.all(`SELECT f.name farm, ROUND(SUM(h.kg),1) kg FROM harvests h JOIN farms f ON f.id = h.farm_id
        WHERE h.season = ? AND ${s.sql} GROUP BY f.id ORDER BY kg DESC`, ...p),
    };
  });
  route('GET', '/api/harvests', 'harvest.view', ({ user, query }) => {
    const s = scope(user, 'h.farm_id');
    return db.all(`SELECT h.*, t.code tree_code, f.name farm_name FROM harvests h LEFT JOIN trees t ON t.id = h.tree_id
      JOIN farms f ON f.id = h.farm_id WHERE ${s.sql} ${query.season ? 'AND h.season = ?' : ''}
      ORDER BY h.date DESC, h.id DESC LIMIT 100`, ...s.params, ...(query.season ? [int(query.season)] : []));
  });

  // ---------- costs ----------
  route('GET', '/api/expenses', 'costs.view', ({ user, query }) => {
    const year = int(query.year) || new Date().getFullYear();
    const s = scope(user, 'e.farm_id'); const p = [`${year}-%`, ...s.params];
    const ts = scope(user, 'farm_id');
    const trees = db.get(`SELECT COUNT(*) n FROM trees WHERE status != 'dead' AND ${ts.sql}`, ...ts.params).n;
    const total = db.get(`SELECT COALESCE(SUM(amount),0) v FROM expenses e WHERE date LIKE ? AND ${s.sql}`, ...p).v;
    return {
      year, total, trees, per_tree: trees ? Math.round((total / trees) * 10) / 10 : 0,
      by_category: db.all(`SELECT category, ROUND(SUM(amount),2) amount FROM expenses e WHERE date LIKE ? AND ${s.sql} GROUP BY category ORDER BY amount DESC`, ...p),
      items: db.all(`SELECT e.*, f.name farm_name FROM expenses e JOIN farms f ON f.id = e.farm_id
        WHERE e.date LIKE ? AND ${s.sql} ORDER BY e.date DESC, e.id DESC LIMIT 100`, ...p),
    };
  });
  route('POST', '/api/expenses', 'costs.edit', ({ user, body }) => {
    const farmId = int(body.farm_id, { required: true }); assertFarm(user, farmId);
    const r = db.run('INSERT INTO expenses (farm_id, category, amount, date, note, user_id) VALUES (?,?,?,?,?,?)',
      farmId, oneOf(body.category, CATEGORIES, { required: true }), num(body.amount, { min: 0, required: true }),
      date(body.date) || today(), str(body.note, { max: 300 }), user.id);
    return { id: Number(r.lastInsertRowid) };
  });

  // ---------- inventory ----------
  route('GET', '/api/inventory', 'inventory.view', ({ user }) => {
    const s = scope(user, 'i.farm_id');
    return db.all(`SELECT i.*, f.name farm_name, i.qty < i.reorder_level low FROM inventory i JOIN farms f ON f.id = i.farm_id
      WHERE ${s.sql} ORDER BY low DESC, i.item`, ...s.params);
  });
  route('POST', '/api/inventory', 'inventory.edit', ({ user, body }) => {
    const farmId = int(body.farm_id, { required: true }); assertFarm(user, farmId);
    const r = db.run('INSERT INTO inventory (farm_id, item, qty, unit, reorder_level) VALUES (?,?,?,?,?)',
      farmId, str(body.item, { required: true, max: 80 }), num(body.qty, { min: 0 }) ?? 0, str(body.unit, { max: 20 }), num(body.reorder_level, { min: 0 }) ?? 0);
    return { id: Number(r.lastInsertRowid) };
  });
  route('PUT', '/api/inventory/:id', 'inventory.edit', ({ user, params, body }) => {
    const cur = db.get('SELECT * FROM inventory WHERE id = ?', int(params.id));
    if (!cur) throw new HttpError(404, 'not_found');
    assertFarm(user, cur.farm_id);
    db.run('UPDATE inventory SET item=?, qty=?, unit=?, reorder_level=? WHERE id=?',
      body.item !== undefined ? str(body.item, { required: true, max: 80 }) : cur.item,
      body.qty !== undefined ? num(body.qty, { min: 0, required: true }) : cur.qty,
      body.unit !== undefined ? str(body.unit, { max: 20 }) : cur.unit,
      body.reorder_level !== undefined ? num(body.reorder_level, { min: 0, required: true }) : cur.reorder_level, cur.id);
    return { ok: true };
  });

  // ---------- dashboard ----------
  route('GET', '/api/dashboard', 'dashboard.view', ({ user }) => {
    const s = scope(user, 't.farm_id'); const ks = scope(user, 'k.farm_id'); const fs_ = scope(user, 'f.id');
    const year = new Date().getFullYear();
    const byStatus = Object.fromEntries(STATUSES.map((x) => [x, 0]));
    for (const r of db.all(`SELECT status, COUNT(*) n FROM trees t WHERE ${s.sql} GROUP BY status`, ...s.params)) byStatus[r.status] = r.n;
    const live = byStatus.healthy + byStatus.attention + byStatus.infested;
    const hs = scope(user, 'farm_id');
    const kg = db.get(`SELECT COALESCE(SUM(kg),0) v FROM harvests WHERE season = ? AND ${hs.sql}`, year, ...hs.params).v;
    const farms = db.all(`SELECT f.id, f.name, f.location,
        (SELECT COUNT(*) FROM trees t WHERE t.farm_id = f.id AND t.status != 'dead') trees,
        (SELECT COUNT(*) FROM trees t WHERE t.farm_id = f.id AND t.status = 'healthy') healthy,
        (SELECT COUNT(*) FROM trees t WHERE t.farm_id = f.id AND t.status = 'attention') attention,
        (SELECT COUNT(*) FROM trees t WHERE t.farm_id = f.id AND t.status = 'infested') infested,
        (SELECT COUNT(*) FROM tasks k WHERE k.farm_id = f.id AND k.status != 'done') open_tasks
      FROM farms f WHERE ${fs_.sql} ORDER BY f.name`, ...fs_.params);
    const inv = scope(user, 'i.farm_id');
    return {
      trees_total: live, by_status: byStatus, healthy_pct: live ? Math.round((byStatus.healthy / live) * 1000) / 10 : 0,
      open_tasks: db.get(`SELECT COUNT(*) n FROM tasks k WHERE k.status != 'done' AND ${ks.sql}`, ...ks.params).n,
      overdue_tasks: db.get(`SELECT COUNT(*) n FROM tasks k WHERE k.status != 'done' AND k.due < ? AND ${ks.sql}`, today(), ...ks.params).n,
      harvest_kg: kg, harvest_year: year, avg_kg_per_tree: live ? Math.round((kg / live) * 10) / 10 : 0, farms,
      alerts_infested: db.all(`SELECT f.name farm, COALESCE(t.block, '') block, COUNT(*) n FROM trees t JOIN farms f ON f.id = t.farm_id
        WHERE t.status = 'infested' AND ${s.sql} GROUP BY t.farm_id, t.block ORDER BY n DESC LIMIT 5`, ...s.params),
      alerts_stock: can(user, 'inventory.view') ? db.all(`SELECT i.item, i.qty, i.unit, i.reorder_level, f.name farm FROM inventory i
        JOIN farms f ON f.id = i.farm_id WHERE i.qty < i.reorder_level AND ${inv.sql} LIMIT 5`, ...inv.params) : [],
      week_tasks: db.all(`${taskSelect} WHERE k.status != 'done' AND ${ks.sql} AND (k.due IS NULL OR k.due <= date('now', '+7 day'))
        ORDER BY k.due IS NULL, k.due LIMIT 8`, ...ks.params),
    };
  });

  // ---------- HTTP plumbing ----------
  const secHeaders = {
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
  };
  const send = (res, status, data, extra = {}) => {
    const body = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...secHeaders, ...extra });
    res.end(body);
  };
  const readBody = (req, limit) => new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir)) return send(res, 403, { error: 'forbidden' });
    let target = file;
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) target = path.join(publicDir, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...secHeaders });
    fs.createReadStream(target).pipe(res);
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method_not_allowed' });
        return serveStatic(req, res, url.pathname);
      }
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'not_found');
      const m = url.pathname.match(r.re);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let user = null;
      if (r.perm !== 'public') {
        const tok = readToken(secret, parseCookies(req.headers.cookie).pt);
        user = tok && db.get('SELECT * FROM users WHERE id = ? AND active = 1', tok.uid);
        if (!user) throw new HttpError(401, 'not_signed_in');
        user.farms = farmIds(user);
        if (r.perm !== 'auth' && !can(user, r.perm)) throw new HttpError(403, 'forbidden');
      }
      let body = {};
      if (req.method !== 'GET') {
        const ct = String(req.headers['content-type'] || '');
        if (!/application\/json|text\/csv/.test(ct)) throw new HttpError(415, 'unsupported_media_type');
        if (req.readableEnded) {
          const pre = req.body;
          if (ct.includes('csv')) body = { csv: Buffer.isBuffer(pre) ? pre.toString('utf8') : String(pre ?? '') };
          else if (typeof pre === 'string') body = pre ? JSON.parse(pre) : {};
          else if (Buffer.isBuffer(pre)) body = pre.length ? JSON.parse(pre.toString('utf8')) : {};
          else body = pre && typeof pre === 'object' ? pre : {};
        } else {
          const raw = await readBody(req, ct.includes('csv') ? 5e6 : 1e6);
          body = ct.includes('csv') ? { csv: raw } : (raw ? JSON.parse(raw) : {});
        }
      }
      const cookies = [];
      const setCookie = (name, value, maxAge) => cookies.push(
        `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`);
      const out = await r.handler({ req, user, params, query: Object.fromEntries(url.searchParams), body, setCookie });
      return send(res, 200, out, cookies.length ? { 'Set-Cookie': cookies } : {});
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.code });
      if (e instanceof SyntaxError) return send(res, 400, { error: 'invalid_json' });
      console.error(e);
      return send(res, 500, { error: 'server_error' });
    }
  };
}

// Small RFC-4180-ish CSV parser (quotes, commas, newlines).
export function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

export { hashPassword };
