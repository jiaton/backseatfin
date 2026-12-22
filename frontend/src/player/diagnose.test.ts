import { expect, it } from 'vitest'

import { HOLD_RATE } from './car-position'
import { carMediaLine, diagnose, type PlayerState } from './diagnose'

const playing = (stats: PlayerState['stats'] = { framesDrawn: 100 }): PlayerState => ({ paused: false, retrying: false, started: true, stats })

it('says what the player is doing when nothing is wrong', () => {
  expect(diagnose(playing({ framesDrawn: 1, bufferAheadS: 8, realtime: 1.6, receiveKbps: 2600, streamKbps: 1600 })).key).toBe('statsOk')
  expect(diagnose({ ...playing(), paused: true, stats: { framesDrawn: 1, bufferAheadS: 7.94 } })).toEqual({ key: 'statsPaused', vars: { buffer: '7.9' } })
  expect(diagnose({ ...playing(), started: false }).key).toBe('statsStarting')
  expect(diagnose({ ...playing(), retrying: true }).key).toBe('statsOutage')
})

it('blames the decoder when the picture falls behind the clock', () => {
  expect(diagnose(playing({ framesDrawn: 1, videoBehindMs: 450, bufferAheadS: 8 }))).toEqual({ key: 'statsSlowDecoder', vars: { ms: '450' } })
})

it('blames the network when data comes in slower than it plays and the buffer runs low', () => {
  expect(diagnose(playing({ framesDrawn: 1, bufferAheadS: 0.8, realtime: 0.6, receiveKbps: 980, streamKbps: 1620 }))).toEqual({
    key: 'statsSlowData',
    vars: { rate: '1.0', need: '1.6' },
  })
  // plenty buffered: not (yet) a problem
  expect(diagnose(playing({ framesDrawn: 1, bufferAheadS: 6, realtime: 0.6, receiveKbps: 980, streamKbps: 1620 })).key).toBe('statsOk')
})

it('blames the server when HLS segments take long to start arriving', () => {
  expect(diagnose(playing({ framesDrawn: 1, bufferAheadS: 1, segmentWaitMs: 2600, realtime: 0.7, streamKbps: 1600 }))).toEqual({
    key: 'statsSlowServer',
    vars: { ms: '2600' },
  })
})

it('an empty buffer is the network, not the decoder, even with the picture behind', () => {
  // The car on 2026-10-23: 0.49× real time, nothing buffered, picture 18.5 s behind.
  expect(diagnose(playing({ framesDrawn: 1, videoBehindMs: 18516, bufferAheadS: 0, realtime: 0.49, receiveKbps: 1740, streamKbps: 3530 }))).toEqual({
    key: 'statsSlowData',
    vars: { rate: '1.7', need: '3.5' },
  })
})

it('words the car media line from the diagnostics, nothing secret in it', () => {
  const line = carMediaLine(
    { on: true, session: true, framed: true, host: 'frame', metadata: 'none', play: 'NotAllowedError', elPaused: true, actions: { play: 2 }, log: [{ name: 'play', at: 4000 }], state: 'unset', carPauses: 0, replays: 0 },
    10_000,
  )
  expect(line).toContain('car media on · mediaSession yes · in iframe · host frame · metadata none')
  expect(line).toContain('play() NotAllowedError · loop paused · state unset · mic –')
  expect(line).toContain('actions play×2 · car pauses 0 · replays 0')
  expect(line).toContain('position unset')
  expect(line.split('\n')).toHaveLength(5)
})

it("shows the progress bar's last position: playing, held, live, cleared or the error", () => {
  const base = { on: true, session: true, framed: false, host: 'frame', metadata: 'ours', play: 'ok', elPaused: false, actions: {}, log: [], state: 'playing', carPauses: 0, replays: 0 } as const
  const last = (position: Parameters<typeof carMediaLine>[0]['position']) => carMediaLine({ ...base, position }, 0).split('\n')[4].trim()
  expect(last({ position: 100.4, duration: 600, playbackRate: 1 })).toBe('position 1:40 / 10:00 · rate 1')
  expect(last({ position: 100.4, duration: 600, playbackRate: HOLD_RATE })).toBe('position 1:40 / 10:00 · rate 0.000001 (held)')
  expect(last({ position: 5, duration: Infinity, playbackRate: 1 })).toBe('position 0:05 / live · rate 1')
  expect(last('cleared')).toBe('position cleared')
  expect(last('TypeError')).toBe('position TypeError')
})

it('says where the session lives and whose metadata it holds', () => {
  const base = { on: true, session: true, framed: true, play: 'ok', elPaused: false, actions: {}, log: [], state: 'playing' as const, carPauses: 0, replays: 0 }
  expect(carMediaLine({ ...base, host: 'top', metadata: 'ours' }, 0)).toContain('in iframe · host top · metadata ours')
  expect(carMediaLine({ ...base, host: 'top', metadata: 'other', otherTitle: 'Some Film' }, 0)).toContain('host top · metadata other ("Some Film")')
  expect(carMediaLine({ ...base, framed: false, host: 'frame', metadata: 'none' }, 0)).toContain('top page · host frame · metadata none')
})

it('shows the microphone: permission, getUserMedia result, open or closed since when', () => {
  const base = { on: true, session: true, framed: false, host: 'frame', metadata: 'ours', play: 'ok', elPaused: false, actions: {}, log: [], state: 'playing', carPauses: 1, replays: 1 } as const
  const second = (d: Parameters<typeof carMediaLine>[0]) => carMediaLine(d, 20_000).split('\n')[1].trim()
  expect(second({ ...base, micPerm: 'granted', mic: 'ok', micOpen: true, micOpenedAt: 17_000 })).toBe('play() ok · loop playing · state playing · mic perm granted · gUM ok · open 3s')
  expect(second({ ...base, micPerm: 'granted', mic: 'ok', micOpen: false, micOpenedAt: 1000, micClosedAt: 12_000 })).toBe('play() ok · loop playing · state playing · mic perm granted · gUM ok · closed 8s ago')
  expect(second({ ...base, micPerm: 'denied', mic: 'NotAllowedError', micOpen: false })).toBe('play() ok · loop playing · state playing · mic perm denied · gUM NotAllowedError · never opened')
  expect(second({ ...base, micPerm: 'prompt', mic: 'none', micOpen: false })).toBe('play() ok · loop playing · state playing · mic perm prompt · gUM not tried · never opened')
  expect(second({ ...base, micPerm: 'unknown', mic: 'unavailable', micOpen: false })).toContain('gUM unavailable')
  // "Use the microphone" off, before or after it was used on this page.
  expect(second({ ...base, micOff: true })).toBe('play() ok · loop playing · state playing · mic off')
  expect(second({ ...base, micOff: true, micPerm: 'granted', mic: 'ok', micOpen: false, micOpenedAt: 1000, micClosedAt: 12_000 })).toBe('play() ok · loop playing · state playing · mic off')
})

it('shows the last actions with their details and the time, newest first', () => {
  const at = (s: number) => new Date(2026, 11, 22, 12, 3, s).getTime()
  const log = [
    { name: 'previoustrack', at: at(4) },
    { name: 'seekto', at: at(2), seekTime: 0, asPrevious: true },
    { name: 'seekto', at: at(1), seekTime: 754.22, fastSeek: true },
    { name: 'seekbackward', at: at(0), seekOffset: 15, fastSeek: false },
  ]
  const base = { on: true, session: true, framed: false, host: 'frame', metadata: 'ours', play: 'ok', elPaused: false, actions: {}, state: 'playing', carPauses: 0, replays: 0 } as const
  expect(carMediaLine({ ...base, log }, 0).split('\n').slice(3, 5)).toEqual([
    '          last previoustrack 12:03:04 · seekto 0.0 → −10 s 12:03:02 ·',
    '               seekto 754.2 fast 12:03:01 · seekbackward offset 15 12:03:00',
  ])
  expect(carMediaLine({ ...base, log: [] }, 0).split('\n')[3].trim()).toBe('last none')
})
