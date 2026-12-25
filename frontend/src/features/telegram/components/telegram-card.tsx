import { Send } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { QrCode } from '@/components/ui/qr-code'
import { useT } from '@/lib/i18n'

import { useConnectTelegram, useDisconnectTelegram, useRefreshAccounts, useTelegramStatus } from '../api/use-telegram'

/** Settings: connect a private Telegram chat to this profile, so that links sent to the
 * server's bot go to its cars. Hidden when the server has no bot. The one-time link opens
 * Telegram on a phone; on a wide screen (the car, a computer) a QR brings it there. */
export function TelegramCard() {
  const { t, lang } = useT()
  const connect = useConnectTelegram()
  const disconnect = useDisconnectTelegram()
  const refreshAccounts = useRefreshAccounts()
  const [expired, setExpired] = useState(false)
  const link = expired ? undefined : connect.data
  const status = useTelegramStatus(Boolean(link)).data
  const connected = Boolean(status?.connected)
  useEffect(() => {
    if (!link) return
    const timer = setTimeout(() => setExpired(true), link.expires_in * 1000)
    return () => clearTimeout(timer)
  }, [link])
  const { reset } = connect
  useEffect(() => {
    if (!connected || !link) return
    reset() // used: not shown again after a Disconnect
    void refreshAccounts()
  }, [connected, link, reset, refreshAccounts])
  if (!status) return null
  const error = connect.error ?? disconnect.error
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{t('telegramTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {connected ? (
          <div className="flex flex-wrap items-center gap-3">
            <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-full bg-muted">
              <Send className="size-5" />
            </span>
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-base font-medium">{t('telegramConnected')}</p>
              <p className="text-sm text-muted-foreground">
                {t('telegramSince', { date: new Date(status.linked_at!).toLocaleDateString(lang, { month: 'short', day: 'numeric' }) })}
              </p>
            </div>
            <Button size="car" variant="secondary" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
              {t('telegramDisconnect')}
            </Button>
          </div>
        ) : (
          <>
            <p className="text-base text-muted-foreground">{t('telegramWhat')}</p>
            <p className="text-sm text-muted-foreground">
              {t('telegramData')} <a href="/privacy" className="underline underline-offset-4">{t('privacy')}</a>
            </p>
            {link ? (
              <div className="flex items-center gap-4">
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <Button asChild size="car" variant="brand" className="self-start">
                    <a href={link.url} target="_blank" rel="noopener noreferrer">
                      <Send aria-hidden />
                      {t('telegramOpen')}
                    </a>
                  </Button>
                  <p className="text-sm text-muted-foreground">{t('telegramSteps')}</p>
                </div>
                <div className="hidden shrink-0 flex-col items-center gap-2 md:flex">
                  <p className="text-sm text-muted-foreground">{t('telegramScan')}</p>
                  <QrCode value={link.url} label={t('telegramQrLabel')} className="size-40 rounded-lg" />
                </div>
              </div>
            ) : (
              <>
                {expired && <p role="status" className="text-sm text-muted-foreground">{t('telegramExpired')}</p>}
                <Button
                  size="car"
                  variant="brand"
                  className="self-start"
                  disabled={connect.isPending}
                  onClick={() => connect.mutate(undefined, { onSuccess: () => setExpired(false) })}
                >
                  <Send aria-hidden />
                  {t('telegramConnect')}
                </Button>
              </>
            )}
          </>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{t('error', { message: error.message })}</p>}
      </CardContent>
    </Card>
  )
}
