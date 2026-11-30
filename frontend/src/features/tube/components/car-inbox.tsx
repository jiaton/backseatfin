import { useInboxWatch } from '../hooks/use-inbox-watch'
import { InboxBanner } from './inbox-banner'

/** The car side of "send to car": waits for videos from the phone while the app is
 * open and shows the newest as a banner. */
export function CarInbox() {
  const { item, close } = useInboxWatch()
  return item ? <InboxBanner key={item.video.id + item.sent_at} item={item} onClose={close} /> : null
}
