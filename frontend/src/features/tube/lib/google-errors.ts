import { errorReason } from '@/lib/api/client'

import type { GoogleReason } from '../types'
import type { TubeKey, TubeTranslate } from './strings'

const WORDING: Record<GoogleReason, TubeKey> = {
  not_owned: 'rmNotOwned',
  reconnect: 'rmReconnect',
  not_connected: 'rmNotConnected',
  quota: 'rmQuota',
  unavailable: 'rmUnavailable',
  not_found: 'rmNotFound',
}

/** Why changing a playlist failed, in words (Google's reason when there is one). */
export function playlistErrorText(t: TubeTranslate, e: unknown): string {
  const key = WORDING[errorReason(e) as GoogleReason]
  return key ? t(key) : t('rmFailed', { message: e instanceof Error ? e.message : String(e) })
}

const SHORT: Record<GoogleReason, TubeKey> = {
  not_owned: 'whyNotOwned',
  reconnect: 'whyReconnect',
  not_connected: 'whyReconnect',
  quota: 'whyQuota',
  unavailable: 'whyUnavailable',
  not_found: 'whyNotFound',
}

/** The same in a few words, for "3 couldn't be removed (…)". */
export const shortReason = (t: TubeTranslate, reason: GoogleReason) => t(SHORT[reason])

/** Settings' Google card. */
export const GOOGLE_SETTINGS = '/settings#google'

/** Google's quota is used up, or it can't be reached. */
export const isGoogleBusy = (e: unknown) => ['quota', 'unavailable'].includes(errorReason(e) ?? '')

/** Google needs (re)connecting: worth a way to Settings. */
export const needsGoogleSettings = (e: unknown) => ['reconnect', 'not_connected'].includes(errorReason(e) ?? '')
