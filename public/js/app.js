// Helpdesk front end: a small single-page app with a hash router.
// Every piece of user text goes through textContent (via h()), never innerHTML, so there's no XSS.

// ---------- Helpers ----------------------------------------------------------------

/** Creates an element: h('a', { href: '#' }, 'text', childNode). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

const svg = (tag, attrs = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/** Calls the API. Sends the header the server requires on writes (CSRF protection). */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/auth/login') { state.user = null; go('#/login'); }
  if (!res.ok) throw Object.assign(new Error(data?.error ?? 'Something went wrong.'), { status: res.status });
  return data;
}

const LABELS = {
  open: 'Open', in_progress: 'In progress', waiting_on_user: 'Waiting on user', resolved: 'Resolved', closed: 'Closed',
  low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent',
  hardware: 'Hardware', software: 'Software', network: 'Network', access: 'Access & accounts', other: 'Other',
  on_track: 'On track', due_soon: 'Due soon', breached: 'Overdue', met: 'SLA met', missed: 'SLA missed',
};
const label = (k) => LABELS[k] ?? k;
const pill = (kind, value) => h('span', { class: `pill pill--${kind}-${value}` }, label(value));

const fmtDate = (iso) => new Date(iso).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "in 3h", "2d ago": compact relative time. */
function relative(iso) {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const unit = abs >= 864e5 ? [Math.round(abs / 864e5), 'd'] : abs >= 36e5 ? [Math.round(abs / 36e5), 'h'] : [Math.max(1, Math.round(abs / 6e4)), 'm'];
  return diff >= 0 ? `in ${unit[0]}${unit[1]}` : `${unit[0]}${unit[1]} ago`;
}

function slaText(t) {
  if (t.sla === 'met' || t.sla === 'missed') return label(t.sla);
  if (t.sla === 'breached') return `Overdue ${relative(t.dueAt).replace(' ago', '')}`;
  return `Due ${relative(t.dueAt)}`;
}

function toast(message, kind = 'ok') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast is-on toast--${kind}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = 'toast'), 3000);
}

const state = { user: null, agents: null };
const isAgent = () => Boolean(state.user) && state.user.role !== 'requester';
const go = (hash) => { if (location.hash !== hash) location.hash = hash; else render(); };

// ---------- Chrome (top bar) -------------------------------------------------------

function renderChrome() {
  const bar = document.getElementById('topbar');
  bar.hidden = !state.user;
  if (!state.user) return;
  const here = location.hash.split('?')[0];
  const link = (href, text) => h('a', { href, class: here.startsWith(href) ? 'is-active' : '', 'aria-current': here.startsWith(href) ? 'page' : false }, text);
  document.getElementById('nav').replaceChildren(...[
    link('#/tickets', isAgent() ? 'Queue' : 'My tickets'),
    link('#/new', 'New ticket'),
    isAgent() ? link('#/stats', 'Dashboard') : null,
  ].filter(Boolean));
  document.getElementById('user').replaceChildren(
    h('span', { class: 'user__name' }, state.user.name, h('small', {}, state.user.role === 'requester' ? state.user.department ?? 'Staff' : state.user.role === 'admin' ? 'IT admin' : 'IT agent')),
    h('button', { class: 'btn btn--ghost', onclick: logout }, 'Sign out'),
  );
}

async function logout() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  state.user = null;
  go('#/login');
}

// ---------- Views ------------------------------------------------------------------

const view = () => document.getElementById('view');

function loginView() {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const email = h('input', { id: 'email', type: 'email', autocomplete: 'username', required: true });
  const password = h('input', { id: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit' }, 'Sign in');

  const form = h('form', {
    class: 'card login', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      submit.disabled = true;
      try {
        state.user = await api('/auth/login', { method: 'POST', body: { email: email.value, password: password.value } });
        go('#/tickets');
      } catch (err) {
        error.textContent = err.message;
      } finally { submit.disabled = false; }
    },
  },
    h('h1', {}, 'Sign in to Helpdesk'),
    h('label', { for: 'email' }, 'Work email'), email,
    h('label', { for: 'password' }, 'Password'), password,
    error, submit,
  );

  const demo = (who, mail, desc) => h('button', {
    type: 'button', class: 'demo',
    onclick: () => { email.value = mail; password.value = 'helpdesk-demo'; form.requestSubmit(); },
  }, h('strong', {}, who), h('span', {}, desc));

  return h('div', { class: 'login-wrap' },
    form,
    h('section', { class: 'card demo-box' },
      h('h2', {}, 'Try the demo'),
      h('p', { class: 'muted' }, 'Demo accounts, all with the password helpdesk-demo:'),
      demo('Sipho Dlamini', 'sipho@example.com', 'IT agent: works the queue'),
      demo('Lerato Molefe', 'lerato@example.com', 'Finance staff: logs tickets'),
      demo('Naledi Khumalo', 'admin@example.com', 'IT admin: everything'),
    ),
  );
}

async function queueView(params) {
  const filter = params.get('f') ?? (isAgent() ? 'active' : 'all');
  const q = params.get('q') ?? '';
  const priority = params.get('priority') ?? '';
  const page = Number(params.get('page') ?? 1);

  const query = new URLSearchParams({ page, pageSize: 20 });
  if (filter === 'active') query.set('status', 'active');
  if (filter === 'mine') { query.set('status', 'active'); query.set('assignee', 'me'); }
  if (filter === 'unassigned') { query.set('status', 'active'); query.set('assignee', 'unassigned'); }
  if (filter === 'resolved') query.set('status', 'resolved');
  if (q) query.set('q', q);
  if (priority) query.set('priority', priority);

  const data = await api(`/tickets?${query}`);
  const link = (patch) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
    if (!('page' in patch)) p.delete('page');
    return `#/tickets?${p}`;
  };

  const filters = isAgent()
    ? [['active', 'All active'], ['mine', 'Assigned to me'], ['unassigned', 'Unassigned'], ['resolved', 'Resolved'], ['all', 'Everything']]
    : [['all', 'All my tickets'], ['active', 'Open'], ['resolved', 'Resolved']];

  const search = h('input', { type: 'search', placeholder: 'Search subject, text or #id', value: q, 'aria-label': 'Search tickets' });
  const prioritySelect = h('select', { 'aria-label': 'Priority', onchange: (e) => go(link({ priority: e.target.value })) },
    h('option', { value: '' }, 'Any priority'),
    ...['urgent', 'high', 'normal', 'low'].map((p) => h('option', { value: p, selected: p === priority }, label(p))));

  const rows = data.items.map((t) => h('tr', { class: `row--${t.sla}` },
    h('td', { class: 'id' }, `#${t.id}`),
    h('td', {},
      h('a', { href: `#/tickets/${t.id}`, class: 'subject' }, t.subject),
      h('small', {}, `${t.requester.name}${t.requester.department ? ` · ${t.requester.department}` : ''} · ${label(t.category)}`)),
    h('td', { 'data-label': 'Priority' }, pill('priority', t.priority)),
    h('td', { 'data-label': 'Status' }, pill('status', t.status)),
    isAgent() ? h('td', { class: t.assignee ? '' : 'muted', 'data-label': 'Assignee' }, t.assignee?.name ?? 'Unassigned') : null,
    h('td', { class: `sla sla--${t.sla}`, 'data-label': 'SLA' }, slaText(t)),
  ));

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return h('section', {},
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, isAgent() ? 'Ticket queue' : 'My tickets'), h('p', { class: 'muted' }, `${data.total} ticket${data.total === 1 ? '' : 's'}`)),
      h('a', { class: 'btn btn--primary', href: '#/new' }, '+ New ticket')),
    h('div', { class: 'toolbar' },
      h('nav', { class: 'tabs', 'aria-label': 'Filter' }, ...filters.map(([key, text]) =>
        h('a', { href: link({ f: key }), class: key === filter ? 'is-active' : '', 'aria-current': key === filter ? 'true' : false }, text))),
      h('form', { class: 'search', onsubmit: (e) => { e.preventDefault(); go(link({ q: search.value.trim() })); } }, search, prioritySelect),
    ),
    data.items.length === 0
      ? h('div', { class: 'card empty' }, h('h2', {}, 'No tickets here'), h('p', { class: 'muted' }, isAgent() ? 'Nothing matches these filters. Nice and quiet.' : 'When you log a ticket, it shows up here.'))
      : h('div', { class: 'card table-card' }, h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Ticket'), h('th', {}, 'Priority'), h('th', {}, 'Status'), isAgent() ? h('th', {}, 'Assignee') : null, h('th', {}, 'SLA'))),
          h('tbody', {}, rows))),
    pages > 1 ? h('nav', { class: 'pager', 'aria-label': 'Pages' },
      page > 1 ? h('a', { class: 'btn', href: link({ page: page - 1 }) }, '← Previous') : h('span'),
      h('span', { class: 'muted' }, `Page ${page} of ${pages}`),
      page < pages ? h('a', { class: 'btn', href: link({ page: page + 1 }) }, 'Next →') : h('span')) : null,
  );
}

function newTicketView() {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const subject = h('input', { id: 'subject', maxlength: 150, required: true, placeholder: 'e.g. Laptop won’t connect to Wi-Fi' });
  const category = h('select', { id: 'category' }, ...['hardware', 'software', 'network', 'access', 'other'].map((c) => h('option', { value: c }, label(c))));
  const priorities = isAgent() ? ['low', 'normal', 'high', 'urgent'] : ['low', 'normal', 'high'];
  const priority = h('select', { id: 'priority' }, ...priorities.map((p) => h('option', { value: p, selected: p === 'normal' }, label(p))));
  const description = h('textarea', { id: 'description', rows: 7, maxlength: 5000, required: true, placeholder: 'What happened? What were you trying to do? Any error messages?' });

  return h('section', { class: 'narrow' },
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Log a new ticket'), h('p', { class: 'muted' }, 'IT will pick it up according to priority.'))),
    h('form', {
      class: 'card form', novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        error.textContent = '';
        try {
          const t = await api('/tickets', { method: 'POST', body: { subject: subject.value, category: category.value, priority: priority.value, description: description.value } });
          toast(`Ticket #${t.id} logged`);
          go(`#/tickets/${t.id}`);
        } catch (err) { error.textContent = err.message; }
      },
    },
      h('label', { for: 'subject' }, 'Subject'), subject,
      h('div', { class: 'form-row' },
        h('div', {}, h('label', { for: 'category' }, 'Category'), category),
        h('div', {}, h('label', { for: 'priority' }, 'Priority'), priority)),
      isAgent() ? null : h('p', { class: 'hint' }, 'Low: whenever (3 days) · Normal: today (24 hours) · High: work is blocked (8 hours). For outages, phone IT.'),
      h('label', { for: 'description' }, 'Description'), description,
      error,
      h('div', { class: 'actions' }, h('button', { class: 'btn btn--primary', type: 'submit' }, 'Submit ticket'), h('a', { class: 'btn', href: '#/tickets' }, 'Cancel')),
    ),
  );
}

async function ticketView(id) {
  const [t, agents] = await Promise.all([
    api(`/tickets/${id}`),
    isAgent() ? (state.agents ??= api('/agents')) : null,
  ]);
  const agent = isAgent();

  // --- Conversation ---
  const thread = h('ol', { class: 'thread' },
    h('li', { class: 'msg msg--first' },
      h('div', { class: 'msg__head' }, h('strong', {}, t.requester.name), h('span', { class: 'muted' }, `opened ${fmtDate(t.createdAt)}`)),
      h('p', {}, t.description)),
    ...t.comments.map((c) => h('li', { class: `msg ${c.internal ? 'msg--internal' : c.author.isStaff ? 'msg--staff' : ''}` },
      h('div', { class: 'msg__head' },
        h('strong', {}, c.author.name),
        c.author.isStaff ? h('span', { class: 'tag' }, 'IT') : null,
        c.internal ? h('span', { class: 'tag tag--internal' }, 'Internal note') : null,
        h('span', { class: 'muted' }, fmtDate(c.createdAt))),
      h('p', {}, c.body))),
  );

  const body = h('textarea', { rows: 4, maxlength: 5000, 'aria-label': 'Reply', placeholder: agent ? 'Reply to the requester, or add an internal note…' : 'Add a reply…' });
  const internal = h('input', { type: 'checkbox', id: 'internal' });
  const replyError = h('p', { class: 'form-error', role: 'alert' });
  const reply = t.status === 'closed'
    ? h('p', { class: 'card muted' }, 'This ticket is closed. Log a new ticket if the problem comes back.')
    : h('form', {
      class: 'card reply',
      onsubmit: async (e) => {
        e.preventDefault();
        replyError.textContent = '';
        try {
          await api(`/tickets/${t.id}/comments`, { method: 'POST', body: { body: body.value, internal: internal.checked } });
          toast(internal.checked ? 'Internal note added' : 'Reply sent');
          render();
        } catch (err) { replyError.textContent = err.message; }
      },
    },
      body, replyError,
      h('div', { class: 'reply__bar' },
        agent ? h('label', { class: 'check', for: 'internal' }, internal, ' Internal note (only IT can see it)') : h('span', { class: 'muted' }, t.status === 'resolved' ? 'Replying will reopen this ticket.' : ''),
        h('button', { class: 'btn btn--primary', type: 'submit' }, 'Send')));

  // --- Side panel ---
  async function update(patch, message) {
    try {
      await api(`/tickets/${t.id}`, { method: 'PATCH', body: patch });
      toast(message);
      render();
    } catch (err) { toast(err.message, 'error'); render(); }
  }

  const field = (text, control) => h('div', { class: 'field' }, h('span', { class: 'field__label' }, text), control);
  const select = (options, value, onchange, aria) => h('select', { 'aria-label': aria, onchange: (e) => onchange(e.target.value) },
    ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));

  const side = h('aside', { class: 'side' },
    h('section', { class: 'card' },
      h('div', { class: `sla-box sla--${t.sla}` }, h('strong', {}, slaText(t)), h('span', {}, `Target: ${fmtDate(t.dueAt)}`)),
      agent
        ? [
          field('Status', select([[t.status, label(t.status)], ...t.allowedStatuses.map((s) => [s, label(s)])], t.status, (v) => update({ status: v }, `Status: ${label(v)}`), 'Status')),
          field('Priority', select(['urgent', 'high', 'normal', 'low'].map((p) => [p, label(p)]), t.priority, (v) => update({ priority: v }, `Priority: ${label(v)}`), 'Priority')),
          field('Assignee', h('div', { class: 'assign' },
            select([['', 'Unassigned'], ...agents.map((a) => [String(a.id), a.name])], t.assignee ? String(t.assignee.id) : '',
              (v) => update({ assigneeId: v ? Number(v) : null }, v ? 'Assigned' : 'Unassigned'), 'Assignee'),
            t.assignee?.id !== state.user.id ? h('button', { class: 'btn btn--small', onclick: () => update({ assigneeId: state.user.id }, 'Assigned to you') }, 'Take it') : null)),
          field('Category', select(['hardware', 'software', 'network', 'access', 'other'].map((c) => [c, label(c)]), t.category, (v) => update({ category: v }, 'Category updated'), 'Category')),
        ]
        : [
          field('Status', pill('status', t.status)),
          field('Priority', pill('priority', t.priority)),
          field('Handled by', h('span', {}, t.assignee?.name ?? 'Not assigned yet')),
          field('Category', h('span', {}, label(t.category))),
        ],
    ),
    h('section', { class: 'card details' },
      h('h2', {}, 'Details'),
      h('dl', {},
        h('dt', {}, 'Requester'), h('dd', {}, `${t.requester.name}${t.requester.department ? ` (${t.requester.department})` : ''}`),
        h('dt', {}, 'Opened'), h('dd', {}, fmtDate(t.createdAt)),
        h('dt', {}, 'First response'), h('dd', {}, t.firstResponseAt ? fmtDate(t.firstResponseAt) : 'Not yet'),
        t.resolvedAt ? [h('dt', {}, 'Resolved'), h('dd', {}, fmtDate(t.resolvedAt))] : null)),
    agent && t.events.length ? h('section', { class: 'card' },
      h('h2', {}, 'Activity'),
      h('ol', { class: 'events' }, ...t.events.map((e) => h('li', {},
        h('span', {}, h('strong', {}, e.by), ` changed ${e.field} `, e.from ? `from ${label(e.from)} ` : '', `to ${e.to ? label(e.to) : 'nobody'}`),
        h('small', { class: 'muted' }, fmtDate(e.at)))))) : null,
  );

  return h('section', {},
    h('div', { class: 'page-head' },
      h('div', {},
        h('p', { class: 'eyebrow' }, h('a', { href: '#/tickets' }, agent ? '← Queue' : '← My tickets'), ` · #${t.id}`),
        h('h1', {}, t.subject),
        h('p', { class: 'chips' }, pill('status', t.status), pill('priority', t.priority), h('span', { class: 'muted' }, label(t.category))))),
    h('div', { class: 'ticket' }, h('div', { class: 'conversation' }, h('div', { class: 'card' }, thread), reply), side),
  );
}

async function statsView() {
  const s = await api('/stats');
  const kpi = (value, text, kind = '') => h('div', { class: `kpi ${kind}` }, h('strong', {}, value ?? '–'), h('span', {}, text));
  const hrs = (v) => (v === null ? '–' : v < 1 ? `${Math.round(v * 60)} min` : `${v} h`);

  // Bar chart of tickets per day (SVG attributes, so it works under the strict CSP).
  const max = Math.max(1, ...s.createdPerDay.map((d) => d.count));
  const W = 1120, H = 200, gap = 6, bw = (W - gap * 13) / 14;
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H + 24}`, class: 'bars', role: 'img', 'aria-label': `Tickets logged per day over the last 14 days, peaking at ${max}` });
  s.createdPerDay.forEach((d, i) => {
    const bh = Math.max(2, (d.count / max) * (H - 20));
    const x = i * (bw + gap);
    const rect = svg('rect', { x, y: H - bh, width: bw, height: bh, rx: 4, class: d.count ? 'bar' : 'bar bar--zero' });
    rect.append(Object.assign(svg('title'), { textContent: `${d.date}: ${d.count}` }));
    chart.append(rect);
    if (d.count) chart.append(Object.assign(svg('text', { x: x + bw / 2, y: H - bh - 6, 'text-anchor': 'middle', class: 'bar-label' }), { textContent: d.count }));
    if (i % 2 === 1 || i === 13) chart.append(Object.assign(svg('text', { x: x + bw / 2, y: H + 18, 'text-anchor': 'middle', class: 'axis-label' }), { textContent: new Date(d.date).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }) }));
  });

  const list = (obj, kind) => h('ul', { class: 'breakdown' }, ...Object.entries(obj).map(([k, n]) => {
    const total = Math.max(1, ...Object.values(obj));
    const meter = h('meter', { min: 0, max: total, value: n, 'aria-label': `${label(k)}: ${n}` });
    return h('li', {}, h('span', {}, kind ? pill(kind, k) : label(k)), meter, h('strong', {}, n));
  }));

  return h('section', {},
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Dashboard'), h('p', { class: 'muted' }, 'Live queue health. Averages cover the last 30 days.'))),
    h('div', { class: 'kpis' },
      kpi(s.open, 'Open tickets'),
      kpi(s.unassigned, 'Unassigned', s.unassigned ? 'kpi--warn' : ''),
      kpi(s.breached, 'Past SLA', s.breached ? 'kpi--bad' : 'kpi--good'),
      kpi(hrs(s.avgFirstResponseHours), 'Avg first response'),
      kpi(hrs(s.avgResolutionHours), 'Avg time to resolve'),
      kpi(s.slaMetPercent === null ? '–' : `${s.slaMetPercent}%`, 'Resolved within SLA'),
    ),
    h('div', { class: 'grid' },
      h('section', { class: 'card wide' }, h('h2', {}, 'Tickets logged per day'), chart),
      h('section', { class: 'card' }, h('h2', {}, 'Open by priority'), list(s.byPriority, 'priority')),
      h('section', { class: 'card' }, h('h2', {}, 'New by category (30 days)'), list(s.byCategory)),
    ),
  );
}

// ---------- Router -----------------------------------------------------------------

async function render() {
  const [path, qs] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(qs ?? '');
  const root = view();

  if (!state.user && path !== '/login') {
    state.user = await api('/auth/me').catch(() => null);
    if (!state.user) return go('#/login');
  }
  renderChrome();

  try {
    let content;
    const ticket = path.match(/^\/tickets\/(\d+)$/);
    if (path === '/login') content = state.user ? (go('#/tickets'), null) : loginView();
    else if (ticket) content = await ticketView(ticket[1]);
    else if (path === '/new') content = newTicketView();
    else if (path === '/stats' && isAgent()) content = await statsView();
    else if (path === '/tickets') content = await queueView(params);
    else return go('#/tickets');
    if (content) {
      root.replaceChildren(content);
      document.title = `${root.querySelector('h1')?.textContent ?? 'Helpdesk'} · Helpdesk`;
    }
  } catch (err) {
    if (err.status === 401) return;
    root.replaceChildren(h('div', { class: 'card empty' }, h('h1', {}, err.status === 404 ? 'Not found' : 'Something went wrong'), h('p', {}, err.message), h('a', { class: 'btn', href: '#/tickets' }, 'Back to tickets')));
  }
}

window.addEventListener('hashchange', render);
render();
