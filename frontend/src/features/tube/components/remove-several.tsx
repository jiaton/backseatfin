import { CheckCheck, ListChecks, ListMinus, LoaderCircle, Undo2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { Sheet } from '@/components/ui/sheet'
import { errorReason, isGatewayError } from '@/lib/api/client'

import type { Outcome, RemoveSeveral } from '../hooks/use-remove-several'
import { removedCount, summarize } from '../lib/batch'
import { GOOGLE_SETTINGS, needsGoogleSettings, playlistErrorText, shortReason } from '../lib/google-errors'
import { type TubeTranslate, useTubeT } from '../lib/strings'

/** The page's own buttons for it (only on a playlist the profile's account owns). */
export function RemoveSeveralButtons({ several }: { several: RemoveSeveral }) {
  const { t } = useTubeT()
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
export function RemoveSeveralPanel({ several, playlist }: { several: RemoveSeveral; playlist: string }) {
  const { asking, outcome, running, selecting } = several
  return (
    <>
      {asking && <ConfirmSheet several={several} playlist={playlist} />}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-3">
        {outcome && !running && <Notice outcome={outcome} playlist={playlist} onUndo={several.undo} />}
        {selecting || running ? <Bar several={several} /> : outcome && <div className="h-3" />}
      </div>
    </>
  )
}

function ConfirmSheet({ several, playlist }: { several: RemoveSeveral; playlist: string }) {
  const { t } = useTubeT()
  const { ids, left, watched } = several.asking!
  return (
    <Sheet
      title={ids.length === 1 ? t('removeConfirmTitle', { playlist }) : t('batchConfirmTitle', { n: ids.length, playlist })}
      onClose={several.dismiss}
    >
      <p className="text-lg text-muted-foreground">{t('batchConfirmBody')}</p>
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
  const { t } = useTubeT()
  const { running, selecting, chosen, watched } = several
  return (
    <div className="pointer-events-auto w-full border-t border-border bg-popover text-popover-foreground">
      <div className="mx-auto flex w-full max-w-[1800px] items-center gap-3 px-4 py-3 sm:px-6">
        {running ? (
          <p role="status" className="flex h-14 flex-1 items-center gap-3 text-lg tabular-nums">
            <LoaderCircle aria-hidden className="size-6 animate-spin" />
            {t(running.action === 'removing' ? 'removingProgress' : 'restoringProgress', { done: running.done, n: running.total })}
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

function Notice({ outcome, playlist, onUndo }: { outcome: Outcome; playlist: string; onUndo: (batch: Parameters<RemoveSeveral['undo']>[0]) => void }) {
  const { t } = useTubeT()
  const { lines, problem, undo } = notice(t, outcome, playlist)
  return (
    <div
      role={problem && !lines.length ? 'alert' : 'status'}
      className="pointer-events-auto mx-4 flex max-w-3xl items-center gap-4 rounded-2xl bg-popover py-2 pr-2 pl-5 text-lg text-popover-foreground shadow-lg ring-1 ring-foreground/10"
    >
      <div className="flex min-h-14 flex-col justify-center">
        {lines.map((line) => <p key={line}>{line}</p>)}
        {problem && <p className="text-destructive">{problem}</p>}
      </div>
      {outcome.kind === 'error' && needsGoogleSettings(outcome.error) && (
        <Button asChild size="car" variant="ghost">
          <Link href={GOOGLE_SETTINGS}>{t('openSettings')}</Link>
        </Button>
      )}
      {undo && (
        <Button size="car" variant="secondary" onClick={() => onUndo(undo)}>
          <Undo2 aria-hidden />
          {t('undo')}
        </Button>
      )}
    </div>
  )
}

/** What happened, what didn't, and the batch Undo can (still) put back. */
function notice(t: TubeTranslate, outcome: Outcome, playlist: string) {
  if (outcome.kind === 'error') {
    const { error, undo } = outcome
    if (undo && errorReason(error) === 'quota') {
      return { lines: [], problem: t('batchRestoredSome', { n: 0, left: removedCount(undo), reason: shortReason(t, 'quota') }) }
    }
    if (isGatewayError(error)) return { lines: [], problem: t('batchTimedOut') }
    return { lines: [], problem: playlistErrorText(t, error), undo }
  }
  const { done, failed } = summarize(outcome.batch)
  const count = failed.reduce((sum, f) => sum + f.count, 0)
  const reason = failed.map((f) => shortReason(t, f.reason)).join(' · ')
  if (outcome.kind === 'removed') {
    return {
      lines: done.length ? [done.length === 1 ? t('removedFrom', { playlist }) : t('batchRemoved', { n: done.length })] : [],
      problem: count ? t('batchFailed', { n: count, reason }) : undefined,
      undo: outcome.undoable ? outcome.batch : undefined,
    }
  }
  if (outcome.batch.stopped === 'quota') {
    return { lines: [], problem: t('batchRestoredSome', { n: done.length, left: count, reason }) }
  }
  return {
    lines: done.length ? [t('batchRestored', { n: done.length })] : [],
    problem: count ? t('batchRestoreFailed', { n: count, reason }) : undefined,
    undo: outcome.retry ? outcome.batch : undefined,
  }
}
