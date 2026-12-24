import { errorText, type ReasonWords } from '@/components/removal'
import { errorReason } from '@/lib/api/client'
import { useT } from '@/lib/i18n'

import type { GoogleReason } from '../types'
import { type TubeTranslate, useTubeT } from './strings'

/** Settings' Google card. */
export const GOOGLE_SETTINGS = '/settings#google'

/** Google's reasons in words. */
export const googleReasons = (t: TubeTranslate): Record<GoogleReason, ReasonWords> => ({
  not_owned: { text: t('rmNotOwned'), short: t('whyNotOwned') },
  reconnect: { text: t('rmReconnect'), short: t('whyReconnect'), settings: GOOGLE_SETTINGS },
  not_connected: { text: t('rmNotConnected'), short: t('whyReconnect'), settings: GOOGLE_SETTINGS },
  quota: { text: t('rmQuota'), short: t('whyQuota'), overForToday: true },
  unavailable: { text: t('rmUnavailable'), short: t('whyUnavailable') },
  not_found: { text: t('rmNotFound'), short: t('whyNotFound') },
})

/** Why changing a playlist failed, in words (Google's reason when there is one). */
export function usePlaylistErrorText(): (e: unknown) => string {
  const { t } = useT()
  const { t: tube } = useTubeT()
  return (e) => errorText(t, googleReasons(tube), e)
}

/** Google's quota is used up, or it can't be reached. */
export const isGoogleBusy = (e: unknown) => ['quota', 'unavailable'].includes(errorReason(e) ?? '')

/** Google needs (re)connecting: worth a way to Settings. */
export const needsGoogleSettings = (e: unknown) => ['reconnect', 'not_connected'].includes(errorReason(e) ?? '')
