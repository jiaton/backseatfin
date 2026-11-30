import { useId, useState } from 'react'

import { cn } from '@/lib/utils'

import { useTubeT } from '../lib/strings'
import type { Chapter, VideoCard as Video } from '../types'
import { Chapters } from './chapters'
import { VideoCard } from './video-card'

type Tab = 'chapters' | 'description' | 'more'

/** Under the video's top strip: Chapters (first, when it has any) | Description | More
 * from this channel. Tabs with nothing in them are left out. */
export function VideoTabs({ videoId, chapters, description, more, position, list }: {
  videoId: string
  chapters: Chapter[]
  description: string
  more: Video[]
  position?: number | null
  list?: string
}) {
  const { t } = useTubeT()
  const base = useId()
  const tabs: { id: Tab; label: string }[] = [
    ...(chapters.length ? [{ id: 'chapters' as const, label: t('chaptersCount', { n: chapters.length }) }] : []),
    ...(description.trim() ? [{ id: 'description' as const, label: t('description') }] : []),
    ...(more.length ? [{ id: 'more' as const, label: t('moreFromChannel') }] : []),
  ]
  const [picked, setPicked] = useState<Tab>()
  // The pick stays valid as tabs appear (the channel's videos load later).
  const tab = tabs.find((x) => x.id === picked)?.id ?? tabs[0]?.id
  if (!tab) return null
  return (
    <section className="flex flex-col gap-3">
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            id={`${base}-${x.id}`}
            aria-selected={x.id === tab}
            aria-controls={`${base}-panel`}
            onClick={() => setPicked(x.id)}
            className={cn(
              'h-14 shrink-0 border-b-2 px-4 text-lg whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
              x.id === tab ? 'border-brand font-semibold' : 'border-transparent text-muted-foreground',
            )}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${tab}`}>
        {tab === 'chapters' && <Chapters videoId={videoId} chapters={chapters} position={position} list={list} />}
        {tab === 'description' && <p className="max-w-5xl text-lg leading-relaxed whitespace-pre-line">{description}</p>}
        {tab === 'more' && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 xl:grid-cols-4">
            {more.map((v) => <VideoCard key={v.id} video={v} />)}
          </div>
        )}
      </div>
    </section>
  )
}
