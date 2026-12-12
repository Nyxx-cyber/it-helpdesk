import { hashPassword } from './auth.js';
import { dueAt } from './rules.js';
import { transaction } from './db.js';

/**
 * Demo data: a small fictional company's IT queue, with tickets spread over the last two weeks
 * in every state. Runs only when the database has no users.
 *
 * Demo logins (password for all: helpdesk-demo):
 *   admin@example.com   Admin, IT manager
 *   sipho@example.com   IT agent
 *   lerato@example.com  Requester (Finance)
 */
export const DEMO_PASSWORD = 'helpdesk-demo';

export function seed(db, now = new Date()) {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) return false;

  const ago = (hours) => new Date(now.getTime() - hours * 3600e3).toISOString();
  const hash = hashPassword(DEMO_PASSWORD); // one hash is fine for demo users
  const addUser = db.prepare('INSERT INTO users (name, email, password_hash, role, department, created_at) VALUES (?, ?, ?, ?, ?, ?)');

  const insertTicket = db.prepare(`
    INSERT INTO tickets (subject, description, category, priority, status, requester_id, assignee_id,
                         created_at, updated_at, due_at, first_response_at, resolved_at)
    VALUES (@subject, @description, @category, @priority, @status, @requester, @assignee,
            @created, @updated, @due, @firstResponse, @resolved)`);
  const addComment = db.prepare('INSERT INTO comments (ticket_id, author_id, body, internal, created_at) VALUES (?, ?, ?, ?, ?)');

  transaction(db, () => {
    const u = {};
    for (const [key, name, email, role, dept] of [
      ['admin', 'Naledi Khumalo', 'admin@example.com', 'admin', 'IT'],
      ['sipho', 'Sipho Dlamini', 'sipho@example.com', 'agent', 'IT'],
      ['megan', 'Megan Botha', 'megan@example.com', 'agent', 'IT'],
      ['lerato', 'Lerato Molefe', 'lerato@example.com', 'requester', 'Finance'],
      ['johan', 'Johan Pretorius', 'johan@example.com', 'requester', 'Sales'],
      ['aisha', 'Aisha Ebrahim', 'aisha@example.com', 'requester', 'HR'],
      ['thabo', 'Thabo Nkosi', 'thabo@example.com', 'requester', 'Warehouse'],
    ]) u[key] = Number(addUser.run(name, email, hash, role, dept, ago(24 * 60)).lastInsertRowid);

    // [hoursAgo, subject, description, category, priority, status, requester, assignee, firstReplyAfterH, resolvedAfterH]
    const tickets = [
      [1.5, 'Payroll system won’t open', 'Sage Payroll crashes straight after the splash screen. Payroll has to run today.', 'software', 'urgent', 'in_progress', 'lerato', 'sipho', 0.3, null],
      [3, 'No internet on the warehouse floor', 'All three scanners and the dispatch PC lost Wi-Fi around 7am.', 'network', 'urgent', 'open', 'thabo', null, null, null],
      [6, 'New starter needs an email account', 'Zanele starts in Sales on Monday. She needs email, Teams and the CRM.', 'access', 'high', 'open', 'johan', 'megan', null, null],
      [7, 'Laptop battery swelling', 'The trackpad on my laptop is lifting and the case is bulging slightly.', 'hardware', 'high', 'waiting_on_user', 'aisha', 'sipho', 0.5, null],
      [20, 'Excel keeps freezing on large files', 'The monthly debtors file (about 40 MB) freezes Excel for minutes at a time.', 'software', 'normal', 'in_progress', 'lerato', 'megan', 2, null],
      [26, 'Printer on 2nd floor jams constantly', 'The HP on the second floor jams every few pages, mostly on double-sided jobs.', 'hardware', 'normal', 'open', 'aisha', null, null, null],
      [30, 'VPN disconnects every 10 minutes', 'Working from home, the VPN drops every ten minutes or so and I lose my RDP session.', 'network', 'normal', 'open', 'johan', 'sipho', 5, null],
      [50, 'Request: second monitor', 'Could I get a second screen? Reconciliations need two windows side by side.', 'hardware', 'low', 'open', 'lerato', null, null, null],
      [70, 'Shared drive permissions for HR', 'The new HR\\Policies folder should only be visible to HR.', 'access', 'normal', 'resolved', 'aisha', 'megan', 3, 9],
      [90, 'Outlook search not finding emails', 'Searching in Outlook returns nothing older than last week.', 'software', 'normal', 'resolved', 'johan', 'sipho', 4, 30],
      [120, 'Password reset for CRM', 'Locked out of the CRM after too many attempts.', 'access', 'high', 'closed', 'johan', 'sipho', 0.4, 1],
      [150, 'Phone headset crackling', 'My Teams headset crackles on calls. Tried another USB port.', 'hardware', 'low', 'closed', 'thabo', 'megan', 10, 40],
      [200, 'Install Power BI Desktop', 'I need Power BI Desktop for the new sales dashboards.', 'software', 'low', 'closed', 'johan', 'megan', 8, 20],
      [260, 'Wi-Fi slow in boardroom', 'Video calls in the boardroom keep freezing.', 'network', 'normal', 'closed', 'aisha', 'sipho', 6, 30],
    ];

    for (const [h, subject, description, category, priority, status, req, asg, firstH, resolvedH] of tickets) {
      const created = ago(h);
      const resolved = resolvedH === null ? null : ago(h - resolvedH);
      const firstResponse = firstH === null ? null : ago(h - firstH);
      const id = Number(insertTicket.run({
        subject, description, category, priority, status,
        requester: u[req], assignee: asg ? u[asg] : null,
        created, updated: resolved ?? firstResponse ?? created, due: dueAt(priority, created),
        firstResponse, resolved,
      }).lastInsertRowid);
      if (firstResponse) addComment.run(id, u[asg], 'Thanks, I’m looking into this now.', 0, firstResponse);
    }

    // A fuller conversation on the swollen-battery ticket, including an internal note.
    const battery = db.prepare("SELECT id, created_at FROM tickets WHERE subject LIKE 'Laptop battery%'").get();
    addComment.run(battery.id, u.sipho, 'Battery stock is low; Megan, can you check if we have a spare for the Latitude 5440?', 1, ago(6.2));
    addComment.run(battery.id, u.sipho, 'Please stop using the laptop and unplug it. Can you bring it to IT this afternoon? We’ll give you a loan laptop.', 0, ago(6));
  });
  return true;
}
