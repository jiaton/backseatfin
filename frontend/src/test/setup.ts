import { afterEach } from 'vitest'
import { cleanup, configure } from '@testing-library/react'

// findBy*/waitFor give up after 1 s by default. A screen that chains requests (a link
// looked up, then its video) can take longer than that when the whole suite runs in
// parallel and loads the machine: a flaky failure, not a bug. Give them 5 s.
configure({ asyncUtilTimeout: 5000 })

afterEach(() => {
  cleanup()
  localStorage.clear()
})
