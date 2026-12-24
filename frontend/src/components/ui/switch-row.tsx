import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

/** An on/off switch sized for the car: the whole row is the target (≥ 56 px). */
export function SwitchRow({ label, hint, on, disabled, onChange }: {
  label: ReactNode
  hint?: ReactNode
  on: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-14 w-full items-center gap-4 rounded-xl px-1 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-base">{label}</span>
        {hint && <span className="block text-sm text-muted-foreground">{hint}</span>}
      </span>
      <span aria-hidden className={cn('relative h-8 w-14 shrink-0 rounded-full transition-colors', on ? 'bg-brand' : 'bg-input')}>
        <span className={cn('absolute top-1 size-6 rounded-full bg-foreground transition-all', on ? 'left-7' : 'left-1')} />
      </span>
    </button>
  )
}
