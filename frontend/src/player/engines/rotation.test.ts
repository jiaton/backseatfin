import { expect, it, vi } from 'vitest'

import { drawFrame, normalizeRotation, type Rotation } from './rotation'

it('normalises any angle to a clockwise quarter turn', () => {
  const cases = [[0, 0], [90, 90], [180, 180], [270, 270], [360, 0], [450, 90], [-90, 270], [-180, 180], [-270, 90], [89.6, 90], [Number.NaN, 0]]
  for (const [degrees, expected] of cases) expect(normalizeRotation(degrees), String(degrees)).toBe(expected)
})

/** Where the frame's point (x, y) lands on the canvas. */
function draw(rotation: Rotation) {
  const canvas = { width: 300, height: 150 }
  let m = [1, 0, 0, 1, 0, 0]
  const setTransform = vi.fn((...args: number[]) => void (m = args))
  const drawImage = vi.fn()
  const frame = { displayWidth: 64, displayHeight: 36 } as VideoFrame
  drawFrame(canvas, { setTransform, drawImage } as never, frame, rotation)
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0)
  const at = (x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]].map((v) => v + 0)
  return { canvas, setTransform, topLeft: at(0, 0), topRight: at(64, 0), bottomLeft: at(0, 36) }
}

it('no rotation: the frame as it is, and the transform of a video before is undone', () => {
  const d = draw(0)
  expect(d.canvas).toEqual({ width: 64, height: 36 })
  expect(d.setTransform).toHaveBeenCalledExactlyOnceWith(1, 0, 0, 1, 0, 0)
})

it('90° clockwise: a portrait canvas, the top left corner goes to the top right', () => {
  const d = draw(90)
  expect(d.canvas).toEqual({ width: 36, height: 64 })
  expect([d.topLeft, d.topRight, d.bottomLeft]).toEqual([[36, 0], [36, 64], [0, 0]])
})

it('180°: the same size, the top left corner goes to the bottom right', () => {
  const d = draw(180)
  expect(d.canvas).toEqual({ width: 64, height: 36 })
  expect([d.topLeft, d.topRight, d.bottomLeft]).toEqual([[64, 36], [0, 36], [64, 0]])
})

it('270° clockwise: a portrait canvas, the top left corner goes to the bottom left', () => {
  const d = draw(270)
  expect(d.canvas).toEqual({ width: 36, height: 64 })
  expect([d.topLeft, d.topRight, d.bottomLeft]).toEqual([[0, 64], [0, 0], [36, 64]])
})
