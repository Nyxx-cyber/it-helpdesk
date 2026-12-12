import { Router } from 'express';
import { z } from 'zod';
import { requireUser, requireAgent } from '../auth.js';
import { transaction } from '../db.js';
import {
  CATEGORIES, PRIORITIES, STATUSES, canTransition, dueAt, isAgent, nextStatuses, slaState, statusAfterRequesterReply,
} from '../rules.js';

const NewTicket = z.object({
  subject: z.string().trim().min(5, 'Subject needs at least 5 characters.').max(150),
  description: z.string().trim().min(10, 'Please describe the problem (at least 10 characters).').max(5000),
  category: z.enum(CATEGORIES),
  priority: z.enum(PRIORITIES).default('normal'),
});

const TicketUpdate = z.object({
  status: z.enum(STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  category: z.enum(CATEGORIES).optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
}).refine((o) => Object.keys(o).length > 0, 'Nothing to update.');

const NewComment = z.object({
  body: z.string().trim().min(1, 'Write a message first.').max(5000),
  internal: z.boolean().default(false),
});

const ListQuery = z.object({
  status: z.enum([...STATUSES, 'active']).optional(),   // active = not resolved or closed
  priority: z.enum(PRIORITIES).optional(),
  assignee: z.union([z.literal('me'), z.literal('unassigned'), z.coerce.number().int().positive()]).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Escapes LIKE wildcards so a search for "100%" matches literally. */
const likePattern = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function ticketRoutes(db, now) {
  const router = Router();
  router.use(requireUser);

  const SELECT = `
    SELECT t.*, r.name AS requester_name, r.department AS requester_department, a.name AS assignee_name
    FROM tickets t
    JOIN users r ON r.id = t.requester_id
    LEFT JOIN users a ON a.id = t.assignee_id`;

  const toApi = (t) => ({
    id: t.id,
    subject: t.subject,
    description: t.description,
    category: t.category,
    priority: t.priority,
    status: t.status,
    requester: { id: t.requester_id, name: t.requester_name, department: t.requester_department },
    assignee: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    dueAt: t.due_at,
    firstResponseAt: t.first_response_at,
    resolvedAt: t.resolved_at,
    sla: slaState(t, now()),
  });

  const getTicket = db.prepare(`${SELECT} WHERE t.id = ?`);

  /** Loads a ticket the current user may see, or sends 404 (not 403, so ids can't be probed). */
  function loadVisible(req, res) {
    const t = getTicket.get(Number(req.params.id));
    if (!t || (!isAgent(req.user) && t.requester_id !== req.user.id)) {
      res.status(404).json({ error: 'Ticket not found.' });
      return null;
    }
    return t;
  }

  const logEvent = db.prepare(
    'INSERT INTO ticket_events (ticket_id, actor_id, field, old_value, new_value, created_at) VALUES (?, ?, ?, ?, ?, ?)');

  // ---- List ------------------------------------------------------------------
  router.get('/', (req, res) => {
    const f = ListQuery.parse(req.query);
    const where = [];
    const params = [];

    // Requesters only ever see their own tickets, whatever filters they send.
    if (!isAgent(req.user)) { where.push('t.requester_id = ?'); params.push(req.user.id); }

    if (f.status === 'active') where.push("t.status NOT IN ('resolved', 'closed')");
    else if (f.status) { where.push('t.status = ?'); params.push(f.status); }
    if (f.priority) { where.push('t.priority = ?'); params.push(f.priority); }
    if (f.assignee === 'me') { where.push('t.assignee_id = ?'); params.push(req.user.id); }
    else if (f.assignee === 'unassigned') where.push('t.assignee_id IS NULL');
    else if (typeof f.assignee === 'number') { where.push('t.assignee_id = ?'); params.push(f.assignee); }
    if (f.q) {
      where.push("(t.subject LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\' OR CAST(t.id AS TEXT) = ?)");
      params.push(likePattern(f.q), likePattern(f.q), f.q.replace(/^#/, ''));
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM tickets t ${clause}`).get(...params).n;

    // Most urgent first: unresolved before resolved, then priority, then soonest due.
    const rows = db.prepare(`${SELECT} ${clause}
      ORDER BY
        CASE WHEN t.status IN ('resolved', 'closed') THEN 1 ELSE 0 END,
        CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
        t.due_at, t.id
      LIMIT ? OFFSET ?`).all(...params, f.pageSize, (f.page - 1) * f.pageSize);

    res.json({ items: rows.map(toApi), total, page: f.page, pageSize: f.pageSize });
  });

  // ---- Create ----------------------------------------------------------------
  router.post('/', (req, res) => {
    const input = NewTicket.parse(req.body);
    // Requesters can't mark their own ticket urgent; IT triages that.
    const priority = !isAgent(req.user) && input.priority === 'urgent' ? 'high' : input.priority;
    const ts = now().toISOString();
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO tickets (subject, description, category, priority, requester_id, created_at, updated_at, due_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.subject, input.description, input.category, priority, req.user.id, ts, ts, dueAt(priority, ts));
    res.status(201).json(toApi(getTicket.get(lastInsertRowid)));
  });

  // ---- Detail ----------------------------------------------------------------
  router.get('/:id', (req, res) => {
    const t = loadVisible(req, res);
    if (!t) return;
    const agent = isAgent(req.user);
    const comments = db.prepare(`
      SELECT c.id, c.body, c.internal, c.created_at, u.id AS author_id, u.name AS author_name, u.role AS author_role
      FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.ticket_id = ? ${agent ? '' : 'AND c.internal = 0'}
      ORDER BY c.created_at, c.id`).all(t.id);
    const events = agent
      ? db.prepare(`SELECT e.field, e.old_value, e.new_value, e.created_at, u.name AS actor_name
                    FROM ticket_events e JOIN users u ON u.id = e.actor_id
                    WHERE e.ticket_id = ? ORDER BY e.created_at, e.id`).all(t.id)
      : [];

    res.json({
      ...toApi(t),
      comments: comments.map((c) => ({
        id: c.id, body: c.body, internal: Boolean(c.internal), createdAt: c.created_at,
        author: { id: c.author_id, name: c.author_name, isStaff: c.author_role !== 'requester' },
      })),
      events: events.map((e) => ({ field: e.field, from: e.old_value, to: e.new_value, at: e.created_at, by: e.actor_name })),
      allowedStatuses: agent ? nextStatuses(t.status) : [],
    });
  });

  // ---- Update (IT staff) -----------------------------------------------------
  router.patch('/:id', requireAgent, (req, res) => {
    const t = loadVisible(req, res);
    if (!t) return;
    const input = TicketUpdate.parse(req.body);
    const ts = now().toISOString();
    const changes = {};

    if (input.status && input.status !== t.status) {
      if (!canTransition(t.status, input.status)) {
        return res.status(409).json({ error: `A ${t.status.replace(/_/g, ' ')} ticket can't move to ${input.status.replace(/_/g, ' ')}.` });
      }
      changes.status = input.status;
      if (input.status === 'resolved') changes.resolved_at = ts;
      if (t.status === 'resolved' && input.status === 'open') changes.resolved_at = null;
    }
    if (input.priority && input.priority !== t.priority) {
      changes.priority = input.priority;
      if (!t.resolved_at) changes.due_at = dueAt(input.priority, t.created_at); // SLA follows the new priority
    }
    if (input.category && input.category !== t.category) changes.category = input.category;
    if (input.assigneeId !== undefined && input.assigneeId !== t.assignee_id) {
      if (input.assigneeId !== null) {
        const assignee = db.prepare("SELECT id FROM users WHERE id = ? AND role IN ('agent', 'admin')").get(input.assigneeId);
        if (!assignee) return res.status(400).json({ error: 'Tickets can only be assigned to IT staff.' });
      }
      changes.assignee_id = input.assigneeId;
    }

    if (Object.keys(changes).length) {
      transaction(db, () => {
        const sets = [...Object.keys(changes).map((k) => `${k} = @${k}`), 'updated_at = @updated_at'];
        db.prepare(`UPDATE tickets SET ${sets.join(', ')} WHERE id = @id`).run({ ...changes, updated_at: ts, id: t.id });
        const nameOf = (id) => (id ? db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name : null) ?? '';
        for (const field of ['status', 'priority', 'category']) {
          if (field in changes) logEvent.run(t.id, req.user.id, field, t[field], changes[field], ts);
        }
        // Store names, not ids, so the history still reads correctly if someone leaves.
        if ('assignee_id' in changes) logEvent.run(t.id, req.user.id, 'assignee', nameOf(t.assignee_id), nameOf(changes.assignee_id), ts);
      });
    }
    res.json(toApi(getTicket.get(t.id)));
  });

  // ---- Comment ---------------------------------------------------------------
  router.post('/:id/comments', (req, res) => {
    const t = loadVisible(req, res);
    if (!t) return;
    const input = NewComment.parse(req.body);
    const agent = isAgent(req.user);
    if (input.internal && !agent) return res.status(403).json({ error: 'Only IT staff can add internal notes.' });
    if (t.status === 'closed') return res.status(409).json({ error: 'This ticket is closed. Please log a new one.' });

    const ts = now().toISOString();
    transaction(db, () => {
      db.prepare('INSERT INTO comments (ticket_id, author_id, body, internal, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(t.id, req.user.id, input.body, input.internal ? 1 : 0, ts);
      const updates = { updated_at: ts };
      // The first public reply from IT starts the "time to first response" clock.
      if (agent && !input.internal && !t.first_response_at && req.user.id !== t.requester_id) updates.first_response_at = ts;
      // A reply from the requester hands the ticket back to IT.
      if (!agent) {
        const next = statusAfterRequesterReply(t.status);
        if (next !== t.status) {
          updates.status = next;
          if (t.status === 'resolved') updates.resolved_at = null;
          logEvent.run(t.id, req.user.id, 'status', t.status, next, ts);
        }
      }
      const sets = Object.keys(updates).map((k) => `${k} = @${k}`).join(', ');
      db.prepare(`UPDATE tickets SET ${sets} WHERE id = @id`).run({ ...updates, id: t.id });
    });
    res.status(201).json({ ok: true });
  });

  return router;
}
