import { useEffect } from 'react'

import { Button } from '@/components/ui/button'

import { useTubeT } from '../lib/strings'

/** How long an Undo is offered. */
export const UNDO_MS = 5000

/** Bottom centre, over everything: what just happened, with Undo, for UNDO_MS. */
export function UndoToast({ text, onUndo, onDone, busy }: { text: string; onUndo: () => void; onDone: () => void; busy?: boolean }) {
  const { t } = useTubeT()
  useEffect(() => {
    if (busy) return
    const timer = window.setTimeout(onDone, UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [onDone, busy])
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      <div
        role="status"
        className="pointer-events-auto flex items-center gap-4 rounded-2xl bg-popover py-2 pr-2 pl-5 text-base text-popover-foreground shadow-lg ring-1 ring-foreground/10"
      >
        <span>{text}</span>
        <Button size="car" variant="secondary" disabled={busy} onClick={onUndo}>
          {t('undo')}
        </Button>
      </div>
    </div>
  )
}
