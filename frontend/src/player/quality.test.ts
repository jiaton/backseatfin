import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { expect, it } from 'vitest'

import shared from './__fixtures__/stream-sizes.json'

import { fitLevel, gbPerHour, levelText, loadQuality, MEDIA_SERVER_LEVELS, pickStreamSize, QUALITY_VALUES, saveQuality, type StreamSize, youtubeLevels } from './quality'

it('round-trips a valid choice and ignores junk or broken storage', () => {
  const m = new Map<string, string>()
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
  expect(loadQuality(store)).toBe('medium')
  saveQuality('low', store)
  expect(loadQuality(store)).toBe('low')
  m.set('backseatfin:quality', 'ultra')
  expect(loadQuality(store)).toBe('medium')
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  expect(loadQuality(broken)).toBe('medium')
  expect(() => saveQuality('max', broken)).not.toThrow()
})

it("fits a level into the screen at the film's aspect ratio", () => {
  const medium = MEDIA_SERVER_LEVELS.Emby.medium // 1280×720
  expect(fitLevel(medium, { w: 1920, h: 1080 }, 16 / 9)).toEqual({ w: 1280, h: 720 })
  expect(fitLevel(medium, { w: 1920, h: 1080 }, 2.4)).toEqual({ w: 1280, h: 534 })
  expect(fitLevel(medium, { w: 1000, h: 500 }, 16 / 9)).toEqual({ w: 888, h: 500 })
  expect(fitLevel(MEDIA_SERVER_LEVELS.Emby.low, { w: 0, h: 0 }, 16 / 9)).toEqual({ w: 720, h: 406 })
  expect(gbPerHour(medium)).toBeCloseTo(1.41, 2)
})

// A news video's H.264 (HLS) sizes and the car's display box (804×638 CSS px @ DPR 1.96).
const NEWS: StreamSize[] = [
  { width: 854, height: 480, kbps: 753 },
  { width: 1280, height: 720, kbps: 2864 },
  { width: 1920, height: 1080, kbps: 4201 },
]
const CAR = { w: 1576, h: 1250 }

it("words each YouTube level in the car with the size the server really sends", () => {
  // Regression: high and max read 1576×886 (1080p fitted into the box) while 720p was sent.
  const levels = youtubeLevels(NEWS, CAR)
  expect(QUALITY_VALUES.map((q) => levelText(levels[q], CAR, 16 / 9, false))).toEqual([
    '854×480\n0.8 Mbps',
    '1280×720\n2.9 Mbps',
    '1920×1080\n4.2 Mbps',
    '1920×1080\n4.2 Mbps',
  ])
})

it('picks like the server: smallest covering the box under the level, else the largest', () => {
  const short: StreamSize[] = [
    { width: 360, height: 640 },
    { width: 480, height: 854 },
    { width: 720, height: 1280 },
    { width: 1080, height: 1920 },
  ]
  const h = (sizes: StreamSize[], level: number, box: { w: number; h: number }) => pickStreamSize(sizes, level, box)?.height
  expect([480, 720, 1080].map((l) => h(short, l, CAR))).toEqual([854, 1280, 1280]) // 720×1280 reaches the box's height
  expect(h(NEWS, 1080, { w: 500, h: 300 })).toBe(480) // a small box: the smallest that covers it
  expect(h(NEWS, 1080, { w: 0, h: 0 })).toBe(1080) // no box: the largest under the level
  expect(h(NEWS, 360, CAR)).toBe(480) // nothing under the level: the smallest
  expect(h([], 1080, CAR)).toBeUndefined()
})

it('falls back to the typical YouTube levels when the sizes are unknown', () => {
  const levels = youtubeLevels([], CAR)
  expect(levelText(levels.high, CAR, 16 / 9)).toBe('1576×886 · 3.0 Mbps · 1.4 GB/h')
})

it.each(shared.cases)('picks like the server: $name', ({ sizes, level, box, expect: want }) => {
  const list = sizes.map(([width, height, kbps]) => ({ width: width!, height: height!, kbps }))
  const s = pickStreamSize(list, level, { w: box?.[0] ?? 0, h: box?.[1] ?? 0 })
  expect(s && [s.width, s.height, s.kbps ?? null]).toEqual(want)
})

// The backend's tests run the same cases from the original (the backend and web images
// are built apart, so each keeps its own file). Skipped where only the frontend is there (its image build), never in CI.
const original = path.resolve(__dirname, '../../../backend/tests/fixtures/stream_sizes.json')
it.skipIf(!process.env.CI && !existsSync(original))('the shared size cases are the same file as the backend\'s', () => {
  expect(readFileSync(path.resolve(__dirname, '__fixtures__/stream-sizes.json'), 'utf8')).toBe(readFileSync(original, 'utf8'))
})
