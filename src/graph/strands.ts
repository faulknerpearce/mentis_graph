import { forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force-3d'
import { nodeSize } from './buildGraph'

/**
 * Strands force approx of Mentis-Colours.html: sequence pulls hard and
 * references tug lightly. Overlaps are then pushed apart to the HTML's
 * a.r+b.r+6.2 gap.
 */
export const STRANDS = {
  charge: -48,
  range: 520,
  distance: 22,
  sequence: 0.78,
  crossLink: 0.12,
  pullX: 0.0016,
  pullY: 0.01,
  /** Half of HTML's 6.2 surface gap, added to each node's visual radius. */
  pad: 3.1,
  /** Passes of the final overlap push, as in the HTML's separate(). */
  separatePasses: 14,
  /** Barnes-Hut accuracy of the repulsion; higher is faster and rougher. */
  theta: 1.2,
  /** Multiplier on the HTML radius so hubs read clearly once the view is fitted. */
  radiusScale: 2.8,
} as const

/** Length of the build animation, as in Mentis-Colours.html. */
export const BUILD_MS = 3900
/**
 * How far thoughts move on each leg between pictures, as a share of the
 * layout's mean radius, measured from Mentis-Colours.html's stored frames.
 */
const LEG_MOTION = [0.154, 0.1284, 0.0782, 0.0528, 0.0334, 0.0166, 0.0098, 0.0034]
/** Pictures of the settling layout kept for the build, first to settled. */
const SNAPSHOTS = LEG_MOTION.length + 1
/** Snapshot stages per unit of build time, as in the HTML. */
const STAGE_RATE = 9.6

/** Share of the build over which thoughts are born, in data order. */
const BIRTH_SPREAD = 0.26
/** Build progress a thought needs to arrive once born. */
const ARRIVAL_RATE = 2.2

/** Cooling to rest from a full and from a warm start. */
const COLD = { alpha: 1, decay: 0.023 }
const WARM = { alpha: 0.08, decay: 0.035 }
const ALPHA_MIN = 0.001

export interface StrandNode {
  id: string
  x?: number
  y?: number
  size: number
}

/** Half-axes of the ellipse a new layout's threads wander over. */
const SEED_SPREAD = { x: 1100, y: 620 }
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
 * thread that turns back before leaving the ellipse, so consecutive thoughts
 * start next to each other and the strands look organic from the first frame.
 */
export function seedPositions(count: number): { x: number; y: number }[] {
  const random = seededRandom(0x6d656e74)
  const positions: { x: number; y: number }[] = []
  let x = 0
  let y = 0
  let heading = random() * 2 * Math.PI
  for (let i = 0; i < count; i++) {
    heading += (random() - 0.5) * SEED_TURN
    const reach = (x / SEED_SPREAD.x) ** 2 + (y / SEED_SPREAD.y) ** 2
    if (reach > 0.8) {
      const home = Math.atan2(-y, -x)
      const turn = Math.atan2(Math.sin(home - heading), Math.cos(home - heading))
      heading += turn * Math.min(1, (reach - 0.8) * 1.5)
    }
    x += Math.cos(heading) * STRANDS.distance
    y += Math.sin(heading) * STRANDS.distance
    positions.push({ x, y })
  }
  return positions
}

/** Mentis-Colours.html node radius, scaled for the strands view. */
export function strandRadius(degree: number, importance: number | null | undefined): number {
  return nodeSize(degree, importance) * STRANDS.radiusScale
}

/**
 * Run the strands simulation to rest before anything is drawn, so the view
 * opens on the settled layout. A warm start keeps existing positions and
 * only relaxes the change.
 */
export function settleStrands<Node extends StrandNode, Link>(
  nodes: Node[],
  links: Link[],
  linkStrength: (link: Link) => number,
  warm: boolean,
): Float32Array[] | null {
  const { alpha, decay } = warm ? WARM : COLD
  const ticks = Math.ceil(Math.log(ALPHA_MIN / alpha) / Math.log(1 - decay))
  const simulation = forceSimulation<Node>(nodes, 2)
    .stop()
    .velocityDecay(0.38)
    .alpha(alpha)
    .alphaMin(ALPHA_MIN)
    .alphaDecay(decay)
    .force('x', forceX<Node>(0).strength(STRANDS.pullX))
    .force('y', forceY<Node>(0).strength(STRANDS.pullY))
    .force(
      'charge',
      forceManyBody<Node>().strength(STRANDS.charge).distanceMax(STRANDS.range).theta(STRANDS.theta),
    )
    .force(
      'link',
      forceLink<Node, Link>(links)
        .id((node) => node.id)
        .distance(STRANDS.distance)
        .strength(linkStrength),
    )
  const picture = () => {
    const frame = new Float32Array(nodes.length * 2)
    nodes.forEach((node, i) => {
      frame[2 * i] = node.x ?? 0
      frame[2 * i + 1] = node.y ?? 0
    })
    return frame
  }
  if (warm) {
    simulation.tick(ticks)
    separate(nodes)
    return null
  }
  // Keep a picture of every tick, then choose the ones whose spacing moves
  // thoughts as the HTML's frames do.
  const history = [picture()]
  for (let tick = 0; tick < ticks; tick++) {
    simulation.tick()
    history.push(picture())
  }
  separate(nodes)
  history.push(picture())
  return pickSnapshots(history)
}

/** Mean distance thoughts travel between two pictures. */
function meanMove(a: Float32Array, b: Float32Array): number {
  let total = 0
  for (let i = 0; i < a.length; i += 2) total += Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1])
  return total / (a.length / 2)
}

/**
 * Walk back from the settled picture, ending each leg once thoughts have
 * moved LEG_MOTION of the mean radius, so the build drifts like the HTML's.
 */
function pickSnapshots(history: Float32Array[]): Float32Array[] {
  const settled = history[history.length - 1]
  let radius = 0
  for (let i = 0; i < settled.length; i += 2) radius += Math.hypot(settled[i], settled[i + 1])
  radius /= settled.length / 2
  let current = history.length - 1
  const picks = [current]
  for (let leg = LEG_MOTION.length - 1; leg >= 0; leg--) {
    const target = LEG_MOTION[leg] * radius
    let earlier = Math.max(0, current - 1)
    while (earlier > 0 && meanMove(history[earlier], history[current]) < target) earlier--
    picks.unshift(earlier)
    current = earlier
  }
  return picks.map((index) => history[index])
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
 * it is born, 1 once it has arrived. `rank` is its position in data order
 * as a fraction of the thought count.
 */
export function arrival(t: number, rank: number): number {
  const progress = Math.max(0, Math.min(1, (t - rank * BIRTH_SPREAD) * ARRIVAL_RATE))
  return 1 - (1 - progress) ** 3
}

/**
 * Which two snapshots a thought is between at build time `t`, and how far
 * along that leg: the layout keeps settling while thoughts fly out.
 */
export function buildStage(t: number): { from: number; mix: number } {
  const stage = Math.min(SNAPSHOTS, t * STAGE_RATE)
  const from = Math.min(SNAPSHOTS - 2, Math.max(0, Math.floor(stage) - 1))
  return { from, mix: Math.max(0, Math.min(1, stage - from - 1)) }
}
