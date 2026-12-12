import { Router } from 'express';
import { z } from 'zod';
import {
  clearCookie, createSession, destroySession, hashPassword, rateLimit, requireAdmin, requireAgent,
  sessionCookie, verifyLogin,
} from '../auth.js';
import { CATEGORIES, PRIORITIES, ROLES } from '../rules.js';

const Login = z.object({ email: z.string().trim().email('Enter a valid email.'), password: z.string().min(1, 'Enter your password.') });

const NewUser = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(200),
  password: z.string().min(10, 'Passwords need at least 10 characters.').max(200),
  role: z.enum(ROLES),
  department: z.string().trim().max(100).optional(),
});

export function authRoutes(db, now, { secureCookies }) {
  const router = Router();
  const limiter = rateLimit({ max: 10, windowMs: 15 * 60 * 1000, now });

  router.post('/login', limiter, (req, res) => {
    const { email, password } = Login.parse(req.body);
    const user = verifyLogin(db, email, password);
    if (!user) return res.status(401).json({ error: 'That email and password don’t match.' });
    const { token, expires } = createSession(db, user.id, now());
    res.set('Set-Cookie', sessionCookie(token, expires, secureCookies));
    res.json({ id: user.id, name: user.name, email: user.email, role: user.role, department: user.department });
  });

  router.post('/logout', (req, res) => {
    destroySession(db, req.sessionToken);
    res.set('Set-Cookie', clearCookie());
    res.json({ ok: true });
  });

  // Returns the signed-in user, or null (200, not 401, so the app's start-up check isn't an error).
  router.get('/me', (req, res) => res.json(req.user ?? null));
  return router;
}

export function userRoutes(db, now) {
  const router = Router();

  // IT staff list, for the "assign to" dropdown.
  router.get('/agents', requireAgent, (_req, res) => {
    res.json(db.prepare("SELECT id, name FROM users WHERE role IN ('agent', 'admin') ORDER BY name").all());
  });

  router.get('/users', requireAdmin, (_req, res) => {
    res.json(db.prepare('SELECT id, name, email, role, department, created_at AS createdAt FROM users ORDER BY role, name').all());
  });

  router.post('/users', requireAdmin, (req, res) => {
    const u = NewUser.parse(req.body);
    const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(u.email);
    if (exists) return res.status(409).json({ error: 'Someone already uses that email.' });
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO users (name, email, password_hash, role, department, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(u.name, u.email, hashPassword(u.password), u.role, u.department ?? null, now().toISOString());
    res.status(201).json({ id: Number(lastInsertRowid), name: u.name, email: u.email, role: u.role, department: u.department ?? null });
  });

  return router;
}

/** Numbers for the IT dashboard. All durations are in hours. */
export function statsRoutes(db, now) {
  const router = Router();
  router.get('/', requireAgent, (_req, res) => {
    const t = now();
    const iso = t.toISOString();
    const since30 = new Date(t.getTime() - 30 * 864e5).toISOString();
    const since14 = new Date(t.getTime() - 13 * 864e5);
    since14.setUTCHours(0, 0, 0, 0);

    const active = "status NOT IN ('resolved', 'closed')";
    const one = (sql, ...p) => db.prepare(sql).get(...p);

    const byPriority = Object.fromEntries(PRIORITIES.map((p) => [p, 0]));
    for (const r of db.prepare(`SELECT priority, COUNT(*) n FROM tickets WHERE ${active} GROUP BY priority`).all()) byPriority[r.priority] = r.n;

    const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    for (const r of db.prepare('SELECT category, COUNT(*) n FROM tickets WHERE created_at >= ? GROUP BY category').all(since30)) byCategory[r.category] = r.n;

    // julianday() differences are in days; × 24 gives hours.
    const hours = (expr, where, ...p) => {
      const v = one(`SELECT AVG((julianday(${expr}) - julianday(created_at)) * 24) v FROM tickets WHERE ${where}`, ...p).v;
      return v === null ? null : Math.round(v * 10) / 10;
    };

    const resolved30 = one('SELECT COUNT(*) n, SUM(resolved_at <= due_at) met FROM tickets WHERE resolved_at >= ?', since30);

    const perDay = [];
    const counts = new Map(db.prepare("SELECT substr(created_at, 1, 10) d, COUNT(*) n FROM tickets WHERE created_at >= ? GROUP BY d")
      .all(since14.toISOString()).map((r) => [r.d, r.n]));
    for (let i = 0; i < 14; i++) {
      const d = new Date(since14.getTime() + i * 864e5).toISOString().slice(0, 10);
      perDay.push({ date: d, count: counts.get(d) ?? 0 });
    }

    res.json({
      open: one(`SELECT COUNT(*) n FROM tickets WHERE ${active}`).n,
      unassigned: one(`SELECT COUNT(*) n FROM tickets WHERE ${active} AND assignee_id IS NULL`).n,
      breached: one(`SELECT COUNT(*) n FROM tickets WHERE ${active} AND due_at < ?`, iso).n,
      byPriority,
      byCategory,
      avgFirstResponseHours: hours('first_response_at', 'first_response_at IS NOT NULL AND created_at >= ?', since30),
      avgResolutionHours: hours('resolved_at', 'resolved_at IS NOT NULL AND created_at >= ?', since30),
      slaMetPercent: resolved30.n ? Math.round((resolved30.met / resolved30.n) * 100) : null,
      createdPerDay: perDay,
    });
  });
  return router;
}
