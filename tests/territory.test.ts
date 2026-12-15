import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boardAt, boardEnd, move, newMatch, planRoute, threatsTo, walk, type MatchState } from '../shared/territory.js'
import { defaultSettings } from '../server/settings.js'
import { openDatabase } from '../server/db.js'
import { gameState, initializeGame, playUntil, startGame, teamScore } from '../server/game/territory.js'
const config = defaultSettings.game

// An empty 8 × 6 board with team `a`'s 3 × 3 home at the top left, head in its middle.
function board(): MatchState {
  const state: MatchState = { seed: 1, tick: 0, spawns: 0, width: 8, height: 6, owner: Array(48).fill(null), trail: Array(48).fill(null), heads: { a: { x: 1, y: 1 } }, paths: {}, routes: {} }
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) state.owner[y * 8 + x] = 'a'
  return state
}
const steer = (s: MatchState, team: string, path: string) => [...path].map(c => move(s, team, ({ u: 'up', d: 'down', l: 'left', r: 'right' } as const)[c as 'u']))
const count = (s: MatchState, team: string) => s.owner.filter(o => o === team).length

test('a new match gives every team a separate 3 × 3 home', () => {
  const s = newMatch(['a', 'b', 'c'], config, 7)
  assert.deepEqual([count(s, 'a'), count(s, 'b'), count(s, 'c')], [9, 9, 9])
})

test('a loop back home claims its trail and everything it encloses', () => {
  const s = board()
  // Out east along row 1, down two, west two and back up into home: six trail cells around one.
  const results = steer(s, 'a', 'rrrddllu')
  assert.equal(s.trail.filter(Boolean).length, 0)
  assert.equal(results.at(-1)!.captured, 7)
  assert.equal(count(s, 'a'), 16)
})

test('your own trail blocks you; a rival stepping on it cuts it and sends you home', () => {
  const s = board()
  steer(s, 'a', 'rrrd')
  assert.deepEqual(s.paths.a, [10, 11, 12, 20]) // from the home cell it left, in order
  assert.equal(move(s, 'a', 'up').refused, 'You cannot cross your own trail.')
  s.heads.b = { x: 4, y: 3 }
  assert.deepEqual(move(s, 'b', 'up').cut, ['a'])
  assert.equal(s.trail.filter(t => t === 'a').length, 0)
  assert.equal(s.owner[s.heads.a!.y * 8 + s.heads.a!.x], 'a')
})

test('a head enclosed by a rival capture goes back to its own land', () => {
  const s: MatchState = { seed: 1, tick: 0, spawns: 0, width: 12, height: 10, owner: Array(120).fill(null), trail: Array(120).fill(null), heads: { a: { x: 2, y: 2 }, b: { x: 6, y: 5 } }, paths: {}, routes: {} }
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) s.owner[y * 12 + x] = 'a'
  for (let y = 4; y <= 6; y++) for (let x = 5; x <= 7; x++) s.owner[y * 12 + x] = 'b'
  s.owner[8 * 12 + 10] = 'b' // b keeps one cell outside the loop
  steer(s, 'a', 'rrrrrrdddddllllluuuu')
  assert.equal(s.owner[5 * 12 + 6], 'a')
  assert.deepEqual(s.heads.b, { x: 10, y: 8 })
})

test('a surrounded team is taken by a loop around it, not by any two steps home', () => {
  // `a` owns everything but `b`'s 4 × 4 block in the middle.
  const inside = () => {
    const s: MatchState = { seed: 1, tick: 0, spawns: 0, width: 10, height: 10, owner: Array(100).fill('a'), trail: Array(100).fill(null), heads: { a: { x: 2, y: 4 }, b: { x: 5, y: 5 } }, paths: {}, routes: {} }
    for (let y = 3; y < 7; y++) for (let x = 3; x < 7; x++) s.owner[y * 10 + x] = 'b'
    return s
  }
  // One cell in and straight back out takes that cell only.
  const nibble = inside()
  nibble.heads.a = { x: 3, y: 2 }
  steer(nibble, 'a', 'dl')
  assert.equal(count(nibble, 'b'), 15)
  // Cutting the block in two takes the smaller part as well as the trail: row 4, and row 3 above it.
  const split = inside()
  steer(split, 'a', 'rrrrr')
  assert.equal(count(split, 'b'), 8)
  // A ring along the board edge still takes everything inside it.
  const ring = board()
  ring.owner = ring.owner.map((_, i) => i === 0 ? 'a' : i === 27 ? 'b' : null)
  ring.heads = { a: { x: 0, y: 0 }, b: { x: 3, y: 3 } }
  steer(ring, 'a', 'rrrrrrrdddddllllllluuuuu')
  assert(count(ring, 'a') >= 48 - 9)
})

test('a team that lost its last land while out gets a new home', () => {
  const s = board()
  steer(s, 'a', 'rr')
  s.owner.fill(null)
  move(s, 'a', 'right')
  assert.deepEqual([count(s, 'a'), s.trail.filter(Boolean).length], [9, 0])
})

test('a head boxed in by its own trail snaps home instead of being stuck', () => {
  const s = board()
  // Round a ring and into its middle, (5, 3).
  steer(s, 'a', 'rrrrrdddlluurd')
  assert.equal(s.owner[s.heads.a!.y * 8 + s.heads.a!.x], 'a')
  assert.equal(s.trail.filter(Boolean).length, 0)
})

test('boards split the match evenly, whatever its length', () => {
  for (const total of [5, 360, 720, 1000]) {
    const seen = Array.from({ length: total }, (_, tick) => boardAt(tick, total))
    assert.deepEqual([...new Set(seen)], [0, 1, 2])
    seen.forEach((n, tick) => assert.equal(boardEnd(tick, total), n === 2 ? total : seen.indexOf(n + 1)))
  }
})

test('a rival head at home is walked past; one out on its trail is cut', () => {
  const s = board()
  for (let y = 0; y < 3; y++) for (let x = 3; x < 6; x++) s.owner[y * 8 + x] = 'b'
  s.heads.b = { x: 4, y: 1 }
  assert.deepEqual(steer(s, 'a', 'rrrr').map(r => [r.refused, r.cut.length]), Array(4).fill([undefined, 0]))
  assert.deepEqual([s.heads.a, s.heads.b], [{ x: 5, y: 1 }, { x: 4, y: 1 }])
  assert.deepEqual(threatsTo(s, 'b'), ['a']) // its trail runs over b's land
  assert.deepEqual(move(s, 'b', 'right').cut, ['a'])
})

test('a planned route turns once per click, never crosses its own trail, and is walked one paid cell a tick', () => {
  const s = board(), steps = new Map([['a', 7]])
  assert.equal(planRoute(s, 'a', { x: 5, y: 1 }), null)
  assert.equal(planRoute(s, 'a', { x: 5, y: 4 }), null)
  assert.deepEqual(s.routes.a, [10, 11, 12, 13, 21, 29, 37])
  assert.equal(planRoute(s, 'a', { x: 5, y: 2 }), 'You cannot cross your own trail.')
  assert.equal(planRoute(s, 'a', { x: 1, y: 1 }), null) // left along row 4, then up into home
  // Seven steps pay for seven cells; then the head waits, keeping the rest of its route.
  for (let tick = 0; tick < 9; tick++) { walk(s, steps); s.tick++ }
  assert.deepEqual([s.heads.a, steps.get('a'), s.routes.a!.length], [{ x: 5, y: 4 }, 0, 7])
  steps.set('a', 10)
  const moves = Array.from({ length: 7 }, () => walk(s, steps)).flat()
  assert.equal(moves.reduce((n, m) => n + m.captured, 0), count(s, 'a') - 9)
  assert.deepEqual([s.heads.a, steps.get('a'), s.routes.a], [{ x: 1, y: 1 }, 3, undefined])
})

test('being cut clears the route', () => {
  const s = board()
  steer(s, 'a', 'rrr')
  planRoute(s, 'a', { x: 7, y: 1 })
  s.heads.b = { x: 3, y: 2 }
  assert.deepEqual(move(s, 'b', 'up').cut, ['a'])
  assert.equal(s.routes.a, undefined)
})

test('homes never overlap, even on a crowded board', () => {
  for (let seed = 0; seed < 200; seed++) {
    const teams = Array.from({ length: 60 }, (_, i) => `t${i}`), s = newMatch(teams, { ...config, tilesPerTeam: 20 }, seed)
    assert.equal(s.owner.filter(Boolean).length, 9 * 60, `seed ${seed}`)
  }
})

test('a new board clears the land and any trail; the score carries over, even when caught up late', () => {
  const db = openDatabase(':memory:')
  initializeGame(db)
  db.exec("INSERT INTO teams (id, name, age, code, color) VALUES ('a', 'A', '11–13', 'AAAA', '#111111'); INSERT INTO territory_teams (team_id) VALUES ('a')")
  startGame(db)
  const state = JSON.parse(String(db.prepare('SELECT state FROM territory_match').get()!.state)) as MatchState
  state.owner.fill('a', 0, 100); state.owner.fill(null, 100)
  db.prepare('UPDATE territory_match SET state = ?').run(JSON.stringify(state))
  playUntil(db, 399)
  assert.deepEqual(teamScore(db, 'a'), { score: 997, land: 100 })
  // One jump over both changes: 100 cells until tick 400, then the 9-cell home.
  playUntil(db, 700)
  // Half a point per cell per minute is 1 point per 40 cell-ticks; parts of a point carry on counting.
  assert.deepEqual(teamScore(db, 'a'), { score: Math.floor((40000 + 300 * 9) / 40), land: 9 })
  assert.deepEqual(gameState(db, 'a').board!.paths, {})
  db.close()
})
