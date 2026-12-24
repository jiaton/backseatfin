import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import * as built from 'virtual:bsf-extensions'

import { SourceSwitch } from '@/components/source-switch'
import { extensionSource } from '@/player/extension'
import { createWrapper } from '@/test/render'

import { ExtensionCards, extensionScreen } from './slots'

it('a normal build has no extensions: no source switch, no screens, no cards', () => {
  expect(built).toMatchObject({ sources: [], routes: [], settingsCards: [], playerSources: [] })
  const Wrapper = createWrapper()
  render(<Wrapper><SourceSwitch /><ExtensionCards /></Wrapper>)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(document.body.textContent).toBe('')
  expect(extensionScreen('/example')).toBeUndefined()
  expect(extensionSource(new URLSearchParams({ example: 'first' }))).toBeUndefined()
})
