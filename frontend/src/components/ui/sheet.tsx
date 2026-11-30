import { X } from 'lucide-react'
import { type ReactNode, useEffect, useId } from 'react'

import { Button } from '@/components/ui/button'
import { useT } from '@/lib/i18n'

/** A panel from the bottom over a dimmed page (phone-first; centred on a wide screen).
 * Escape or the × closes it. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useT()
  const titleId = useId()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-30 flex flex-col justify-end bg-scrim sm:items-center sm:justify-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex w-full flex-col gap-3 rounded-t-3xl bg-card p-4 pb-8 sm:max-w-lg sm:rounded-3xl sm:pb-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="text-xl font-semibold">
            {title}
          </h2>
          <Button size="icon-car" variant="ghost" aria-label={t('close')} onClick={onClose}>
            <X aria-hidden />
          </Button>
        </div>
        {children}
      </div>
    </div>
  )
}
