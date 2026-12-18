import type { Theme } from '../hooks/useTheme'
import type {
  ColorMode,
  GraphLink,
  GraphNode,
  MapData,
  RelationCategory,
} from '../types'

export interface CanvasPalette {
  background: string
  label: string
  selectedStroke: string
  topic: string
  linkFallback: string
  dimOpacity: number
  /** Solid fill for topic hubs, a step off the background. */
  topicFill: string
  labelFont: string
}

/** MentisDB brand canvas: near-black field, flat nodes, muted labels. */
export const CANVAS: Record<Theme, CanvasPalette> = {
  light: {
    background: '#f3f6f5',
    label: '#3a4548',
    selectedStroke: '#04110f',
    topic: '#5a6a6e',
    linkFallback: 'rgba(46, 230, 201, 0.28)',
    dimOpacity: 0.28,
    topicFill: '#e4ecea',
    labelFont: '500 1em Menlo, ui-monospace, monospace',
  },
  dark: {
    background: '#07080b',
    label: '#a6abbb',
    selectedStroke: '#2ee6c9',
    topic: '#a6abbb',
    linkFallback: 'rgba(166, 171, 187, 0.34)',
    dimOpacity: 0.22,
    topicFill: '#11131a',
    labelFont: '500 1em Menlo, ui-monospace, monospace',
  },
}

/** The dark palette groups secondary thought types under the neutral colour. */
const TYPE_COLORS: Record<Theme, Record<string, string>> = {
  light: {
    Decision: '#0f9f8a',
    PreferenceUpdate: '#1aa992',
    StrategyShift: '#6b6cd0',
    LessonLearned: '#2a9f5c',
    Correction: '#c98928',
    AssumptionInvalidated: '#b87a20',
    Constraint: '#6b6cd0',
    Summary: '#149e8c',
    Checkpoint: '#5a6a6e',
    Plan: '#1a8f9a',
    Subgoal: '#149e8c',
    TaskComplete: '#2a9f5c',
    ActionTaken: '#3a9a60',
    Handoff: '#c98928',
    Question: '#b89430',
    Wonder: '#a88828',
    Idea: '#8a9a40',
    Hypothesis: '#7a78d0',
    StateSnapshot: '#1a8f9a',
    Mistake: '#c07050',
    Insight: '#149e8c',
    FactLearned: '#2a9f5c',
    Finding: '#2a9a78',
    PatternDetected: '#6b6cd0',
    LLMExtracted: '#5a6a6e',
  },
  dark: {
    Summary: '#2ee6c9',
    Decision: '#9b9cff',
    LessonLearned: '#4ade80',
    Constraint: '#5ff2db',
    Correction: '#f5b84a',
  },
}

const FALLBACK_TYPE: Record<Theme, string> = {
  light: '#5a6a6e',
  dark: '#a6abbb',
}

/** Chain and agent hues drawn from the same MentisDB brand family. */
const CATEGORICAL: Record<Theme, string[]> = {
  light: [
    '#0f9f8a', '#2a9f5c', '#6b6cd0', '#c98928', '#1a8f9a', '#149e8c',
    '#7a78d0', '#b89430', '#3a9a60', '#5a6a6e', '#8a9a40', '#c07050',
    '#2a9a78', '#1aa992', '#a88828', '#6b6cd0',
  ],
  dark: [
    '#2ee6c9', '#4ade80', '#9b9cff', '#f5b84a', '#5ff2db', '#45d4b8',
    '#b0a8ff', '#f5d06a', '#6ee09a', '#a6abbb', '#c9e86a', '#ff9f7a',
    '#6ee0b8', '#45ebd2', '#e8c878', '#9b9cff',
  ],
}

const RELATION_COLORS: Record<Theme, Record<string, string>> = {
  light: {
    CausedBy: '#c98928',
    Corrects: '#c07050',
    Invalidates: '#c07050',
    Contradicts: '#b87a20',
    Supersedes: '#6b6cd0',
    DerivedFrom: '#0f9f8a',
    Summarizes: '#5a6a6e',
    References: '#5a6a6e',
    Mentions: '#5a6a6e',
    Supports: '#2a9f5c',
    ContinuesFrom: '#1a8f9a',
    BranchesFrom: '#6b6cd0',
    RelatedTo: '#149e8c',
    SameSession: '#7a78d0',
    About: '#5a6a6e',
  },
  dark: {
    CausedBy: '#f5b84a',
    Corrects: '#ff9f7a',
    Invalidates: '#ff9f7a',
    Contradicts: '#e8a84a',
    Supersedes: '#9b9cff',
    DerivedFrom: '#2ee6c9',
    Summarizes: '#a6abbb',
    References: '#a6abbb',
    Mentions: '#a6abbb',
    Supports: '#4ade80',
    ContinuesFrom: '#5ff2db',
    BranchesFrom: '#b0a8ff',
    RelatedTo: '#45d4b8',
    SameSession: '#9b9cff',
    About: '#a6abbb',
  },
}

const FALLBACK_RELATION: Record<Theme, string> = {
  light: '#5a6a6e',
  dark: '#a6abbb',
}

/** Typed relations are softened so they do not overpower the canvas. */
const RELATION_OPACITY: Record<Theme, number> = {
  light: 0.52,
  dark: 0.58,
}

const REF_COLOR: Record<Theme, string> = {
  light: 'rgba(90, 106, 110, 0.46)',
  dark: 'rgba(166, 171, 187, 0.42)',
}

const SPINE_COLOR: Record<Theme, string> = {
  light: 'rgba(15, 159, 138, 0.28)',
  dark: 'rgba(166, 171, 187, 0.28)',
}

const TOPIC_LINK_COLOR: Record<Theme, string> = {
  light: 'rgba(90, 106, 110, 0.2)',
  dark: 'rgba(166, 171, 187, 0.18)',
}

export function typeColor(thoughtType: string, theme: Theme): string {
  return TYPE_COLORS[theme][thoughtType] ?? FALLBACK_TYPE[theme]
}

export function relationColor(kind: string, theme: Theme): string {
  return RELATION_COLORS[theme][kind] ?? FALLBACK_RELATION[theme]
}

/** Stable colour per value: values are ranked by frequency, then cycled. */
export function categoricalScale(
  rankedValues: string[],
  theme: Theme,
): (value: string) => string {
  const palette = CATEGORICAL[theme]
  const lookup = new Map(rankedValues.map((v, i) => [v, palette[i % palette.length]]))
  return (value) => lookup.get(value) ?? palette[palette.length - 1]
}

export function linkColor(link: Pick<GraphLink, 'category' | 'kind'>, theme: Theme): string {
  switch (link.category) {
    case 'sequence':
      return SPINE_COLOR[theme]
    case 'reference':
      return REF_COLOR[theme]
    case 'topic':
      return TOPIC_LINK_COLOR[theme]
    default:
      return withAlpha(relationColor(link.kind, theme), RELATION_OPACITY[theme])
  }
}

const EDGE_SAMPLE_KIND: Record<RelationCategory, string> = {
  lineage: 'Supersedes',
  reasoning: 'DerivedFrom',
  reference: 'References',
  session: 'SameSession',
  sequence: 'Precedes',
}

/** Legend swatch for a connection category, a little stronger than on canvas. */
export function edgeSampleColor(category: RelationCategory, theme: Theme): string {
  const color = linkColor({ category, kind: EDGE_SAMPLE_KIND[category] }, theme)
  return withAlpha(color, 0.85)
}

export function colorizeGraph(
  data: MapData,
  theme: Theme,
  nodeColor: (node: GraphNode) => string,
): MapData {
  return {
    nodes: data.nodes.map((node) => ({
      ...node,
      color: node.kind === 'topic' ? CANVAS[theme].topic : nodeColor(node),
    })),
    links: data.links.map((link) => ({ ...link, color: linkColor(link, theme) })),
  }
}

export function nodeColorFn(
  mode: ColorMode,
  theme: Theme,
  chainColor: (chain: string) => string,
  agentColor: (agent: string) => string,
): (node: GraphNode) => string {
  if (mode === 'chain') return (node) => chainColor(node.chainKey)
  if (mode === 'agent') return (node) => agentColor(node.agent)
  return (node) => typeColor(node.thoughtType, theme)
}

export function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('rgba(')) {
    return color.replace(/,\s*[\d.]+\)$/, `, ${alpha})`)
  }
  const raw = color.replace('#', '')
  if (raw.length !== 6) return color
  const r = Number.parseInt(raw.slice(0, 2), 16)
  const g = Number.parseInt(raw.slice(2, 4), 16)
  const b = Number.parseInt(raw.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
