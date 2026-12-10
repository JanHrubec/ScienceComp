<script setup lang="ts">
import { t } from '../i18n'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { teamState, acceptState, refreshState, session } from '../state'
import { competition, serverTime } from '../competition'
import { api, errorMessage } from '../api'
import { move, type Direction, type MatchState } from '../../shared/territory'
import type { TeamState } from '../../shared/domain'
import { createBoard } from '../board'
const game = computed(() => teamState.value!.game)
const rules = computed(() => game.value.rules)
const myId = computed(() => teamState.value!.team.id)
const players = computed(() => new Map(game.value.players.map(p => [p.team, p])))

// While a move plays out, the board shows the client's own copy, stepped cell by cell with the
// same rules as the server; the server's answer then replaces it.
const local = ref<MatchState | null>(null), localResearch = ref<number | null>(null)
// The server sends cell owners as indices into `players`; the board and the rules use team ids.
const serverBoard = computed(() => {
  const b = game.value.board
  if (!b) return null
  const ids = game.value.players.map(p => p.team), id = (i: number) => ids[i] ?? null
  return { ...b, owner: b.owner.map(id), trail: b.trail.map(id) }
})
const board = computed(() => local.value ?? serverBoard.value)
const research = computed(() => localResearch.value ?? teamState.value!.team.research)
const head = computed(() => board.value?.heads[myId.value])
const land = computed(() => board.value?.owner.filter(o => o === myId.value).length ?? 0)

// The current tick from the server clock, so the score climbs between polls.
const now = ref(0)
const timer = setInterval(() => { now.value = serverTime() }, 250)
onMounted(() => { now.value = serverTime() })
const liveTick = computed(() => {
  const startedAt = competition.value?.startedAt
  if (startedAt == null || !now.value) return game.value.clock.tick
  return Math.min(game.value.clock.total, Math.max(game.value.clock.tick, Math.floor((now.value - startedAt) / (rules.value.tickSeconds * 1000))))
})
const score = computed(() => game.value.own.score + game.value.own.land * rules.value.tileValue * (liveTick.value - game.value.clock.tick))

// The board is drawn by PixiJS (src/board.ts); this component keeps it fed and handles taps.
const host = ref<HTMLElement>()
let view: ReturnType<typeof createBoard> | null = null
const nope = () => view?.shake(0.35)
// Short-lived effects: numbers floating up and toasts.
const toasts = ref<{ id: number; text: string; color?: string; error?: boolean }[]>([]), bumps = ref<{ id: number; text: string }[]>([])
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
watch([board, players, myId], ([b, p, id]) => { if (b && view) view.update({ board: b, players: p, me: id }) }, { deep: true, immediate: true, flush: 'post' })
onActivated(() => view?.resume()); onDeactivated(() => view?.pause())
watch(liveTick, (tick, before) => { if (tick > before && game.value.own.land) brief(bumps, { text: `+${game.value.own.land * rules.value.tileValue * (tick - before)}` }, 700) })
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
    else if (e.captured >= 10 && e.team !== myId.value) toast(t('{name} took {n} cells', { name, n: e.captured }), who?.color)
  }
  seen = events.at(-1)?.id ?? seen
}, { immediate: true })

// Moves run one after another. Each sends its order at once, then steps the local copy.
let chain = Promise.resolve(), queued = 0
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function go(dir: Direction, steps = 1) {
  if (queued >= 20) return
  queued++
  chain = chain.then(() => run(dir, steps)).finally(() => { queued-- })
}
async function run(dir: Direction, steps: number) {
  const from = session.value, start = serverBoard.value
  if (!start) return
  const request = api<TeamState>('/team/game/order', { dir, steps })
  local.value = { ...JSON.parse(JSON.stringify(start)), seed: 0, tick: 0, spawns: 0 }
  localResearch.value = teamState.value!.team.research
  for (let k = 0; k < steps && localResearch.value >= 1; k++) {
    if (move(local.value!, myId.value, dir).refused) break
    localResearch.value -= 1
    await pause(70)
  }
  try { const value = await request; if (from === session.value) acceptState(value) }
  catch (e) { if (from === session.value) { nope(); toast(t(errorMessage(e)), undefined, true); await refreshState() } }
  finally { local.value = null; localResearch.value = null }
}
// Tapping a cell next to your head steps there; taps anywhere else do nothing.
function tap(i: number) {
  const b = board.value!, h = head.value
  if (!h) return
  const dx = i % b.width - h.x, dy = Math.floor(i / b.width) - h.y
  if (Math.abs(dx) + Math.abs(dy) !== 1) return
  go(dx ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'))
}
const keys: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right' }
// Arrow keys and WASD steer, except while typing an answer or choosing one.
function onKey(event: KeyboardEvent) {
  const dir = keys[event.key], target = event.target as HTMLElement, typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
  // + and - zoom, like the buttons.
  if (!typing && !event.ctrlKey && !event.metaKey && ['+', '=', '-', '_'].includes(event.key)) { event.preventDefault(); return zoomBy(['+', '='].includes(event.key) ? 1 : -1) }
  if (!dir || event.ctrlKey || event.metaKey || event.altKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || !board.value) return
  event.preventDefault(); go(dir)
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => { window.removeEventListener('keydown', onKey); clearInterval(timer); view?.destroy() })
watch(session, () => { local.value = null; localResearch.value = null }, { flush: 'sync' })

// Line arrows (lucide's arrow paths), drawn in the text colour.
const arrows = { up: 'M12 19V5M5 12l7-7 7 7', down: 'M12 5v14M19 12l-7 7-7-7', left: 'M19 12H5M12 19l-7-7 7-7', right: 'M5 12h14M12 5l7 7-7 7' }
// Until the freeze, every team's score climbs with its land between polls, like your own Score.
const ranking = computed(() => {
  const s = teamState.value!.standings, extra = liveTick.value - game.value.clock.tick
  const teams = s.frozenAt !== null || !extra ? s.teams : s.teams.map(team => ({ ...team, score: team.score + (players.value.get(team.id)?.land ?? 0) * rules.value.tileValue * extra }))
  return [...teams].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
})
// Top 5 plus your own row when you are further down, so the whole page fits one screen.
const leaders = computed(() => {
  const all = ranking.value.map((team, i) => ({ ...team, rank: i + 1 })), top = all.slice(0, 5), mine = all.find(r => r.id === myId.value)
  return mine && !top.includes(mine) ? [...top, mine] : top
})
</script>
<template>
  <section class="land" :aria-label="t('Land Grab')">
    <h2 class="sr-only">{{ t('Land Grab') }}</h2>
    <div class="land-layout">
      <div class="stage">
        <div v-show="board" class="board" role="img" :aria-label="t('Board. Use the arrow buttons or arrow keys to move.')"><div ref="host" class="board-canvas" /></div>
        <div class="toasts" aria-live="polite"><p v-for="n in toasts" :key="n.id" class="toast" :class="{ error: n.error }"><span v-if="n.color" class="swatch" :style="{ background: n.color }" />{{ n.text }}</p></div>
      </div>
      <aside class="land-side">
        <dl class="hud hud-stats">
          <div class="hud-score"><dt>{{ t('Score') }}</dt><dd aria-live="polite">{{ score }}<span v-for="b in bumps" :key="b.id" class="bump">{{ b.text }}</span></dd></div>
          <div><dt>{{ t('Land') }}</dt><dd>{{ land }}</dd></div>
          <div :class="{ broke: research < 1 }"><dt>{{ t('Steps') }}</dt><dd>{{ Math.floor(research) }}</dd></div>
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
        <div class="dpad" :aria-label="t('Move')" role="group">
          <button v-for="d in (['up', 'left', 'right', 'down'] as const)" :key="d" :class="d" :aria-label="t(d[0]!.toUpperCase() + d.slice(1))" @click="go(d)">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path :d="arrows[d]" /></svg>
          </button>
        </div>
        <p class="hud-hint">{{ t('Arrow keys or WASD, or tap a cell next to your head.') }}<template v-if="zoom.steps > 1"> {{ t('Scroll or + and - to zoom.') }}</template></p>
      </aside>
    </div>
  </section>
</template>
