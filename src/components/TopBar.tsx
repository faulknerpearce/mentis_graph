import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Theme } from '../hooks/useTheme'
import type { GraphNode, LayoutMode } from '../types'
import { Icon } from './Icon'
import { Logo } from './Logo'

interface TopBarProps {
  search: string
  onSearchChange: (value: string) => void
  results: GraphNode[] | null
  colorOf: (node: GraphNode) => string
  onPick: (node: GraphNode) => void
  layout: LayoutMode
  onLayoutChange: (layout: LayoutMode) => void
  theme: Theme
  onToggleTheme: () => void
  loading: boolean
  onReload: () => void
  onResetLayout: () => void
  /** Whether the 3D view turns on its own. */
  turning: boolean
  onToggleTurning: () => void
  panelOpen: boolean
  onTogglePanel: () => void
}

const MAX_RESULTS = 8

const LAYOUT_LABELS: Record<LayoutMode, string> = {
  network: 'Strands',
  space: '3D',
  timeline: 'Timeline',
}

export function TopBar({
  search,
  onSearchChange,
  results,
  colorOf,
  onPick,
  layout,
  onLayoutChange,
  theme,
  onToggleTheme,
  loading,
  onReload,
  onResetLayout,
  turning,
  onToggleTurning,
  panelOpen,
  onTogglePanel,
}: TopBarProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(0)
  const shown = results?.slice(0, MAX_RESULTS) ?? []

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => setActive(0), [search])

  const pick = (node: GraphNode) => {
    onPick(node)
    inputRef.current?.blur()
  }

  return (
    <header className="topbar">
      <div className="brand">
        <Logo className="brand-mark" />
        <span className="brand-name">MentisDB</span>
      </div>

      <div className={`search glass${focused ? ' is-focused' : ''}`}>
        <Icon name="search" />
        <input
          ref={inputRef}
          type="search"
          value={search}
          placeholder="Search thoughts"
          aria-label="Search memories"
          onChange={(e) => onSearchChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onSearchChange('')
              inputRef.current?.blur()
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((i) => Math.min(i + 1, shown.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((i) => Math.max(i - 1, 0))
            } else if (e.key === 'Enter' && shown[active]) {
              pick(shown[active])
            }
          }}
        />
        {results ? (
          <span className="search-count">{results.length}</span>
        ) : (
          <kbd>⌘K</kbd>
        )}
        {focused && results && (
          <ul className="search-results glass" role="listbox">
            {shown.length === 0 && <li className="empty">No memories match</li>}
            {shown.map((node, i) => (
              <li key={node.id} role="option" aria-selected={i === active}>
                <button
                  type="button"
                  className={i === active ? 'is-active' : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(node)}
                >
                  <i
                    className={`dot${node.status === 'retired' ? ' hollow' : ''}`}
                    style={{ '--dot': colorOf(node) } as CSSProperties}
                  />
                  <span className="result-title">{node.title}</span>
                  <span className="result-meta mono">
                    {node.chainKey} #{node.index}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <nav className="views glass" role="radiogroup" aria-label="Organise by">
        {(['network', 'space', 'timeline'] as const).map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={layout === l}
            className={layout === l ? 'is-active' : undefined}
            onClick={() => onLayoutChange(l)}
          >
            {LAYOUT_LABELS[l]}
          </button>
        ))}
      </nav>
      <div className="actions glass">
        <button type="button" className="text-btn" onClick={onTogglePanel} aria-expanded={panelOpen}>
          <Icon name="sliders" /> Chains & filters
        </button>
        <button type="button" className="text-btn" onClick={onResetLayout}>Replay</button>
        {layout === 'space' && (
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTurning}
            aria-pressed={turning}
            title={turning ? 'Stop rotation' : 'Start rotation'}
            aria-label="Rotation"
          >
            <Icon name={turning ? 'pause' : 'play'} />
          </button>
        )}
        <button
          type="button"
          className={`icon-btn${loading ? ' is-spinning' : ''}`}
          onClick={onReload}
          disabled={loading}
          title="Reload from MentisDB"
          aria-label="Reload from MentisDB"
        >
          <Icon name="refresh" />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
          aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
        >
          <Icon name={theme === 'light' ? 'moon' : 'sun'} />
        </button>
      </div>
    </header>
  )
}
