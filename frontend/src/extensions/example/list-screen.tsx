import { ArrowLeft } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { type Reasons, RemoveAfterPlaySwitch, RemoveOne, RemoveSeveralButtons, RemoveSeveralPanel, SelectRow, useRemoveSeveral, type VideoList } from '@/components/removal'
import { SettingsButton } from '@/components/settings-button'
import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { QueryState } from '@/components/ui/query-state'
import type { ScreenProps } from '@/extensions/types'
import { goBack } from '@/lib/router'

import { type ExampleVideo, titleOf, useExampleBatch, useExampleList, useExampleRemoval } from './list'
import { useExampleStrings } from './strings'

/** A made-up list to remove videos from: /example/list, and a video of it with ?video=<id>. */
export default function ExampleListScreen({ params }: ScreenProps) {
  const s = useExampleStrings()
  const list = useExampleList()
  const video = params.get('video')
  const reasons: Reasons = { locked: { text: s.locked, short: s.lockedShort }, busy: { text: s.busy, short: s.busyShort } }
  return (
    <div className="flex min-h-svh flex-col gap-4 px-4 pb-40">
      <header className="sticky top-0 z-10 -mx-4 flex items-center justify-between bg-background/95 px-4 py-2 backdrop-blur">
        <Button size="icon-car" variant="ghost" aria-label={s.back} onClick={goBack}>
          <ArrowLeft aria-hidden />
        </Button>
        <SettingsButton />
      </header>
      {video && titleOf(video) ? (
        <One key={video} id={video} title={titleOf(video)!} reasons={reasons} />
      ) : (
        <QueryState query={list}>{(l) => <List list={l} reasons={reasons} />}</QueryState>
      )}
    </div>
  )
}

function List({ list, reasons }: { list: VideoList<ExampleVideo>; reasons: Reasons }) {
  const s = useExampleStrings()
  // Its table has the texts of ListWords too: its list is a folder.
  const several = useRemoveSeveral(useExampleBatch(list))
  const [afterPlay, setAfterPlay] = useState(false)
  return (
    <>
      <Title>{s.list}</Title>
      {several.selecting ? (
        list.videos.map((v) => (
          <SelectRow
            key={v.id}
            title={v.title}
            checked={several.chosen.includes(v.id)}
            watched={several.watched.includes(v.id)}
            disabled={several.running !== null}
            onToggle={() => several.toggle(v.id)}
          />
        ))
      ) : (
        <>
          <div className="flex flex-wrap gap-3">{list.videos.length > 0 && <RemoveSeveralButtons several={several} />}</div>
          <RemoveAfterPlaySwitch enabled={afterPlay} hint={s.afterPlay} reasons={reasons} words={s} set={async (on) => setAfterPlay(on)} />
          {list.videos.map((v) => (
            <Link key={v.id} href={`/example/list?video=${v.id}`} className="flex min-h-12 items-center rounded-xl bg-muted px-4 text-lg">
              {v.title}
            </Link>
          ))}
        </>
      )}
      <RemoveSeveralPanel several={several} playlist={s.list} note={s.note} reasons={reasons} words={s} />
    </>
  )
}

function One({ id, title, reasons }: { id: string; title: string; reasons: Reasons }) {
  const s = useExampleStrings()
  const { remove, undo, reread } = useExampleRemoval(id)
  return (
    <>
      <Title>{title}</Title>
      <div className="flex flex-wrap gap-3">
        <RemoveOne playlist={s.list} note={s.note} reasons={reasons} words={s} remove={remove} undo={undo} reread={reread} />
      </div>
    </>
  )
}

const Title = ({ children }: { children: ReactNode }) => <h1 className="text-2xl font-semibold">{children}</h1>
