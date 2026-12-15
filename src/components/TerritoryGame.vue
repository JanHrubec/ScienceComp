<script setup lang="ts">
import { t, language } from '../i18n'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { teamState, acceptState, refreshState, session } from '../state'
import { competition, serverTime } from '../competition'
import { api, errorMessage } from '../api'
import { BOARDS, LONG_TRAIL, boardAt, boardEnd, directions, threatsTo, type Direction } from '../../shared/territory'
import type { GameOrder, TeamState } from '../../shared/domain'
import { createBoard } from '../board'
const game = computed(() => teamState.value!.game)
const rules = computed(() => game.value.rules)
const myId = computed(() => teamState.value!.team.id)
const players = computed(() => new Map(game.value.players.map(p => [p.team, p])))

// The server sends cell owners as indices into `players`; the board uses team ids.
const board = computed(() => {
  const b = game.value.board
  if (!b) return null
  const ids = game.value.players.map(p => p.team), id = (i: number) => ids[i] ?? null
  return { ...b, owner: b.owner.map(id), trail: b.trail.map(id) }
})
const research = computed(() => teamState.value!.team.research)
const land = computed(() => game.value.own.land)
const route = computed(() => game.value.own.route)

// The current tick from the server clock, so the board clock runs between polls.
const now = ref(0)
const timer = setInterval(() => { now.value = serverTime() }, 250)
onMounted(() => { now.value = serverTime() })
const liveTick = computed(() => {
  const startedAt = competition.value?.startedAt
  if (startedAt == null || !now.value) return game.value.clock.tick
  return Math.min(game.value.clock.total, Math.max(game.value.clock.tick, Math.floor((now.value - startedAt) / (rules.value.tickSeconds * 1000))))
})
const score = computed(() => game.value.own.score)

const boardNumber = computed(() => boardAt(liveTick.value, game.value.clock.total))
// Time until the next board, or null on the last one.
const nextBoard = computed(() => {
  const startedAt = competition.value?.startedAt, { total } = game.value.clock
  if (startedAt == null || boardNumber.value === BOARDS - 1) return null
  const left = Math.max(0, Math.ceil((startedAt + boardEnd(liveTick.value, total) * rules.value.tickSeconds * 1000 - now.value) / 1000))
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
})

// The board is drawn by PixiJS (src/board.ts); this component keeps it fed and handles clicks.
const host = ref<HTMLElement>()
let view: ReturnType<typeof createBoard> | null = null
const nope = () => view?.shake(0.35)
// Short-lived effects: toasts, and the score flashing as it rises.
const toasts = ref<{ id: number; text: string; color?: string; error?: boolean }[]>([]), flash = ref(0)
let effectId = 0
function brief<T extends { id: number }>(list: { value: T[] }, item: Omit<T, 'id'>, ms: number) {
  const id = ++effectId
  list.value = [...list.value.slice(-3), { ...item, id } as T]
  setTimeout(() => { list.value = list.value.filter(x => x.id !== id) }, ms)
}
// The same message twice in a row shows once.
const toast = (text: string, color?: string, error = false) => { if (toasts.value.at(-1)?.text !== text) brief(toasts, { text, color, error }, 2600) }
// Zoom step and how many this screen allows, reported by the board.
const zoom = ref({ step: 0, steps: 1 })
const zoomBy = (change: number) => view?.zoomBy(change)
onMounted(() => { view = createBoard(host.value!, tap, (step, steps) => { zoom.value = { step, steps } }) })
watch([board, players, myId], ([b, p, id]) => { if (b && view) view.update({ board: b, players: p, me: id, route: route.value }) }, { deep: true, immediate: true, flush: 'post' })
onActivated(() => view?.resume()); onDeactivated(() => view?.pause())
watch(score, (points, before) => { if (points > before) flash.value++ })
watch(boardNumber, (n, before) => { if (n > before) toast(t('New board! Scores and steps are kept.')) })
// Losing a chunk of land is announced, unless a new board cleared it.
watch(() => [game.value.own.land, boardAt(game.value.clock.tick, game.value.clock.total)] as const, ([land, n], [before, old]) => { if (n === old && before - land >= 5) { nope(); toast(t('You lost {n} land', { n: before - land }), undefined, true) } })
// A route that ended before its last cell, other than by Stop or a new board.
watch(() => [route.value.length, game.value.clock.tick] as const, ([left, tick], [before, then]) => {
  if (!left && before > tick - then && !stopping && boardAt(tick, game.value.clock.total) === boardAt(then, game.value.clock.total)) toast(t('Your route ended early. Plan a new one.'), undefined, true)
})
// A rival's trail that is long, or runs over your land, is announced once, while there is time to cut it.
const threats = computed(() => board.value ? threatsTo(board.value, myId.value) : [])
watch(threats, (teams, before) => {
  for (const team of teams) if (!before.includes(team)) toast(t(board.value!.paths[team]!.length > LONG_TRAIL ? '{name} is making a big loop. Cut the trail!' : '{name} is looping over your land. Cut the trail!', { name: players.value.get(team)?.name ?? '?' }), players.value.get(team)?.color)
})
// Captures and cuts are announced to everyone, once each.
let seen = Infinity
watch(() => game.value.events, events => {
  if (seen === Infinity) { seen = events.at(-1)?.id ?? 0; return }
  for (const e of events.filter(e => e.id > seen)) {
    const who = players.value.get(e.team), name = who?.name ?? '?'
    const victims = e.cut.map(v => players.value.get(v)?.name).filter(Boolean).join(', ')
    if (e.cut.includes(myId.value)) { toast(t('{name} cut your trail', { name }), who?.color); view?.shake(1) }
    else if (e.team === myId.value && e.cut.length) toast(t('You cut the trail of {names}', { names: victims }), who?.color)
    if (e.team === myId.value && e.captured) toast(t('+{n} land', { n: e.captured }), who?.color)
    else if (e.captured >= 40 && e.team !== myId.value) toast(t('{name} took {n} cells', { name, n: e.captured }), who?.color)
  }
  seen = events.at(-1)?.id ?? seen
}, { immediate: true })

// Orders run one after another, so each extends the route the last one left.
let chain = Promise.resolve(), busy = 0, stopping = false
function order(body: () => GameOrder | null) {
  busy++
  chain = chain.then(async () => {
    const from = session.value, value = body()
    if (!value) return nope()
    stopping = 'stop' in value
    try { const state = await api<TeamState>('/team/game/order', value); if (from === session.value) acceptState(state) }
    catch (e) { if (from === session.value) { nope(); toast(t(errorMessage(e)), undefined, true); await refreshState() } }
  }).finally(() => { busy-- })
}
// Clicking a cell extends the route to it; a direction extends it by one cell.
const tap = (i: number) => order(() => ({ to: { x: i % board.value!.width, y: Math.floor(i / board.value!.width) } }))
const stop = () => order(() => ({ stop: true }))
const go = (dir: Direction) => order(() => {
  const b = board.value!, head = b.heads[myId.value]!, end = route.value.at(-1), [dx, dy] = directions[dir]
  const x = (end === undefined ? head.x : end % b.width) + dx, y = (end === undefined ? head.y : Math.floor(end / b.width)) + dy
  return x < 0 || y < 0 || x >= b.width || y >= b.height ? null : { to: { x, y } }
})
const keys: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right' }
// Arrow keys and WASD extend the route, except while typing an answer or choosing one.
function onKey(event: KeyboardEvent) {
  const dir = keys[event.key], target = event.target as HTMLElement, typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
  // + and - zoom, like the buttons.
  if (!typing && !event.ctrlKey && !event.metaKey && ['+', '=', '-', '_'].includes(event.key)) { event.preventDefault(); return zoomBy(['+', '='].includes(event.key) ? 1 : -1) }
  if (!dir || event.ctrlKey || event.metaKey || event.altKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || !board.value) return
  event.preventDefault()
  if (!event.repeat || !busy) go(dir)
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => { window.removeEventListener('keydown', onKey); clearInterval(timer); view?.destroy() })

// Top 5 plus your own row when you are further down, so the whole page fits one screen.
const leaders = computed(() => {
  const all = teamState.value!.standings.teams.map((team, i) => ({ ...team, rank: i + 1 })), top = all.slice(0, 5), mine = all.find(r => r.id === myId.value)
  return mine && !top.includes(mine) ? [...top, mine] : top
})
</script>
<template>
  <section class="land" :aria-label="t('Land Grab')">
    <h2 class="sr-only">{{ t('Land Grab') }}</h2>
    <div class="land-layout">
      <div class="stage">
        <div v-show="board" class="board" role="img" :aria-label="t('Board. Use the arrow keys to plan your route.')"><div ref="host" class="board-canvas" /></div>
        <div class="toasts" aria-live="polite"><p v-for="n in toasts" :key="n.id" class="toast" :class="{ error: n.error }"><span v-if="n.color" class="swatch" :style="{ background: n.color }" />{{ n.text }}</p></div>
      </div>
      <aside class="land-side">
        <dl class="hud hud-stats">
          <div class="hud-score"><dt>{{ t('Score') }}</dt><dd aria-live="polite"><span :key="flash" :class="{ flash }">{{ score }}</span></dd></div>
          <div><dt>{{ t('Land') }}</dt><dd>{{ land }}</dd></div>
          <div :class="{ broke: research < 1 }"><dt>{{ t('Steps') }}</dt><dd>{{ Math.floor(research) }}</dd></div>
          <div><dt>{{ t('Route') }}</dt><dd>{{ route.length }}</dd></div>
          <div><dt>{{ t('Board') }}</dt><dd>{{ boardNumber + 1 }}/{{ BOARDS }}</dd></div>
          <div v-if="nextBoard"><dt>{{ t('New board') }}</dt><dd>{{ nextBoard }}</dd></div>
        </dl>
        <section class="hud hud-ranks" :aria-label="t('Leaderboard')">
          <h3>{{ t('Leaderboard') }}</h3>
          <p v-if="teamState!.standings.frozenAt !== null" class="hud-note">{{ t('Frozen for the final {n} min.', { n: Math.round(((competition?.endsAt ?? 0) - teamState!.standings.frozenAt) / 60000) }) }}</p>
          <ol>
            <li v-for="row in leaders" :key="row.id" :class="{ me: row.id === myId }"><span class="rank">{{ row.rank }}</span><span class="rank-name">{{ row.name }}</span><span class="rank-score">{{ row.score }}</span></li>
          </ol>
        </section>
        <div v-if="zoom.steps > 1" class="zoom" role="group" :aria-label="t('Zoom')">
          <button :aria-label="t('Zoom out')" :disabled="zoom.step === 0" @click="zoomBy(-1)"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12h14" /></svg></button>
          <span>{{ zoom.step ? t('Following you') : t('Whole board') }}</span>
          <button :aria-label="t('Zoom in')" :disabled="zoom.step >= zoom.steps - 1" @click="zoomBy(1)"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg></button>
        </div>
        <p v-if="route.length > research" class="hud-hint short">{{ t('Steps missing for this route: {n}. Answer questions!', { n: Math.ceil(route.length - research) }) }}</p>
        <button class="secondary clear-route" :disabled="!route.length" @click="stop">{{ t('Clear route') }}</button>
        <p class="hud-hint">{{ t('Click cells to plan a route. You walk one cell every {n} s, even while you answer.', { n: rules.tickSeconds }) }}</p>
        <p class="hud-hint">{{ t('Loop out and back to your land: everything inside is yours. Step on a rival’s trail to cut it.') }}</p>
        <p class="hud-hint">{{ t('1 step earned = 1 point. Each cell of land = {n} points a minute.', { n: rules.landPointsPerMinute.toLocaleString(language) }) }}</p>
        <p class="hud-hint">{{ t('Arrow keys or WASD add one cell.') }}<template v-if="zoom.steps > 1">{{ ' ' + t('Scroll or + and - to zoom.') }}</template></p>
      </aside>
    </div>
  </section>
</template>
