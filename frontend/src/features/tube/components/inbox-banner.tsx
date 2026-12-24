import { Play, Smartphone, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { inboxOpenPath, inboxPlayHref } from '@/extensions/inbox'
import { useLocation } from '@/lib/router'

import { useDismissInbox } from '../api/use-inbox'
import { useTubeT } from '../lib/strings'
import type { InboxItem } from '../types'
import { SourceBadge } from './source-badge'
import { Thumbnail } from './thumbnail'

/** "From your phone: <title> [Play] [Open] [×]" at the top of whatever screen the car
 * shows, just under its top bar (one row: 3.5 rem + 2 × 0.5 rem), which stays usable.
 * Any of the three closes it for good (the home row keeps the video). */
export function InboxBanner({ item, onClose }: { item: InboxItem; onClose: () => void }) {
  const { t } = useTubeT()
  const { path, params } = useLocation()
  const dismiss = useDismissInbox()
  const v = item.video
  const close = () => {
    dismiss.mutate(v.id)
    onClose()
  }
  const here = path + (params.size ? `?${params}` : '')
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[var(--app-bar,4.5rem)] z-30 px-4 sm:px-6">
      <section
        role="status"
        aria-label={t('sentFromPhone')}
        className="pointer-events-auto mx-auto flex max-w-[1800px] items-center gap-3 rounded-2xl border border-brand/50 bg-popover p-2 shadow-2xl sm:gap-4 sm:p-3"
      >
        <Thumbnail video={v} className="w-28 shrink-0 rounded-lg max-sm:hidden lg:w-40" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="flex items-center gap-1.5 text-sm font-medium text-brand">
            <Smartphone aria-hidden className="size-4" />
            {t('sentFromPhone')}
          </p>
          <h2 className="line-clamp-2 text-lg leading-snug font-semibold">{v.title}</h2>
          {/* The badge whole ("Part 7 / 12"): it's the channel that gives way. */}
          <div className="flex min-w-0 items-center gap-2 [&>span]:shrink-0">
            <SourceBadge video={v} />
            {v.channel_name && <p className="truncate text-sm text-muted-foreground">{v.channel_name}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button asChild size="car" variant="brand">
            <a href={inboxPlayHref(v, here)} onClick={close}>
              <Play aria-hidden />
              {t('play')}
            </a>
          </Button>
          <Button asChild size="car" variant="secondary" className="max-lg:px-4">
            <Link href={inboxOpenPath(v)} onClick={close}>
              {t('openVideo')}
            </Link>
          </Button>
          <Button size="icon-car" variant="ghost" aria-label={t('dismiss')} onClick={close}>
            <X aria-hidden />
          </Button>
        </div>
      </section>
    </div>
  )
}
