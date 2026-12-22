import type { CarAction, CarMediaDiag } from './car-buttons'
import { HOLD_RATE } from './car-position'
import type { EngineStats } from './engines/types'
import type { StringKey } from './i18n'
import { formatClock } from './params'

/** One sentence on how playback is going and, when it stutters, why: the network, the
 * server, or this device's decoder. Shown at the top of the stats panel. */
export interface Diagnosis {
  key: StringKey
  vars?: Record<string, string>
}

export interface PlayerState {
  paused: boolean
  retrying: boolean
  /** A picture is playing (readyState ≥ HAVE_ENOUGH_DATA). */
  started: boolean
  stats: EngineStats
}

/** Picture this far behind the clock = the decoder can't keep up. */
const DECODER_BEHIND_MS = 300
/** HLS: a segment taking this long before its first byte = the server is slow (a 3 s
 * segment must be ready well within 3 s). */
const SERVER_WAIT_MS = 2000
/** Less buffered than this, while data comes in slower than real time = stuttering. */
const LOW_BUFFER_S = 2
const REALTIME_MIN = 0.95

const mbps = (kbps: number) => (kbps / 1000).toFixed(1)

export function diagnose({ paused, retrying, started, stats: s }: PlayerState): Diagnosis {
  if (retrying) return { key: 'statsOutage' }
  if (paused) return { key: 'statsPaused', vars: { buffer: (s.bufferAheadS ?? 0).toFixed(1) } }
  if (!started) return { key: 'statsStarting' }
  // An empty buffer explains a picture behind the clock: nothing to decode, not slow
  // decoding (2026-10-23: "can't decode fast enough, 18 s behind" at 0.49× real time).
  const lowBuffer = (s.bufferAheadS ?? Number.POSITIVE_INFINITY) < LOW_BUFFER_S
  if (lowBuffer && (s.segmentWaitMs ?? 0) > SERVER_WAIT_MS) return { key: 'statsSlowServer', vars: { ms: String(s.segmentWaitMs) } }
  if (lowBuffer && s.realtime != null && s.realtime < REALTIME_MIN && s.streamKbps) {
    return { key: 'statsSlowData', vars: { rate: mbps(s.receiveKbps ?? 0), need: mbps(s.streamKbps) } }
  }
  if (!lowBuffer && (s.videoBehindMs ?? 0) > DECODER_BEHIND_MS) return { key: 'statsSlowDecoder', vars: { ms: String(s.videoBehindMs) } }
  return { key: 'statsOk' }
}

const ago = (at: number | undefined, now: number) => (at == null ? '–' : `${Math.max(0, Math.round((now - at) / 1000))}s ago`)

/** The microphone (car-mic.ts): "mic perm granted · gUM ok · open 3s", or "… · closed 8s
 * ago" / "… · never opened". gUM: ok, the error name, unavailable, pending or not tried.
 * "mic –" before the switch was ever on (nothing about the microphone touched), and
 * "mic off" with "Use the microphone" off (the default). */
function micText(d: Readonly<CarMediaDiag>, now: number) {
  if (d.micOff) return 'mic off'
  if (!d.micPerm) return 'mic –'
  const gum = !d.mic || d.mic === 'none' ? 'not tried' : d.mic
  const since = d.micOpenedAt == null ? '' : ` ${Math.max(0, Math.round((now - d.micOpenedAt) / 1000))}s`
  const state = d.micOpen ? `open${since}` : d.micClosedAt != null ? `closed ${ago(d.micClosedAt, now)}` : 'never opened'
  return `mic perm ${d.micPerm} · gUM ${gum} · ${state}`
}

/** What the card's progress bar was last told: "1:40 / 10:00 · rate 1", "held" for a
 * paused video (HOLD_RATE), "live" without a length; else "cleared" or the error name. */
function positionText(p: CarMediaDiag['position']) {
  if (typeof p !== 'object') return p ?? 'unset'
  const length = Number.isFinite(p.duration) ? formatClock(p.duration) : 'live'
  return `${formatClock(p.position)} / ${length} · rate ${p.playbackRate}${p.playbackRate === HOLD_RATE ? ' (held)' : ''}`
}

const clock = (at: number) => new Date(at).toTimeString().slice(0, 8)

/** One action with what came with it: "seekto 0.0 → −10 s 12:03:02", "seekto 754.2 fast …". */
function actionText(a: CarAction) {
  const details = [
    a.seekTime == null ? '' : ` ${a.seekTime.toFixed(1)}`,
    a.seekOffset == null ? '' : ` offset ${a.seekOffset}`,
    a.fastSeek ? ' fast' : '',
    a.asPrevious ? ' → −10 s' : '',
  ]
  return `${a.name}${details.join('')} ${clock(a.at)}`
}

const INDENT = '          '
/** Characters a line of the panel holds in the car's window (804 px), with room to spare. */
const LINE_MAX = 88

/** The last actions, wrapped between entries only, under each other. */
function logText(log: CarMediaDiag['log']) {
  const lines = [`${INDENT}last ${log.length ? '' : 'none'}`]
  log.forEach((a, i) => {
    const text = actionText(a) + (i < log.length - 1 ? ' ·' : '')
    const line = lines[lines.length - 1]
    if (i > 0 && line.length + 1 + text.length > LINE_MAX) lines.push(`${INDENT}     ${text}`)
    else lines[lines.length - 1] = i > 0 ? `${line} ${text}` : line + text
  })
  return lines.join('\n')
}

/** The stats panel's "car media" line: why the car does or doesn't show its media card,
 * readable from one photo. Technical English like the panel's other lines. */
export function carMediaLine(d: Readonly<CarMediaDiag>, now: number): string {
  const actions = Object.entries(d.actions).map(([name, n]) => `${name}×${n}`).join(' ') || 'none'
  return [
    `car media ${d.on ? 'on' : 'off'} · mediaSession ${d.session ? 'yes' : 'NO'} · ${d.framed ? 'in iframe' : 'top page'} · host ${d.host} · metadata ${d.metadata}${d.otherTitle ? ` ("${d.otherTitle}")` : ''}`,
    `          play() ${d.play} · loop ${d.elPaused === false ? 'playing' : 'paused'} · state ${d.state} · ${micText(d, now)}`,
    `          actions ${actions} · car pauses ${d.carPauses} · replays ${d.replays}`,
    logText(d.log),
    `          position ${positionText(d.position)}`,
  ].join('\n')
}
