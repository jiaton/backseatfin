import { ArrowLeft, Search, X } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { SettingsButton } from '@/components/settings-button'
import { Button } from '@/components/ui/button'
import { goBack, navigate } from '@/lib/router'

import { useResolveLink } from '../api/use-browse'
import { channelPath, playlistPath, videoPath } from '../lib/format'
import { useTubeT } from '../lib/strings'
import { SearchPill } from './search-pill'

const LOOKS_LIKE_LINK = /(?:youtube\.com|youtu\.be)\//i

/** What's in the bar of the YouTube screens after home (HomePage has its own): back, search,
 * settings. Typing a pasted YouTube link opens what it points at. `compact` swaps the search
 * box for a small search button (video page). */
export function TubeHeader({ query = '', compact = false, autoFocus = false }: {
  query?: string
  compact?: boolean
  autoFocus?: boolean
}) {
  const { t } = useTubeT()
  const [text, setText] = useState(query)
  const [linkError, setLinkError] = useState(false)
  const resolve = useResolveLink()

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
    <>
      <div className="flex items-center gap-3">
        <Button size="icon-car" variant="ghost" aria-label={t('back')} onClick={goBack}>
          <ArrowLeft aria-hidden />
        </Button>
        {compact ? (
          <>
            <div className="flex-1" />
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
      {resolve.isPending && <p role="status" className="px-20 text-sm text-muted-foreground">{t('openingLink')}</p>}
      {linkError && <p role="alert" className="px-20 text-sm text-destructive">{t('notLink')}</p>}
    </>
  )
}
