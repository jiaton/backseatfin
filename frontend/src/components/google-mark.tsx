import { cn } from '@/lib/utils'

/** Google's "G" in the foreground colour (no brand colours, no logo copy). */
export function GMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('font-bold', className)}>
      G
    </span>
  )
}
