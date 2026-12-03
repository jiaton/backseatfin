import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

import { Link } from '@/components/ui/link'
import { cn } from '@/lib/utils'

import { useTubeT } from '../lib/strings'

/** A home shelf: its title (a link when it has a page), a one-line hint, and one
 * swipeable row. `id` is what its chip scrolls to (scroll-mt clears the sticky bar). */
export function Shelf({ id, title, badge, href, hint, notice, empty, children }: {
  id: string
  title: string
  /** Next to the title. */
  badge?: ReactNode
  href?: string
  hint?: string
  /** Something to act on, instead of the hint. */
  notice?: ReactNode
  /** Shown instead of the row when there's nothing in it. */
  empty?: string
  children: ReactNode[]
}) {
  const { t } = useTubeT()
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-24 flex-col gap-3">
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 id={`${id}-title`} className="truncate text-xl font-semibold">
              {title}
            </h2>
            {badge}
          </div>
          {notice ?? (hint && <p className="truncate text-sm text-muted-foreground">{hint}</p>)}
        </div>
        {href && children.length > 0 && (
          <Link
            href={href}
            className="flex h-12 shrink-0 items-center gap-1 rounded-xl px-3 text-base text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-muted"
          >
            {t('seeAll')}
            <ChevronRight aria-hidden className="size-5" />
          </Link>
        )}
      </div>
      {children.length ? <ShelfRow>{children}</ShelfRow> : empty && <p className="text-base text-muted-foreground">{empty}</p>}
    </section>
  )
}

/** Cards side by side, swiped sideways; the last visible one is cut off, which says
 * there is more. Children set their own width. */
export function ShelfRow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        '-mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:-mx-6 sm:scroll-px-6 sm:px-6 [&::-webkit-scrollbar]:hidden [&>*]:shrink-0 [&>*]:snap-start',
        className,
      )}
    >
      {children}
    </div>
  )
}
