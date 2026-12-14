import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    email TEXT UNIQUE, phone TEXT UNIQUE,
    pw_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','manager','supervisor','worker')),
    crew TEXT, active INTEGER NOT NULL DEFAULT 1, last_login TEXT,
    created TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS farms (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, location TEXT
  );
  CREATE TABLE IF NOT EXISTS user_farms (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, farm_id)
  );
  CREATE TABLE IF NOT EXISTS trees (
    id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,
    farm_id INTEGER NOT NULL REFERENCES farms(id),
    block TEXT, variety TEXT, planted_year INTEGER,
    status TEXT NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy','attention','infested','dead')),
    lat REAL, lng REAL, notes TEXT,
    created TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS trees_farm ON trees(farm_id, status);
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY,
    farm_id INTEGER NOT NULL REFERENCES farms(id),
    block TEXT, type TEXT NOT NULL, title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','done')),
    due TEXT, tree_count INTEGER,
    assigned_user_id INTEGER REFERENCES users(id),
    created_by INTEGER REFERENCES users(id),
    created TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS treatments (
    id INTEGER PRIMARY KEY,
    tree_id INTEGER REFERENCES trees(id),
    farm_id INTEGER NOT NULL REFERENCES farms(id),
    task_id INTEGER REFERENCES tasks(id),
    type TEXT NOT NULL, product TEXT, amount REAL, unit TEXT,
    condition TEXT, notes TEXT, lat REAL, lng REAL,
    user_id INTEGER NOT NULL REFERENCES users(id),
    at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS treatments_tree ON treatments(tree_id, at);
  CREATE TABLE IF NOT EXISTS harvests (
    id INTEGER PRIMARY KEY,
    tree_id INTEGER REFERENCES trees(id),
    farm_id INTEGER NOT NULL REFERENCES farms(id),
    season INTEGER NOT NULL, kg REAL NOT NULL,
    grade TEXT, date TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY,
    farm_id INTEGER NOT NULL REFERENCES farms(id),
    category TEXT NOT NULL, amount REAL NOT NULL,
    date TEXT NOT NULL, note TEXT,
    user_id INTEGER NOT NULL REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY,
    farm_id INTEGER NOT NULL REFERENCES farms(id),
    item TEXT NOT NULL, qty REAL NOT NULL DEFAULT 0,
    unit TEXT, reorder_level REAL NOT NULL DEFAULT 0
  );
  `);
  const q = {
    all: (sql, ...p) => db.prepare(sql).all(...p),
    get: (sql, ...p) => db.prepare(sql).get(...p),
    run: (sql, ...p) => db.prepare(sql).run(...p),
    tx(fn) {
      db.exec('BEGIN');
      try { const r = fn(); db.exec('COMMIT'); return r; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    raw: db,
  };
  return q;
}
