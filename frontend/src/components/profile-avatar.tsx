import { cn } from '@/lib/utils'

const COLORS = ['bg-avatar-1', 'bg-avatar-2', 'bg-avatar-3', 'bg-avatar-4', 'bg-avatar-5']

/** A profile's initial on its steady colour (by profile id). Decorative: the name is
 * always said next to it or in the label of what holds it. */
export function ProfileAvatar({ id, name, className }: { id: number; name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-10 shrink-0 place-items-center rounded-full text-lg font-semibold text-avatar-foreground',
        COLORS[(Math.max(1, id) - 1) % COLORS.length],
        className,
      )}
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}
