/**
 * Business rules with no database or HTTP code, so they're easy to unit-test.
 */

export const CATEGORIES = ['hardware', 'software', 'network', 'access', 'other'];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const STATUSES = ['open', 'in_progress', 'waiting_on_user', 'resolved', 'closed'];
export const ROLES = ['requester', 'agent', 'admin'];

/** Hours IT has to resolve a ticket, by priority. */
export const SLA_HOURS = { urgent: 4, high: 8, normal: 24, low: 72 };

const HOUR = 60 * 60 * 1000;

/** SLA due time for a ticket raised at `createdAt` (ISO string or Date). */
export function dueAt(priority, createdAt) {
  const hours = SLA_HOURS[priority];
  if (hours === undefined) throw new Error(`Unknown priority: ${priority}`);
  return new Date(new Date(createdAt).getTime() + hours * HOUR).toISOString();
}

/**
 * Where a ticket stands against its SLA:
 *   met / missed   once resolved, depending on whether it was on time
 *   breached       open and past due
 *   due_soon       open with less than a quarter of the window left
 *   on_track       otherwise
 */
export function slaState(ticket, now = new Date()) {
  const due = new Date(ticket.due_at).getTime();
  if (ticket.resolved_at) return new Date(ticket.resolved_at).getTime() <= due ? 'met' : 'missed';
  const left = due - new Date(now).getTime();
  if (left < 0) return 'breached';
  const window = due - new Date(ticket.created_at).getTime();
  return left < window * 0.25 ? 'due_soon' : 'on_track';
}

/** Allowed status moves. Closed is final; resolved can be reopened. */
const TRANSITIONS = {
  open: ['in_progress', 'waiting_on_user', 'resolved', 'closed'],
  in_progress: ['open', 'waiting_on_user', 'resolved'],
  waiting_on_user: ['in_progress', 'resolved'],
  resolved: ['open', 'closed'],
  closed: [],
};

export const canTransition = (from, to) => TRANSITIONS[from]?.includes(to) ?? false;
export const nextStatuses = (from) => TRANSITIONS[from] ?? [];

/**
 * When the person who raised the ticket replies, the ticket should come back to IT:
 * waiting on them → in progress, resolved → reopened. Otherwise the status stays.
 */
export function statusAfterRequesterReply(status) {
  if (status === 'waiting_on_user') return 'in_progress';
  if (status === 'resolved') return 'open';
  return status;
}

export const isAgent = (user) => user?.role === 'agent' || user?.role === 'admin';
