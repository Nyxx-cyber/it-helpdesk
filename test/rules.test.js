import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canTransition, dueAt, nextStatuses, slaState, statusAfterRequesterReply } from '../src/rules.js';

const created = '2026-12-01T08:00:00.000Z';

test('SLA due time depends on priority', () => {
  assert.equal(dueAt('urgent', created), '2026-12-01T12:00:00.000Z');
  assert.equal(dueAt('high', created), '2026-12-01T16:00:00.000Z');
  assert.equal(dueAt('normal', created), '2026-12-02T08:00:00.000Z');
  assert.equal(dueAt('low', created), '2026-12-04T08:00:00.000Z');
  assert.throws(() => dueAt('whenever', created));
});

test('SLA state: on track, due soon, breached', () => {
  const t = { created_at: created, due_at: dueAt('urgent', created), resolved_at: null }; // 4h window
  assert.equal(slaState(t, new Date('2026-12-01T09:00:00Z')), 'on_track');
  assert.equal(slaState(t, new Date('2026-12-01T11:30:00Z')), 'due_soon'); // 30 min left < 25% of 4h
  assert.equal(slaState(t, new Date('2026-12-01T12:00:01Z')), 'breached');
});

test('SLA state once resolved: met or missed, whatever the time now', () => {
  const due = dueAt('high', created);
  assert.equal(slaState({ created_at: created, due_at: due, resolved_at: '2026-12-01T15:59:00Z' }, new Date('2027-01-01')), 'met');
  assert.equal(slaState({ created_at: created, due_at: due, resolved_at: '2026-12-01T16:01:00Z' }), 'missed');
});

test('status workflow allows sensible moves only', () => {
  assert.ok(canTransition('open', 'in_progress'));
  assert.ok(canTransition('waiting_on_user', 'resolved'));
  assert.ok(canTransition('resolved', 'open'));       // reopen
  assert.ok(!canTransition('closed', 'open'));        // closed is final
  assert.ok(!canTransition('waiting_on_user', 'closed'));
  assert.ok(!canTransition('open', 'open'));
  assert.deepEqual(nextStatuses('closed'), []);
  assert.deepEqual(nextStatuses('nonsense'), []);
});

test('a requester reply hands the ticket back to IT', () => {
  assert.equal(statusAfterRequesterReply('waiting_on_user'), 'in_progress');
  assert.equal(statusAfterRequesterReply('resolved'), 'open');
  assert.equal(statusAfterRequesterReply('in_progress'), 'in_progress');
  assert.equal(statusAfterRequesterReply('open'), 'open');
});
