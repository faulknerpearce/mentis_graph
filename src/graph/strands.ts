import { forceLink, forceManyBody, forceSimulation, forceX, forceY, forceZ } from 'd3-force-3d'
import type { GraphLink } from '../types'
import { linkEnd, nodeSize } from './buildGraph'

/**
 * Strands force approx of Mentis-Colours.html: sequence pulls hard and
 * references tug lightly. The pull to the centre is the same on every axis, so
 * the graph grows round. Overlaps are then pushed apart to the HTML's
 * a.r+b.r+6.2 gap.
 */
export const STRANDS = {
  charge: -48,
  range: 520,
  distance: 22,
  sequence: 0.78,
  crossLink: 0.12,
  pull: 0.007,
  /** Half of HTML's 6.2 surface gap, added to each node's visual radius. */
  pad: 3.1,
  /** Passes of the final overlap push, as in the HTML's separate(). */
  separatePasses: 14,
  /** Barnes-Hut accuracy of the repulsion; higher is faster and rougher. */
  theta: 1.2,
  /** Multiplier on the HTML radius so hubs read clearly once the view is fitted. */
  radiusScale: 2.8,
} as const

/** Cooling to rest from a full and from a warm start. */
const COLD = { alpha: 1, decay: 0.023 }
const WARM = { alpha: 0.08, decay: 0.035 }
const ALPHA_MIN = 0.001

export type Dimensions = 2 | 3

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

/** Radius of the disc or ball a new layout's threads wander over. */
const SEED_RADIUS: Record<Dimensions, number> = { 2: 820, 3: 380 }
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
 * thread that turns back before leaving the disc (or ball), so consecutive
 * thoughts start next to each other and the strands look organic.
 */
export function seedPositions(count: number, dimensions: Dimensions = 2): Point[] {
  const random = seededRandom(0x6d656e74)
  const radius = SEED_RADIUS[dimensions]
  const positions: Point[] = []
  let x = 0
  let y = 0
  let z = 0
  let heading = random() * 2 * Math.PI
  let climb = 0
  for (let i = 0; i < count; i++) {
    heading += (random() - 0.5) * SEED_TURN
    if (dimensions === 3) climb = Math.max(-1.2, Math.min(1.2, climb + (random() - 0.5) * SEED_TURN))
    const reach = (x * x + y * y + z * z) / (radius * radius)
    if (reach > 0.8) {
      const pull = Math.min(1, (reach - 0.8) * 1.5)
      // The thread walks the x/y plane in 2D and the x/z ground plane in 3D.
      const home = dimensions === 3 ? Math.atan2(-z, -x) : Math.atan2(-y, -x)
      heading += Math.atan2(Math.sin(home - heading), Math.cos(home - heading)) * pull
      if (dimensions === 3) climb += (Math.atan2(-y, Math.hypot(x, z)) - climb) * pull
    }
    const step = STRANDS.distance * Math.cos(climb)
    x += Math.cos(heading) * step
    if (dimensions === 3) {
      y += Math.sin(climb) * STRANDS.distance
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
 * and only relaxes the change.
 */
export function settleStrands<Node extends StrandNode>(
  nodes: Node[],
  links: GraphLink[],
  linkCounts: Map<string, number>,
  { warm, dimensions = 2 }: { warm: boolean; dimensions?: Dimensions },
): void {
  const { alpha, decay } = warm ? WARM : COLD
  const ticks = Math.ceil(Math.log(ALPHA_MIN / alpha) / Math.log(1 - decay))
  const strength = (link: GraphLink) => {
    if (link.category === 'sequence') return STRANDS.sequence
    const degree = Math.max(
      linkCounts.get(linkEnd(link.source)) ?? 1,
      linkCounts.get(linkEnd(link.target)) ?? 1,
    )
    return STRANDS.crossLink / Math.sqrt(degree)
  }
  const simulation = forceSimulation<Node>(nodes, dimensions)
    .stop()
    .velocityDecay(0.38)
    .alpha(alpha)
    .alphaMin(ALPHA_MIN)
    .alphaDecay(decay)
    .force('x', forceX<Node>(0).strength(STRANDS.pull))
    .force('y', forceY<Node>(0).strength(STRANDS.pull))
    .force('z', dimensions === 3 ? forceZ<Node>(0).strength(STRANDS.pull) : null)
    .force(
      'charge',
      forceManyBody<Node>().strength(STRANDS.charge).distanceMax(STRANDS.range).theta(STRANDS.theta),
    )
    .force(
      'link',
      forceLink<Node, GraphLink>(links)
        .id((node) => node.id)
        .distance(STRANDS.distance)
        .strength(strength),
    )
  simulation.tick(ticks)
  // Overlap only reads as overlap on a flat layout; a ball is seen through.
  if (dimensions === 2) separate(nodes)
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
