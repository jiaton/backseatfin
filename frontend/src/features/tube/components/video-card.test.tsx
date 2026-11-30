import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { VideoCard } from './video-card'

const video = { id: 'vid00000001', title: 'A Made-up Film', channel_name: 'Example Channel', duration_seconds: 635, position_seconds: 35, is_live: false, thumbnail_url: 'https://i.ytimg.com/vi/vid00000001/hqdefault.jpg' }

it('links to the video and shows its length and how much is left', () => {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <VideoCard video={video} />
    </Wrapper>,
  )
  expect(screen.getByRole('link').getAttribute('href')).toBe('/v/vid00000001')
  expect(screen.getByText('10:35')).toBeTruthy()
  expect(screen.getByText('Example Channel · 10:00 left')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it('has an × that hides it, outside the link', () => {
  const Wrapper = createWrapper()
  const onHide = vi.fn()
  render(
    <Wrapper>
      <VideoCard video={video} onHide={onHide} />
    </Wrapper>,
  )
  const x = screen.getByRole('button', { name: 'Remove A Made-up Film from Continue watching' })
  expect(x.closest('a')).toBeNull()
  fireEvent.click(x)
  expect(onHide).toHaveBeenCalledOnce()
})
