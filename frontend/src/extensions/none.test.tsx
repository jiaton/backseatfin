import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { SourceSwitch } from '@/components/source-switch'
import { extensionSource } from '@/player/extension'
import { createWrapper } from '@/test/render'

import { ExtensionCards, extensionScreen } from './slots'

// A normal build's module, also when the tests run with BSF_EXTENSIONS set.
const none = await vi.importActual<typeof import('./none')>('./none')
vi.mock('virtual:bsf-extensions', () => vi.importActual('./none'))

it.runIf(!process.env.BSF_EXTENSIONS)('a normal build has that module in it', async () => {
  expect(await vi.importActual('virtual:bsf-extensions')).toBe(none)
})

it('a normal build has no extensions: no source switch, no screens, no cards', () => {
  expect(none).toMatchObject({ sources: [], routes: [], settingsCards: [], playerSources: [], privacySections: [] })
  const Wrapper = createWrapper()
  render(<Wrapper><SourceSwitch /><ExtensionCards /></Wrapper>)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(document.body.textContent).toBe('')
  expect(extensionScreen('/example')).toBeUndefined()
  expect(extensionSource(new URLSearchParams({ example: 'first' }))).toBeUndefined()
})
