import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { VideoTabs } from './video-tabs'

const chapters = [
  { start_seconds: 0, title: 'Opening' },
  { start_seconds: 300, title: 'The middle part' },
  { start_seconds: 900, title: 'The end' },
]
const more = [{ id: 'vid00000002', title: 'Another made-up video', channel_name: 'Example Channel', is_live: false }]

function show(props: Partial<Parameters<typeof VideoTabs>[0]>) {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <VideoTabs videoId="vid00000001" chapters={[]} description="" more={[]} {...props} />
    </Wrapper>,
  )
}

it('opens on the chapters when there are some, marking where the viewer stopped', () => {
  show({ chapters, description: 'What this film is about.', more, position: 420 })
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Chapters · 3', 'Description', 'More from this channel'])
  expect(screen.getByRole('tab', { name: 'Chapters · 3' }).getAttribute('aria-selected')).toBe('true')
  const middle = screen.getByRole('link', { name: /The middle part/ })
  expect(middle.getAttribute('aria-current')).toBe('true')
  expect(middle.getAttribute('href')).toContain('t=300')
  expect(screen.queryByText('What this film is about.')).toBeNull()
})

it('opens on the description without chapters, and switches tabs', () => {
  show({ description: 'What this film is about.', more })
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  expect(screen.getByText('What this film is about.')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'More from this channel' }))
  expect(screen.getByRole('link', { name: /Another made-up video/ })).toBeTruthy()
  expect(screen.queryByText('What this film is about.')).toBeNull()
})

it('shows nothing when there is nothing to show', () => {
  show({ description: '  ' })
  expect(screen.queryByRole('tablist')).toBeNull()
})
