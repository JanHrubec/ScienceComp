// Land Grab: slow grid paper.io. Teams plan routes; every tick each head walks one cell of its
// route. Pure, deterministic rules played by the server. No database, HTTP or UI code.
import type { Tile } from './domain.js'
export interface TerritoryConfig {
  tickSeconds: number; tilesPerTeam: number; startingResearch: number
}
// Everyone is warned once a rival's trail is longer than this, while there is still time to cut it.
export const LONG_TRAIL = 30
// The match is split evenly over this many boards: each starts empty, and scores and steps carry over.
export const BOARDS = 3
export const boardAt = (tick: number, total: number) => Math.min(BOARDS - 1, Math.floor(tick * BOARDS / total))
// The tick at which the board in play at `tick` ends.
export const boardEnd = (tick: number, total: number) => Math.ceil((boardAt(tick, total) + 1) * total / BOARDS)
// Longest route a team can plan.
const MAX_ROUTE = 500
export const directions = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const
export type Direction = keyof typeof directions
// Row-major cells: `owner` is whose land a cell is, `trail` whose trail runs across it.
// `paths`: each trail in order, starting with the land cell it left from, for drawing it as one ribbon.
// `spawns` counts respawns, so each one draws fresh but reproducible randomness from the seed.
export interface Board { width: number; height: number; owner: (string | null)[]; trail: (string | null)[]; heads: Record<string, Tile>; paths: Record<string, number[]> }
// `routes`: the cells each team's head will walk next, in order.
export interface MatchState extends Board { seed: number; tick: number; spawns: number; routes: Record<string, number[]> }
// `captured`: cells gained by closing a loop. `cut`: teams whose trail this move cut.
export interface MoveResult { refused?: string; captured: number; cut: string[] }

// Deterministic randomness: the same seed always gives the same board.
export function rng(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export function newMatch(teams: string[], config: TerritoryConfig, seed: number): MatchState {
  const area = Math.max(360, teams.length * config.tilesPerTeam), width = clamp(Math.round(Math.sqrt(area * 1.5)), 22, 48), height = clamp(Math.ceil(area / width), 15, 32)
  const state: MatchState = { seed, tick: 0, spawns: 0, width, height, owner: Array(width * height).fill(null), trail: Array(width * height).fill(null), heads: {}, paths: {}, routes: {} }
  for (const team of teams) spawn(state, team)
  return state
}
// A 3 × 3 home block on empty cells, as far from other teams as the board allows, with the head in its middle.
export function spawn(state: MatchState, team: string) {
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
// The route goes with the trail: both are lost only when the head is moved somewhere else.
const clearTrail = (state: MatchState, team: string) => { state.trail.forEach((t, i) => { if (t === team) state.trail[i] = null }); delete state.paths[team]; delete state.routes[team] }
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
// The areas not owned by `team`, each a connected group of cells: `area` by cell (-1 on its land),
// and for each area its size and whether it reaches the board edge.
function areasAround(state: Board, team: string) {
  const { width: w, height: h } = state, area = new Int32Array(w * h).fill(-1), areas: { size: number; edge: boolean }[] = []
  for (let start = 0; start < w * h; start++) {
    if (area[start] !== -1 || state.owner[start] === team) continue
    const found = { size: 0, edge: false }, queue = [start]
    area[start] = areas.length
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q]!, x = i % w, y = Math.floor(i / w)
      found.size++
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) found.edge = true
      for (const [dx, dy] of Object.values(directions)) {
        const nx = x + dx, ny = y + dy, n = ny * w + nx
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && area[n] === -1 && state.owner[n] !== team) { area[n] = areas.length; queue.push(n) }
      }
    }
    areas.push(found)
  }
  return { area, areas }
}
// Closing a loop: the trail becomes land, then so does everything the loop encloses: the areas it
// cut off from the board edge. An area that was already surrounded keeps its biggest part, so a team
// living inside a rival's land is taken only by a loop around it, not by any two steps back home.
// Returns the cells gained.
function close(state: MatchState, team: string, cut: string[]): number {
  let gained = 0
  const before = areasAround(state, team)
  state.trail.forEach((t, i) => { if (t === team) { state.trail[i] = null; state.owner[i] = team; gained++ } })
  delete state.paths[team]
  const w = state.width, { area, areas } = areasAround(state, team), biggest = new Map<number, number>()
  area.forEach((n, i) => { if (n >= 0) { const old = before.area[i]!, best = biggest.get(old); if (best === undefined || areas[n]!.size > areas[best]!.size) biggest.set(old, n) } })
  for (let i = 0; i < area.length; i++) {
    const n = area[i]!, old = before.area[i]!
    if (n < 0 || (before.areas[old]!.edge ? areas[n]!.edge : biggest.get(old) === n)) continue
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
const boxedIn = (state: Board, x: number, y: number, blocked: (cell: number) => boolean) => Object.values(directions).every(([dx, dy]) => {
  const nx = x + dx, ny = y + dy
  return nx < 0 || ny < 0 || nx >= state.width || ny >= state.height || blocked(ny * state.width + nx)
})
// One step of `team`'s head. Leaving your land draws a trail; stepping back onto it closes the
// loop. Stepping on a rival's trail cuts it. Your own trail cannot be stepped on; heads pass each
// other freely. A team that has boxed itself in with its own trail, or has lost all its
// land while out, could never close a loop: its trail snaps and its head goes home.
export function move(state: MatchState, team: string, dir: Direction): MoveResult {
  const head = state.heads[team]
  if (!head) return { refused: 'The game has not started.', captured: 0, cut: [] }
  const [dx, dy] = directions[dir], x = head.x + dx, y = head.y + dy, i = y * state.width + x
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return { refused: 'That is the edge of the board.', captured: 0, cut: [] }
  if (state.trail[i] === team) return { refused: 'You cannot cross your own trail.', captured: 0, cut: [] }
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
  if (state.trail[i] === team && (boxedIn(state, x, y, n => state.trail[n] === team) || !state.owner.includes(team))) sendHome(state, team)
  return { captured, cut }
}
// Rivals whose trail is long, or runs over `team`'s land.
export const threatsTo = (board: Board, team: string) => Object.entries(board.paths).filter(([t, path]) => t !== team && (path.length > LONG_TRAIL || path.slice(1).some(i => board.owner[i] === team))).map(([t]) => t)
// Adds the way to `to` to a team's route: straight, or with one corner. Refused if it would cross
// the team's own trail (as it will be by then) or end boxed in by it.
export function planRoute(state: MatchState, team: string, to: Tile): string | null {
  const w = state.width, route = state.routes[team] ?? [], head = state.heads[team]!, from = route.at(-1) ?? head.y * w + head.x
  const x0 = from % w, y0 = Math.floor(from / w), dx = Math.sign(to.x - x0), dy = Math.sign(to.y - y0)
  const across = (y: number) => Array.from({ length: Math.abs(to.x - x0) }, (_, k) => y * w + x0 + dx * (k + 1))
  const down = (x: number) => Array.from({ length: Math.abs(to.y - y0) }, (_, k) => (y0 + dy * (k + 1)) * w + x)
  const ways = [[...across(y0), ...down(to.x)], [...down(x0), ...across(to.y)]]
  if (Math.abs(to.y - y0) > Math.abs(to.x - x0)) ways.reverse()
  const walkable = (cells: number[]) => {
    const trail = new Set(state.trail.flatMap((t, i) => t === team ? [i] : []))
    for (const i of cells) {
      if (state.owner[i] === team) trail.clear()
      else if (trail.has(i)) return false
      else trail.add(i)
    }
    return !trail.size || !boxedIn(state, to.x, to.y, i => trail.has(i))
  }
  const plan = ways.map(way => [...route, ...way]).find(walkable)
  if (!plan) return 'You cannot cross your own trail.'
  if (plan.length > MAX_ROUTE) return 'That route is too long.'
  state.routes[team] = plan
  return null
}
// One tick of walking: every head with a route and a step to pay for it moves one cell. Teams take
// turns at going first. `steps` is what each team can spend, and is charged here.
export function walk(state: MatchState, steps: Map<string, number>): ({ team: string; dir: Direction } & MoveResult)[] {
  const teams = Object.keys(state.heads), moves = []
  for (let k = 0; k < teams.length; k++) {
    const team = teams[(k + state.tick) % teams.length]!, next = state.routes[team]?.[0], left = steps.get(team) ?? 0
    if (next === undefined || left < 1) continue
    const head = state.heads[team]!, x = next % state.width - head.x, y = Math.floor(next / state.width) - head.y
    const dir = (Object.keys(directions) as Direction[]).find(d => directions[d][0] === x && directions[d][1] === y)
    const result = dir && move(state, team, dir)
    // Land lost on the way can turn a good route into one that crosses its own trail.
    if (!result || result.refused) { delete state.routes[team]; continue }
    steps.set(team, left - 1)
    state.routes[team]?.shift()
    if (!state.routes[team]?.length) delete state.routes[team]
    moves.push({ team, dir, ...result })
  }
  return moves
}
// How many cells of land each team holds, which is what every tick adds to its `territory_teams.score`.
export function income(state: Board): Map<string, number> {
  const pay = new Map<string, number>()
  for (const o of state.owner) if (o) pay.set(o, (pay.get(o) ?? 0) + 1)
  return pay
}
