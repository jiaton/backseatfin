/** Degrees *clockwise* to turn the decoded frames for display. */
export type Rotation = 0 | 90 | 180 | 270

/** Any angle (negative, past a full turn, a little off) as the nearest quarter turn
 * clockwise; what isn't a number is no rotation. */
export function normalizeRotation(degrees: number): Rotation {
  if (!Number.isFinite(degrees)) return 0
  return ((((Math.round(degrees / 90) % 4) + 4) % 4) * 90) as Rotation
}

/** Draws a decoded frame upright, the canvas sized to the picture as it's *shown*: a
 * quarter turn swaps width and height, so `object-fit` letterboxes it right and the size
 * read back from the canvas is the displayed one. */
export function drawFrame(
  canvas: Pick<HTMLCanvasElement, 'width' | 'height'>,
  ctx: Pick<CanvasRenderingContext2D, 'drawImage' | 'setTransform'> | null,
  frame: VideoFrame,
  rotation: Rotation = 0,
) {
  const { displayWidth: w, displayHeight: h } = frame
  const [width, height] = rotation % 180 ? [h, w] : [w, h]
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  // Set for every frame, unrotated ones too: resizing a canvas resets its transform, and
  // one that keeps its size keeps the transform of the video before.
  if (rotation === 90) ctx?.setTransform(0, 1, -1, 0, h, 0)
  else if (rotation === 180) ctx?.setTransform(-1, 0, 0, -1, w, h)
  else if (rotation === 270) ctx?.setTransform(0, -1, 1, 0, 0, w)
  else ctx?.setTransform(1, 0, 0, 1, 0, 0)
  ctx?.drawImage(frame, 0, 0)
}
