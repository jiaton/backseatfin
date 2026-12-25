import { useMutation } from '@tanstack/react-query'

import { SwitchRow } from '@/components/ui/switch-row'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

import { errorText, type ListWords, type Reasons } from './words'

/** A list's "Remove videos after watching" switch. `set` throws when it stays as it was. */
export function RemoveAfterPlaySwitch({ enabled, hint, reasons, words, set, className }: {
  enabled: boolean
  /** While it's on: what happens when. */
  hint?: string
  reasons: Reasons
  words?: ListWords
  set: (enabled: boolean) => Promise<unknown>
  className?: string
}) {
  const { t } = useT()
  const toggle = useMutation({ mutationFn: (next: boolean) => set(next) })
  // While the answer is on its way the switch shows what was asked.
  const on = toggle.isPending ? Boolean(toggle.variables) : enabled
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <SwitchRow label={t('removeAfterPlay')} hint={on ? hint : undefined} on={on} disabled={toggle.isPending} onChange={(next) => toggle.mutate(next)} />
      {toggle.error && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(t, reasons, toggle.error, words)}
        </p>
      )}
    </div>
  )
}
