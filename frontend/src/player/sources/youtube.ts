import { fetchTubeCaptions, fetchTubeVideo, reportTubeProgress } from '../api'
import { ENGINE_FORMAT, type EngineKind } from '../engines/types'
import { API_PREFIX, wsUrl } from '../net'
import { SERVER_LEVELS, youtubeLevels } from '../quality'
import type { TubeVideo } from '../api'
import type { PlaybackSource } from '../source'

/** A YouTube video through our server: it extracts YouTube's streams and passes the
 * H.264 through untouched (sound re-encoded to AAC) over the stream WebSocket, or
 * transcodes to MPEG-1 for JSMpeg. Progress is kept by our server, not YouTube. */
/** The display box the stream is told (maxw/maxh), or 0×0 when it's told none. */
export function sentBox({ w, h }: { w: number; h: number }): { w: number; h: number } {
  return w >= 160 && h >= 120 ? { w: Math.min(w, 4096), h: Math.min(h, 4096) } : { w: 0, h: 0 }
}

export async function createYoutubeSource(videoId: string, engine: EngineKind, list?: string): Promise<PlaybackSource & { page: TubeVideo }> {
  const page = await fetchTubeVideo(videoId, list)
  const { video, captions } = page
  const duration = video.duration_seconds ?? Number.NaN
  return {
    page,
    server: 'YouTube',
    item: {
      id: video.id,
      title: video.channel_name ? `${video.channel_name} · ${video.title}` : video.title,
      duration,
      audioTracks: [],
      subtitleTracks: captions.map((c, index) => ({ index, title: c.label, kind: 'text', isDefault: false, lang: c.lang, auto: c.auto })),
    },
    engines: [engine],
    reorder: true, // YouTube's H.264 has B-frames
    // The size the server will pick per level (passed-through H.264; JSMpeg is transcoded).
    levels: (kind, box = { w: 0, h: 0 }) => (kind === 'jsmpeg' ? SERVER_LEVELS.jsmpeg : youtubeLevels(page.stream_sizes, sentBox(box))),
    streamUrl: (start, kind, choice) => {
      const format = kind === 'jsmpeg' ? ENGINE_FORMAT.jsmpeg : ENGINE_FORMAT.webcodecs
      const q = new URLSearchParams({ source: `youtube:${video.id}`, t: String(Math.floor(start)), quality: choice.quality, format })
      if (format === ENGINE_FORMAT.webcodecs) q.set('flow', '1')
      const { w, h } = sentBox(choice.box)
      if (w) {
        q.set('maxw', String(w))
        q.set('maxh', String(h))
      }
      return wsUrl(`/api/stream/ws?${q}`)
    },
    // Through our server's image cache (YouTube's image hosts only).
    artwork: async () => {
      if (!video.thumbnail_url) return null
      const r = await fetch(`${API_PREFIX}/api/tube/image?u=${encodeURIComponent(video.thumbnail_url)}`)
      return r.ok ? r.blob() : null
    },
    // YouTube's captions are text, drawn by the page: switching needs no new stream.
    captions: (index) => fetchTubeCaptions(video.id, captions[index].id),
    report: (_event, position, _choice, opts = {}) =>
      reportTubeProgress(video.id, position, Number.isFinite(duration) ? duration : null, opts.leaving ?? false),
  }
}
