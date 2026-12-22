import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import ForceGraph2D, {
  type ForceGraphMethods,
  type LinkObject,
  type NodeObject,
} from 'react-force-graph-2d'
import type { Theme } from '../hooks/useTheme'
import { linkEnd } from '../graph/buildGraph'
import { rubberBand, snapBack, SNAP_MS } from '../graph/spring'
import {
  SCATTER_LINKED,
  SCATTER_MS,
  scatterInk,
  scatterPosition,
  seedPositions,
  settleStrands,
  strandRadius,
} from '../graph/strands'
import { TIMELINE_NODE_SIZE, type TimelineLayout } from '../graph/timeline'
import { CANVAS, withAlpha } from '../theme/palette'
import type { GraphData, GraphLink, GraphNode, LayoutMode } from '../types'
import { NodeTip, ZoomControls } from './GraphChrome'

export interface FocusRequest {
  id: string
  nonce: number
}

interface ThoughtGraphProps {
  data: GraphData
  layout: Exclude<LayoutMode, 'space'>
  /** Lane and time scale for the timeline layout; null in the others. */
  timeline: TimelineLayout | null
  selectedId: string | null
  /** Nodes outside this set are dimmed; null dims nothing. */
  highlight: Set<string> | null
  theme: Theme
  resetKey: number
  focus: FocusRequest | null
  onSelect: (node: GraphNode | null) => void
}

type SimNode = GraphNode & NodeObject
// The library cannot infer a node union, so it sees plain node objects and
// callbacks cast back to SimNode.
type FGData = { nodes: NodeObject[]; links: LinkObject[] }
type Position = { x: number; y: number }
type Hover = { node: GraphNode; x: number; y: number }
/** A grabbed thought and the neighbours it tows, each with its resting spot. */
interface Tug {
  id: string
  /** The thoughts linked to the grabbed one. */
  linked: Set<string>
  parts: { node: SimNode; home: Position; share: number }[]
  offset: Position
}

/** Max pointer travel (px) still counted as a click, not a pan. */
const CLICK_MOVE_TOLERANCE_PX = 6
/** Extra screen-space radius (px) around each node for easier targeting. */
const HIT_PADDING_PX = 12
/** Screen-space stroke widths, matching the Mentis-Colours prototype. */
const LINK_WIDTH = 0.85
const SELECTED_LINK_WIDTH = 1
/** A dragged thought's links, and how far they bow against the pull. */
const PULLED_LINK_WIDTH = 1.2
const PULLED_BEND = 0.6
/** Zoom level above which thought labels are drawn. */
const LABEL_ZOOM = 8
/** Furthest a dragged thought stretches from home, in screen pixels. */
const STRETCH_PX = 90
/** How much of a drag its direct neighbours follow. */
const TOW_SHARE = 0.22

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
  // then fly out from the centre, each on its own timing.
  const pendingBuildRef = useRef(false)
  const buildStartRef = useRef<number | null>(null)
  const buildTimerRef = useRef<number | undefined>(undefined)
  const elapsedRef = useRef(SCATTER_MS)
  const rankRef = useRef(new Map<string, number>())
  // Pictures of the layout settling, indexed by node order.
  const snapshotsRef = useRef<Float32Array[] | null>(null)
  const indexRef = useRef(new Map<string, number>())
  const tugRef = useRef<Tug | null>(null)
  const snapFrameRef = useRef(0)
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect

  const [building, setBuilding] = useState(false)
  const [tugging, setTugging] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [hover, setHover] = useState<Hover | null>(null)
  const palette = CANVAS[theme]
  const hoveredId = hover?.node.id ?? null
  // As in the HTML, a hovered thought takes over from the selection as the
  // one whose links and neighbours are lit.
  const activeId = hoveredId ?? selectedId

  /** Put every tugged thought back where it rests; safe to call mid-render. */
  const restoreTug = useCallback(() => {
    cancelAnimationFrame(snapFrameRef.current)
    for (const { node, home } of tugRef.current?.parts ?? []) {
      node.x = home.x
      node.y = home.y
      posRef.current.set(node.id, { ...home })
    }
    tugRef.current = null
  }, [])
  const releaseTug = useCallback(() => {
    restoreTug()
    setTugging(false)
  }, [restoreTug])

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
    restoreTug()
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
      if (strands) {
        node.size = strandRadius(linkCounts.get(n.id) ?? 0, n.thought.importance)
        if (!pos) Object.assign(node, seeds[i])
      }
      // The timeline pins every thought to its slot in its day's stack.
      const slot = timeline?.positions.get(n.id)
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
    const byAge = [...nodes].sort((a, b) => a.time - b.time || a.thought.index - b.thought.index)
    rankRef.current = new Map(byAge.map((n, i) => [n.id, i / byAge.length]))
    indexRef.current = new Map(nodes.map((n, i) => [n.id, i]))
    const links = data.links.map((l) => ({ ...l }))
    snapshotsRef.current = strands ? settleStrands(nodes, links, linkCounts, { warm }) : null
    return { nodes, links }
  }, [data, layout, linkCounts, resetKey, strands, timeline, restoreTug])

  // A data change drops any drag in progress.
  useEffect(() => setTugging(false), [graphData])

  const mounted = size.width > 0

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

  /** Stretch the grabbed thought, and a little of its neighbours, by a drag. */
  const stretch = useCallback((tug: Tug, x: number, y: number) => {
    tug.offset = { x, y }
    for (const { node, home, share } of tug.parts) {
      node.x = home.x + x * share
      node.y = home.y + y * share
    }
  }, [])

  const grab = useCallback(
    (node: SimNode): Tug => {
      releaseTug()
      const towed = new Set<string>()
      for (const link of data.links) {
        const source = linkEnd(link.source)
        const target = linkEnd(link.target)
        if (source === node.id) towed.add(target)
        else if (target === node.id) towed.add(source)
      }
      // The drawn objects: nodesRef can hold a copy React has discarded.
      const parts = (graphData.nodes as SimNode[])
        .filter((n) => n.id === node.id || towed.has(n.id))
        .map((n) => ({
          node: n,
          home: { x: n.x ?? 0, y: n.y ?? 0 },
          share: n.id === node.id ? 1 : TOW_SHARE,
        }))
      const tug = { id: node.id, linked: towed, parts, offset: { x: 0, y: 0 } }
      tugRef.current = tug
      setTugging(true)
      return tug
    },
    [data.links, graphData, releaseTug],
  )

  /** Let go: the stretched thoughts wobble back home. */
  const letGo = useCallback(
    (tug: Tug) => {
      const { x, y } = tug.offset
      const start = performance.now()
      const step = () => {
        const elapsed = performance.now() - start
        if (elapsed >= SNAP_MS) {
          releaseTug()
          return
        }
        const left = snapBack(elapsed)
        stretch(tug, x * left, y * left)
        snapFrameRef.current = requestAnimationFrame(step)
      }
      snapFrameRef.current = requestAnimationFrame(step)
    },
    [releaseTug, stretch],
  )

  useEffect(() => () => cancelAnimationFrame(snapFrameRef.current), [])

  // Own click, drag and hover handling: force-graph's pointer interaction fights pans.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    let down: { x: number; y: number; node: SimNode | null; tug: Tug | null } | null = null

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const node = nodeAtClient(event.clientX, event.clientY)
      pointerOnNodeRef.current = Boolean(node)
      down = { x: event.clientX, y: event.clientY, node, tug: null }
    }

    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0 || !down) return
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y)
      const { node, tug } = down
      down = null
      pointerOnNodeRef.current = false
      if (tug) {
        letGo(tug)
        return
      }
      if (!node && moved > CLICK_MOVE_TOLERANCE_PX) return
      if (!el.contains(event.target as Node)) return
      onSelectRef.current(node ?? nodeAtClient(event.clientX, event.clientY))
    }

    const onPointerMove = (event: PointerEvent) => {
      if (down) {
        if (!down.node || buildStartRef.current !== null) return
        const dx = event.clientX - down.x
        const dy = event.clientY - down.y
        if (!down.tug && Math.hypot(dx, dy) <= CLICK_MOVE_TOLERANCE_PX) return
        down.tug ??= grab(down.node)
        const zoom = fgRef.current?.zoom() ?? 1
        const pull = rubberBand(dx, dy, STRETCH_PX)
        stretch(down.tug, pull.x / zoom, pull.y / zoom)
        setHover(null)
        return
      }
      if (!el.contains(event.target as Node)) return
      const node = nodeAtClient(event.clientX, event.clientY)
      const rect = el.getBoundingClientRect()
      setHover(node ? { node, x: event.clientX - rect.left, y: event.clientY - rect.top } : null)
    }

    const onPointerLeave = () => setHover(null)
    const onPointerCancel = () => {
      if (down?.tug) letGo(down.tug)
      down = null
      pointerOnNodeRef.current = false
    }

    el.addEventListener('pointerdown', onPointerDown, true)
    el.addEventListener('pointerleave', onPointerLeave)
    // On the window, so a drag that leaves the canvas still ends.
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointercancel', onPointerCancel)
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true)
      el.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointercancel', onPointerCancel)
    }
  }, [nodeAtClient, grab, stretch, letGo])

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
   * Where a thought is drawn, written into `out`. Returns how far through its
   * flight it is: 0 while unborn, 1 once settled.
   */
  const placeInto = useCallback(
    (n: SimNode, out: Position): number => {
      const rest = { x: n.x ?? 0, y: n.y ?? 0, z: 0 }
      const t = elapsedRef.current / SCATTER_MS
      const i = indexRef.current.get(n.id)
      if (!strands || t >= 1 || i === undefined) {
        out.x = rest.x
        out.y = rest.y
        return 1
      }
      const at = { x: 0, y: 0, z: 0 }
      const rank = rankRef.current.get(n.id) ?? 0
      const progress = scatterPosition(snapshotsRef.current, i, rest, t, rank, at)
      out.x = at.x
      out.y = at.y
      return progress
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
      const tug = tugRef.current
      const dimmed = isDimmed(n.id)
      // While a thought is dragged, every thought linked to it is ringed.
      const neighbor = tug
        ? tug.linked.has(n.id)
        : hoveredId
        ? hoverNeighbors.has(n.id) && hoverNeighbors.size < 10
        : Boolean(selectedId) &&
          Boolean(highlight?.has(n.id)) &&
          !selected &&
          (highlight?.size ?? 0) < 12

      // Mentis-Colours.html orb: flat fill only. No version rings, no contested halo.
      const retired = n.status === 'retired'
      const active = n.id === (tug?.id ?? activeId)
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
        ctx.fillText(`#${n.thought.index} · ${n.thoughtType}`, x, y + radius + 1.5)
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
      const pulled: GraphLink[] = []
      const tug = tugRef.current
      const sequence: GraphLink[] = []
      const other: GraphLink[] = []
      for (const raw of graphData.links) {
        const link = raw as GraphLink
        const ends = endsOf(link)
        // A link appears once both of its thoughts have nearly arrived.
        if (!ends) continue
        if (placeInto(ends[0], placeA) < SCATTER_LINKED) continue
        if (placeInto(ends[1], placeB) < SCATTER_LINKED) continue
        if (tug && (ends[0].id === tug.id || ends[1].id === tug.id)) pulled.push(link)
        else if (touchesActive(link)) selected.push(link)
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
      const ink = scatterInk(elapsedRef.current / SCATTER_MS)
      strokeBatch(
        other,
        LINK_WIDTH,
        withAlpha(palette.label, (dimRest ? 0.07 : 0.145) * ink.cross),
        0.066,
      )
      strokeBatch(
        sequence,
        0.75,
        withAlpha(palette.label, (dimRest ? 0.1 : 0.45) * ink.chains),
        0.018,
      )

      // A dragged thought's links trail behind the pull, so they bow and
      // wobble with it.
      if (tug) {
        ctx.lineCap = 'round'
        ctx.lineWidth = PULLED_LINK_WIDTH / scale
        for (const link of pulled) {
          const [a, b] = endsOf(link)!
          const far = a.id === tug.id ? b : a
          placeInto(a, placeA)
          placeInto(b, placeB)
          ctx.beginPath()
          ctx.moveTo(placeA.x, placeA.y)
          ctx.quadraticCurveTo(
            (placeA.x + placeB.x) / 2 - tug.offset.x * PULLED_BEND,
            (placeA.y + placeB.y) / 2 - tug.offset.y * PULLED_BEND,
            placeB.x,
            placeB.y,
          )
          ctx.strokeStyle = withAlpha(far.color, 0.5)
          ctx.stroke()
        }
      }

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
          ctx.strokeStyle = withAlpha(other.color, 0.73)
          ctx.stroke()
        }
      }
    },
    [placeInto, graphData.links, palette.label, selectedId, activeId, strands, touchesActive],
  )

  const paintFrame = useCallback(
    (ctx: CanvasRenderingContext2D, scale: number) => {
      // Build progress for this frame, read by every node and link painted in it.
      const start = buildStartRef.current
      elapsedRef.current = pendingBuildRef.current
        ? 0
        : start === null
          ? SCATTER_MS
          : performance.now() - start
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
    }, SCATTER_MS + 50)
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
          // Positions are settled or pinned before drawing, so nothing to run.
          cooldownTicks={0}
          autoPauseRedraw={!building && !tugging}
          minZoom={0.05}
          maxZoom={12}
        />
      )}

      {hover && (
        <NodeTip
          x={hover.x}
          y={hover.y}
          maxWidth={size.width}
          text={`${hover.node.thoughtType} #${hover.node.thought.index} · ${linkCounts.get(hover.node.id) ?? 0} links`}
        />
      )}

      <ZoomControls
        onZoomOut={() => zoomBy(1 / 1.4)}
        onZoomIn={() => zoomBy(1.4)}
        onFit={() => fitView(900)}
      />
    </div>
  )
}
