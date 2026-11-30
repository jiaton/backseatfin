import { Search } from 'lucide-react'

import { Link } from '@/components/ui/link'
import { cn } from '@/lib/utils'

import { useTubeT } from '../lib/strings'

/** The small way into search (searching is easier from the phone): an icon on the car's
 * narrow window, a short pill on wider ones. */
export function SearchPill({ className }: { className?: string }) {
  const { t } = useTubeT()
  return (
    <Link
      href="/search"
      aria-label={t('search')}
      className={cn(
        'flex size-12 shrink-0 items-center justify-center gap-2 rounded-full bg-muted text-base text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 lg:w-auto lg:px-4',
        className,
      )}
    >
      <Search aria-hidden className="size-5" />
      <span className="max-lg:hidden">{t('search')}</span>
    </Link>
  )
}
