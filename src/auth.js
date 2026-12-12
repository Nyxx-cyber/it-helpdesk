import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { isAgent } from './rules.js';

export const SESSION_COOKIE = 'hd_session';
const SESSION_DAYS = 7;

export const hashPassword = (plain) => bcrypt.hashSync(plain, 10);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * Checks an email and password. Always runs bcrypt, even for unknown emails, so response
 * time doesn't reveal which emails have accounts.
 */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
export function verifyLogin(db, email, password) {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim());
  const ok = bcrypt.compareSync(String(password), user?.password_hash ?? DUMMY_HASH);
  return ok && user ? user : null;
}

/** Creates a session and returns the raw token for the cookie (only its hash is stored). */
export function createSession(db, userId, now) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + SESSION_DAYS * 864e5);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, now.toISOString(), expires.toISOString());
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString()); // tidy up old ones
  return { token, expires };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

/** Reads the session cookie and sets req.user (public fields only) when it's valid. */
export function loadUser(db, now) {
  const find = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.department
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  return (req, _res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    req.sessionToken = token;
    req.user = token ? find.get(sha256(token), now().toISOString()) ?? null : null;
    next();
  };
}

export function readCookie(req, name) {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function sessionCookie(token, expires, secure) {
  const attrs = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Expires=${expires.toUTCString()}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export const clearCookie = () => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

// ---- Route guards ----------------------------------------------------------------

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  next();
}

export function requireAgent(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  if (!isAgent(req.user)) return res.status(403).json({ error: 'Only IT staff can do that.' });
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can do that.' });
  next();
}

/**
 * CSRF protection for the JSON API: state-changing requests must send a custom header.
 * A form on another site can't add custom headers, and cross-site fetch with one needs a
 * CORS preflight this server never approves. Together with SameSite cookies, that's enough.
 */
export function requireCsrfHeader(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'fetch') return res.status(403).json({ error: 'Missing request header.' });
  next();
}

/** Tiny in-memory rate limiter for the login route: `max` attempts per IP per window. */
export function rateLimit({ max, windowMs, now }) {
  const hits = new Map();
  return (req, res, next) => {
    const t = now().getTime();
    const key = req.ip;
    const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
    if (recent.length >= max) {
      res.set('Retry-After', String(Math.ceil((windowMs - (t - recent[0])) / 1000)));
      return res.status(429).json({ error: 'Too many sign-in attempts. Try again in a few minutes.' });
    }
    recent.push(t);
    hits.set(key, recent);
    next();
  };
}
