import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { DEMO_PASSWORD, seed } from '../src/seed.js';

// A fixed clock, so SLA maths in the tests never depends on when they run.
const NOW = new Date('2026-12-10T08:00:00.000Z');
let app;
let db;

beforeEach(() => {
  db = openDatabase(':memory:');
  seed(db, NOW);
  app = createApp({ db, now: () => NOW });
});

/** Signs in and returns a supertest agent that keeps the session cookie and sends the CSRF header. */
async function signIn(email) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('X-Requested-With', 'fetch').send({ email, password: DEMO_PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}`);
  const send = (method) => (url) => agent[method](url).set('X-Requested-With', 'fetch');
  return { get: (url) => agent.get(url), post: send('post'), patch: send('patch') };
}

const ticketBySubject = (prefix) => db.prepare('SELECT * FROM tickets WHERE subject LIKE ?').get(`${prefix}%`);

// ---- Authentication ----------------------------------------------------------

test('wrong password is rejected without saying which part was wrong', async () => {
  const res = await request(app).post('/api/auth/login').set('X-Requested-With', 'fetch')
    .send({ email: 'sipho@example.com', password: 'nope' });
  assert.equal(res.status, 401);
  assert.match(res.body.error, /don.t match/);
});

test('the API requires a session', async () => {
  assert.equal((await request(app).get('/api/tickets')).status, 401);
  assert.equal((await request(app).get('/api/auth/me')).body, null);
});

test('sessions are stored hashed, never as the raw token', async () => {
  const res = await request(app).post('/api/auth/login').set('X-Requested-With', 'fetch')
    .send({ email: 'lerato@example.com', password: DEMO_PASSWORD });
  const token = /hd_session=([^;]+)/.exec(res.headers['set-cookie'][0])[1];
  assert.match(res.headers['set-cookie'][0], /HttpOnly/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash = ?').get(token).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1);
});

test('writes without the CSRF header are refused', async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'sipho@example.com', password: DEMO_PASSWORD });
  assert.equal(res.status, 403);
});

test('login is rate limited', async () => {
  let last;
  for (let i = 0; i < 11; i++) {
    last = await request(app).post('/api/auth/login').set('X-Requested-With', 'fetch').send({ email: 'x@example.com', password: 'bad' });
  }
  assert.equal(last.status, 429);
});

test('logging out ends the session', async () => {
  const lerato = await signIn('lerato@example.com');
  await lerato.post('/api/auth/logout');
  assert.equal((await lerato.get('/api/tickets')).status, 401);
});

// ---- Who sees what -----------------------------------------------------------

test('requesters only see their own tickets', async () => {
  const lerato = await signIn('lerato@example.com');
  const res = await lerato.get('/api/tickets');
  assert.equal(res.status, 200);
  assert.ok(res.body.total > 0);
  assert.ok(res.body.items.every((t) => t.requester.name === 'Lerato Molefe'));
});

test("another person's ticket is a 404 for a requester, not a 403", async () => {
  const lerato = await signIn('lerato@example.com');
  const thabos = ticketBySubject('No internet');
  assert.equal((await lerato.get(`/api/tickets/${thabos.id}`)).status, 404);
});

test('internal notes and the audit trail are hidden from requesters', async () => {
  const battery = ticketBySubject('Laptop battery');
  const aisha = await signIn('aisha@example.com');
  const asRequester = (await aisha.get(`/api/tickets/${battery.id}`)).body;
  assert.ok(asRequester.comments.every((c) => !c.internal));
  assert.deepEqual(asRequester.events, []);

  const sipho = await signIn('sipho@example.com');
  const asAgent = (await sipho.get(`/api/tickets/${battery.id}`)).body;
  assert.ok(asAgent.comments.some((c) => c.internal));
  assert.ok(asAgent.comments.length > asRequester.comments.length);
});

test('requesters cannot change tickets or add internal notes', async () => {
  const mine = ticketBySubject('Excel keeps');
  const lerato = await signIn('lerato@example.com');
  assert.equal((await lerato.patch(`/api/tickets/${mine.id}`).send({ status: 'resolved' })).status, 403);
  assert.equal((await lerato.post(`/api/tickets/${mine.id}/comments`).send({ body: 'psst', internal: true })).status, 403);
  assert.equal((await lerato.get('/api/stats')).status, 403);
});

// ---- Creating and working tickets --------------------------------------------

test('a new ticket gets an SLA due time from its priority', async () => {
  const lerato = await signIn('lerato@example.com');
  const res = await lerato.post('/api/tickets').send({
    subject: 'Teams camera not working', description: 'Camera shows a black screen in every meeting.', category: 'hardware', priority: 'high',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, 'open');
  assert.equal(res.body.dueAt, '2026-12-10T16:00:00.000Z'); // NOW + 8h
  assert.equal(res.body.sla, 'on_track');
});

test('requesters cannot raise urgent tickets; it is capped at high', async () => {
  const lerato = await signIn('lerato@example.com');
  const res = await lerato.post('/api/tickets').send({
    subject: 'Everything is on fire', description: 'Well, my spreadsheet is.', category: 'software', priority: 'urgent',
  });
  assert.equal(res.body.priority, 'high');
});

test('validation errors come back as readable 400s', async () => {
  const lerato = await signIn('lerato@example.com');
  const res = await lerato.post('/api/tickets').send({ subject: 'Hi', description: 'x', category: 'toaster' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /at least 5 characters/);
});

test('agents move tickets through the workflow, and every change is logged', async () => {
  const t = ticketBySubject('Printer on 2nd');
  const sipho = await signIn('sipho@example.com');

  const res = await sipho.patch(`/api/tickets/${t.id}`).send({ status: 'in_progress', assigneeId: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'in_progress');
  assert.equal(res.body.assignee.name, 'Sipho Dlamini');

  const resolved = await sipho.patch(`/api/tickets/${t.id}`).send({ status: 'resolved' });
  assert.equal(resolved.body.resolvedAt, NOW.toISOString());

  const events = db.prepare('SELECT field, old_value, new_value FROM ticket_events WHERE ticket_id = ? ORDER BY id').all(t.id);
  assert.deepEqual(events.map((e) => [e.field, e.old_value, e.new_value]), [
    ['status', 'open', 'in_progress'],
    ['assignee', '', 'Sipho Dlamini'],
    ['status', 'in_progress', 'resolved'],
  ]);
});

test('invalid status moves are refused with 409', async () => {
  const closed = ticketBySubject('Password reset');
  const sipho = await signIn('sipho@example.com');
  const res = await sipho.patch(`/api/tickets/${closed.id}`).send({ status: 'open' });
  assert.equal(res.status, 409);
});

test('tickets can only be assigned to IT staff', async () => {
  const t = ticketBySubject('Printer on 2nd');
  const sipho = await signIn('sipho@example.com');
  const lerato = db.prepare("SELECT id FROM users WHERE email = 'lerato@example.com'").get();
  assert.equal((await sipho.patch(`/api/tickets/${t.id}`).send({ assigneeId: lerato.id })).status, 400);
});

test('raising the priority tightens the SLA', async () => {
  const t = ticketBySubject('Request: second monitor'); // low, 72h
  const sipho = await signIn('sipho@example.com');
  const res = await sipho.patch(`/api/tickets/${t.id}`).send({ priority: 'high' });
  assert.equal(res.body.dueAt, new Date(new Date(t.created_at).getTime() + 8 * 3600e3).toISOString());
});

test("an agent's first public reply records the first-response time; internal notes don't", async () => {
  const t = ticketBySubject('Printer on 2nd'); // no replies yet
  const sipho = await signIn('sipho@example.com');
  await sipho.post(`/api/tickets/${t.id}/comments`).send({ body: 'Checking the toner logs', internal: true });
  assert.equal(ticketBySubject('Printer on 2nd').first_response_at, null);
  await sipho.post(`/api/tickets/${t.id}/comments`).send({ body: 'On my way to the printer now.' });
  assert.equal(ticketBySubject('Printer on 2nd').first_response_at, NOW.toISOString());
});

test("the requester's reply moves a waiting ticket back to in progress", async () => {
  const battery = ticketBySubject('Laptop battery');
  const aisha = await signIn('aisha@example.com');
  const res = await aisha.post(`/api/tickets/${battery.id}/comments`).send({ body: 'Bringing it over at 2pm.' });
  assert.equal(res.status, 201);
  assert.equal(ticketBySubject('Laptop battery').status, 'in_progress');
});

test('search treats % and _ literally', async () => {
  const sipho = await signIn('sipho@example.com');
  assert.equal((await sipho.get('/api/tickets?q=%25')).body.total, 0);      // "%" matches nothing
  assert.equal((await sipho.get('/api/tickets?q=VPN')).body.total, 1);
  assert.equal((await sipho.get('/api/tickets?q=%231')).body.items[0].id, 1); // "#1" finds ticket 1
});

test('the queue lists the most urgent work first', async () => {
  const sipho = await signIn('sipho@example.com');
  const { items } = (await sipho.get('/api/tickets?status=active')).body;
  const rank = { urgent: 0, high: 1, normal: 2, low: 3 };
  for (let i = 1; i < items.length; i++) assert.ok(rank[items[i - 1].priority] <= rank[items[i].priority]);
});

test('dashboard numbers add up', async () => {
  const sipho = await signIn('sipho@example.com');
  const s = (await sipho.get('/api/stats')).body;
  assert.equal(s.open, Object.values(s.byPriority).reduce((a, b) => a + b, 0));
  assert.equal(s.createdPerDay.length, 14);
  assert.ok(s.slaMetPercent >= 0 && s.slaMetPercent <= 100);
});

test('admins can add users; agents cannot', async () => {
  const body = { name: 'New Person', email: 'new@example.com', password: 'long-enough-pass', role: 'requester', department: 'Sales' };
  const sipho = await signIn('sipho@example.com');
  assert.equal((await sipho.post('/api/users').send(body)).status, 403);
  const admin = await signIn('admin@example.com');
  assert.equal((await admin.post('/api/users').send(body)).status, 201);
  assert.equal((await admin.post('/api/users').send(body)).status, 409); // duplicate email
});

test('security headers are set and the front end is served', async () => {
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(res.headers['x-powered-by'], undefined);
});
