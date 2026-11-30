import { ApiError } from '@/lib/api/client'

import type { Inbox, InboxItem } from '../types'

/** The first retry after a failed wait, doubling up to MAX_BACKOFF_MS. */
export const BASE_BACKOFF_MS = 2_000
export const MAX_BACKOFF_MS = 60_000
/** An empty answer quicker than this (a proxy cutting the wait short) waits the rest, so
 * a misbehaving server can't make the loop spin. */
export const MIN_ROUND_MS = 1_000

export const backoffMs = (failures: number) => Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (failures - 1))

interface WatcherOptions {
  wait: (after: number, signal: AbortSignal) => Promise<Inbox>
  /** Newer videos, newest first, and the cursor after them. */
  onItems: (items: InboxItem[], cursor: number) => void
  /** A 4xx: the loop has stopped (a 401 means signed out). */
  onRefused: (error: ApiError) => void
  now?: () => number
}

/** The car's long-poll loop for videos sent from a phone. Framework-free: `start` and
 * `stop` follow the page's visibility; a stop aborts the wait in flight. Network and
 * 5xx errors back off; a 4xx ends the loop (never retried: see the fail2ban contract). */
export class InboxWatcher {
  private running = false
  private failures = 0
  private abort?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private readonly o: WatcherOptions
  cursor: number

  constructor(cursor: number, options: WatcherOptions) {
    this.cursor = cursor
    this.o = options
  }

  get active() {
    return this.running
  }

  start() {
    if (this.running) return
    this.running = true
    this.failures = 0
    void this.poll()
  }

  stop() {
    this.running = false
    this.abort?.abort()
    this.abort = undefined
    clearTimeout(this.timer)
  }

  private schedule(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.poll(), ms)
  }

  private async poll() {
    if (!this.running) return
    const now = this.o.now ?? Date.now
    const abort = new AbortController()
    this.abort = abort
    const started = now()
    try {
      const r = await this.o.wait(this.cursor, abort.signal)
      if (!this.running || abort.signal.aborted) return
      this.failures = 0
      this.cursor = Math.max(this.cursor, r.cursor)
      if (r.items.length) this.o.onItems(r.items, this.cursor)
      const took = now() - started
      this.schedule(r.items.length || took >= MIN_ROUND_MS ? 0 : MIN_ROUND_MS - took)
    } catch (e) {
      if (!this.running || abort.signal.aborted) return
      if (e instanceof ApiError && e.status < 500) {
        this.running = false
        this.o.onRefused(e)
        return
      }
      this.failures += 1
      this.schedule(backoffMs(this.failures))
    }
  }
}
