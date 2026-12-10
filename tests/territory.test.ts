import { test } from 'node:test'
import assert from 'node:assert/strict'
import { move, newMatch, type MatchState } from '../shared/territory.js'
import { defaultSettings } from '../server/settings.js'
const config = defaultSettings.game

// An empty 8 × 6 board with team `a`'s 3 × 3 home at the top left, head in its middle.
function board(): MatchState {
  const state: MatchState = { seed: 1, tick: 0, spawns: 0, width: 8, height: 6, owner: Array(48).fill(null), trail: Array(48).fill(null), heads: { a: { x: 1, y: 1 } }, paths: {} }
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) state.owner[y * 8 + x] = 'a'
  return state
}
const walk = (s: MatchState, team: string, path: string) => [...path].map(c => move(s, team, ({ u: 'up', d: 'down', l: 'left', r: 'right' } as const)[c as 'u']))
const count = (s: MatchState, team: string) => s.owner.filter(o => o === team).length

test('a new match gives every team a separate 3 × 3 home', () => {
  const s = newMatch(['a', 'b', 'c'], config, 7)
  assert.deepEqual([count(s, 'a'), count(s, 'b'), count(s, 'c')], [9, 9, 9])
})

test('a loop back home claims its trail and everything it encloses', () => {
  const s = board()
  // Out east along row 1, down two, west two and back up into home: six trail cells around one.
  const results = walk(s, 'a', 'rrrddllu')
  assert.equal(s.trail.filter(Boolean).length, 0)
  assert.equal(results.at(-1)!.captured, 7)
  assert.equal(count(s, 'a'), 16)
})

test('your own trail blocks you; a rival stepping on it cuts it and sends you home', () => {
  const s = board()
  walk(s, 'a', 'rrrd')
  assert.deepEqual(s.paths.a, [10, 11, 12, 20]) // from the home cell it left, in order
  assert.equal(move(s, 'a', 'up').refused, 'You cannot cross your own trail.')
  s.heads.b = { x: 4, y: 3 }
  assert.deepEqual(move(s, 'b', 'up').cut, ['a'])
  assert.equal(s.trail.filter(t => t === 'a').length, 0)
  assert.equal(s.owner[s.heads.a!.y * 8 + s.heads.a!.x], 'a')
})

test('a head enclosed by a rival capture goes back to its own land', () => {
  const s: MatchState = { seed: 1, tick: 0, spawns: 0, width: 12, height: 10, owner: Array(120).fill(null), trail: Array(120).fill(null), heads: { a: { x: 2, y: 2 }, b: { x: 6, y: 5 } }, paths: {} }
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) s.owner[y * 12 + x] = 'a'
  for (let y = 4; y <= 6; y++) for (let x = 5; x <= 7; x++) s.owner[y * 12 + x] = 'b'
  s.owner[8 * 12 + 10] = 'b' // b keeps one cell outside the loop
  walk(s, 'a', 'rrrrrrdddddllllluuuu')
  assert.equal(s.owner[5 * 12 + 6], 'a')
  assert.deepEqual(s.heads.b, { x: 10, y: 8 })
})

test('two heads never share a cell: a rival head on its land blocks, one on its trail is cut', () => {
  const s = board()
  for (let y = 0; y < 3; y++) for (let x = 3; x < 6; x++) s.owner[y * 8 + x] = 'b'
  s.heads.b = { x: 4, y: 1 }
  walk(s, 'b', 'll')
  assert.deepEqual(s.heads.b, { x: 2, y: 1 }) // on a's land, on its own trail
  assert.equal(move(s, 'b', 'left').refused, 'Another team is standing there.')
  assert.deepEqual(move(s, 'a', 'right').cut, ['b'])
  assert.notDeepEqual(s.heads.a, s.heads.b)
})

test('homes never overlap, even on a crowded board', () => {
  for (let seed = 0; seed < 200; seed++) {
    const teams = Array.from({ length: 60 }, (_, i) => `t${i}`), s = newMatch(teams, { ...config, tilesPerTeam: 20 }, seed)
    assert.equal(s.owner.filter(Boolean).length, 9 * 60, `seed ${seed}`)
  }
})
