# IT Helpdesk

**A ticketing system for a small company's IT team.** Staff log problems, IT agents work a queue ordered by urgency, and every ticket carries an SLA clock based on its priority. Built with Node.js, Express and SQL (SQLite), with a dependency-light vanilla JavaScript front end.

![Ticket queue sorted by urgency, with overdue tickets flagged in red](docs/queue.png)

## Features

**For staff**
- Log a ticket with a category and priority, then follow its progress.
- Replying to a ticket that's *waiting on you* sends it straight back to IT. Replying to a resolved ticket reopens it.
- Staff can't mark their own tickets urgent; IT triages that.

**For IT agents**
- A queue ordered by what matters: unresolved first, then priority, then soonest SLA deadline. Overdue and nearly-due tickets are flagged.
- Filters for *assigned to me*, *unassigned* and *resolved*, plus search by text or `#id`.
- Change status, priority, category and assignee from the ticket page, or click **Take it**.
- **Internal notes** that the person who logged the ticket never sees.
- An **audit trail** of every change: who, what, from, to and when.
- A **dashboard** with open and unassigned tickets, tickets past SLA, average first-response and resolution times, the share resolved within SLA, tickets per day, and breakdowns by priority and category.

**SLA targets** (time to resolve)

| Priority | Target |
| --- | --- |
| Urgent | 4 hours |
| High | 8 hours |
| Normal | 24 hours |
| Low | 3 days |

Changing a ticket's priority recalculates its due time.

| Ticket with an internal note | Dashboard |
| --- | --- |
| ![Ticket conversation with a highlighted internal note and the agent side panel](docs/ticket.png) | ![Dashboard with KPIs and a tickets-per-day chart](docs/dashboard.png) |

## Tech

| Layer | Choice |
| --- | --- |
| Server | **Node.js 22.13+**, **Express 5** |
| Database | **SQLite** through Node's built-in `node:sqlite` (no native packages to compile): plain SQL, foreign keys, CHECK constraints, partial and composite indexes, transactions |
| Validation | **Zod** schemas on every request body and query string |
| Auth | bcrypt password hashes, server-side sessions in an HttpOnly cookie |
| Front end | Vanilla JS single-page app (hash router), hand-written CSS, SVG chart. No framework, no build step |
| Tests | Node's built-in test runner and **Supertest**, run by GitHub Actions on Node 22 and 24 |

### Security decisions

- **Sessions:** 256-bit random tokens. Only a SHA-256 hash is stored, so a leaked database can't be used to log in. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- **Passwords:** bcrypt. The login check takes the same time for unknown emails, so it doesn't reveal who has an account, and it's rate limited.
- **CSRF:** every write must carry an `X-Requested-With` header, which other sites can't add.
- **Authorisation:** checked on the server for every request. Staff get a 404 (not a 403) for other people's tickets, so ticket IDs can't be probed. Internal notes and the audit trail are filtered out in SQL, not just hidden in the UI.
- **XSS:** a strict Content Security Policy (no inline scripts or styles) via Helmet, and the front end only ever inserts user text with `textContent`.
- **SQL:** parameterised queries everywhere. Search escapes `%` and `_` so they match literally.

## Run it locally

Needs Node.js 22.13 or newer. There's nothing native to compile, so `npm install` works the same on Windows, macOS and Linux.

```bash
git clone https://github.com/Nyxx-cyber/it-helpdesk.git
cd it-helpdesk
npm install
npm start          # http://localhost:3000
```

The first run creates `helpdesk.db` with a fictional company's IT queue. The sign-in page has one-click demo accounts (password `helpdesk-demo`):

| Account | Role |
| --- | --- |
| sipho@example.com | IT agent |
| lerato@example.com | Staff (Finance) |
| admin@example.com | IT admin |

Settings (environment variables): `PORT` (default 3000), `DB_FILE` (default `helpdesk.db`), `SEED_DEMO=false` to start empty, `NODE_ENV=production` for secure cookies, and `TRUST_PROXY=1` when the app runs behind a hosting proxy (so the login rate limiter sees each visitor's real address).

**Deploy:** `render.yaml` is a [Render](https://render.com) Blueprint. On Render choose *New > Blueprint*, pick this repository and apply it. The free plan sleeps after 15 minutes without visitors and resets the demo data when it wakes.

## Tests

```bash
npm test
```

29 tests:
- **Rules:** SLA maths and states, the status workflow, reply behaviour.
- **API:** login failures, hashed sessions, CSRF and rate limiting, logout. Also that staff only see their own tickets, internal notes stay hidden, and invalid status moves are refused.
- **Workflow:** the audit trail, assignment rules, SLA recalculation and first-response tracking.
- **Queue and dashboard:** search escaping, queue ordering, dashboard totals, admin-only user creation and security headers.

The tests run against an in-memory database with a fixed clock, so they're fast and don't depend on when they run.

## API

All routes are under `/api` and return JSON.

| Method | Route | Who |
| --- | --- | --- |
| POST | `/auth/login`, `/auth/logout` | anyone |
| GET | `/auth/me` | anyone (returns `null` if signed out) |
| GET | `/tickets?status=&priority=&assignee=me\|unassigned\|{id}&q=&page=` | signed in (staff see their own) |
| POST | `/tickets` | signed in |
| GET | `/tickets/:id` | the requester or IT |
| PATCH | `/tickets/:id` (status, priority, category, assigneeId) | IT |
| POST | `/tickets/:id/comments` (body, internal) | the requester or IT (internal: IT only) |
| GET | `/stats`, `/agents` | IT |
| GET, POST | `/users` | admin |

## Project structure

```
├── src/
│   ├── server.js        Starts the app
│   ├── app.js           Express setup, security headers, error handling
│   ├── schema.sql       Tables, constraints, indexes
│   ├── db.js            Opens SQLite and applies the schema
│   ├── rules.js         SLA, workflow and permission rules (pure, unit-tested)
│   ├── auth.js          Passwords, sessions, guards, CSRF, rate limiting
│   ├── seed.js          Demo data
│   └── routes/          tickets.js, other.js (auth, users, stats)
├── public/              index.html, css/app.css, js/app.js
└── test/                rules.test.js, api.test.js
```

## What I'd add next

- Pause the SLA clock while a ticket is *waiting on user*, and count business hours only.
- Email notifications and email-to-ticket.
- File attachments (screenshots).
- PostgreSQL for multi-server deployments. The SQL is portable apart from `julianday()` in the stats.

## Licence

[MIT](LICENSE) © 2026 Roux Duvenhage
