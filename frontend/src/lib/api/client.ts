import createClient from 'openapi-fetch'

import { isBlockedReason, YOUTUBE_BLOCKED } from '@/lib/api/blocked'
import type { paths } from '@/lib/api/schema'
import { API_PREFIX } from '@/player/net'

// On the car host everything of ours lives under /car; see player/net.
export { API_PREFIX }

export class ApiError extends Error {
  status: number
  /** A machine-readable reason, when the API gave one (`{detail: {reason, message}}`,
   * e.g. Google's refusals: not_owned, reconnect, quota…). */
  reason?: string
  /** Everything the API said with that reason. */
  detail?: Readonly<Record<string, unknown>>

  constructor(status: number, message: string, reason?: string, detail?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.reason = reason
    this.detail = detail
  }
}


// Auth is an HttpOnly cookie (device or player session), sent automatically on
// same-origin requests — there is no credential for this code to attach.
export const api = createClient<paths>({
  baseUrl: window.location.origin + API_PREFIX,
  // Resolve fetch per call instead of capturing it at import time, so anything that
  // wraps fetch later (MSW in tests) is honored.
  fetch: (request) => globalThis.fetch(request),
})

/** openapi-fetch returns {data, error, response}; turn failures into thrown ApiErrors
 * so TanStack Query sees them as errors. */
export async function unwrap<T>(
  promise: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await promise
  if (!response.ok) {
    const detail = (error as { detail?: unknown } | undefined)?.detail
    if (detail && typeof detail === 'object' && 'reason' in detail) {
      const { reason, message } = detail as { reason: unknown; message?: unknown }
      throw new ApiError(response.status, typeof message === 'string' ? message : response.statusText, String(reason), { ...detail })
    }
    throw new ApiError(response.status, typeof detail === 'string' ? detail : response.statusText)
  }
  return data as T
}

/** The API's reason for a refusal (see ApiError.reason), if any. */
export const errorReason = (e: unknown) => (e instanceof ApiError ? e.reason : undefined)

/** YouTube's bot check stopped the server (see YOUTUBE_BLOCKED). */
export const isYoutubeBlocked = (e: unknown) => errorReason(e) === YOUTUBE_BLOCKED

/** A source, YouTube or an extension's, is blocking the server for now (503). */
export const isSourceBlocked = (e: unknown) => e instanceof ApiError && e.status === 503 && isBlockedReason(e.reason)

/** 502, 504, and other proxies' own timeouts: 408, 524 (Cloudflare). */
const GATEWAY = new Set([408, 502, 504, 524])

/** A proxy gave up on the server, which may still be working on it. */
export const isGatewayError = (e: unknown) => e instanceof ApiError && !e.reason && GATEWAY.has(e.status)

export const isUnauthorized = (e: unknown) => e instanceof ApiError && e.status === 401
