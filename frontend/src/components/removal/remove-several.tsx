import { CheckCheck, ListChecks, ListMinus, LoaderCircle, Undo2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { Sheet } from '@/components/ui/sheet'
import { isGatewayError } from '@/lib/api/client'
import { type T, useT } from '@/lib/i18n'

import { removedCount, summarize } from './batch'
import type { Outcome, RemoveSeveral } from './use-remove-several'
import { errorText, reasonOf, type Reasons } from './words'

/** The page's own buttons for it (only where the viewer can change the list). */
export function RemoveSeveralButtons({ several }: { several: RemoveSeveral }) {
  const { t } = useT()
  const busy = several.running !== null
  return (
    <>
      <Button size="car" variant="secondary" disabled={busy} onClick={several.start}>
        <ListChecks aria-hidden />
        {t('select')}
      </Button>
      {several.watched.length > 0 && (
        <Button size="car" variant="secondary" disabled={busy} onClick={several.askWatched}>
          <ListMinus aria-hidden />
          {t('removeWatched', { n: several.watched.length })}
        </Button>
      )}
    </>
  )
}

/** Everything else: the question, and at the bottom of the screen what came of the last
 * batch (with its Undo, as long as the page is open) above the bar for choosing. */
export function RemoveSeveralPanel({ several, playlist, note, reasons }: {
  several: RemoveSeveral
  /** The list's name. */
  playlist: string
  /** Under the question: what removing them does besides. */
  note?: string
  reasons: Reasons
}) {
  const { asking, outcome, running, selecting } = several
  return (
    <>
      {asking && <ConfirmSheet several={several} playlist={playlist} note={note} />}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-3">
        {outcome && !running && <Notice outcome={outcome} playlist={playlist} reasons={reasons} onUndo={several.undo} />}
        {selecting || running ? <Bar several={several} /> : outcome && <div className="h-3" />}
      </div>
    </>
  )
}

function ConfirmSheet({ several, playlist, note }: { several: RemoveSeveral; playlist: string; note?: string }) {
  const { t } = useT()
  const { ids, left, watched } = several.asking!
  return (
    <Sheet
      title={ids.length === 1 ? t('removeConfirmTitle', { playlist }) : t('batchConfirmTitle', { n: ids.length, playlist })}
      onClose={several.dismiss}
    >
      {note && <p className="text-lg text-muted-foreground">{note}</p>}
      {left > 0 && <p className="text-lg">{t(watched ? 'batchConfirmLeft' : 'batchConfirmLeftPicked', { n: ids.length, left })}</p>}
      <div className="grid grid-cols-2 gap-2">
        <Button size="car" variant="secondary" onClick={several.dismiss}>
          {t('cancel')}
        </Button>
        <Button size="car" variant="destructive" onClick={several.confirm}>
          <ListMinus aria-hidden />
          {t('removeAction')}
        </Button>
      </div>
    </Sheet>
  )
}

function Bar({ several }: { several: RemoveSeveral }) {
  const { t } = useT()
  const { running, selecting, chosen, watched } = several
  return (
    <div className="pointer-events-auto w-full border-t border-border bg-popover text-popover-foreground">
      <div className="mx-auto flex w-full max-w-[1800px] items-center gap-3 px-4 py-3 sm:px-6">
        {running ? (
          <p role="status" className="flex h-14 flex-1 items-center gap-3 text-lg tabular-nums">
            <LoaderCircle aria-hidden className="size-6 animate-spin" />
            {running.done === null
              ? t(running.action === 'removing' ? 'removingAll' : 'restoringAll', { n: running.total })
              : t(running.action === 'removing' ? 'removingProgress' : 'restoringProgress', { done: running.done, n: running.total })}
          </p>
        ) : (
          <>
            <Button size="car" variant="destructive" disabled={!chosen.length} onClick={several.askSelected}>
              <ListMinus aria-hidden />
              {t('removeSelected', { n: chosen.length })}
            </Button>
            {watched.length > 0 && (
              <Button size="car" variant="secondary" onClick={several.selectWatched}>
                <CheckCheck aria-hidden />
                {t('selectWatched')}
              </Button>
            )}
          </>
        )}
        {selecting && (
          <Button size="car" variant="ghost" className="ml-auto" disabled={running !== null} onClick={several.cancel}>
            {t('cancel')}
          </Button>
        )}
      </div>
    </div>
  )
}

function Notice({ outcome, playlist, reasons, onUndo }: { outcome: Outcome; playlist: string; reasons: Reasons; onUndo: () => void }) {
  const { t } = useT()
  const { lines, problem, undo } = notice(t, outcome, playlist, reasons)
  const settings = outcome.kind === 'error' && reasonOf(reasons, outcome.error)?.settings
  return (
    <div
      role={problem && !lines.length ? 'alert' : 'status'}
      className="pointer-events-auto mx-4 flex max-w-3xl items-center gap-4 rounded-2xl bg-popover py-2 pr-2 pl-5 text-lg text-popover-foreground shadow-lg ring-1 ring-foreground/10"
    >
      <div className="flex min-h-14 flex-col justify-center">
        {lines.map((line) => <p key={line}>{line}</p>)}
        {problem && <p className="text-destructive">{problem}</p>}
      </div>
      {settings && (
        <Button asChild size="car" variant="ghost">
          <Link href={settings}>{t('openSettings')}</Link>
        </Button>
      )}
      {undo && (
        <Button size="car" variant="secondary" onClick={onUndo}>
          <Undo2 aria-hidden />
          {t('undo')}
        </Button>
      )}
    </div>
  )
}

/** What happened, what didn't, and whether Undo can (still) put it back. */
function notice(t: T, outcome: Outcome, playlist: string, reasons: Reasons): { lines: string[]; problem?: string; undo?: boolean } {
  const known = (reason: string | null | undefined) => (reason && Object.hasOwn(reasons, reason) ? reasons[reason] : undefined)
  if (outcome.kind === 'error') {
    const { error, undo } = outcome
    const why = reasonOf(reasons, error)
    if (undo && why?.overForToday) return { lines: [], problem: t('batchRestoredSome', { n: 0, left: removedCount(undo), reason: why.short }) }
    if (isGatewayError(error)) return { lines: [], problem: t(outcome.followed ? 'batchTimedOut' : 'batchLost') }
    return { lines: [], problem: errorText(t, reasons, error), undo: !!undo }
  }
  const { done, failed } = summarize(outcome.batch)
  const count = failed.reduce((sum, f) => sum + f.count, 0)
  const reason = [...new Set(failed.map((f) => known(f.reason)?.short ?? t('reasonUnknown')))].join(' · ')
  if (outcome.kind === 'removed') {
    return {
      lines: done.length ? [done.length === 1 ? t('removedFrom', { playlist }) : t('batchRemoved', { n: done.length })] : [],
      problem: count ? t('batchFailed', { n: count, reason }) : undefined,
      undo: removedCount(outcome.batch) > 0,
    }
  }
  if (known(outcome.batch.stopped)?.overForToday) {
    return { lines: [], problem: t('batchRestoredSome', { n: done.length, left: count, reason }) }
  }
  return {
    lines: done.length ? [t('batchRestored', { n: done.length })] : [],
    problem: count ? t('batchRestoreFailed', { n: count, reason }) : undefined,
    undo: count > 0,
  }
}
