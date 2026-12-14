import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp, hashPassword } from './app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
fs.mkdirSync(dataDir, { recursive: true });

const db = openDb(path.join(dataDir, 'palmtrack.db'));

// Session secret: from env, or generated once and kept in the data folder.
let secret = process.env.SESSION_SECRET;
if (!secret) {
  const f = path.join(dataDir, 'session.key');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  secret = fs.readFileSync(f, 'utf8').trim();
}

// First run: create the admin account (whenever no admin exists yet).
if (db.get("SELECT COUNT(*) n FROM users WHERE role = 'admin'").n === 0) {
  const email = (process.env.ADMIN_EMAIL || 'admin@example.com').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.run("INSERT INTO users (name, email, pw_hash, role) VALUES (?, ?, ?, 'admin')", 'Administrator', email, hashPassword(password));
  console.log('\n  First run: administrator account created');
  console.log(`  Email:    ${email}`);
  console.log(`  Password: ${process.env.ADMIN_PASSWORD ? '(from ADMIN_PASSWORD)' : password}`);
  console.log('  Sign in and change the password right away.\n');
}

const handler = createApp({
  db, secret, publicDir: path.join(root, 'public'),
  secureCookie: process.env.COOKIE_SECURE === '1',
});

const port = Number(process.env.PORT || 3000);
http.createServer(handler).listen(port, () => console.log(`PalmTrack running on http://localhost:${port}`));
