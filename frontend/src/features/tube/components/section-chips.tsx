import { useEffect, useRef } from 'react'

import { cn } from '@/lib/utils'

import { useSectionSpy } from '../hooks/use-section-spy'
import { useTubeT } from '../lib/strings'

export interface Section {
  id: string
  label: string
}

/** How far below the window's top a shelf counts as "in view": under the sticky bar. */
const SPY_OFFSET = 120

/** A swipeable row of chips, one per shelf: a tap scrolls to that shelf, and the chip of
 * the shelf in view is highlighted (and kept visible in the row). */
export function SectionChips({ sections }: { sections: Section[] }) {
  const { t } = useTubeT()
  const active = useSectionSpy(sections.map((s) => s.id), SPY_OFFSET)
  const row = useRef<HTMLElement>(null)

  useEffect(() => {
    const chip = row.current?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!row.current || !chip) return
    // Scroll the row itself only (scrollIntoView would also move the page).
    const r = row.current
    if (chip.offsetLeft < r.scrollLeft) r.scrollTo({ left: chip.offsetLeft - 8, behavior: 'smooth' })
    else if (chip.offsetLeft + chip.offsetWidth > r.scrollLeft + r.clientWidth)
      r.scrollTo({ left: chip.offsetLeft + chip.offsetWidth - r.clientWidth + 32, behavior: 'smooth' })
  }, [active])

  return (
    <nav
      ref={row}
      aria-label={t('sections')}
      className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto pr-10 pl-1 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] [&::-webkit-scrollbar]:hidden"
    >
      {sections.map((s) => (
        <a
          key={s.id}
          href={`#${s.id}`}
          aria-current={s.id === active}
          onClick={(e) => {
            e.preventDefault()
            document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }}
          className={cn(
            'flex h-12 shrink-0 items-center rounded-full px-5 text-base font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            s.id === active ? 'bg-foreground text-background' : 'bg-muted text-foreground active:bg-accent',
          )}
        >
          {s.label}
        </a>
      ))}
    </nav>
  )
}
