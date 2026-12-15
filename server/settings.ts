// Every value an organiser may change, with the event's defaults. The admin panel edits them;
// they are saved in the `config` table and apply from the next start (they can be changed only
// while the competition is waiting, so a running round never changes under the teams).
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { subjects, type Settings } from '../shared/domain.js'

export const defaultSettings: Settings = {
  durationMinutes: 60,
  freezeMinutes: 5, // the leaderboard freezes this long before the end
  skipLimit: 5, // skips per team, across all subjects
  game: {
    tickSeconds: 3, // every tick, heads walk one cell
    landPointsPerMinute: 0.5, // points each cell of land pays its owner a minute; a step earned by answering is 1 point
    tilesPerTeam: 90, // board area per team (at least 360 cells; 22–48 wide, 15–32 tall)
    startingResearch: 10, // steps every team gets at the start
  },
  // Leave a subject's URL empty to hide its Booklet link.
  booklets: {
    'physics': 'https://www.cygnusinternational.org/uploads/pdf/hbm6rSO9t5tdwQpUdwHjIbBjwTzUagQ3YB2ftRf3.pdf',
    'biology': 'https://practical-science.com/wp-content/uploads/2026/06/Biology-Databook-V1-2026.pdf',
    'chemistry': 'https://www.ibchem.com/root_pdf/DataBook2025.pdf',
    'computer-science': '',
    'ess': '',
    'math': '',
  },
}

const whole = (min: number, max: number) => z.number().int().min(min).max(max)
// Only web links: a `javascript:` URL would run in every team's page.
const link = z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Booklet links must start with http:// or https://.' }).max(500)])
export const settingsSchema = z.object({
  durationMinutes: whole(5, 300),
  freezeMinutes: whole(0, 60),
  skipLimit: whole(0, 50),
  // Not strict: values saved by an earlier version (`tileValue`) are dropped, not refused.
  game: z.object({ tickSeconds: whole(1, 60), landPointsPerMinute: z.number().min(0.1).max(100), tilesPerTeam: whole(20, 400), startingResearch: whole(0, 1000) }),
  booklets: z.object(Object.fromEntries(subjects.map(s => [s, link])) as Record<typeof subjects[number], typeof link>).strict(),
}).strict().refine(s => s.freezeMinutes < s.durationMinutes, { message: 'The freeze must be shorter than the round.', path: ['freezeMinutes'] })

const KEY = 'settings', cache = new WeakMap<DatabaseSync, Settings>()
// Saved values over the defaults, so settings added later start at their default.
export function getSettings(db: DatabaseSync): Settings {
  const known = cache.get(db)
  if (known) return known
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(KEY)
  let saved: Partial<Settings> = {}
  try { saved = row ? JSON.parse(String(row.value)) : {} } catch { /* A damaged row falls back to the defaults. */ }
  const settings = { ...defaultSettings, ...saved, game: { ...defaultSettings.game, ...saved.game }, booklets: { ...defaultSettings.booklets, ...saved.booklets } }
  cache.set(db, settings)
  return settings
}
export function saveSettings(db: DatabaseSync, settings: Settings) {
  db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(KEY, JSON.stringify(settings))
  cache.set(db, settings)
}
