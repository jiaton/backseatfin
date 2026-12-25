import { Send } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Sheet } from '@/components/ui/sheet'
import { useT } from '@/lib/i18n'

import { useDisconnectProfileTelegram, useTelegramAccounts } from '../api/use-telegram'
import { shortDate } from '../lib/format'

const useAccount = (profileId: number) => useTelegramAccounts().data?.find((a) => a.profile_id === profileId)

/** Members: says that a profile has a Telegram chat connected (nothing when it hasn't). */
export function TelegramMemberLine({ profileId }: { profileId: number }) {
  const { t } = useT()
  if (!useAccount(profileId)) return null
  return (
    <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
      <Send aria-hidden className="size-3" />
      {t('telegramConnected')}
    </span>
  )
}

/** A member's page (owner): their connected chat, with Disconnect. */
export function TelegramMemberCard({ profileId, name }: { profileId: number; name: string }) {
  const { t, lang } = useT()
  const account = useAccount(profileId)
  const [confirming, setConfirming] = useState(false)
  const disconnect = useDisconnectProfileTelegram()
  if (!account) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{t('telegramTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-full bg-muted">
          <Send className="size-5" />
        </span>
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-base font-medium">{t('telegramConnected')}</p>
          <p className="text-sm text-muted-foreground">{t('telegramMemberSince', { date: shortDate(account.linked_at, lang), name })}</p>
        </div>
        <Button size="car" variant="secondary" onClick={() => setConfirming(true)}>
          {t('telegramDisconnect')}
        </Button>
      </CardContent>
      {confirming && (
        <Sheet title={t('telegramDisconnectTitle')} onClose={() => setConfirming(false)}>
          <p className="text-base text-muted-foreground">{t('telegramMemberDisconnectBody', { name })}</p>
          {disconnect.error && <p role="alert" className="text-sm text-destructive">{t('error', { message: disconnect.error.message })}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button size="car" variant="secondary" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </Button>
            <Button
              size="car"
              variant="destructive"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate(profileId, { onSuccess: () => setConfirming(false) })}
            >
              {t('telegramDisconnect')}
            </Button>
          </div>
        </Sheet>
      )}
    </Card>
  )
}
