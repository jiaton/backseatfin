import { sources } from 'virtual:bsf-extensions'

import { Link } from '@/components/ui/link'
import { sourceLabel, YOUTUBE } from '@/extensions/inbox'
import { rememberSource } from '@/extensions/last-source'
import { useT } from '@/lib/i18n'
import { useLocation } from '@/lib/router'
import { cn } from '@/lib/utils'

const YOUTUBE_HOME = { id: YOUTUBE, label: 'YouTube', homePath: '/' }

/** Every source side by side in one pill, the current one filled: a tap opens the other's
 * home, and the app opens there next time. Nothing while YouTube is the only one. An
 * extension's home screen shows it too.
 *
 * Links in a nav with aria-current, not a radiogroup: each is a page with its own address
 * and history entry. In a bar too narrow for the names they break into two lines. */
export function SourceSwitch() {
  const { t, lang } = useT()
  const { path } = useLocation()
  if (!sources.length) return null
  const all = [YOUTUBE_HOME, ...sources]
  const current = all.find((s) => s.homePath === path) ?? YOUTUBE_HOME
  return (
    <nav aria-label={t('source')} className="flex min-w-0 rounded-3xl bg-muted max-sm:grow">
      {all.map((s) => (
        <Link
          key={s.id}
          href={s.homePath}
          aria-current={s === current ? 'page' : undefined}
          onClick={() => rememberSource(s.id)}
          className={cn(
            'flex min-h-12 min-w-20 flex-auto items-center justify-center rounded-3xl px-4 text-center text-base leading-tight font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            s === current ? 'bg-brand text-brand-foreground' : 'text-muted-foreground active:text-foreground',
          )}
        >
          {sourceLabel(s, lang)}
        </Link>
      ))}
    </nav>
  )
}
