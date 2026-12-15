// Draws the Land Grab board with PixiJS (WebGL, canvas fallback): solid land with a darker
// edge, trail ribbons, one-cell square heads that glide (mascot inside, team name below),
// cells that pop in when captured, particle bursts and screen shake.
// It only draws: the game state comes from the component, and taps go back to it.
import { Application, Color, Container, Graphics, Text } from 'pixi.js'
import type { GameState } from '../shared/domain'
import { threatsTo, type Board } from '../shared/territory'
type Player = GameState['players'][number]
export interface View { board: Board; players: Map<string, Player>; me: string; route: number[] }

const PAPER = 0xf3f8fb, INK = 0x1f2933, GRID = 0xdfe7ec
const reduce = matchMedia('(prefers-reduced-motion: reduce)')
// Any CSS colour (hex, hsl…) as a number; grey if it cannot be read.
const colour = (css: string) => { try { return new Color(css).toNumber() } catch { return 0x888888 } }
// A team colour darkened to `amount` of itself, for edges and outlines.
const shade = (css: string, amount: number) => {
  const n = colour(css), part = (shift: number) => Math.round(((n >> shift) & 255) * amount)
  return (part(16) << 16) | (part(8) << 8) | part(0)
}
const ease = (k: number) => 1 - (1 - k) ** 3
// Blends colour `a` towards `b`, keeping `amount` of `a`.
const mix = (a: number, b: number, amount: number) => {
  const part = (shift: number) => Math.round(((a >> shift) & 255) * amount + ((b >> shift) & 255) * (1 - amount))
  return (part(16) << 16) | (part(8) << 8) | part(0)
}

// Zoom steps, as multiples of the cell size that fits the whole board; levels past 64px cells are skipped.
const ZOOMS = [1, 1.5, 2, 3, 4]

// `onZoom` hears the zoom step and how many steps this screen allows, for the zoom buttons.
export function createBoard(host: HTMLElement, onTap: (cell: number) => void, onZoom: (step: number, steps: number) => void = () => {}) {
  const app = new Application()
  // `fit`: the cell size that shows the whole board; `cell` is that times the zoom. `edge`: room around
  // the board so heads on its border are not clipped. `cam`: where the board's corner sits in the canvas.
  let view: View | null = null, ready = false, fit = 20, cell = 20, edge = 4, dpr = 1, dead = false, step = 0, viewW = 0, viewH = 0
  const cam = { x: 4, y: 4 }
  // Rounds a length to whole device pixels, so lines and text stay sharp at any display scaling (100%, 125%, 150%…).
  const px = (v: number) => Math.round(v * dpr) / dpr
  // Land colour: yours in full, rivals' halfway to the paper.
  const landColour = (team: string, css: string, me = view?.me) => team === me ? colour(css) : mix(colour(css), PAPER, 0.5)
  const world = new Container(), paper = new Graphics(), grid = new Graphics(), land = new Graphics(), edges = new Graphics(), pops = new Graphics(), trails = new Graphics(), hover = new Graphics(), sparks = new Graphics(), headLayer = new Container(), nameLayer = new Container()
  world.addChild(paper, grid, land, edges, trails, pops, hover, headLayer, nameLayer, sparks)
  // `gx`, `gy`: the gliding position; the head is drawn at it rounded to whole pixels.
  const heads = new Map<string, { team: string; box: Container; tile: Graphics; face: Text; name: Text; x: number; y: number; gx: number; gy: number; hop: number; above: boolean; hovered: boolean }>()
  const popping = new Map<number, { at: number; colour: number }>()
  let particles: { x: number; y: number; vx: number; vy: number; life: number; colour: number }[] = []
  let shake = 0, hovered = -1, previous: (string | null)[] = []

  function size() {
    if (!view || !ready) return
    const { width: cols, height: rows } = view.board
    // As big as the host allows in both directions, with `edge` room around the board.
    // 2px leaves room for the canvas's 1px ring on each side.
    // Cells and margins are whole device pixels; the resolution follows browser zoom and display scaling.
    dpr = devicePixelRatio || 1
    fit = Math.max(8, Math.floor(Math.min((host.clientWidth - 2) / (cols + 0.4), ((host.clientHeight || innerHeight - 120) - 2) / (rows + 0.4)) * dpr) / dpr)
    edge = px(fit * 0.2)
    const w = fit * cols + 2 * edge, h = fit * rows + 2 * edge
    viewW = w; viewH = h
    app.renderer.resize(w, h, dpr)
    // Centred, but starting on a device pixel: a canvas on a half pixel is resampled and blurs.
    app.canvas.style.margin = '0'
    const box = host.getBoundingClientRect(), left = box.left + (host.clientWidth - w) / 2
    app.canvas.style.marginLeft = `${px(left) - box.left}px`
    app.canvas.style.marginTop = `${px(box.top) - box.top}px`
    setZoom(step)
  }
  const steps = () => Math.max(1, ZOOMS.filter(z => z === 1 || fit * z <= 64).length)
  // Changes the zoom step: everything is redrawn at the new cell size (so it stays sharp) and the
  // camera jumps to its new place; after that it glides along with your head.
  function setZoom(next: number) {
    step = Math.min(Math.max(0, next), steps() - 1)
    // Cells move under a still pointer, so the hover square goes until the pointer moves again.
    hovered = -1; drawHover()
    cell = px(fit * ZOOMS[step]!)
    particles = []
    drawStatic(); drawHeads(true)
    const target = aim(); cam.x = target.x; cam.y = target.y
    onZoom(step, steps())
  }
  // Where the camera should be: the whole board at the first step; otherwise your head in the middle,
  // without showing more than `edge` beyond the board's sides.
  function aim() {
    if (!view) return { x: edge, y: edge }
    const head = heads.get(view.me), W = view.board.width * cell, H = view.board.height * cell
    const along = (size: number, room: number, at: number) => size <= room - 2 * edge ? (room - size) / 2 : Math.min(edge, Math.max(room - size - edge, room / 2 - at))
    return { x: along(W, viewW, head?.gx ?? W / 2), y: along(H, viewH, head?.gy ?? H / 2) }
  }
  // Land and trails change only when the state does, so they are redrawn then, not every frame.
  function drawStatic() {
    if (!view) return
    const { board, players, me } = view, c = cell, w = board.width, h = board.height
    const ownerAt = (x: number, y: number) => x < 0 || y < 0 || x >= w || y >= h ? undefined : board.owner[y * w + x]
    paper.clear().rect(0, 0, w * c, h * c).fill(PAPER)
    grid.clear()
    // One device pixel wide, on pixel centres, so grid lines stay crisp.
    const hair = 1 / dpr
    for (let x = 0; x <= w; x++) grid.moveTo(x * c + hair / 2, 0).lineTo(x * c + hair / 2, h * c)
    for (let y = 0; y <= h; y++) grid.moveTo(0, y * c + hair / 2).lineTo(w * c, y * c + hair / 2)
    grid.stroke({ width: hair, color: GRID })
    // Land is solid team colour; its outline runs along the sides that face another owner,
    // just inside the cell, so each territory reads as one shape.
    land.clear(); edges.clear()
    // Your own land is drawn in full colour with a thicker edge; rivals' land is faded towards the paper.
    const outline = new Map<string, [number, number, number, number][]>()
    board.owner.forEach((o, i) => {
      const p = o && players.get(o)
      if (!p || popping.has(i)) return
      const line = o === me ? Math.max(3, px(c * 0.16)) : Math.max(2, px(c * 0.1)), inset = line / 2
      const x = i % w, y = Math.floor(i / w), left = x * c, top = y * c, sides = outline.get(o) ?? outline.set(o, []).get(o)!
      land.rect(left, top, c, c).fill(landColour(o, p.color))
      // Each side stops `inset` short of its ends; the square caps add that back, so corners close without poking out.
      const l = left + inset, r = left + c - inset, t = top + inset, b = top + c - inset
      if (ownerAt(x, y - 1) !== o) sides.push([l, t, r, t])
      if (ownerAt(x, y + 1) !== o) sides.push([l, b, r, b])
      if (ownerAt(x - 1, y) !== o) sides.push([l, t, l, b])
      if (ownerAt(x + 1, y) !== o) sides.push([r, t, r, b])
    })
    for (const [team, sides] of outline) {
      for (const [x1, y1, x2, y2] of sides) edges.moveTo(x1, y1).lineTo(x2, y2)
      const base = shade(players.get(team)!.color, 0.7), mine = team === me
      edges.stroke({ width: mine ? Math.max(3, px(c * 0.16)) : Math.max(2, px(c * 0.1)), color: mine ? base : mix(base, PAPER, 0.55), cap: 'square' })
    }
    // A trail is a translucent ribbon along its path: a square in each trail cell, and a bridge
    // between each pair of consecutive cells, starting from the land cell it left.
    trails.clear()
    const threats = threatsTo(board, me)
    for (const [team, path] of Object.entries(board.paths)) {
      const p = players.get(team)
      if (!p) continue
      // Your trail stands out, and so does a rival's that threatens you, which is worth cutting; the rest stay faint.
      const fill = { color: colour(p.color), alpha: team === me || threats.includes(team) ? 0.75 : 0.35 }, x = (i: number) => (i % w) * c, y = (i: number) => Math.floor(i / w) * c
      path.forEach((i, k) => {
        if (k === 0) return
        trails.rect(x(i) + c * 0.2, y(i) + c * 0.2, c * 0.6, c * 0.6).fill(fill)
        const from = path[k - 1]!, dx = x(i) - x(from), dy = y(i) - y(from), land = k === 1
        // The gap between the two squares; from land, the gap between the cell edge and this square.
        if (dx) trails.rect(dx > 0 ? x(i) - (land ? 0 : c * 0.2) : x(i) + c * 0.8, y(i) + c * 0.2, land ? c * 0.2 : c * 0.4, c * 0.6).fill(fill)
        if (dy) trails.rect(x(i) + c * 0.2, dy > 0 ? y(i) - (land ? 0 : c * 0.2) : y(i) + c * 0.8, c * 0.6, land ? c * 0.2 : c * 0.4).fill(fill)
      })
    }
    // Your planned route: a dot in each cell still to walk, and a ring where it ends.
    view.route.forEach((i, k) => {
      const x = (i % w + 0.5) * c, y = (Math.floor(i / w) + 0.5) * c, last = k === view!.route.length - 1
      trails.circle(x, y, last ? c * 0.3 : c * 0.14).fill({ color: INK, alpha: last ? 0.25 : 0.7 })
      if (last) trails.circle(x, y, c * 0.3).stroke({ width: Math.max(2, px(c * 0.1)), color: INK })
    })
    // Trail cells without a path (boards saved before paths existed) still show, as plain squares.
    const pathed = new Set(Object.values(board.paths).flat())
    board.trail.forEach((team, i) => {
      const p = team && !pathed.has(i) ? players.get(team) : undefined
      if (p) trails.rect((i % w) * c + c * 0.2, Math.floor(i / w) * c + c * 0.2, c * 0.6, c * 0.6).fill({ color: colour(p.color), alpha: team === me ? 0.75 : 0.35 })
    })
  }
  // A head is a rounded square exactly one cell big, in the team colour, with its mascot inside.
  function drawHeads(snap = false) {
    if (!view) return
    const { board, players, me } = view, c = cell
    for (const [team, h] of heads) if (!board.heads[team]) { h.box.destroy({ children: true }); h.name.destroy(); heads.delete(team) }
    for (const [team, at] of Object.entries(board.heads)) {
      const p = players.get(team)
      if (!p) continue
      let h = heads.get(team)
      if (!h) {
        const box = new Container(), tile = new Graphics(), face = new Text({ text: p.mascot, style: { fontSize: 32 } })
        const name = new Text({ text: p.name, style: { fontSize: 13, fontWeight: '500', fill: INK, stroke: { color: 0xffffff, width: 3, join: 'round' } } })
        box.addChild(tile, face); headLayer.addChild(box); nameLayer.addChild(name)
        h = { team, box, tile, face, name, x: at.x, y: at.y, gx: 0, gy: 0, hop: 0, above: false, hovered: false }
        heads.set(team, h); snap = true
      }
      if (h.x !== at.x || h.y !== at.y) h.hop = 1
      if (snap || reduce.matches) { h.gx = (at.x + 0.5) * c; h.gy = (at.y + 0.5) * c; h.box.position.set(px(h.gx), px(h.gy)) }
      h.x = at.x; h.y = at.y
      const line = Math.max(2, px(c * 0.1))
      h.tile.clear()
      // Your head sits on a faint, narrow white halo with a hairline ring in your colour.
      if (team === me) h.tile.roundRect(-c * 0.66, -c * 0.66, c * 1.32, c * 1.32, c * 0.3).fill({ color: 0xffffff, alpha: 0.45 }).stroke({ width: 1 / dpr, color: colour(p.color), alpha: 0.35 })
      h.tile.roundRect(-c / 2 + line / 2, -c / 2 + line / 2, c - line, c - line, c * 0.18).fill(colour(p.color)).stroke({ width: line, color: shade(p.color, 0.7) })
      h.face.text = p.mascot; h.face.style.fontSize = c * 0.7
      h.name.text = p.name; h.name.style.fontSize = Math.min(14, Math.max(11, c * 0.42))
      // Under the head, or above it on the bottom row.
      h.above = at.y === board.height - 1
      headLayer.setChildIndex(h.box, team === me ? headLayer.children.length - 1 : 0)
      nameLayer.setChildIndex(h.name, team === me ? nameLayer.children.length - 1 : 0)
    }
  }
  // Every frame: heads glide to their cells and hop, captured cells pop in, sparks fly, the board shakes.
  function frame(dt: number) {
    if (!view) return
    const now = performance.now(), k = 1 - Math.exp(-dt / 55)
    for (const h of heads.values()) {
      const tx = (h.x + 0.5) * cell, ty = (h.y + 0.5) * cell
      h.gx += (tx - h.gx) * k; h.gy += (ty - h.gy) * k
      // Each step the whole head (tile and mascot) hops up and swells a little, then lands.
      h.hop = Math.max(0, h.hop - dt / 180)
      const lift = Math.sin(h.hop * Math.PI)
      h.box.position.set(px(h.gx), px(h.gy - lift * cell * 0.3)); h.box.scale.set(1 + lift * 0.12)
      // Text is placed by its top-left corner on a whole device pixel: centring it can leave it on a
      // half pixel, where its texture is resampled and the letters blur.
      h.face.position.set(px(-h.face.width / 2), px(-h.face.height / 2))
      // The name follows the head on the ground, without the hop, kept inside the canvas.
      // Names show for your own team, for a head under the pointer, and for every team once cells are big enough.
      h.name.visible = h.team === view.me || h.hovered || cell >= 16
      h.face.visible = cell >= 12
      const right = view.board.width * cell + edge, gy = px(h.gy)
      h.name.x = px(Math.min(Math.max(h.box.x - h.name.width / 2, -edge), right - h.name.width))
      h.name.y = px(h.above ? gy - cell * 0.6 - h.name.height : gy + cell * 0.6)
    }
    // A name that would overlap one already shown hides; yours and a hovered one go first and always show.
    const shown: { x: number; y: number; w: number; h: number }[] = [], first = (h: { team: string; hovered: boolean }) => h.team === view!.me || h.hovered
    for (const h of [...heads.values()].sort((a, b) => Number(first(b)) - Number(first(a)))) {
      if (!h.name.visible) continue
      const r = { x: h.name.x, y: h.name.y, w: h.name.width, h: h.name.height }
      if (!first(h) && shown.some(s => r.x < s.x + s.w && s.x < r.x + r.w && r.y < s.y + s.h && s.y < r.y + r.h)) h.name.visible = false
      else shown.push(r)
    }
    pops.clear()
    let settled = false
    for (const [i, p] of popping) {
      const t = (now - p.at) / 380
      if (t >= 1) { popping.delete(i); settled = true; continue }
      if (t < 0) continue
      const s = t < 0.6 ? ease(t / 0.6) * 1.25 : 1.25 - 0.25 * ease((t - 0.6) / 0.4), w = view.board.width
      const cx = (i % w + 0.5) * cell, cy = (Math.floor(i / w) + 0.5) * cell
      pops.rect(cx - cell * s / 2, cy - cell * s / 2, cell * s, cell * s).fill(p.colour)
    }
    if (settled) drawStatic()
    sparks.clear()
    particles = particles.filter(p => (p.life -= dt / 700) > 0)
    for (const p of particles) {
      p.vy += dt * 0.0012 * cell; p.x += p.vx * dt; p.y += p.vy * dt
      sparks.rect(p.x - cell * 0.12, p.y - cell * 0.12, cell * 0.24, cell * 0.24).fill({ color: p.colour, alpha: p.life })
    }
    shake = Math.max(0, shake - dt / 300)
    const target = aim(), follow = reduce.matches ? 1 : 1 - Math.exp(-dt / 120)
    cam.x += (target.x - cam.x) * follow; cam.y += (target.y - cam.y) * follow
    world.position.set(px(cam.x + (Math.random() - 0.5) * shake * cell * 0.5), px(cam.y + (Math.random() - 0.5) * shake * cell * 0.5))
  }
  function drawHover() {
    hover.clear()
    if (!view || hovered < 0) { if (ready) app.stage.cursor = 'default'; for (const h of heads.values()) h.hovered = false; return }
    const { board } = view, w = board.width, x = hovered % w, y = Math.floor(hovered / w)
    for (const [team, h] of heads) h.hovered = board.heads[team]?.x === x && board.heads[team]?.y === y
    app.stage.cursor = 'pointer'
    hover.rect(x * cell + 1, y * cell + 1, cell - 2, cell - 2).stroke({ width: 2, color: INK, alpha: 0.7 })
  }

  void app.init({ backgroundAlpha: 0, antialias: true, roundPixels: true, resolution: devicePixelRatio, autoDensity: true, width: host.clientWidth || 300, height: 200 }).then(() => {
    if (dead) { app.destroy(true); return }
    host.appendChild(app.canvas)
    app.stage.addChild(world)
    app.stage.eventMode = 'static'
    app.stage.hitArea = app.screen
    const cellAt = (gx: number, gy: number) => {
      if (!view) return -1
      const x = Math.floor((gx - world.x) / cell), y = Math.floor((gy - world.y) / cell)
      return x >= 0 && y >= 0 && x < view.board.width && y < view.board.height ? y * view.board.width + x : -1
    }
    app.stage.on('pointertap', e => { const i = cellAt(e.global.x, e.global.y); if (i >= 0) onTap(i) })
    app.stage.on('pointermove', e => { const i = cellAt(e.global.x, e.global.y); if (i !== hovered) { hovered = i; drawHover() } })
    app.stage.on('pointerleave', () => { hovered = -1; drawHover() })
    app.ticker.add(t => frame(t.deltaMS))
    ready = true
    size()
  })
  const resized = new ResizeObserver(() => size())
  resized.observe(host)
  addEventListener('resize', size)
  // Scrolling over the board zooms in and out.
  const wheel = (e: WheelEvent) => { if (!ready || !e.deltaY) return; e.preventDefault(); setZoom(step + (e.deltaY < 0 ? 1 : -1)) }
  host.addEventListener('wheel', wheel, { passive: false })

  return {
    update(next: View) {
      const resizedBoard = !view || view.board.width !== next.board.width || view.board.height !== next.board.height
      // Cells that changed hands pop in, in a quick wave from the first one; big gains also throw sparks.
      if (!resizedBoard && !reduce.matches) {
        const gained = new Map<string, number[]>()
        next.board.owner.forEach((o, i) => { if (o && o !== previous[i]) gained.set(o, [...gained.get(o) ?? [], i]) })
        const now = performance.now()
        for (const [team, cells] of gained) {
          const p = next.players.get(team)
          if (!p) continue
          const c = landColour(team, p.color, next.me)
          cells.forEach((i, n) => popping.set(i, { at: now + Math.min(n * 12, 300), colour: c }))
          if (cells.length >= 3) {
            for (const i of cells.slice(0, 40)) {
              const w = next.board.width, a = Math.random() * Math.PI * 2, v = (0.08 + Math.random() * 0.12) * cell / 20
              particles.push({ x: (i % w + 0.5) * cell, y: (Math.floor(i / w) + 0.5) * cell, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.15 * cell / 20, life: 1, colour: colour(p.color) })
            }
          }
          if (cells.length >= 10) shake = Math.max(shake, 0.6)
        }
      }
      previous = [...next.board.owner]
      view = next
      if (!ready) return
      if (resizedBoard) size()
      else { drawStatic(); drawHeads(); drawHover() }
    },
    shake(amount = 1) { if (!reduce.matches) shake = Math.max(shake, amount) },
    pause() { if (ready) app.ticker.stop() },
    resume() { if (ready) app.ticker.start() },
    zoomBy(change: number) { if (ready) setZoom(step + change) },
    destroy() { dead = true; resized.disconnect(); removeEventListener('resize', size); host.removeEventListener('wheel', wheel); if (ready) app.destroy(true, { children: true }) },
  }
}
