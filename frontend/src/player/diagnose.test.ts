import { expect, it } from 'vitest'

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
    { on: true, session: true, framed: true, host: 'frame', metadata: 'none', play: 'NotAllowedError', tries: 3, elPaused: true, lastPauseAt: 1000, actions: { play: 2 }, lastAction: { name: 'play', at: 4000 }, state: 'unset', carPauses: 0, replays: 0 },
    10_000,
  )
  expect(line).toContain('car media on · mediaSession yes · in iframe · host frame · metadata none')
  expect(line).toContain('play() NotAllowedError (3 tries) · loop paused · el play – / pause 9s ago · state unset')
  expect(line).toContain('actions play×2 (last play 6s ago) · car pauses 0 · replays 0')
})

it('says where the session lives and whose metadata it holds', () => {
  const base = { on: true, session: true, framed: true, play: 'ok', tries: 1, elPaused: false, actions: {}, state: 'playing' as const, carPauses: 0, replays: 0 }
  expect(carMediaLine({ ...base, host: 'top', metadata: 'ours' }, 0)).toContain('in iframe · host top · metadata ours')
  expect(carMediaLine({ ...base, host: 'top', metadata: 'other', otherTitle: 'Some Film' }, 0)).toContain('host top · metadata other ("Some Film")')
  expect(carMediaLine({ ...base, framed: false, host: 'frame', metadata: 'none' }, 0)).toContain('top page · host frame · metadata none')
})

it('shows app or tab, user activation and the kick in one short line', () => {
  const base = { on: true, session: true, framed: false, host: 'frame' as const, metadata: 'ours' as const, play: 'ok', tries: 1, actions: {}, state: 'playing' as const, carPauses: 0, replays: 0 }
  const last = (d: Parameters<typeof carMediaLine>[0]) => carMediaLine(d, 10_000).split('\n').at(-1)!.trim()
  expect(last({ ...base, standalone: false, activated: true, kick: 'ok', kicks: 2, kickAt: 7000 })).toBe('page tab · activated yes · kick ok 3s ago (2×)')
  expect(last({ ...base, standalone: true, activated: false, kick: 'NotAllowedError', kicks: 1 })).toBe('page standalone · activated no · kick NotAllowedError (1×)')
  expect(last({ ...base, kick: 'never', kicks: 0 })).toBe('page ? · activated ? · kick never')
  expect(last({ ...base, kick: 'pending', kicks: 1 })).toBe('page ? · activated ? · kick pending (1×)')
})

it('counts the loop\'s play and pause events, why pauses were let pass, and the kick\'s length', () => {
  const base = { on: true, session: true, framed: false, host: 'frame' as const, metadata: 'ours' as const, play: 'ok', tries: 2, actions: {}, state: 'playing' as const, carPauses: 0, replays: 0 }
  const lines = carMediaLine(
    { ...base, elPaused: false, lastPlayAt: 7000, lastPauseAt: 6000, loopPlays: 2, loopPauses: 1, ignoredPauses: { ours: 1 }, pausedByKick: 0, standalone: false, activated: true, kickLen: '3', kick: 'ok', kicks: 2, kickAt: 7000 },
    10_000,
  ).split('\n').map((l) => l.trim())
  expect(lines[1]).toBe('play() ok (2 tries) · loop playing · el play 2× 3s ago / pause 1× 4s ago · state playing')
  expect(lines[2]).toBe('actions none · car pauses 0 · replays 0 · ignored ours×1 · paused-by-kick 0')
  expect(lines[3]).toBe('page tab · activated yes · kick 3 s ok 3s ago (2×)')
  const loop = carMediaLine({ ...base, kickLen: 'loop', kick: 'NotAllowedError', kicks: 1, pausedByKick: 2, ignoredPauses: { off: 1, detached: 3 } }, 0).split('\n').map((l) => l.trim())
  expect(loop[2]).toBe('actions none · car pauses 0 · replays 0 · ignored off×1 detached×3 · paused-by-kick 2')
  expect(loop[3]).toBe('page ? · activated ? · kick loop NotAllowedError (1×)')
})

it('says whether the real clip played, compactly, on the fourth line', () => {
  const base = { on: true, session: true, framed: false, host: 'frame', metadata: 'ours', play: 'ok', tries: 1, actions: {}, state: 'playing', carPauses: 0, replays: 0 } as const
  const last = (d: Parameters<typeof carMediaLine>[0]) => carMediaLine(d, 20_000).split('\n').at(-1)!.trim()
  const clip = { ...base, kickLen: 'clip', kick: 'never', clipLoad: 'ready', clipPlay: 'none', clipEarly: 0 } as const
  expect(last({ ...clip, clipPlay: 'ok', clipAt: 8000 })).toBe('page ? · activated ? · kick real clip · real clip played yes 12s ago')
  expect(last({ ...clip, clipLoad: 'loading', clipEarly: 1 })).toBe('page ? · activated ? · kick real clip · real clip played no (not loaded, 1× early)')
  expect(last({ ...clip, clipLoad: 'failed', clipEarly: 2 })).toBe('page ? · activated ? · kick real clip · real clip played no (not loaded: failed, 2× early)')
  expect(last({ ...clip, clipPlay: 'NotAllowedError' })).toBe('page ? · activated ? · kick real clip · real clip played no (refused NotAllowedError)')
  expect(last({ ...clip, clipPlay: 'pending' })).toBe('page ? · activated ? · kick real clip · real clip played no (pending)')
  expect(last(clip)).toBe('page ? · activated ? · kick real clip · real clip played no (not tried)')
  expect(last({ ...base, kick: 'never' })).toBe('page ? · activated ? · kick never') // no experiment: no field
})
