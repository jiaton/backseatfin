import { useEffect, useRef } from 'react'

import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

import { useSectionSpy } from './use-section-spy'

export interface Section {
  /** The element's id. */
  id: string
  label: string
}

/** How far below the window's top a section counts as "in view": under a bar of one row. */
const SPY_OFFSET = 120
/** The same from the bar's lower edge, for a taller bar. */
const SPY_BELOW_BAR = 56
/** Between the bar and the section a chip scrolled to. */
const GAP = 24

/** A swipeable row of chips, one per section of a home screen: a tap scrolls to that section,
 * and the chip of the one in view is highlighted (and kept visible in the row). It belongs in
 * the screen's sticky `<header>`, which can be one row or two: sections stop below it. */
export function SectionChips({ sections }: { sections: Section[] }) {
  const { t } = useT()
  const row = useRef<HTMLElement>(null)
  /** Where the bar ends, from the window's top. */
  const barEnd = () => row.current?.closest('header')?.getBoundingClientRect().bottom ?? 0
  const active = useSectionSpy(sections.map((s) => s.id), () => Math.max(SPY_OFFSET, barEnd() + SPY_BELOW_BAR))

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
            const section = document.getElementById(s.id)
            if (!section) return
            section.style.scrollMarginTop = `${barEnd() + GAP}px`
            section.scrollIntoView({ behavior: 'smooth', block: 'start' })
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
