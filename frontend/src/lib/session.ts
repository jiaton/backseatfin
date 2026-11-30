import { api, unwrap } from '@/lib/api/client'
import { SESSION_KEY } from '@/lib/query-client'

/** Who this browser is signed in as (and whose profile): one query, shared by the auth
 * feature and the settings button every screen's header has. */
export const sessionQuery = {
  queryKey: SESSION_KEY,
  queryFn: () => unwrap(api.GET('/api/auth/session')),
}
