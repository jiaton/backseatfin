import { ArrowLeft, Search, X } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'
import { sources } from 'virtual:bsf-extensions'

import { SettingsButton } from '@/components/settings-button'
import { SourceSwitch } from '@/components/source-switch'
import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { goBack, navigate } from '@/lib/router'
import { cn } from '@/lib/utils'

import { useResolveLink } from '../api/use-browse'
import { channelPath, playlistPath, videoPath } from '../lib/format'
import { useTubeT } from '../lib/strings'
import { SearchPill } from './search-pill'

const LOOKS_LIKE_LINK = /(?:youtube\.com|youtu\.be)\//i

/** The top bar: back (or the app's name on the home screen), search, settings. Typing
 * a pasted YouTube link opens what it points at. `compact` swaps the search box for a
 * small search button (home, video page), leaving the middle to `nav` (home's chips).
 * With a source switch the name is short on narrow windows, and where the rest doesn't fit
 * beside the switch (a phone) it's a row of its own below. */
export function TubeHeader({ query = '', showBack = true, compact = false, nav, autoFocus = false }: {
  query?: string
  showBack?: boolean
  compact?: boolean
  nav?: ReactNode
  autoFocus?: boolean
}) {
  const { t } = useTubeT()
  const [text, setText] = useState(query)
  const [linkError, setLinkError] = useState(false)
  const resolve = useResolveLink()

  const withSwitch = !showBack && sources.length > 0

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const q = text.trim()
    if (!q) return
    setLinkError(false)
    if (!LOOKS_LIKE_LINK.test(q)) {
      navigate(`/search?${new URLSearchParams({ q })}`)
      return
    }
    resolve.mutate(q, {
      onSuccess: ({ kind, id }) => navigate(kind === 'video' ? videoPath(id) : kind === 'channel' ? channelPath(id) : playlistPath(id)),
      onError: () => setLinkError(true),
    })
  }

  return (
    <header className="sticky top-0 z-10 -mx-4 flex flex-col gap-1 bg-background/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6">
      <div className={cn('flex items-center gap-x-3 gap-y-2', withSwitch && 'flex-wrap')}>
        {showBack ? (
          <Button size="icon-car" variant="ghost" aria-label={t('back')} onClick={goBack}>
            <ArrowLeft aria-hidden />
          </Button>
        ) : (
          <div className={cn('flex items-center gap-3', withSwitch ? 'max-w-full min-w-0 max-sm:grow' : 'shrink-0')}>
            <Link href="/" aria-label="BackseatFin" className="shrink-0 px-2 text-xl font-bold whitespace-nowrap">
              B<span className={cn(withSwitch && 'max-lg:hidden')}>ackseat</span>
              <span className="text-brand">F<span className={cn(withSwitch && 'max-lg:hidden')}>in</span></span>
            </Link>
            <SourceSwitch />
          </div>
        )}
        <div className="flex min-w-0 flex-1 basis-80 items-center gap-3">
          {compact ? (
            <>
              {nav ?? <div className="flex-1" />}
              <SearchPill />
            </>
          ) : (
            <form role="search" onSubmit={submit} className="flex h-14 min-w-0 flex-1 items-center gap-2 rounded-full bg-muted pr-1 pl-5">
              <Search aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              <input
                id="tube-search"
                type="search"
                enterKeyHint="search"
                autoFocus={autoFocus}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t('searchPlaceholder')}
                aria-label={t('search')}
                className="h-full min-w-0 flex-1 bg-transparent text-lg outline-none placeholder:text-muted-foreground"
              />
              {text && (
                <Button type="button" size="icon-lg" variant="ghost" className="rounded-full" aria-label={t('clearSearch')} onClick={() => setText('')}>
                  <X aria-hidden />
                </Button>
              )}
            </form>
          )}
          <SettingsButton />
        </div>
      </div>
      {resolve.isPending && <p role="status" className="px-20 text-sm text-muted-foreground">{t('openingLink')}</p>}
      {linkError && <p role="alert" className="px-20 text-sm text-destructive">{t('notLink')}</p>}
    </header>
  )
}
