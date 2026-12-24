import type { ReactNode } from 'react'
import { sources } from 'virtual:bsf-extensions'

import { Link } from '@/components/ui/link'
import { cn } from '@/lib/utils'

import { AppPage } from './app-page'
import { SettingsButton } from './settings-button'
import { SourceSwitch } from './source-switch'

/** A source's home screen: the bar (the app's name, the source switch, the screen's own
 * `chips` and `actions`, Settings) and the content below. Every source's home uses it,
 * YouTube's too, so the switch stays in its place when it's tapped.
 *
 * With a source switch the name is short on narrow windows, and where the rest doesn't fit
 * beside the switch (a phone) it's a row of its own below. */
export function HomePage({ chips, actions, children }: {
  /** A `<SectionChips>`, once there is something to jump to. */
  chips?: ReactNode
  /** Before Settings: a way into search, say. */
  actions?: ReactNode
  children: ReactNode
}) {
  const withSwitch = sources.length > 0
  const long = cn(withSwitch && 'max-lg:hidden')
  return (
    <AppPage
      bar={
        <div className={cn('flex items-center gap-x-3 gap-y-2', withSwitch && 'flex-wrap')}>
          <div className={cn('flex items-center gap-3', withSwitch ? 'max-w-full min-w-0 max-sm:grow' : 'shrink-0')}>
            <Link href="/" aria-label="BackseatFin" className="shrink-0 px-2 text-xl font-bold whitespace-nowrap">
              B<span className={long}>ackseat</span>
              <span className="text-brand">F<span className={long}>in</span></span>
            </Link>
            <SourceSwitch />
          </div>
          <div className="flex min-w-0 flex-1 basis-80 items-center gap-3">
            {chips || <div className="flex-1" />}
            {actions}
            <SettingsButton />
          </div>
        </div>
      }
    >
      {children}
    </AppPage>
  )
}
