import { useMutation } from '@tanstack/react-query'
import { ListMinus } from 'lucide-react'
import { useCallback, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { Sheet } from '@/components/ui/sheet'
import { useT } from '@/lib/i18n'

import { UndoToast } from './undo-toast'
import { errorText, reasonOf, type Reasons } from './words'

/** On a video's page opened from a list the viewer can change: "Remove from <playlist>" (asks
 * once), then Undo for a few seconds. `R` is what the source's `remove` answers and its `undo`
 * needs. Both throw when nothing changed; what else shows the list is theirs to update. */
export function RemoveOne<R>({ playlist, note, reasons, remove, undo, playlistOf, onError }: {
  /** The list's name. */
  playlist: string
  /** Under the question: what is removed, and what that does besides. */
  note?: string
  reasons: Reasons
  remove: () => Promise<R>
  undo: (removed: R) => Promise<unknown>
  /** The list's name as the source's answer has it, if that is better. */
  playlistOf?: (removed: R) => string | null | undefined
  /** Removing failed. */
  onError?: (error: unknown) => void
}) {
  const { t } = useT()
  const [confirming, setConfirming] = useState(false)
  const [removal, setRemoval] = useState<{ answer: R } | null>(null)
  const [toast, setToast] = useState(false)
  const removing = useMutation({ mutationFn: () => remove() })
  const undoing = useMutation({ mutationFn: (removed: R) => undo(removed) })
  const error = removing.error ?? undoing.error
  const settings = error && reasonOf(reasons, error)?.settings
  const hideToast = useCallback(() => setToast(false), [])

  const confirm = () =>
    removing.mutate(undefined, {
      onSuccess: (answer) => {
        setRemoval({ answer })
        setToast(true)
        undoing.reset()
      },
      onError,
      onSettled: () => setConfirming(false),
    })
  const putBack = () =>
    removal &&
    undoing.mutate(removal.answer, {
      onSuccess: () => {
        setRemoval(null)
        setToast(false)
      },
    })

  return (
    <>
      {!removal && (
        <Button size="car" variant="secondary" disabled={removing.isPending} onClick={() => setConfirming(true)}>
          <ListMinus aria-hidden />
          {t('removeFrom', { playlist })}
        </Button>
      )}
      {error && (
        <p role="alert" className="flex basis-full flex-wrap items-center gap-x-3 text-base text-destructive">
          {errorText(t, reasons, error)}
          {settings && (
            <Button asChild size="car" variant="ghost">
              <Link href={settings}>{t('openSettings')}</Link>
            </Button>
          )}
        </p>
      )}
      {confirming && (
        <Sheet title={t('removeConfirmTitle', { playlist })} onClose={() => setConfirming(false)}>
          {note && <p className="text-base text-muted-foreground">{note}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button size="car" variant="secondary" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </Button>
            <Button size="car" variant="destructive" disabled={removing.isPending} onClick={confirm}>
              <ListMinus aria-hidden />
              {t('removeAction')}
            </Button>
          </div>
        </Sheet>
      )}
      {removal && toast && (
        <UndoToast text={t('removedFrom', { playlist: playlistOf?.(removal.answer) ?? playlist })} busy={undoing.isPending} onUndo={putBack} onDone={hideToast} />
      )}
    </>
  )
}
