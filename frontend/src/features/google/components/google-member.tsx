import { useState } from 'react'

import { GMark } from '@/components/google-mark'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Sheet } from '@/components/ui/sheet'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

import { useDisconnectProfileGoogle, useGoogleAccounts, useGoogleStatus } from '../api/use-google'
import { shortDate } from '../lib/format'

/** Every profile's Google account, for the owner (nothing without the Google settings). */
function useAccount(profileId: number) {
  const available = Boolean(useGoogleStatus().data?.available)
  const accounts = useGoogleAccounts(available)
  return available ? accounts.data?.find((a) => a.profile_id === profileId) : undefined
}

/** Members: a profile's Google line (connected as …, not connected, or needs
 * reconnecting in the warning colour). */
export function GoogleMemberLine({ profileId }: { profileId: number }) {
  const { t } = useT()
  const account = useAccount(profileId)
  if (!account) return null
  const channel = account.channel_title || 'Google'
  const connectedAs = account.channel_title ? t('googleConnectedAs', { channel }) : t('googleConnectedUnnamed')
  const warn = account.connected && account.needs_reconnect
  const text = !account.connected
    ? t('googleNotConnected')
    : warn
      ? t('googleNeedsReconnect', { channel })
      : connectedAs
  return (
    <span className={cn('flex items-center gap-1 truncate text-xs', warn ? 'text-status-warning' : 'text-muted-foreground')}>
      <GMark />
      <span className="truncate">{text}</span>
    </span>
  )
}

/** A member's page (owner): their Google account, with Disconnect. */
export function GoogleMemberCard({ profileId, name }: { profileId: number; name: string }) {
  const { t, lang } = useT()
  const account = useAccount(profileId)
  const [confirming, setConfirming] = useState(false)
  const disconnect = useDisconnectProfileGoogle()
  if (!account) return null
  const channel = account.channel_title || 'Google'
  const connectedAs = account.channel_title ? t('googleConnectedAs', { channel }) : t('googleConnectedUnnamed')
  const warn = account.connected && account.needs_reconnect
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{t('googleTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-muted text-xl">
          <GMark />
        </span>
        <div className="min-w-0 flex-1 basis-48">
          {!account.connected ? (
            <p className="text-base text-muted-foreground">{t('googleNotConnected')}</p>
          ) : (
            <>
              <p className={cn('text-base font-medium', warn && 'text-status-warning')}>
                {warn ? t('googleNeedsReconnect', { channel }) : connectedAs}
              </p>
              <p className="text-sm text-muted-foreground">
                {warn ? t('googleMemberReconnect', { name }) : t('googleMemberSince', { date: shortDate(account.connected_at, lang), name })}
              </p>
            </>
          )}
        </div>
        {account.connected && (
          <Button size="car" variant="secondary" onClick={() => setConfirming(true)}>
            {t('googleDisconnect')}
          </Button>
        )}
      </CardContent>
      {confirming && (
        <Sheet title={t('googleDisconnectTitle')} onClose={() => setConfirming(false)}>
          <p className="text-base text-muted-foreground">{t('googleMemberDisconnectBody', { name })}</p>
          <p className="text-base text-muted-foreground">{t('googleMemberDisconnectPrivate')}</p>
          {disconnect.error && (
            <p role="alert" className="text-sm text-destructive">
              {t('error', { message: disconnect.error.message })}
            </p>
          )}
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
              {t('googleDisconnect')}
            </Button>
          </div>
        </Sheet>
      )}
    </Card>
  )
}
