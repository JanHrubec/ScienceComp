import { subjects } from '../shared/domain.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS teams (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, age TEXT NOT NULL, code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      research REAL NOT NULL DEFAULT 0, earned REAL NOT NULL DEFAULT 0,
      skips_used INTEGER NOT NULL DEFAULT 0 CHECK(skips_used >= 0), color TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS progress (
      team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, subject TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(team_id, subject)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, team_id TEXT REFERENCES teams(id) ON DELETE CASCADE,
      role TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  // Databases made before the skip limit became a setting capped skips at 5 in the table itself:
  // rebuild the table without that cap, keeping every row (and so every team id).
  const teamsSql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'teams'").get()?.sql ?? '')
  if (teamsSql.includes('BETWEEN 0 AND')) {
    db.exec('PRAGMA foreign_keys = OFF')
    try {
      transaction(db, () => db.exec(`
        CREATE TABLE teams_new (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, age TEXT NOT NULL, code TEXT NOT NULL UNIQUE COLLATE NOCASE,
          research REAL NOT NULL DEFAULT 0, earned REAL NOT NULL DEFAULT 0,
          skips_used INTEGER NOT NULL DEFAULT 0 CHECK(skips_used >= 0), color TEXT NOT NULL
        );
        INSERT INTO teams_new SELECT id, name, age, code, research, earned, skips_used, color FROM teams;
        DROP TABLE teams;
        ALTER TABLE teams_new RENAME TO teams;
      `))
    } finally { db.exec('PRAGMA foreign_keys = ON') }
  }
  // Teams created before a subject was added start it from its first question.
  for (const subject of subjects) db.prepare('INSERT OR IGNORE INTO progress (team_id, subject, completed, attempts) SELECT id, ?, 0, 0 FROM teams').run(subject)
  return db
}
export function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try { const value = action(); db.exec('COMMIT'); return value } catch (error) { db.exec('ROLLBACK'); throw error }
}
export class ApiError extends Error { constructor(public status: number, message: string) { super(message) } }
