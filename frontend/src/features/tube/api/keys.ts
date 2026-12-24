/** Query keys for the tube feature (one place, so mutations invalidate the right ones). */
export const tubeKeys = {
  all: ['tube'] as const,
  home: ['tube', 'home'] as const,
  following: ['tube', 'following'] as const,
  /** The Google account's own playlists (Settings' picker). */
  own: ['tube', 'own-playlists'] as const,
  search: (q: string, kind: string) => ['tube', 'search', kind, q] as const,
  /** A video's page; with the `list` it was opened from (says whether that's one of the
   * profile's own playlists). Invalidating `video(id)` covers both. */
  video: (id: string, list?: string) => (list ? (['tube', 'video', id, list] as const) : (['tube', 'video', id] as const)),
  /** A video's card as a list showed it: lets its page draw at once while the full
   * details (a few seconds: YouTube is asked for its streams too) load. */
  card: (id: string) => ['tube', 'card', id] as const,
  channel: (id: string) => ['tube', 'channel', id] as const,
  playlist: (id: string) => ['tube', 'playlist', id] as const,
  /** How far the removal of several videos running on it is. */
  batch: (id: string) => ['tube', 'batch', id] as const,
  /** The video a pasted or shared link points at (the send page's preview). */
  preview: (text: string) => ['tube', 'preview', text] as const,
  /** Videos sent from a phone: the home row, the send page's "Sent recently". */
  inbox: ['tube', 'inbox'] as const,
}
