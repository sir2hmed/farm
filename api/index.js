import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.js';
import { createApp, hashPassword } from '../server/app.js';
import { seedDemo } from '../server/seed.js';

export const config = {
  api: { bodyParser: false },
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let appHandler = null;

function getHandler() {
  if (appHandler) return appHandler;
  const dbPath = path.join(os.tmpdir(), 'palmtrack-demo.db');
  const db = openDb(dbPath);

  if (db.get("SELECT COUNT(*) n FROM users WHERE role = 'admin'").n === 0) {
    const email = (process.env.ADMIN_EMAIL || 'admin@demo.test').toLowerCase();
    const password = process.env.ADMIN_PASSWORD || 'demo-admin-1';
    db.run(
      "INSERT INTO users (name, email, pw_hash, role) VALUES (?, ?, ?, 'admin')",
      'Administrator', email, hashPassword(password),
    );
  }
  seedDemo(db);

  const secret = process.env.SESSION_SECRET || 'palmtrack-vercel-demo-secret-v1';
  appHandler = createApp({
    db,
    secret,
    publicDir: path.join(root, 'public'),
    secureCookie: process.env.COOKIE_SECURE !== '0' && process.env.VERCEL === '1',
  });
  return appHandler;
}

export default async function handler(req, res) {
  const u = new URL(req.url, 'http://x');
  if (u.searchParams.has('__pt_path')) {
    const p = (u.searchParams.get('__pt_path') || '').replace(/^\/+/, '');
    u.searchParams.delete('__pt_path');
    const qs = u.searchParams.toString();
    const target = p === '__healthz' ? '/healthz' : `/api/${p}`;
    req.url = qs ? `${target}?${qs}` : target;
  }
  return getHandler()(req, res);
}
