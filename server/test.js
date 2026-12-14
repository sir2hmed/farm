import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp, hashPassword } from './app.js';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
let server, base, db;

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    let data = null; try { data = await res.json(); } catch { /* none */ }
    return { status: res.status, data };
  }
  get(u) { return this.req('GET', u); }
  post(u, b = {}) { return this.req('POST', u, b); }
  put(u, b = {}) { return this.req('PUT', u, b); }
  patch(u, b = {}) { return this.req('PATCH', u, b); }
  async login(identifier, secret) { return this.post('/api/login', { identifier, secret }); }
}

before(async () => {
  db = openDb(':memory:');
  db.run("INSERT INTO users (name, email, pw_hash, role) VALUES ('Boss', 'admin@t.test', ?, 'admin')", hashPassword('adminpass1'));
  server = http.createServer(createApp({ db, secret: 'test-secret', publicDir }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const ids = {};

test('unauthenticated requests are rejected', async () => {
  const c = new Client();
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await c.get('/api/trees')).status, 401);
  assert.equal((await c.get('/healthz')).status, 200);
});

test('login works, wrong password fails, JSON required for writes', async () => {
  const c = new Client();
  assert.equal((await c.login('admin@t.test', 'nope')).status, 401);
  const ok = await c.login('ADMIN@t.test', 'adminpass1');
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/me')).data.role, 'admin');
  const form = await c.req('POST', '/api/farms', 'name=x', { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(form.status, 415, 'form posts (CSRF vector) are refused');
});

test('admin sets up farms and users', async () => {
  const a = new Client(); await a.login('admin@t.test', 'adminpass1');
  ids.f1 = (await a.post('/api/farms', { name: 'Farm One', location: 'X' })).data.id;
  ids.f2 = (await a.post('/api/farms', { name: 'Farm Two' })).data.id;
  assert.equal((await a.post('/api/farms', { name: 'Farm One' })).status >= 400, true, 'duplicate farm name refused');
  const mk = (b) => a.post('/api/users', b);
  assert.equal((await mk({ name: 'Mgr', email: 'm@t.test', role: 'manager', secret: 'managerpw1', farm_ids: [ids.f1] })).status, 200);
  assert.equal((await mk({ name: 'Sup', email: 's@t.test', role: 'supervisor', secret: 'supervisorpw', farm_ids: [ids.f1] })).status, 200);
  ids.worker = (await mk({ name: 'Wkr', phone: '+966 50 000 0009', role: 'worker', secret: '4321', farm_ids: [ids.f1] })).data.id;
  assert.equal((await mk({ name: 'Bad', email: 'b@t.test', role: 'manager', secret: 'short' })).status, 400, 'weak password refused');
  assert.equal((await mk({ name: 'Bad', email: 'b@t.test', role: 'worker', secret: 'letters' })).status, 400, 'worker PIN must be digits');
  assert.equal((await mk({ name: 'Dup', email: 'M@T.test', role: 'manager', secret: 'managerpw1' })).status, 409);
});

test('trees: roles and farm scoping', async () => {
  const a = new Client(); await a.login('admin@t.test', 'adminpass1');
  const m = new Client(); await m.login('m@t.test', 'managerpw1');
  const w = new Client(); assert.equal((await w.login('0500000009'.replace(/^05/, '9665'), '4321')).status, 200, 'phone login ignores formatting');

  const t1 = await m.post('/api/trees', { code: 'T-1', farm_id: ids.f1, block: 'A', variety: 'Khalas', planted_year: 2015, lat: 25.1, lng: 49.1 });
  assert.equal(t1.status, 200); ids.t1 = t1.data.id;
  assert.equal((await m.post('/api/trees', { code: 'T-1', farm_id: ids.f1 })).status, 409, 'duplicate code');
  assert.equal((await m.post('/api/trees', { code: 'T-X', farm_id: ids.f2 })).status, 403, 'manager cannot write to other farm');
  ids.t2 = (await a.post('/api/trees', { code: 'T-2', farm_id: ids.f2, status: 'infested' })).data.id;

  const list = await m.get('/api/trees');
  assert.deepEqual(list.data.items.map((t) => t.code), ['T-1'], 'manager sees only own farm');
  assert.equal((await m.get(`/api/trees/${ids.t2}`)).status, 403);
  assert.equal((await a.get('/api/trees')).data.total, 2);

  assert.equal((await w.post('/api/trees', { code: 'T-W', farm_id: ids.f1 })).status, 403, 'worker cannot create trees');
  assert.equal((await w.get('/api/users')).status, 403);
  assert.equal((await m.get('/api/users')).status, 403, 'manager cannot manage users');
  assert.equal((await a.get('/api/users')).data.length, 4);

  const inj = await m.get("/api/trees?q=" + encodeURIComponent("' OR 1=1 --"));
  assert.equal(inj.status, 200); assert.equal(inj.data.total, 0, 'SQL injection attempt matches nothing');
});

test('workers log treatments and harvests, tasks flow', async () => {
  const s = new Client(); await s.login('s@t.test', 'supervisorpw');
  const w = new Client(); await w.login('966500000009', '4321');
  const task = await s.post('/api/tasks', { farm_id: ids.f1, type: 'irrigation', title: 'Fix line', due: '2020-01-01', assigned_user_id: ids.worker });
  assert.equal(task.status, 200); ids.task = task.data.id;
  assert.equal((await s.post('/api/tasks', { farm_id: ids.f2, type: 'pruning', title: 'x' })).status, 403);
  await s.post('/api/tasks', { farm_id: ids.f1, type: 'pruning', title: 'Not for worker' });

  const mine = await w.get('/api/tasks');
  assert.equal(mine.data.length, 1, 'worker sees only assigned tasks');
  assert.equal(mine.data[0].overdue, true);

  const log = await w.post('/api/treatments', { tree_code: 'T-1', type: 'irrigation', product: 'Valve', amount: 2, unit: 'pcs', condition: 'attention', task_id: ids.task, notes: 'leak' });
  assert.equal(log.status, 200);
  assert.equal((await w.get(`/api/trees/${ids.t1}`)).data.status, 'attention', 'tree status updated from condition');
  assert.equal((await w.get('/api/tasks')).data[0].status, 'in_progress', 'task moved to in progress');
  assert.equal((await w.post('/api/treatments', { tree_code: 'T-2', type: 'pruning' })).status, 403, 'other farm refused');
  assert.equal((await w.post('/api/treatments', { tree_code: 'NOPE', type: 'pruning' })).status, 404);
  assert.equal((await w.post('/api/treatments', { tree_code: 'T-1', type: 'bogus' })).status, 400);
  assert.equal((await w.patch(`/api/tasks/${ids.task}`, { status: 'done' })).status, 200);

  assert.equal((await w.post('/api/harvests', { tree_code: 'T-1', kg: 18.2, grade: 'A', date: '2026-10-05' })).status, 200);
  assert.equal((await w.post('/api/harvests', { tree_code: 'T-1', kg: -5 })).status, 400);
  assert.equal((await w.get('/api/harvest/summary')).status, 403, 'worker cannot view harvest reports');
  assert.equal((await w.get('/api/expenses')).status, 403);
  assert.equal((await w.get('/api/treatments')).data.length, 1, 'worker sees only own logs');
});

test('costs, inventory, summaries', async () => {
  const a = new Client(); await a.login('admin@t.test', 'adminpass1');
  const m = new Client(); await m.login('m@t.test', 'managerpw1');
  const s = new Client(); await s.login('s@t.test', 'supervisorpw');
  const y = new Date().getFullYear();
  assert.equal((await m.post('/api/expenses', { farm_id: ids.f1, category: 'labor', amount: 1000, date: `${y}-02-01` })).status, 200);
  assert.equal((await m.post('/api/expenses', { farm_id: ids.f2, category: 'labor', amount: 5 })).status, 403);
  assert.equal((await s.get('/api/expenses')).status, 403, 'supervisor cannot see costs');
  const e = (await m.get('/api/expenses')).data;
  assert.equal(e.total, 1000); assert.equal(e.by_category[0].category, 'labor');

  const inv = await m.post('/api/inventory', { farm_id: ids.f1, item: 'NPK', qty: 10, unit: 'kg', reorder_level: 50 });
  assert.equal(inv.status, 200);
  assert.equal((await s.get('/api/inventory')).data[0].low, 1, 'supervisor can view stock, flagged low');
  assert.equal((await s.post('/api/inventory', { farm_id: ids.f1, item: 'x' })).status, 403);

  assert.equal((await m.post('/api/harvests', { tree_code: 'T-1', kg: 10, date: `${y}-09-01`, grade: 'B' })).status, 200);
  const hs = (await m.get(`/api/harvest/summary?season=${y}`)).data;
  assert.equal(hs.total_kg, 28.2, 'includes the worker harvest (18.2) logged earlier'); assert.equal(hs.by_variety[0].variety, 'Khalas');

  const d = (await m.get('/api/dashboard')).data;
  assert.equal(d.trees_total, 1); assert.equal(d.farms.length, 1);
  assert.equal(d.alerts_stock.length, 1);
  const da = (await a.get('/api/dashboard')).data;
  assert.equal(da.by_status.infested, 1); assert.equal(da.alerts_infested[0].n, 1);
});

test('CSV import validates rows and respects scope', async () => {
  const m = new Client(); await m.login('m@t.test', 'managerpw1');
  const csv = 'code,farm,block,variety,planted_year,status,lat,lng\nI-1,Farm One,A,Ajwa,2018,healthy,25.1,49.1\nI-2,"Farm One",B,Sukkary,2019,,,\nT-1,Farm One,A,,,,,\nI-3,Farm Two,A,,,,,\nI-4,Nowhere,A,,,,,\nI-5,Farm One,A,,1800,,,\n';
  const r = await m.req('POST', '/api/trees/import', csv, { 'Content-Type': 'text/csv' });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, 2); assert.equal(r.data.skipped, 1); assert.equal(r.data.error_count, 3);
  assert.equal((await m.get('/api/trees')).data.total, 3);
});

test('admin safeguards and password change', async () => {
  const a = new Client(); await a.login('admin@t.test', 'adminpass1');
  const me = (await a.get('/api/me')).data;
  assert.equal((await a.put(`/api/users/${me.id}`, { active: false })).status, 400, 'cannot lock out last admin');
  assert.equal((await a.put(`/api/users/${me.id}`, { role: 'manager' })).status, 400);
  assert.equal((await a.post('/api/me/password', { current: 'wrong', next: 'newpassword1' })).status, 401);
  assert.equal((await a.post('/api/me/password', { current: 'adminpass1', next: 'newpassword1' })).status, 200);
  assert.equal((await new Client().login('admin@t.test', 'adminpass1')).status, 401);
  assert.equal((await new Client().login('admin@t.test', 'newpassword1')).status, 200);
  // deactivated user cannot sign in or use an old session
  const w = new Client(); await w.login('966500000009', '4321');
  await a.put(`/api/users/${ids.worker}`, { active: false });
  assert.equal((await w.get('/api/me')).status, 401);
  assert.equal((await new Client().login('966500000009', '4321')).status, 401);
});

test('login is rate limited', async () => {
  const c = new Client(); let last;
  for (let i = 0; i < 10; i++) last = await c.login('victim@t.test', 'x' + i);
  assert.equal(last.status, 429);
});

test('static files and path traversal', async () => {
  const r = await fetch(base + '/..%2f..%2fserver%2fauth.js');
  const txt = await r.text();
  assert.ok(!txt.includes('scryptSync'), 'server source is not served');
});
