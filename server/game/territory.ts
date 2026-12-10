import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ApiError } from '../db.js'
import { competitionState, durationSeconds } from '../competition.js'
import { getSettings } from '../settings.js'
import { mascots, type GameState, type StandingsState } from '../../shared/domain.js'
import { directions, income, move, newMatch, spawn, type MatchState } from '../../shared/territory.js'

// An order moves the team's head `steps` cells in one direction.
// The longest move one order may ask for; the board sends single steps.
const MAX_STEPS = 30
export const orderSchema = z.object({ dir: z.enum(Object.keys(directions) as [keyof typeof directions]), steps: z.number().int().min(1).max(MAX_STEPS).default(1) }).strict()
// The game's settings, saved in the admin panel.
const gameSettings = (db: DatabaseSync) => getSettings(db).game
export const totalTicks = (db: DatabaseSync) => Math.floor(durationSeconds(db) / gameSettings(db).tickSeconds)

export function initializeGame(db: DatabaseSync) {
  db.exec(`
    DROP TABLE IF EXISTS commons_teams; DROP TABLE IF EXISTS commons_match; DROP TABLE IF EXISTS commons_log;
    CREATE TABLE IF NOT EXISTS territory_teams (team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE, score INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS territory_match (id INTEGER PRIMARY KEY CHECK(id = 1), tick INTEGER NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS territory_log (id INTEGER PRIMARY KEY, tick INTEGER NOT NULL, record TEXT NOT NULL);
    INSERT OR IGNORE INTO territory_teams (team_id) SELECT id FROM teams;
  `)
}

// The board is one JSON row; scores live in `territory_teams` and Research in `teams`.
// A deleted team's land, trail, path and head disappear.
function load(db: DatabaseSync): MatchState | null {
  const row = db.prepare('SELECT state FROM territory_match').get()
  if (!row) return null
  const state = JSON.parse(String(row.state)) as MatchState, teams = new Set(db.prepare('SELECT id FROM teams').all().map(r => String(r.id)))
  state.paths ??= {} // boards saved before trails kept their order
  for (const team of Object.keys(state.heads)) if (!teams.has(team)) { delete state.heads[team]; delete state.paths[team] }
  state.owner = state.owner.map(o => o && teams.has(o) ? o : null); state.trail = state.trail.map(o => o && teams.has(o) ? o : null)
  return state
}
const save = (db: DatabaseSync, state: MatchState) => db.prepare('INSERT OR REPLACE INTO territory_match (id, tick, state) VALUES (1, ?, ?)').run(state.tick, JSON.stringify(state))
// Teams sorted by name, each with its own mascot (unique for up to 16 teams).
function roster(db: DatabaseSync) {
  return db.prepare('SELECT id, name, color FROM teams ORDER BY name COLLATE NOCASE, id').all().map((r, i) => ({ team: String(r.id), name: String(r.name), color: String(r.color), mascot: mascots[i % mascots.length]! }))
}

// A team joining or re-joining a running match receives the same starting Research.
function grantStartingResearch(db: DatabaseSync, teamId?: string) {
  const { startingResearch } = gameSettings(db)
  if (!startingResearch || competitionState(db).status !== 'running') return
  db.prepare(`UPDATE teams SET research = research + ?${teamId === undefined ? '' : ' WHERE id = ?'}`).run(startingResearch, ...(teamId === undefined ? [] : [teamId]))
}
// A team added mid-match gets a home on the board.
export function createTeamGame(db: DatabaseSync, teamId: string) {
  db.prepare('INSERT INTO territory_teams (team_id) VALUES (?)').run(teamId)
  const state = load(db)
  if (state) { spawn(state, teamId); save(db, state) }
  grantStartingResearch(db, teamId)
}
// The team loses its score and its land, and starts again with a fresh home.
export function resetTeamGame(db: DatabaseSync, teamId: string) {
  db.prepare('UPDATE territory_teams SET score = 0 WHERE team_id = ?').run(teamId)
  const state = load(db)
  if (state) { state.owner = state.owner.map(o => o === teamId ? null : o); spawn(state, teamId); save(db, state) }
  grantStartingResearch(db, teamId)
}
export function resetGame(db: DatabaseSync) {
  db.exec('DELETE FROM territory_match; DELETE FROM territory_log; UPDATE territory_teams SET score = 0;')
}
// Called in the same transaction that records the start time: a fresh board for every match.
export function startGame(db: DatabaseSync) {
  resetGame(db)
  const teams = db.prepare('SELECT id FROM teams ORDER BY name COLLATE NOCASE, id').all().map(r => String(r.id))
  save(db, newMatch(teams, gameSettings(db), Math.floor(Math.random() * 2 ** 31)))
  grantStartingResearch(db)
}

// How many ticks of a match started at `startedAt` are scheduled at or before `at`.
export const ticksDue = (db: DatabaseSync, startedAt: number, at: number) => Math.max(0, Math.min(totalTicks(db), Math.floor((at - startedAt) / (gameSettings(db).tickSeconds * 1000))))
// Plays the match up to tick `due` inside the caller's transaction. Land only changes
// hands through moves, which catch up first, so every tick in between pays the same.
export function playUntil(db: DatabaseSync, due: number) {
  const state = load(db)
  if (!state || state.tick >= due) return
  const add = db.prepare('UPDATE territory_teams SET score = score + ? WHERE team_id = ?')
  for (const [team, points] of income(state, gameSettings(db))) add.run(points * (due - state.tick), team)
  state.tick = due
  save(db, state)
}

// Steps one cell at a time, paying for each, and stops early at an edge, the team's own
// trail or the end of its Research; only a first step that fails is an error.
export function setOrder(db: DatabaseSync, teamId: string, order: z.infer<typeof orderSchema>) {
  const state = load(db)
  if (!state?.heads[teamId]) throw new ApiError(409, 'The game has not started.')
  let research = Number(db.prepare('SELECT research FROM teams WHERE id = ?').get(teamId)!.research), steps = 0, captured = 0
  const cut = new Set<string>()
  while (steps < order.steps) {
    const why = research < 1 ? 'No steps left. Answer questions to earn more.' : null
    const result = why ? { refused: why, captured: 0, cut: [] } : move(state, teamId, order.dir)
    if (result.refused) { if (!steps) throw new ApiError(409, result.refused); break }
    research -= 1; steps++; captured += result.captured; result.cut.forEach(t => cut.add(t))
  }
  db.prepare('UPDATE teams SET research = ? WHERE id = ?').run(research, teamId)
  save(db, state)
  db.prepare('INSERT INTO territory_log (tick, record) VALUES (?, ?)').run(state.tick, JSON.stringify({ tick: state.tick, team: teamId, dir: order.dir, steps, captured, cut: [...cut] }))
}

export function gameState(db: DatabaseSync, teamId: string): GameState {
  const state = load(db), { tickSeconds, tileValue } = gameSettings(db)
  const land = new Map<string, number>()
  for (const o of state?.owner ?? []) if (o) land.set(o, (land.get(o) ?? 0) + 1)
  const players = roster(db), order = new Map(players.map((p, i) => [p.team, i])), index = (team: string | null) => team ? order.get(team) ?? -1 : -1
  // Captures and cuts, newest last, for everyone's announcements.
  const events = db.prepare(`SELECT id, record FROM territory_log WHERE json_extract(record, '$.captured') > 0 OR json_array_length(record, '$.cut') > 0 ORDER BY id DESC LIMIT 8`).all()
    .map(r => { const e = JSON.parse(String(r.record)); return { id: Number(r.id), team: String(e.team), captured: Number(e.captured), cut: e.cut as string[] } }).reverse()
  return {
    rules: { tickSeconds, tileValue },
    clock: { tick: state?.tick ?? 0, total: totalTicks(db) },
    board: state && { width: state.width, height: state.height, owner: state.owner.map(index), trail: state.trail.map(index), heads: state.heads, paths: state.paths },
    players: players.map(p => ({ ...p, land: land.get(p.team) ?? 0 })),
    events,
    own: { score: teamScore(db, teamId).score, land: land.get(teamId) ?? 0 },
  }
}
export function liveScores(db: DatabaseSync): StandingsState['teams'] {
  return db.prepare('SELECT t.id, t.name, t.color, s.score FROM teams t JOIN territory_teams s ON s.team_id = t.id ORDER BY s.score DESC, t.name COLLATE NOCASE, t.id').all() as unknown as StandingsState['teams']
}
export function teamScore(db: DatabaseSync, teamId: string) {
  const score = Number(db.prepare('SELECT score FROM territory_teams WHERE team_id = ?').get(teamId)?.score ?? 0)
  const land = load(db)?.owner.filter(o => o === teamId).length ?? 0
  return { score, land }
}
// The match as played: settings, the board and every move.
export function matchHistory(db: DatabaseSync) {
  const moves = db.prepare('SELECT record FROM territory_log ORDER BY id').all().map(r => JSON.parse(String(r.record)))
  return { settings: getSettings(db), totalTicks: totalTicks(db), board: load(db), moves }
}
