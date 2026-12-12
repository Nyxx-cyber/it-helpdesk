import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const schema = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');

/**
 * Opens (or creates) the database and applies the schema.
 * Uses Node's built-in SQLite (node:sqlite), so there's no native package to compile on install.
 * Pass ':memory:' for a throwaway database, which is what the tests do.
 */
export function openDatabase(file = 'helpdesk.db') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');  // readers don't block the writer
  db.exec('PRAGMA foreign_keys = ON');   // SQLite leaves these off by default
  db.exec(schema);
  return db;
}

/** Runs fn inside a transaction: all of its writes happen, or none do. */
export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
