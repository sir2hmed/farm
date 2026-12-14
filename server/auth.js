import crypto from 'node:crypto';

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const b64 = (b) => Buffer.from(b).toString('base64url');

export function signToken(secret, uid, ttlSeconds) {
  const body = b64(JSON.stringify({ uid, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function readToken(secret, token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const good = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(good);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}

// What each role may do. Farm scoping (which farms a user sees) is applied separately.
const ALL = [
  'dashboard.view', 'trees.view', 'trees.edit', 'treatments.log', 'tasks.view', 'tasks.manage',
  'harvest.view', 'harvest.log', 'costs.view', 'costs.edit', 'inventory.view', 'inventory.edit',
  'users.manage', 'farms.manage',
];
export const PERMS = {
  admin: new Set(ALL),
  manager: new Set(ALL.filter((p) => !['users.manage', 'farms.manage'].includes(p))),
  supervisor: new Set(['dashboard.view', 'trees.view', 'trees.edit', 'treatments.log', 'tasks.view',
    'tasks.manage', 'harvest.view', 'harvest.log', 'inventory.view']),
  worker: new Set(['trees.view', 'treatments.log', 'tasks.view', 'harvest.log']),
};
export const can = (user, perm) => !!user && PERMS[user.role]?.has(perm);

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
