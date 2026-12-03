import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** "Privacy · Terms": pages of their own (privacy.html, terms.html), not routes of this
 * app, so plain links. */
export function LegalLinks({ className }: { className?: string }) {
  const { t } = useT()
  return (
    <footer className={cn('flex items-center justify-center gap-2 text-sm text-muted-foreground', className)}>
      <a href="/privacy" className="py-2 hover:underline">{t('privacy')}</a>
      <span aria-hidden>·</span>
      <a href="/terms" className="py-2 hover:underline">{t('terms')}</a>
    </footer>
  )
}
