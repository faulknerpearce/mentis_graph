import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { forceCollide, forceX, forceY } from 'd3-force-3d'
import ForceGraph2D, {
  type ForceGraphMethods,
  type LinkObject,
  type NodeObject,
} from 'react-force-graph-2d'
import type { Theme } from '../hooks/useTheme'
import { linkEnd } from '../graph/buildGraph'
import { arrival, BUILD_MS, buildStage, seedPositions, settleStrands, STRANDS, strandRadius } from '../graph/strands'
import { TIMELINE_NODE_SIZE, type TimelineLayout } from '../graph/timeline'
import { CANVAS, withAlpha } from '../theme/palette'
import type { GraphLink, LayoutMode, MapData, MapNode } from '../types'
import { Icon } from './Icon'

export interface FocusRequest {
  id: string
  nonce: number
}

interface ThoughtGraphProps {
  data: MapData
  layout: LayoutMode
  /** Lane and time scale for the timeline layout; null in the others. */
  timeline: TimelineLayout | null
  selectedId: string | null
  /** Nodes outside this set are dimmed; null dims nothing. */
  highlight: Set<string> | null
  theme: Theme
  resetKey: number
  focus: FocusRequest | null
  onSelect: (node: MapNode | null) => void
}

type SimNode = MapNode & NodeObject
// The library cannot infer a node union, so it sees plain node objects and
// callbacks cast back to SimNode.
type FGData = { nodes: NodeObject[]; links: LinkObject[] }
type Position = { x: number; y: number }
type Hover = { node: MapNode; x: number; y: number }

interface TunableForce {
  strength?: (value: number | ((item: never) => number)) => TunableForce
  distance?: (value: number | ((item: never) => number)) => TunableForce
  distanceMax?: (value: number) => TunableForce
}

/** Max pointer travel (px) still counted as a click, not a pan. */
const CLICK_MOVE_TOLERANCE_PX = 6
/** Extra screen-space radius (px) around each node for easier targeting. */
const HIT_PADDING_PX = 12
/** Screen-space stroke widths, matching the Mentis-Colours prototype. */
const LINK_WIDTH = 0.85
const SELECTED_LINK_WIDTH = 1
/** Zoom level above which thought labels are drawn. */
const LABEL_ZOOM = 8
const TOPIC_LABEL_ZOOM = 0.7
/**
 * Simulation timing per layout. The strands layout is settled before it is
 * drawn (see settleStrands), so the library never ticks it; the topic map
 * cools slowly so every thought has time to reach its topic hub.
 */
const COOLING: Record<LayoutMode, { velocityDecay: number; alphaDecay: number; ticks: number }> = {
  network: { velocityDecay: 0.38, alphaDecay: 0.014, ticks: 0 },
  topics: { velocityDecay: 0.45, alphaDecay: 0.011, ticks: 640 },
  timeline: { velocityDecay: 0.6, alphaDecay: 0.1, ticks: 30 },
}

/**
 * The topic map gathers each thought round its topic hub; references never
 * pull because there are too many of them.
 */
const TOPIC_PHYSICS = {
  links: { session: [16, 0.2], lineage: [40, 0.1], reasoning: [40, 0.1], reference: [60, 0], sequence: [30, 0.1], topic: [18, 1] },
  charge: { topic: -2500, thought: -10, range: 180 },
  pull: 0.012,
} as const

/** Scratch positions reused while painting, so a frame allocates none. */
const nodePlace: Position = { x: 0, y: 0 }
const placeA: Position = { x: 0, y: 0 }
const placeB: Position = { x: 0, y: 0 }

/** Force-graph replaces string ends with live node objects once the sim starts. */
function endsOf(link: GraphLink): [SimNode, SimNode] | null {
  const source = link.source as unknown as SimNode
  const target = link.target as unknown as SimNode
  if (source?.x == null || target?.x == null) return null
  return [source, target]
}

/** Screen-space gap between lane labels and the canvas edge. */
const LANE_LABEL_INSET_PX = 14

export function ThoughtGraph({
  data,
  layout,
  timeline,
  selectedId,
  highlight,
  theme,
  resetKey,
  focus,
  onSelect,
}: ThoughtGraphProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined)
  // Rendered positions keyed by node id, captured during paint, so hit-testing
  // and data refreshes never depend on the library's internal node objects.
  const posRef = useRef(new Map<string, Position>())
  const nodesRef = useRef<SimNode[]>([])
  const lastResetKeyRef = useRef(resetKey)
  const needsFitRef = useRef(true)
  const lastLayoutRef = useRef(layout)
  // Build animation: thoughts are hidden until the settled layout is fitted,
  // then fly out from the centre in data order.
  const pendingBuildRef = useRef(false)
  const buildStartRef = useRef<number | null>(null)
  const buildTimerRef = useRef<number | undefined>(undefined)
  const buildTimeRef = useRef(1)
  const rankRef = useRef(new Map<string, number>())
  // Snapshots of the layout settling, indexed by node order, and the pair of
  // them the current frame sits between.
  const snapshotsRef = useRef<Float32Array[] | null>(null)
  const indexRef = useRef(new Map<string, number>())
  const stageRef = useRef({ from: 0, mix: 0 })
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect

  const [building, setBuilding] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [hover, setHover] = useState<Hover | null>(null)
  const palette = CANVAS[theme]
  const cooling = COOLING[layout]
  const hoveredId = hover?.node.id ?? null
  // As in the HTML, a hovered thought takes over from the selection as the
  // one whose links and neighbours are lit.
  const activeId = hoveredId ?? selectedId
  const tipWidthRef = useRef(0)

  // Count only links participating in the simulation.
  const linkCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const link of data.links) {
      for (const end of [linkEnd(link.source), linkEnd(link.target)]) {
        counts.set(end, (counts.get(end) ?? 0) + 1)
      }
    }
    return counts
  }, [data.links])

  const strands = layout === 'network'

  const hoverNeighbors = useMemo(() => {
    const ids = new Set<string>()
    if (!hoveredId) return ids
    for (const link of data.links) {
      const source = linkEnd(link.source)
      const target = linkEnd(link.target)
      if (source === hoveredId) ids.add(target)
      else if (target === hoveredId) ids.add(source)
    }
    return ids
  }, [data.links, hoveredId])

  // Preserve simulation positions across data refreshes.
  const graphData = useMemo(() => {
    let rebuild = false
    if (nodesRef.current.length === 0) {
      needsFitRef.current = true
      rebuild = true
    }
    if (lastResetKeyRef.current !== resetKey) {
      posRef.current.clear()
      lastResetKeyRef.current = resetKey
      needsFitRef.current = true
      rebuild = true
    }
    if (lastLayoutRef.current !== layout) {
      lastLayoutRef.current = layout
      rebuild = true
    }
    // The strands view always opens on a fresh layout and plays the build.
    if (strands && rebuild) {
      posRef.current.clear()
      pendingBuildRef.current = true
    }
    const warm = posRef.current.size > 0
    const seeds = strands ? seedPositions(data.nodes.length) : []
    const nodes = data.nodes.map((n, i) => {
      const pos = posRef.current.get(n.id)
      const node = (pos ? { ...n, ...pos } : { ...n }) as SimNode
      if (strands && n.kind === 'thought') {
        node.size = strandRadius(linkCounts.get(n.id) ?? 0, n.thought.importance)
        if (!pos) Object.assign(node, seeds[i])
      }
      // The timeline pins every thought to its slot in its day's stack.
      const slot = timeline && n.kind === 'thought' ? timeline.positions.get(n.id) : undefined
      if (slot) {
        node.x = node.fx = slot.x
        node.y = node.fy = slot.y
        node.size = TIMELINE_NODE_SIZE
      }
      return node
    })
    nodesRef.current = nodes
    // Thoughts are born oldest first across every chain, as the HTML's ids are
    // chronological, so chains grow together rather than one after another.
    const thoughts = nodes
      .filter((n) => n.kind === 'thought')
      .sort((a, b) => a.time - b.time || a.index - b.index)
    rankRef.current = new Map(thoughts.map((n, i) => [n.id, i / thoughts.length]))
    indexRef.current = new Map(nodes.map((n, i) => [n.id, i]))
    const links = data.links.map((l) => ({ ...l }))
    snapshotsRef.current = null
    if (strands) {
      snapshotsRef.current = settleStrands(nodes, links, (l: GraphLink) => {
        if (l.category === 'sequence') return STRANDS.sequence
        const degree = Math.max(
          linkCounts.get(linkEnd(l.source)) ?? 1,
          linkCounts.get(linkEnd(l.target)) ?? 1,
        )
        return STRANDS.crossLink / Math.sqrt(degree)
      }, warm)
    }
    return { nodes, links }
  }, [data, layout, linkCounts, resetKey, strands, timeline])

  const mounted = size.width > 0
  useEffect(() => {
    const fg = fgRef.current
    // Strands are settled before drawing, so the library has nothing to run.
    if (!mounted || !fg || layout === 'network') return
    fg.d3Force('center', null)
    const charge = fg.d3Force('charge') as unknown as TunableForce | undefined
    const link = fg.d3Force('link') as unknown as TunableForce | undefined

    if (layout === 'timeline') {
      // Every thought is pinned, so no force needs to move anything.
      fg.d3Force('x', null)
      fg.d3Force('y', null)
      charge?.strength?.(0)
      link?.strength?.(0)
    } else {
      fg.d3Force('x', forceX<NodeObject>(0).strength(TOPIC_PHYSICS.pull))
      fg.d3Force('y', forceY<NodeObject>(0).strength(TOPIC_PHYSICS.pull))
      charge?.strength?.((n: SimNode) =>
        n.kind === 'topic' ? TOPIC_PHYSICS.charge.topic : TOPIC_PHYSICS.charge.thought,
      )
      charge?.distanceMax?.(TOPIC_PHYSICS.charge.range)
      link?.distance?.((l: GraphLink) => TOPIC_PHYSICS.links[l.category][0])
      link?.strength?.((l: GraphLink) => TOPIC_PHYSICS.links[l.category][1])
    }
    const collide = forceCollide<NodeObject>((node) => {
      const n = node as SimNode
      return n.size + (n.kind === 'topic' ? 18 : 8)
    }).iterations(2)
    fg.d3Force('collide', layout === 'timeline' ? null : collide)
    fg.d3ReheatSimulation()
  }, [graphData, layout, mounted])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      const width = Math.floor(rect.width)
      const height = Math.floor(rect.height)
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!focus) return
    const pos = posRef.current.get(focus.id)
    if (!pos) return
    const fg = fgRef.current
    fg?.centerAt(pos.x, pos.y, 950)
    fg?.zoom(Math.max(fg.zoom(), 2.4), 950)
  }, [focus])

  // Track whether the current gesture started on a node so pan cannot steal clicks.
  const pointerOnNodeRef = useRef(false)

  const nodeAtClient = useCallback(
    (clientX: number, clientY: number): SimNode | null => {
      const fg = fgRef.current
      const canvas = containerRef.current?.querySelector('canvas')
      if (!fg || !canvas) return null

      const rect = canvas.getBoundingClientRect()
      const sx = clientX - rect.left
      const sy = clientY - rect.top
      if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return null

      const { x, y } = fg.screen2GraphCoords(sx, sy)
      const pad = HIT_PADDING_PX / Math.max(fg.zoom(), 0.15)
      let best: SimNode | null = null
      let bestDist = Infinity
      for (const node of nodesRef.current) {
        const pos = posRef.current.get(node.id)
        if (!pos) continue
        const dist = Math.hypot(pos.x - x, pos.y - y)
        if (dist <= node.size + pad && dist < bestDist) {
          bestDist = dist
          best = node
        }
      }
      return best
    },
    [],
  )

  // Own click + hover handling: force-graph's pointer interaction fights pans.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    let down: { x: number; y: number; onNode: boolean } | null = null

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const onNode = Boolean(nodeAtClient(event.clientX, event.clientY))
      pointerOnNodeRef.current = onNode
      down = { x: event.clientX, y: event.clientY, onNode }
    }

    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0 || !down) return
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y)
      const startedOnNode = down.onNode
      down = null
      pointerOnNodeRef.current = false
      if (!startedOnNode && moved > CLICK_MOVE_TOLERANCE_PX) return
      onSelectRef.current(nodeAtClient(event.clientX, event.clientY))
    }

    const onPointerMove = (event: PointerEvent) => {
      if (down && !down.onNode) return
      const node = nodeAtClient(event.clientX, event.clientY)
      const rect = el.getBoundingClientRect()
      setHover(node ? { node, x: event.clientX - rect.left, y: event.clientY - rect.top } : null)
    }

    const onPointerLeave = () => setHover(null)
    const onPointerCancel = () => {
      down = null
      pointerOnNodeRef.current = false
    }

    el.addEventListener('pointerdown', onPointerDown, true)
    el.addEventListener('pointerup', onPointerUp)
    el.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerleave', onPointerLeave)
    el.addEventListener('pointercancel', onPointerCancel)
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true)
      el.removeEventListener('pointerup', onPointerUp)
      el.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerleave', onPointerLeave)
      el.removeEventListener('pointercancel', onPointerCancel)
    }
  }, [nodeAtClient])

  const allowPan = useCallback(
    (event: MouseEvent | TouchEvent) => {
      // Block pan while interacting with a node so selection never shifts the camera.
      if (pointerOnNodeRef.current) return false
      const point = 'clientX' in event ? event : (event.touches[0] ?? event.changedTouches[0])
      if (!point) return true
      return nodeAtClient(point.clientX, point.clientY) == null
    },
    [nodeAtClient],
  )

  const isDimmed = useCallback(
    (id: string) => Boolean(highlight && !highlight.has(id)),
    [highlight],
  )

  /**
   * Where a thought is drawn, written into `out`; false while it is unborn.
   * During the build it follows its own path through the layout snapshots and
   * flies out from the centre; otherwise it sits at its settled spot.
   */
  const placeInto = useCallback(
    (n: SimNode, out: Position): boolean => {
      const t = buildTimeRef.current
      if (!strands || n.kind !== 'thought' || t >= 1) {
        out.x = n.x ?? 0
        out.y = n.y ?? 0
        return true
      }
      const flight = arrival(t, rankRef.current.get(n.id) ?? 0)
      if (flight === 0) return false
      const snapshots = snapshotsRef.current
      const i = indexRef.current.get(n.id)
      let x = n.x ?? 0
      let y = n.y ?? 0
      if (snapshots && i !== undefined) {
        const { from, mix } = stageRef.current
        const a = snapshots[from]
        const b = snapshots[from + 1]
        x = a[2 * i] + (b[2 * i] - a[2 * i]) * mix
        y = a[2 * i + 1] + (b[2 * i + 1] - a[2 * i + 1]) * mix
      }
      out.x = x * flight
      out.y = y * flight
      return true
    },
    [strands],
  )

  const font = useCallback(
    (px: number) => palette.labelFont.replace('1em', `${px}px`),
    [palette],
  )

  const paintNode = useCallback(
    (node: NodeObject, ctx: CanvasRenderingContext2D, scale: number) => {
      const n = node as SimNode
      posRef.current.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 })
      if (!placeInto(n, nodePlace)) return
      const { x, y } = nodePlace

      const selected = n.id === selectedId
      const hovered = n.id === hoveredId
      const dimmed = isDimmed(n.id)
      const neighbor = hoveredId
        ? hoverNeighbors.has(n.id) && hoverNeighbors.size < 10
        : Boolean(selectedId) &&
          Boolean(highlight?.has(n.id)) &&
          !selected &&
          (highlight?.size ?? 0) < 12

      if (n.kind === 'topic') {
        const alpha = dimmed ? palette.dimOpacity : 1
        ctx.beginPath()
        ctx.arc(x, y, n.size, 0, 2 * Math.PI)
        ctx.fillStyle = withAlpha(palette.topicFill, alpha)
        ctx.fill()
        ctx.lineWidth = (selected || hovered ? 1.6 : 1) / scale
        ctx.strokeStyle = withAlpha(n.color, alpha)
        ctx.stroke()
        if (scale >= TOPIC_LABEL_ZOOM || selected) {
          ctx.font = font(Math.max(11 / scale, 2.6))
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillStyle = withAlpha(palette.label, alpha)
          ctx.fillText(n.title, x, y)
        }
        return
      }

      // Mentis-Colours.html orb: flat fill only. No version rings, no contested halo.
      const retired = n.status === 'retired'
      const active = n.id === activeId
      const radius = n.size + (active ? 1 : 0)
      const alpha = dimmed ? palette.dimOpacity * (retired ? 0.6 : 1) : retired ? 0.6 : 1

      ctx.beginPath()
      ctx.arc(x, y, radius, 0, 2 * Math.PI)
      if (retired) {
        ctx.lineWidth = Math.max(0.8, radius * 0.28)
        ctx.strokeStyle = withAlpha(n.color, alpha)
        ctx.stroke()
      } else {
        ctx.fillStyle = withAlpha(n.color, alpha)
        ctx.fill()
      }

      // HTML draws an accent ring for the active node, and a thin white one for
      // its neighbours only when fewer than 10 are lit.
      if (active || neighbor) {
        ctx.beginPath()
        ctx.arc(x, y, radius + 3 / scale, 0, 2 * Math.PI)
        ctx.strokeStyle = active ? palette.selectedStroke : 'rgba(255, 255, 255, 0.6)'
        ctx.lineWidth = 1.2 / scale
        ctx.stroke()
      }

      if (scale >= LABEL_ZOOM && (layout !== 'timeline' || selected)) {
        ctx.font = font(11 / scale)
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.fillStyle = dimmed ? withAlpha(palette.label, palette.dimOpacity) : palette.label
        ctx.fillText(`#${n.index} · ${n.thoughtType}`, x, y + radius + 1.5)
      }
    },
    [selectedId, hoveredId, activeId, hoverNeighbors, isDimmed, highlight, palette, font, layout, placeInto],
  )

  const touchesActive = useCallback(
    (l: GraphLink) =>
      activeId != null && (linkEnd(l.source) === activeId || linkEnd(l.target) === activeId),
    [activeId],
  )

  /** Lane bands and month gridlines, drawn beneath the nodes. */
  const paintLanes = useCallback(
    (ctx: CanvasRenderingContext2D, scale: number) => {
      if (!timeline) return
      const { left, right, top, bottom } = timeline
      ctx.save()
      let shade = false
      for (const lane of timeline.lanes.values()) {
        if (shade) {
          ctx.fillStyle = withAlpha(palette.label, 0.035)
          ctx.fillRect(left - 40, lane.y - lane.height / 2 - 13, right - left + 80, lane.height + 26)
        }
        shade = !shade
      }
      ctx.strokeStyle = withAlpha(palette.label, 0.12)
      ctx.lineWidth = 1 / scale
      for (const tick of timeline.ticks) {
        ctx.beginPath()
        ctx.moveTo(tick.x, top - 24)
        ctx.lineTo(tick.x, bottom + 12)
        ctx.stroke()
      }
      ctx.restore()
    },
    [timeline, palette],
  )

  /** Keep each chain name visible as its lane scrolls. */
  const paintLaneLabels = useCallback(
    (ctx: CanvasRenderingContext2D, scale: number) => {
      if (!timeline) return
      const fg = fgRef.current
      const visibleLeft = fg ? fg.screen2GraphCoords(LANE_LABEL_INSET_PX, 0).x : timeline.left
      const labelX = Math.max(timeline.left - 34, visibleLeft)
      const px = Math.max(11 / scale, 3)
      ctx.save()
      ctx.font = palette.labelFont.replace('1em', `${px}px`).replace('500', '600')
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3 / scale
      ctx.strokeStyle = withAlpha(palette.background, 0.85)
      ctx.fillStyle = palette.label
      for (const lane of timeline.lanes.values()) {
        const y = lane.y - lane.height / 2 - 2
        ctx.strokeText(lane.chain, labelX, y)
        ctx.fillText(lane.chain, labelX, y)
      }
      ctx.font = palette.labelFont.replace('1em', `${Math.max(10 / scale, 2.6)}px`)
      ctx.fillStyle = withAlpha(palette.label, 0.75)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      for (const tick of timeline.ticks) {
        ctx.fillText(tick.label, tick.x, timeline.top - 28)
      }
      ctx.restore()
    },
    [timeline, palette],
  )

  const resolveLinkColor = useCallback(
    (link: GraphLink, dimmed: boolean) => {
      if (touchesActive(link)) {
        return withAlpha(theme === 'dark' ? '#ffffff' : '#04110f', 0.68)
      }
      return dimmed ? withAlpha(link.color, palette.dimOpacity * 0.85) : link.color
    },
    [palette, theme, touchesActive],
  )

  /**
   * Mentis-Colours.html paint: one batched path per layer, round caps, light
   * quadratic bend. Selected links stay straight and softer white.
   */
  const paintLinks = useCallback(
    (ctx: CanvasRenderingContext2D, scale: number) => {
      if (!strands) return
      const selected: GraphLink[] = []
      const sequence: GraphLink[] = []
      const other: GraphLink[] = []
      for (const raw of graphData.links) {
        const link = raw as GraphLink
        const ends = endsOf(link)
        // A link appears once both of its thoughts are born.
        if (!ends || !placeInto(ends[0], placeA) || !placeInto(ends[1], placeB)) continue
        if (touchesActive(link)) selected.push(link)
        else if (link.category === 'sequence') sequence.push(link)
        else other.push(link)
      }

      const bendPath = (link: GraphLink, bend: number) => {
        const ends = endsOf(link)
        if (!ends) return
        const [a, b] = ends
        placeInto(a, placeA)
        placeInto(b, placeB)
        const { x: ax, y: ay } = placeA
        const { x: bx, y: by } = placeB
        const mx = (ax + bx) / 2 + (ay - by) * bend
        const my = (ay + by) / 2 + (bx - ax) * bend
        ctx.moveTo(ax, ay)
        ctx.quadraticCurveTo(mx, my, bx, by)
      }

      const strokeBatch = (links: GraphLink[], width: number, color: string, bend: number) => {
        if (!links.length) return
        ctx.beginPath()
        for (const link of links) bendPath(link, bend)
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.lineWidth = width / scale
        ctx.strokeStyle = color
        ctx.stroke()
      }

      const dimRest = selectedId != null
      strokeBatch(
        other,
        LINK_WIDTH,
        withAlpha(palette.label, dimRest ? 0.07 : 0.145),
        0.066,
      )
      strokeBatch(
        sequence,
        0.75,
        withAlpha(palette.label, dimRest ? 0.1 : 0.45),
        0.018,
      )

      if (selected.length) {
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.lineWidth = SELECTED_LINK_WIDTH / scale
        for (const link of selected) {
          const ends = endsOf(link)
          if (!ends) continue
          const [a, b] = ends
          const other = a.id === activeId ? b : a
          placeInto(a, placeA)
          placeInto(b, placeB)
          ctx.beginPath()
          ctx.moveTo(placeA.x, placeA.y)
          ctx.lineTo(placeB.x, placeB.y)
          ctx.strokeStyle = other.kind === 'thought' ? withAlpha(other.color, 0.73) : resolveLinkColor(link, false)
          ctx.stroke()
        }
      }
    },
    [placeInto, graphData.links, palette.label, resolveLinkColor, selectedId, activeId, strands, touchesActive],
  )

  const paintFrame = useCallback(
    (ctx: CanvasRenderingContext2D, scale: number) => {
      // Build progress for this frame, read by every node and link painted in it.
      const start = buildStartRef.current
      buildTimeRef.current = pendingBuildRef.current
        ? 0
        : start === null
          ? 1
          : Math.min(1, (performance.now() - start) / BUILD_MS)
      stageRef.current = buildStage(buildTimeRef.current)
      paintLanes(ctx, scale)
      paintLinks(ctx, scale)
    },
    [paintLanes, paintLinks],
  )

  const fitView = useCallback(
    (ms: number) => {
      const padding = Math.min(timeline ? 110 : 96, size.width / 5, size.height / 5)
      fgRef.current?.zoomToFit(ms, padding)
    },
    [timeline, size],
  )

  const startBuild = useCallback(() => {
    pendingBuildRef.current = false
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    buildStartRef.current = performance.now()
    setBuilding(true)
    window.clearTimeout(buildTimerRef.current)
    buildTimerRef.current = window.setTimeout(() => {
      buildStartRef.current = null
      setBuilding(false)
    }, BUILD_MS + 50)
  }, [])

  useEffect(() => () => window.clearTimeout(buildTimerRef.current), [])

  const handleEngineStop = useCallback(() => {
    if (!nodesRef.current.length) return
    // The settled strands layout is fitted at once, then built up in view.
    if (strands && pendingBuildRef.current) {
      needsFitRef.current = false
      fitView(0)
      startBuild()
      return
    }
    pendingBuildRef.current = false
    if (!needsFitRef.current) return
    needsFitRef.current = false
    fitView(900)
  }, [fitView, startBuild, strands])

  const zoomBy = (factor: number) => {
    const fg = fgRef.current
    if (fg) fg.zoom(fg.zoom() * factor, 450)
  }

  return (
    <div className={`graph-canvas${hover ? ' is-hovering-node' : ''}`} ref={containerRef}>
      {mounted && (
        <ForceGraph2D
          ref={fgRef}
          width={size.width}
          height={size.height}
          graphData={graphData as FGData}
          nodeId="id"
          backgroundColor={palette.background}
          nodeCanvasObjectMode={() => 'replace'}
          nodeCanvasObject={paintNode}
          onRenderFramePre={paintFrame}
          onRenderFramePost={paintLaneLabels}
          linkVisibility={() => !strands}
          linkCurvature={0}
          linkColor={(link) => {
            const l = link as GraphLink
            const dimmed =
              selectedId != null ||
              Boolean(highlight && !highlight.has(linkEnd(l.source)) && !highlight.has(linkEnd(l.target)))
            return resolveLinkColor(l, dimmed)
          }}
          linkWidth={(link) =>
            touchesActive(link as GraphLink) ? SELECTED_LINK_WIDTH : LINK_WIDTH
          }
          enableNodeDrag={false}
          enablePointerInteraction={false}
          enablePanInteraction={allowPan}
          onEngineStop={handleEngineStop}
          cooldownTicks={cooling.ticks}
          autoPauseRedraw={!building}
          d3VelocityDecay={cooling.velocityDecay}
          d3AlphaDecay={cooling.alphaDecay}
          minZoom={0.05}
          maxZoom={12}
        />
      )}

      {hover && (
        <div
          className="node-tip"
          ref={(el) => {
            if (el) tipWidthRef.current = el.offsetWidth
          }}
          style={{
            transform: `translate(${Math.max(0, Math.min(size.width - tipWidthRef.current, hover.x + 12))}px, ${Math.max(0, hover.y - 36)}px)`,
          }}
        >
          {hover.node.kind === 'topic'
            ? `${hover.node.title} · ${hover.node.count} memories`
            : `${hover.node.thoughtType} #${hover.node.index} · ${linkCounts.get(hover.node.id) ?? 0} links`}
        </div>
      )}

      <div className="zoom-controls glass">
        <button type="button" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out" title="Zoom out">
          <Icon name="minus" />
        </button>
        <button type="button" onClick={() => zoomBy(1.4)} aria-label="Zoom in" title="Zoom in">
          <Icon name="plus" />
        </button>
        <button type="button" onClick={() => fitView(900)} aria-label="Fit to screen" title="Fit to screen">
          <Icon name="fit" />
        </button>
      </div>
    </div>
  )
}
