import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ApiError } from '../db.js'
import { competitionState, durationSeconds } from '../competition.js'
import { getSettings } from '../settings.js'
import { mascots, type GameState, type StandingsState } from '../../shared/domain.js'
import { boardEnd, income, newMatch, planRoute, spawn, walk, type MatchState } from '../../shared/territory.js'

// An order extends the team's route to a cell, or clears it.
const cell = z.number().int().min(0)
export const orderSchema = z.union([z.object({ to: z.object({ x: cell, y: cell }).strict() }).strict(), z.object({ stop: z.literal(true) }).strict()])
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

const teamIds = (db: DatabaseSync) => db.prepare('SELECT id FROM teams ORDER BY name COLLATE NOCASE, id').all().map(r => String(r.id))
// The board is one JSON row; scores live in `territory_teams` and Research in `teams`.
// A deleted team's land, trail, path and head disappear.
function load(db: DatabaseSync): MatchState | null {
  const row = db.prepare('SELECT state FROM territory_match').get()
  if (!row) return null
  const state = JSON.parse(String(row.state)) as MatchState, teams = new Set(db.prepare('SELECT id FROM teams').all().map(r => String(r.id)))
  state.paths ??= {}; state.routes ??= {} // boards saved before trails kept their order, and before routes
  for (const team of Object.keys(state.heads)) if (!teams.has(team)) { delete state.heads[team]; delete state.paths[team]; delete state.routes[team] }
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
  save(db, newMatch(teamIds(db), gameSettings(db), Math.floor(Math.random() * 2 ** 31)))
  grantStartingResearch(db)
}

// How many ticks of a match started at `startedAt` are scheduled at or before `at`.
export const ticksDue = (db: DatabaseSync, startedAt: number, at: number) => Math.max(0, Math.min(totalTicks(db), Math.floor((at - startedAt) / (gameSettings(db).tickSeconds * 1000))))
// Plays the match up to tick `due` inside the caller's transaction. Each tick land pays, then every
// head with a route walks one cell for one Research. Routes, Research and the roster change only in
// requests that catch up first, so the outcome is the same however late this runs. When a board's
// time is up, a fresh one replaces it; scores and Research carry over.
export function playUntil(db: DatabaseSync, due: number) {
  let state = load(db)
  if (!state || state.tick >= due) return
  const total = totalTicks(db), config = gameSettings(db), points = new Map<string, number>()
  const before = new Map(db.prepare('SELECT id, research FROM teams').all().map(r => [String(r.id), Number(r.research)])), steps = new Map(before)
  const log = db.prepare('INSERT INTO territory_log (tick, record) VALUES (?, ?)')
  while (state.tick < due) {
    // With nobody walking, land stays as it is: pay for all the ticks at once.
    const board: MatchState = state, walking = Object.keys(board.routes).some(team => (steps.get(team) ?? 0) >= 1)
    const end = boardEnd(board.tick, total), until = walking ? board.tick + 1 : Math.min(due, end)
    for (const [team, pay] of income(board)) points.set(team, (points.get(team) ?? 0) + pay * (until - board.tick))
    board.tick = until
    if (walking) for (const { team, dir, captured, cut } of walk(board, steps)) log.run(until, JSON.stringify({ tick: until, team, dir, captured, cut }))
    if (until === end && end < total) state = { ...newMatch(teamIds(db), config, board.seed + 1), tick: until }
  }
  const score = db.prepare('UPDATE territory_teams SET score = score + ? WHERE team_id = ?'), pay = db.prepare('UPDATE teams SET research = ? WHERE id = ?')
  for (const [team, won] of points) score.run(won, team)
  for (const [team, left] of steps) if (left !== before.get(team)) pay.run(left, team)
  save(db, state)
}

export function setOrder(db: DatabaseSync, teamId: string, order: z.infer<typeof orderSchema>) {
  const state = load(db)
  if (!state?.heads[teamId]) throw new ApiError(409, 'The game has not started.')
  if ('stop' in order) delete state.routes[teamId]
  else {
    const refused = order.to.x >= state.width || order.to.y >= state.height ? 'That is the edge of the board.' : planRoute(state, teamId, order.to)
    if (refused) throw new ApiError(409, refused)
  }
  save(db, state)
}

export function gameState(db: DatabaseSync, teamId: string): GameState {
  const state = load(db), { tickSeconds, landPointsPerMinute } = gameSettings(db)
  const land = new Map<string, number>()
  for (const o of state?.owner ?? []) if (o) land.set(o, (land.get(o) ?? 0) + 1)
  const players = roster(db), order = new Map(players.map((p, i) => [p.team, i])), index = (team: string | null) => team ? order.get(team) ?? -1 : -1
  // Captures and cuts, newest last, for everyone's announcements.
  const events = db.prepare(`SELECT id, record FROM territory_log WHERE json_extract(record, '$.captured') > 0 OR json_array_length(record, '$.cut') > 0 ORDER BY id DESC LIMIT 8`).all()
    .map(r => { const e = JSON.parse(String(r.record)); return { id: Number(r.id), team: String(e.team), captured: Number(e.captured), cut: e.cut as string[] } }).reverse()
  return {
    rules: { tickSeconds, landPointsPerMinute },
    clock: { tick: state?.tick ?? 0, total: totalTicks(db) },
    board: state && { width: state.width, height: state.height, owner: state.owner.map(index), trail: state.trail.map(index), heads: state.heads, paths: state.paths },
    players: players.map(p => ({ ...p, land: land.get(p.team) ?? 0 })),
    events,
    own: { score: teamScore(db, teamId).score, land: land.get(teamId) ?? 0, route: state?.routes[teamId] ?? [] },
  }
}
// A team's score: the net Research its answers earned, plus what its land paid. `territory_teams.score`
// counts cells × ticks, a whole number, so nothing is lost to rounding on the way.
export function liveScores(db: DatabaseSync): StandingsState['teams'] {
  const { tickSeconds, landPointsPerMinute } = gameSettings(db)
  return db.prepare('SELECT t.id, t.name, t.color, t.earned + s.score * ? / 60.0 AS points FROM teams t JOIN territory_teams s ON s.team_id = t.id ORDER BY points DESC, t.name COLLATE NOCASE, t.id').all(tickSeconds * landPointsPerMinute)
    .map(r => ({ id: String(r.id), name: String(r.name), color: String(r.color), score: Math.floor(Number(r.points)) }))
}
export function teamScore(db: DatabaseSync, teamId: string) {
  const score = liveScores(db).find(t => t.id === teamId)?.score ?? 0
  const land = load(db)?.owner.filter(o => o === teamId).length ?? 0
  return { score, land }
}
// The match as played: settings, the board and every move.
export function matchHistory(db: DatabaseSync) {
  const moves = db.prepare('SELECT record FROM territory_log ORDER BY id').all().map(r => JSON.parse(String(r.record)))
  return { settings: getSettings(db), totalTicks: totalTicks(db), board: load(db), moves }
}
