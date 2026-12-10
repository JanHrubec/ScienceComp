import type { DatabaseSync } from 'node:sqlite'
import { type CompetitionState } from '../shared/domain.js'
import { ApiError } from './db.js'
import { getSettings } from './settings.js'
// The round's length, from the saved settings.
export const durationSeconds = (db: DatabaseSync) => getSettings(db).durationMinutes * 60

export function competitionState(db: DatabaseSync, now = Date.now()): CompetitionState {
  const settings = Object.fromEntries(db.prepare('SELECT key, value FROM config').all().map(row => [String(row.key), String(row.value)]))
  const startedAt = settings.started_at ? Number(settings.started_at) : null
  const { booklets, skipLimit } = getSettings(db), duration = durationSeconds(db)
  const endsAt = startedAt === null ? null : startedAt + duration * 1000
  return {
    startedAt, endsAt, durationSeconds: duration, serverNow: now,
    status: startedAt === null ? 'waiting' : now >= endsAt! ? 'finished' : 'running',
    booklets, skipLimit,
  }
}
export function requireRunning(db: DatabaseSync, now = Date.now()) {
  const state = competitionState(db, now)
  if (state.status !== 'running') throw new ApiError(409, state.status === 'waiting' ? 'Waiting for the admin to start.' : 'Time is up.')
}
export function startCompetition(db: DatabaseSync): CompetitionState {
  if (competitionState(db).status !== 'waiting') throw new ApiError(409, 'The competition has already started. Reset it before starting again.')
  db.prepare("INSERT INTO config (key, value) VALUES ('started_at', ?)").run(String(Date.now()))
  return competitionState(db)
}
