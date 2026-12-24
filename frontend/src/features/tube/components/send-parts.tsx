import { Check, ClipboardPaste, Download, Share2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { sendableSources, YOUTUBE } from '@/extensions/inbox'
import { cn } from '@/lib/utils'
import { HTML_LANG } from '@/player/i18n'

import { useTubeT } from '../lib/strings'
import type { InboxItem } from '../types'
import { SourceBadge } from './source-badge'
import { Thumbnail } from './thumbnail'
import { VideoMeta } from './video-meta'

const STANDALONE = '(display-mode: standalone)'

/** One line on installing the page, so the Share menu of YouTube, and of every extension's source,
 * offers it. Hidden when it
 * already runs installed. */
export function InstallHint() {
  const { t, lang } = useTubeT()
  const [installed, setInstalled] = useState(() => window.matchMedia?.(STANDALONE).matches ?? false)
  useEffect(() => {
    const m = window.matchMedia?.(STANDALONE)
    if (!m) return
    const on = () => setInstalled(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  if (installed) return null
  return (
    <p className="flex items-start gap-3 rounded-2xl bg-brand/15 px-4 py-3 text-sm leading-relaxed">
      <Download aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
      {t('installHint', { apps: new Intl.ListFormat(HTML_LANG[lang], { type: 'disjunction' }).format(sendableSources(lang)) })}
    </p>
  )
}

/** The video about to be sent (or just sent). */
export function SendPreview({ video, shared }: { video: InboxItem['video']; shared?: boolean }) {
  const { t } = useTubeT()
  return (
    <div className="flex flex-col gap-3">
      {shared && video.source === YOUTUBE && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Share2 aria-hidden className="size-4" />
          {t('sharedFromYouTube')}
        </p>
      )}
      <Thumbnail video={video} className="rounded-2xl" />
      <div className="flex flex-col gap-1">
        <SourceBadge video={video} />
        <h2 className="text-xl leading-snug font-semibold">{video.title}</h2>
        <VideoMeta video={video} />
      </div>
    </div>
  )
}

/** The link field, with a Paste button (the clipboard, when the browser allows it). */
export function LinkField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTubeT()
  const canPaste = typeof navigator.clipboard?.readText === 'function'
  return (
    <label className="flex flex-col gap-2">
      <span className="text-sm font-medium text-muted-foreground">{t('sendLinkLabel')}</span>
      <span className="flex h-14 items-center gap-2 rounded-2xl bg-muted pr-1.5 pl-4">
        <input
          type="url"
          inputMode="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t('sendLinkPlaceholder')}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
        {canPaste && (
          <Button
            type="button"
            variant="ghost"
            className="h-11 shrink-0 bg-background/60 px-3 text-base"
            onClick={() => void navigator.clipboard.readText().then((text) => text && onChange(text.trim()), () => {})}
          >
            <ClipboardPaste aria-hidden />
            {t('paste')}
          </Button>
        )}
      </span>
    </label>
  )
}

/** "Sent to the car" with the video, and a way to send another. */
export function SentCard({ item, onAnother }: { item: InboxItem; onAnother: () => void }) {
  const { t } = useTubeT()
  return (
    <section role="status" className="flex flex-col gap-4 rounded-2xl border border-status-good/40 bg-card p-4">
      <p className="flex items-center gap-2 text-lg font-semibold">
        <span className="grid size-8 place-items-center rounded-full bg-status-good text-background">
          <Check aria-hidden className="size-5" />
        </span>
        {t('sentTitle')}
      </p>
      <SendPreview video={item.video} />
      <p className="text-sm text-muted-foreground">{t('sentBody')}</p>
      <Button size="car" variant="secondary" onClick={onAnother}>
        {t('sendAnother')}
      </Button>
    </section>
  )
}

/** What this profile sent lately, and whether the car has seen it. */
export function RecentSends({ items }: { items: InboxItem[] }) {
  const { t } = useTubeT()
  if (!items.length) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('sentRecently')}</h2>
      <ul className="flex flex-col gap-3">
        {items.map((i) => (
          <li key={i.video.id} className="flex items-center gap-3">
            <Thumbnail video={i.video} className="w-28 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-sm leading-snug font-medium">{i.video.title}</p>
              <SourceBadge video={i.video} />
              <p className={cn('text-xs', i.dismissed ? 'text-muted-foreground' : 'text-brand')}>{t(i.dismissed ? 'inboxSeen' : 'inboxWaiting')}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
