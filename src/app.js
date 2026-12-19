import express from 'express';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { loadUser, requireCsrfHeader } from './auth.js';
import { ticketRoutes } from './routes/tickets.js';
import { authRoutes, statsRoutes, userRoutes } from './routes/other.js';

/**
 * Builds the Express app. The database and clock are passed in, so tests can use an
 * in-memory database and a fixed "now". `trustProxy` is Express's "trust proxy" setting.
 */
export function createApp({ db, now = () => new Date(), secureCookies = false, trustProxy = 'loopback' } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Behind a hosting proxy (Render, Azure, Nginx), trust it so req.ip is the visitor's address,
  // which the login rate limiter depends on.
  app.set('trust proxy', trustProxy);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"] },
    },
  }));
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', requireCsrfHeader, loadUser(db, now));
  app.use('/api/auth', authRoutes(db, now, { secureCookies }));
  app.use('/api/tickets', ticketRoutes(db, now));
  app.use('/api/stats', statsRoutes(db, now));
  app.use('/api', userRoutes(db, now));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

  // The single-page front end.
  const publicDir = fileURLToPath(new URL('../public', import.meta.url));
  app.use(express.static(publicDir, { maxAge: '1h', index: 'index.html' }));

  // Errors: validation problems become a readable 400; anything else is logged and hidden.
  app.use((err, _req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: err.issues.map((i) => i.message).join(' '), issues: err.issues });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side.' });
  });

  return app;
}
