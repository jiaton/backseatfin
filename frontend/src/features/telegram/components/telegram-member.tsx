import { Send } from 'lucide-react'

import { useT } from '@/lib/i18n'

import { useTelegramAccounts } from '../api/use-telegram'

/** Members: says that a profile has a Telegram chat connected (nothing when it hasn't). */
export function TelegramMemberLine({ profileId }: { profileId: number }) {
  const { t } = useT()
  const accounts = useTelegramAccounts().data
  if (!accounts?.some((a) => a.profile_id === profileId)) return null
  return (
    <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
      <Send aria-hidden className="size-3" />
      {t('telegramConnected')}
    </span>
  )
}
