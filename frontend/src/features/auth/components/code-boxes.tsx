import { forwardRef } from 'react'

import { cn } from '@/lib/utils'

import { CODE_LENGTH, formatCode, normalizeCode } from '../lib/invite-code'

/** An invite code as 4 + 4 big boxes. One real <input> lies over them (typing, pasting,
 * the keyboard and screen readers all work as usual); the boxes only draw it. */
export const CodeBoxes = forwardRef<HTMLInputElement, {
  value: string
  onChange: (code: string) => void
  label: string
  invalid?: boolean
}>(function CodeBoxes({ value, onChange, label, invalid }, ref) {
  const chars = value.padEnd(CODE_LENGTH, ' ').split('')
  const box = (c: string, i: number) => (
    <span
      key={i}
      className={cn(
        'grid h-14 w-9 place-items-center rounded-lg border bg-input/30 font-mono text-2xl font-semibold',
        invalid ? 'border-destructive' : i === value.length ? 'border-ring' : 'border-input',
      )}
    >
      {c.trim()}
    </span>
  )
  return (
    <div className="relative flex items-center justify-center gap-1.5">
      {chars.slice(0, 4).map(box)}
      <span aria-hidden className="px-1 text-2xl text-muted-foreground">
        –
      </span>
      {chars.slice(4).map((c, i) => box(c, i + 4))}
      <input
        ref={ref}
        aria-label={label}
        aria-invalid={invalid || undefined}
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        value={formatCode(value)}
        onChange={(e) => onChange(normalizeCode(e.target.value))}
        className="absolute inset-0 size-full cursor-text opacity-0"
      />
    </div>
  )
})
