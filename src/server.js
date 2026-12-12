import { createApp } from './app.js';
import { openDatabase } from './db.js';
import { DEMO_PASSWORD, seed } from './seed.js';

const port = Number(process.env.PORT ?? 3000);
const db = openDatabase(process.env.DB_FILE ?? 'helpdesk.db');

if (process.env.SEED_DEMO !== 'false' && seed(db)) {
  console.log(`Demo data added. Sign in as sipho@example.com (IT agent) or lerato@example.com (staff), password "${DEMO_PASSWORD}".`);
}

const app = createApp({ db, secureCookies: process.env.NODE_ENV === 'production' });
app.listen(port, () => console.log(`Helpdesk running at http://localhost:${port}`));
