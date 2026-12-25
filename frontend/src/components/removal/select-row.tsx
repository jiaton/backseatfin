import { Check } from 'lucide-react'
import type { ReactNode } from 'react'

import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** A list's video while choosing some: a big check circle, and a tap anywhere on it
 * toggles. */
export function SelectRow({ title, picture, meta, checked, watched, disabled, onToggle }: {
  title: string
  /** 16:9, 10 rem wide (6 on the narrowest phones). */
  picture?: ReactNode
  /** A line under the title. */
  meta?: ReactNode
  checked: boolean
  watched: boolean
  disabled: boolean
  onToggle: () => void
}) {
  const { t } = useT()
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={title}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'grid grid-cols-[3.5rem_10rem_minmax(0,1fr)] items-center gap-4 rounded-2xl p-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
        'max-[24rem]:grid-cols-[3rem_6rem_minmax(0,1fr)] max-[24rem]:gap-2', // the narrowest phones
        checked && 'bg-muted',
      )}
    >
      <span
        className={cn(
          'grid size-12 place-items-center justify-self-center rounded-full border-2',
          checked ? 'border-brand bg-brand text-brand-foreground' : 'border-muted-foreground',
        )}
      >
        {checked && <Check aria-hidden className="size-7" strokeWidth={3} />}
      </span>
      {picture ?? <span className="aspect-video rounded-xl bg-muted" />}
      <span className="flex min-w-0 flex-col gap-1">
        <span className="line-clamp-2 text-lg leading-snug font-medium">{title}</span>
        <span className="flex min-w-0 items-center gap-2 max-[24rem]:flex-wrap">
          {watched && <span className="shrink-0 rounded-md border border-muted-foreground/60 px-2 py-0.5 text-sm">{t('watched')}</span>}
          {meta}
        </span>
      </span>
    </button>
  )
}
