import type { Theme } from '../hooks/useTheme'
import { toggleFacet } from '../lib/facets'
import { typeColor } from '../theme/palette'
import type { FacetOption } from '../types'

const groups = ['Summary', 'Decision', 'LessonLearned', 'Constraint', 'Correction']

interface TypeLegendProps {
  options: FacetOption[]
  theme: Theme
  types: Set<string> | null
  onChange: (types: Set<string> | null) => void
}

export function TypeLegend({ options, theme, types, onChange }: TypeLegendProps) {
  const all = options.map(({ value }) => value)
  return (
    <div className="legend glass" role="group" aria-label="Thought types">
      {[...groups, 'Other'].map((group) => {
        const values = all.filter((value) => group === 'Other' ? !groups.includes(value) : value === group)
        if (!values.length) return null
        const count = values.filter((value) => !types || types.has(value)).length
        return (
          <button
            key={group}
            type="button"
            aria-pressed={count === values.length || (count > 0 ? 'mixed' : false)}
            onClick={() => onChange(toggleFacet(types, values, all))}
          >
            <i className="dot" style={{ background: typeColor(group, theme) }} />
            {group === 'LessonLearned' ? 'Lesson' : group}
          </button>
        )
      })}
    </div>
  )
}
