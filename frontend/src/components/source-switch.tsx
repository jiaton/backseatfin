import { sources } from 'virtual:bsf-extensions'

import { sourceLabel } from '@/extensions/inbox'
import { useT } from '@/lib/i18n'
import { navigate, useLocation } from '@/lib/router'

const YOUTUBE = { id: 'youtube', label: 'YouTube', homePath: '/' }

/** Which source's home screen this is, and the way to the others. Nothing while YouTube is
 * the only one. An extension's home screen shows it too. */
export function SourceSwitch() {
  const { t, lang } = useT()
  const { path } = useLocation()
  if (!sources.length) return null
  const all = [YOUTUBE, ...sources]
  return (
    <select
      aria-label={t('source')}
      value={(all.find((s) => s.homePath === path) ?? YOUTUBE).homePath}
      onChange={(e) => navigate(e.target.value)}
      className="h-12 max-w-44 shrink-0 rounded-full border-none bg-muted px-4 text-base font-medium text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {all.map((s) => (
        <option key={s.id} value={s.homePath}>
          {sourceLabel(s, lang)}
        </option>
      ))}
    </select>
  )
}
