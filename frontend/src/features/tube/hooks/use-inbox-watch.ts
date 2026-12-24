import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { canOpen } from '@/extensions/inbox'
import { isUnauthorized } from '@/lib/api/client'
import { SESSION_KEY } from '@/lib/query-client'

import { addToInbox, useInbox, waitInbox } from '../api/use-inbox'
import { InboxWatcher } from '../lib/inbox-watcher'
import type { InboxItem } from '../types'

/** A video sent this recently and not dismissed is shown when the app opens: sent from
 * the phone before getting in, it should greet the car. Older ones are only in the row. */
export const GREET_MS = 15 * 60_000

/** While the car's app is open and visible: wait for videos sent from a phone. Returns
 * the one to show in the banner (the newest arrival) and a way to close it. */
export function useInboxWatch(): { item: InboxItem | undefined; close: () => void } {
  const qc = useQueryClient()
  const inbox = useInbox()
  const [item, setItem] = useState<InboxItem>()
  // The loop starts once, from the cursor of the first answer; later refetches of the
  // inbox (window focus) don't restart it.
  const first = useRef(inbox.data)
  if (!first.current && inbox.data) first.current = inbox.data
  const ready = !!inbox.data

  useEffect(() => {
    const start = first.current
    if (!ready || !start) return
    const greet = start.items.find((i) => !i.dismissed && canOpen(i.video) && Date.now() - Date.parse(i.sent_at) < GREET_MS)
    if (greet) setItem(greet)
    const watcher = new InboxWatcher(start.cursor, {
      wait: waitInbox,
      onItems: (items, cursor) => {
        addToInbox(qc, items, cursor)
        const newest = items.find((i) => canOpen(i.video))
        if (newest) setItem(newest)
      },
      onRefused: (e) => {
        if (isUnauthorized(e)) void qc.invalidateQueries({ queryKey: SESSION_KEY })
      },
    })
    const follow = () => (document.hidden ? watcher.stop() : watcher.start())
    follow()
    document.addEventListener('visibilitychange', follow)
    return () => {
      document.removeEventListener('visibilitychange', follow)
      watcher.stop()
    }
  }, [ready, qc])

  return { item, close: () => setItem(undefined) }
}
