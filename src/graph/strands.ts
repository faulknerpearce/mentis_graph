import { forceLink, forceManyBody, forceSimulation, forceX, forceY, forceZ } from 'd3-force-3d'
import type { GraphLink } from '../types'
import { linkEnd, nodeSize } from './buildGraph'

/**
 * Strands force approx of Mentis-Colours.html: sequence pulls hard and
 * references tug lightly. Overlaps are then pushed apart to the HTML's
 * a.r+b.r+6.2 gap.
 */
export const STRANDS = {
  sequence: 0.78,
  /** Half of HTML's 6.2 surface gap, added to each node's visual radius. */
  pad: 3.1,
  /** Passes of the final overlap push, as in the HTML's separate(). */
  separatePasses: 14,
  /** Barnes-Hut accuracy of the repulsion; higher is faster and rougher. */
  theta: 1.2,
  /** Multiplier on the HTML radius so hubs read clearly once the view is fitted. */
  radiusScale: 2.8,
} as const

export type Dimensions = 2 | 3

/**
 * Forces per layout. The flat one is a wide oval: the pull down is stronger
 * than the pull sideways, and references draw related thoughts into clusters.
 * The 3D ball is pulled the same on every axis.
 */
const FORCES = {
  2: { pullX: 0.0015, pullY: 0.008, charge: -52, range: 600, distance: 22, crossLink: 0.09 },
  3: { pullX: 0.0056, pullY: 0.0056, charge: -106, range: 884, distance: 37, crossLink: 0.12 },
} as const

/** Length of the build animation. */
export const BUILD_MS = 4600
/**
 * How far thoughts drift while the build plays, as a share of the layout's
 * mean radius: the sum of the legs between Mentis-Colours.html's stored frames.
 */
const DRIFT = 0.58
/** Pictures of the settling layout kept for the build, evenly spaced in drift. */
const SNAPSHOTS = 16

/** Share of the build over which thoughts are born, in data order. */
const BIRTH_SPREAD = 0.3
/** Build progress a thought needs to arrive once born. */
const ARRIVAL_RATE = 1.7

/** Cooling to rest from a full and from a warm start. */
const COLD = { alpha: 1, decay: 0.023 }
const WARM = { alpha: 0.08, decay: 0.035 }
const ALPHA_MIN = 0.001

export interface StrandNode {
  id: string
  x?: number
  y?: number
  z?: number
  size: number
}

export interface Point {
  x: number
  y: number
  z: number
}

/** Half-axes of the oval or ball a new layout's threads wander over. */
const SEED_SPREAD = { 2: { x: 1100, y: 620 }, 3: { x: 380, y: 380 } } as const
/** Spacing of consecutive thoughts in a new layout. */
const SEED_STEP = 22
/** Most a thread turns per thought, in radians. */
const SEED_TURN = 0.9

/** Small seeded generator, so a layout opens the same way every time. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Starting spots for `count` thoughts in node order: one smooth wandering
 * thread that turns back before leaving the oval (or ball), so consecutive
 * thoughts start next to each other and the strands look organic.
 */
export function seedPositions(count: number, dimensions: Dimensions = 2): Point[] {
  const random = seededRandom(0x6d656e74)
  const spread = SEED_SPREAD[dimensions]
  const positions: Point[] = []
  let x = 0
  let y = 0
  let z = 0
  let heading = random() * 2 * Math.PI
  let climb = 0
  for (let i = 0; i < count; i++) {
    heading += (random() - 0.5) * SEED_TURN
    if (dimensions === 3) climb = Math.max(-1.2, Math.min(1.2, climb + (random() - 0.5) * SEED_TURN))
    const reach = (x / spread.x) ** 2 + (y / spread.y) ** 2 + (z / spread.x) ** 2
    if (reach > 0.8) {
      const pull = Math.min(1, (reach - 0.8) * 1.5)
      // The thread walks the x/y plane in 2D and the x/z ground plane in 3D.
      const home = dimensions === 3 ? Math.atan2(-z, -x) : Math.atan2(-y, -x)
      heading += Math.atan2(Math.sin(home - heading), Math.cos(home - heading)) * pull
      if (dimensions === 3) climb += (Math.atan2(-y, Math.hypot(x, z)) - climb) * pull
    }
    const step = SEED_STEP * Math.cos(climb)
    x += Math.cos(heading) * step
    if (dimensions === 3) {
      y += Math.sin(climb) * SEED_STEP
      z += Math.sin(heading) * step
    } else {
      y += Math.sin(heading) * step
    }
    positions.push({ x, y, z })
  }
  return positions
}

/** Mentis-Colours.html node radius, scaled for the strands view. */
export function strandRadius(degree: number, importance: number | null | undefined): number {
  return nodeSize(degree, importance) * STRANDS.radiusScale
}

/**
 * Run the strands simulation to rest before anything is drawn, so the view
 * knows where every thought is heading. A warm start keeps existing positions
 * and only relaxes the change. A cold start returns pictures of the layout
 * settling for the build to play, each three numbers per node.
 */
export function settleStrands<Node extends StrandNode>(
  nodes: Node[],
  links: GraphLink[],
  linkCounts: Map<string, number>,
  { warm, dimensions = 2 }: { warm: boolean; dimensions?: Dimensions },
): Float32Array[] | null {
  const { alpha, decay } = warm ? WARM : COLD
  const ticks = Math.ceil(Math.log(ALPHA_MIN / alpha) / Math.log(1 - decay))
  const forces = FORCES[dimensions]
  const strength = (link: GraphLink) => {
    if (link.category === 'sequence') return STRANDS.sequence
    const degree = Math.max(
      linkCounts.get(linkEnd(link.source)) ?? 1,
      linkCounts.get(linkEnd(link.target)) ?? 1,
    )
    return forces.crossLink / Math.sqrt(degree)
  }
  const simulation = forceSimulation<Node>(nodes, dimensions)
    .stop()
    .velocityDecay(0.38)
    .alpha(alpha)
    .alphaMin(ALPHA_MIN)
    .alphaDecay(decay)
    .force('x', forceX<Node>(0).strength(forces.pullX))
    .force('y', forceY<Node>(0).strength(forces.pullY))
    .force('z', dimensions === 3 ? forceZ<Node>(0).strength(forces.pullX) : null)
    .force(
      'charge',
      forceManyBody<Node>().strength(forces.charge).distanceMax(forces.range).theta(STRANDS.theta),
    )
    .force(
      'link',
      forceLink<Node, GraphLink>(links)
        .id((node) => node.id)
        .distance(forces.distance)
        .strength(strength),
    )
  const picture = () => {
    const frame = new Float32Array(nodes.length * 3)
    nodes.forEach((node, i) => frame.set([node.x ?? 0, node.y ?? 0, node.z ?? 0], 3 * i))
    return frame
  }
  // Overlap only reads as overlap on a flat layout; a ball is seen through.
  const finish = () => {
    if (dimensions === 2) separate(nodes)
  }
  if (warm) {
    simulation.tick(ticks)
    finish()
    return null
  }
  // Keep a picture of every tick, then choose the ones whose spacing moves
  // thoughts as the HTML's frames do.
  const history = [picture()]
  for (let tick = 0; tick < ticks; tick++) {
    simulation.tick()
    history.push(picture())
  }
  finish()
  history.push(picture())
  return pickSnapshots(history)
}

/** Mean distance thoughts travel between two pictures. */
function meanMove(a: Float32Array, b: Float32Array): number {
  let total = 0
  for (let i = 0; i < a.length; i += 3) {
    total += Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2])
  }
  return total / (a.length / 3)
}

/**
 * Pictures from the end of the history, spaced so that thoughts move the same
 * distance on average between each pair: the build then sets the pace alone.
 */
function pickSnapshots(history: Float32Array[]): Float32Array[] {
  const settled = history[history.length - 1]
  let radius = 0
  for (let i = 0; i < settled.length; i += 3) radius += Math.hypot(settled[i], settled[i + 1], settled[i + 2])
  radius /= settled.length / 3

  // Distance still to travel from each picture to the settled one.
  const left = new Array<number>(history.length).fill(0)
  for (let i = history.length - 2; i >= 0; i--) left[i] = left[i + 1] + meanMove(history[i], history[i + 1])
  const total = Math.min(left[0], DRIFT * radius)

  let next = 1
  return Array.from({ length: SNAPSHOTS }, (_, k) => {
    const target = total * (1 - k / (SNAPSHOTS - 1))
    while (next < history.length - 1 && left[next] > target) next++
    const span = left[next - 1] - left[next]
    const mix = span > 0 ? Math.max(0, Math.min(1, (left[next - 1] - target) / span)) : 1
    const a = history[next - 1]
    return history[next].map((value, i) => a[i] + (value - a[i]) * mix)
  })
}

/** Push overlapping thoughts apart, binning them on a grid like the HTML's separate(). */
function separate(nodes: StrandNode[]): void {
  let widest = 0
  for (const node of nodes) widest = Math.max(widest, node.size + STRANDS.pad)
  const cell = 2 * widest
  const key = (cx: number, cy: number) => (cx + 4096) * 8192 + (cy + 4096)
  for (let pass = 0; pass < STRANDS.separatePasses; pass++) {
    const bins = new Map<number, StrandNode[]>()
    for (const a of nodes) {
      const cx = Math.floor(a.x! / cell)
      const cy = Math.floor(a.y! / cell)
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (const b of bins.get(key(cx + ox, cy + oy)) ?? []) {
            const dx = a.x! - b.x!
            const dy = a.y! - b.y!
            const distance = Math.hypot(dx, dy)
            const gap = a.size + b.size + 2 * STRANDS.pad - distance
            if (gap <= 0) continue
            const move = (gap * 0.5) / (distance || 1)
            a.x! += dx * move
            a.y! += dy * move
            b.x! -= dx * move
            b.y! -= dy * move
          }
        }
      }
      const own = key(cx, cy)
      const bin = bins.get(own)
      if (bin) bin.push(a)
      else bins.set(own, [a])
    }
  }
}

/**
 * How far along its flight a thought is at build time `t` (0 to 1): 0 before
 * it is born, 1 once it has arrived. It eases away and eases to rest. `rank`
 * is its position in data order as a fraction of the thought count.
 */
export function arrival(t: number, rank: number): number {
  const p = Math.max(0, Math.min(1, (t - rank * BIRTH_SPREAD) * ARRIVAL_RATE))
  return p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2
}

/**
 * Which two of `count` pictures the layout is between at build time `t`, and
 * how far along that leg. The drift is quickest early and dies away.
 */
export function buildStage(t: number, count: number): { from: number; mix: number } {
  const stage = (1 - (1 - Math.max(0, Math.min(1, t))) ** 2.4) * (count - 1)
  const from = Math.min(count - 2, Math.floor(stage))
  return { from, mix: stage - from }
}

/**
 * Where the settling layout has thought `i` at build time `t`, pulled towards
 * the centre by `flight`, on a curve through the pictures so it never changes
 * course abruptly. Without pictures it flies straight to `rest`.
 */
function alongSnapshots(
  snapshots: Float32Array[] | null,
  i: number,
  rest: Point,
  t: number,
  flight: number,
  out: Point,
): void {
  if (!snapshots) {
    out.x = rest.x * flight
    out.y = rest.y * flight
    out.z = rest.z * flight
    return
  }
  const { from, mix } = buildStage(t, snapshots.length)
  const last = snapshots.length - 1
  const a = snapshots[Math.max(0, from - 1)]
  const b = snapshots[from]
  const c = snapshots[from + 1]
  const d = snapshots[Math.min(last, from + 2)]
  const along = (k: number) =>
    flight *
    (b[k] +
      0.5 *
        mix *
        (c[k] - a[k] +
          mix * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + mix * (3 * (b[k] - c[k]) + d[k] - a[k]))))
  out.x = along(3 * i)
  out.y = along(3 * i + 1)
  out.z = along(3 * i + 2)
}

/**
 * Where thought `i` is at build time `t`, written into `out`; false while it
 * is unborn. It flies out from the centre while the layout settles under it.
 */
export function buildPosition(
  snapshots: Float32Array[] | null,
  i: number,
  rest: Point,
  t: number,
  rank: number,
  out: Point,
): boolean {
  const flight = arrival(t, rank)
  if (flight === 0) return false
  alongSnapshots(snapshots, i, rest, t, flight, out)
  return true
}

/** Length of the flat view's build. */
export const SCATTER_MS = 5550
/** Share of its flight a thought must have flown before its links are drawn. */
export const SCATTER_LINKED = 0.79

/** A fixed pseudo-random share for thought `i`. */
function shareOf(i: number, salt: number): number {
  const value = Math.sin((i + 1) * salt) * 43758.5453
  return value - Math.floor(value)
}

/**
 * The flat view's build: like `buildPosition`, but each thought sets off and
 * travels on its own timing, half by age and half by chance. Returns how far
 * through its flight it is, 0 while unborn.
 */
export function scatterPosition(
  snapshots: Float32Array[] | null,
  i: number,
  rest: Point,
  t: number,
  rank: number,
  out: Point,
): number {
  if (t >= 1) {
    out.x = rest.x
    out.y = rest.y
    out.z = rest.z
    return 1
  }
  const own = shareOf(i, 12.9898) * 0.52
  const delay = (rank * 0.3 + own) / 2
  const span = (1 / 1.7 + 0.34 + shareOf(i, 78.233) * 0.14) / 2
  const progress = Math.max(0, Math.min(1, (t - delay) / span))
  if (progress === 0) return 0
  const flight = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2
  const local = Math.max(0, (t - own / 2) / (1 - own / 2))
  alongSnapshots(snapshots, i, rest, local, flight, out)
  return progress
}

/**
 * How strongly links show at build time `t`: chains join on the way out, and
 * cross-links fade in at the end.
 */
export function scatterInk(t: number): { chains: number; cross: number } {
  const fade = (from: number, length: number) => Math.max(0, Math.min(1, (t - from) / length))
  return { chains: fade(0.2, 0.5), cross: fade(0.68, 0.32) }
}
