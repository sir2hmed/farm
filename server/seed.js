// Adds a small set of DEMO records so you can try the portal. Not for production data.
// Usage: npm run seed   (refuses to run if farms already exist)
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { hashPassword } from './app.js';

export function seedDemo(db) {
  if (db.get('SELECT COUNT(*) n FROM farms').n > 0) return false;

  let seedN = 7;
  const rnd = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const day = (offset) => new Date(Date.now() + offset * 86400e3).toISOString().slice(0, 10);
  const year = new Date().getFullYear();

  const farms = [
    { name: 'Al-Ahsa Farm', location: 'Al-Ahsa', code: 'A', lat: 25.43, lng: 49.60, n: 70 },
    { name: 'Qassim Farm', location: 'Buraydah', code: 'Q', lat: 26.33, lng: 43.97, n: 55 },
    { name: 'Madinah Farm', location: 'Madinah', code: 'M', lat: 24.47, lng: 39.61, n: 40 },
    { name: 'Riyadh Farm', location: 'Riyadh', code: 'R', lat: 24.71, lng: 46.68, n: 25 },
  ];
  const varieties = ['Khalas', 'Sukkary', 'Ajwa', 'Sagai', 'Barhi'];
  const blocks = ['A', 'B', 'C', 'D'];

  db.tx(() => {
    const farmId = {};
    for (const f of farms) farmId[f.code] = Number(db.run('INSERT INTO farms (name, location) VALUES (?, ?)', f.name, f.location).lastInsertRowid);

    const mkUser = (name, email, phone, secret, role, crew, farmCodes) => {
      const id = Number(db.run('INSERT INTO users (name, email, phone, pw_hash, role, crew) VALUES (?,?,?,?,?,?)',
        name, email, phone, hashPassword(secret), role, crew).lastInsertRowid);
      for (const c of farmCodes) db.run('INSERT INTO user_farms (user_id, farm_id) VALUES (?, ?)', id, farmId[c]);
      return id;
    };
    const manager = mkUser('Demo Manager', 'manager@demo.test', null, 'demo-manager-1', 'manager', null, ['A', 'Q']);
    const sup = mkUser('Demo Supervisor', 'supervisor@demo.test', null, 'demo-supervisor-1', 'supervisor', 'Crew 5', ['A']);
    const worker = mkUser('Demo Worker', null, '0500000001', '1234', 'worker', 'Crew 5', ['A']);

    const adminRow = db.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    const by = adminRow ? adminRow.id : manager;
    const treeIds = [];
    for (const f of farms) {
      for (let i = 1; i <= f.n; i++) {
        const col = (i - 1) % 10, row = Math.floor((i - 1) / 10);
        const r = rnd();
        const status = r < 0.86 ? 'healthy' : r < 0.95 ? 'attention' : r < 0.99 ? 'infested' : 'dead';
        const id = Number(db.run(`INSERT INTO trees (code, farm_id, block, variety, planted_year, status, lat, lng)
          VALUES (?,?,?,?,?,?,?,?)`, `${f.code}-${String(i).padStart(4, '0')}`, farmId[f.code], blocks[Math.floor((i - 1) / (f.n / 4)) % 4],
        pick(varieties), 2008 + Math.floor(rnd() * 16), status,
        +(f.lat + row * 0.0004).toFixed(6), +(f.lng + col * 0.0004).toFixed(6)).lastInsertRowid);
        treeIds.push({ id, farm: farmId[f.code], status });
      }
    }
    for (const t of treeIds) {
      if (t.status === 'dead') continue;
      for (const s of [year - 1, year]) {
        if (rnd() < 0.8) db.run('INSERT INTO harvests (tree_id, farm_id, season, kg, grade, date, user_id) VALUES (?,?,?,?,?,?,?)',
          t.id, t.farm, s, +(8 + rnd() * 14).toFixed(1), pick(['A', 'A', 'A', 'B', 'C']), `${s}-${pick(['08', '09', '10', '11'])}-${pick(['05', '12', '20'])}`, by);
      }
      if (rnd() < 0.3) db.run('INSERT INTO treatments (tree_id, farm_id, type, product, amount, unit, condition, user_id, at) VALUES (?,?,?,?,?,?,?,?,?)',
        t.id, t.farm, pick(['pruning', 'fertilizing', 'irrigation']), null, null, null, null, worker, `${day(-Math.floor(rnd() * 30))} 09:00:00`);
    }
    const task = (farm, block, type, title, due, status, count, who) => db.run(
      'INSERT INTO tasks (farm_id, block, type, title, due, status, tree_count, assigned_user_id, created_by) VALUES (?,?,?,?,?,?,?,?,?)',
      farmId[farm], block, type, title, due, status, count, who, sup);
    task('A', 'B', 'irrigation', 'Irrigation repair', day(0), 'in_progress', 214, worker);
    task('A', 'A', 'pruning', 'Pruning rows 10 to 14', day(0), 'scheduled', 120, worker);
    task('A', 'C', 'pest_control', 'Weevil trap check', day(1), 'scheduled', 12, worker);
    task('Q', 'C', 'pest_control', 'Weevil injection', day(-4), 'scheduled', 3, null);
    task('M', 'D', 'fertilizing', 'Fertilizing block D', day(3), 'scheduled', 480, null);
    task('R', 'A', 'pollination', 'Pollination block A', day(4), 'scheduled', 310, null);

    const exp = (farm, cat, amt, d, note) => db.run('INSERT INTO expenses (farm_id, category, amount, date, note, user_id) VALUES (?,?,?,?,?,?)',
      farmId[farm], cat, amt, d, note, by);
    exp('A', 'labor', 42000, `${year}-03-31`, 'March crew wages'); exp('A', 'utilities', 18500, `${year}-04-15`, 'Water and power');
    exp('Q', 'fertilizer', 12600, `${year}-05-02`, 'NPK order'); exp('Q', 'pest_control', 7800, `${year}-06-10`, 'Traps and insecticide');
    exp('M', 'equipment', 9400, `${year}-07-21`, 'Pruning tools'); exp('R', 'labor', 15000, `${year}-08-30`, 'Harvest crew');

    const inv = (farm, item, qty, unit, re) => db.run('INSERT INTO inventory (farm_id, item, qty, unit, reorder_level) VALUES (?,?,?,?,?)', farmId[farm], item, qty, unit, re);
    inv('A', 'NPK fertilizer', 320, 'kg', 500); inv('A', 'Systemic insecticide', 38, 'L', 40);
    inv('A', 'Pheromone traps', 180, 'pcs', 60); inv('Q', 'Drip valves', 96, 'pcs', 50);
  });
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openDb(path.join(dataDir, 'palmtrack.db'));

  if (!seedDemo(db)) {
    console.log('Farms already exist: demo data not added.');
    process.exit(0);
  }

  console.log('Demo data added. Demo logins (change or delete before real use):');
  console.log('  manager@demo.test / demo-manager-1   (manager: Al-Ahsa and Qassim)');
  console.log('  supervisor@demo.test / demo-supervisor-1');
  console.log('  phone 0500000001 / PIN 1234           (field worker)');
}
