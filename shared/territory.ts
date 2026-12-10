// Land Grab: grid paper.io. Pure, deterministic rules shared by the server (authority)
// and the client (to show a move before the server answers). No database, HTTP or UI code.
import type { Tile } from './domain.js'
export interface TerritoryConfig {
  tickSeconds: number; tilesPerTeam: number; tileValue: number; startingResearch: number
}
export const directions = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const
export type Direction = keyof typeof directions
// Row-major cells: `owner` is whose land a cell is, `trail` whose trail runs across it.
// `paths`: each trail in order, starting with the land cell it left from, for drawing it as one ribbon.
// `spawns` counts respawns, so each one draws fresh but reproducible randomness from the seed.
export interface Board { width: number; height: number; owner: (string | null)[]; trail: (string | null)[]; heads: Record<string, Tile>; paths: Record<string, number[]> }
export interface MatchState extends Board { seed: number; tick: number; spawns: number }
// `captured`: cells gained by closing a loop. `cut`: teams whose trail this move cut.
export interface MoveResult { refused?: string; captured: number; cut: string[] }

// Deterministic randomness: the same seed always gives the same board.
export function rng(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export function newMatch(teams: string[], config: TerritoryConfig, seed: number): MatchState {
  const area = Math.max(360, teams.length * config.tilesPerTeam), width = clamp(Math.round(Math.sqrt(area * 1.5)), 22, 48), height = clamp(Math.ceil(area / width), 15, 32)
  const state: MatchState = { seed, tick: 0, spawns: 0, width, height, owner: Array(width * height).fill(null), trail: Array(width * height).fill(null), heads: {}, paths: {} }
  for (const team of teams) spawn(state, team)
  return state
}
// A 3 × 3 home block on empty cells, as far from other teams as the board allows, with the head in its middle.
export function spawn(state: Board & { seed: number; spawns: number }, team: string) {
  const random = rng(state.seed + ++state.spawns * 7919), others = Object.entries(state.heads).filter(([t]) => t !== team).map(([, h]) => h)
  const { width: w, height: h } = state, empty = (x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const i = (y + dy) * w + x + dx, o = state.owner[i]
      if ((o && o !== team) || (state.trail[i] && state.trail[i] !== team) || others.some(p => p.x === x + dx && p.y === y + dy)) return false
    }
    return true
  }
  const centres: Tile[] = []
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (empty(x, y)) centres.push({ x, y })
  // shortcut: a board too crowded for an empty 3 × 3 block falls back to any spot, overwriting rivals; grow the board if that ever matters.
  const pick = () => centres.length ? centres[Math.floor(random() * centres.length)]! : { x: 1 + Math.floor(random() * (w - 2)), y: 1 + Math.floor(random() * (h - 2)) }
  let best: Tile = { x: 1, y: 1 }, room = -1
  for (let i = 0; i < 60; i++) {
    const at = pick()
    const gap = Math.min(99, ...others.map(o => Math.max(Math.abs(o.x - at.x), Math.abs(o.y - at.y))))
    if (gap > room) { best = at; room = gap }
  }
  clearTrail(state, team)
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) state.owner[(best.y + dy) * w + best.x + dx] = team
  state.heads[team] = best
}
const clearTrail = (state: Board, team: string) => { state.trail.forEach((t, i) => { if (t === team) state.trail[i] = null }); delete state.paths[team] }
// A cut team loses its trail and goes back to its nearest land (or a new home if it has none).
function sendHome(state: MatchState, team: string) {
  clearTrail(state, team)
  const head = state.heads[team]!
  const taken = new Set(Object.entries(state.heads).filter(([t]) => t !== team).map(([, h]) => h.y * state.width + h.x))
  let best = -1, gap = Infinity
  state.owner.forEach((o, i) => { const d = Math.abs(i % state.width - head.x) + Math.abs(Math.floor(i / state.width) - head.y); if (o === team && !taken.has(i) && d < gap) { best = i; gap = d } })
  if (best < 0) spawn(state, team)
  else state.heads[team] = { x: best % state.width, y: Math.floor(best / state.width) }
}
// Closing a loop: the trail becomes land, then so does every cell the team's land now encloses
// (cells the board edge cannot reach without crossing it). Returns the cells gained.
function close(state: MatchState, team: string, cut: string[]): number {
  let gained = 0
  state.trail.forEach((t, i) => { if (t === team) { state.trail[i] = null; state.owner[i] = team; gained++ } })
  delete state.paths[team]
  const { width: w, height: h } = state, open = new Uint8Array(w * h), queue: number[] = []
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w)
    if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && state.owner[i] !== team) { open[i] = 1; queue.push(i) }
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!, x = i % w, y = Math.floor(i / w)
    for (const [dx, dy] of Object.values(directions)) {
      const nx = x + dx, ny = y + dy, n = ny * w + nx
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && !open[n] && state.owner[n] !== team) { open[n] = 1; queue.push(n) }
    }
  }
  for (let i = 0; i < w * h; i++) {
    if (open[i] || state.owner[i] === team) continue
    const crossed = state.trail[i]
    if (crossed && crossed !== team && !cut.includes(crossed)) cut.push(crossed)
    state.owner[i] = team; gained++
  }
  for (const victim of cut) sendHome(state, victim)
  // A team whose last land was taken starts again with a fresh home; one whose head was
  // enclosed (now standing on land that is not its own) goes back to its nearest land.
  for (const [other, at] of Object.entries(state.heads)) {
    if (!state.owner.includes(other)) spawn(state, other)
    else if (state.owner[at.y * w + at.x] !== other && state.trail[at.y * w + at.x] !== other) sendHome(state, other)
  }
  return gained
}
// One step of `team`'s head. Leaving your land draws a trail; stepping back onto it closes the
// loop. Stepping on a rival's trail cuts it. Your own trail, and a rival's head standing on its
// own land, cannot be stepped on.
export function move(state: MatchState, team: string, dir: Direction): MoveResult {
  const head = state.heads[team]
  if (!head) return { refused: 'The game has not started.', captured: 0, cut: [] }
  const [dx, dy] = directions[dir], x = head.x + dx, y = head.y + dy, i = y * state.width + x
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return { refused: 'That is the edge of the board.', captured: 0, cut: [] }
  if (state.trail[i] === team) return { refused: 'You cannot cross your own trail.', captured: 0, cut: [] }
  // A rival head on its own trail is cut below; one anywhere else blocks the cell.
  if (Object.entries(state.heads).some(([t, h]) => t !== team && h.x === x && h.y === y && state.trail[i] !== t)) return { refused: 'Another team is standing there.', captured: 0, cut: [] }
  const cut: string[] = [], victim = state.trail[i]
  if (victim) { cut.push(victim); clearTrail(state, victim) }
  state.heads[team] = { x, y }
  let captured = 0
  if (state.owner[i] !== team) {
    state.trail[i] = team
    state.paths[team] = [...state.paths[team] ?? [head.y * state.width + head.x], i]
  }
  else if (state.trail.includes(team)) captured = close(state, team, cut)
  if (victim && !captured) sendHome(state, victim)
  return { captured, cut }
}
// Points each team earns per tick: one per cell of land.
export function income(state: Board, config: TerritoryConfig): Map<string, number> {
  const pay = new Map<string, number>()
  for (const o of state.owner) if (o) pay.set(o, (pay.get(o) ?? 0) + config.tileValue)
  return pay
}
