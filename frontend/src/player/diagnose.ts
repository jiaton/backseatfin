import type { CarMediaDiag } from './car-buttons'
import type { EngineStats } from './engines/types'
import type { StringKey } from './i18n'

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

const yesNo = (v: boolean | undefined, yes: string, no: string) => (v == null ? '?' : v ? yes : no)

/** The audible kick: its preset ("3 s", "loop"), then never, pending, "ok 3s ago", or the
 * error name; and how many. */
function kickText(d: Readonly<CarMediaDiag>, now: number) {
  if (d.kickLen === 'clip') return 'real clip' // its own field says what happened
  if (d.kickLen === 'mic-2s') return 'mic 2 s'
  if (d.kickLen === 'mic-hold') return 'mic hold'
  const len = d.kickLen ? `${d.kickLen === 'loop' ? 'loop' : `${d.kickLen} s`} ` : ''
  if (!d.kick || d.kick === 'never') return `${len}never`
  const what = d.kick === 'ok' ? `ok ${ago(d.kickAt, now)}` : d.kick
  return `${len}${what} (${d.kicks ?? 0}×)`
}

/** The real clip (experiment): "played yes 12s ago", or "no (not loaded | refused
 * NotAllowedError | pending | not tried)", and how often it was due before it loaded. Empty
 * without the experiment. */
function clipText(d: Readonly<CarMediaDiag>, now: number) {
  if (!d.clipLoad) return ''
  if (d.kickLen?.startsWith('mic') && (!d.clipPlay || d.clipPlay === 'none')) return '' // room for the mic's
  const early = d.clipEarly ? `, ${d.clipEarly}× early` : ''
  let what: string
  if (d.clipPlay === 'ok') what = `yes ${ago(d.clipAt, now)}`
  else if (d.clipPlay === 'pending') what = 'no (pending)'
  else if (d.clipPlay && d.clipPlay !== 'none') what = `no (refused ${d.clipPlay}${early})`
  else if (d.clipLoad !== 'ready') what = `no (not loaded${d.clipLoad === 'failed' ? ': failed' : ''}${early})`
  else what = `no (not tried${early})`
  return ` · real clip played ${what}`
}

/** The microphone (experiment, car-mic.ts): " · mic perm granted · gUM ok · open 3s", or
 * "… · closed 8s ago" / "… · never opened". gUM: ok, the error name, unavailable, pending
 * or not tried. Only with a microphone choice, or once it was asked. */
function micText(d: Readonly<CarMediaDiag>, now: number) {
  if (!d.micPerm || (!d.kickLen?.startsWith('mic') && (!d.mic || d.mic === 'none'))) return ''
  const gum = !d.mic || d.mic === 'none' ? 'not tried' : d.mic
  const since = (at: number | undefined) => (at == null ? '' : ` ${Math.max(0, Math.round((now - at) / 1000))}s`)
  const state = d.micOpen ? `open${since(d.micOpenedAt)}` : d.micClosedAt != null ? `closed ${ago(d.micClosedAt, now)}` : 'never opened'
  return ` · mic perm ${d.micPerm} · gUM ${gum} · ${state}`
}

const count = (n: number | undefined) => (n == null ? '' : ` ${n}×`)

/** Pauses of the loop the listener let pass, by why: " · ignored ours×1 off×2". */
function ignoredText(d: Readonly<CarMediaDiag>) {
  const parts = Object.entries(d.ignoredPauses ?? {}).filter(([, n]) => n).map(([why, n]) => `${why}×${n}`)
  return parts.length ? ` · ignored ${parts.join(' ')}` : ''
}

/** The stats panel's "car media" line: why the car does or doesn't show its media card,
 * readable from one photo. Technical English like the panel's other lines. */
export function carMediaLine(d: Readonly<CarMediaDiag>, now: number): string {
  const actions = Object.entries(d.actions).map(([name, n]) => `${name}×${n}`).join(' ') || 'none'
  return [
    `car media ${d.on ? 'on' : 'off'} · mediaSession ${d.session ? 'yes' : 'NO'} · ${d.framed ? 'in iframe' : 'top page'} · host ${d.host} · metadata ${d.metadata}${d.otherTitle ? ` ("${d.otherTitle}")` : ''}`,
    `          play() ${d.play}${d.tries ? ` (${d.tries} tries)` : ''} · loop ${d.elPaused === false ? 'playing' : 'paused'} · el play${count(d.loopPlays)} ${ago(d.lastPlayAt, now)} / pause${count(d.loopPauses)} ${ago(d.lastPauseAt, now)} · state ${d.state}`,
    `          actions ${actions}${d.lastAction ? ` (last ${d.lastAction.name} ${ago(d.lastAction.at, now)})` : ''} · car pauses ${d.carPauses} · replays ${d.replays}${ignoredText(d)}${d.pausedByKick != null ? ` · paused-by-kick ${d.pausedByKick}` : ''}`,
    `          page ${yesNo(d.standalone, 'standalone', 'tab')} · activated ${yesNo(d.activated, 'yes', 'no')} · kick ${kickText(d, now)}${clipText(d, now)}${micText(d, now)}`,
  ].join('\n')
}
